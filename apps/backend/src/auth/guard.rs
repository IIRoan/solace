//! `requireAuth`: the session user, or a 401, or a 403 when the account has a passkey that this session has not used.

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use sea_orm::{ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter};

use super::cookies;
use super::session::{self, ActiveSession};
use crate::db::entities::passkey;
use crate::error::AppError;
use crate::http::response_cookies::ResponseCookies;
use crate::instant;
use crate::state::AppState;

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
        let active = match lookup(parts, state).await {
            Ok(active) => active,
            Err(AppError::Unavailable) => return Err(AppError::Unavailable),
            Err(error) => {
                tracing::debug!(error = %crate::telemetry::redact_pii(&error.to_string()), "Session resolution failed");
                None
            }
        }
        .ok_or(AppError::Unauthenticated)?;
        step_up(state, &parts.headers, &active).await?;
        if !(parts.method == axum::http::Method::DELETE && parts.uri.path() == "/api/account")
            && crate::account::service::deletion_pending(&state.db, &active.user.id).await?
        {
            return Err(AppError::Conflict(
                "Account deletion is pending. Retry deleting your account.".into(),
            ));
        }
        encryption_protocol(
            state,
            &parts.headers,
            &active.user.id,
            &parts.method,
            parts.uri.path(),
        )
        .await?;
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
        Ok(Self(lookup(parts, state).await))
    }
}

/// Looks the session up and forwards its Set-Cookie values; a failed lookup forwards nothing.
async fn lookup(parts: &mut Parts, state: &AppState) -> Result<Option<ActiveSession>, AppError> {
    optional_session(
        state,
        &parts.headers,
        parts.extensions.get::<ResponseCookies>(),
    )
    .await
}

/// `getRequestAuthSession` for a handler that needs the session only on some paths.
pub async fn optional_session(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    response_cookies: Option<&ResponseCookies>,
) -> Result<Option<ActiveSession>, AppError> {
    let lookup = session::lookup(state, headers).await?;
    if let Some(response_cookies) = response_cookies {
        response_cookies.extend(lookup.cookies);
    }
    Ok(lookup.session)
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

pub async fn has_passkeys(state: &AppState, user_id: &str) -> Result<bool, AppError> {
    let count = passkey::Entity::find()
        .filter(passkey::Column::UserId.eq(user_id))
        .count(&state.db)
        .await?;
    Ok(count > 0)
}

/// Legacy accounts keep working; a migrated account requires readers that understand both key generations.
pub async fn encryption_protocol(
    state: &AppState,
    headers: &axum::http::HeaderMap,
    user_id: &str,
    method: &axum::http::Method,
    path: &str,
) -> Result<(), AppError> {
    let path = path.trim_end_matches('/');
    let writing = !method.is_safe();
    let issuing_mail_token = path == "/api/mail/oauth/access-token";
    if (*method == axum::http::Method::DELETE && path == "/api/push/devices")
        || (!writing && !issuing_mail_token && !path.starts_with("/api/e2ee/"))
    {
        return Ok(());
    }
    let version = crate::e2ee::service::account_key_version(&state.db, user_id).await?;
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
    if (writing || issuing_mail_token || path.starts_with("/api/e2ee/"))
        && header_version("x-solace-encryption-version") < 2
    {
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
