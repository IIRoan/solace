//! Event rows and their relations, always scoped to the owner; relations load in batches by event id.

use std::collections::{HashMap, HashSet};

use sea_orm::sea_query::{CaseStatement, Condition, Expr, ExprTrait, Func, Query, SelectStatement};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, FromQueryResult, PaginatorTrait,
    QueryFilter, QueryOrder, QuerySelect, QueryTrait, Set, Statement, Value as SqlValue,
};

use super::participants::Resolved;
use crate::db::entities::{
    calendar, calendar_event, event_category, event_notification, event_participant,
    mail_directory_entry, notification_log, recurrence_exception, user,
};

pub async fn users_with_emails<C: ConnectionTrait>(
    db: &C,
    emails: Vec<String>,
) -> Result<Vec<user::Model>, sea_orm::DbErr> {
    user::Entity::find()
        .filter(user::Column::Email.is_in(emails))
        .all(db)
        .await
}

pub async fn directory_entries<C: ConnectionTrait>(
    db: &C,
    emails: Vec<String>,
) -> Result<Vec<mail_directory_entry::Model>, sea_orm::DbErr> {
    mail_directory_entry::Entity::find()
        .filter(mail_directory_entry::Column::Email.is_in(emails))
        .all(db)
        .await
}

pub async fn find<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .one(db)
        .await
}

pub async fn find_many<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    ids: Vec<String>,
) -> Result<Vec<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::Id.is_in(ids))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .all(db)
        .await
}

/// A mailed invitation's local copy, outside any subscription.
pub async fn by_external_id<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    external_id: &str,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::UserId.eq(user_id))
        .filter(calendar_event::Column::ExternalId.eq(external_id))
        .filter(calendar_event::Column::SubscriptionId.is_null())
        .one(db)
        .await
}

pub const LIST_BUDGET_BYTES: usize = 16 * 1024 * 1024;
pub const LIST_OVER_BUDGET: &str = "Too many events in this date range. Request a shorter range.";
const MAX_LIST_ROWS: i64 = 10_000;

/// Estimates the snapshot from column lengths, never the content itself, before loading it with its relations and calendar metadata; the caller holds a repeatable-read transaction.
pub async fn listed_in_range<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    start: time::PrimitiveDateTime,
    end: time::PrimitiveDateTime,
) -> Result<Vec<calendar_event::Model>, crate::error::AppError> {
    use crate::error::AppError;
    let inventory = db.query_one_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        r#"
        WITH listed AS MATERIALIZED (
            SELECT id, calendar_id, category_id, 1000 + octet_length(title)
                + COALESCE(octet_length(encrypted_content), 0) + COALESCE(octet_length(description), 0)
                + COALESCE(octet_length(location), 0) + COALESCE(octet_length(recurrence), 0)
                + COALESCE(octet_length(external_id), 0) AS bytes
            FROM calendar_event
            WHERE user_id = $1 AND (
                recurrence IS NOT NULL
                OR (parent_event_id IS NULL AND (
                    start BETWEEN $2 AND $3 OR "end" BETWEEN $2 AND $3
                    OR (start <= $2 AND "end" >= $3)
                ))
                OR (parent_event_id IS NOT NULL AND start BETWEEN $2 AND $3)
            ) LIMIT $4
        ), keys AS MATERIALIZED (
            SELECT COALESCE(array_agg(id), '{}') AS events, array_agg(DISTINCT calendar_id) AS calendars,
                array_agg(DISTINCT category_id) AS categories FROM listed
        ), inventory AS (
            SELECT bytes FROM listed
            UNION ALL
            SELECT 800 + octet_length(p.email) + COALESCE(octet_length(p.display_name), 0)
                    + COALESCE(octet_length(u.name) + octet_length(u.email) + octet_length(COALESCE(u.image, '')), 0)
                FROM event_participant p LEFT JOIN "user" u ON u.id = p.user_id
                WHERE p.event_id = ANY((SELECT events FROM keys)::text[])
            UNION ALL
            SELECT 300 FROM recurrence_exception
                WHERE parent_event_id = ANY((SELECT events FROM keys)::text[])
            UNION ALL
            SELECT octet_length(to_jsonb(c)::text) FROM calendar c
                WHERE user_id = $1 OR id = ANY((SELECT calendars FROM keys)::text[])
            UNION ALL
            SELECT octet_length(to_jsonb(c)::text) FROM event_category c
                WHERE (user_id = $1 AND is_active) OR id = ANY((SELECT categories FROM keys)::text[])
            LIMIT $4
        )
        SELECT (SELECT events FROM keys) AS ids, count(*) AS rows,
            COALESCE(sum(bytes), 0)::bigint AS bytes FROM inventory
        "#,
        [user_id.into(), start.into(), end.into(), (MAX_LIST_ROWS + 1).into()],
    )).await?.ok_or_else(|| AppError::internal("Missing listing inventory"))?;
    let rows: i64 = inventory.try_get("", "rows")?;
    let bytes: i64 = inventory.try_get("", "bytes")?;
    if rows > MAX_LIST_ROWS || bytes > LIST_BUDGET_BYTES as i64 {
        return Err(AppError::validation(LIST_OVER_BUDGET));
    }
    let ids: Vec<String> = inventory.try_get("", "ids")?;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    Ok(find_many(db, user_id, ids).await?)
}

