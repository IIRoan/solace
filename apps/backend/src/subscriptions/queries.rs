//! Feed, sync log, mirrored calendar and imported event rows, always scoped to the owner where a request names them.

use std::collections::HashMap;

use sea_orm::prelude::TimeDateTime;
use sea_orm::sea_query::{Condition, Expr, LockType, OnConflict};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QueryOrder,
    QuerySelect, Set, Statement,
};

use crate::db::cuid;
use crate::db::entities::{
    calendar, calendar_event, calendar_subscription, calendar_sync_log, recurrence_exception,
};
use crate::entity_metadata::{EncryptedName, apply_name};
use crate::events::queries as events;
use crate::instant;
use crate::integrations::ics::parse::{NewEvent, ParsedEvent};
use crate::integrations::ics::{RecurrenceRule, resolve_timezone};
use crate::settings::queries as settings;

pub async fn owned_with_calendars<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Vec<(calendar_subscription::Model, Option<calendar::Model>)>, sea_orm::DbErr> {
    calendar_subscription::Entity::find()
        .filter(calendar_subscription::Column::UserId.eq(user_id))
        .find_also_related(calendar::Entity)
        .order_by_desc(calendar_subscription::Column::CreatedAt)
        .all(db)
        .await
}

pub async fn sync_log_counts<C: ConnectionTrait>(
    db: &C,
    subscription_ids: Vec<String>,
) -> Result<HashMap<String, i64>, sea_orm::DbErr> {
    let counts: Vec<(String, i64)> = calendar_sync_log::Entity::find()
        .select_only()
        .column(calendar_sync_log::Column::SubscriptionId)
        .column_as(calendar_sync_log::Column::Id.count(), "count")
        .filter(calendar_sync_log::Column::SubscriptionId.is_in(subscription_ids))
        .group_by(calendar_sync_log::Column::SubscriptionId)
        .into_tuple()
        .all(db)
        .await?;
    Ok(counts.into_iter().collect())
}

pub async fn owned<C: ConnectionTrait>(
    db: &C,
    id: &str,
    user_id: &str,
) -> Result<Option<calendar_subscription::Model>, sea_orm::DbErr> {
    calendar_subscription::Entity::find_by_id(id)
        .filter(calendar_subscription::Column::UserId.eq(user_id))
        .one(db)
        .await
}

#[cfg(test)]
pub async fn owned_with_calendar<C: ConnectionTrait>(
    db: &C,
    id: &str,
    user_id: &str,
) -> Result<Option<(calendar_subscription::Model, Option<calendar::Model>)>, sea_orm::DbErr> {
    calendar_subscription::Entity::find_by_id(id)
        .filter(calendar_subscription::Column::UserId.eq(user_id))
        .find_also_related(calendar::Entity)
        .one(db)
        .await
}

/// Names are checked and written under the same locks; calendar first matches the legacy writer's order.
pub async fn owned_for_update<C: ConnectionTrait>(
    db: &C,
    id: &str,
    user_id: &str,
) -> Result<Option<(calendar_subscription::Model, calendar::Model)>, sea_orm::DbErr> {
    let Some(feed) = owned(db, id, user_id).await? else {
        return Ok(None);
    };
    let Some(calendar) = calendar::Entity::find_by_id(&feed.calendar_id)
        .filter(calendar::Column::UserId.eq(user_id))
        .lock_exclusive()
        .one(db)
        .await?
    else {
        return Ok(None);
    };
    let feed = calendar_subscription::Entity::find_by_id(id)
        .filter(calendar_subscription::Column::UserId.eq(user_id))
        .lock_exclusive()
        .one(db)
        .await?;
    Ok(feed.map(|feed| (feed, calendar)))
}

pub async fn by_url<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    url: &str,
) -> Result<Option<calendar_subscription::Model>, sea_orm::DbErr> {
    calendar_subscription::Entity::find()
        .filter(calendar_subscription::Column::UserId.eq(user_id))
        .filter(calendar_subscription::Column::Url.eq(url))
        .one(db)
        .await
}

