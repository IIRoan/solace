use sea_orm::{ConnectionTrait, EntityTrait, QuerySelect, TransactionTrait};
use solace_api_types::e2ee::{MigrateAccountKeysRequest, PasswordEnvelope};

use super::{queries, service};
use crate::auth::guard::RouteUser;
use crate::db::entities::user;
use crate::error::AppError;
use crate::state::AppState;

pub async fn lock_account<C: ConnectionTrait>(db: &C, user_id: &str) -> Result<(), sea_orm::DbErr> {
    user::Entity::find_by_id(user_id)
        .lock_exclusive()
        .one(db)
        .await?;
    Ok(())
}

// TODO(crypto-maintainers): Retire this v1 upgrade only after the caller and recovery gates in docs/post-quantum-migration.md.
pub async fn migrate(
    state: &AppState,
    owner: &RouteUser,
    request: MigrateAccountKeysRequest,
) -> Result<PasswordEnvelope, AppError> {
    let proof = request.password_envelope.enrollment_auth_key.as_deref();
    if proof.is_some_and(|proof| !crate::auth::password::is_auth_key(proof)) {
        return Err(AppError::field(
            "Only a derived auth key is accepted",
            "enrollmentAuthKey",
        ));
    }
    let credential = crate::auth::store::credential_account(&state.db, &owner.id)
        .await?
        .and_then(|account| account.password);
    let verified = match (proof, credential.as_deref()) {
        (Some(proof), Some(stored)) => crate::auth::password::verify(stored, proof)
            .await
            .map_err(AppError::internal)?,
        _ => false,
    };
    if !verified {
        return Err(AppError::Conflict(
            "Sign in again before migrating encryption.".into(),
        ));
    }
    let keys = service::password_keys(request.password_envelope)?;
    if keys.key_version != 2 {
        return Err(AppError::validation(
            "The new account key must use version 2.",
        ));
    }
    let transaction = state.db.begin().await?;
    lock_account(&transaction, &owner.id).await?;
    if crate::auth::store::credential_account(&transaction, &owner.id)
        .await?
        .and_then(|account| account.password)
        != credential
    {
        return Err(AppError::Conflict(
            "Sign in again before migrating encryption.".into(),
        ));
    }
    let current = queries::password_envelope(&transaction, &owner.id)
        .await?
        .ok_or_else(|| AppError::Conflict("Sign in again before migrating encryption.".into()))?;
    if current.key_version == 2 && current.wrapped_account_key == keys.wrapped_account_key {
        return Ok(service::password_record(current));
    }
    if current.key_version != 1
        || current.kdf_salt != request.expected_kdf_salt
        || current.wrapped_account_key != request.expected_wrapped_account_key
    {
        return Err(AppError::Conflict(
            "Encryption changed on another device. Sign in again.".into(),
        ));
    }
    super::recovery::retire(&transaction, &owner.id, current.key_version).await?;
    let migrated = queries::upsert_password_envelope(&transaction, &owner.id, keys).await?;
    transaction.commit().await?;
    Ok(service::password_record(migrated))
}
