//! `RecurringService` and `lib/recurring-series.ts`: one occurrence detaches, a split ends the old half a day early, and `all` edits the series row.

use std::collections::BTreeMap;

use sea_orm::{ConnectionTrait, DatabaseTransaction, Set, TransactionTrait};
use solace_api_types::events::{Event, ParticipantInput, RecurrenceExceptionKind};
use solace_api_types::recurring::{
    DeleteRecurringQuery, EditRecurringRequest, RecurrenceFrequency, RecurrencePattern,
    RecurrencePatterns, RecurrenceRule, RecurrenceRuleInput, RecurrenceScope, RecurrenceValidation,
    RecurringDeleteAction, RecurringDeleted, RecurringUpdates,
};
use time::PrimitiveDateTime;

use super::queries;
use super::rules;
use crate::auth::guard::RouteUser;
use crate::calendars::queries as calendars;
use crate::db::entities::{calendar, calendar_event, event_category, event_participant, user};
use crate::error::AppError;
use crate::events::encryption::{
    clear_plaintext, require_bound_content, resolve_invitation_content, set_ciphertext,
};
use crate::events::recurrence::validate_rule;
use crate::events::service::{
    assert_editable, assert_recurrence, assert_writable, invitation_event, is_attendee_invitation,
    own_calendar, own_category, refuse_plaintext, refuse_synced,
};
use crate::events::view::{Relations, event_dto};
use crate::events::{participants, queries as events, trash};
use crate::http::zod::non_blank;
use crate::instant;
use crate::invitations::request;
use crate::state::AppState;

/// `validate`: the parsed rule (echoed as JSON, unknown keys of rule text included), its errors and description.
pub fn validate(input: &RecurrenceRuleInput) -> RecurrenceValidation {
    let invalid = |error: &str| RecurrenceValidation {
        valid: false,
        errors: vec![error.to_owned()],
        description: None,
        rule: None,
    };
    let Some(parsed) = rules::parse_input(input) else {
        return invalid("Invalid recurrence rule format");
    };
    let errors = validate_rule(&parsed.rule);
    let description = if errors.is_empty() {
        let Some(description) = rules::describe(&parsed) else {
            return invalid("Failed to parse recurrence rule");
        };
        Some(description)
    } else {
        None
    };
    RecurrenceValidation {
        valid: errors.is_empty(),
        errors,
        description,
        rule: Some(parsed.json),
    }
}

/// `getCommonPatterns`.
pub fn patterns() -> RecurrencePatterns {
    use RecurrenceFrequency::{Daily, Monthly, Weekly, Yearly};
    let pattern = |frequency: RecurrenceFrequency,
                   interval: i32,
                   weekdays: Option<Vec<i32>>,
                   description: &str| RecurrencePattern {
        rule: RecurrenceRule {
            frequency,
            interval,
            count: None,
            until: None,
            timezone: None,
            by_week_day: weekdays,
            by_month_day: None,
            by_month: None,
        },
        description: description.into(),
    };
    RecurrencePatterns {
        patterns: BTreeMap::from([
            ("daily".into(), pattern(Daily, 1, None, "Daily")),
            ("weekly".into(), pattern(Weekly, 1, None, "Weekly")),
            ("biweekly".into(), pattern(Weekly, 2, None, "Every 2 weeks")),
            ("monthly".into(), pattern(Monthly, 1, None, "Monthly")),
            ("yearly".into(), pattern(Yearly, 1, None, "Yearly")),
            (
                "weekdays".into(),
                pattern(Weekly, 1, Some(vec![1, 2, 3, 4, 5]), "Every weekday"),
            ),
        ]),
    }
}

/// A series with its participants, as `getRecurringEvent` loads it.
struct Series {
    row: calendar_event::Model,
    participants: Vec<(event_participant::Model, Option<user::Model>)>,
}

