//! Authorizes the Stalwart UI's outer gate without granting a Stalwart credential.

use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sea_orm::EntityTrait;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use utoipa_axum::{router::OpenApiRouter, routes};

use crate::auth::api::{URL_SAFE, random_string};
use crate::auth::guard::{self, RouteUser};
use crate::auth::{cookies, store};
use crate::db::entities::session;
use crate::error::AppError;
use crate::http::rate_limit::{self, Limit};
use crate::instant;
use crate::state::AppState;

const HANDOFF_HEADER: &str = "x-solace-admin-handoff";
const HANDOFF_SECONDS: i64 = 60;
/// The suffix of a grant whose session had proved a passkey, which an account with a passkey needs.
const STEPPED_UP: &str = "1";

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(authorize))
        .routes(routes!(open))
}

pub async fn guard(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if request.uri().path() != "/api/internal/stalwart/admin-access" {
        return next.run(request).await;
    }
    no_store(match gateway_access(&state, request.headers()).await {
        Ok(()) => next.run(request).await,
        Err(error) => error.into_response(),
    })
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn not_found() -> AppError {
    AppError::NotFound("Not Found".into())
}

async fn gateway_access(state: &AppState, headers: &HeaderMap) -> Result<(), AppError> {
    let expected = state
        .config
        .stalwart_admin_gate_key
        .as_deref()
        .filter(|key| key.len() >= 32)
        .ok_or_else(not_found)?;
    let mut provided = headers.get_all("x-solace-admin-gate").iter();
    let actual = provided.next().ok_or_else(not_found)?;
    if provided.next().is_some()
        || !bool::from(
            Sha256::digest(expected.as_bytes()).ct_eq(&Sha256::digest(actual.as_bytes())),
        )
    {
        return Err(not_found());
    }
    let ip = headers
        .get("x-real-ip")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<std::net::IpAddr>().ok())
        .ok_or_else(not_found)?;
    rate_limit::enforce(
        state,
        "stalwart-admin-access",
        &ip.to_string(),
        Limit::per_minute(240),
    )
    .await
}

#[utoipa::path(
    get,
    path = "/api/internal/stalwart/admin-access",
    operation_id = "authorizeStalwartAdminAccess",
    tag = "Mail",
    responses(
        (status = 204),
        (status = 401, body = solace_api_types::ErrorResponse),
        (status = 404, body = solace_api_types::ErrorResponse),
        (status = 429, body = solace_api_types::ErrorResponse)
    )
)]
#[tracing::instrument(skip_all)]
async fn authorize(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let now = instant::unix_seconds(instant::now());
    if let Some(token) = headers.get(HANDOFF_HEADER) {
        let grant = store::consume_verification(&state.db, &handoff_identifier(token.as_bytes()))
            .await?
            .ok_or(AppError::Unauthenticated)?
            .value;
        admit(&state, &grant).await?;
        let cookie = state.cookies.mail_admin(&grant, now);
        return Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response());
    }
    let request_cookies = cookies::parse_cookies(&headers);
    let grant = cookies::cookie(&request_cookies, cookies::MAIL_ADMIN_COOKIE)
        .and_then(|raw| state.cookies.verified_mail_admin(raw, now))
        .ok_or(AppError::Unauthenticated)?;
    admit(&state, &grant).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A grant counts only while the session it was made for lives and would still pass the API's own guard.
async fn admit(state: &AppState, grant: &str) -> Result<(), AppError> {
    let (session_id, step_up) = grant.split_once(':').ok_or(AppError::Unauthenticated)?;
    let session = session::Entity::find_by_id(session_id)
        .one(&state.db)
        .await?
        .filter(|session| session.expires_at >= instant::now())
        .ok_or(AppError::Unauthenticated)?;
    require_operator(state, &session.user_id)?;
    let facts = store::guard_facts(&state.db, &session.user_id).await?;
    if facts.has_passkeys && step_up != STEPPED_UP {
        return Err(AppError::Unauthenticated);
    }
    if facts.deletion_pending {
        return Err(not_found());
    }
    Ok(())
}

fn require_operator(state: &AppState, user_id: &str) -> Result<(), AppError> {
    if state
        .config
        .stalwart_admin_user_ids
        .iter()
        .any(|id| id == user_id)
    {
        Ok(())
    } else {
        Err(not_found())
    }
}

/// Only the SHA-256 of the token is stored, so a leaked row opens nothing.
fn handoff_identifier(token: &[u8]) -> String {
    format!(
        "mail-admin-handoff:{}",
        URL_SAFE_NO_PAD.encode(Sha256::digest(token))
    )
}

/// The session cookie stays on the API host, so the browser comes here and takes a one-time token to the mail host.
#[utoipa::path(
    get,
    path = "/api/mail/admin",
    operation_id = "openStalwartAdmin",
    tag = "Mail",
    responses(
        (status = 302),
        (status = 404, body = solace_api_types::ErrorResponse),
        (status = 429, body = solace_api_types::ErrorResponse)
    )
)]
#[tracing::instrument(skip_all)]
async fn open(
    user: Result<RouteUser, AppError>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let response = match hand_off(&state, user, &headers).await {
        Ok(location) => (StatusCode::FOUND, [(header::LOCATION, location)]).into_response(),
        Err(error) => error.into_response(),
    };
    no_store(response)
}

async fn hand_off(
    state: &AppState,
    user: Result<RouteUser, AppError>,
    headers: &HeaderMap,
) -> Result<String, AppError> {
    let target = state
        .config
        .stalwart_admin_url
        .as_deref()
        .ok_or_else(not_found)?;
    let login = format!(
        "{}/login?next=%2Fadmin",
        state.config.frontend_url.trim_end_matches('/')
    );
    let user = match user {
        Ok(user) => user,
        Err(AppError::Unauthenticated) => return Ok(login),
        Err(AppError::StepUpRequired) => return Ok(format!("{login}&stepUp=1")),
        Err(error) => return Err(error),
    };
    require_operator(state, &user.id)?;
    rate_limit::enforce(
        state,
        "stalwart-admin-handoff",
        &user.id,
        Limit::per_minute(20),
    )
    .await?;
    let active = guard::optional_session(state, headers, None)
        .await?
        .ok_or(AppError::Unauthenticated)?;
    let step_up = if guard::step_up_verified(state, headers, &active) {
        STEPPED_UP
    } else {
        "0"
    };
    let token = random_string(32, URL_SAFE);
    store::create_verification(
        &state.db,
        &handoff_identifier(token.as_bytes()),
        format!("{}:{step_up}", active.session.id),
        HANDOFF_SECONDS,
    )
    .await?;
    Ok(format!("{target}?handoff={token}"))
}
