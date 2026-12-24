//! Masked addresses: short Stalwart aliases of the owner's mailbox. A change is stored once the mail server has it, and `settle` puts back what is stored.

use std::sync::LazyLock;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use rand::RngExt;
use regex_lite::Regex;
use solace_api_types::SuccessMessage;
use solace_api_types::mail::{
    CreateMailMaskedAddressRequest, MailMaskedAddress, MailMaskedAddressList,
    UpdateMailMaskedAddressRequest,
};
use tracing::Instrument;
use utoipa_axum::{router::OpenApiRouter, routes};

use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::ValidJson;
use crate::http::rate_limit::{self, Limit};
use crate::http::schemas::client_entity_id_schema;
use crate::http::zod;
use crate::instant;
use crate::request_schema;
use crate::state::AppState;

const MAX_PER_ACCOUNT: usize = 100;
/// Used names are kept for good, so making them is paced.
const CREATE_LIMIT: Limit = Limit {
    requests: 30,
    window: Duration::from_secs(3600),
};
const CHANGE_LIMIT: Limit = Limit::per_minute(60);
const SETTLE_EVERY: Duration = Duration::from_secs(60);
/// A change holds one of the few provisioning slots, so a mail server that hangs is not waited for longer.
const MAIL_SERVER_TIMEOUT: Duration = Duration::from_secs(30);
/// How often a mailbox is compared although nothing went wrong, for a write that arrived late or a restored mail database.
const COMPARE_EVERY: time::Duration = time::Duration::hours(1);

const CODE_LENGTH: usize = 4;
/// No characters that look alike; `addresses::is_masked_local_part` knows this shape.
const CODE_CHARACTERS: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
static WORDS: LazyLock<Vec<&str>> = LazyLock::new(|| {
    include_str!("masked/words.txt")
        .split_whitespace()
        .collect()
});

request_schema!(CreateMailMaskedAddressRequest => zod::object([
    ("id", client_entity_id_schema()),
    ("encryptedDetails", details_schema()),
    ("expiresInDays", zod::number().int().min(1).max(365).optional()),
]).strict());

request_schema!(UpdateMailMaskedAddressRequest => zod::object([
    ("enabled", zod::boolean().optional()),
    ("encryptedDetails", details_schema()),
]).strict());

fn details_schema() -> zod::Schema {
    static SEALED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^enc1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$")
            .unwrap_or_else(|error| panic!("sealed text pattern: {error}"))
    });
    zod::string().max(4_096).regex(&SEALED).optional()
}

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        .routes(routes!(update, delete))
}

/// The caller's masked addresses, newest first.
#[utoipa::path(get, path = "/api/mail/masked-addresses", operation_id = "listMailMaskedAddresses", tag = "Mail", responses((status = 200, body = MailMaskedAddressList)))]
#[tracing::instrument(skip_all)]
pub async fn list(
    user: RouteUser,
    State(state): State<AppState>,
) -> Result<Json<MailMaskedAddressList>, AppError> {
    Ok(Json(service::list(&state, &user).await?))
}

/// Makes a random address that delivers to the caller's mailbox; at most 100 per account and 30 an hour.
#[utoipa::path(post, path = "/api/mail/masked-addresses", operation_id = "createMailMaskedAddress", tag = "Mail", request_body = CreateMailMaskedAddressRequest, responses((status = 200, body = MailMaskedAddress), (status = 409)))]
#[tracing::instrument(skip_all)]
pub async fn create(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<CreateMailMaskedAddressRequest>,
) -> Result<Json<MailMaskedAddress>, AppError> {
    rate_limit::enforce(&state, "mail-masked-create", &user.id, CREATE_LIMIT).await?;
    let made = uninterrupted(async move { service::create(&state, &user, body).await });
    Ok(Json(made.await?))
}

