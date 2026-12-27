//! `notification_job` rows: the leased claim, delivery bookkeeping, push devices and a reminder's scheduling fields.

use std::time::Duration;

use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use sea_orm::sqlx::{self, Executor, PgPool, Postgres};
use solace_server::instant;
use solace_server::notifications::calculator::Occurrences;
use time::PrimitiveDateTime;

use crate::payload::{self, Payload};

/// Attempts after which a job is skipped instead of retried.
pub const MAX_ATTEMPTS: i32 = 8;
const RETRY_BASE: Duration = Duration::from_secs(15);
const RETRY_CAP: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone)]
pub struct Job {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub channel: String,
    pub event_id: Option<String>,
    pub payload: Payload,
    pub attempts: i32,
    pub created_at: PrimitiveDateTime,
}

impl Job {
    pub fn kind(&self) -> &str {
        if self.kind.is_empty() {
            &self.payload.kind
        } else {
            &self.kind
        }
    }

    /// The payload's event id, else the row's.
    pub fn event_id(&self) -> &str {
        if self.payload.event_id.is_empty() {
            self.event_id.as_deref().unwrap_or_default()
        } else {
            &self.payload.event_id
        }
    }

    pub fn minutes_before(&self) -> i64 {
        self.payload.minutes_before.unwrap_or_default()
    }

    /// Whether to stop retrying: a reminder is worth sending while its event is `upcoming`, unless its email waits for this push to give up.
    pub fn out_of_attempts(&self, upcoming: bool) -> bool {
        self.attempts >= MAX_ATTEMPTS && (!upcoming || self.payload.email_fallback)
    }
}

/// 15 s doubling per attempt, at most 15 minutes.
pub fn retry_delay(attempts: i32) -> Duration {
    let mut delay = RETRY_BASE;
    for _ in 1..attempts.max(1) {
        delay *= 2;
        if delay > RETRY_CAP {
            return RETRY_CAP;
        }
    }
    delay
}

/// Leases work immediately before dispatch and counts its start; another worker skips locked rows.
const CLAIM_PENDING: &str = r#"
    WITH picked AS (
        SELECT id
        FROM notification_job
        WHERE status = 'pending' AND available_at <= NOW()
        ORDER BY available_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
    )
    UPDATE notification_job j
    SET claimed_at = NOW(),
        attempts = j.attempts + 1,
        available_at = NOW() + interval '2 minutes',
        updated_at = NOW()
    FROM picked
    WHERE j.id = picked.id
    RETURNING j.id, j.user_id, j.kind, j.channel, j.event_id, j.payload::text, j.attempts, j.created_at
"#;

type ClaimedRow = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    i32,
    PrimitiveDateTime,
);

/// Claims up to `limit` jobs; rows whose payload carries more than opaque refs are skipped as invalid.
pub async fn claim_pending(db: &PgPool, limit: i64) -> Result<Vec<Job>, sqlx::Error> {
    let rows: Vec<ClaimedRow> = sqlx::query_as(CLAIM_PENDING)
        .bind(limit)
        .fetch_all(db)
        .await?;
    let mut jobs = Vec::with_capacity(rows.len());
    for (id, user_id, kind, channel, event_id, raw, attempts, created_at) in rows {
        match payload::parse(&raw) {
            Some(payload) => jobs.push(Job {
                id,
                user_id,
                kind,
                channel,
                event_id,
                payload,
                attempts,
                created_at,
            }),
            None => {
                sqlx::query(
                    "UPDATE notification_job SET status = 'skipped', last_error = 'invalid payload', updated_at = NOW() WHERE id = $1",
                )
                .bind(&id)
                .execute(db)
                .await?;
            }
        }
    }
    Ok(jobs)
}

pub async fn mark_sent(db: &PgPool, id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE notification_job SET status = 'sent', updated_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// Puts the job back for another attempt after `delay`, keeping a short reason.
pub async fn mark_failed(
    db: &PgPool,
    id: &str,
    delay: Duration,
    reason: &str,
) -> Result<(), sqlx::Error> {
    let reason = match reason.trim() {
        "" => "send failed".to_owned(),
        reason => reason.chars().take(200).collect(),
    };
    sqlx::query(
        r#"
        UPDATE notification_job
        SET status = 'pending',
            available_at = NOW() + $2::interval,
            last_error = $3,
            claimed_at = NULL,
            updated_at = NOW()
        WHERE id = $1 AND status = 'pending'
        "#,
    )
    .bind(id)
    .bind(format!("{} seconds", delay.as_secs().max(1)))
    .bind(reason)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn mark_skipped<'e>(
    db: impl Executor<'e, Database = Postgres>,
    id: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE notification_job SET status = 'skipped', updated_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}

/// One `notification_log` row per sent or failed delivery.
pub async fn insert_log(db: &PgPool, job: &Job, status: &str) -> Result<(), sqlx::Error> {
    let id = Timestamp::now().as_nanosecond().to_string();
    sqlx::query(
        r#"
        INSERT INTO notification_log (
            id, event_id, user_id, notification_type, minutes_before, sent_at, status, created_at
        ) SELECT $1, $2, $3, $4, $5, NOW(), $6, NOW()
          FROM notification_job WHERE id = $7 AND user_id = $3
        "#,
    )
    .bind(id)
    .bind(job.event_id.as_deref().unwrap_or_default())
    .bind(&job.user_id)
    .bind(&job.channel)
    .bind(i32::try_from(job.minutes_before()).unwrap_or_default())
    .bind(status)
    .bind(&job.id)
    .execute(db)
    .await?;
    Ok(())
}

pub async fn delivered_devices(db: &PgPool, job_id: &str) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT token_hash FROM notification_push_delivery WHERE job_id = $1")
        .bind(job_id)
        .fetch_all(db)
        .await
}