async fn series(state: &AppState, user_id: &str, id: &str) -> Result<Series, AppError> {
    let row = queries::event(&state.db, user_id, id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    // Not "gone": clients answer that by saving their copy as a new event, beside this one.
    if row.recurrence.is_none() {
        return Err(AppError::Conflict(
            "This event no longer repeats. Open it again and retry.".into(),
        ));
    }
    let participants =
        events::participants_with_users(&state.db, std::slice::from_ref(&row.id)).await?;
    Ok(Series { row, participants })
}

/// `requireOccurrenceDate`; the instant is `None` for text `new Date` cannot read.
fn occurrence_date(
    value: Option<&str>,
    scope: &str,
    operation: &str,
) -> Result<Option<i64>, AppError> {
    match value.filter(|text| !text.is_empty()) {
        Some(text) => Ok(instant::parse_js_date(text)),
        None => Err(AppError::field(
            format!("Occurrence date is required for '{scope}' {operation}"),
            "occurrenceDate",
        )),
    }
}

/// A timestamp column write; Prisma refused an Invalid Date with a 500.
fn column(ms: Option<i64>) -> Result<PrimitiveDateTime, AppError> {
    ms.and_then(instant::from_unix_millis)
        .ok_or_else(|| AppError::internal("Invalid Date"))
}

fn js_date(text: Option<&str>) -> Option<Option<i64>> {
    text.filter(|text| !text.is_empty())
        .map(instant::parse_js_date)
}

/// Whole minutes in the `Int` column; Prisma truncated a fraction and refused anything wider.
fn reminder(minutes: f64) -> Result<i32, AppError> {
    let minutes = minutes.trunc();
    if minutes < f64::from(i32::MIN) || minutes > f64::from(i32::MAX) {
        return Err(AppError::internal("reminder out of range"));
    }
    Ok(minutes as i32)
}

/// An empty id clears the category, matching single-event updates.
fn clearable_category(id: &str) -> Option<String> {
    (!id.is_empty()).then(|| id.to_owned())
}

/// The calendar the edit leaves the series in and the category it sets, each checked to be the caller's.
struct Targets {
    calendar: calendar::Model,
    category: Option<event_category::Model>,
}

async fn assert_targets_owned(
    state: &AppState,
    user: &RouteUser,
    series: &calendar_event::Model,
    updates: &RecurringUpdates,
) -> Result<Targets, AppError> {
    let calendar = match updates.calendar_id.as_ref().filter(|id| !id.0.is_empty()) {
        Some(id) => {
            let calendar = own_calendar(state, user, &id.0).await?;
            assert_writable(&calendar, "Cannot move events to a read-only calendar.")?;
            calendar
        }
        None => calendars::find(&state.db, &user.id, &series.calendar_id)
            .await?
            .ok_or(AppError::EventNotFound)?,
    };
    let category = match updates
        .category_id
        .as_deref()
        .filter(|id| !seals_attributes(updates) && !id.is_empty())
    {
        Some(id) => Some(own_category(state, user, id).await?),
        None => None,
    };
    Ok(Targets { calendar, category })
}

fn new_ciphertext(updates: &RecurringUpdates) -> Option<&str> {
    non_blank(updates.encrypted_content.as_deref())
}

/// New ciphertext that carries colour and category replaces their plaintext copies.
fn seals_attributes(updates: &RecurringUpdates) -> bool {
    updates.attributes_encrypted == Some(true) && new_ciphertext(updates).is_some()
}

fn clear_sealed_attributes(row: &mut calendar_event::ActiveModel, updates: &RecurringUpdates) {
    if seals_attributes(updates) {
        row.color = Set(None);
        row.category_id = Set(None);
    }
}

/// New ciphertext, bound to the row it is written to, replaces the readable content.
fn apply_content(row: &mut calendar_event::ActiveModel, ciphertext: &str, version: Option<i32>) {
    clear_plaintext(row);
    set_ciphertext(row, ciphertext.to_owned(), version);
}

/// `buildRecurringEventCreateData`: a child of the series at `occurrence`, keeping the series' duration unless the edit sets an end.
fn child_row(
    existing: &calendar_event::Model,
    updates: &RecurringUpdates,
    parent_event_id: &str,
    child_id: Option<&str>,
    recurrence: Option<String>,
    occurrence: Option<i64>,
) -> Result<calendar_event::ActiveModel, AppError> {
    // Series content opens only under the series id, so a child row needs its own id and ciphertext bound to it.
    let (Some(child_id), Some(ciphertext)) = (child_id, new_ciphertext(updates)) else {
        return Err(AppError::Conflict(
            "Update the app to edit one occurrence of this event.".into(),
        ));
    };
    let mut row = calendar_event::ActiveModel {
        id: Set(child_id.to_owned()),
        ..Default::default()
    };
    apply_content(&mut row, ciphertext, updates.encryption_key_version);
    let duration =
        (instant::unix_millis(existing.end) - instant::unix_millis(existing.start)).max(0);
    let start = js_date(updates.start.as_deref()).unwrap_or(occurrence);
    let end = js_date(updates.end.as_deref()).unwrap_or_else(|| start.map(|ms| ms + duration));
    row.all_day = Set(updates.all_day.unwrap_or(existing.all_day));
    row.timezone = Set(updates
        .timezone
        .clone()
        .unwrap_or_else(|| existing.timezone.clone()));
    row.color = Set(updates.color.clone().or_else(|| existing.color.clone()));
    row.reminder = Set(match updates.reminder {
        Some(minutes) => Some(reminder(minutes)?),
        None => existing.reminder,
    });
    row.recurrence = Set(recurrence);
    row.calendar_id = Set(updates
        .calendar_id
        .as_ref()
        .map_or_else(|| existing.calendar_id.clone(), |id| id.0.clone()));
    row.category_id = Set(match &updates.category_id {
        Some(id) => clearable_category(id),
        None => existing.category_id.clone(),
    });
    clear_sealed_attributes(&mut row, updates);
    row.user_id = Set(existing.user_id.clone());
    row.parent_event_id = Set(Some(parent_event_id.to_owned()));
    row.start = Set(column(start)?);
    row.end = Set(column(end)?);
    Ok(row)
}

/// `buildRecurringEventUpdateData`: only the fields the edit sends; content only when it edits content.
fn series_update(
    existing: &calendar_event::Model,
    updates: &RecurringUpdates,
) -> Result<calendar_event::ActiveModel, AppError> {
    let mut row: calendar_event::ActiveModel = existing.clone().into();
    if let Some(all_day) = updates.all_day {
        row.all_day = Set(all_day);
    }
    if let Some(timezone) = &updates.timezone {
        row.timezone = Set(timezone.clone());
    }
    if let Some(color) = &updates.color {
        row.color = Set(Some(color.clone()));
    }
    if let Some(minutes) = updates.reminder {
        row.reminder = Set(Some(reminder(minutes)?));
    }
    if let Some(recurrence) = &updates.recurrence {
        row.recurrence = Set(Some(recurrence.clone()));
    }
    if let Some(calendar_id) = &updates.calendar_id {
        row.calendar_id = Set(calendar_id.0.clone());
    }
    if let Some(category_id) = &updates.category_id {
        row.category_id = Set(clearable_category(category_id));
    }
    if let Some(ciphertext) = new_ciphertext(updates) {
        apply_content(&mut row, ciphertext, updates.encryption_key_version);
    }
    clear_sealed_attributes(&mut row, updates);
    if let Some(start) = js_date(updates.start.as_deref()) {
        row.start = Set(column(start)?);
    }
    if let Some(end) = js_date(updates.end.as_deref()) {
        row.end = Set(column(end)?);
    }
    Ok(row)
}

/// `editSeries`.
pub async fn edit(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: &EditRecurringRequest,
) -> Result<Event, AppError> {
    let existing = series(state, &user.id, id).await?;
    assert_editable(&user.id, &existing.row, &existing.participants)?;
    let updates = &request.updates;
    require_bound_content(new_ciphertext(updates), updates.encryption_key_version)?;
    if let Some(rule) = updates
        .recurrence
        .as_deref()
        .filter(|rule| !rule.is_empty())
    {
        assert_recurrence(rule)?;
    }
    let targets = assert_targets_owned(state, user, &existing.row, updates).await?;
    refuse_plaintext(
        &targets.calendar,
        [new_ciphertext(updates).or(existing.row.encrypted_content.as_deref())],
    )?;
    let occurrence = request.occurrence_date.as_deref();
    let child_id = request.new_event_id.as_ref().map(|id| id.0.as_str());
    match request.edit_scope {
        RecurrenceScope::ThisOnly => {
            let date = occurrence_date(occurrence, "this_only", "edit")?;
            let row = child_row(&existing.row, updates, id, child_id, None, date)?;
            let transaction = lock_parent(state, &user.id, id).await?;
            let detached = events::insert(&transaction, row).await?;
            queries::insert_exception(
                &transaction,
                id,
                column(date)?,
                RecurrenceExceptionKind::Modified,
                Some(detached.id.clone()),
            )
            .await?;
            transaction.commit().await?;
            respond(state, user, detached, updates, Some(&existing), targets).await
        }
        RecurrenceScope::ThisAndFuture => {
            let date = occurrence_date(occurrence, "this_and_future", "edit")?;
            let recurrence = updates
                .recurrence
                .clone()
                .or_else(|| existing.row.recurrence.clone());
            let row = child_row(&existing.row, updates, id, child_id, recurrence, date)?;
            let transaction = lock_parent(state, &user.id, id).await?;
            split(&transaction, &existing.row, date).await?;
            let future = events::insert(&transaction, row).await?;
            transaction.commit().await?;
            respond(state, user, future, updates, Some(&existing), targets).await
        }
        RecurrenceScope::All => {
            let row = series_update(&existing.row, updates)?;
            let updated = events::update(&state.db, row).await?;
            respond(state, user, updated, updates, None, targets).await
        }
    }
}

/// A transaction holding the series row, so trashing the series cannot miss or drop the child created in it.
async fn lock_parent(
    state: &AppState,
    user_id: &str,
    id: &str,
) -> Result<DatabaseTransaction, AppError> {
    let transaction = state.db.begin().await?;
    if !queries::lock_series(&transaction, user_id, id).await? {
        return Err(AppError::EventNotFound);
    }
    Ok(transaction)
}

/// Ends the stored rule the day before the split, when it is readable.
async fn split<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: Option<i64>,
) -> Result<(), AppError> {
    if let Some(rule) = rules::split_rule(series.recurrence.as_deref(), date) {
        let mut row: calendar_event::ActiveModel = series.clone().into();
        row.recurrence = Set(Some(rule));
        events::update(db, row).await?;
    }
    Ok(())
}