/// The read-only calendar a new feed mirrors into; a sealed name replaces the readable one.
pub async fn insert_feed_calendar<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    name: &str,
    sealed: Option<EncryptedName>,
    color: &str,
    public_holiday: bool,
) -> Result<calendar::Model, sea_orm::DbErr> {
    let mut row = calendar::ActiveModel {
        name: Set(name.to_owned()),
        color: Set(color.to_owned()),
        kind: Set(if public_holiday {
            "public_holiday"
        } else {
            "subscribed"
        }
        .into()),
        is_public: Set(public_holiday),
        is_sync_only: Set(true),
        is_default: Set(false),
        user_id: Set(user_id.to_owned()),
        ..Default::default()
    };
    apply_name!(row, sealed);
    row.insert(db).await
}

/// What a sealed feed keeps in `url`: unique per user, no user data, and refused by safe fetch.
pub fn sealed_url_placeholder(id: &str) -> String {
    format!("sealed:{id}")
}

/// The feed of `calendar`, under its owner and name; a sealed URL is stored instead of the readable one, which then never reaches the row.
pub async fn insert_feed<C: ConnectionTrait>(
    db: &C,
    id: &str,
    calendar: &calendar::Model,
    url: &str,
    encrypted_url: Option<&str>,
    sync_interval_minutes: i32,
) -> Result<calendar_subscription::Model, sea_orm::DbErr> {
    calendar_subscription::ActiveModel {
        url: Set(encrypted_url.map_or_else(|| url.to_owned(), |_| sealed_url_placeholder(id))),
        encrypted_url: Set(encrypted_url.map(str::to_owned)),
        id: Set(id.to_owned()),
        name: Set(calendar.name.clone()),
        user_id: Set(calendar.user_id.clone()),
        calendar_id: Set(calendar.id.clone()),
        last_sync_status: Set("pending".into()),
        sync_interval_minutes: Set(sync_interval_minutes),
        ..Default::default()
    }
    .insert(db)
    .await
}

/// What `PUT /api/subscriptions/:id` changes; `None` leaves a column alone.
pub struct FeedChanges<'a> {
    pub sealed: Option<EncryptedName>,
    pub color: Option<&'a str>,
    pub is_active: Option<bool>,
    pub sync_interval_minutes: Option<i32>,
    pub sealed_url: Option<&'a str>,
}

/// The caller holds both row locks until its transaction commits; a sealed name blanks both readable copies.
pub async fn update_feed<C: ConnectionTrait>(
    db: &C,
    feed: calendar_subscription::Model,
    calendar: calendar::Model,
    changes: FeedChanges<'_>,
) -> Result<(calendar_subscription::Model, calendar::Model), sea_orm::DbErr> {
    let name = changes.sealed.as_ref().map(|_| "");
    let calendar = if name.is_some() || changes.color.is_some() {
        let mut row: calendar::ActiveModel = calendar.into();
        if let Some(name) = name {
            row.name = Set(name.to_owned());
        }
        apply_name!(row, changes.sealed);
        if let Some(color) = changes.color {
            row.color = Set(color.to_owned());
        }
        row.update(db).await?
    } else {
        calendar
    };
    let placeholder = sealed_url_placeholder(&feed.id);
    let mut row: calendar_subscription::ActiveModel = feed.into();
    if let Some(name) = name {
        row.name = Set(name.to_owned());
    }
    if let Some(is_active) = changes.is_active {
        row.is_active = Set(is_active);
    }
    if let Some(minutes) = changes.sync_interval_minutes {
        row.sync_interval_minutes = Set(minutes);
    }
    if let Some(sealed_url) = changes.sealed_url {
        row.url = Set(placeholder);
        row.encrypted_url = Set(Some(sealed_url.to_owned()));
    }
    let feed = row.update(db).await?;
    Ok((feed, calendar))
}