/// Turns one of the caller's addresses on or off, or replaces its sealed label and note.
#[utoipa::path(put, path = "/api/mail/masked-addresses/{id}", operation_id = "updateMailMaskedAddress", tag = "Mail", params(("id" = String, Path)), request_body = UpdateMailMaskedAddressRequest, responses((status = 200, body = MailMaskedAddress), (status = 404)))]
#[tracing::instrument(skip_all)]
pub async fn update(
    user: RouteUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
    ValidJson(body): ValidJson<UpdateMailMaskedAddressRequest>,
) -> Result<Json<MailMaskedAddress>, AppError> {
    rate_limit::enforce(&state, "mail-masked-change", &user.id, CHANGE_LIMIT).await?;
    let updated = uninterrupted(async move { service::update(&state, &user, &id, body).await });
    Ok(Json(updated.await?))
}

/// Deletes one of the caller's addresses, which nobody is given again.
#[utoipa::path(delete, path = "/api/mail/masked-addresses/{id}", operation_id = "deleteMailMaskedAddress", tag = "Mail", params(("id" = String, Path)), responses((status = 200, body = SuccessMessage), (status = 404)))]
#[tracing::instrument(skip_all)]
pub async fn delete(
    user: RouteUser,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SuccessMessage>, AppError> {
    rate_limit::enforce(&state, "mail-masked-change", &user.id, CHANGE_LIMIT).await?;
    let deleted = uninterrupted(async move { service::delete(&state, &user, &id).await });
    Ok(Json(deleted.await?))
}

/// Goes on when the caller hangs up, so the lock is held until the mail server answered and no write overtakes a later one.
async fn uninterrupted<T: Send + 'static>(
    change: impl Future<Output = Result<T, AppError>> + Send + 'static,
) -> Result<T, AppError> {
    tokio::spawn(change.in_current_span())
        .await
        .map_err(|_| AppError::Internal("Masked address change stopped.".into()))?
}

/// Ends expired addresses and puts right what a lost answer left behind; safe in several processes at once.
pub fn start(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(SETTLE_EVERY);
        loop {
            interval.tick().await;
            if service::settle(&state).await.is_err() {
                tracing::warn!("Masked address pass failed");
            }
        }
    })
}

fn random_local_part() -> String {
    let mut rng = rand::rng();
    let code = loop {
        let code: String = (0..CODE_LENGTH)
            .map(|_| char::from(CODE_CHARACTERS[rng.random_range(0..CODE_CHARACTERS.len())]))
            .collect();
        // A digit keeps the shape apart from a name such as mark.stone.
        if code.bytes().any(|byte| byte.is_ascii_digit()) {
            break code;
        }
    };
    format!("{code}.{}", WORDS[rng.random_range(0..WORDS.len())])
}

fn not_found() -> AppError {
    AppError::NotFound("Masked address not found.".into())
}

pub mod service {
    use super::*;
    use std::collections::BTreeSet;

    use crate::account::service::deletion_pending;
    use crate::db::entities::{mail_directory_entry, mail_masked_address::Model};
    use crate::integrations::stalwart::admin::Admin;
    use crate::mail::queries::{ProvisioningLock, acquire_provisioning_lock, entry_by_user};
    use crate::mail::service::upstream;

    pub async fn list(
        state: &AppState,
        user: &RouteUser,
    ) -> Result<MailMaskedAddressList, AppError> {
        let rows = queries::list(&state.db, &user.id).await?;
        Ok(MailMaskedAddressList {
            addresses: rows.into_iter().map(dto).collect(),
        })
    }

    pub async fn create(
        state: &AppState,
        user: &RouteUser,
        request: CreateMailMaskedAddressRequest,
    ) -> Result<MailMaskedAddress, AppError> {
        let (lock, mailbox) = begin(state, &user.id).await?;
        if let Some(made) = queries::any(&state.db, &request.id).await? {
            if made.user_id != user.id {
                return Err(AppError::Conflict("That address id is taken.".into()));
            }
            // The form came again because the first answer got lost, and may say something else by now.
            queries::unsettle(&state.db, &mailbox.id).await?;
            return queries::rewrite(&state.db, &user.id, request)
                .await
                .map(dto);
        }
        let rows = queries::list(&state.db, &user.id).await?;
        if rows.len() >= MAX_PER_ACCOUNT {
            return Err(AppError::MaskedAddressLimit);
        }
        let name = queries::take_name(&state.db, &mailbox.domain).await?;
        let mut wanted = delivering(&rows);
        wanted.insert(&name);
        let checked_at = apply(state, &mailbox, &lock, &wanted).await?;
        let email = format!("{name}@{}", mailbox.domain);
        let made = queries::insert(&state.db, &user.id, email, request).await?;
        queries::settled(&state.db, &mailbox.id, checked_at).await?;
        Ok(dto(made))
    }

