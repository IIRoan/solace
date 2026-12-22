//! `AccountService`: address availability, the auth status and account deletion.

use axum::http::HeaderMap;
use sea_orm::{ConnectionTrait, Statement, TransactionTrait};
use solace_api_types::account::{
    AuthStatus, DeleteAccountResponse, EmailAvailability, EmailAvailabilityCode,
};

use super::queries;
use crate::addresses;
use crate::auth::guard::{
    RouteUser, ensure_password_unchanged, has_passkeys, prove_password, step_up_verified,
};
use crate::auth::session::ActiveSession;
use crate::auth::store;
use crate::e2ee;
use crate::error::AppError;
use crate::invites;
use crate::mail;
use crate::profiles::avatars;
use crate::state::AppState;

pub async fn availability(state: &AppState, email: &str) -> Result<EmailAvailability, AppError> {
    let domain = addresses::normalize(&state.config.stalwart_default_domain);
    let answer = |local_part: Option<String>, normalized_email: String, code, message: &str| {
        EmailAvailability {
            email: email.to_owned(),
            local_part,
            domain: domain.clone(),
            normalized_email,
            available: code == EmailAvailabilityCode::Available,
            code,
            message: message.to_owned(),
        }
    };
    let desired = match desired_address(email, &domain) {
        Ok(desired) => desired,
        Err(invalid) => {
            let code = if invalid.message.contains("reserved") {
                EmailAvailabilityCode::Reserved
            } else {
                EmailAvailabilityCode::InvalidEmail
            };
            return Ok(answer(
                invalid.local_part,
                invalid.normalized_email,
                code,
                &invalid.message,
            ));
        }
    };
    if invites::service::address_taken(state, &desired.normalized_email).await? {
        return Ok(answer(
            Some(desired.local_part),
            desired.normalized_email,
            EmailAvailabilityCode::AlreadyInUse,
            "That email address is already in use.",
        ));
    }
    Ok(answer(
        Some(desired.local_part),
        desired.normalized_email,
        EmailAvailabilityCode::Available,
        "That email address is available.",
    ))
}

pub async fn status(
    state: &AppState,
    headers: &HeaderMap,
    active: Option<ActiveSession>,
) -> Result<AuthStatus, AppError> {
    Ok(match active {
        None => AuthStatus {
            authenticated: false,
            has_passkeys: false,
            requires_passkey_step_up: false,
        },
        Some(active) => {
            let has_passkeys = has_passkeys(state, &active.user.id).await?;
            let verified = step_up_verified(state, headers, &active);
            AuthStatus {
                authenticated: true,
                has_passkeys,
                requires_passkey_step_up: has_passkeys && !verified,
            }
        }
    })
}

/// What a caller hears when a recorded deletion could not finish in its request; the worker finishes it.
const DELETION_STARTED: &str = "Your account is being deleted. One step could not finish yet, so Solace keeps trying until it is done. You do not need to do anything else.";

/// The current password proves the caller is the owner, not just a session, before anything is recorded or removed.
pub async fn delete(
    state: &AppState,
    user: &RouteUser,
    current_password: &str,
) -> Result<DeleteAccountResponse, AppError> {
    let proven = prove_password(&state.db, &user.id, current_password).await?;
    match remove(state, user, Some(&proven)).await {
        // An earlier request may have recorded the deletion this one could not even start on.
        Err(
            error @ (AppError::Upstream { .. } | AppError::Unavailable | AppError::Internal(_)),
        ) if deletion_pending(&state.db, &user.id).await.unwrap_or(false) => Err(started(error)),
        outcome => outcome,
    }
}

fn started(error: AppError) -> AppError {
    AppError::Unfinished {
        message: DELETION_STARTED,
        source: Box::new(error),
    }
}