pub async fn delete_feed_events<C: ConnectionTrait>(
    db: &C,
    subscription_id: &str,
) -> Result<(), sea_orm::DbErr> {
    events::delete_exceptions_of(
        db,
        events::ids_where(
            Condition::all().add(calendar_event::Column::SubscriptionId.eq(subscription_id)),
        ),
    )
    .await?;
    calendar_event::Entity::delete_many()
        .filter(calendar_event::Column::SubscriptionId.eq(subscription_id))
        .exec(db)
        .await
        .map(|_| ())
}

/// Keeps a deleted feed's events as ordinary ones.
pub async fn detach_feed_events<C: ConnectionTrait>(
    db: &C,
    subscription_id: &str,
) -> Result<(), sea_orm::DbErr> {
    calendar_event::Entity::update_many()
        .col_expr(
            calendar_event::Column::SubscriptionId,
            Expr::value(Option::<String>::None),
        )
        .col_expr(calendar_event::Column::IsSynced, Expr::value(false))
        .col_expr(
            calendar_event::Column::ExternalId,
            Expr::value(Option::<String>::None),
        )
        .col_expr(
            calendar_event::Column::SyncedAt,
            Expr::value(Option::<TimeDateTime>::None),
        )
        .col_expr(
            calendar_event::Column::UpdatedAt,
            Expr::value(instant::now()),
        )
        .filter(calendar_event::Column::SubscriptionId.eq(subscription_id))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn delete_sync_only_calendar<C: ConnectionTrait>(
    db: &C,
    calendar_id: &str,
    user_id: &str,
) -> Result<(), sea_orm::DbErr> {
    calendar::Entity::delete_many()
        .filter(calendar::Column::Id.eq(calendar_id))
        .filter(calendar::Column::UserId.eq(user_id))
        .filter(calendar::Column::IsSyncOnly.eq(true))
        .exec(db)
        .await
        .map(|_| ())
}

/// Turns a deleted feed's sync-only calendar into an ordinary owned one.
pub async fn release_calendar<C: ConnectionTrait>(
    db: &C,
    calendar_id: &str,
    user_id: &str,
) -> Result<(), sea_orm::DbErr> {
    calendar::Entity::update_many()
        .col_expr(calendar::Column::IsSyncOnly, Expr::value(false))
        .col_expr(calendar::Column::Kind, Expr::value("owned"))
        .col_expr(calendar::Column::UpdatedAt, Expr::value(instant::now()))
        .filter(calendar::Column::Id.eq(calendar_id))
        .filter(calendar::Column::UserId.eq(user_id))
        .filter(calendar::Column::IsSyncOnly.eq(true))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn delete_feed<C: ConnectionTrait>(db: &C, id: &str) -> Result<(), sea_orm::DbErr> {
    calendar_subscription::Entity::delete_by_id(id)
        .exec(db)
        .await
        .map(|_| ())
}

/// The owner's zone for reading floating and all-day feed times; reading it creates default settings.
pub async fn user_timezone<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<String, sea_orm::DbErr> {
    let settings = settings::get_or_create(db, user_id).await?;
    Ok(instant::resolve_timezone(Some(&settings.timezone)))
}

pub async fn start_sync_log<C: ConnectionTrait>(
    db: &C,
    subscription_id: &str,
) -> Result<calendar_sync_log::Model, sea_orm::DbErr> {
    calendar_sync_log::ActiveModel {
        subscription_id: Set(subscription_id.to_owned()),
        status: Set("started".into()),
        started_at: Set(instant::now()),
        ..Default::default()
    }
    .insert(db)
    .await
}

/// How a sync attempt ended, as its log records it.
pub struct SyncOutcome {
    pub error_message: Option<String>,
    pub added: i32,
    pub updated: i32,
    pub deleted: i32,
    pub duration_ms: i32,
    pub http_status: Option<i32>,
}

pub async fn finish_sync_log<C: ConnectionTrait>(
    db: &C,
    log: calendar_sync_log::Model,
    outcome: SyncOutcome,
) -> Result<(), sea_orm::DbErr> {
    let mut row: calendar_sync_log::ActiveModel = log.into();
    row.status = Set(if outcome.error_message.is_some() {
        "error"
    } else {
        "success"
    }
    .into());
    if outcome.error_message.is_some() {
        row.error_message = Set(outcome.error_message);
    } else {
        row.events_added = Set(outcome.added);
        row.events_updated = Set(outcome.updated);
        row.events_deleted = Set(outcome.deleted);
    }
    if outcome.http_status.is_some() {
        row.http_status_code = Set(outcome.http_status);
    }
    row.completed_at = Set(Some(instant::now()));
    row.sync_duration_ms = Set(Some(outcome.duration_ms));
    row.update(db).await.map(|_| ())
}

/// Stamps the feed after a sync attempt; validators are only replaced by a full fetch.
pub async fn record_sync<C: ConnectionTrait>(
    db: &C,
    subscription_id: &str,
    error_message: Option<String>,
    validators: Option<(Option<String>, Option<String>)>,
) -> Result<(), sea_orm::DbErr> {
    let status = if error_message.is_some() {
        "error"
    } else {
        "success"
    };
    let mut update = calendar_subscription::Entity::update_many()
        .col_expr(
            calendar_subscription::Column::LastSyncAt,
            Expr::value(instant::now()),
        )
        .col_expr(
            calendar_subscription::Column::LastSyncStatus,
            Expr::value(status),
        )
        .col_expr(
            calendar_subscription::Column::LastErrorMessage,
            Expr::value(error_message),
        )
        .col_expr(
            calendar_subscription::Column::UpdatedAt,
            Expr::value(instant::now()),
        );
    if let Some((etag, last_modified)) = validators {
        update = update
            .col_expr(calendar_subscription::Column::Etag, Expr::value(etag))
            .col_expr(
                calendar_subscription::Column::LastModified,
                Expr::value(last_modified),
            );
    }
    update
        .filter(calendar_subscription::Column::Id.eq(subscription_id))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn feed_events<C: ConnectionTrait>(
    db: &C,
    subscription_id: &str,
) -> Result<Vec<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::SubscriptionId.eq(subscription_id))
        .filter(calendar_event::Column::IsSynced.eq(true))
        .all(db)
        .await
}

pub async fn insert_event<C: ConnectionTrait>(
    db: &C,
    event: NewEvent,
) -> Result<calendar_event::Model, sea_orm::DbErr> {
    calendar_event::ActiveModel {
        title: Set(event.title),
        description: Set(event.description),
        start: Set(event.start),
        end: Set(event.end),
        all_day: Set(event.all_day),
        location: Set(event.location),
        recurrence: Set(event.recurrence),
        timezone: Set(event.timezone),
        is_synced: Set(event.is_synced),
        external_id: Set(Some(event.external_id)),
        subscription_id: Set(event.subscription_id),
        synced_at: Set(event.synced_at),
        user_id: Set(event.user_id),
        calendar_id: Set(event.calendar_id),
        ..Default::default()
    }
    .insert(db)
    .await
}

/// Applies the feed's current snapshot, including removed description and location.
pub async fn update_feed_event<C: ConnectionTrait>(
    db: &C,
    event: calendar_event::Model,
    parsed: &ParsedEvent,
) -> Result<(), sea_orm::DbErr> {
    let mut row: calendar_event::ActiveModel = event.into();
    row.title = Set(parsed.title.clone());
    row.description = Set(parsed.description.clone());
    row.start = Set(parsed.start);
    row.end = Set(parsed.end);
    row.all_day = Set(parsed.all_day);
    row.location = Set(parsed.location.clone());
    row.recurrence = Set(parsed
        .recurrence
        .as_ref()
        .and_then(RecurrenceRule::stored_json));
    row.timezone = Set(resolve_timezone(parsed.timezone.as_deref()));
    row.synced_at = Set(Some(instant::now()));
    row.update(db).await.map(|_| ())
}

pub async fn delete_events<C: ConnectionTrait>(
    db: &C,
    ids: &[String],
) -> Result<(), sea_orm::DbErr> {
    events::delete_exceptions_of(
        db,
        events::ids_where(
            Condition::all().add(calendar_event::Column::Id.is_in(ids.iter().cloned())),
        ),
    )
    .await?;
    calendar_event::Entity::delete_many()
        .filter(calendar_event::Column::Id.is_in(ids.iter().cloned()))
        .exec(db)
        .await
        .map(|_| ())
}

/// Hangs a feed override under its series, or frees it when the series is gone.
pub async fn set_parent<C: ConnectionTrait>(
    db: &C,
    event: calendar_event::Model,
    parent_event_id: Option<String>,
) -> Result<(), sea_orm::DbErr> {
    let mut row: calendar_event::ActiveModel = event.into();
    row.parent_event_id = Set(parent_event_id);
    row.update(db).await.map(|_| ())
}

/// A feed series' exceptions as `(date, type, modified event)`, oldest first.
pub type ExceptionSet = Vec<(TimeDateTime, String, Option<String>)>;

/// Replaces a feed series' exceptions with `wanted`.
pub async fn replace_exceptions<C: ConnectionTrait>(
    db: &C,
    series_id: &str,
    wanted: ExceptionSet,
) -> Result<(), sea_orm::DbErr> {
    recurrence_exception::Entity::delete_many()
        .filter(recurrence_exception::Column::ParentEventId.eq(series_id))
        .exec(db)
        .await?;
    insert_exceptions(db, series_id, wanted).await
}

/// Seven binds a row, so a hostile feed's exceptions stay far below Postgres' 65535 per statement.
const EXCEPTION_INSERT_ROWS: usize = 1000;

/// Adds exceptions to a series a few statements at a time; `insert_many` skips `before_save`, so ids and times are set here.
pub async fn insert_exceptions<C: ConnectionTrait>(
    db: &C,
    series_id: &str,
    exceptions: ExceptionSet,
) -> Result<(), sea_orm::DbErr> {
    let now = instant::now();
    for chunk in exceptions.chunks(EXCEPTION_INSERT_ROWS) {
        let rows = chunk
            .iter()
            .cloned()
            .map(
                |(date, kind, modified_event_id)| recurrence_exception::ActiveModel {
                    id: Set(cuid()),
                    parent_event_id: Set(series_id.to_owned()),
                    exception_date: Set(date),
                    modified_event_id: Set(modified_event_id),
                    r#type: Set(kind),
                    created_at: Set(now),
                    updated_at: Set(now),
                },
            );
        recurrence_exception::Entity::insert_many(rows)
            .exec_without_returning(db)
            .await?;
    }
    Ok(())
}

pub async fn lock_import_calendar<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    calendar_id: &str,
) -> Result<Option<calendar::Model>, sea_orm::DbErr> {
    calendar::Entity::find_by_id(calendar_id)
        .filter(calendar::Column::UserId.eq(user_id))
        .lock(LockType::NoKeyUpdate)
        .one(db)
        .await
}

