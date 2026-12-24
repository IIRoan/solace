//! The Stalwart webhook (`lib/stalwart-webhook*.ts`, `stalwart-webhook.service.ts`): HMAC-verified `message-ingest.ham` events become pushes for linked mailboxes.

mod routes;

pub use routes::routes;

use std::collections::BTreeMap;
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
use super::{push, queries, realtime, sync};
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

/// `handlePayload`: deliveries are grouped by the mailbox their account id names, pushed by exact id after one header read per mailbox, then each mailbox is synced once; `ignoredCount` is every event that was not a usable ham event.
#[tracing::instrument(skip_all)]
pub async fn handle_payload(
    state: &AppState,
    payload: Payload,
) -> Result<StalwartWebhookResult, AppError> {
    let total = payload.events.len();
    let events = ingest_events(payload);
    let processed = events.len();
    let mut by_account = BTreeMap::<String, Vec<String>>::new();
    for event in events {
        by_account
            .entry(event.account_id)
            .or_default()
            .push(event.email_id);
    }
    let mut delivered = Vec::new();
    let mut enqueued = 0;
    for (account_id, email_ids) in by_account {
        let Some(user_id) = queries::linked_mailbox(&state.db, &account_id).await? else {
            continue;
        };
        let mut ids = sync::unique(email_ids);
        // Return lookup failures to Stalwart for retry. A missing message must never redirect a push.
        let headers = sync::ingested_emails(state, &account_id, &ids).await?;
        ids.retain(|id| headers.contains_key(id));
        if ids.is_empty() {
            continue;
        }
        let pushed: Vec<_> = ids
            .iter()
            .filter(|id| {
                let found = &headers[*id];
                !found.is_junk
                    && !found.is_read
                    && !is_solace_reminder_mail(
                        found.from_email.as_deref(),
                        found.message_ids.iter().map(String::as_str),
                        &state.config.noreply_email,
                    )
            })
            .cloned()
            .collect();
        push::enqueue(&state.db, &account_id, &user_id, &pushed).await?;
        enqueued += pushed.len();
        delivered.push((account_id, user_id, ids));
    }
    for (account_id, user_id, ids) in delivered {
        realtime::on_delivery(state, &account_id, &user_id, ids);
    }
    let ignored = total - processed;
    if processed > 0 {
        tracing::info!(
            event_count = processed,
            enqueued_count = enqueued,
            ignored_count = ignored,
            "Processed Stalwart mail ingest webhook"
        );
    }
    let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    Ok(StalwartWebhookResult {
        ok: true,
        processed_count: count(processed),
        enqueued_count: count(enqueued),
        ignored_count: count(ignored),
    })
}

#[cfg(test)]
mod tests {
    use axum::http::HeaderValue;
    use base64::engine::general_purpose::STANDARD;
    use sea_orm::ConnectionTrait;

    use super::*;
    use crate::config::Config;
    use crate::db::scratch::ScratchDatabase;
    use crate::integrations::stalwart::fake::{FakeStalwart, Recorded, Reply};
    use crate::mail::service::tests::{
        OWNER, cache_token, cache_token_for, insert_user, mail_state, seed_entry, seed_mailbox,
    };

    const NOREPLY: &str = "noreply@solace.onl";
    const SECRET: &str = "solace-test-webhook-secret";
    const SECOND: &str = "mail-test-second";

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

    /// The `message-ingest.ham` data pinned Stalwart sends, with the delivery span's SMTP envelope.
    fn delivered(account_id: Value, id: &str, to: &[&str]) -> Value {
        json!({
            "accountId": account_id, "id": id, "mailboxId": [0], "blobId": "b1",
            "changeId": 5, "messageId": "x@example.com", "size": 512, "elapsed": 3, "spanId": 77,
            "from": "sender@example.com", "to": to, "queueId": 9, "queueName": "local",
        })
    }

