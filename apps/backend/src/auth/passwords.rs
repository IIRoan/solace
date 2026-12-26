//! Passwords and the profile through Better Auth: change, verify, `update-user`, and the disabled `delete-user`; support handles forgotten passwords.

use std::sync::LazyLock;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use serde::Deserialize;
use serde_json::{Value, json};
use solace_api_types::auth::{AuthUser, StatusFlag};
use solace_api_types::e2ee::PasswordEnvelopeRequest;

use super::api::{ApiError, codes, json, validate};
use super::email_password::{check_auth_key_email, require_auth_key};
use super::guard;
use super::hooks::{self, Reply};
use super::password;
use super::pipeline::AuthBody;
use super::session;
use super::sessions::{require_session, require_step_up};
use super::store;
use crate::db::entities::user;
use crate::e2ee;
use crate::email;
use crate::error::AppError;
use crate::http::extract::RequestSchema;
use crate::http::zod::{self, Schema};
use crate::mail;
use crate::push_devices::token_hash;
use crate::state::AppState;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangePasswordBody {
    new_password: String,
    current_password: String,
    revoke_other_sessions: Option<bool>,
    email: Option<String>,
    password_envelope: Option<PasswordEnvelopeRequest>,
    push_token: Option<String>,
}

static CHANGE_PASSWORD: LazyLock<Schema> = LazyLock::new(|| {
    zod::object([
        ("newPassword", zod::string()),
        ("currentPassword", zod::string()),
        ("revokeOtherSessions", zod::boolean().optional()),
        ("email", zod::string().optional()),
        (
            "passwordEnvelope",
            PasswordEnvelopeRequest::schema().clone().optional(),
        ),
        ("pushToken", zod::string().max(4096).optional()),
    ])
});

#[derive(Deserialize)]
struct PasswordBody {
    password: String,
}

static VERIFY: LazyLock<Schema> = LazyLock::new(|| zod::object([("password", zod::string())]));

/// The current password's key must match the stored hash.
async fn require_match(stored: Option<&str>, key: &str) -> Result<(), ApiError> {
    let matched = match stored {
        Some(stored) => password::verify(stored, key)
            .await
            .map_err(|_| ApiError::internal())?,
        None => false,
    };
    if matched {
        Ok(())
    } else {
        Err(codes::invalid_password())
    }
}

async fn notify_password_updated(state: &AppState, user: &user::Model) {
    let message = email::password_updated(&email::greeting(&user.name), &email::sign_in_url(state));
    let _ = email::send(
        state,
        "password update notification",
        &user.email,
        &message,
        email::Mode::BestEffort,
    )
    .await;
}