/// `(external id, id, has a recurrence)` of the non-feed events in the owner's calendar that carry one of these external ids.
pub async fn imported_events<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    calendar_id: &str,
    external_ids: Vec<String>,
) -> Result<Vec<(String, String, bool)>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .select_only()
        .column(calendar_event::Column::ExternalId)
        .column(calendar_event::Column::Id)
        .expr(calendar_event::Column::Recurrence.is_not_null())
        .filter(calendar_event::Column::UserId.eq(user_id))
        .filter(calendar_event::Column::CalendarId.eq(calendar_id))
        .filter(calendar_event::Column::ExternalId.is_in(external_ids))
        .filter(calendar_event::Column::IsSynced.eq(false))
        .into_tuple()
        .all(db)
        .await
}

/// Points the series' occurrence at its override, replacing an exception already there.
pub async fn upsert_modified_exception<C: ConnectionTrait>(
    db: &C,
    parent_event_id: &str,
    exception_date: TimeDateTime,
    modified_event_id: &str,
) -> Result<(), sea_orm::DbErr> {
    let now = instant::now();
    recurrence_exception::Entity::insert(recurrence_exception::ActiveModel {
        id: Set(cuid()),
        parent_event_id: Set(parent_event_id.to_owned()),
        exception_date: Set(exception_date),
        modified_event_id: Set(Some(modified_event_id.to_owned())),
        r#type: Set("modified".into()),
        created_at: Set(now),
        updated_at: Set(now),
    })
    .on_conflict(
        OnConflict::columns([
            recurrence_exception::Column::ParentEventId,
            recurrence_exception::Column::ExceptionDate,
        ])
        .update_columns([
            recurrence_exception::Column::ModifiedEventId,
            recurrence_exception::Column::Type,
            recurrence_exception::Column::UpdatedAt,
        ])
        .to_owned(),
    )
    .exec(db)
    .await
    .map(|_| ())
}

