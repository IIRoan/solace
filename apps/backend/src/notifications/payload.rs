//! `notification_job.payload`: opaque references only; the iOS Notification Service Extension resolves content on-device.

use serde::Serialize;
use serde_json::{Map, Value};

const ALLOWED: [&str; 9] = [
    "scheduleId",
    "kind",
    "eventId",
    "minutesBefore",
    "dueAt",
    "inboundCount",
    "emailId",
    "accountId",
    "emailFallback",
];
const MAX_OPAQUE_ID_LENGTH: usize = 128;

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Payload {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub schedule_id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub event_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes_before: Option<i64>,
    /// When the reminder was due, in Unix seconds, so a late push still shows when the event starts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub inbound_count: Option<i64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub email_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub account_id: String,
    /// A reminder push whose email was dropped; if the push ends skipped, that email is queued instead.
    #[serde(skip_serializing_if = "is_false")]
    pub email_fallback: bool,
}

fn is_false(value: &bool) -> bool {
    !value
}

/// The payload, or `None` when it is malformed or carries anything but opaque references.
pub fn parse(raw: &str) -> Option<Payload> {
    // A JSON `null` payload reads as empty, as Go's decoder read it.
    let map = match serde_json::from_str::<Value>(raw) {
        Ok(Value::Object(map)) => map,
        Ok(Value::Null) => Map::new(),
        _ => return None,
    };
    if map.keys().any(|key| !ALLOWED.contains(&key.as_str())) {
        return None;
    }
    let payload = Payload {
        schedule_id: text(&map, "scheduleId")?,
        kind: text(&map, "kind")?,
        event_id: text(&map, "eventId")?,
        minutes_before: number(&map, "minutesBefore")?,
        due_at: number(&map, "dueAt")?,
        inbound_count: number(&map, "inboundCount")?,
        email_id: text(&map, "emailId")?,
        account_id: text(&map, "accountId")?,
        email_fallback: match map.get("emailFallback") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(flag)) => *flag,
            Some(_) => return None,
        },
    };
    let mail_refs = !payload.email_id.is_empty() || !payload.account_id.is_empty();
    let valid = match payload.kind.as_str() {
        "" => true,
        "event_reminder" => !mail_refs,
        "new_mail" => {
            payload.event_id.is_empty()
                && payload.schedule_id.is_empty()
                && payload.due_at.is_none()
                && payload.minutes_before.is_none()
                && !payload.email_fallback
        }
        _ => false,
    };
    let short = [
        &payload.event_id,
        &payload.email_id,
        &payload.account_id,
        &payload.schedule_id,
    ]
    .iter()
    .all(|id| id.len() <= MAX_OPAQUE_ID_LENGTH);
    (valid && short).then_some(payload)
}

/// A trimmed string field; absent or null is empty, any other type is invalid.
fn text(map: &Map<String, Value>, key: &str) -> Option<String> {
    match map.get(key) {
        None | Some(Value::Null) => Some(String::new()),
        Some(Value::String(value)) => Some(value.trim().to_owned()),
        Some(_) => None,
    }
}

/// An optional integer field; any other type is invalid.
fn number(map: &Map<String, Value>, key: &str) -> Option<Option<i64>> {
    match map.get(key) {
        None | Some(Value::Null) => Some(None),
        Some(value) => value.as_i64().map(Some),
    }
}