pub async fn calendars_by_id<C: ConnectionTrait>(
    db: &C,
    ids: Vec<String>,
) -> Result<HashMap<String, calendar::Model>, sea_orm::DbErr> {
    Ok(calendar::Entity::find()
        .filter(calendar::Column::Id.is_in(ids))
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.id.clone(), row))
        .collect())
}

pub async fn categories_by_id<C: ConnectionTrait>(
    db: &C,
    ids: Vec<String>,
) -> Result<HashMap<String, event_category::Model>, sea_orm::DbErr> {
    Ok(event_category::Entity::find()
        .filter(event_category::Column::Id.is_in(ids))
        .all(db)
        .await?
        .into_iter()
        .map(|row| (row.id.clone(), row))
        .collect())
}

pub async fn participants_with_users<C: ConnectionTrait>(
    db: &C,
    event_ids: &[String],
) -> Result<Vec<(event_participant::Model, Option<user::Model>)>, sea_orm::DbErr> {
    event_participant::Entity::find()
        .filter(event_participant::Column::EventId.is_in(event_ids.to_vec()))
        .find_also_related(user::Entity)
        .all(db)
        .await
}

pub async fn participants_by_event<C: ConnectionTrait>(
    db: &C,
    event_ids: Vec<String>,
) -> Result<HashMap<String, Vec<event_participant::Model>>, sea_orm::DbErr> {
    let mut grouped: HashMap<String, Vec<event_participant::Model>> = HashMap::new();
    for row in event_participant::Entity::find()
        .filter(event_participant::Column::EventId.is_in(event_ids))
        .all(db)
        .await?
    {
        grouped.entry(row.event_id.clone()).or_default().push(row);
    }
    Ok(grouped)
}

/// The series' own exceptions (Prisma's relation joined on `modified_event_id`, so TypeScript never applied them).
pub async fn exceptions<C: ConnectionTrait>(
    db: &C,
    series_ids: Vec<String>,
) -> Result<Vec<recurrence_exception::Model>, sea_orm::DbErr> {
    recurrence_exception::Entity::find()
        .filter(recurrence_exception::Column::ParentEventId.is_in(series_ids))
        .order_by_asc(recurrence_exception::Column::ExceptionDate)
        .all(db)
        .await
}

pub async fn exceptions_by_id<C: ConnectionTrait>(
    db: &C,
    ids: Vec<String>,
) -> Result<Vec<recurrence_exception::Model>, sea_orm::DbErr> {
    recurrence_exception::Entity::find()
        .filter(recurrence_exception::Column::Id.is_in(ids))
        .all(db)
        .await
}

/// The series of the selected events: a repeating event itself, or the one an occurrence of its own belongs to.
pub fn series_of(condition: Condition) -> SelectStatement {
    let repeats = Expr::col(calendar_event::Column::Recurrence).is_not_null();
    Query::select()
        .expr(
            CaseStatement::new()
                .case(repeats.clone(), Expr::col(calendar_event::Column::Id))
                .finally(Expr::col(calendar_event::Column::ParentEventId)),
        )
        .from(calendar_event::Entity)
        .cond_where(condition)
        .cond_where(
            Condition::any()
                .add(repeats)
                .add(calendar_event::Column::ParentEventId.is_not_null()),
        )
        .to_owned()
}

