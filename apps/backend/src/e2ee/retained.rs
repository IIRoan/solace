//! Owner-scoped historical ciphertext inventory and identity-preserving compare-and-replace.

use sea_orm::{AccessMode, ConnectionTrait, IsolationLevel, Statement, TransactionTrait};
use solace_api_types::SuccessMessage;
use solace_api_types::e2ee::{
    ResealRetainedContentRequest, RetainedContent, RetainedContentCount, RetainedContentCursor,
    RetainedContentInventory, RetainedContentKind, RetainedContentQuery,
    RetainedContentReplacement,
};

use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::state::AppState;

mod readers;
mod targets;

pub use readers::totals;

const KINDS: [RetainedContentKind; 13] = [
    RetainedContentKind::CalendarName,
    RetainedContentKind::CategoryName,
    RetainedContentKind::AppSettings,
    RetainedContentKind::MailSettings,
    RetainedContentKind::RecentContacts,
    RetainedContentKind::SubscriptionUrl,
    RetainedContentKind::TrashEvent,
    RetainedContentKind::ReminderTitle,
    RetainedContentKind::ReminderLead,
    RetainedContentKind::TrashReminderTitle,
    RetainedContentKind::TrashReminderLead,
    RetainedContentKind::ListItem,
    RetainedContentKind::ListShareKey,
];

const MAX_PAGE_BYTES: usize = 524_288;

/// The key generation an event's ciphertext names, or NULL when it is no closed envelope.
pub(super) fn event_generation(column: &str) -> String {
    targets::generation(RetainedContentKind::TrashEvent, column)
}

/// How many trash entries of `$1` still hold content that is not bound to its event.
pub(super) fn unbound_trash_entries() -> String {
    format!(
        "SELECT count(DISTINCT t.id) AS n FROM {} AND {}",
        readers::sealed_trash_events(),
        readers::UNBOUND_TRASH_EVENT
    )
}

/// Each kind's label, rows and generation; invalid JSON stays unclassified instead of emptying the backlog.
fn sources(judge: targets::Judge) -> [(&'static str, String, String); 13] {
    KINDS.map(|kind| {
        let (label, source) = targets::source(kind);
        let generation = if targets::notification(kind) {
            "NULL::jsonb".into()
        } else if kind == RetainedContentKind::TrashEvent {
            format!(
                "CASE WHEN version IN (1, 2) AND id IS NOT NULL AND event_id IS NOT NULL THEN {} ELSE NULL::jsonb END",
                targets::generation(kind, "content")
            )
        } else if matches!(
            kind,
            RetainedContentKind::ListItem | RetainedContentKind::ListShareKey
        ) {
            judge("content")
        } else {
            targets::generation(kind, "content")
        };
        (label, source, generation)
    })
}

async fn inventory_counts<C: ConnectionTrait>(
    db: &C,
    owner: Option<&str>,
    sources: &[(&str, String, String)],
    judge: targets::Judge,
) -> Result<Vec<RetainedContentCount>, AppError> {
    let mut queries = Vec::new();
    let mut add = |kind: &str, source: &str| {
        let position = queries.len();
        // OFFSET 0 keeps PostgreSQL from repeating the generation parser for each aggregate filter.
        queries.push(format!(
            "SELECT {position} AS ordinal, '{kind}' AS kind, count(*) AS total,
             count(*) FILTER (WHERE generation = '1'::jsonb) AS generation_one,
             count(*) FILTER (WHERE generation IS NULL OR generation NOT IN ('1'::jsonb, '2'::jsonb)) AS unclassified
             FROM ({source} OFFSET 0) ciphertext"
        ));
    };
    for (label, source, generation) in sources {
        add(
            label,
            &format!("SELECT {generation} AS generation FROM ({source}) records"),
        );
    }
    for (kind, source) in [
        ("liveEvents", format!("SELECT {} AS generation FROM calendar_event WHERE user_id = $1 AND subscription_id IS NULL AND encryption_state = 'encrypted'", event_generation("encrypted_content"))),
        ("pendingReminders", "SELECT NULL::jsonb AS generation FROM event_notification n JOIN calendar_event e ON e.id = n.event_id WHERE e.user_id = $1 AND NOT n.is_sent AND n.is_enabled AND n.notification_time > (now() AT TIME ZONE 'UTC')".into()),
        ("storedReminders", "SELECT NULL::jsonb AS generation FROM event_notification n JOIN calendar_event e ON e.id = n.event_id WHERE e.user_id = $1".into()),
        ("trashedReminders", format!("SELECT NULL::jsonb AS generation FROM event_trash t CROSS JOIN LATERAL jsonb_array_elements({}) n WHERE t.user_id = $1", targets::trash_array("reminders"))),
        // Mail reseals its own key history on the device, where the saved revision guards against a rollback.
        ("mailTrustDirectory", format!("SELECT {} AS generation FROM (SELECT regexp_replace(encrypted_trust, '^mt1\\.', '') AS content FROM user_mail_trust WHERE user_id = $1) trust", judge("content"))),
        ("mailTrustRecords", format!("SELECT {} AS generation FROM user_mail_trust_record WHERE user_id = $1", judge("encrypted_record"))),
        // Clients open the secret by the version inside it, so its label alone proves nothing.
        ("mailVaultSecret", format!("SELECT CASE WHEN wrap_algorithm = 'e2ee-account-key-v' || (named #>> '{{}}') THEN named END AS generation FROM (SELECT v.wrap_algorithm, {} AS named FROM {}) vaults", event_generation("v.wrapped_secret"), readers::VAULTS)),
    ] {
        add(kind, &source);
    }
    let sql = format!("{} ORDER BY ordinal", queries.join(" UNION ALL "));
    db.query_all_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        sql,
        [owner.into()],
    ))
    .await?
    .into_iter()
    .map(|row| {
        Ok(RetainedContentCount {
            kind: row.try_get("", "kind")?,
            total: row.try_get("", "total")?,
            generation_one: row.try_get("", "generation_one")?,
            unclassified: row.try_get("", "unclassified")?,
        })
    })
    .collect()
}

