//! Better Auth's internal adapter over the existing tables: users, credential accounts, sessions, verifications and passkeys.

use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, EntityTrait,
    IntoActiveModel, ModelTrait, QueryFilter, QueryOrder, Set, TransactionTrait,
};

use super::api::generate_id;
use super::cookies::SESSION_LIFETIME_SECONDS;
use crate::db::entities::{account, passkey, push_device, session, user, verification};
use crate::e2ee;
use crate::e2ee::service::PasswordKeys;
use crate::instant;

/// A session that is not remembered lasts a day, as Better Auth's `createSession(..., dontRememberMe)` does.
const DONT_REMEMBER_SECONDS: i64 = 24 * 60 * 60;

pub async fn find_user<C: ConnectionTrait>(
    db: &C,
    id: &str,
) -> Result<Option<user::Model>, sea_orm::DbErr> {
    user::Entity::find_by_id(id).one(db).await
}

/// `updateUser` without an image, which goes through `profiles::avatars`.
pub async fn update_user<C: ConnectionTrait>(
    db: &C,
    found: user::Model,
    name: Option<String>,
) -> Result<user::Model, sea_orm::DbErr> {
    let mut updated = found.into_active_model();
    if let Some(name) = name {
        updated.name = Set(name);
    }
    updated.update(db).await
}

pub async fn set_password<C: ConnectionTrait>(
    db: &C,
    credential: account::Model,
    hash: String,
) -> Result<(), sea_orm::DbErr> {
    let mut updated = credential.into_active_model();
    updated.password = Set(Some(hash));
    updated.update(db).await.map(|_| ())
}

pub enum PasswordChange {
    Changed,
    InvalidCredential,
    EnvelopeRequired,
    RecoveryRequired,
    KeyVersionMismatch,
}

/// The new hash and, when the client sent one, the envelope wrapped with the new password, both or neither.
pub async fn change_password(
    db: &DatabaseConnection,
    credential: account::Model,
    hash: String,
    envelope: Option<PasswordKeys>,
    current_token: Option<&str>,
    kept_push: Option<&str>,
) -> Result<PasswordChange, sea_orm::DbErr> {
    let user_id = credential.user_id.clone();
    let transaction = db.begin().await?;
    e2ee::service::lock_account(&transaction, &user_id).await?;
    if credential_account(&transaction, &user_id)
        .await?
        .and_then(|current| current.password)
        != credential.password
    {
        return Ok(PasswordChange::InvalidCredential);
    }
    if envelope.is_none() && e2ee::service::has_password_envelope(&transaction, &user_id).await? {
        return Ok(PasswordChange::EnvelopeRequired);
    }
    if envelope.is_some() && e2ee::service::requires_key_recovery(&transaction, &user_id).await? {
        return Ok(PasswordChange::RecoveryRequired);
    }
    if let Some(keys) = &envelope
        && e2ee::service::envelope_key_version(&transaction, &user_id)
            .await?
            .is_some_and(|version| version != keys.key_version)
    {
        return Ok(PasswordChange::KeyVersionMismatch);
    }
    set_password(&transaction, credential, hash).await?;
    if let Some(keys) = envelope {
        e2ee::service::store_password_keys(&transaction, &user_id, keys).await?;
    }
    if current_token.is_some() {
        end_access(&transaction, &user_id, current_token, kept_push).await?;
    }
    transaction.commit().await?;
    Ok(PasswordChange::Changed)
}

pub async fn find_user_by_email<C: ConnectionTrait>(
    db: &C,
    email: &str,
) -> Result<Option<user::Model>, sea_orm::DbErr> {
    user::Entity::find()
        .filter(user::Column::Email.eq(email))
        .one(db)
        .await
}

/// The `credential` account whose `account_id` is the user id, where the password hash lives.
pub async fn credential_account<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Option<account::Model>, sea_orm::DbErr> {
    account::Entity::find()
        .filter(account::Column::UserId.eq(user_id))
        .filter(account::Column::ProviderId.eq("credential"))
        .filter(account::Column::AccountId.eq(user_id))
        .one(db)
        .await
}

pub async fn accounts<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Vec<account::Model>, sea_orm::DbErr> {
    account::Entity::find()
        .filter(account::Column::UserId.eq(user_id))
        .order_by_asc(account::Column::CreatedAt)
        .all(db)
        .await
}