/// Active readable feeds never synced or last synced before `synced_before`, oldest first (never-synced ones last, as Postgres sorts nulls); sealed feeds sync only when a client sends their URL.
pub async fn due<C: ConnectionTrait>(
    db: &C,
    synced_before: TimeDateTime,
) -> Result<Vec<calendar_subscription::Model>, sea_orm::DbErr> {
    calendar_subscription::Entity::find()
        .filter(calendar_subscription::Column::IsActive.eq(true))
        .filter(calendar_subscription::Column::EncryptedUrl.is_null())
        .filter(
            Condition::any()
                .add(calendar_subscription::Column::LastSyncAt.is_null())
                .add(calendar_subscription::Column::LastSyncAt.lt(synced_before)),
        )
        .order_by_asc(calendar_subscription::Column::LastSyncAt)
        .all(db)
        .await
}

/// Stamps a feed that is still due and that no other process synced since `seen`, returning its current row; each scheduled sync runs in one process.
pub async fn claim_due<C: ConnectionTrait>(
    db: &C,
    id: &str,
    seen: Option<TimeDateTime>,
) -> Result<Option<calendar_subscription::Model>, sea_orm::DbErr> {
    let unchanged = match seen {
        Some(at) => calendar_subscription::Column::LastSyncAt.eq(at),
        None => calendar_subscription::Column::LastSyncAt.is_null(),
    };
    let mut claimed = calendar_subscription::Entity::update_many()
        .col_expr(
            calendar_subscription::Column::LastSyncAt,
            Expr::value(instant::now()),
        )
        .filter(calendar_subscription::Column::Id.eq(id))
        .filter(calendar_subscription::Column::IsActive.eq(true))
        .filter(calendar_subscription::Column::EncryptedUrl.is_null())
        .filter(unchanged)
        .exec_with_returning(db)
        .await?;
    Ok(claimed.pop())
}

/// Serializes mirror writes per feed until the transaction ends, so concurrent syncs never insert one UID twice.
pub async fn lock_feed_mirror<C: ConnectionTrait>(db: &C, id: &str) -> Result<(), sea_orm::DbErr> {
    db.execute_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 110014))",
        [id.into()],
    ))
    .await
    .map(|_| ())
}

/// Deletes every feed's sync logs beyond its `keep` most recent.
pub async fn trim_sync_logs<C: ConnectionTrait>(db: &C, keep: u32) -> Result<(), sea_orm::DbErr> {
    db.execute_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        "DELETE FROM calendar_sync_log WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER \
         (PARTITION BY subscription_id ORDER BY started_at DESC) AS position FROM calendar_sync_log) AS ranked \
         WHERE position > $1)",
        [i64::from(keep).into()],
    ))
    .await
    .map(|_| ())
}