async fn record_deletion(state: &AppState, user_id: &str, proven: &str) -> Result<(), AppError> {
    let transaction = state.db.begin().await?;
    e2ee::service::lock_account(&transaction, user_id).await?;
    ensure_password_unchanged(&transaction, user_id, proven).await?;
    transaction
        .execute_raw(Statement::from_sql_and_values(
            state.db.get_database_backend(),
            "INSERT INTO account_deletion (user_id) VALUES ($1) ON CONFLICT DO NOTHING",
            [user_id.into()],
        ))
        .await?;
    transaction.commit().await?;
    Ok(())
}

/// Records a proven deletion before external cleanup; without a proof it retries one already recorded, and a failed step stays pending.
async fn remove(
    state: &AppState,
    user: &RouteUser,
    proven: Option<&str>,
) -> Result<DeleteAccountResponse, AppError> {
    let _provisioning = crate::mail::queries::acquire_provisioning_lock(state, &user.id).await?;
    // Read under the lock, so a request that waited for another deletion finds the account gone.
    let existing = store::find_user(&state.db, &user.id)
        .await?
        .ok_or_else(|| AppError::NotFound("User account not found".into()))?;
    let mailbox = queries::mailbox(&state.db, &user.id).await?;
    if let Some(proven) = proven {
        record_deletion(state, &user.id, proven).await?;
    }
    // Read before the mailbox and its directory entry are removed.
    let emails = [Some(existing.email), mailbox.map(|m| m.email)];
    // Known here without asking the database, which may be what failed.
    erase(state, &user.id, emails).await.map_err(started)?;
    tracing::warn!("Deleted user account");
    Ok(DeleteAccountResponse {
        success: true,
        message: "Account deleted successfully".into(),
        deleted_user_id: user.id.clone().into(),
    })
}

/// Every external object and row of a recorded deletion.
async fn erase(
    state: &AppState,
    user_id: &str,
    emails: [Option<String>; 2],
) -> Result<(), AppError> {
    let mut emails: Vec<String> = emails
        .into_iter()
        .flatten()
        .map(|email| email.trim().to_lowercase())
        .filter(|email| !email.is_empty())
        .collect();
    emails.dedup();
    let transaction = state.db.begin().await?;
    avatars::delete_current(state, &transaction, user_id).await?;
    mail::service::delete_mailbox_for_user_locked(state, &transaction, user_id).await?;
    queries::delete_user(&transaction, user_id, &emails).await?;
    transaction.commit().await?;
    Ok(())
}

pub async fn deletion_pending<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<bool, sea_orm::DbErr> {
    Ok(db
        .query_one_raw(Statement::from_sql_and_values(
            db.get_database_backend(),
            "SELECT user_id FROM account_deletion WHERE user_id = $1",
            [user_id.into()],
        ))
        .await?
        .is_some())
}

pub fn start_deletions(state: AppState) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
        loop {
            interval.tick().await;
            if retry_deletions(&state).await.is_err() {
                tracing::warn!("Pending account deletion pass failed");
            }
        }
    })
}

pub async fn retry_deletions(state: &AppState) -> Result<(), AppError> {
    let rows = state.db.query_all_raw(Statement::from_string(state.db.get_database_backend(),
        "SELECT u.id, u.email, u.name FROM account_deletion d JOIN \"user\" u ON u.id = d.user_id ORDER BY d.created_at LIMIT 20")).await?;
    for row in rows {
        let user = RouteUser {
            id: row.try_get("", "id")?,
            email: row.try_get("", "email")?,
            name: row.try_get("", "name")?,
        };
        if !matches!(
            tokio::time::timeout(
                std::time::Duration::from_secs(30),
                remove(state, &user, None)
            )
            .await,
            Ok(Ok(_))
        ) {
            tracing::warn!("Account deletion remains pending");
        }
    }
    Ok(())
}

struct Desired {
    local_part: String,
    normalized_email: String,
}

struct Invalid {
    local_part: Option<String>,
    normalized_email: String,
    message: String,
}