pub async fn inventory(
    state: &AppState,
    user: &RouteUser,
    query: RetainedContentQuery,
) -> Result<RetainedContentInventory, AppError> {
    if query.after_kind.is_some() != query.after_id.is_some() {
        return Err(AppError::validation("Both cursor fields are required."));
    }
    let after_kind_index = query
        .after_kind
        .and_then(|kind| KINDS.iter().position(|candidate| *candidate == kind));
    let db = state
        .db
        .begin_with_config(
            Some(IsolationLevel::RepeatableRead),
            Some(AccessMode::ReadOnly),
        )
        .await?;
    let account_key_version = super::service::account_key_version(&db, &user.id).await?;
    let sources = sources(targets::started_generation);
    let counts =
        inventory_counts(&db, Some(&user.id), &sources, targets::started_generation).await?;
    let readers = readers::counts(&db, Some(&user.id)).await?;
    let mut batch: Vec<RetainedContent> = Vec::new();
    let mut bytes = 0;
    let mut more = false;
    for (index, kind) in KINDS.into_iter().enumerate() {
        let (_, source, generation) = &sources[index];
        let count = &counts[index];
        if count.total == 0 || (!targets::notification(kind) && count.generation_one == 0) {
            continue;
        }
        if account_key_version < 2 || more || after_kind_index.is_some_and(|after| index < after) {
            continue;
        }
        let after_id = (query.after_kind == Some(kind))
            .then_some(query.after_id.as_deref())
            .flatten();
        let named = if targets::notification(kind) {
            "event_id IS NOT NULL".into()
        } else {
            format!("{generation} = '1'::jsonb")
        };
        // A damaged value over the limit could never be replaced and would end the page before the ones after it.
        let candidate = format!(
            "octet_length(content) <= {} AND {named}",
            targets::max_bytes(kind)
        );
        // The running size keeps ideas with pictures from loading many pages' worth of ciphertext at once.
        let rows = db.query_all_raw(Statement::from_sql_and_values(db.get_database_backend(), format!("SELECT id, content, version, event_id FROM (SELECT *, sum(octet_length(content)) OVER (ORDER BY id) - octet_length(content) AS bytes_before FROM ({source}) records WHERE id IS NOT NULL AND {candidate} AND ($2::text IS NULL OR id > $2)) page WHERE bytes_before <= {MAX_PAGE_BYTES} ORDER BY id LIMIT 33"), [user.id.as_str().into(), after_id.into()])).await?;
        for row in rows {
            let encrypted_content: String = row.try_get("", "content")?;
            if batch.len() == 32 || bytes + encrypted_content.len() > MAX_PAGE_BYTES {
                more = true;
                break;
            }
            bytes += encrypted_content.len();
            batch.push(RetainedContent {
                kind,
                id: row.try_get("", "id")?,
                encrypted_content,
                encryption_key_version: row.try_get("", "version")?,
                event_id: row.try_get("", "event_id")?,
            });
        }
    }
    db.commit().await?;
    let next_cursor = if more {
        batch.last().map(|record| RetainedContentCursor {
            kind: record.kind,
            id: record.id.clone(),
        })
    } else {
        None
    };
    Ok(RetainedContentInventory {
        account_key_version,
        counts,
        readers,
        batch,
        next_cursor,
        unmeasured: [
            "mailMessages",
            "mailDrafts",
            "mailSent",
            "mailAttachments",
            "mailboxNames",
            "mailVaultHistory",
            "deviceRecoveryCopies",
            "infrastructureBackups",
        ]
        .map(str::to_owned)
        .to_vec(),
    })
}

fn valid_notification(wire: &str) -> bool {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    let mut parts = wire.split('.');
    let (Some("v1"), Some(iv), Some(ciphertext), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    URL_SAFE_NO_PAD
        .decode(iv)
        .is_ok_and(|bytes| bytes.len() == 12)
        && URL_SAFE_NO_PAD
            .decode(ciphertext)
            .is_ok_and(|bytes| bytes.len() >= 16)
}

pub async fn reseal(
    state: &AppState,
    user: &RouteUser,
    request: ResealRetainedContentRequest,
) -> Result<SuccessMessage, AppError> {
    if super::service::account_key_version(&state.db, &user.id).await? < 2 {
        return Err(AppError::Conflict(
            "Migrate the account key before resealing content.".into(),
        ));
    }
    let encrypted_content = match (
        &request.encrypted_content,
        targets::notification(request.kind),
    ) {
        (RetainedContentReplacement::Envelope(envelope), false) => serde_json::to_string(envelope)
            .map_err(|_| AppError::internal("Ciphertext envelope unavailable"))?,
        (RetainedContentReplacement::Notification(wire), true) if valid_notification(wire) => {
            wire.clone()
        }
        _ => {
            return Err(AppError::validation(
                "Ciphertext format does not match the retained kind.",
            ));
        }
    };
    let max_bytes = targets::max_bytes(request.kind);
    if encrypted_content.len() > max_bytes || request.expected_encrypted_content.len() > max_bytes {
        return Err(AppError::validation(
            "Ciphertext envelope exceeds its byte limit.",
        ));
    }
    let changed = targets::replace(state, user, &request, &encrypted_content).await?;
    if changed == 0 {
        return Err(AppError::Conflict(
            "Content changed or is no longer available.".into(),
        ));
    }
    Ok(SuccessMessage {
        success: true,
        message: "Content resealed".into(),
    })
}