/// The series that hold these exceptions.
pub fn series_of_exceptions(ids: Vec<String>) -> SelectStatement {
    Query::select()
        .column(recurrence_exception::Column::ParentEventId)
        .from(recurrence_exception::Entity)
        .cond_where(recurrence_exception::Column::Id.is_in(ids))
        .to_owned()
}

/// Locks the owner's series that `ids` selects for the transaction, because whatever changes their exceptions holds these rows. A split it waited for can have handed an occurrence to its new half, so it asks again, and older series come first everywhere.
pub async fn lock_series<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    ids: SelectStatement,
) -> Result<(), sea_orm::DbErr> {
    let mut held = HashSet::new();
    loop {
        let mut missing = HashSet::new();
        for row in db.query_all(&ids).await? {
            let id: String = row.try_get_by_index(0)?;
            if !held.contains(&id) {
                missing.insert(id);
            }
        }
        if missing.is_empty() {
            return Ok(());
        }
        calendar_event::Entity::find()
            .select_only()
            .column(calendar_event::Column::Id)
            .filter(calendar_event::Column::UserId.eq(user_id))
            .filter(calendar_event::Column::Id.is_in(missing.clone()))
            .order_by_asc(calendar_event::Column::CreatedAt)
            .order_by_asc(calendar_event::Column::Id)
            .lock_exclusive()
            .into_tuple::<String>()
            .all(db)
            .await?;
        held.extend(missing);
    }
}

/// Locks one of the owner's events for the transaction, so what is read of it next stays true until the commit.
pub async fn lock<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<(), sea_orm::DbErr> {
    let own = Condition::all().add(calendar_event::Column::Id.eq(id));
    lock_series(db, user_id, ids_where(own)).await
}

pub async fn active_category<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<Option<event_category::Model>, sea_orm::DbErr> {
    event_category::Entity::find()
        .filter(event_category::Column::Id.eq(id))
        .filter(event_category::Column::UserId.eq(user_id))
        .filter(event_category::Column::IsActive.eq(true))
        .one(db)
        .await
}

pub async fn insert<C: ConnectionTrait>(
    db: &C,
    row: calendar_event::ActiveModel,
) -> Result<calendar_event::Model, sea_orm::DbErr> {
    row.insert(db).await
}

/// Updates the row only if nobody changed it since `seen`, the optimistic lock Prisma's `where: { updatedAt }` gave.
pub async fn update_if_unchanged<C: ConnectionTrait>(
    db: &C,
    row: calendar_event::ActiveModel,
    id: &str,
    seen: time::PrimitiveDateTime,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    let updated = calendar_event::Entity::update_many()
        .set(row)
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UpdatedAt.eq(seen))
        .exec_with_returning(db)
        .await?;
    Ok(updated.into_iter().next())
}

pub async fn update<C: ConnectionTrait>(
    db: &C,
    row: calendar_event::ActiveModel,
) -> Result<calendar_event::Model, sea_orm::DbErr> {
    row.update(db).await
}

/// New ciphertext with colour and category inside it, stored only while the owner's row still holds `expected`.
pub async fn reseal_if_unchanged<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
    expected: &str,
    row: calendar_event::ActiveModel,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    let updated = calendar_event::Entity::update_many()
        .set(row)
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .filter(calendar_event::Column::EncryptedContent.eq(expected))
        .exec_with_returning(db)
        .await?;
    Ok(updated.into_iter().next())
}