pub async fn change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthBody(body): AuthBody,
) -> Response {
    let mut cookies = Vec::new();
    let outcome = async {
        let body: ChangePasswordBody = validate(&CHANGE_PASSWORD, body.as_ref(), "body")?;
        let active = require_session(&state, &headers, &mut cookies).await?;
        guard::encryption_protocol(
            &state,
            &headers,
            &active.user.id,
            &axum::http::Method::POST,
            "/api/auth/change-password",
        )
        .await
        .map_err(|error| match error {
            AppError::Conflict(message) => ApiError::message(StatusCode::CONFLICT, &message),
            _ => ApiError::internal(),
        })?;
        // A new envelope decides which keys new devices open, so it needs the same passkey step-up as `PUT /api/e2ee/password`.
        if body.password_envelope.is_some() {
            require_step_up(&state, &headers, &active).await?;
        } else if e2ee::service::has_password_envelope(&state.db, &active.user.id).await? {
            // Without the rewrapped envelope the new password could no longer open the keys on a new device.
            return Err(codes::password_envelope_required());
        }
        require_auth_key(&body.new_password)?;
        check_auth_key_email(body.email.as_deref(), &active.user.email)?;
        require_auth_key(&body.current_password)?;
        // The envelope is wrapped with the new password; storing them together keeps every sign-in able to open it.
        let envelope = body
            .password_envelope
            .map(e2ee::service::password_keys)
            .transpose()
            .map_err(|_| {
                ApiError::message(StatusCode::BAD_REQUEST, "Invalid encryption envelope")
            })?;
        if let Some(keys) = &envelope {
            let version = e2ee::service::envelope_key_version(&state.db, &active.user.id).await?;
            if keys.key_version != 2 || version.is_some_and(|version| keys.key_version != version) {
                return Err(ApiError::message(
                    StatusCode::CONFLICT,
                    "Sign in again to update this device's encryption keys.",
                ));
            }
        }
        let credential = store::credential_account(&state.db, &active.user.id).await?;
        let Some((credential, stored)) =
            credential.and_then(|a| a.password.clone().map(|p| (a, p)))
        else {
            return Err(codes::credential_account_not_found());
        };
        // A wrong current password must not cost one of the two hashing slots every sign-in shares.
        require_match(Some(stored.as_str()), &body.current_password).await?;
        let new_hash = password::hash(&body.new_password)
            .await
            .map_err(|_| ApiError::internal())?;
        let envelope_stored = envelope.is_some();
        let current_token =
            (body.revoke_other_sessions == Some(true)).then_some(active.session.token.as_str());
        let kept_push = body.push_token.as_deref().map(token_hash);
        match store::change_password(
            &state.db,
            credential,
            new_hash,
            envelope,
            current_token,
            kept_push.as_deref(),
        )
        .await?
        {
            store::PasswordChange::Changed => {}
            store::PasswordChange::InvalidCredential => return Err(codes::invalid_password()),
            store::PasswordChange::EnvelopeRequired => {
                return Err(codes::password_envelope_required());
            }
            store::PasswordChange::KeyVersionMismatch => {
                return Err(ApiError::message(
                    StatusCode::CONFLICT,
                    "Sign in again to update this device's encryption keys.",
                ));
            }
            store::PasswordChange::RecoveryRequired => {
                return Err(ApiError::message(
                    StatusCode::CONFLICT,
                    e2ee::service::KEY_RECOVERY_REQUIRED,
                ));
            }
        }
        // Native fallback auth and the notification extension keep this session's cookie.
        let token = current_token.map(str::to_owned);
        let revoked = async {
            if token.is_some() {
                mail::service::revoke_access(&state, &active.user.id).await;
            }
        };
        tokio::join!(revoked, notify_password_updated(&state, &active.user));
        let user: AuthUser = session::user_dto(&active.user);
        // Clients fall back to `PUT /api/e2ee/password` when an API that predates the envelope leaves this out.
        Ok(json(
            &json!({"token": token, "user": user, "envelopeStored": envelope_stored}),
        ))
    }
    .await;
    hooks::after_sign_in_or_out(&state, &headers, hooks::with_cookies(outcome, cookies))
}

pub async fn verify_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthBody(body): AuthBody,
) -> Response {
    let mut cookies = Vec::new();
    let outcome = async {
        let body: PasswordBody = validate(&VERIFY, body.as_ref(), "body")?;
        let active = require_session(&state, &headers, &mut cookies).await?;
        // Refused before any hashing, as on sign-in.
        require_auth_key(&body.password)?;
        let stored = store::credential_account(&state.db, &active.user.id)
            .await?
            .and_then(|a| a.password);
        require_match(stored.as_deref(), &body.password).await?;
        Ok(json(&StatusFlag { status: true }))
    }
    .await;
    hooks::with_cookies(outcome, cookies)
}

static UPDATE_USER: LazyLock<Schema> = LazyLock::new(zod::record);

/// Renames the user and re-issues the session cookie; pictures change only through `/api/profiles/me/avatar`.
pub async fn update_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    AuthBody(body): AuthBody,
) -> Response {
    let mut cookies = Vec::new();
    let outcome = async {
        let body: serde_json::Map<String, Value> = validate(&UPDATE_USER, body.as_ref(), "body")?;
        let active = require_session(&state, &headers, &mut cookies).await?;
        if body.get("email").is_some_and(|email| {
            !matches!(email, Value::Null | Value::Bool(false)) && email != &json!("")
        }) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "EMAIL_CAN_NOT_BE_UPDATED",
                "Email can not be updated",
            ));
        }
        if body.contains_key("image") {
            return Err(ApiError::message(
                StatusCode::BAD_REQUEST,
                "Profile pictures are changed through /api/profiles/me/avatar",
            ));
        }
        let Some(name) = body.get("name") else {
            return Err(ApiError::message(
                StatusCode::BAD_REQUEST,
                "No fields to update",
            ));
        };
        let name = name
            .as_str()
            .map(str::to_owned)
            .ok_or_else(ApiError::internal)?;
        store::update_user(&state.db, active.user, Some(name)).await?;
        let dont_remember = hooks::dont_remember(&state, &headers);
        Ok(Reply::new(
            json(&StatusFlag { status: true }),
            hooks::session_cookies(&state, &active.session.token, dont_remember),
        ))
    }
    .await;
    hooks::with_cookies(outcome, cookies)
}

/// Account deletion goes through `DELETE /api/account`; Better Auth's endpoint is disabled and answers an empty 404.
pub async fn delete_user(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let mut cookies = Vec::new();
    let outcome = require_session(&state, &headers, &mut cookies)
        .await
        .map(|_| StatusCode::NOT_FOUND);
    hooks::with_cookies(outcome, cookies)
}
