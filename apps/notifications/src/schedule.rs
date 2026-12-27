//! Due `event_notification` rows become one `notification_job` per channel, in the transaction that marks them sent or moves a series on to its next occurrence.

use sea_orm::sqlx::{self, Executor, PgPool, Postgres};
use serde_json::json;
use solace_server::instant;
use solace_server::notifications::calculator::Occurrences;
use time::PrimitiveDateTime;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Due {
    pub id: String,
    pub event_id: String,
    pub user_id: String,
    pub minutes_before: i32,
    /// The scheduled `notification_time`, in Unix seconds.
    pub due_at: i64,
    pub email: bool,
    pub push: bool,
    pub has_push_device: bool,
    /// The account email is the user's own Solace mailbox.
    pub mails_to_own_mailbox: bool,
}

const CLAIM_DUE: &str = r#"
    SELECT
        en.id,
        en.event_id,
        ce.user_id,
        en.minutes_before,
        en.notification_time,
        COALESCE(us."emailNotifications", TRUE),
        COALESCE(us.push_notifications, TRUE),
        EXISTS (
            SELECT 1 FROM push_device pd
            WHERE pd.user_id = ce.user_id AND pd.is_enabled = TRUE
        ),
        EXISTS (
            SELECT 1 FROM mail_directory_entry mde
            WHERE mde.user_id = ce.user_id AND LOWER(mde.email) = LOWER(u.email)
        ),
        ce.start,
        ce.timezone,
        ce.recurrence,
        ARRAY(SELECT exception_date FROM recurrence_exception WHERE parent_event_id = ce.id)
    FROM event_notification en
    INNER JOIN calendar_event ce ON ce.id = en.event_id
    INNER JOIN "user" u ON u.id = ce.user_id
    LEFT JOIN user_settings us ON us.user_id = ce.user_id
    WHERE en.notification_time <= $1
      AND en.is_enabled = TRUE
      AND en.is_sent = FALSE
    ORDER BY en.notification_time ASC
    LIMIT 50
    FOR UPDATE OF en SKIP LOCKED
"#;

const INSERT_JOB: &str = r#"
    INSERT INTO notification_job (
        id, user_id, kind, channel, event_id, payload, status, attempts, available_at, created_at, updated_at
    ) VALUES ($1, $2, 'event_reminder', $3, $4, $5::jsonb, 'pending', 0, NOW(), NOW(), NOW())
"#;

type DueRow = (
    String,
    String,
    String,
    i32,
    PrimitiveDateTime,
    bool,
    bool,
    bool,
    bool,
    PrimitiveDateTime,
    String,
    Option<String>,
    Vec<PrimitiveDateTime>,
);

/// Claims reminders due by `now` (to the minute) and queues their jobs; returns how many were claimed.
pub async fn claim_due(db: &PgPool, now: PrimitiveDateTime) -> Result<usize, sqlx::Error> {
    let minute = now.replace_time(
        time::Time::from_hms(now.hour(), now.minute(), 0).unwrap_or(time::Time::MIDNIGHT),
    );
    let mut tx = db.begin().await?;
    let rows: Vec<DueRow> = sqlx::query_as(CLAIM_DUE)
        .bind(minute)
        .fetch_all(&mut *tx)
        .await?;
    let count = rows.len();
    for (
        id,
        event_id,
        user_id,
        minutes_before,
        due_at,
        email,
        push,
        has_push_device,
        own_mailbox,
        start,
        timezone,
        recurrence,
        exceptions,
    ) in rows
    {
        let occurrences = Occurrences::new(start, recurrence.as_deref(), exceptions);
        let next = recurrence.and_then(|_| {
            let next =
                occurrences.next_schedule(minutes_before, &timezone, instant::unix_millis(minute));
            next.ok().flatten()
        });
        let next_time = next
            .as_ref()
            .and_then(|next| instant::from_unix_millis(next.notification_time_ms));
        sqlx::query(
            "UPDATE event_notification SET is_sent = $2 IS NULL, notification_time = COALESCE($2, notification_time), \
             notification_date_local = COALESCE($3, notification_date_local), updated_at = NOW() WHERE id = $1",
        )
        .bind(&id)
        .bind(next_time)
        .bind(next.map(|next| next.notification_date_local))
        .execute(&mut *tx)
        .await?;
        if occurrences
            .reminded_at(instant::unix_millis(due_at), minutes_before)
            .is_none()
        {
            continue;
        }
        let due = Due {
            id,
            event_id,
            user_id,
            minutes_before,
            due_at: due_at.assume_utc().unix_timestamp(),
            email,
            push,
            has_push_device,
            mails_to_own_mailbox: own_mailbox,
        };
        for channel in channels_for(&due) {
            let fallback = channel == "push" && email_deferred_to_push(&due);
            insert_job(
                &mut *tx,
                &due.user_id,
                &due.event_id,
                Reminder {
                    schedule_id: due.id.clone(),
                    minutes_before: due.minutes_before,
                    due_at: Some(due.due_at),
                },
                channel,
                fallback,
            )
            .await?;
        }
    }
    tx.commit().await?;
    Ok(count)
}