    pub async fn update(
        state: &AppState,
        user: &RouteUser,
        id: &str,
        request: UpdateMailMaskedAddressRequest,
    ) -> Result<MailMaskedAddress, AppError> {
        let (lock, mailbox) = begin(state, &user.id).await?;
        let mut rows = queries::list(&state.db, &user.id).await?;
        let row = rows
            .iter_mut()
            .find(|row| row.id == id)
            .ok_or_else(not_found)?;
        let unsure = mailbox.masked_checked_at.is_none();
        let switched = request
            .enabled
            .is_some_and(|on| on != row.enabled || unsure);
        row.enabled = request.enabled.unwrap_or(row.enabled);
        if !switched {
            return queries::update(&state.db, &user.id, id, request)
                .await
                .map(dto);
        }
        let checked_at = apply(state, &mailbox, &lock, &delivering(&rows)).await?;
        let updated = queries::update(&state.db, &user.id, id, request).await?;
        queries::settled(&state.db, &mailbox.id, checked_at).await?;
        Ok(dto(updated))
    }

    pub async fn delete(
        state: &AppState,
        user: &RouteUser,
        id: &str,
    ) -> Result<SuccessMessage, AppError> {
        let (lock, mailbox) = begin(state, &user.id).await?;
        let mut rows = queries::list(&state.db, &user.id).await?;
        let before = rows.len();
        rows.retain(|row| row.id != id);
        if rows.len() == before {
            return Err(not_found());
        }
        let checked_at = apply(state, &mailbox, &lock, &delivering(&rows)).await?;
        queries::remove(&state.db, &user.id, id).await?;
        queries::settled(&state.db, &mailbox.id, checked_at).await?;
        Ok(SuccessMessage {
            success: true,
            message: "Address deleted".into(),
        })
    }

    pub async fn settle(state: &AppState) -> Result<(), AppError> {
        let mut failed = 0_u32;
        for user_id in queries::unsettled(&state.db).await? {
            failed += u32::from(settle_one(state, &user_id).await.is_err());
            // A mail server that is away fails for everyone, and the next pass starts elsewhere.
            if failed == 3 {
                break;
            }
        }
        if failed > 0 {
            tracing::warn!(failed, "Masked addresses wait for the mail server");
        }
        Ok(())
    }

    async fn settle_one(state: &AppState, user_id: &str) -> Result<(), AppError> {
        let lock = acquire_provisioning_lock(state, user_id).await?;
        if let Some(mailbox) = entry_by_user(&state.db, user_id).await? {
            let rows = queries::list(&state.db, user_id).await?;
            let checked_at = apply(state, &mailbox, &lock, &delivering(&rows)).await?;
            queries::settled(&state.db, &mailbox.id, checked_at).await?;
        }
        Ok(())
    }

