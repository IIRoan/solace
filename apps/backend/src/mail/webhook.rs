//! The Stalwart webhook (`lib/stalwart-webhook*.ts`, `stalwart-webhook.service.ts`): HMAC-verified `message-ingest.ham` events become pushes for linked mailboxes.

mod routes;

pub use routes::routes;

use std::time::Duration;

use axum::Json;
use axum::body::Body;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use encodify::base32::STALWART;
use hmac::{KeyInit, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use solace_api_types::mail::{StalwartWebhookError, StalwartWebhookResult};

use super::bridge::LENIENT_BASE64;
use super::{push, queries, sync};
use crate::error::AppError;
use crate::http;
use crate::http::client_ip::client_ip;
use crate::http::extract::validate;
use crate::http::rate_limit::{self, Limit};
use crate::http::zod::{self, js_trim};
use crate::request_schema;
use crate::state::AppState;
pub const MAX_BODY_BYTES: usize = 256 * 1024;
const SIGNED_LIMIT: Limit = Limit {
    requests: 120,
    window: Duration::from_secs(60),
};
const UNSIGNED_LIMIT: Limit = Limit {
    requests: 30,
    window: Duration::from_secs(60),
};
const MAIL_INGEST_EVENT: &str = "message-ingest.ham";
/// The notifications worker tags reminder mail with it, so this webhook skips its new-mail push.
pub const REMINDER_MESSAGE_ID_PREFIX: &str = "solace-reminder.";

/// Why a post was refused.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    Unconfigured,
    TooLarge,
    BadSignature,
    RateLimited(String),
    InvalidJson,
    InvalidPayload,
}

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        let (status, error, message) = match self {
            Self::Unconfigured => (
                StatusCode::SERVICE_UNAVAILABLE,
                "Service unavailable",
                "Stalwart webhook is not configured.".to_owned(),
            ),
            Self::TooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "Payload too large",
                "Webhook body exceeds the allowed size.".to_owned(),
            ),
            Self::BadSignature => (
                StatusCode::UNAUTHORIZED,
                "Unauthorized",
                "Invalid webhook signature.".to_owned(),
            ),
            Self::RateLimited(message) => {
                (StatusCode::TOO_MANY_REQUESTS, "Too many requests", message)
            }
            Self::InvalidJson => (
                StatusCode::BAD_REQUEST,
                "Bad request",
                "Webhook body must be valid JSON.".to_owned(),
            ),
            Self::InvalidPayload => (
                StatusCode::BAD_REQUEST,
                "Bad request",
                "Webhook payload is invalid.".to_owned(),
            ),
        };
        let body = StalwartWebhookError {
            error: error.into(),
            message,
        };
        (status, Json(body)).into_response()
    }
}

/// `stalwartWebhookPayloadSchema`.
#[derive(Debug, Deserialize)]
pub struct Payload {
    events: Vec<WebhookEvent>,
}

#[derive(Debug, Deserialize)]
struct WebhookEvent {
    #[serde(rename = "type")]
    kind: String,
    data: Option<Value>,
}

