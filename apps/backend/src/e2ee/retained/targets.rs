//! Closed retained-record sources and locked field-only writes.

use sea_orm::{ConnectionTrait, Statement, TransactionTrait};
use serde_json::Value;
use solace_api_types::e2ee::{ResealRetainedContentRequest, RetainedContentKind};

use crate::{auth::guard::RouteUser, error::AppError, state::AppState};

pub(super) fn notification(kind: RetainedContentKind) -> bool {
    matches!(
        kind,
        RetainedContentKind::ReminderTitle
            | RetainedContentKind::ReminderLead
            | RetainedContentKind::TrashReminderTitle
            | RetainedContentKind::TrashReminderLead
    )
}

/// A Lists idea carries its picture, so its envelope may reach the Lists routes' own limit.
pub(super) fn max_bytes(kind: RetainedContentKind) -> usize {
    match kind {
        RetainedContentKind::ListItem => 524_288,
        _ => 65_536,
    }
}

/// Lists values can exceed the parser's bound, so they are matched as the exact envelope every client writes.
pub(super) fn generation(kind: RetainedContentKind, column: &str) -> String {
    match kind {
        RetainedContentKind::ListItem | RetainedContentKind::ListShareKey => {
            written_generation(column)
        }
        _ => format!("public.solace_retained_content_generation({column})"),
    }
}

/// What the inventory reads: a Lists value is judged by its start, so a board of pictures is never loaded only to be counted.
pub(super) fn claimed_generation(kind: RetainedContentKind, column: &str) -> String {
    match kind {
        RetainedContentKind::ListItem | RetainedContentKind::ListShareKey => {
            started_generation(column)
        }
        _ => generation(kind, column),
    }
}

pub(super) fn started_generation(column: &str) -> String {
    format!(
        r#"CASE WHEN left({column}, 128) ~ '^\{{"version":[12],"algorithm":"AES-GCM","iv":"[A-Za-z0-9_-]+","ciphertext":"[A-Za-z0-9_-]' THEN to_jsonb(substr({column}, 12, 1)::int) END"#
    )
}

/// Anything but the closed envelope in its written field order is refused a replacement.
fn written_generation(column: &str) -> String {
    format!(
        r#"CASE WHEN {column} ~ '^\{{"version":[12],"algorithm":"AES-GCM","iv":"[A-Za-z0-9_-]+","ciphertext":"[A-Za-z0-9_-]+"\}}$' THEN to_jsonb(substr({column}, 12, 1)::int) END"#
    )
}

pub(super) fn trash_array(field: &str) -> String {
    format!(
        "CASE WHEN jsonb_typeof(t.rows -> '{field}') = 'array' THEN t.rows -> '{field}' ELSE '[null]'::jsonb END"
    )
}