pub async fn record_push_delivery(
    db: &PgPool,
    job_id: &str,
    token_hash: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO notification_push_delivery (job_id, token_hash) SELECT id, $2 FROM notification_job WHERE id = $1 ON CONFLICT DO NOTHING")
        .bind(job_id).bind(token_hash).execute(db).await?;
    Ok(())
}

/// Whether what the job reminds of has yet to start; none when its schedule no longer stands or the event, taken to last at least 15 minutes, is over.
pub async fn reminder_upcoming(db: &PgPool, job: &Job) -> Result<Option<bool>, sqlx::Error> {
    // A series' schedule has moved on to the next occurrence by the time its job is sent.
    let row: Option<Times> = sqlx::query_as(
        r#"SELECT ce.start, ce."end", ce.recurrence,
          ARRAY(SELECT exception_date FROM recurrence_exception WHERE parent_event_id = ce.id)
        FROM event_notification en JOIN calendar_event ce ON ce.id = en.event_id
        WHERE en.id = $1 AND en.event_id = $2 AND ce.user_id = $3 AND en.is_enabled
          AND (FLOOR(extract(epoch FROM en.notification_time))::bigint = $4
            OR (ce.recurrence IS NOT NULL AND extract(epoch FROM en.notification_time) > $4))
          AND en.minutes_before = $5"#,
    )
    .bind(&job.payload.schedule_id)
    .bind(job.event_id())
    .bind(&job.user_id)
    .bind(job.payload.due_at)
    .bind(job.minutes_before())
    .fetch_optional(db)
    .await?;
    let now = Timestamp::now();
    Ok(row
        .and_then(|times| occurrence(job, times))
        .filter(|(start, end)| *end.max(&(*start + 15.minutes())) > now)
        .map(|(start, _)| start > now))
}

/// An event's start, end, repeat rule and excepted dates.
type Times = (
    PrimitiveDateTime,
    PrimitiveDateTime,
    Option<String>,
    Vec<PrimitiveDateTime>,
);

/// When the occurrence the job reminds of starts and ends; none once its series has no such occurrence.
fn occurrence(
    job: &Job,
    (start, end, recurrence, exceptions): Times,
) -> Option<(Timestamp, Timestamp)> {
    let lasts = instant::unix_millis(end) - instant::unix_millis(start);
    let start = match job.payload.due_at {
        Some(due_at) => Occurrences::new(start, recurrence.as_deref(), exceptions).reminded_at(
            due_at * 1000,
            i32::try_from(job.minutes_before()).unwrap_or_default(),
        )?,
        None => instant::unix_millis(start),
    };
    let at = |ms| Timestamp::from_millisecond(ms).ok();
    Some((at(start)?, at(start + lasts)?))
}

#[derive(Debug, Clone)]
pub struct PushDevice {
    pub token: String,
    pub bundle_id: String,
    pub environment: String,
    pub token_hash: String,
}

pub async fn push_devices(db: &PgPool, user_id: &str) -> Result<Vec<PushDevice>, sqlx::Error> {
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT token, bundle_id, environment, token_hash FROM push_device WHERE user_id = $1 AND is_enabled = TRUE",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(token, bundle_id, environment, token_hash)| PushDevice {
            token,
            bundle_id,
            environment,
            token_hash,
        })
        .collect())
}

pub async fn delete_push_device(db: &PgPool, token_hash: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM push_device WHERE token_hash = $1")
        .bind(token_hash)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn set_push_device_environment(
    db: &PgPool,
    token_hash: &str,
    environment: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE push_device SET environment = $2, updated_at = NOW() WHERE token_hash = $1",
    )
    .bind(token_hash)
    .bind(environment)
    .execute(db)
    .await?;
    Ok(())
}

/// A reminder's scheduling fields; title, location, description and names are never read.
#[derive(Debug, Clone)]
pub struct Reminder {
    pub encrypted_title: String,
    pub start: Timestamp,
    pub end: Timestamp,
    pub all_day: bool,
    pub user_email: String,
    pub timezone: String,
    pub event_timezone: String,
    pub time_format: String,
}