pub async fn create_user<C: ConnectionTrait>(
    db: &C,
    email: &str,
    name: &str,
) -> Result<user::Model, sea_orm::DbErr> {
    let now = instant::now();
    user::ActiveModel {
        id: Set(generate_id()),
        name: Set(name.to_owned()),
        email: Set(email.to_owned()),
        email_verified: Set(false),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await
}

pub async fn link_credential<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    password_hash: &str,
) -> Result<account::Model, sea_orm::DbErr> {
    let now = instant::now();
    account::ActiveModel {
        id: Set(generate_id()),
        account_id: Set(user_id.to_owned()),
        provider_id: Set("credential".into()),
        user_id: Set(user_id.to_owned()),
        password: Set(Some(password_hash.to_owned())),
        created_at: Set(now),
        updated_at: Set(now),
        ..Default::default()
    }
    .insert(db)
    .await
}

/// A new session; the client IP and user agent are never stored (`stripSessionClientMetadata`).
pub async fn create_session<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    dont_remember: bool,
) -> Result<session::Model, sea_orm::DbErr> {
    let now = instant::now();
    let lifetime = if dont_remember {
        DONT_REMEMBER_SECONDS
    } else {
        SESSION_LIFETIME_SECONDS
    };
    session::ActiveModel {
        id: Set(generate_id()),
        token: Set(generate_id()),
        user_id: Set(user_id.to_owned()),
        expires_at: Set(now + instant::seconds(lifetime)),
        created_at: Set(now),
        updated_at: Set(now),
        ip_address: Set(None),
        user_agent: Set(None),
    }
    .insert(db)
    .await
}

pub(super) struct GuardFacts {
    pub has_passkeys: bool,
    pub deletion_pending: bool,
    pub key_version: i32,
}

/// Read all guard decisions from one snapshot after session renewal.
pub(super) async fn guard_facts<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<GuardFacts, sea_orm::DbErr> {
    let row = db.query_one_raw(sea_orm::Statement::from_sql_and_values(
        db.get_database_backend(),
        r#"SELECT EXISTS(SELECT 1 FROM passkey WHERE "userId" = $1) AS has_passkeys,
                  EXISTS(SELECT 1 FROM account_deletion WHERE user_id = $1) AS deletion_pending,
                  COALESCE((SELECT key_version FROM user_encryption_password WHERE user_id = $1), 1) AS key_version"#,
        [user_id.into()],
    )).await?.ok_or_else(|| sea_orm::DbErr::RecordNotFound("guard facts".into()))?;
    Ok(GuardFacts {
        has_passkeys: row.try_get("", "has_passkeys")?,
        deletion_pending: row.try_get("", "deletion_pending")?,
        key_version: row.try_get("", "key_version")?,
    })
}

/// `findSession`: the session row and its user, expired or not.
pub async fn find_session_with_user<C: ConnectionTrait>(
    db: &C,
    token: &str,
) -> Result<Option<(session::Model, Option<user::Model>)>, sea_orm::DbErr> {
    session::Entity::find()
        .filter(session::Column::Token.eq(token))
        .find_also_related(user::Entity)
        .one(db)
        .await
}

pub async fn find_session<C: ConnectionTrait>(
    db: &C,
    token: &str,
) -> Result<Option<session::Model>, sea_orm::DbErr> {
    session::Entity::find()
        .filter(session::Column::Token.eq(token))
        .one(db)
        .await
}

pub async fn delete_session<C: ConnectionTrait>(db: &C, token: &str) -> Result<(), sea_orm::DbErr> {
    session::Entity::delete_many()
        .filter(session::Column::Token.eq(token))
        .exec(db)
        .await
        .map(|_| ())
}

/// The one way to end an account's access in the database: its sessions and pushes, but the caller's session and device (`kept_push`, a token hash) when it stays signed in.
pub async fn end_access<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    kept_token: Option<&str>,
    kept_push: Option<&str>,
) -> Result<(), sea_orm::DbErr> {
    let mut sessions = session::Entity::delete_many().filter(session::Column::UserId.eq(user_id));
    if let Some(token) = kept_token {
        sessions = sessions.filter(session::Column::Token.ne(token));
    }
    sessions.exec(db).await?;
    // A signed-out device could still open a reminder's title.
    let mut pushes =
        push_device::Entity::delete_many().filter(push_device::Column::UserId.eq(user_id));
    if let Some(hash) = kept_push {
        pushes = pushes.filter(push_device::Column::TokenHash.ne(hash));
    }
    pushes.exec(db).await.map(|_| ())
}

/// `end_access` in a transaction of its own.
pub async fn sign_out_elsewhere(
    db: &DatabaseConnection,
    user_id: &str,
    kept_token: Option<&str>,
    kept_push: Option<&str>,
) -> Result<(), sea_orm::DbErr> {
    let transaction = db.begin().await?;
    end_access(&transaction, user_id, kept_token, kept_push).await?;
    transaction.commit().await
}