request_schema!(Payload => zod::object([(
    "events",
    zod::array(zod::object([
        ("id", zod::string().optional()),
        ("createdAt", zod::string().optional()),
        ("type", zod::string()),
        ("data", zod::any().optional()),
    ]))
    .default(json!([])),
)]));

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IngestData {
    account_id: AccountId,
    id: String,
    document_id: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum AccountId {
    Numeric(u32),
    Jmap(String),
}

request_schema!(IngestData => zod::object([
    ("accountId", zod::union(vec![zod::number().int(), zod::string()])),
    ("id", zod::string()),
    ("documentId", zod::number().int().optional()),
]));

#[derive(Debug, PartialEq, Eq)]
struct MailIngestEvent {
    account_id: String,
    email_id: String,
}

fn canonical_id(id: &str) -> Option<u64> {
    let value = STALWART.decode_u64(id).ok()?;
    (value != u64::MAX && STALWART.encode_u64(value).as_str() == id).then_some(value)
}

/// Checks the post as the TypeScript route did, in its order: configuration, size, signature with its rate limits, then JSON and shape.
pub async fn receive(
    state: &AppState,
    headers: &HeaderMap,
    body: Body,
) -> Result<Payload, Refusal> {
    let secret = state
        .config
        .stalwart_webhook_secret
        .as_deref()
        .ok_or(Refusal::Unconfigured)?;
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<usize>().ok());
    if declared.is_some_and(|length| length > MAX_BODY_BYTES) {
        return Err(Refusal::TooLarge);
    }
    // Read to the platform limit like `request.text()`: answering mid-upload would break the sender's pipe instead of returning 413.
    let bytes = axum::body::to_bytes(body, http::BODY_LIMIT_BYTES)
        .await
        .map_err(|_| Refusal::TooLarge)?;
    // `request.text()`: invalid UTF-8 becomes U+FFFD and a leading BOM is dropped before signing and parsing.
    let decoded = String::from_utf8_lossy(&bytes);
    let text = decoded.strip_prefix('\u{feff}').unwrap_or(&decoded);
    if text.len() > MAX_BODY_BYTES {
        return Err(Refusal::TooLarge);
    }
    let signature = headers
        .get("x-signature")
        .and_then(|value| value.to_str().ok());
    if !signature_is_valid(text, signature, secret) {
        limit(
            state,
            "stalwart-webhook-unsigned",
            &client_ip(headers),
            UNSIGNED_LIMIT,
        )
        .await?;
        return Err(Refusal::BadSignature);
    }
    limit(
        state,
        "stalwart-webhook-signed",
        "stalwart-ingest",
        SIGNED_LIMIT,
    )
    .await?;
    let value: Value = serde_json::from_str(text).map_err(|_| Refusal::InvalidJson)?;
    validate(Some(&value)).map_err(|_| Refusal::InvalidPayload)
}

/// A limiter whose database is unreachable lets the signed ingest through rather than drop mail pushes.
async fn limit(state: &AppState, store: &str, key: &str, limit: Limit) -> Result<(), Refusal> {
    match rate_limit::enforce(state, store, key, limit).await {
        Err(AppError::RateLimited { message, .. }) => Err(Refusal::RateLimited(message)),
        _ => Ok(()),
    }
}

/// `verifyStalwartWebhookSignature`: a standard-alphabet base64 HMAC-SHA-256 of the body, compared in constant time.
fn signature_is_valid(body: &str, header: Option<&str>, secret: &str) -> bool {
    let Some(signature) = header.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let digits = signature.trim_end_matches('=');
    if secret.is_empty()
        || digits.is_empty()
        || !digits
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/')
    {
        return false;
    }
    let Ok(provided) = LENIENT_BASE64.decode(digits) else {
        return false;
    };
    let Ok(mut mac) = <hmac::Hmac<sha2::Sha256> as KeyInit>::new_from_slice(secret.as_bytes())
    else {
        return false;
    };
    mac.update(body.as_bytes());
    mac.verify_slice(&provided).is_ok()
}

fn ingest_events(payload: Payload) -> Vec<MailIngestEvent> {
    payload
        .events
        .into_iter()
        .filter(|event| event.kind == MAIL_INGEST_EVENT)
        .filter_map(|event| {
            let data: IngestData = validate(event.data.as_ref()).ok()?;
            // Telemetry carries a numeric account, but the directory uses Stalwart's JMAP numeral.
            let account_id = match data.account_id {
                AccountId::Numeric(id) => STALWART.encode_u64(u64::from(id)).to_string(),
                AccountId::Jmap(id) => {
                    u32::try_from(canonical_id(&id)?).ok()?;
                    id
                }
            };
            // Stalwart packs the document number into the low half of the thread-qualified email id.
            let email = canonical_id(&data.id)?;
            if data
                .document_id
                .is_some_and(|doc| u64::from(doc) != (email & u64::from(u32::MAX)))
            {
                return None;
            }
            Some(MailIngestEvent {
                account_id,
                email_id: data.id,
            })
        })
        .collect()
}