/// The row with its calendar and category; with participants (and their invitations) when the edit sends some or a child inherits the series'.
async fn respond(
    state: &AppState,
    user: &RouteUser,
    row: calendar_event::Model,
    updates: &RecurringUpdates,
    source: Option<&Series>,
    targets: Targets,
) -> Result<Event, AppError> {
    let relations = Relations::held(&state.db, &row, targets.calendar, targets.category).await?;
    let mut event = event_dto(&row, &relations)?;
    let inputs: Vec<ParticipantInput> = match (&updates.participants, source) {
        (Some(inputs), _) => inputs.clone(),
        (None, Some(source)) => source
            .participants
            .iter()
            .map(|(participant, user)| {
                let mapped = participants::dto(participant, user.as_ref());
                ParticipantInput {
                    email: mapped.email,
                    display_name: Some(mapped.display_name),
                    role: Some(mapped.role),
                    status: Some(mapped.status),
                }
            })
            .collect(),
        (None, None) => return Ok(event),
    };
    let content = resolve_invitation_content(updates.invitation_content.as_ref());
    let invitation = content
        .map(|content| invitation_event(&row, &content))
        .transpose()?;
    let synced = participants::sync(&state.db, &row.id, &inputs, Some(user)).await?;
    if let (Some(_), Some(invitation)) = (&updates.participants, &invitation) {
        let warnings =
            request::send_pending(state, &row.id, &synced, &event.calendar.name, invitation).await;
        if !warnings.is_empty() {
            event.warnings = Some(warnings);
        }
    }
    event.participants = Some(synced.participants);
    Ok(event)
}