pub(super) fn source(kind: RetainedContentKind) -> (&'static str, String) {
    use RetainedContentKind::*;
    let (label, table, column, version) = match kind {
        CalendarName => (
            "calendarName",
            "calendar",
            "encrypted_name",
            "encryption_key_version",
        ),
        CategoryName => (
            "categoryName",
            "event_category",
            "encrypted_name",
            "encryption_key_version",
        ),
        AppSettings => ("appSettings", "user_settings", "encrypted_preferences", "1"),
        MailSettings => (
            "mailSettings",
            "user_mail_settings",
            "encrypted_content",
            "encryption_key_version",
        ),
        RecentContacts => (
            "recentContacts",
            "user_recent_contacts",
            "encrypted_content",
            "encryption_key_version",
        ),
        SubscriptionUrl => (
            "subscriptionUrls",
            "calendar_subscription",
            "encrypted_url",
            "1",
        ),
        // A shared idea has no owner here: its list's own key seals it, never an account root.
        ListItem => {
            return (
                "listItems",
                "SELECT id, encrypted_content AS content, encryption_key_version AS version, NULL::text AS event_id FROM list_item WHERE user_id = $1".into(),
            );
        }
        ListShareKey => {
            return (
                "listShareKeys",
                "SELECT share_id AS id, encrypted_key AS content, encryption_key_version AS version, NULL::text AS event_id FROM list_share_member WHERE user_id = $1".into(),
            );
        }
        TrashEvent => {
            return (
                "trashEvents",
                format!(
                    "SELECT t.id || ':' || (e ->> 'id') AS id, e ->> 'encrypted_content' AS content, CASE e -> 'encryption_key_version' WHEN '1'::jsonb THEN 1 WHEN '2'::jsonb THEN 2 ELSE 0 END AS version, e ->> 'id' AS event_id FROM event_trash t CROSS JOIN LATERAL jsonb_array_elements({}) e WHERE t.user_id = $1 AND e ->> 'subscription_id' IS NULL AND (e ->> 'encryption_state' = 'encrypted' OR e ->> 'encryption_state' IS NULL)",
                    trash_array("events")
                ),
            );
        }
        ReminderTitle | ReminderLead => {
            let (label, field) = if kind == ReminderTitle {
                ("reminderTitle", "encrypted_display_title")
            } else {
                ("reminderLead", "encrypted_lead")
            };
            return (
                label,
                format!(
                    "SELECT n.id, n.{field} AS content, 1 AS version, n.event_id FROM event_notification n JOIN calendar_event e ON e.id = n.event_id WHERE e.user_id = $1 AND n.{field} IS NOT NULL"
                ),
            );
        }
        TrashReminderTitle | TrashReminderLead => {
            let (label, field) = if kind == TrashReminderTitle {
                ("trashReminderTitle", "encrypted_display_title")
            } else {
                ("trashReminderLead", "encrypted_lead")
            };
            return (
                label,
                format!(
                    "SELECT t.id || ':' || (n ->> 'id') AS id, n ->> '{field}' AS content, 1 AS version, n ->> 'event_id' AS event_id FROM event_trash t CROSS JOIN LATERAL jsonb_array_elements({}) n WHERE t.user_id = $1 AND n ->> '{field}' IS NOT NULL",
                    trash_array("reminders")
                ),
            );
        }
    };
    (
        label,
        format!(
            "SELECT id, {column} AS content, {version} AS version, NULL::text AS event_id FROM {table} WHERE user_id = $1 AND {column} IS NOT NULL"
        ),
    )
}

pub(super) async fn replace(
    state: &AppState,
    user: &RouteUser,
    request: &ResealRetainedContentRequest,
    replacement: &str,
) -> Result<u64, AppError> {
    use RetainedContentKind::*;
    let (table, column, version) = match request.kind {
        CalendarName => ("calendar", "encrypted_name", "encryption_key_version"),
        CategoryName => ("event_category", "encrypted_name", "encryption_key_version"),
        AppSettings => ("user_settings", "encrypted_preferences", "1"),
        MailSettings => (
            "user_mail_settings",
            "encrypted_content",
            "encryption_key_version",
        ),
        RecentContacts => (
            "user_recent_contacts",
            "encrypted_content",
            "encryption_key_version",
        ),
        SubscriptionUrl => ("calendar_subscription", "encrypted_url", "1"),
        ListItem => ("list_item", "encrypted_content", "encryption_key_version"),
        ListShareKey => (
            "list_share_member",
            "encrypted_key",
            "encryption_key_version",
        ),
        ReminderTitle | ReminderLead => {
            let column = if request.kind == ReminderTitle {
                "encrypted_display_title"
            } else {
                "encrypted_lead"
            };
            // Lock the event first, like trash creation, so the ciphertext cannot be copied while its schedule changes.
            let db = state.db.begin().await?;
            let owned = db.query_one_raw(Statement::from_sql_and_values(db.get_database_backend(), "SELECT e.id FROM calendar_event e JOIN event_notification n ON n.event_id = e.id WHERE n.id = $1 AND e.user_id = $2 FOR UPDATE OF e", [request.id.as_str().into(), user.id.as_str().into()])).await?;
            let changed = if owned.is_some() && request.encryption_key_version == 1 {
                db.execute_raw(Statement::from_sql_and_values(db.get_database_backend(), format!("UPDATE event_notification SET {column} = $1 WHERE id = $2 AND {column} = $3"), [replacement.into(), request.id.as_str().into(), request.expected_encrypted_content.as_str().into()])).await?.rows_affected()
            } else {
                0
            };
            db.commit().await?;
            return Ok(changed);
        }
        TrashEvent | TrashReminderTitle | TrashReminderLead => {
            return replace_trash(state, user, request, replacement).await;
        }
    };
    // URL binding also needs current-root ciphertext CAS; inventory still offers only historical-root envelopes.
    let historical = if request.kind == SubscriptionUrl {
        format!(
            "{} IN ('1'::jsonb, '2'::jsonb)",
            generation(request.kind, column)
        )
    } else {
        format!("{} = '1'::jsonb", generation(request.kind, column))
    };
    let id = if request.kind == ListShareKey {
        "share_id"
    } else {
        "id"
    };
    // Identifiers come only from the closed enum; caller values are bound parameters.
    Ok(state.db.execute_raw(Statement::from_sql_and_values(state.db.get_database_backend(), format!("UPDATE {table} SET {column} = $1 WHERE {id} = $2 AND user_id = $3 AND {column} = $4 AND {version} = $5 AND {historical}"), [replacement.into(), request.id.as_str().into(), user.id.as_str().into(), request.expected_encrypted_content.as_str().into(), request.encryption_key_version.into()])).await?.rows_affected())
}