/// Reminder mail into the user's own Solace inbox would only duplicate the push on the same device.
fn email_deferred_to_push(due: &Due) -> bool {
    due.email && due.push && due.has_push_device && due.mails_to_own_mailbox
}

pub fn channels_for(due: &Due) -> Vec<&'static str> {
    let mut channels = Vec::new();
    if due.email && !email_deferred_to_push(due) {
        channels.push("email");
    }
    if due.push && due.has_push_device {
        channels.push("push");
    }
    channels
}

/// Which reminder of the event a job sends, and when it was due.
struct Reminder {
    schedule_id: String,
    minutes_before: i32,
    due_at: Option<i64>,
}

/// Opaque refs only; the encrypted title is read at push time.
fn reminder_payload(event_id: &str, reminder: &Reminder, email_fallback: bool) -> String {
    json!(crate::payload::Payload {
        kind: "event_reminder".into(),
        event_id: event_id.into(),
        schedule_id: reminder.schedule_id.clone(),
        minutes_before: Some(i64::from(reminder.minutes_before)),
        due_at: reminder.due_at,
        email_fallback,
        ..Default::default()
    })
    .to_string()
}

async fn insert_job<'e>(
    db: impl Executor<'e, Database = Postgres>,
    user_id: &str,
    event_id: &str,
    reminder: Reminder,
    channel: &str,
    email_fallback: bool,
) -> Result<(), sqlx::Error> {
    sqlx::query(INSERT_JOB)
        .bind(hex::encode(rand::random::<[u8; 16]>()))
        .bind(user_id)
        .bind(channel)
        .bind(event_id)
        .bind(reminder_payload(event_id, &reminder, email_fallback))
        .execute(db)
        .await?;
    Ok(())
}

/// Queues the reminder email that was deferred to a push job which ended skipped.
pub async fn queue_email_fallback<'e>(
    db: impl Executor<'e, Database = Postgres>,
    user_id: &str,
    event_id: &str,
    payload: &crate::payload::Payload,
) -> Result<(), sqlx::Error> {
    let reminder = Reminder {
        schedule_id: payload.schedule_id.clone(),
        minutes_before: i32::try_from(payload.minutes_before.unwrap_or_default())
            .unwrap_or_default(),
        due_at: payload.due_at,
    };
    insert_job(db, user_id, event_id, reminder, "email", false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn due(email: bool, push: bool, device: bool, own_mailbox: bool) -> Due {
        Due {
            email,
            push,
            has_push_device: device,
            mails_to_own_mailbox: own_mailbox,
            ..Due::default()
        }
    }

    #[test]
    fn channels_follow_settings_and_devices() {
        assert_eq!(
            channels_for(&due(true, true, true, false)),
            ["email", "push"]
        );
        assert_eq!(channels_for(&due(true, true, false, false)), ["email"]);
        assert_eq!(channels_for(&due(false, true, true, false)), ["push"]);
        assert!(channels_for(&due(false, false, true, true)).is_empty());
    }

    #[test]
    fn own_mailbox_users_get_exactly_one_reminder() {
        assert_eq!(channels_for(&due(true, true, true, true)), ["push"]);
        assert_eq!(channels_for(&due(true, true, false, true)), ["email"]);
        assert_eq!(channels_for(&due(true, false, true, true)), ["email"]);
    }

    #[test]
    fn payloads_carry_opaque_refs_and_flag_the_deferring_push() {
        let reminder = |due_at| Reminder {
            schedule_id: "n1".into(),
            minutes_before: 15,
            due_at,
        };
        let payload: serde_json::Value =
            serde_json::from_str(&reminder_payload("e1", &reminder(None), false)).unwrap();
        assert_eq!(
            payload,
            json!({"kind": "event_reminder", "eventId": "e1", "scheduleId": "n1", "minutesBefore": 15})
        );
        let flagged: serde_json::Value =
            serde_json::from_str(&reminder_payload("e1", &reminder(None), true)).unwrap();
        assert_eq!(flagged["emailFallback"], json!(true));
        let dated: serde_json::Value = serde_json::from_str(&reminder_payload(
            "e1",
            &reminder(Some(1_700_000_000)),
            false,
        ))
        .unwrap();
        assert_eq!(
            dated["dueAt"],
            json!(1_700_000_000),
            "the push shows the start from when it was due, not when it went out"
        );
        assert_eq!(
            solace_server::notifications::job_payload::sanitize(dated.as_object().unwrap())
                .unwrap(),
            dated
        );
        assert_eq!(
            crate::payload::parse(&dated.to_string()).and_then(|p| p.due_at),
            Some(1_700_000_000)
        );
    }

    #[test]
    fn the_due_query_matches_prisma_columns_and_the_account_email() {
        for column in [
            r#"us."emailNotifications""#,
            "en.notification_time,",
            "us.push_notifications",
            "LOWER(mde.email) = LOWER(u.email)",
            "FOR UPDATE OF en SKIP LOCKED",
        ] {
            assert!(CLAIM_DUE.contains(column), "{column}");
        }
    }
}