/// The user's sessions that have not expired.
pub async fn active_sessions<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Vec<session::Model>, sea_orm::DbErr> {
    let now = instant::now();
    session::Entity::find()
        .filter(session::Column::UserId.eq(user_id))
        .filter(session::Column::ExpiresAt.gt(now))
        .order_by_asc(session::Column::CreatedAt)
        .all(db)
        .await
}

pub async fn create_verification<C: ConnectionTrait>(
    db: &C,
    identifier: &str,
    value: String,
    lifetime_seconds: i64,
) -> Result<(), sea_orm::DbErr> {
    let now = instant::now();
    verification::ActiveModel {
        id: Set(generate_id()),
        identifier: Set(identifier.to_owned()),
        value: Set(value),
        expires_at: Set(now + instant::seconds(lifetime_seconds)),
        created_at: Set(Some(now)),
        updated_at: Set(Some(now)),
    }
    .insert(db)
    .await
    .map(|_| ())
}

/// An unexpired verification value, left in place.
pub async fn find_verification<C: ConnectionTrait>(
    db: &C,
    identifier: &str,
) -> Result<Option<verification::Model>, sea_orm::DbErr> {
    verification::Entity::find()
        .filter(verification::Column::Identifier.eq(identifier))
        .filter(verification::Column::ExpiresAt.gte(instant::now()))
        .one(db)
        .await
}

/// `consumeVerificationValue`: one DELETE takes every row for the identifier, so concurrent requests consume it once.
pub async fn consume_verification<C: ConnectionTrait>(
    db: &C,
    identifier: &str,
) -> Result<Option<verification::Model>, sea_orm::DbErr> {
    let rows = verification::Entity::delete_many()
        .filter(verification::Column::Identifier.eq(identifier))
        .exec_with_returning(db)
        .await?;
    let now = instant::now();
    Ok(rows
        .into_iter()
        .max_by_key(|row| row.created_at)
        .filter(|row| row.expires_at >= now))
}

pub async fn user_passkeys<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Vec<passkey::Model>, sea_orm::DbErr> {
    passkey::Entity::find()
        .filter(passkey::Column::UserId.eq(user_id))
        .order_by_asc(passkey::Column::CreatedAt)
        .all(db)
        .await
}

pub async fn passkey_by_id<C: ConnectionTrait>(
    db: &C,
    id: &str,
) -> Result<Option<passkey::Model>, sea_orm::DbErr> {
    passkey::Entity::find_by_id(id).one(db).await
}

/// The passkey a WebAuthn assertion names, with its owner.
pub async fn passkey_by_credential<C: ConnectionTrait>(
    db: &C,
    credential_id: &str,
) -> Result<Option<(passkey::Model, Option<user::Model>)>, sea_orm::DbErr> {
    passkey::Entity::find()
        .filter(passkey::Column::CredentialId.eq(credential_id))
        .find_also_related(user::Entity)
        .one(db)
        .await
}

pub(super) struct Registered {
    pub credential_id: String,
    pub public_key: String,
    pub counter: u32,
    pub device_type: &'static str,
    pub backed_up: bool,
    pub aaguid: String,
    pub transports: String,
}

pub(super) async fn insert_passkey<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    name: Option<String>,
    registered: Registered,
) -> Result<passkey::Model, sea_orm::DbErr> {
    passkey::ActiveModel {
        id: Set(generate_id()),
        name: Set(name.filter(|name| !name.is_empty())),
        public_key: Set(registered.public_key),
        user_id: Set(user_id.to_owned()),
        credential_id: Set(registered.credential_id),
        counter: Set(i32::try_from(registered.counter).unwrap_or(i32::MAX)),
        device_type: Set(registered.device_type.into()),
        backed_up: Set(registered.backed_up),
        transports: Set(Some(registered.transports)),
        created_at: Set(Some(instant::now())),
        aaguid: Set(Some(registered.aaguid)),
    }
    .insert(db)
    .await
}

pub async fn set_passkey_counter<C: ConnectionTrait>(
    db: &C,
    row: passkey::Model,
    counter: i32,
) -> Result<(), sea_orm::DbErr> {
    let mut stored = row.into_active_model();
    stored.counter = Set(counter);
    stored.update(db).await.map(|_| ())
}

pub async fn rename_passkey<C: ConnectionTrait>(
    db: &C,
    row: passkey::Model,
    name: String,
) -> Result<passkey::Model, sea_orm::DbErr> {
    let mut renamed = row.into_active_model();
    renamed.name = Set(Some(name));
    renamed.update(db).await
}

pub async fn delete_passkey<C: ConnectionTrait>(
    db: &C,
    row: passkey::Model,
) -> Result<(), sea_orm::DbErr> {
    row.delete(db).await.map(|_| ())
}
