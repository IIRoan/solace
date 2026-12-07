//! Owner-scoped historical ciphertext inventory and identity-preserving compare-and-replace.

use sea_orm::{AccessMode, ConnectionTrait, IsolationLevel, Statement, TransactionTrait};
use solace_api_types::SuccessMessage;
use solace_api_types::e2ee::{
    ResealRetainedContentRequest, RetainedContent, RetainedContentCount, RetainedContentCursor,
    RetainedContentInventory, RetainedContentKind, RetainedContentQuery,
};

use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::state::AppState;

const KINDS: [RetainedContentKind; 5] = [
    RetainedContentKind::CalendarName,
    RetainedContentKind::CategoryName,
    RetainedContentKind::AppSettings,
    RetainedContentKind::MailSettings,
    RetainedContentKind::RecentContacts,
];

fn target(kind: RetainedContentKind) -> (&'static str, &'static str, &'static str, &'static str) {
    match kind {
        RetainedContentKind::CalendarName => (
            "calendarName",
            "calendar",
            "encrypted_name",
            "encryption_key_version",
        ),
        RetainedContentKind::CategoryName => (
            "categoryName",
            "event_category",
            "encrypted_name",
            "encryption_key_version",
        ),
        RetainedContentKind::AppSettings => {
            ("appSettings", "user_settings", "encrypted_preferences", "1")
        }
        RetainedContentKind::MailSettings => (
            "mailSettings",
            "user_mail_settings",
            "encrypted_content",
            "encryption_key_version",
        ),
        RetainedContentKind::RecentContacts => (
            "recentContacts",
            "user_recent_contacts",
            "encrypted_content",
            "encryption_key_version",
        ),
    }
}

/// Invalid JSON remains unclassified instead of turning a malformed blob into an empty backlog.
fn generation(column: &str) -> String {
    format!("public.solace_retained_content_generation({column})")
}

async fn count<C: ConnectionTrait>(
    db: &C,
    owner: &str,
    kind: &str,
    source: &str,
) -> Result<RetainedContentCount, AppError> {
    let row = db.query_one_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        format!("SELECT count(*) AS total, count(*) FILTER (WHERE generation = '1'::jsonb) AS generation_one, count(*) FILTER (WHERE generation IS NULL OR generation NOT IN ('1'::jsonb, '2'::jsonb)) AS unclassified FROM ({source}) ciphertext"),
        [owner.into()],
    )).await?.ok_or_else(|| AppError::internal("retained count missing"))?;
    Ok(RetainedContentCount {
        kind: kind.into(),
        total: row.try_get("", "total")?,
        generation_one: row.try_get("", "generation_one")?,
        unclassified: row.try_get("", "unclassified")?,
    })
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
    let mut counts = Vec::new();
    let mut batch: Vec<RetainedContent> = Vec::new();
    let mut bytes = 0;
    let mut more = false;
    for (index, kind) in KINDS.into_iter().enumerate() {
        let (label, table, column, version) = target(kind);
        let generation = generation(column);
        counts.push(count(&db, &user.id, label, &format!("SELECT {generation} AS generation FROM {table} WHERE user_id = $1 AND {column} IS NOT NULL")).await?);
        if account_key_version < 2 || more || after_kind_index.is_some_and(|after| index < after) {
            continue;
        }
        let after_id = (query.after_kind == Some(kind))
            .then_some(query.after_id.as_deref())
            .flatten();
        let rows = db.query_all_raw(Statement::from_sql_and_values(db.get_database_backend(), format!("SELECT id, {column} AS content, {version} AS version FROM {table} WHERE user_id = $1 AND {generation} = '1'::jsonb AND ($2::text IS NULL OR id > $2) ORDER BY id LIMIT 33"), [user.id.as_str().into(), after_id.into()])).await?;
        for row in rows {
            let encrypted_content: String = row.try_get("", "content")?;
            if batch.len() == 32 || bytes + encrypted_content.len() > 524_288 {
                more = true;
                break;
            }
            bytes += encrypted_content.len();
            batch.push(RetainedContent {
                kind,
                id: row.try_get("", "id")?,
                encrypted_content,
                encryption_key_version: row.try_get("", "version")?,
            });
        }
    }
    for (kind, source) in [
        ("liveEvents", format!("SELECT {} AS generation FROM calendar_event WHERE user_id = $1 AND subscription_id IS NULL AND encryption_state = 'encrypted'", generation("encrypted_content"))),
        ("trashEvents", format!("SELECT {} AS generation FROM event_trash t CROSS JOIN LATERAL jsonb_array_elements(t.rows -> 'events') e WHERE t.user_id = $1 AND e ->> 'subscription_id' IS NULL AND e ->> 'encryption_state' = 'encrypted'", generation("(e ->> 'encrypted_content')"))),
        ("subscriptionUrls", format!("SELECT {} AS generation FROM calendar_subscription WHERE user_id = $1 AND encrypted_url IS NOT NULL", generation("encrypted_url"))),
        ("pendingReminders", "SELECT NULL::jsonb AS generation FROM event_notification n JOIN calendar_event e ON e.id = n.event_id WHERE e.user_id = $1 AND NOT n.is_sent AND n.is_enabled AND n.notification_time > (now() AT TIME ZONE 'UTC')".into()),
        ("storedReminders", "SELECT NULL::jsonb AS generation FROM event_notification n JOIN calendar_event e ON e.id = n.event_id WHERE e.user_id = $1".into()),
        ("trashedReminders", "SELECT NULL::jsonb AS generation FROM event_trash t CROSS JOIN LATERAL jsonb_array_elements(t.rows -> 'reminders') n WHERE t.user_id = $1".into()),
    ] {
        counts.push(count(&db, &user.id, kind, &source).await?);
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

const MAX_ENVELOPE_BYTES: usize = 65_536;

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
    let encrypted_content = serde_json::to_string(&request.encrypted_content)
        .map_err(|_| AppError::internal("Ciphertext envelope unavailable"))?;
    if encrypted_content.len() > MAX_ENVELOPE_BYTES
        || request.expected_encrypted_content.len() > MAX_ENVELOPE_BYTES
    {
        return Err(AppError::validation(
            "Ciphertext envelope exceeds its byte limit.",
        ));
    }
    let (_, table, column, version) = target(request.kind);
    // Table and column names come only from the closed enum; every caller value is a bound parameter.
    let changed = state.db.execute_raw(Statement::from_sql_and_values(state.db.get_database_backend(), format!("UPDATE {table} SET {column} = $1 WHERE id = $2 AND user_id = $3 AND {column} = $4 AND {version} = $5 AND {} = '1'::jsonb", generation(column)), [encrypted_content.into(), request.id.into(), user.id.as_str().into(), request.expected_encrypted_content.into(), request.encryption_key_version.into()])).await?.rows_affected();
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
