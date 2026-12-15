//! `/api/e2ee` handlers.

use axum::Json;
use axum::extract::{Path, State};
use solace_api_types::SuccessMessage;
use solace_api_types::e2ee::{
    E2eeBootstrap, EncryptionDevice, EncryptionMigrationStatus, EncryptionUpgrades,
    MigrateAccountKeysRequest, PasswordEnvelope, PasswordEnvelopeRequest, RecoveryKitRequest,
    RecoveryKitStatus, RegisterDeviceRequest, ResealRetainedContentRequest, ResetSnapshot,
    RetainedContentEnvelope, RetainedContentInventory, RetainedContentKind, RetainedContentQuery,
};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::{recovery, service, upgrades};
use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::{ValidJson, ValidQuery};
use crate::http::rate_limit::{self, Limit};
use crate::http::zod;
use crate::request_schema;
use crate::state::AppState;

const DELETE_DEVICE_LIMIT: Limit = Limit::per_minute(30);
/// Each store checks the password, so it shares the hashing slots every sign-in needs.
const CREDENTIAL_PROOF_LIMIT: Limit = Limit::per_minute(5);

request_schema!(RegisterDeviceRequest => zod::object([
    ("deviceId", zod::string().min(1).max(128)),
    ("deviceLabel", zod::string().max(120).optional()),
    ("publicKey", zod::string().min(1).max(32768)),
    ("publicKeyAlgorithm", zod::string().max(64).optional()),
    ("wrappedAccountKey", zod::string().min(1).max(32768).optional()),
    ("wrappedSearchKey", zod::string().min(1).max(32768).optional()),
    ("wrapAlgorithm", zod::string().max(64).optional()),
    ("keyVersion", zod::number().int().min(1).max(2).optional()),
]).strict());

request_schema!(PasswordEnvelopeRequest => zod::object([
    ("expectedKdfSalt", zod::string().min(1).optional()),
    ("expectedWrappedAccountKey", zod::string().min(1).optional()),
    ("createOnly", zod::boolean().optional()),
    ("enrollmentAuthKey", zod::string().min(1).max(64).optional()),
    ("kdfAlgorithm", zod::string().max(64).optional()),
    ("kdfSalt", zod::string().min(1).max(512)),
    ("kdfIterations", zod::number().int().min(1).max(crate::crypto_policy::PASSWORD_PBKDF2_MAX).optional()),
    ("kdfMemoryKiB", zod::number().int().min(crate::crypto_policy::PASSWORD_MEMORY_MIN).max(crate::crypto_policy::PASSWORD_MEMORY_MAX).optional()),
    ("kdfParallelism", zod::number().int().min(crate::crypto_policy::PASSWORD_LANES_MIN).max(crate::crypto_policy::PASSWORD_LANES_MAX).optional()),
    ("wrappedAccountKey", zod::string().min(1).max(32768)),
    ("wrappedSearchKey", zod::string().min(1).max(32768)),
    ("wrapAlgorithm", zod::string().max(64).optional()),
    ("keyVersion", zod::number().int().min(1).max(2).optional()),
]).strict());

request_schema!(RecoveryKitRequest => zod::object([
    ("currentPassword", zod::string().min(1).max(128)),
    ("recoveryAuthKey", zod::string().min(1).max(64)),
    ("wrappedAccountKey", zod::string().min(1).max(32768)),
    ("wrappedSearchKey", zod::string().min(1).max(32768)),
    ("keyVersion", zod::number().int().min(1).max(2).optional()),
]).strict());

request_schema!(MigrateAccountKeysRequest => zod::object([
    ("expectedKdfSalt", zod::string().min(1).max(512)),
    ("expectedWrappedAccountKey", zod::string().min(1).max(32768)),
    ("passwordEnvelope", PasswordEnvelopeRequest::schema().clone()),
]).strict());

request_schema!(RetainedContentEnvelope => zod::object([
    ("version", zod::number().int().min(2).max(2)),
    ("algorithm", zod::enumeration(&["AES-GCM"])),
    ("iv", zod::string().min(1).max(65_536)),
    ("ciphertext", zod::string().min(1).max(65_536)),
]).strict());

request_schema!(RetainedContentQuery => zod::object([
    ("afterKind", zod::enumeration(&["calendarName", "categoryName", "appSettings", "mailSettings", "recentContacts", "subscriptionUrl", "trashEvent", "reminderTitle", "reminderLead", "trashReminderTitle", "trashReminderLead"]).optional()),
    ("afterId", zod::string().min(1).max(128).optional()),
]).strict());