    #[test]
    fn stalwart_ids_match_the_pinned_encoder() {
        for (value, text) in [
            (0, "a"),
            (3, "d"),
            (31, "3"),
            (32, "ba"),
            (u64::from(u32::MAX), "d333333"),
            ((1 << 32) | 1, "eaaaaab"),
            (20_080_258_862_541, "singleton"),
        ] {
            assert_eq!(STALWART.encode_u64(value).as_str(), text);
            assert_eq!(canonical_id(text), Some(value));
        }
        for bad in [
            "",
            "A",
            "aa",
            "q333333333333",
            "eaaaaa4",
            "e-aaaab",
            "1553 ",
            &"a".repeat(14),
        ] {
            assert!(canonical_id(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn ingest_events_take_the_numeric_account_and_the_exact_email_id() {
        let events = ingest_events(payload(json!([
            ingest(delivered(json!(3), "eaaaaab", &["sink@solace.test"])),
            ingest(delivered(json!(u32::MAX), "singleton", &[])),
            ingest(delivered(json!("ad"), "eaaaaac", &[])),
            ingest(delivered(json!("eaaaaaa"), "eaaaaac", &[])),
            ingest(delivered(json!(-1), "eaaaaac", &[])),
            ingest(delivered(json!(4_294_967_296_u64), "eaaaaac", &[])),
            ingest(delivered(json!(3.5), "eaaaaac", &[])),
            ingest(json!({"accountId": 3, "documentId": 1})),
            ingest(delivered(json!(3), "", &[])),
            ingest(delivered(json!(3), "1553", &[])),
            ingest(delivered(json!(3), "Eaaaaab", &[])),
            ingest(json!({"accountId": 3, "id": 1})),
            {"type": "message-ingest.spam", "data": delivered(json!(3), "eaaaaad", &[])},
            {"type": MAIL_INGEST_EVENT},
            {"type": MAIL_INGEST_EVENT, "data": null},
        ])));
        assert_eq!(
            events,
            [
                MailIngestEvent {
                    account_id: "d".into(),
                    email_id: "eaaaaab".into(),
                },
                MailIngestEvent {
                    account_id: "d333333".into(),
                    email_id: "singleton".into(),
                },
            ]
        );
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
    /// Owner `alice` linked to Stalwart account 3 (`d`) and `bob` to account 4 (`e`), each with a cached token.
    async fn two_mailboxes(database: &ScratchDatabase, fake: &FakeStalwart) -> AppState {
        let state = mail_state(database, fake).await;
        seed_mailbox(&state, "d").await;
        cache_token(&state, "owner-token");
        insert_user(&state, SECOND, "bob@solace.test").await;
        seed_entry(&state, "entry-2", "bob@solace.test", "e", Some(SECOND)).await;
        cache_token_for(&state, SECOND, "second-token");
        state
    }

    /// Stalwart for `two_mailboxes`: `answer(account, id)` gives a delivered email, `Some(None)` for not found and `None` for no answer; body fetches list nothing.
    async fn stalwart(
        answer: impl Fn(&str, &str) -> Option<Option<Value>> + Send + Sync + 'static,
    ) -> FakeStalwart {
        FakeStalwart::start(move |request| {
            if request.path.starts_with("/jmap/eventsource") {
                return Reply::status(204);
            }
            let body = request.json();
            let call = &body["methodCalls"][0];
            let account = call[1]["accountId"].as_str().unwrap_or_default();
            let token = match account {
                "d" => "Bearer owner-token",
                "e" => "Bearer second-token",
                _ => return Reply::status(500),
            };
            assert_eq!(request.authorization.as_deref(), Some(token), "as the owner");
            assert_eq!(call[0], json!("Email/get"));
            if call[1]["fetchAllBodyValues"] == json!(true) {
                return Reply::json(
                    json!({"methodResponses": [["Email/get", {"list": [], "notFound": []}, call[2]]]}),
                );
            }
            let (mut list, mut not_found) = (Vec::new(), Vec::new());
            for id in call[1]["ids"].as_array().unwrap() {
                match answer(account, id.as_str().unwrap()) {
                    Some(Some(email)) => list.push(email),
                    Some(None) => not_found.push(id.clone()),
                    None => {}
                }
            }
            let result = json!({"accountId": account, "list": list, "notFound": not_found});
            Reply::json(json!({"methodResponses": [["Email/get", result, call[2]]]}))
        })
        .await
    }

    async fn jobs(state: &AppState) -> Vec<(String, Value)> {
        let rows = state
            .db
            .query_all_raw(sea_orm::Statement::from_string(
                state.db.get_database_backend(),
                "SELECT user_id, payload::text AS p FROM notification_job WHERE kind = 'new_mail' ORDER BY created_at, id",
            ))
            .await
            .unwrap();
        rows.iter()
            .map(|row| {
                (
                    row.try_get::<String>("", "user_id").unwrap(),
                    serde_json::from_str(&row.try_get::<String>("", "p").unwrap()).unwrap(),
                )
            })
            .collect()
    }

    fn header_reads(fake: &FakeStalwart) -> Vec<Recorded> {
        fake.requests()
            .into_iter()
            .filter(|r| {
                r.path == "/jmap/"
                    && r.json()["methodCalls"][0][1]["fetchAllBodyValues"] != json!(true)
            })
            .collect()
    }

    /// Waits up to thirty seconds for one body fetch of exactly `ids`, the delivery-time invitation filing.
    async fn filed(fake: &FakeStalwart, ids: &[&str]) -> bool {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
        while tokio::time::Instant::now() < deadline {
            if fake.requests().iter().any(|r| {
                let call = &r.json()["methodCalls"][0];
                call[1]["fetchAllBodyValues"] == json!(true) && call[1]["ids"] == json!(ids)
            }) {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        false
    }

    fn reminder(id: &str) -> Option<Option<Value>> {
        Some(Some(
            json!({"id": id, "from": [{"email": "noreply@solace.test"}], "messageId": [format!("solace-reminder.{id}@solace.test")]}),
        ))
    }

    fn regular(id: &str) -> Option<Option<Value>> {
        Some(Some(
            json!({"id": id, "from": [{"email": "sam@example.com"}], "messageId": ["m@example.com"]}),
        ))
    }

    #[tokio::test]
    async fn pushes_each_delivery_by_exact_id_to_the_mailbox_its_account_id_names() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|account, id| match (account, id) {
            ("d", "eaaaaac") => reminder(id),
            ("d", "eaaaaad") => Some(None),
            ("d", "eaaaaae") => None,
            _ => regular(id),
        })
        .await;
        let state = two_mailboxes(&database, &fake).await;
        let result = handle_payload(
            &state,
            payload(json!([
                ingest(delivered(json!(3), "eaaaaab", &["bob@solace.test", "alice@solace.test"])),
                ingest(delivered(json!(4), "faaaaab", &["alice@solace.test", "bob@solace.test"])),
                ingest(delivered(json!(3), "eaaaaac", &[])),
                ingest(delivered(json!(3), "eaaaaad", &[])),
                ingest(delivered(json!(3), "eaaaaae", &[])),
                ingest(delivered(json!(99), "eaaaaab", &["alice@solace.test"])),
                ingest(delivered(json!(3), "eaaaaab", &[])),
                ingest(delivered(json!("ad"), "eaaaaaf", &[])),
                ingest(json!({"accountId": 3, "documentId": 1})),
                {"type": "telemetry.alert"},
            ])),
        )
        .await
        .unwrap();
        assert_eq!(
            result,
            StalwartWebhookResult {
                ok: true,
                processed_count: 7,
                enqueued_count: 2,
                ignored_count: 3
            }
        );
        let job = |user: &str, email: &str, account: &str| {
            (
                user.to_owned(),
                json!({"kind": "new_mail", "inboundCount": 1, "emailId": email, "accountId": account}),
            )
        };
        assert_eq!(
            jobs(&state).await,
            [job(OWNER, "eaaaaab", "d"), job(SECOND, "faaaaab", "e"),],
            "each owner gets only their own deliveries, never by a listed recipient, and a replayed one once"
        );
        let reads: Vec<Value> = header_reads(&fake)
            .iter()
            .map(|r| r.json()["methodCalls"][0][1].clone())
            .collect();
        assert_eq!(
            reads,
            [
                json!({"accountId": "d", "ids": ["eaaaaab", "eaaaaac", "eaaaaad", "eaaaaae"], "properties": ["id", "from", "messageId", "keywords"]}),
                json!({"accountId": "e", "ids": ["faaaaab"], "properties": ["id", "from", "messageId", "keywords"]}),
            ],
            "one exact read per mailbox, none for the unlinked account"
        );
        assert_eq!(fake.requests().len(), 2, "no offline body reads by default");
    }

    #[tokio::test]
    async fn a_failed_header_read_is_retryable_and_never_queues_unverified_mail() {
        let database = ScratchDatabase::create().await;
        let fake = FakeStalwart::start(|request| {
            let body = request.json();
            let call = &body["methodCalls"][0];
            Reply::json(json!({"methodResponses": [["error", {"type": "serverFail"}, call[2]]]}))
        })
        .await;
        let state = two_mailboxes(&database, &fake).await;
        let result = handle_payload(
            &state,
            payload(json!([
                ingest(delivered(json!(3), "eaaaaab", &[])),
                ingest(delivered(json!(3), "eaaaaac", &[])),
            ])),
        )
        .await;
        assert!(result.is_err());
        assert!(jobs(&state).await.is_empty());
    }

    #[tokio::test]
    async fn blocked_mail_and_mail_a_rule_marked_as_read_are_not_pushed() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|_, id| {
            let keywords = match id {
                "eaaaaab" => json!({"$junk": true}),
                "eaaaaac" => json!({"$seen": true}),
                _ => json!({"$notjunk": true}),
            };
            let mut email = regular(id);
            if let Some(Some(email)) = &mut email {
                email["keywords"] = keywords;
            }
            email
        })
        .await;
        let mut state = two_mailboxes(&database, &fake).await;
        std::sync::Arc::make_mut(&mut state.config).mail_receipt_polling = true;
        let result = handle_payload(
            &state,
            payload(json!([
                ingest(delivered(json!(3), "eaaaaab", &[])),
                ingest(delivered(json!(3), "eaaaaac", &[])),
                ingest(delivered(json!(3), "eaaaaad", &[])),
            ])),
        )
        .await
        .unwrap();
        assert_eq!(result.enqueued_count, 1);
        let pushed: Vec<Value> = jobs(&state)
            .await
            .into_iter()
            .map(|(_, payload)| payload["emailId"].clone())
            .collect();
        assert_eq!(pushed, ["eaaaaad"]);
        assert!(
            filed(&fake, &["eaaaaab", "eaaaaac", "eaaaaad"]).await,
            "all of them are still looked at for invitations"
        );
    }

    #[tokio::test]
    async fn an_open_app_hears_about_blocked_mail_that_is_not_pushed() {
        let database = ScratchDatabase::create().await;
        let fake = sync::tests::stalwart(|method, _| match method {
            "Email/changes" => (
                method.into(),
                json!({"oldState": "email-state-1", "newState": "email-state-2", "hasMoreChanges": false, "created": ["eaaaaab"], "updated": [], "destroyed": []}),
            ),
            "Email/get" => (
                method.into(),
                json!({"state": "email-state-2", "notFound": [], "list": [
                    {"id": "eaaaaab", "mailboxIds": {"spam": true}, "keywords": {"$junk": true}},
                ]}),
            ),
            _ => sync::tests::unchanged(method),
        })
        .await;
        let state = sync::tests::ready_account(&database, &fake, "d", true).await;
        let (sender, mut events) = tokio::sync::mpsc::unbounded_channel();
        let owner = sync::Owner {
            user_id: OWNER.into(),
            email: "alice@solace.test".into(),
        };
        let _open_app = realtime::subscribe(&state, "app".into(), vec!["d".into()], &owner, sender);
        let result = handle_payload(
            &state,
            payload(json!([ingest(delivered(json!(3), "eaaaaab", &[]))])),
        )
        .await
        .unwrap();
        assert_eq!(result.enqueued_count, 0);
        let heard = tokio::time::timeout(std::time::Duration::from_secs(30), events.recv())
            .await
            .expect("a live update")
            .unwrap();
        realtime::stop(&state);
        assert_eq!(heard.sync.unwrap().email.created, ["eaaaaab"]);
    }

    #[tokio::test]
    async fn muted_and_reminder_deliveries_still_file_their_invitations() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|account, id| match account {
            "d" => reminder(id),
            _ => regular(id),
        })
        .await;
        let mut state = two_mailboxes(&database, &fake).await;
        std::sync::Arc::make_mut(&mut state.config).mail_receipt_polling = true;
        state
            .db
            .execute_unprepared(&format!(
                "INSERT INTO user_settings (id, user_id, push_notifications, updated_at) VALUES ('s-2', '{SECOND}', false, now())"
            ))
            .await
            .unwrap();
        let result = handle_payload(
            &state,
            payload(json!([
                ingest(delivered(json!(3), "eaaaaab", &[])),
                ingest(delivered(json!(3), "eaaaaac", &[])),
                ingest(delivered(json!(4), "faaaaab", &[])),
            ])),
        )
        .await
        .unwrap();
        assert_eq!(
            result.enqueued_count, 1,
            "bob's is handed over, then skipped as muted"
        );
        assert!(jobs(&state).await.is_empty());
        assert!(filed(&fake, &["faaaaab"]).await, "muted");
        assert!(
            filed(&fake, &["eaaaaab", "eaaaaac"]).await,
            "one body fetch for both of alice's reminders"
        );
    }
}