/// `normalizeDesiredSolaceEmailInput`: a handle or a full address on the Solace domain, valid and not reserved.
fn desired_address(value: &str, domain: &str) -> Result<Desired, Invalid> {
    let normalized = addresses::normalize(value);
    let invalid = |local_part: Option<&str>, normalized_email: &str, message: String| Invalid {
        local_part: local_part.map(str::to_owned),
        normalized_email: normalized_email.to_owned(),
        message,
    };
    const CHARACTERS: &str =
        "Use only lowercase letters, numbers, dots, underscores, and hyphens in your Solace email.";
    if normalized.is_empty() {
        return Err(invalid(
            None,
            &normalized,
            format!("Choose your @{domain} email address."),
        ));
    }
    let reserved = |email: &str, local: &str| {
        addresses::is_reserved_system_email(email, Some(domain))
            || addresses::RESERVED_SYSTEM_LOCAL_PARTS.contains(&local)
    };
    if !normalized.contains('@') {
        let address = format!("{normalized}@{domain}");
        if reserved(&address, &normalized) {
            return Err(invalid(
                Some(&normalized),
                &address,
                "That email address is reserved.".into(),
            ));
        }
        if !addresses::LOCAL_PART.is_match(&normalized) {
            return Err(invalid(Some(&normalized), &normalized, CHARACTERS.into()));
        }
        return Ok(Desired {
            local_part: normalized,
            normalized_email: address,
        });
    }
    if !addresses::is_zod_email(&normalized) {
        return Err(invalid(
            None,
            &normalized,
            format!("Enter a valid @{domain} email address."),
        ));
    }
    let (local, input_domain) = normalized.rsplit_once('@').unwrap_or_default();
    if input_domain != domain {
        return Err(invalid(
            Some(local),
            &normalized,
            format!("Use your @{domain} email address for Solace sign-up."),
        ));
    }
    if !addresses::LOCAL_PART.is_match(local) {
        return Err(invalid(Some(local), &normalized, CHARACTERS.into()));
    }
    if reserved(&normalized, local) {
        return Err(invalid(
            Some(local),
            &normalized,
            "That email address is reserved.".into(),
        ));
    }
    Ok(Desired {
        local_part: local.to_owned(),
        normalized_email: normalized.clone(),
    })
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, Statement};

    use super::*;
    use crate::db::scratch::ScratchDatabase;
    use crate::integrations::storage::tests::LocalBucket;
    use crate::profiles::avatars::tests::state_with_bucket;

    const USER: &str = "account-test-user";

    fn route_user() -> RouteUser {
        RouteUser {
            id: USER.into(),
            email: "account-test@example.com".into(),
            name: "Account Test".into(),
        }
    }

    async fn users(state: &AppState) -> i64 {
        state
            .db
            .query_one_raw(Statement::from_string(
                state.db.get_database_backend(),
                format!("SELECT count(*) AS n FROM \"user\" WHERE id = '{USER}'"),
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get("", "n")
            .unwrap()
    }

    #[tokio::test]
    async fn deleting_a_vanished_account_is_not_found() {
        let database = ScratchDatabase::create().await;
        let state = state_with_bucket(&database, &LocalBucket::default()).await;
        let error = remove(&state, &route_user(), None).await.unwrap_err();
        assert!(
            matches!(&error, AppError::NotFound(message) if message == "User account not found"),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn a_failed_avatar_deletion_keeps_the_account() {
        let database = ScratchDatabase::create().await;
        let bucket = LocalBucket::default();
        let state = state_with_bucket(&database, &bucket).await;
        state
            .db
            .execute_unprepared(&format!(
                "INSERT INTO \"user\" (id, name, email, email_verified, avatar_id, created_at, updated_at) \
                 VALUES ('{USER}', 'Account Test', 'account-test@example.com', true, 'current', now(), now())"
            ))
            .await
            .unwrap();
        bucket.seed("current");
        bucket
            .fail_deletes
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let error = remove(&state, &route_user(), None).await.unwrap_err();
        assert!(matches!(error, AppError::Unfinished { .. }), "{error:?}");
        assert_eq!(users(&state).await, 1);
        assert!(bucket.ids().contains("current"));
    }
}