/// `deleteSeries`.
pub async fn delete(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    query: &DeleteRecurringQuery,
) -> Result<RecurringDeleted, AppError> {
    tracing::info!(
        event_id = id,
        delete_scope = query.delete_scope.as_str(),
        "Delete recurring event request"
    );
    let existing = series(state, &user.id, id).await?;
    refuse_synced(&existing.row, "delete")?;
    let occurrence = query.occurrence_date.as_deref();
    let mut trash_id = None;
    let (message, action) = match query.delete_scope {
        RecurrenceScope::ThisOnly => {
            let date = column(occurrence_date(occurrence, "this_only", "delete")?)?;
            match queries::exception(&state.db, id, date).await? {
                Some(exception)
                    if exception.r#type != RecurrenceExceptionKind::Deleted.as_str() =>
                {
                    queries::mark_exception_deleted(&state.db, exception).await?;
                }
                Some(_) => {}
                None => {
                    queries::insert_exception(
                        &state.db,
                        id,
                        date,
                        RecurrenceExceptionKind::Deleted,
                        None,
                    )
                    .await?
                }
            }
            (
                "Single occurrence deleted successfully",
                RecurringDeleteAction::DeleteOccurrence,
            )
        }
        RecurrenceScope::ThisAndFuture => {
            let date = occurrence_date(occurrence, "this_and_future", "delete")?;
            split(&state.db, &existing.row, date).await?;
            (
                "Future occurrences deleted successfully",
                RecurringDeleteAction::DeleteFuture,
            )
        }
        RecurrenceScope::All => {
            let transaction = state.db.begin().await?;
            if is_attendee_invitation(&user.id, &existing.row, &existing.participants) {
                queries::delete_series(&transaction, &user.id, id).await?;
            } else {
                trash_id = trash::trash_events(&transaction, &user.id, &[id.to_owned()])
                    .await?
                    .into_iter()
                    .next();
            }
            transaction.commit().await?;
            (
                "Entire recurring series deleted successfully",
                RecurringDeleteAction::DeleteAll,
            )
        }
    };
    Ok(RecurringDeleted {
        success: true,
        message: message.into(),
        deleted_event_id: id.to_owned().into(),
        action,
        trash_id: trash_id.map(Into::into),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn rule_text(text: &str) -> RecurrenceRuleInput {
        RecurrenceRuleInput::Json(text.into())
    }

    /// The validation as its wire JSON.
    fn validated(input: &RecurrenceRuleInput) -> Value {
        serde_json::to_value(validate(input)).unwrap()
    }

    #[test]
    fn validation_reports_format_semantics_and_throws_separately() {
        assert_eq!(
            validated(&rule_text("nope")),
            json!({"valid": false, "errors": ["Invalid recurrence rule format"], "description": null})
        );
        assert_eq!(
            validated(&rule_text(
                r#"{"frequency":"daily","interval":1,"count":2,"until":"2099-01-01"}"#
            )),
            json!({
                "valid": false,
                "errors": ["Cannot specify both count and until date"],
                "description": null,
                "rule": {"frequency": "daily", "interval": 1, "count": 2, "until": "2099-01-01T00:00:00.000Z"},
            })
        );
        let rule = RecurrenceRule {
            frequency: RecurrenceFrequency::Weekly,
            interval: 1,
            count: None,
            until: Some("2099-12-01T00:00:00.000Z".into()),
            timezone: None,
            by_week_day: None,
            by_month_day: None,
            by_month: None,
        };
        assert_eq!(
            validated(&RecurrenceRuleInput::Rule(rule)),
            json!({"valid": false, "errors": ["Failed to parse recurrence rule"], "description": null})
        );
    }

    #[test]
    fn reminders_truncate_to_whole_minutes() {
        assert_eq!(reminder(1.5).unwrap(), 1);
        assert_eq!(reminder(-1.5).unwrap(), -1);
        assert!(reminder(1e10).is_err());
    }
}