pub async fn delete_participants<C: ConnectionTrait>(
    db: &C,
    ids: Vec<String>,
) -> Result<(), sea_orm::DbErr> {
    event_participant::Entity::delete_many()
        .filter(event_participant::Column::Id.is_in(ids))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn delete_participants_by_email<C: ConnectionTrait>(
    db: &C,
    event_id: &str,
    emails: Vec<String>,
) -> Result<(), sea_orm::DbErr> {
    event_participant::Entity::delete_many()
        .filter(event_participant::Column::EventId.eq(event_id))
        .filter(event_participant::Column::Email.is_in(emails))
        .exec(db)
        .await
        .map(|_| ())
}

/// The `(eventId, email)` upsert `syncParticipants` writes; `existing` is the event's stored row for that address.
pub async fn upsert_participant<C: ConnectionTrait>(
    db: &C,
    event_id: &str,
    participant: &Resolved,
    existing: Option<event_participant::Model>,
) -> Result<(), sea_orm::DbErr> {
    let mut row = match existing {
        Some(row) => row.into(),
        None => event_participant::ActiveModel {
            event_id: Set(event_id.to_owned()),
            email: Set(participant.email.clone()),
            ..Default::default()
        },
    };
    row.user_id = Set(participant.user_id.clone());
    row.display_name = Set(Some(participant.display_name.clone()));
    row.role = Set(participant.role.into());
    row.status = Set(participant.status.into());
    row.save(db).await.map(|_| ())
}

pub async fn set_participant_status<C: ConnectionTrait>(
    db: &C,
    row: event_participant::Model,
    status: &str,
) -> Result<(), sea_orm::DbErr> {
    let mut active: event_participant::ActiveModel = row.into();
    active.status = Set(status.to_owned());
    active.update(db).await.map(|_| ())
}

/// The occurrences of a series with rows of their own, not the half a split made.
pub fn occurrences_of(user_id: &str, series_id: &str) -> Condition {
    Condition::all()
        .add(calendar_event::Column::ParentEventId.eq(series_id))
        .add(calendar_event::Column::Recurrence.is_null())
        .add(calendar_event::Column::UserId.eq(user_id))
}

/// The attendee's answer to a series on its occurrences with rows of their own; accepting leaves one answered by itself as it was.
pub async fn answer_occurrences<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    email: &str,
    series_id: &str,
    (previous, status): (&str, &str),
) -> Result<(), sea_orm::DbErr> {
    let occurrences = occurrences_of(user_id, series_id);
    let mut answered = Condition::all();
    if status != "declined" {
        answered = answered.add(event_participant::Column::Status.eq(previous));
    }
    event_participant::Entity::update_many()
        .col_expr(event_participant::Column::Status, Expr::value(status))
        .col_expr(
            event_participant::Column::UpdatedAt,
            Expr::value(crate::instant::now()),
        )
        .filter(event_participant::Column::EventId.in_subquery(ids_where(occurrences)))
        .filter(event_participant::Column::Role.ne("organizer"))
        .filter(answered)
        .filter(
            Condition::any()
                .add(event_participant::Column::UserId.eq(user_id))
                .add(Func::lower(Expr::col(event_participant::Column::Email)).eq(email)),
        )
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn delete_reminders<C: ConnectionTrait>(
    db: &C,
    event_ids: Vec<String>,
) -> Result<u64, sea_orm::DbErr> {
    Ok(event_notification::Entity::delete_many()
        .filter(event_notification::Column::EventId.is_in(event_ids))
        .exec(db)
        .await?
        .rows_affected)
}

/// Nothing is due any more, but the rows still hold which reminders the event has.
pub async fn mark_reminders_sent<C: ConnectionTrait>(
    db: &C,
    event_id: &str,
) -> Result<(), sea_orm::DbErr> {
    event_notification::Entity::update_many()
        .col_expr(event_notification::Column::IsSent, Expr::value(true))
        .filter(event_notification::Column::EventId.eq(event_id))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn delete_notification_logs<C: ConnectionTrait>(
    db: &C,
    user_id: Option<&str>,
    event_ids: Vec<String>,
) -> Result<(), sea_orm::DbErr> {
    let mut query = notification_log::Entity::delete_many()
        .filter(notification_log::Column::EventId.is_in(event_ids));
    if let Some(user_id) = user_id {
        query = query.filter(notification_log::Column::UserId.eq(user_id));
    }
    query.exec(db).await.map(|_| ())
}

pub async fn reminders<C: ConnectionTrait>(
    db: &C,
    event_id: &str,
) -> Result<Vec<event_notification::Model>, sea_orm::DbErr> {
    event_notification::Entity::find()
        .filter(event_notification::Column::EventId.eq(event_id))
        .all(db)
        .await
}

pub async fn insert_reminder<C: ConnectionTrait>(
    db: &C,
    row: event_notification::ActiveModel,
) -> Result<(), sea_orm::DbErr> {
    row.insert(db).await.map(|_| ())
}

/// `SELECT id FROM calendar_event WHERE …`, the series whose exceptions a delete must take along.
pub fn ids_where(condition: Condition) -> SelectStatement {
    Query::select()
        .column(calendar_event::Column::Id)
        .from(calendar_event::Entity)
        .cond_where(condition)
        .to_owned()
}

/// Recurrence exceptions have no foreign key, so they are deleted with the series `series` selects.
pub async fn delete_exceptions_of<C: ConnectionTrait>(
    db: &C,
    series: SelectStatement,
) -> Result<u64, sea_orm::DbErr> {
    Ok(recurrence_exception::Entity::delete_many()
        .filter(recurrence_exception::Column::ParentEventId.in_subquery(series))
        .exec(db)
        .await?
        .rows_affected)
}

/// The owner's events by id, with their exceptions.
pub async fn delete<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    ids: Vec<String>,
) -> Result<u64, sea_orm::DbErr> {
    delete_exceptions_of(
        db,
        ids_where(
            Condition::all()
                .add(calendar_event::Column::Id.is_in(ids.clone()))
                .add(calendar_event::Column::UserId.eq(user_id)),
        ),
    )
    .await?;
    Ok(calendar_event::Entity::delete_many()
        .filter(calendar_event::Column::Id.is_in(ids))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .exec(db)
        .await?
        .rows_affected)
}

/// Moves the occurrences with rows of their own along with their series, before the series itself; one the user put in another calendar stays there.
pub async fn move_occurrences<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    series_ids: Vec<String>,
    calendar_id: &str,
) -> Result<(), sea_orm::DbErr> {
    calendar_event::Entity::update_many()
        .col_expr(calendar_event::Column::CalendarId, Expr::value(calendar_id))
        .filter(calendar_event::Column::ParentEventId.is_in(series_ids))
        .filter(calendar_event::Column::Recurrence.is_null())
        .filter(Expr::cust(
            "calendar_id = (SELECT s.calendar_id FROM calendar_event s WHERE s.id = calendar_event.parent_event_id)",
        ))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}