request_schema!(ResealRetainedContentRequest => zod::object([
    ("kind", zod::enumeration(&["calendarName", "categoryName", "appSettings", "mailSettings", "recentContacts", "subscriptionUrl", "trashEvent", "reminderTitle", "reminderLead", "trashReminderTitle", "trashReminderLead"])),
    ("id", zod::string().min(1).max(128)),
    ("expectedEncryptedContent", zod::string().min(1).max(65_536)),
    ("encryptionKeyVersion", zod::number().int().min(1).max(1000)),
    ("encryptedContent", zod::union(vec![RetainedContentEnvelope::schema().clone(), zod::string().min(1).max(65_536)])),
]).strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(bootstrap))
        .routes(routes!(migrate_account_keys))
        .routes(routes!(migration_status))
        .routes(routes!(reset_snapshot))
        .routes(routes!(encryption_upgrades))
        .routes(routes!(retained_content, reseal_retained_content))
        .routes(routes!(register_device))
        .routes(routes!(delete_device))
        .routes(routes!(store_password_envelope))
        .routes(routes!(
            recovery_kit,
            store_recovery_kit,
            delete_recovery_kit
        ))
}

/// Owner-only inventory and a bounded batch of historical ciphertext for on-device resealing.
#[utoipa::path(get, path = "/api/e2ee/retained-content", operation_id = "getRetainedContent", tag = "E2EE", params(("afterKind" = Option<RetainedContentKind>, Query), ("afterId" = Option<String>, Query)), responses((status = 200, body = RetainedContentInventory)))]
#[tracing::instrument(skip_all)]
pub async fn retained_content(
    user: RouteUser,
    State(state): State<AppState>,
    ValidQuery(query): ValidQuery<RetainedContentQuery>,
) -> Result<Json<RetainedContentInventory>, AppError> {
    Ok(Json(
        super::retained::inventory(&state, &user, query).await?,
    ))
}

/// Replaces only the ciphertext read by this client; row identity, AAD format and unrelated fields stay unchanged.
#[utoipa::path(put, path = "/api/e2ee/retained-content", operation_id = "resealRetainedContent", tag = "E2EE", request_body = ResealRetainedContentRequest, responses((status = 200, body = SuccessMessage), (status = 409, description = "Content changed or account not migrated")))]
#[tracing::instrument(skip_all)]
pub async fn reseal_retained_content(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<ResealRetainedContentRequest>,
) -> Result<Json<SuccessMessage>, AppError> {
    Ok(Json(super::retained::reseal(&state, &user, body).await?))
}

