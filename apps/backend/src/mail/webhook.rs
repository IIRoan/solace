//! The Stalwart webhook: HMAC-verified `message-ingest.ham` events become pushes by exact JMAP id, and a sync, for the linked mailbox their account id names.

mod routes;

pub use routes::routes;

use std::collections::{BTreeMap, HashMap};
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
use crate::telemetry::{log_ref, redact_pii};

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

/// `message-ingest.ham` data: Stalwart's numeric account id and the delivered email's JMAP id; the other keys, the SMTP envelope among them, are not read.
#[derive(Debug, Deserialize)]
struct IngestData {
    #[serde(rename = "accountId")]
    account_id: u32,
    id: String,
}

request_schema!(IngestData => zod::object([
    ("accountId", zod::number().int().gte(0.0).lte(f64::from(u32::MAX))),
    (
        "id",
        zod::string().refine(
            |value| value.as_str().is_some_and(is_stalwart_id),
            "Expected a Stalwart id",
            &[],
        ),
    ),
]));

/// Reject noncanonical ids so aliases cannot create duplicate notification jobs.
fn is_stalwart_id(id: &str) -> bool {
    STALWART
        .decode_u64(id)
        .is_ok_and(|value| STALWART.encode_u64(value).as_str() == id)
}

/// A delivery: the JMAP account id the directory stores and the delivered email's id.
#[derive(Debug, PartialEq, Eq)]
struct MailIngestEvent {
    account_id: String,
    email_id: String,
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

/// `message-ingest.ham` events with a valid account and email id; anything else is ignored.
fn ingest_events(payload: Payload) -> Vec<MailIngestEvent> {
    payload
        .events
        .into_iter()
        .filter(|event| event.kind == MAIL_INGEST_EVENT)
        .filter_map(|event| {
            let data: IngestData = validate(event.data.as_ref()).ok()?;
            Some(MailIngestEvent {
                account_id: STALWART
                    .encode_u64(u64::from(data.account_id))
                    .as_str()
                    .to_owned(),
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
        let Some(mailbox) = queries::linked_mailbox(&state.db, &account_id).await? else {
            continue;
        };
        let email_ids = sync::unique(email_ids);
        for ids in email_ids.chunks(sync::GET_BATCH_SIZE) {
            enqueued += push_emails(state, &mailbox, ids).await?;
        }
        delivered.push((mailbox, email_ids));
    }
    for (mailbox, email_ids) in delivered {
        realtime::on_delivery(
            state,
            &mailbox.stalwart_account_id,
            &mailbox.user_id,
            email_ids,
        );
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

/// How many of the mailbox's deliveries were handed to the push outbox, which may still skip them as duplicates or muted.
async fn push_emails(
    state: &AppState,
    mailbox: &queries::LinkedMailbox,
    email_ids: &[String],
) -> Result<usize, AppError> {
    let account_id = &mailbox.stalwart_account_id;
    let read = delivered_headers(state, account_id, email_ids)
        .await
        .inspect_err(|error| {
            tracing::warn!(
                account_ref = log_ref(account_id),
                error = %redact_pii(&error.to_string()),
                "Failed to read the delivered emails; pushing without the reminder check"
            );
        })
        .ok();
    let pushed: Vec<String> = email_ids
        .iter()
        .filter(|email_id| {
            let headers = read.as_ref().and_then(|read| read.get(email_id.as_str()));
            should_push(account_id, email_id, headers, &state.config.noreply_email)
        })
        .cloned()
        .collect();
    push::enqueue(&state.db, account_id, &mailbox.user_id, &pushed).await?;
    Ok(pushed.len())
}

/// The headers of a delivered email that mark a Solace reminder.
#[derive(Debug)]
struct Headers {
    from_email: Option<String>,
    message_ids: Vec<String>,
}

/// One `Email/get` of exactly these delivered ids as the mailbox owner: each listed id with its headers, each one Stalwart no longer has with `None`.
async fn delivered_headers(
    state: &AppState,
    account_id: &str,
    email_ids: &[String],
) -> Result<HashMap<String, Option<Headers>>, AppError> {
    let response = sync::call(
        state,
        "Email/get",
        json!({"accountId": account_id, "ids": email_ids, "properties": ["id", "from", "messageId"]}),
    )
    .await?;
    let mut read: HashMap<String, Option<Headers>> = sync::strings(response.get("notFound"))
        .into_iter()
        .map(|id| (id, None))
        .collect();
    for email in response
        .get("list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(id) = email.get("id").and_then(Value::as_str) {
            let headers = Headers {
                from_email: email
                    .pointer("/from/0/email")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                message_ids: sync::strings(email.get("messageId")),
            };
            read.insert(id.to_owned(), Some(headers));
        }
    }
    Ok(read)
}

/// No push for a Solace reminder or an email already gone (`Some(None)`); one still goes out when Stalwart could not say (`None`).
fn should_push(
    account_id: &str,
    email_id: &str,
    headers: Option<&Option<Headers>>,
    noreply_email: &str,
) -> bool {
    let reason = match headers {
        Some(Some(headers))
            if is_solace_reminder_mail(
                headers.from_email.as_deref(),
                headers.message_ids.iter().map(String::as_str),
                noreply_email,
            ) =>
        {
            "solace_reminder"
        }
        Some(None) => "email_gone",
        Some(Some(_)) | None => return true,
    };
    tracing::info!(
        account_ref = log_ref(account_id),
        email_ref = log_ref(email_id),
        reason,
        "Skipped mail push"
    );
    false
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
        json!({"id": "eekq5bxyyaaaaaaa", "createdAt": "2026-12-21T09:00:00Z", "type": MAIL_INGEST_EVENT, "data": data})
    }

    /// The `message-ingest.ham` data pinned Stalwart sends, with the delivery span's SMTP envelope.
    fn delivered(account_id: Value, id: &str, to: &[&str]) -> Value {
        json!({
            "accountId": account_id, "documentId": 1, "id": id, "mailboxId": [0], "blobId": "b1",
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
            (u64::MAX, "p333333333333"),
        ] {
            assert_eq!(STALWART.encode_u64(value).as_str(), text);
            assert!(is_stalwart_id(text));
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
            assert!(!is_stalwart_id(bad), "{bad:?}");
        }
    }

    #[test]
    fn ingest_events_take_the_numeric_account_and_the_exact_email_id() {
        let events = ingest_events(payload(json!([
            ingest(delivered(json!(3), "eaaaaab", &["sink@solace.test"])),
            ingest(delivered(json!(u32::MAX), "singleton", &[])),
            ingest(delivered(json!("d"), "eaaaaac", &[])),
            ingest(delivered(json!("3"), "eaaaaac", &[])),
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

    fn headers(from: Option<&str>, message_ids: &[&str]) -> Option<Headers> {
        Some(Headers {
            from_email: from.map(str::to_owned),
            message_ids: message_ids.iter().map(|id| (*id).to_owned()).collect(),
        })
    }

    #[test]
    fn only_the_delivered_email_itself_vetoes_a_push() {
        let push = |headers: Option<Option<Headers>>| {
            should_push("d", "eaaaaab", headers.as_ref(), NOREPLY)
        };
        let reminder = "<solace-reminder.x@solace.onl>";
        assert!(!push(Some(headers(
            Some("noreply@solace.onl"),
            &[reminder]
        ))));
        assert!(push(Some(headers(
            Some("mallory@evil.example"),
            &[reminder]
        ))));
        assert!(push(Some(headers(
            Some("noreply@solace.onl"),
            &["<solace-reminder.x@evil.example>"]
        ))));
        assert!(push(Some(headers(None, &[]))), "no From or Message-ID");
        assert!(!push(Some(None)), "deleted before the webhook arrived");
        assert!(push(None), "Stalwart could not say");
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
                ingest(delivered(json!("d"), "eaaaaaf", &[])),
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
                enqueued_count: 3,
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
            [
                job(OWNER, "eaaaaab", "d"),
                job(OWNER, "eaaaaae", "d"),
                job(SECOND, "faaaaab", "e"),
            ],
            "each owner gets only their own deliveries, never by a listed recipient, and a replayed one once"
        );
        let reads: Vec<Value> = header_reads(&fake)
            .iter()
            .map(|r| r.json()["methodCalls"][0][1].clone())
            .collect();
        assert_eq!(
            reads,
            [
                json!({"accountId": "d", "ids": ["eaaaaab", "eaaaaac", "eaaaaad", "eaaaaae"], "properties": ["id", "from", "messageId"]}),
                json!({"accountId": "e", "ids": ["faaaaab"], "properties": ["id", "from", "messageId"]}),
            ],
            "one exact read per mailbox, none for the unlinked account"
        );
        assert_eq!(fake.requests().len(), 2, "no offline body reads by default");
    }

    #[tokio::test]
    async fn a_failed_read_still_pushes_every_delivery() {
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
        .await
        .unwrap();
        assert_eq!(result.enqueued_count, 2);
        assert_eq!(jobs(&state).await.len(), 2);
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