/// Moves events with the occurrences they hold, and counts the ones asked for.
pub async fn move_to_calendar<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    ids: Vec<String>,
    calendar_id: &str,
    now: time::PrimitiveDateTime,
) -> Result<u64, sea_orm::DbErr> {
    move_occurrences(db, user_id, ids.clone(), calendar_id).await?;
    Ok(calendar_event::Entity::update_many()
        .col_expr(calendar_event::Column::CalendarId, Expr::value(calendar_id))
        .col_expr(calendar_event::Column::UpdatedAt, Expr::value(now))
        .filter(calendar_event::Column::Id.is_in(ids))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .exec(db)
        .await?
        .rows_affected)
}

/// The corpus filter: the owner's events, minus invitations the owner declined as an attendee, or only the invitation copies still readable.
fn corpus_condition(user_id: &str, readable_invitations: bool) -> Condition {
    use calendar_event::Column;
    if readable_invitations {
        return Condition::all()
            .add(Column::UserId.eq(user_id))
            .add(Column::ExternalId.is_not_null())
            .add(Column::ExternalId.ne(""))
            .add(Column::IsSynced.eq(false))
            .add(Column::SubscriptionId.is_null())
            .add(Column::EncryptionState.ne("encrypted"))
            .add(
                Condition::any()
                    .add(Column::EncryptedContent.is_null())
                    .add(Column::EncryptedContent.eq("")),
            )
            .add(
                Condition::any()
                    .add(Column::Title.ne(""))
                    .add(Column::Description.ne(""))
                    .add(Column::Location.ne("")),
            );
    }
    let declined = event_participant::Entity::find()
        .select_only()
        .column(event_participant::Column::EventId)
        .filter(event_participant::Column::UserId.eq(user_id))
        .filter(event_participant::Column::Role.ne("organizer"))
        .filter(event_participant::Column::Status.eq("declined"))
        .into_query();
    Condition::all()
        .add(Column::UserId.eq(user_id))
        .add(Column::Id.not_in_subquery(declined))
}

