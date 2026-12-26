//! `routes/mail-account.ts` and the account half of `routes/mail.ts`: mailbox status, bootstrap, vault backups, the public config, the key directory and mail tokens.

use std::time::Duration;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use solace_api_types::mail::{
    MailAccessToken, MailAccountStatus, MailBootstrapRequest, MailConfig, MailDirectoryKey,
    MailKeyRotationRequest, MailSignup, MailVaultBackup, MailVaultBackupRequest,
};
use solace_api_types::{ErrorCode, SuccessMessage};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::service;
use crate::auth::guard::{MaybeSession, RouteUser};
use crate::crypto_policy as policy;
use crate::error::{AppError, plain_error};
use crate::http::client_ip::client_ip;
use crate::http::extract::ValidJson;
use crate::http::rate_limit::{self, Limit};
use crate::http::zod::{self, Schema};
use crate::request_schema;
use crate::state::AppState;
use crate::telemetry;

const DIRECTORY_KEY_LIMIT: Limit = Limit {
    requests: 60,
    window: Duration::from_secs(60),
};

fn kdf_params() -> Schema {
    zod::object([
        ("saltB64", zod::string().min(1).max(512)),
        (
            "memoryKiB",
            zod::number()
                .int()
                .min(policy::MAIL_MEMORY_MIN)
                .max(policy::MAIL_MEMORY_MAX),
        ),
        (
            "iterations",
            zod::number()
                .int()
                .min(policy::MAIL_PASSES_MIN)
                .max(policy::MAIL_PASSES_MAX),
        ),
        (
            "parallelism",
            zod::number()
                .int()
                .min(policy::MAIL_LANES_MIN)
                .max(policy::MAIL_LANES_MAX),
        ),
    ])
    .strict()
}

request_schema!(MailBootstrapRequest => zod::object([
    ("publicKeyArmored", zod::string().min(1).max(policy::PUBLIC_KEY_MAX_CHARS)),
    ("fingerprint", zod::string().min(16).max(128)),
    ("algorithm", zod::string().min(1).max(32)),
    ("createdAt", zod::string().min(1).max(64)),
    ("vaultVersion", zod::number().int().min(3).max(3)),
    ("encryptedVaultB64", zod::string().min(1).max(500_000)),
    ("kdf", zod::string().min(1).max(32)),
    ("kdfParams", kdf_params()),
    ("wrappedSecret", zod::string().min(1).max(8_000)),
    ("wrapAlgorithm", zod::string().min(1).max(64).nullish()),
]).strict());

request_schema!(MailVaultBackupRequest => zod::object([
    ("vaultVersion", zod::number().int().min(3).max(3)),
    ("encryptedVaultB64", zod::string().min(1).max(500_000)),
    ("kdf", zod::string().min(1).max(32)),
    ("kdfParams", kdf_params()),
    ("wrappedSecret", zod::string().min(1).max(8_000).optional()),
    ("wrapAlgorithm", zod::string().min(1).max(64).nullish()),
    ("expectedEncryptedVaultB64", zod::string().min(1).max(500_000).optional()),
]).strict());

request_schema!(MailKeyRotationRequest => zod::object([
    ("publicKeyArmored", zod::string().min(1).max(policy::PUBLIC_KEY_MAX_CHARS)),
    ("fingerprint", zod::string().min(16).max(128)),
    ("createdAt", zod::string().min(1).max(64)),
    ("vaultVersion", zod::number().int().min(3).max(3)),
    ("encryptedVaultB64", zod::string().min(1).max(500_000)),
    ("kdf", zod::string().min(1).max(32)),
    ("kdfParams", kdf_params()),
    ("wrappedSecret", zod::string().min(1).max(8_000)),
    ("wrapAlgorithm", zod::string().min(1).max(64)),
    ("expectedEncryptedVaultB64", zod::string().min(1).max(500_000)),
]).strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(account))
        .routes(routes!(bootstrap))
        .routes(routes!(rotate_key))
        .routes(routes!(disable_append_encryption))
        .routes(routes!(vault_backup, put_vault_backup))
        .routes(routes!(config))
        .routes(routes!(directory_key))
        .routes(routes!(access_token))
        .merge(super::trust::routes())
        .merge(super::masked::routes())
        .merge(super::sender_logo::routes())
        .merge(super::proxy::routes())
        .merge(super::sync::routes())
        .merge(super::realtime::routes())
        .merge(super::webhook::routes())
}