async fn replace_trash(
    state: &AppState,
    user: &RouteUser,
    request: &ResealRetainedContentRequest,
    replacement: &str,
) -> Result<u64, AppError> {
    let Some((trash_id, record_id)) = request.id.split_once(':') else {
        return Ok(0);
    };
    let db = state.db.begin().await?;
    // Restore and purge acquire this same row lock; migration never restores or recreates an entry.
    let row = db
        .query_one_raw(Statement::from_sql_and_values(
            db.get_database_backend(),
            "SELECT rows FROM event_trash WHERE id = $1 AND user_id = $2 FOR UPDATE",
            [trash_id.into(), user.id.as_str().into()],
        ))
        .await?;
    let Some(row) = row else { return Ok(0) };
    let mut rows: Value = row.try_get("", "rows")?;
    let (array, column) = match request.kind {
        RetainedContentKind::TrashEvent => ("events", "encrypted_content"),
        RetainedContentKind::TrashReminderTitle => ("reminders", "encrypted_display_title"),
        RetainedContentKind::TrashReminderLead => ("reminders", "encrypted_lead"),
        _ => return Ok(0),
    };
    let Some(records) = rows.get_mut(array).and_then(Value::as_array_mut) else {
        return Ok(0);
    };
    // Ambiguous saved identities are not safe to migrate.
    if records
        .iter()
        .filter(|record| record["id"].as_str() == Some(record_id))
        .count()
        != 1
    {
        return Ok(0);
    }
    let Some(record) = records
        .iter_mut()
        .find(|record| record["id"].as_str() == Some(record_id))
    else {
        return Ok(0);
    };
    if record[column].as_str() != Some(request.expected_encrypted_content.as_str()) {
        return Ok(0);
    }
    if array == "events" {
        if record["encryption_key_version"].as_i64()
            != Some(i64::from(request.encryption_key_version))
            || record["encryption_state"].as_str() != Some("encrypted")
            || !record["subscription_id"].is_null()
        {
            return Ok(0);
        }
        let classified = db
            .query_one_raw(Statement::from_sql_and_values(
                db.get_database_backend(),
                format!(
                    "SELECT {} = '1'::jsonb AS historical",
                    generation(request.kind, "$1")
                ),
                [request.expected_encrypted_content.as_str().into()],
            ))
            .await?;
        let historical = match classified {
            Some(row) => row.try_get::<Option<bool>>("", "historical")?,
            None => None,
        };
        if historical != Some(true) {
            return Ok(0);
        }
    } else if request.encryption_key_version != 1 {
        return Ok(0);
    }
    let Some(object) = record.as_object_mut() else {
        return Ok(0);
    };
    object.insert(column.into(), Value::String(replacement.into()));
    let changed = db
        .execute_raw(Statement::from_sql_and_values(
            db.get_database_backend(),
            "UPDATE event_trash SET rows = $1 WHERE id = $2 AND user_id = $3",
            [rows.into(), trash_id.into(), user.id.as_str().into()],
        ))
        .await?
        .rows_affected();
    db.commit().await?;
    Ok(changed)
}