/// How many invitation copies `corpus_page` would list as still readable.
pub async fn count_readable_invitations<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<u64, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(corpus_condition(user_id, true))
        .count(db)
        .await
}

const CORPUS_PAGE_BYTES: i64 = 4 * 1024 * 1024;
const CORPUS_ROW_BYTES: &str = "(COALESCE(octet_length(encrypted_content), 0) + COALESCE(octet_length(description), 0) \
    + (SELECT count(*) * 800 FROM event_participant p WHERE p.event_id = calendar_event.id))::bigint";

/// A page of the corpus and the id the next one starts behind; it holds `limit` events, or fewer once their content passes `CORPUS_PAGE_BYTES`.
pub async fn corpus_page<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    after_id: Option<&str>,
    readable_invitations: bool,
    limit: usize,
) -> Result<(Vec<calendar_event::Model>, Option<String>), sea_orm::DbErr> {
    use calendar_event::Column;
    let mut condition = corpus_condition(user_id, readable_invitations);
    if let Some(after_id) = after_id {
        condition = condition.add(Column::Id.gt(after_id));
    }
    let listed: Vec<(String, i64)> = calendar_event::Entity::find()
        .select_only()
        .column(Column::Id)
        .expr(Expr::cust(CORPUS_ROW_BYTES))
        .filter(condition)
        .order_by_asc(Column::Id)
        .limit(limit as u64 + 1)
        .into_tuple()
        .all(db)
        .await?;
    let mut room = CORPUS_PAGE_BYTES;
    let page: Vec<&str> = listed
        .iter()
        .take(limit)
        .take_while(|(_, bytes)| {
            let fits = room > 0;
            room -= bytes;
            fits
        })
        .map(|(id, _)| id.as_str())
        .collect();
    let next = (page.len() < listed.len())
        .then(|| page.last().map(ToString::to_string))
        .flatten();
    let rows = calendar_event::Entity::find()
        .filter(Column::UserId.eq(user_id))
        .filter(Column::Id.is_in(page))
        .order_by_asc(Column::Id)
        .all(db)
        .await?;
    Ok((rows, next))
}

/// A search hit with its calendar's and category's labels.
#[derive(FromQueryResult)]
pub struct SearchRow {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub start: time::PrimitiveDateTime,
    pub end: time::PrimitiveDateTime,
    pub all_day: bool,
    pub location: Option<String>,
    pub color: Option<String>,
    pub calendar_id: String,
    pub category_id: Option<String>,
    pub timezone: String,
    pub recurrence: Option<String>,
    pub user_id: String,
    pub created_at: time::PrimitiveDateTime,
    pub updated_at: time::PrimitiveDateTime,
    pub encrypted_content: Option<String>,
    pub blind_index_tokens: Option<String>,
    pub encryption_state: String,
    pub encryption_key_version: i32,
    pub calendar_label_id: Option<String>,
    pub calendar_label_name: Option<String>,
    pub calendar_label_color: Option<String>,
    pub calendar_label_encrypted_name: Option<String>,
    pub calendar_label_key_version: Option<i32>,
    pub category_label_id: Option<String>,
    pub category_label_name: Option<String>,
    pub category_label_color: Option<String>,
    pub category_label_encrypted_name: Option<String>,
    pub category_label_key_version: Option<i32>,
}

#[derive(FromQueryResult)]
struct Total {
    total: i32,
}