/// The caller's devices, password envelope and calendars, for unlocking on a device.
#[utoipa::path(get, path = "/api/e2ee/bootstrap", operation_id = "getE2eeBootstrap", tag = "E2EE", responses((status = 200, body = E2eeBootstrap)))]
#[tracing::instrument(skip_all)]
pub async fn bootstrap(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<E2eeBootstrap>, AppError> {
    Ok(Json(service::bootstrap(&state, &user).await?))
}

/// The caller's completed migration state; no account identifiers or content are returned.
#[utoipa::path(get, path = "/api/e2ee/migration", operation_id = "getEncryptionMigrationStatus", tag = "E2EE", responses((status = 200, body = EncryptionMigrationStatus)))]
#[tracing::instrument(skip_all)]
pub async fn migration_status(
    user: RouteUser,
    State(state): State<AppState>,
) -> Result<Json<EncryptionMigrationStatus>, AppError> {
    Ok(Json(service::migration_status(&state, &user).await?))
}

/// Opaque ids of what the caller still stores in an older form, which the client re-seals in the background after unlock.
#[utoipa::path(get, path = "/api/e2ee/upgrades", operation_id = "getEncryptionUpgrades", tag = "E2EE", responses((status = 200, body = EncryptionUpgrades)))]
#[tracing::instrument(skip_all)]
pub async fn encryption_upgrades(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<EncryptionUpgrades>, AppError> {
    Ok(Json(upgrades::report(&state, &user).await?))
}

/// Raw owned calendars, active categories and unsynced events, so a client can re-wrap them on password reset.
#[utoipa::path(get, path = "/api/e2ee/reset-snapshot", operation_id = "getE2eeResetSnapshot", tag = "E2EE", responses((status = 200, body = ResetSnapshot)))]
#[tracing::instrument(skip_all)]
pub async fn reset_snapshot(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<ResetSnapshot>, AppError> {
    Ok(Json(service::reset_snapshot(&state, &user).await?))
}

/// Registers or refreshes this device's wrapping public key and the account keys wrapped to it.
#[utoipa::path(put, path = "/api/e2ee/device", operation_id = "putE2eeDevice", tag = "E2EE", request_body = RegisterDeviceRequest, responses((status = 200, body = EncryptionDevice)))]
#[tracing::instrument(skip_all)]
pub async fn register_device(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<RegisterDeviceRequest>,
) -> Result<Json<EncryptionDevice>, AppError> {
    Ok(Json(service::register_device(&state, &user, body).await?))
}

/// Removes one of the caller's devices by its client-chosen id, as signing out on it does; another user's id is not found.
#[utoipa::path(delete, path = "/api/e2ee/devices/{deviceId}", operation_id = "deleteE2eeDevice", tag = "E2EE", params(("deviceId" = String, Path)), responses((status = 200, body = SuccessMessage), (status = 404, description = "No such device for the caller")))]
#[tracing::instrument(skip_all)]
pub async fn delete_device(
    State(state): State<AppState>,
    user: RouteUser,
    Path(device_id): Path<String>,
) -> Result<Json<SuccessMessage>, AppError> {
    rate_limit::enforce(&state, "e2ee-devices", &user.id, DELETE_DEVICE_LIMIT).await?;
    Ok(Json(
        service::delete_device(&state, &user, &device_id).await?,
    ))
}

/// Stores or rotates the password-wrapped account keys used to unlock a new device.
#[utoipa::path(put, path = "/api/e2ee/password", operation_id = "putE2eePassword", tag = "E2EE", request_body = PasswordEnvelopeRequest, responses((status = 200, body = PasswordEnvelope)))]
#[tracing::instrument(skip_all)]
pub async fn store_password_envelope(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<PasswordEnvelopeRequest>,
) -> Result<Json<PasswordEnvelope>, AppError> {
    if body.enrollment_auth_key.is_some() {
        rate_limit::enforce(
            &state,
            "encryption-enrollment",
            &user.id,
            CREDENTIAL_PROOF_LIMIT,
        )
        .await?;
    }
    Ok(Json(
        service::store_password_envelope(&state, &user, body).await?,
    ))
}

/// Whether the caller has a recovery kit.
#[utoipa::path(get, path = "/api/e2ee/recovery-kit", operation_id = "getRecoveryKit", tag = "E2EE", responses((status = 200, body = RecoveryKitStatus)))]
#[tracing::instrument(skip_all)]
pub async fn recovery_kit(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<RecoveryKitStatus>, AppError> {
    Ok(Json(recovery::status(&state, &user).await?))
}

/// Stores a new recovery kit after checking the current password, replacing any earlier one.
#[utoipa::path(put, path = "/api/e2ee/recovery-kit", operation_id = "putRecoveryKit", tag = "E2EE", request_body = RecoveryKitRequest, responses((status = 200, body = RecoveryKitStatus)))]
#[tracing::instrument(skip_all)]
pub async fn store_recovery_kit(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<RecoveryKitRequest>,
) -> Result<Json<RecoveryKitStatus>, AppError> {
    rate_limit::enforce(&state, "recovery-kit", &user.id, CREDENTIAL_PROOF_LIMIT).await?;
    Ok(Json(recovery::store(&state, &user, body).await?))
}

/// Removes the caller's recovery kit, so it can no longer reset the password.
#[utoipa::path(delete, path = "/api/e2ee/recovery-kit", operation_id = "deleteRecoveryKit", tag = "E2EE", responses((status = 200, body = SuccessMessage), (status = 404, description = "The caller has no recovery kit")))]
#[tracing::instrument(skip_all)]
pub async fn delete_recovery_kit(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<SuccessMessage>, AppError> {
    Ok(Json(recovery::remove(&state, &user).await?))
}

/// Commits a new account-key generation over the legacy envelope the client opened.
#[utoipa::path(put, path = "/api/e2ee/migrate", operation_id = "migrateE2eeAccountKeys", tag = "E2EE", request_body = MigrateAccountKeysRequest, responses((status = 200, body = PasswordEnvelope)))]
#[tracing::instrument(skip_all)]
pub async fn migrate_account_keys(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<MigrateAccountKeysRequest>,
) -> Result<Json<PasswordEnvelope>, AppError> {
    rate_limit::enforce(
        &state,
        "encryption-migration",
        &user.id,
        CREDENTIAL_PROOF_LIMIT,
    )
    .await?;
    Ok(Json(super::migration::migrate(&state, &user, body).await?))
}