/// `isSolaceReminderMail`: both headers are sender-controlled, so the noreply From and a reminder Message-ID on the noreply domain are both required.
fn is_solace_reminder_mail<'a>(
    from_email: Option<&str>,
    message_ids: impl IntoIterator<Item = &'a str>,
    noreply_email: &str,
) -> bool {
    let noreply = js_trim(noreply_email).to_lowercase();
    let from = from_email.map(|from| js_trim(from).to_lowercase());
    if noreply.is_empty() || from.as_deref() != Some(noreply.as_str()) {
        return false;
    }
    let noreply_domain = noreply.rsplit('@').next().unwrap_or_default();
    message_ids.into_iter().any(|value| {
        let value = js_trim(value);
        let value = value.strip_prefix('<').unwrap_or(value);
        let value = value.strip_suffix('>').unwrap_or(value).to_lowercase();
        let mut parts = value.split('@');
        let local_part = parts.next().unwrap_or_default();
        let domain = parts.next();
        parts.next().is_none()
            && domain == Some(noreply_domain)
            && local_part.starts_with(REMINDER_MESSAGE_ID_PREFIX)
    })
}

/// `handlePayload`: `ignoredCount` is every event that was not a usable ham event.
#[tracing::instrument(skip_all)]
pub async fn handle_payload(
    state: &AppState,
    payload: Payload,
) -> Result<StalwartWebhookResult, AppError> {
    let total = payload.events.len();
    let events = ingest_events(payload);
    let mut enqueued = 0;
    for event in &events {
        if enqueue_event(state, event).await? {
            enqueued += 1;
        }
    }
    let ignored = total - events.len();
    if !events.is_empty() {
        tracing::info!(
            event_count = events.len(),
            enqueued_count = enqueued,
            ignored_count = ignored,
            "Processed Stalwart mail ingest webhook"
        );
    }
    let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    Ok(StalwartWebhookResult {
        ok: true,
        processed_count: count(events.len()),
        enqueued_count: count(enqueued),
        ignored_count: count(ignored),
    })
}