/// Full-text matches of `text` (or a title substring), best first, with the total.
pub async fn search<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    text: &str,
    dates: Option<(time::PrimitiveDateTime, time::PrimitiveDateTime)>,
    limit: i64,
    offset: i64,
) -> Result<(Vec<SearchRow>, i64), sea_orm::DbErr> {
    let vector = "to_tsvector('english', coalesce(e.title, '') || ' ' || coalesce(e.description, '') || ' ' || coalesce(e.location, ''))";
    let text_filter =
        format!("{vector} @@ plainto_tsquery('english', $2) OR e.title ILIKE '%' || $2 || '%'");
    let rank = format!("ts_rank({vector}, plainto_tsquery('english', $2))");
    let mut values: Vec<SqlValue> = vec![user_id.into(), text.into()];
    let mut date_filter = String::new();
    if let Some((start, end)) = dates {
        date_filter = format!(
            "AND e.start <= ${}::timestamp AND e.end >= ${}::timestamp",
            values.len() + 1,
            values.len() + 2
        );
        values.push(start.into());
        values.push(end.into());
    }
    let where_clause = format!("WHERE e.user_id = $1 AND ({text_filter}) {date_filter}");
    let count_values = values.clone();
    let (limit_at, offset_at) = (values.len() + 1, values.len() + 2);
    values.push(limit.into());
    values.push(offset.into());
    let backend = db.get_database_backend();
    let rows = SearchRow::find_by_statement(Statement::from_sql_and_values(
        backend,
        format!(
            r#"SELECT e.id, e.title, e.description, e.start, e."end", e.all_day, e.location, e.color,
                e.calendar_id, e.category_id, e.timezone, e.recurrence, e.user_id, e.created_at, e.updated_at,
                e.encrypted_content, e.blind_index_tokens, e.encryption_state, e.encryption_key_version,
                c.id AS calendar_label_id, c.name AS calendar_label_name, c.color AS calendar_label_color,
                c.encrypted_name AS calendar_label_encrypted_name, c.encryption_key_version AS calendar_label_key_version,
                cat.id AS category_label_id, cat.name AS category_label_name, cat.color AS category_label_color,
                cat.encrypted_name AS category_label_encrypted_name, cat.encryption_key_version AS category_label_key_version,
                {rank} AS rank
            FROM calendar_event e
            LEFT JOIN calendar c ON e.calendar_id = c.id
            LEFT JOIN event_category cat ON e.category_id = cat.id
            {where_clause}
            ORDER BY rank DESC, e.start DESC
            LIMIT ${limit_at} OFFSET ${offset_at}"#
        ),
        values,
    ))
    .all(db)
    .await?;
    let total = Total::find_by_statement(Statement::from_sql_and_values(
        backend,
        format!("SELECT count(*)::int AS total FROM calendar_event e {where_clause}"),
        count_values,
    ))
    .one(db)
    .await?
    .map_or(0, |row| i64::from(row.total));
    Ok((rows, total))
}

/// An event with the occurrences it holds in rows of their own.
pub async fn family<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<Vec<String>, sea_orm::DbErr> {
    let mut ids: Vec<String> = calendar_event::Entity::find()
        .select_only()
        .column(calendar_event::Column::Id)
        .filter(occurrences_of(user_id, id))
        .into_tuple()
        .all(db)
        .await?;
    ids.push(id.to_owned());
    Ok(ids)
}

/// The declined copies move to the hidden staging calendar, forget their Stalwart copy and keep no readable text.
pub async fn stage_declined<C: ConnectionTrait>(
    db: &C,
    ids: Vec<String>,
    staging_calendar_id: &str,
    now: time::PrimitiveDateTime,
) -> Result<(), sea_orm::DbErr> {
    calendar_event::Entity::update_many()
        .col_expr(
            calendar_event::Column::CalendarId,
            Expr::value(staging_calendar_id),
        )
        .col_expr(
            calendar_event::Column::StalwartEventId,
            Expr::value(None::<String>),
        )
        .col_expr(
            calendar_event::Column::StalwartSyncedAt,
            Expr::value(None::<time::PrimitiveDateTime>),
        )
        .col_expr(calendar_event::Column::Title, Expr::value(""))
        .col_expr(
            calendar_event::Column::Description,
            Expr::value(None::<String>),
        )
        .col_expr(
            calendar_event::Column::Location,
            Expr::value(None::<String>),
        )
        .col_expr(calendar_event::Column::UpdatedAt, Expr::value(now))
        .filter(calendar_event::Column::Id.is_in(ids))
        .exec(db)
        .await
        .map(|_| ())
}
