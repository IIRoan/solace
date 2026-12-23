//! `/api/account`: the public sign-up helpers, the session's auth status, and deleting the account.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use solace_api_types::account::{
    AuthStatus, ClaimInviteRequest, DeleteAccountRequest, DeleteAccountResponse, EmailAvailability,
    EmailAvailabilityQuery, InviteClaimRefused, InviteClaimResult, InviteInvalid, InviteTokenQuery,
    InviteValidation, SignupConfig,
};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::service;
use crate::addresses;
use crate::auth::guard::{MaybeSession, RouteUser};
use crate::error::AppError;
use crate::http::CacheJson;
use crate::http::client_ip::client_ip;
use crate::http::extract::{ValidJson, ValidQuery};
use crate::http::rate_limit::{self, CREDENTIAL_PROOF_LIMIT, Limit};
use crate::http::zod;
use crate::invites;
use crate::request_schema;
use crate::state::AppState;

const PUBLIC_INVITE_LIMIT: Limit = Limit::per_minute(30);
/// Each answer says whether an address has an account, so the public lookup is budgeted per client.
const EMAIL_AVAILABILITY_LIMIT: Limit = Limit::per_minute(60);

request_schema!(EmailAvailabilityQuery => zod::object([("email", zod::string().min(1).max(320))]).strict());

request_schema!(InviteTokenQuery => zod::object([("token", zod::string().min(1).max(500))]).strict());

request_schema!(ClaimInviteRequest => zod::object([
    ("token", zod::string().min(1).max(500)),
    (
        "chosenEmail",
        zod::string().min(1).max(320).refine(
            |value| !value.as_str().is_some_and(|email| addresses::is_reserved_system_email(email, None)),
            "Cannot claim a reserved system email address.",
            &[],
        ),
    ),
]).strict());

request_schema!(DeleteAccountRequest => zod::object([("currentPassword", zod::string().min(1).max(128))]).strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(signup_config))
        .routes(routes!(email_availability))
        .routes(routes!(auth_status))
        .routes(routes!(validate_invite))
        .routes(routes!(claim_invite))
        .routes(routes!(delete_account))
}

/// The Solace domain new accounts choose their address in.
#[utoipa::path(get, path = "/api/account/signup-config", operation_id = "getSignupConfig", tag = "Account", responses((status = 200, body = SignupConfig)))]
#[tracing::instrument(skip_all)]
pub async fn signup_config(State(state): State<AppState>) -> Json<SignupConfig> {
    Json(SignupConfig {
        default_email_domain: state.config.stalwart_default_domain.clone(),
    })
}

/// Normalizes the chosen handle or address to the Solace domain and says whether it can be used.
#[utoipa::path(get, path = "/api/account/email-availability", operation_id = "getEmailAvailability", tag = "Account", params(EmailAvailabilityQuery), responses((status = 200, body = EmailAvailability)))]
#[tracing::instrument(skip_all)]
pub async fn email_availability(
    State(state): State<AppState>,
    headers: HeaderMap,
    ValidQuery(query): ValidQuery<EmailAvailabilityQuery>,
) -> Result<Json<EmailAvailability>, AppError> {
    rate_limit::enforce(
        &state,
        "account-email-availability",
        &client_ip(&headers),
        EMAIL_AVAILABILITY_LIMIT,
    )
    .await?;
    Ok(Json(service::availability(&state, &query.email).await?))
}

/// Whether the caller is signed in and still owes a passkey step-up; never cached.
#[utoipa::path(get, path = "/api/account/auth-status", operation_id = "getAuthStatus", tag = "Account", responses((status = 200, body = AuthStatus)))]
#[tracing::instrument(skip_all)]
pub async fn auth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    MaybeSession(active): MaybeSession,
) -> Result<CacheJson<AuthStatus>, AppError> {
    let status = service::status(&state, &headers, active?).await?;
    Ok((
        [(header::CACHE_CONTROL, "no-store, max-age=0")],
        Json(status),
    ))
}

/// Checks an invite token before sign-up; 30 requests a minute per client.
#[utoipa::path(get, path = "/api/account/invite/validate", operation_id = "validateInvite", tag = "Account", params(InviteTokenQuery), responses((status = 200, body = InviteValidation), (status = 429, body = InviteValidation)))]
#[tracing::instrument(skip_all)]
pub async fn validate_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    ValidQuery(query): ValidQuery<InviteTokenQuery>,
) -> Result<(StatusCode, Json<InviteValidation>), AppError> {
    if let Some(message) = over_public_invite_limit(&state, &headers, "validate").await? {
        let body = InviteValidation::Invalid(InviteInvalid {
            valid: false,
            reason: message,
        });
        return Ok((StatusCode::TOO_MANY_REQUESTS, Json(body)));
    }
    let validation = invites::service::validate(&state, &query.token).await?;
    Ok((StatusCode::OK, Json(validation)))
}

/// Links an invite to the chosen Solace address; sign-up must follow within 15 minutes.
#[utoipa::path(post, path = "/api/account/invite/claim", operation_id = "claimInvite", tag = "Account", request_body = ClaimInviteRequest, responses((status = 200, body = InviteClaimResult), (status = 429, body = InviteClaimResult)))]
#[tracing::instrument(skip_all)]
pub async fn claim_invite(
    State(state): State<AppState>,
    headers: HeaderMap,
    ValidJson(body): ValidJson<ClaimInviteRequest>,
) -> Result<(StatusCode, Json<InviteClaimResult>), AppError> {
    if let Some(message) = over_public_invite_limit(&state, &headers, "claim").await? {
        let body = InviteClaimResult::Refused(InviteClaimRefused {
            success: false,
            reason: message,
        });
        return Ok((StatusCode::TOO_MANY_REQUESTS, Json(body)));
    }
    let claim = invites::service::claim(&state, &body).await?;
    Ok((StatusCode::OK, Json(claim)))
}

/// The limiter's message when this client is over its budget for `action`; the public invite routes answer it in their own shape.
async fn over_public_invite_limit(
    state: &AppState,
    headers: &HeaderMap,
    action: &str,
) -> Result<Option<String>, AppError> {
    match rate_limit::enforce(
        state,
        "account-invite-public",
        &format!("{action}:{}", client_ip(headers)),
        PUBLIC_INVITE_LIMIT,
    )
    .await
    {
        Ok(()) => Ok(None),
        Err(AppError::RateLimited { message, .. }) => Ok(Some(message)),
        Err(error) => Err(error),
    }
}

/// Deletes the caller's account with its Stalwart mailbox and stored avatar after checking the current password.
#[utoipa::path(delete, path = "/api/account", operation_id = "deleteAccount", tag = "Account", request_body = DeleteAccountRequest, responses((status = 200, body = DeleteAccountResponse)))]
#[tracing::instrument(skip_all)]
pub async fn delete_account(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<DeleteAccountRequest>,
) -> Result<Json<DeleteAccountResponse>, AppError> {
    rate_limit::enforce(&state, "account-deletion", &user.id, CREDENTIAL_PROOF_LIMIT).await?;
    Ok(Json(
        service::delete(&state, &user, &body.current_password).await?,
    ))
}
