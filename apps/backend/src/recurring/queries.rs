//! Series rows and their recurrence exceptions, scoped to the owner.

use sea_orm::sea_query::Expr;
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, EntityTrait, ModelTrait, QueryFilter,
    QuerySelect, Set,
};

use crate::db::entities::{calendar_event, recurrence_exception};
use crate::instant;
use solace_api_types::events::RecurrenceExceptionKind;

/// The owner's event, whether or not it still repeats.
pub async fn event<C: ConnectionTrait>(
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

/// Locks the owner's series row for the transaction, so a trash of it waits for a new child or finds it; none when it is gone.
pub async fn lock_series<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .lock_exclusive()
        .one(db)
        .await
}

/// The owner's occurrence of `parent_event_id` that was changed on its own, not the half a split made.
pub async fn detached_occurrence<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    parent_event_id: &str,
    id: &str,
) -> Result<Option<calendar_event::Model>, sea_orm::DbErr> {
    calendar_event::Entity::find()
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .filter(calendar_event::Column::ParentEventId.eq(parent_event_id))
        .filter(calendar_event::Column::Recurrence.is_null())
        .lock_exclusive()
        .one(db)
        .await
}

pub async fn delete_exception<C: ConnectionTrait>(
    db: &C,
    row: recurrence_exception::Model,
) -> Result<(), sea_orm::DbErr> {
    row.delete(db).await.map(|_| ())
}

/// Moves occurrences with rows of their own from a series to the half a split made of it.
pub async fn hand_over_occurrences<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    (series_id, half_id): (&str, &str),
    ids: Vec<String>,
) -> Result<(), sea_orm::DbErr> {
    calendar_event::Entity::update_many()
        .col_expr(calendar_event::Column::ParentEventId, Expr::value(half_id))
        .col_expr(
            calendar_event::Column::UpdatedAt,
            Expr::value(instant::now()),
        )
        .filter(calendar_event::Column::Id.is_in(ids))
        .filter(calendar_event::Column::ParentEventId.eq(series_id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}

/// Leaves the occurrences with rows of their own as events by themselves, once the event they came from no longer repeats.
pub async fn release_occurrences<C: ConnectionTrait>(
    db: &C,
    event: &calendar_event::Model,
) -> Result<(), sea_orm::DbErr> {
    calendar_event::Entity::update_many()
        .col_expr(
            calendar_event::Column::ParentEventId,
            Expr::value(None::<String>),
        )
        .col_expr(
            calendar_event::Column::UpdatedAt,
            Expr::value(instant::now()),
        )
        .filter(calendar_event::Column::ParentEventId.eq(&event.id))
        .filter(calendar_event::Column::UserId.eq(&event.user_id))
        .filter(calendar_event::Column::Recurrence.is_null())
        .exec(db)
        .await?;
    replace_exceptions(db, &event.id, Vec::new()).await
}

/// Replaces a series' exceptions in one go, because their dates are unique and can trade places.
pub async fn replace_exceptions<C: ConnectionTrait>(
    db: &C,
    parent_event_id: &str,
    rows: Vec<recurrence_exception::ActiveModel>,
) -> Result<(), sea_orm::DbErr> {
    recurrence_exception::Entity::delete_many()
        .filter(recurrence_exception::Column::ParentEventId.eq(parent_event_id))
        .exec(db)
        .await?;
    if rows.is_empty() {
        return Ok(());
    }
    recurrence_exception::Entity::insert_many(rows)
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn exception<C: ConnectionTrait>(
    db: &C,
    parent_event_id: &str,
    date: time::PrimitiveDateTime,
) -> Result<Option<recurrence_exception::Model>, sea_orm::DbErr> {
    recurrence_exception::Entity::find()
        .filter(recurrence_exception::Column::ParentEventId.eq(parent_event_id))
        .filter(recurrence_exception::Column::ExceptionDate.eq(date))
        .one(db)
        .await
}

pub async fn insert_exception<C: ConnectionTrait>(
    db: &C,
    parent_event_id: &str,
    date: time::PrimitiveDateTime,
    kind: RecurrenceExceptionKind,
    modified_event_id: Option<String>,
) -> Result<(), sea_orm::DbErr> {
    recurrence_exception::ActiveModel {
        parent_event_id: Set(parent_event_id.to_owned()),
        exception_date: Set(date),
        r#type: Set(kind.into()),
        modified_event_id: Set(modified_event_id),
        ..Default::default()
    }
    .insert(db)
    .await
    .map(|_| ())
}

pub async fn mark_exception_deleted<C: ConnectionTrait>(
    db: &C,
    row: recurrence_exception::Model,
) -> Result<(), sea_orm::DbErr> {
    let mut row: recurrence_exception::ActiveModel = row.into();
    row.r#type = Set(RecurrenceExceptionKind::Deleted.into());
    row.update(db).await.map(|_| ())
}

/// The series row, its exceptions and the occurrences with rows of their own, all of whose reminders cascade; the half a split made is a series of its own.
pub async fn delete_series<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    id: &str,
) -> Result<(), sea_orm::DbErr> {
    recurrence_exception::Entity::delete_many()
        .filter(recurrence_exception::Column::ParentEventId.eq(id))
        .exec(db)
        .await?;
    calendar_event::Entity::delete_many()
        .filter(calendar_event::Column::ParentEventId.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .filter(calendar_event::Column::Recurrence.is_null())
        .exec(db)
        .await?;
    calendar_event::Entity::delete_many()
        .filter(calendar_event::Column::Id.eq(id))
        .filter(calendar_event::Column::UserId.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}
