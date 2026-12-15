use axum::extract::FromRequestParts;
use axum::http::{HeaderMap, header, request::Parts};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use crate::auth::{cookies, guard};
use crate::db::entities::{push_device, session};
use crate::error::AppError;
use crate::http::rate_limit::{self, Limit};
use crate::instant;
use crate::state::AppState;

const PURPOSE: &[u8] = b"solace:mail-notification-preview:v1:";
const PREFIX: &str = "np1.";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    session: String,
    device: String,
    expires: i64,
    stepped_up: bool,
}

pub struct PreviewReader {
    pub user_id: String,
    pub device_id: String,
    pub session_id: String,
    pub expires_at: i64,
    pub stepped_up: bool,
}

fn mac(state: &AppState, payload: &str) -> Result<Hmac<Sha256>, AppError> {
    let mut mac = Hmac::<Sha256>::new_from_slice(state.config.auth_secret.as_bytes())
        .map_err(AppError::internal)?;
    mac.update(PURPOSE);
    mac.update(payload.as_bytes());
    Ok(mac)
}

pub async fn issue(
    state: &AppState,
    user_id: &str,
    device_id: &str,
    headers: &HeaderMap,
) -> Result<(String, solace_api_types::Timestamp), AppError> {
    let active = guard::optional_session(state, headers, None)
        .await?
        .filter(|active| active.user.id == user_id)
        .ok_or(AppError::Unauthenticated)?;
    let mut expires = instant::unix_millis(active.session.expires_at) / 1000;
    let request_cookies = cookies::parse_cookies(headers);
    let step_up = cookies::cookie(&request_cookies, state.cookies.step_up_name()).and_then(|raw| {
        state.cookies.verified_step_up(
            raw,
            user_id,
            &active.session.id,
            instant::unix_seconds(instant::now()),
        )
    });
    if let Some(step_up) = &step_up {
        expires = expires.min(step_up.e);
    }
    if expires <= instant::unix_seconds(instant::now()) {
        return Err(AppError::Unauthenticated);
    }
    let claims = Claims {
        session: active.session.id,
        device: device_id.to_owned(),
        expires,
        stepped_up: step_up.is_some(),
    };
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).map_err(AppError::internal)?);
    let signature = URL_SAFE_NO_PAD.encode(mac(state, &payload)?.finalize().into_bytes());
    let expiry = instant::from_unix_millis(expires * 1000).ok_or(AppError::Unauthenticated)?;
    Ok((
        format!("{PREFIX}{payload}.{signature}"),
        instant::iso(expiry),
    ))
}

async fn reader(state: &AppState, headers: &HeaderMap) -> Result<PreviewReader, AppError> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .filter(|value| value.len() <= 2048)
        .and_then(|value| value.strip_prefix(PREFIX))
        .ok_or(AppError::Unauthenticated)?;
    let (payload, signature) = token.split_once('.').ok_or(AppError::Unauthenticated)?;
    let signature = URL_SAFE_NO_PAD
        .decode(signature)
        .map_err(|_| AppError::Unauthenticated)?;
    mac(state, payload)?
        .verify_slice(&signature)
        .map_err(|_| AppError::Unauthenticated)?;
    let claims: Claims = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|_| AppError::Unauthenticated)?,
    )
    .map_err(|_| AppError::Unauthenticated)?;
    if claims.expires <= instant::unix_seconds(instant::now()) {
        return Err(AppError::Unauthenticated);
    }
    rate_limit::enforce(
        state,
        "notification-preview",
        &claims.device,
        Limit::per_minute(120),
    )
    .await?;
    let user_id = current_owner(state, &claims.session, &claims.device, claims.stepped_up)
        .await?
        .ok_or(AppError::Unauthenticated)?;
    Ok(PreviewReader {
        user_id,
        device_id: claims.device,
        session_id: claims.session,
        expires_at: claims.expires,
        stepped_up: claims.stepped_up,
    })
}

impl FromRequestParts<AppState> for PreviewReader {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        reader(state, &parts.headers).await
    }
}

pub async fn still_current(state: &AppState, reader: &PreviewReader) -> Result<bool, AppError> {
    if reader.expires_at <= instant::unix_seconds(instant::now()) {
        return Ok(false);
    }
    Ok(current_owner(
        state,
        &reader.session_id,
        &reader.device_id,
        reader.stepped_up,
    )
    .await?
    .as_deref()
        == Some(&reader.user_id))
}

async fn current_owner(
    state: &AppState,
    session_id: &str,
    device_id: &str,
    stepped_up: bool,
) -> Result<Option<String>, AppError> {
    let Some(active) = session::Entity::find_by_id(session_id)
        .filter(session::Column::ExpiresAt.gt(instant::now()))
        .one(&state.db)
        .await?
    else {
        return Ok(None);
    };
    if !stepped_up && guard::has_passkeys(state, &active.user_id).await? {
        return Ok(None);
    }
    let device_exists = push_device::Entity::find_by_id(device_id)
        .filter(push_device::Column::UserId.eq(&active.user_id))
        .filter(push_device::Column::IsEnabled.eq(true))
        .filter(push_device::Column::Platform.eq("ios"))
        .filter(push_device::Column::BundleId.is_in(super::super::MAIL_BUNDLE_IDS))
        .one(&state.db)
        .await?
        .is_some();
    Ok(device_exists.then_some(active.user_id))
}