/// `encrypted_display_title` is read through `to_jsonb`, so this also runs before the migration that adds it.
const LOAD_REMINDER: &str = r#"
    SELECT
        (
            SELECT to_jsonb(en) ->> 'encrypted_display_title'
            FROM event_notification en
            WHERE en.event_id = ce.id
              AND to_jsonb(en) ->> 'encrypted_display_title' IS NOT NULL
            ORDER BY en.updated_at DESC
            LIMIT 1
        ),
        ce.start, ce."end", ce.recurrence,
        ARRAY(SELECT exception_date FROM recurrence_exception WHERE parent_event_id = ce.id),
        ce.all_day, u.email, COALESCE(us.timezone, 'UTC'), ce.timezone, COALESCE(us."timeFormat", '24h')
    FROM calendar_event ce
    INNER JOIN "user" u ON u.id = ce.user_id
    LEFT JOIN user_settings us ON us.user_id = u.id
    WHERE ce.id = $1 AND ce.user_id = $2
"#;

type ReminderRow = (
    Option<String>,
    PrimitiveDateTime,
    PrimitiveDateTime,
    Option<String>,
    Vec<PrimitiveDateTime>,
    bool,
    String,
    String,
    String,
    String,
);

pub async fn load_reminder(db: &PgPool, job: &Job) -> Result<Reminder, sqlx::Error> {
    let (
        title,
        start,
        end,
        recurrence,
        exceptions,
        all_day,
        user_email,
        timezone,
        event_timezone,
        time_format,
    ): ReminderRow = sqlx::query_as(LOAD_REMINDER)
        .bind(job.event_id())
        .bind(&job.user_id)
        .fetch_one(db)
        .await?;
    let times = (start, end, recurrence, exceptions);
    // Deleted since the job was checked, which its next attempt finds.
    let (start, end) = occurrence(job, times).ok_or(sqlx::Error::RowNotFound)?;
    Ok(Reminder {
        encrypted_title: title.unwrap_or_default().trim().to_owned(),
        start,
        end,
        all_day,
        user_email,
        timezone,
        event_timezone,
        time_format,
    })
}

/// `encrypted_lead` is read through `to_jsonb`, so this also runs before the migration that adds it.
const LOAD_LEAD: &str = r#"
    SELECT to_jsonb(en) ->> 'encrypted_lead'
    FROM event_notification en
    INNER JOIN calendar_event ce ON ce.id = en.event_id
    WHERE en.event_id = $1 AND ce.user_id = $2 AND en.minutes_before = $3
      AND to_jsonb(en) ->> 'encrypted_lead' IS NOT NULL
    ORDER BY en.updated_at DESC
    LIMIT 1
"#;

/// The sealed lead of the job's reminder, or empty when no client sealed one.
pub async fn load_lead(
    db: &PgPool,
    event_id: &str,
    user_id: &str,
    minutes_before: i64,
) -> Result<String, sqlx::Error> {
    let lead: Option<Option<String>> = sqlx::query_scalar(LOAD_LEAD)
        .bind(event_id)
        .bind(user_id)
        .bind(i32::try_from(minutes_before).unwrap_or(-1))
        .fetch_optional(db)
        .await?;
    Ok(lead.flatten().unwrap_or_default().trim().to_owned())
}

/// The user's zone, or UTC when it is unset or unknown.
pub fn zone(name: &str) -> TimeZone {
    TimeZone::get(name).unwrap_or(TimeZone::UTC)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_back_off_then_cap() {
        let secs = |attempts| retry_delay(attempts).as_secs();
        assert_eq!(
            [0, 1, 2, 3, 6, 7, 8].map(secs),
            [15, 15, 30, 60, 480, 900, 900]
        );
    }

    #[test]
    fn reminders_are_retried_until_the_event_starts() {
        let job = |attempts, email_fallback| Job {
            id: "j1".into(),
            user_id: "u1".into(),
            kind: "event_reminder".into(),
            channel: "push".into(),
            event_id: Some("e1".into()),
            payload: Payload {
                email_fallback,
                ..Default::default()
            },
            attempts,
            created_at: PrimitiveDateTime::MIN,
        };
        assert!(!job(MAX_ATTEMPTS + 50, false).out_of_attempts(true));
        assert!(job(MAX_ATTEMPTS, false).out_of_attempts(false));
        assert!(!job(MAX_ATTEMPTS - 1, false).out_of_attempts(false));
        assert!(
            job(MAX_ATTEMPTS, true).out_of_attempts(true),
            "the email this push stood in for goes out instead"
        );
    }

    #[test]
    fn the_reminder_query_reads_ciphertext_only() {
        assert!(LOAD_REMINDER.contains("encrypted_display_title"));
        assert!(
            LOAD_LEAD.contains("ce.user_id = $2"),
            "the lead is read only for the job's owner"
        );
        for content in ["ce.title", "ce.description", "ce.location", "ce.encrypted"] {
            assert!(!LOAD_REMINDER.contains(content), "{content}");
        }
    }

    #[test]
    fn the_claim_holds_a_lease() {
        assert!(CLAIM_PENDING.contains("FOR UPDATE SKIP LOCKED"));
        assert!(CLAIM_PENDING.contains("available_at = NOW() + interval '2 minutes'"));
        assert!(CLAIM_PENDING.contains("attempts = j.attempts + 1"));
    }
}
