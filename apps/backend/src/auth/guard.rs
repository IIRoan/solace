//! `requireAuth`: the session user, or a 401, or a 403 when the account has a passkey that this session has not used.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QuerySelect};

use super::cookies;
use super::password;
use super::session::{self, ActiveSession};
use crate::db::entities::passkey;
use crate::error::AppError;
use crate::http::response_cookies::ResponseCookies;
use crate::instant;
use crate::state::AppState;

/// Every request that asks for the password again names it this way.
const PROOF_FIELD: &str = "currentPassword";

/// The authenticated caller; the owner id of every query comes from here, never from the client.
#[derive(Debug, Clone)]
pub struct RouteUser {
    pub id: String,
    pub email: String,
    pub name: String,
}

/// Handlers take it before their validated input, so the guard answers before validation does.
impl FromRequestParts<AppState> for RouteUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // A failed lookup is no session, except an unreachable database: a 401 there would sign clients out during a failover.
        let resolved = match lookup(
            state,
            &parts.headers,
            parts.extensions.get::<ResponseCookies>(),
        )
        .await
        {
            Ok(active) => active,
            Err(AppError::Unavailable) => return Err(AppError::Unavailable),
            Err(error) => {
                tracing::debug!(error = %crate::telemetry::redact_pii(&error.to_string()), "Session resolution failed");
                return Err(AppError::Unauthenticated);
            }
        };
        let active = resolved.session.ok_or(AppError::Unauthenticated)?;
        let verified = resolved
            .step_up_expires
            .is_some_and(|expires| expires > instant::unix_seconds(instant::now()));
        let facts = super::store::guard_facts(&state.db, &active.user.id).await?;
        if !verified && facts.has_passkeys {
            return Err(AppError::StepUpRequired);
        }
        if !(parts.method == axum::http::Method::DELETE && parts.uri.path() == "/api/account")
            && facts.deletion_pending
        {
            return Err(AppError::Conflict(
                "Account deletion is pending. Retry deleting your account.".into(),
            ));
        }
        check_protocol(
            &parts.headers,
            &parts.method,
            parts.uri.path(),
            facts.key_version,
        )?;
        Ok(Self {
            id: active.user.id,
            email: active.user.email,
            name: active.user.name,
        })
    }
}

/// The session for routes that answer anonymous callers too (`getRequestAuthSession`); a failed lookup stays an error.
pub struct MaybeSession(pub Result<Option<ActiveSession>, AppError>);

impl FromRequestParts<AppState> for MaybeSession {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self(
            optional_session(
                state,
                &parts.headers,
                parts.extensions.get::<ResponseCookies>(),
            )
            .await,
        ))
    }
}

/// Looks the session up and forwards its Set-Cookie values; a failed lookup forwards nothing.
async fn lookup(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    response_cookies: Option<&ResponseCookies>,
) -> Result<session::Lookup, AppError> {
    let mut lookup = session::lookup(state, headers).await?;
    if let Some(response_cookies) = response_cookies {
        response_cookies.extend(std::mem::take(&mut lookup.cookies));
    }
    Ok(lookup)
}

/// `getRequestAuthSession` for a handler that needs the session only on some paths.
pub async fn optional_session(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    response_cookies: Option<&ResponseCookies>,
) -> Result<Option<ActiveSession>, AppError> {
    Ok(lookup(state, headers, response_cookies).await?.session)
}

/// The guard's 403 for a session of an account with a passkey that has not used one.
pub async fn step_up(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    active: &ActiveSession,
) -> Result<(), AppError> {
    if step_up_verified(state, headers, active) || !has_passkeys(state, &active.user.id).await? {
        Ok(())
    } else {
        Err(AppError::StepUpRequired)
    }
}

/// A genuine, unexpired step-up cookie bound to this user and session.
pub fn step_up_verified(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    active: &ActiveSession,
) -> bool {
    let request_cookies = cookies::parse_cookies(headers);
    cookies::cookie(&request_cookies, state.cookies.step_up_name())
        .and_then(|raw| {
            state.cookies.verified_step_up(
                raw,
                &active.user.id,
                &active.session.id,
                instant::unix_seconds(instant::now()),
            )
        })
        .is_some()
}

/// Proves the caller is the account's owner, not just a session; returns the stored hash the auth key matched.
pub async fn prove_password<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    current_password: &str,
) -> Result<String, AppError> {
    if !password::is_auth_key(current_password) {
        return Err(AppError::field(
            "Only a derived auth key is accepted",
            PROOF_FIELD,
        ));
    }
    if let Some(stored) = stored_password(db, user_id).await?
        && password::verify(&stored, current_password)
            .await
            .map_err(AppError::internal)?
    {
        return Ok(stored);
    }
    Err(incorrect_password())
}

/// Read again under the account lock, so a password changed since the proof no longer counts.
pub async fn ensure_password_unchanged<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    proven: &str,
) -> Result<(), AppError> {
    if stored_password(db, user_id).await?.as_deref() == Some(proven) {
        Ok(())
    } else {
        Err(incorrect_password())
    }
}

async fn stored_password<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Option<String>, sea_orm::DbErr> {
    Ok(super::store::credential_account(db, user_id)
        .await?
        .and_then(|account| account.password))
}

fn incorrect_password() -> AppError {
    AppError::field("Incorrect password", PROOF_FIELD)
}

pub async fn has_passkeys(state: &AppState, user_id: &str) -> Result<bool, AppError> {
    let key = passkey::Entity::find()
        .select_only()
        .column(passkey::Column::Id)
        .filter(passkey::Column::UserId.eq(user_id))
        .into_tuple::<String>()
        .one(&state.db)
        .await?;
    Ok(key.is_some())
}

/// Legacy accounts keep working; a migrated account requires readers that understand both key generations.
pub async fn encryption_protocol(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    user_id: &str,
    method: &axum::http::Method,
    path: &str,
) -> Result<(), AppError> {
    let version = crate::e2ee::service::account_key_version(&state.db, user_id).await?;
    check_protocol(headers, method, path, version)
}

fn check_protocol(
    headers: &axum::http::HeaderMap,
    method: &axum::http::Method,
    path: &str,
    version: i32,
) -> Result<(), AppError> {
    let path = path.trim_end_matches('/');
    let writing = !method.is_safe();
    let issuing_mail_token = path == "/api/mail/oauth/access-token";
    if (*method == axum::http::Method::DELETE && path == "/api/push/devices")
        || (!writing && !issuing_mail_token && !path.starts_with("/api/e2ee/"))
    {
        return Ok(());
    }
    if version < 2 {
        return Ok(());
    }
    let header_version = |name| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<i32>().ok())
            .unwrap_or(0)
    };
    if header_version("x-solace-encryption-version") < 2 {
        return Err(AppError::Conflict(
            "Update Solace to open this account's encryption format.".into(),
        ));
    }
    let unlocking = matches!(path, "/api/e2ee/password" | "/api/e2ee/device")
        || path.starts_with("/api/e2ee/devices/");
    if (writing || issuing_mail_token)
        && !unlocking
        && header_version("x-solace-account-key-version") < version
    {
        return Err(AppError::Conflict(
            "Sign in again to update this device's encryption keys.".into(),
        ));
    }
    Ok(())
}