/// Whether the caller's Solace account has a linked mailbox, and its address.
#[utoipa::path(get, path = "/api/mail/account", operation_id = "getMailAccount", tag = "Mail", responses((status = 200, body = MailAccountStatus)))]
#[tracing::instrument(skip_all)]
pub async fn account(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<MailAccountStatus>, AppError> {
    Ok(Json(service::status(&state, &user).await?))
}

/// Provisions the caller's mailbox with the client-made OpenPGP key, encryption at rest and the sealed vault backup.
#[utoipa::path(post, path = "/api/mail/account/bootstrap", operation_id = "bootstrapMailAccount", tag = "Mail", request_body = MailBootstrapRequest, responses((status = 200, body = MailSignup)))]
#[tracing::instrument(skip_all)]
pub async fn bootstrap(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<MailBootstrapRequest>,
) -> Result<Json<MailSignup>, AppError> {
    Ok(Json(service::bootstrap(&state, &user, body).await?))
}

/// Stores the vault holding the caller's new post-quantum key, then makes that key the mailbox's encryption key; a retry resumes.
#[utoipa::path(post, path = "/api/mail/account/key-rotation", operation_id = "rotateMailKey", tag = "Mail", request_body = MailKeyRotationRequest, responses((status = 200, body = MailSignup)))]
#[tracing::instrument(skip_all)]
pub async fn rotate_key(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<MailKeyRotationRequest>,
) -> Result<Json<MailSignup>, AppError> {
    rate_limit::enforce(&state, "mail-key-rotation", &user.id, Limit::per_minute(30)).await?;
    Ok(Json(
        super::rotation::rotate_key(&state, &user, body).await?,
    ))
}

/// Turns off Stalwart's encrypt-on-append for the caller's mailbox, keeping its current key; serialized with key rotation.
#[utoipa::path(post, path = "/api/mail/account/append-encryption/disable", operation_id = "disableMailAppendEncryption", tag = "Mail", responses((status = 200, body = SuccessMessage)))]
#[tracing::instrument(skip_all)]
pub async fn disable_append_encryption(
    user: RouteUser,
    State(state): State<AppState>,
) -> Result<Json<SuccessMessage>, AppError> {
    rate_limit::enforce(
        &state,
        "mail-append-encryption",
        &user.id,
        Limit::per_minute(30),
    )
    .await?;
    Ok(Json(
        super::rotation::disable_append_encryption(&state, &user).await?,
    ))
}

/// The caller's encrypted private-key vault backup.
#[utoipa::path(get, path = "/api/mail/account/vault-backup", operation_id = "getMailVaultBackup", tag = "Mail", responses((status = 200, body = MailVaultBackup)))]
#[tracing::instrument(skip_all)]
pub async fn vault_backup(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<MailVaultBackup>, AppError> {
    Ok(Json(service::vault_backup(&state, &user).await?))
}

/// Replaces the caller's ciphertext-only vault backup.
#[utoipa::path(put, path = "/api/mail/account/vault-backup", operation_id = "putMailVaultBackup", tag = "Mail", request_body = MailVaultBackupRequest, responses((status = 200, body = MailVaultBackup)))]
#[tracing::instrument(skip_all)]
pub async fn put_vault_backup(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<MailVaultBackupRequest>,
) -> Result<Json<MailVaultBackup>, AppError> {
    Ok(Json(service::put_vault_backup(&state, &user, body).await?))
}

/// The public mail configuration: domain, JMAP discovery base, token endpoint and Stalwart's limits.
#[utoipa::path(get, path = "/api/mail/config", operation_id = "getMailConfig", tag = "Mail", responses((status = 200, body = MailConfig)))]
#[tracing::instrument(skip_all)]
pub async fn config(State(state): State<AppState>) -> Json<MailConfig> {
    Json(service::config(&state).await)
}

/// A mailbox's committed OpenPGP public key. 60 a minute per user or client.
#[utoipa::path(get, path = "/api/mail/keys/{email}", operation_id = "getMailDirectoryKey", tag = "Mail", params(("email" = String, Path)), responses((status = 200, body = MailDirectoryKey)))]
#[tracing::instrument(skip_all)]
pub async fn directory_key(
    State(state): State<AppState>,
    Path(email): Path<String>,
    headers: HeaderMap,
    MaybeSession(session): MaybeSession,
) -> Result<Json<MailDirectoryKey>, AppError> {
    let signed_in = session
        .unwrap_or_else(|error| {
            tracing::debug!(error = %telemetry::redact_pii(&error.to_string()), "Mail key session lookup failed");
            None
        })
        .filter(|active| !active.user.email.trim().is_empty());
    let key = match &signed_in {
        Some(active) => format!("user:{}", active.user.id),
        None => format!("ip:{}", client_ip(&headers)),
    };
    rate_limit::enforce(&state, "mail-directory-keys", &key, DIRECTORY_KEY_LIMIT).await?;
    let key = service::directory_key(&state, &email).await;
    key.map(Json).inspect_err(|error| {
        if !matches!(error, AppError::NotFound(_)) {
            tracing::error!(
                recipient_ref = telemetry::log_ref(&email),
                error = %telemetry::redact_pii(&error.to_string()),
                "Failed to look up internal recipient key"
            );
        }
    })
}

/// A Stalwart bearer for the caller's own mailbox, minted server-side; refused while the session still needs passkey step-up.
#[utoipa::path(get, path = "/api/mail/oauth/access-token", operation_id = "getMailAccessToken", tag = "Mail", responses((status = 200, body = MailAccessToken)))]
#[tracing::instrument(skip_all)]
pub async fn access_token(State(state): State<AppState>, user: RouteUser) -> Response {
    let email = user.email.trim();
    if email.is_empty() {
        return plain_error(
            StatusCode::UNAUTHORIZED,
            "Unauthorized",
            ErrorCode::Unauthorized,
            "A valid session is required to obtain a mail token.",
        );
    }
    match service::access_token_for_user(&state, &user.id, email).await {
        Ok(token) => Json::<MailAccessToken>(token).into_response(),
        Err(error) => {
            tracing::error!(
                user_id = user.id,
                recipient_ref = telemetry::log_ref(email),
                error = %telemetry::redact_pii(&error.to_string()),
                "Failed to issue mail access token"
            );
            // Clients read 503 as an outage they wait for, and any other refusal as final.
            if matches!(
                error,
                AppError::Unavailable
                    | AppError::Upstream {
                        status: StatusCode::SERVICE_UNAVAILABLE,
                        ..
                    }
            ) {
                return error.into_response();
            }
            plain_error(
                StatusCode::BAD_REQUEST,
                "mail_token_error",
                error.code(),
                &error.client_message(),
            )
        }
    }
}