    async fn begin<'a>(
        state: &'a AppState,
        user_id: &str,
    ) -> Result<(ProvisioningLock<'a>, mail_directory_entry::Model), AppError> {
        let lock = acquire_provisioning_lock(state, user_id).await?;
        if deletion_pending(&state.db, user_id).await? {
            return Err(AppError::Conflict("Account deletion is pending.".into()));
        }
        let mailbox = entry_by_user(&state.db, user_id).await?.ok_or_else(|| {
            AppError::Conflict("This Solace account does not have a mailbox yet.".into())
        })?;
        Ok((lock, mailbox))
    }

    fn delivering(rows: &[Model]) -> BTreeSet<&str> {
        let now = instant::now();
        rows.iter()
            .filter(|row| row.enabled && row.expires_at.is_none_or(|at| at > now))
            .filter_map(|row| row.email.split('@').next())
            .collect()
    }

    /// Gives the mailbox exactly these masked aliases. Callers store a change only after this, so after a lost answer `settle` puts back what is stored.
    async fn apply(
        state: &AppState,
        mailbox: &mail_directory_entry::Model,
        _lock: &ProvisioningLock<'_>,
        wanted: &BTreeSet<&str>,
    ) -> Result<time::PrimitiveDateTime, AppError> {
        let checked_at = instant::now();
        queries::unsettle(&state.db, &mailbox.id).await?;
        let admin = Admin::new(state);
        let change = admin.set_masked_aliases(mailbox, wanted);
        tokio::time::timeout(MAIL_SERVER_TIMEOUT, change)
            .await
            .map_err(|_| AppError::Upstream {
                status: axum::http::StatusCode::GATEWAY_TIMEOUT,
                message: "The mail server did not answer in time.".into(),
            })?
            .map_err(upstream)?;
        Ok(checked_at)
    }

    fn dto(row: Model) -> MailMaskedAddress {
        MailMaskedAddress {
            id: row.id,
            email: row.email,
            enabled: row.enabled,
            encrypted_details: row.encrypted_details,
            expires_at: row.expires_at.map(instant::iso),
        }
    }
}

pub(super) mod queries {
    use super::*;
    use crate::db::entities::mail_masked_address::{ActiveModel, Column, Entity, Model};
    use crate::db::entities::{mail_directory_entry as mailbox, mail_masked_address_name as name};
    use sea_orm::ActiveValue::{NotSet, Set};
    use sea_orm::sea_query::{Expr, OnConflict};
    use sea_orm::{
        ActiveModelTrait, ColumnTrait, Condition, ConnectionTrait, DbErr, EntityTrait, QueryFilter,
        QueryOrder, QuerySelect,
    };

    pub async fn any<C: ConnectionTrait>(db: &C, id: &str) -> Result<Option<Model>, DbErr> {
        Entity::find_by_id(id.to_owned()).one(db).await
    }

    /// Newest first.
    pub async fn list<C: ConnectionTrait>(db: &C, user_id: &str) -> Result<Vec<Model>, DbErr> {
        Entity::find()
            .filter(Column::UserId.eq(user_id))
            .order_by_desc(Column::CreatedAt)
            .order_by_asc(Column::Id)
            .all(db)
            .await
    }

    /// Draws a local part nobody ever had at the domain and keeps it.
    pub async fn take_name<C: ConnectionTrait>(db: &C, domain: &str) -> Result<String, AppError> {
        for _ in 0..8 {
            let local_part = random_local_part();
            let taken = name::Entity::insert(name::ActiveModel {
                email: Set(format!("{local_part}@{domain}")),
            })
            .on_conflict(
                OnConflict::column(name::Column::Email)
                    .do_nothing()
                    .to_owned(),
            )
            .exec_without_returning(db)
            .await?;
            if taken == 1 {
                return Ok(local_part);
            }
        }
        Err(AppError::Internal("No free masked address found.".into()))
    }

    pub async fn insert<C: ConnectionTrait>(
        db: &C,
        user_id: &str,
        email: String,
        request: CreateMailMaskedAddressRequest,
    ) -> Result<Model, DbErr> {
        ActiveModel {
            id: Set(request.id),
            user_id: Set(user_id.to_owned()),
            email: Set(email),
            encrypted_details: Set(request.encrypted_details),
            enabled: Set(true),
            expires_at: Set(expiry(request.expires_in_days)),
            ..Default::default()
        }
        .insert(db)
        .await
    }

    pub async fn rewrite<C: ConnectionTrait>(
        db: &C,
        user_id: &str,
        request: CreateMailMaskedAddressRequest,
    ) -> Result<Model, AppError> {
        let row = ActiveModel {
            encrypted_details: Set(request.encrypted_details),
            expires_at: Set(expiry(request.expires_in_days)),
            ..Default::default()
        };
        write(db, user_id, &request.id, row).await
    }