async fn enqueue_event(state: &AppState, event: &MailIngestEvent) -> Result<bool, AppError> {
    let Some(user_id) = queries::linked_mailbox(&state.db, &event.account_id).await? else {
        return Ok(false);
    };
    let Some(found) = sync::ingested_email(state, &event.account_id, &event.email_id).await? else {
        return Ok(false);
    };
    if is_solace_reminder_mail(
        found.from_email.as_deref(),
        found.message_ids.iter().map(String::as_str),
        &state.config.noreply_email,
    ) {
        return Ok(false);
    }
    push::enqueue(
        &state.db,
        &event.account_id,
        &user_id,
        std::slice::from_ref(&event.email_id),
    )
    .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use axum::http::HeaderValue;
    use base64::engine::general_purpose::STANDARD;
    const NOREPLY: &str = "noreply@solace.onl";
    const SECRET: &str = "solace-test-webhook-secret";

    fn sign(body: &str) -> String {
        let mut mac =
            <hmac::Hmac<sha2::Sha256> as KeyInit>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(body.as_bytes());
        STANDARD.encode(mac.finalize().into_bytes())
    }

    fn payload(events: Value) -> Payload {
        validate(Some(&json!({ "events": events }))).unwrap()
    }

    fn ingest(data: Value) -> Value {
        json!({"type": MAIL_INGEST_EVENT, "data": data})
    }

    #[tokio::test]
    async fn unconfigured_secret_is_a_503() {
        let body = r#"{"events":[]}"#;
        let mut headers = HeaderMap::new();
        headers.insert("x-signature", HeaderValue::from_str(&sign(body)).unwrap());
        let state = AppState::new(Config::for_tests(&[]), Default::default()).unwrap();
        let refusal = receive(&state, &headers, Body::from(body))
            .await
            .unwrap_err();
        let response = refusal.into_response();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap(),
            json!({"error": "Service unavailable", "message": "Stalwart webhook is not configured."})
        );
    }

    #[tokio::test]
    async fn bodies_are_signed_as_request_text_decodes_them() {
        let state = AppState::new(
            Config::for_tests(&[("STALWART_WEBHOOK_SECRET", SECRET)]),
            Default::default(),
        )
        .unwrap();
        let received = |raw: &'static [u8], signed: &str| {
            let mut headers = HeaderMap::new();
            headers.insert("x-signature", HeaderValue::from_str(&sign(signed)).unwrap());
            let state = &state;
            async move { receive(state, &headers, Body::from(raw)).await.map(drop) }
        };
        assert_eq!(
            received(b"\xef\xbb\xbf{}", "{}").await,
            Ok(()),
            "the BOM is dropped"
        );
        assert_eq!(
            received(b"{\"x\":\"\xff\"}", "{\"x\":\"\u{fffd}\"}").await,
            Ok(()),
            "invalid UTF-8 becomes U+FFFD"
        );
        assert_eq!(
            received(b"\xef\xbb\xbf{}", "\u{feff}{}").await,
            Err(Refusal::BadSignature)
        );
    }

    #[test]
    fn reminder_mail_needs_the_noreply_sender_and_a_reminder_id_on_its_domain() {
        let is = |from: Option<&str>, id: &str| is_solace_reminder_mail(from, [id], NOREPLY);
        assert!(is(
            Some("noreply@solace.onl"),
            "solace-reminder.abc@solace.onl"
        ));
        assert!(is(
            Some(" NoReply@Solace.onl "),
            "<SOLACE-REMINDER.abc@solace.onl>"
        ));
        assert!(!is(Some("noreply@solace.onl"), "abc@solace.onl"));
        assert!(!is(
            Some("noreply@solace.onl"),
            "re.solace-reminder.abc@solace.onl"
        ));
        assert!(!is(
            Some("noreply@solace.onl"),
            "solace-reminder.abc@solace.onl@x"
        ));
        assert!(!is(
            Some("noreply@solace.onl"),
            "solace-reminder.abc@evil.example"
        ));
        assert!(!is(
            Some("mallory@evil.example"),
            "solace-reminder.abc@solace.onl"
        ));
        assert!(!is(None, "solace-reminder.abc@solace.onl"));
        assert!(!is_solace_reminder_mail(
            Some("noreply@solace.onl"),
            [],
            NOREPLY
        ));
    }

    #[test]
    fn only_a_canonical_email_id_in_the_signed_event_data_can_identify_a_delivery() {
        let events = ingest_events(payload(json!([
            ingest(json!({"accountId": 13, "documentId": 5000, "id": "d0aaaae2i"})),
            ingest(json!({"accountId": "n", "documentId": 5001, "id": "d0aaaae2i"})),
            ingest(json!({"accountId": 13, "documentId": 5000})),
            ingest(json!({"accountId": 13, "id": "ab"})),
            ingest(json!({"accountId": 13, "id": " b "})),
            ingest(json!({"accountId": 13, "id": "p333333333333"})),
            ingest(json!({"accountId": -1, "id": "d0aaaae2i"})),
            ingest(json!({"accountId": 32, "id": "b"})),
        ])));
        assert_eq!(
            events,
            [
                MailIngestEvent {
                    account_id: "n".into(),
                    email_id: "d0aaaae2i".into()
                },
                MailIngestEvent {
                    account_id: "ba".into(),
                    email_id: "b".into()
                },
            ]
        );
    }

    #[test]
    fn signatures_are_read_like_node_reads_base64() {
        let body = r#"{"events":[]}"#;
        let good = sign(body);
        let valid = |signature: &str| signature_is_valid(body, Some(signature), SECRET);
        assert!(valid(&good));
        assert!(valid(&format!("  {good} ")));
        assert!(valid(good.trim_end_matches('=')), "padding is optional");
        assert!(valid(&format!("{good}===")), "extra padding is ignored");
        assert!(!valid(&good[..good.len() - 4]));
        assert!(!valid(&format!("{good}AAAA")));
        assert!(!valid("not base64!"));
        assert!(!valid("===="));
        assert!(
            !valid(&format!("{}={}", &good[..8], &good[8..])),
            "padding only at the end"
        );
        assert!(
            !valid(&format!("-{}", &good[1..])),
            "only the standard alphabet"
        );
        assert!(!signature_is_valid(body, None, SECRET));
        assert!(!signature_is_valid(body, Some(&good), "another-secret"));
        assert!(!signature_is_valid("{}", Some(&good), SECRET));
    }
}