    /// Only ever the owner's row, also when the connection holding the lock was lost on the way.
    async fn write<C: ConnectionTrait>(
        db: &C,
        user_id: &str,
        id: &str,
        mut row: ActiveModel,
    ) -> Result<Model, AppError> {
        row.updated_at = Set(instant::now());
        Entity::update_many()
            .set(row)
            .filter(Column::Id.eq(id))
            .filter(Column::UserId.eq(user_id))
            .exec_with_returning(db)
            .await?
            .pop()
            .ok_or_else(not_found)
    }

    fn expiry(days: Option<i32>) -> Option<time::PrimitiveDateTime> {
        days.map(|days| instant::now() + time::Duration::days(i64::from(days)))
    }

    pub async fn update<C: ConnectionTrait>(
        db: &C,
        user_id: &str,
        id: &str,
        request: UpdateMailMaskedAddressRequest,
    ) -> Result<Model, AppError> {
        let row = ActiveModel {
            enabled: request.enabled.map_or(NotSet, Set),
            encrypted_details: request
                .encrypted_details
                .map_or(NotSet, |details| Set(Some(details))),
            ..Default::default()
        };
        write(db, user_id, id, row).await
    }

    pub async fn remove<C: ConnectionTrait>(db: &C, user_id: &str, id: &str) -> Result<(), DbErr> {
        Entity::delete_many()
            .filter(Column::Id.eq(id))
            .filter(Column::UserId.eq(user_id))
            .exec(db)
            .await?;
        Ok(())
    }

    /// Until the next `settled`, nobody knows which masked addresses the mailbox receives.
    pub async fn unsettle<C: ConnectionTrait>(db: &C, mailbox_id: &str) -> Result<(), DbErr> {
        checked(db, mailbox_id, None).await
    }

    /// The mailbox received exactly the stored addresses at `checked_at`.
    pub async fn settled<C: ConnectionTrait>(
        db: &C,
        mailbox_id: &str,
        checked_at: time::PrimitiveDateTime,
    ) -> Result<(), DbErr> {
        checked(db, mailbox_id, Some(checked_at)).await
    }

    async fn checked<C: ConnectionTrait>(
        db: &C,
        mailbox_id: &str,
        at: Option<time::PrimitiveDateTime>,
    ) -> Result<(), DbErr> {
        mailbox::Entity::update_many()
            .col_expr(mailbox::Column::MaskedCheckedAt, Expr::value(at))
            .filter(mailbox::Column::Id.eq(mailbox_id))
            .exec(db)
            .await?;
        Ok(())
    }

    /// Owners of mailboxes that may differ from what is stored, with an address that expired since the last look or due for one, in random order so one that keeps failing holds up nobody.
    pub async fn unsettled<C: ConnectionTrait>(db: &C) -> Result<Vec<String>, DbErr> {
        let now = instant::now();
        let expired_since = Expr::cust_with_values(
            "EXISTS (SELECT 1 FROM mail_masked_address a WHERE a.user_id = mail_directory_entry.user_id AND a.enabled AND a.expires_at <= $1 AND a.expires_at > mail_directory_entry.masked_checked_at)",
            [now],
        );
        mailbox::Entity::find()
            .select_only()
            .column(mailbox::Column::UserId)
            .filter(mailbox::Column::UserId.is_not_null())
            .filter(
                Condition::any()
                    .add(mailbox::Column::MaskedCheckedAt.is_null())
                    .add(mailbox::Column::MaskedCheckedAt.lt(now - COMPARE_EVERY))
                    .add(expired_since),
            )
            .order_by_asc(Expr::cust("random()"))
            .into_tuple()
            .all(db)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_word_makes_an_address_nobody_can_choose_at_sign_up() {
        let unique: std::collections::HashSet<_> = WORDS.iter().collect();
        assert_eq!(unique.len(), WORDS.len());
        assert!(WORDS.len() > 500);
        for word in WORDS.iter() {
            assert!((3..=6).contains(&word.len()), "{word}");
            assert!(word.bytes().all(|c| c.is_ascii_lowercase()), "{word}");
        }
        for _ in 0..500 {
            let name = random_local_part();
            assert!(crate::addresses::is_masked_local_part(&name), "{name}");
        }
    }
}
