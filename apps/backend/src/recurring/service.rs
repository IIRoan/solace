//! `RecurringService` and `lib/recurring-series.ts`: one occurrence detaches, a split ends the old half a day early, and `all` edits the series row.

use std::collections::{BTreeMap, HashSet};

use sea_orm::{
    ActiveModelTrait, ConnectionTrait, DatabaseTransaction, IntoActiveModel, Set, TransactionTrait,
    TryIntoModel,
};
use solace_api_types::events::{Event, ParticipantInput, RecurrenceExceptionKind};
use solace_api_types::recurring::{
    DeleteRecurringQuery, EditRecurringRequest, MovedOccurrence, RecurrenceFrequency,
    RecurrencePattern, RecurrencePatterns, RecurrenceRule, RecurrenceRuleInput, RecurrenceScope,
    RecurrenceValidation, RecurringDeleteAction, RecurringDeleted, RecurringUpdates,
};
use time::PrimitiveDateTime;

use super::queries;
use super::rules;
use crate::auth::guard::RouteUser;
use crate::calendars::queries as calendars;
use crate::db::entities::{
    calendar, calendar_event, event_category, event_participant, recurrence_exception, user,
};
use crate::error::AppError;
use crate::events::encryption::{
    clear_plaintext, require_bound_content, resolve_invitation_content, set_ciphertext,
};
use crate::events::recurrence::{
    RecurrenceError, Rule, at_series_time, day_of, follow_occurrences, generate_instances,
    occurs_at, parse_rule, reaches, validate_rule, zoned_rule,
};
use crate::events::service::{
    assert_editable, assert_recurrence, assert_writable, copy_reminders, invitation_event,
    own_calendar, own_category, parse_instant, refuse_plaintext, refuse_synced,
    reschedule_reminders,
};
use crate::events::view::{Relations, event_dto};
use crate::events::{participants, queries as events, service as single};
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
            week_start: None,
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

/// A series, or the row of one occurrence, with its participants, as `getRecurringEvent` loads it.
struct Series {
    row: calendar_event::Model,
    participants: Vec<(event_participant::Model, Option<user::Model>)>,
}

async fn series(state: &AppState, user_id: &str, id: &str) -> Result<Series, AppError> {
    let row = queries::event(&state.db, user_id, id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    with_participants(&state.db, row).await
}

async fn with_participants<C: ConnectionTrait>(
    db: &C,
    row: calendar_event::Model,
) -> Result<Series, AppError> {
    // Not "gone": clients answer that by saving their copy as a new event, beside this one.
    if row.recurrence.is_none() {
        return Err(AppError::Conflict(
            "This event no longer repeats. Open it again and retry.".into(),
        ));
    }
    with_guests(db, row).await
}

async fn with_guests<C: ConnectionTrait>(
    db: &C,
    row: calendar_event::Model,
) -> Result<Series, AppError> {
    let participants = events::participants_with_users(db, std::slice::from_ref(&row.id)).await?;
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
    row.reminder = Set(updates.reminder.or(existing.reminder));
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
        row.reminder = Set(Some(minutes));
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
    if let Some(recurrence) = &updates.recurrence {
        row.recurrence = Set(rule_or_none(recurrence));
        if recurrence.is_empty() {
            row.parent_event_id = Set(None);
        }
    }
    if updates.recurrence.is_some() || *row.timezone.as_ref() != existing.timezone {
        take_zone(&mut row, &existing.timezone);
    }
    Ok(row)
}

/// The rule goes with its series to the zone that one has now, from `was`.
fn take_zone(row: &mut calendar_event::ActiveModel, was: &str) {
    if let Some(rule) = row.recurrence.as_ref().clone() {
        let start = instant::unix_millis(*row.start.as_ref());
        row.recurrence = Set(Some(zoned_rule(rule, was, start, row.timezone.as_ref())));
    }
}

/// `editSeries`.
pub async fn edit(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: &EditRecurringRequest,
) -> Result<Event, AppError> {
    let existing = match (series(state, &user.id, id).await, &request.new_event_id) {
        // A split sent again after its answer was lost: the half it made took the place of the whole series.
        (Err(AppError::EventNotFound), Some(half))
            if events::find(&state.db, &user.id, &half.0).await?.is_some() =>
        {
            return Err(just_changed());
        }
        (found, _) => found?,
    };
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
            let (transaction, current) = lock_unmoved_parent(state, &existing.row).await?;
            let row = child_row(&current.row, updates, id, child_id, None, date)?;
            let detached = events::insert(&transaction, row).await?;
            copy_reminders(&transaction, id, &detached).await?;
            let guests =
                store_guests(&transaction, user, &detached, updates, Some(&current)).await?;
            queries::insert_exception(
                &transaction,
                id,
                column(date)?,
                RecurrenceExceptionKind::Modified,
                Some(detached.id.clone()),
            )
            .await?;
            transaction.commit().await?;
            respond(state, detached, guests, targets).await
        }
        RecurrenceScope::ThisAndFuture => {
            let date = column(occurrence_date(occurrence, "this_and_future", "edit")?)?;
            let (transaction, current) = lock_unmoved_parent(state, &existing.row).await?;
            let own = match &request.detached_event_id {
                Some(own) => {
                    let own = detached(&transaction, &current.row, date, &own.0).await?;
                    Some(own.ok_or_else(just_changed)?)
                }
                // Edited or deleted on its own meanwhile, so the half would show it a second time.
                None if queries::exception(&transaction, id, date).await?.is_some() => {
                    return Err(just_changed());
                }
                None => None,
            };
            let is_there = if own.is_some() {
                has_not_ended(&current.row, date)?
            } else {
                has_occurrence(&current.row, date)?
            };
            if !is_there {
                return Err(just_changed());
            }
            let own_series = match &own {
                Some((_, row)) => Some(with_guests(&transaction, row.clone()).await?),
                None => None,
            };
            // An occurrence with a row of its own is what the user edited, so the half takes over from that.
            let source = own_series.as_ref().unwrap_or(&current);
            let start = instant::unix_millis(own.as_ref().map_or(date, |(_, row)| row.start));
            let recurrence = match &updates.recurrence {
                Some(chosen) => rule_or_none(chosen),
                None => later_rule(&current.row, date),
            };
            let repeats = recurrence.is_some();
            let mut row = child_row(&source.row, updates, id, child_id, recurrence, Some(start))?;
            take_zone(&mut row, &current.row.timezone);
            let replaces = leaves_nothing(&transaction, &current.row, date).await?;
            if !repeats || replaces {
                row.parent_event_id = Set(None);
            }
            split(&transaction, &current.row, date).await?;
            let future = events::insert(&transaction, row).await?;
            match own {
                Some((exception, row)) => {
                    copy_reminders(&transaction, &row.id, &future).await?;
                    remove_detached(&transaction, exception, row).await?;
                }
                None => copy_reminders(&transaction, id, &future).await?,
            }
            hand_over_exceptions(&transaction, &current.row, &future, date).await?;
            if !repeats {
                queries::release_occurrences(&transaction, &future).await?;
            }
            let guests = store_guests(&transaction, user, &future, updates, Some(source)).await?;
            if replaces {
                queries::release_occurrences(&transaction, &current.row).await?;
                queries::delete_series(&transaction, &user.id, id).await?;
            }
            transaction.commit().await?;
            respond(state, future, guests, targets).await
        }
        RecurrenceScope::All => {
            let (transaction, current) = lock_parent(state, &user.id, id).await?;
            let row = series_update(&current, updates)?;
            let (moved, expected) = (&request.moved_occurrence, &request.expected_updated_at);
            if let Err(changed) = refuse_changed(&current, expected.as_deref()) {
                // The HTTP client sends an Undo again when its answer was lost.
                if is_undone(&transaction, &current, row, moved.as_ref()).await? {
                    transaction.rollback().await?;
                    return respond(state, current, None, targets).await;
                }
                return Err(changed);
            }
            if let Some(calendar) = &updates.calendar_id {
                let series = vec![id.to_owned()];
                events::move_occurrences(&transaction, &user.id, series, &calendar.0).await?;
            }
            let updated = events::update(&transaction, row).await?;
            if updates.start.is_some() || updates.end.is_some() {
                assert_ends_after_start(updated.start, updated.end)?;
            }
            if updated.recurrence.is_some() {
                follow_series(&transaction, &current, &updated).await?;
            } else {
                queries::release_occurrences(&transaction, &updated).await?;
            }
            move_reminders(&transaction, &current, &updated).await?;
            if let Some(moved) = moved {
                move_along(&transaction, &updated, moved, request).await?;
            }
            let guests = store_guests(&transaction, user, &updated, updates, None).await?;
            transaction.commit().await?;
            respond(state, updated, guests, targets).await
        }
    }
}

/// Whether the series and the occurrence that moved with it are already where an Undo puts them.
async fn is_undone<C: ConnectionTrait>(
    db: &C,
    current: &calendar_event::Model,
    wanted: calendar_event::ActiveModel,
    moved: Option<&MovedOccurrence>,
) -> Result<bool, AppError> {
    if &wanted.try_into_model()? != current {
        return Ok(false);
    }
    let Some(moved) = moved else {
        return Ok(true);
    };
    let times = (
        parse_instant(&moved.start, "start")?,
        parse_instant(&moved.end, "end")?,
    );
    let own = queries::detached_occurrence(db, &current.user_id, &current.id, &moved.event_id.0);
    Ok(own.await?.is_some_and(|row| (row.start, row.end) == times))
}

fn just_changed() -> AppError {
    AppError::Conflict("This event was just changed. Open it again and retry.".into())
}

fn changed_again() -> AppError {
    AppError::Conflict("This event was changed again, so this can't be undone.".into())
}

/// An Undo names the version it was made for, because it would also take back what was changed after that.
fn refuse_changed(row: &calendar_event::Model, expected: Option<&str>) -> Result<(), AppError> {
    match expected {
        Some(expected) if instant::iso(row.updated_at).0 != expected => Err(changed_again()),
        _ => Ok(()),
    }
}

/// A transaction holding the series row: trashing the series cannot miss or drop the child created in it, and no other change of its exceptions is lost.
async fn lock_parent(
    state: &AppState,
    user_id: &str,
    id: &str,
) -> Result<(DatabaseTransaction, calendar_event::Model), AppError> {
    let transaction = state.db.begin().await?;
    calendars::lock_owner(&transaction, user_id).await?;
    let row = queries::lock_series(&transaction, user_id, id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    Ok((transaction, row))
}

/// The parent as it is now, for a child made from the occurrence `seen` had; one that moved in between has no such occurrence left.
async fn lock_unmoved_parent(
    state: &AppState,
    seen: &calendar_event::Model,
) -> Result<(DatabaseTransaction, Series), AppError> {
    let (transaction, row) = lock_parent(state, &seen.user_id, &seen.id).await?;
    if row.start != seen.start || row.recurrence != seen.recurrence {
        return Err(just_changed());
    }
    let current = with_participants(&transaction, row).await?;
    Ok((transaction, current))
}

fn assert_ends_after_start(
    start: PrimitiveDateTime,
    end: PrimitiveDateTime,
) -> Result<(), AppError> {
    if start >= end {
        return Err(AppError::field("End time must be after start time", "end"));
    }
    Ok(())
}

/// Reminders hold the instant they are due, so they move with the occurrences.
async fn move_reminders<C: ConnectionTrait>(
    db: &C,
    before: &calendar_event::Model,
    after: &calendar_event::Model,
) -> Result<(), AppError> {
    if before.start == after.start && before.recurrence == after.recurrence {
        return Ok(());
    }
    reschedule_reminders(db, after, None).await
}

/// Exceptions name a day, so after the series moved each one is kept on the occurrence it was made for.
async fn follow_series<C: ConnectionTrait>(
    db: &C,
    before: &calendar_event::Model,
    after: &calendar_event::Model,
) -> Result<(), AppError> {
    if before.start == after.start && before.recurrence == after.recurrence {
        return Ok(());
    }
    let rows = events::exceptions(db, vec![before.id.clone()]).await?;
    if rows.is_empty() {
        return Ok(());
    }
    let kept = follow(rows, before, after, instant::unix_millis(before.start))?;
    queries::replace_exceptions(db, &before.id, kept)
        .await
        .map_err(Into::into)
}

/// The exceptions after a split belong to the half it made, and so do the rows they name: their occurrences are listed there now.
async fn hand_over_exceptions<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    half: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<(), AppError> {
    let Some(rule) = stored_rule(series) else {
        return Ok(());
    };
    let date = instant::unix_millis(date);
    let day = |rule: &Rule, date| day_of(rule, date).map_err(unexpandable);
    let split_day = day(&rule, date)?;
    let (mut kept, mut later) = (Vec::new(), Vec::new());
    for row in events::exceptions(db, vec![series.id.clone()]).await? {
        if day(&rule, instant::unix_millis(row.exception_date))? > split_day {
            later.push(row);
        } else {
            kept.push(row.into_active_model().reset_all());
        }
    }
    if later.is_empty() {
        return Ok(());
    }
    let own = later.iter().filter_map(|row| row.modified_event_id.clone());
    let halves = (series.id.as_str(), half.id.as_str());
    queries::hand_over_occurrences(db, &series.user_id, halves, own.collect()).await?;
    let half_rule = stored_rule(half).unwrap_or(rule);
    let first_day = day(&half_rule, instant::unix_millis(half.start))?;
    for row in follow(later, series, half, date)? {
        // The half starts with the occurrence just edited, so none hides that one.
        if day(
            &half_rule,
            instant::unix_millis(*row.exception_date.as_ref()),
        )? != first_day
        {
            kept.push(row);
        }
    }
    queries::replace_exceptions(db, &series.id, kept)
        .await
        .map_err(Into::into)
}

/// An empty rule ends the repeating; stored as text it would list the event nowhere.
fn rule_or_none(chosen: &str) -> Option<String> {
    (!chosen.is_empty()).then(|| chosen.to_owned())
}

fn stored_rule(row: &calendar_event::Model) -> Option<Rule> {
    row.recurrence.as_deref().and_then(parse_rule)
}

/// Whether the series still has the occurrence a request names; false once an earlier change ended it before that day. Ending it at a day it has no occurrence on would bring back what was deleted since.
fn has_occurrence(
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<bool, AppError> {
    let Some(rule) = stored_rule(series) else {
        return Ok(true);
    };
    let date = instant::unix_millis(date);
    if rule.until.is_some_and(|until| until < date as f64) {
        return Ok(false);
    }
    if occurs_at(instant::unix_millis(series.start), rule, date).map_err(unexpandable)? {
        return Ok(true);
    }
    Err(just_changed())
}

/// Whether the series still reached the day of an occurrence with a row of its own; the date stored for that one can name another time or weekday than the series has now.
fn has_not_ended(
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<bool, AppError> {
    let (start, date) = (
        instant::unix_millis(series.start),
        instant::unix_millis(date),
    );
    stored_rule(series).map_or(Ok(true), |rule| {
        reaches(start, &rule, date).map_err(unexpandable)
    })
}

/// Whether ending the series before `date` leaves nothing of it: no occurrence, and none with a row of its own.
async fn leaves_nothing<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<bool, AppError> {
    let Some(rule) = stored_rule(series) else {
        return Ok(false);
    };
    let (start, date) = (
        instant::unix_millis(series.start),
        instant::unix_millis(date),
    );
    let day = |instant| day_of(&rule, instant).map_err(unexpandable);
    let mut hidden = Vec::new();
    for row in events::exceptions(db, vec![series.id.clone()]).await? {
        let excepted = instant::unix_millis(row.exception_date);
        if row.modified_event_id.is_some() && day(excepted)? < day(date)? {
            return Ok(false);
        }
        hidden.push(excepted);
    }
    let last = at_series_time(&rule, start, date, -1).map_err(unexpandable)?;
    let left = generate_instances(start, Some(rule), start, last, &hidden);
    Ok(left.map_err(unexpandable)?.is_empty())
}

/// The stored rule for the half that begins at `date`; one that cannot be read is kept as it is.
fn later_rule(series: &calendar_event::Model, date: PrimitiveDateTime) -> Option<String> {
    let (start, date) = (
        instant::unix_millis(series.start),
        instant::unix_millis(date),
    );
    let rule = series.recurrence.as_ref()?;
    rules::later_rule(rule, start, date).or_else(|| Some(rule.clone()))
}

fn unexpandable(_: RecurrenceError) -> AppError {
    AppError::internal("recurrence rule cannot be expanded")
}

/// The exceptions of `before` as those of `after`, which starts at its occurrence `from`, each on the day its occurrence has there.
fn follow(
    rows: Vec<recurrence_exception::Model>,
    before: &calendar_event::Model,
    after: &calendar_event::Model,
    from: i64,
) -> Result<Vec<recurrence_exception::ActiveModel>, AppError> {
    let dates: Vec<i64> = rows
        .iter()
        .map(|row| instant::unix_millis(row.exception_date))
        .collect();
    let moved = match (stored_rule(before), stored_rule(after)) {
        (Some(old), Some(new)) => follow_occurrences(
            (&old, instant::unix_millis(before.start)),
            (&new, instant::unix_millis(after.start)),
            from,
            &dates,
        )
        .map_err(unexpandable)?,
        _ => None,
    };
    let moved = moved.unwrap_or_else(|| vec![None; rows.len()]);
    // Followed dates come first: one that names no occurrence gives way when it lands on the same day.
    let mut rows: Vec<_> = rows.into_iter().zip(moved).collect();
    rows.sort_by_key(|(_, date)| date.is_none());
    let mut taken = HashSet::new();
    let mut kept = Vec::new();
    for (row, date) in rows {
        let date = date.map_or(Ok(row.exception_date), |ms| column(Some(ms)))?;
        if taken.insert(date) {
            let mut row = row.into_active_model().reset_all();
            row.exception_date = Set(date);
            row.parent_event_id = Set(after.id.clone());
            kept.push(row);
        }
    }
    Ok(kept)
}

/// Gives the occurrence the edit was made on its new times; the other ones changed on their own keep theirs.
async fn move_along<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    moved: &MovedOccurrence,
    request: &EditRecurringRequest,
) -> Result<(), AppError> {
    let updates = &request.updates;
    let before = queries::detached_occurrence(db, &series.user_id, &series.id, &moved.event_id.0)
        .await?
        .ok_or(AppError::EventNotFound)?;
    refuse_changed(&before, request.expected_updated_at.as_deref())?;
    let start = parse_instant(&moved.start, "start")?;
    let end = parse_instant(&moved.end, "end")?;
    assert_ends_after_start(start, end)?;
    let mut row = before.clone().into_active_model();
    // The answer holds only the series, so an Undo names this one version for both.
    row.updated_at = Set(series.updated_at);
    row.start = Set(start);
    row.end = Set(end);
    if let Some(all_day) = updates.all_day {
        row.all_day = Set(all_day);
    }
    if let Some(timezone) = &updates.timezone {
        row.timezone = Set(timezone.clone());
    }
    let after = events::update(db, row).await?;
    move_reminders(db, &before, &after).await
}

/// Ends the stored rule the day before the split, when it is readable.
async fn split<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<(), AppError> {
    let (start, date) = (
        instant::unix_millis(series.start),
        instant::unix_millis(date),
    );
    if let Some(rule) = rules::split_rule(series.recurrence.as_deref(), start, date) {
        let mut row: calendar_event::ActiveModel = series.clone().into();
        row.recurrence = Set(Some(rule));
        events::update(db, row).await?;
    }
    Ok(())
}

/// The guests an edit stored, and the invitation to mail them once it is committed.
struct Guests {
    synced: participants::Synced,
    invitation: Option<request::Invitation>,
}

/// Stores the guests the edit sends, or those a child inherits from its series, in the edit's own transaction, so an event never loses them.
async fn store_guests<C: ConnectionTrait>(
    db: &C,
    user: &RouteUser,
    row: &calendar_event::Model,
    updates: &RecurringUpdates,
    source: Option<&Series>,
) -> Result<Option<Guests>, AppError> {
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
        (None, None) => return Ok(None),
    };
    let invitation = resolve_invitation_content(updates.invitation_content.as_ref())
        .filter(|_| updates.participants.is_some())
        .map(|content| invitation_event(row, content))
        .transpose()?;
    let synced = participants::sync(db, &row.id, &inputs, Some(user)).await?;
    Ok(Some(Guests { synced, invitation }))
}

/// The committed row with its calendar, category and guests, after mailing the ones the client named.
async fn respond(
    state: &AppState,
    row: calendar_event::Model,
    guests: Option<Guests>,
    targets: Targets,
) -> Result<Event, AppError> {
    let relations = Relations::held(&state.db, &row, targets.calendar, targets.category).await?;
    let mut event = event_dto(&row, &relations)?;
    let Some(Guests { synced, invitation }) = guests else {
        return Ok(event);
    };
    if let Some(invitation) = &invitation {
        let warnings =
            request::send_pending(state, &row.id, &synced, &event.calendar.name, invitation).await;
        event.warnings = (!warnings.is_empty()).then_some(warnings);
    }
    event.participants = Some(synced.participants);
    Ok(event)
}

async fn delete_occurrence<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
) -> Result<(), AppError> {
    let deleted = RecurrenceExceptionKind::Deleted;
    match queries::exception(db, &series.id, date).await? {
        Some(exception) if exception.r#type == deleted.as_str() => Ok(()),
        Some(exception) => queries::mark_exception_deleted(db, exception).await,
        None if has_occurrence(series, date)? => {
            queries::insert_exception(db, &series.id, date, deleted, None).await
        }
        None => Ok(()),
    }
    .map_err(Into::into)
}

/// The row an edit gave the occurrence of `date`, locked, and the exception that names it.
async fn detached<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
    id: &str,
) -> Result<Option<(recurrence_exception::Model, calendar_event::Model)>, AppError> {
    let exception = queries::exception(db, &series.id, date)
        .await?
        .filter(|row| row.modified_event_id.as_deref() == Some(id));
    let Some(exception) = exception else {
        return Ok(None);
    };
    let row = queries::detached_occurrence(db, &series.user_id, &series.id, id).await?;
    Ok(row.map(|row| (exception, row)))
}

async fn remove_detached<C: ConnectionTrait>(
    db: &C,
    exception: recurrence_exception::Model,
    row: calendar_event::Model,
) -> Result<(), AppError> {
    queries::delete_exception(db, exception).await?;
    let ids = vec![row.id];
    events::delete_reminders(db, ids.clone()).await?;
    events::delete_notification_logs(db, Some(&row.user_id), ids.clone()).await?;
    events::delete(db, &row.user_id, ids).await?;
    Ok(())
}

/// Takes back the edit that gave an occurrence a row of its own: the row goes with its exception, unless either was changed since.
async fn reattach<C: ConnectionTrait>(
    db: &C,
    series: &calendar_event::Model,
    date: PrimitiveDateTime,
    detached_id: &str,
    expected: Option<&str>,
) -> Result<(), AppError> {
    if let Some((exception, row)) = detached(db, series, date, detached_id).await?
        && exception.r#type == RecurrenceExceptionKind::Modified.as_str()
    {
        refuse_changed(&row, expected)?;
        return remove_detached(db, exception, row).await;
    }
    // The HTTP client sends an Undo again when its answer was lost.
    let is_back = queries::exception(db, &series.id, date).await?.is_none()
        && events::find(db, &series.user_id, detached_id)
            .await?
            .is_none()
        && matches!(has_occurrence(series, date), Ok(true));
    if is_back {
        Ok(())
    } else {
        Err(changed_again())
    }
}

const DELETED_ALL: (&str, RecurringDeleteAction) = (
    "Entire recurring series deleted successfully",
    RecurringDeleteAction::DeleteAll,
);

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
            let (transaction, current) = lock_unmoved_parent(state, &existing.row).await?;
            let done = if let Some(own) = &query.detached_event_id {
                let version = query.expected_updated_at.as_deref();
                reattach(&transaction, &current.row, date, own, version).await?;
                (
                    "Occurrence returned to its series",
                    RecurringDeleteAction::RestoreOccurrence,
                )
            } else {
                delete_occurrence(&transaction, &current.row, date).await?;
                (
                    "Single occurrence deleted successfully",
                    RecurringDeleteAction::DeleteOccurrence,
                )
            };
            transaction.commit().await?;
            done
        }
        RecurrenceScope::ThisAndFuture => {
            let date = column(occurrence_date(occurrence, "this_and_future", "delete")?)?;
            let (transaction, current) = lock_unmoved_parent(state, &existing.row).await?;
            let mut own_row = None;
            let is_there = if let Some(own) = &query.detached_event_id {
                let is_there = has_not_ended(&current.row, date)?;
                own_row = detached(&transaction, &current.row, date, own).await?;
                // Only a delete sent again after its answer was lost finds the row gone and the series ended.
                if own_row.is_none()
                    && (is_there || events::find(&transaction, &user.id, own).await?.is_some())
                {
                    return Err(just_changed());
                }
                is_there
            } else {
                has_occurrence(&current.row, date)?
            };
            if is_there && leaves_nothing(&transaction, &current.row, date).await? {
                transaction.rollback().await?;
                trash_id = single::delete(state, user, id).await?.trash_id;
                DELETED_ALL
            } else {
                if let Some((exception, row)) = own_row {
                    remove_detached(&transaction, exception, row).await?;
                }
                if is_there {
                    split(&transaction, &current.row, date).await?;
                }
                transaction.commit().await?;
                (
                    "Future occurrences deleted successfully",
                    RecurringDeleteAction::DeleteFuture,
                )
            }
        }
        RecurrenceScope::All => {
            trash_id = single::delete(state, user, id).await?.trash_id;
            DELETED_ALL
        }
    };
    Ok(RecurringDeleted {
        success: true,
        message: message.into(),
        deleted_event_id: id.to_owned().into(),
        action,
        trash_id,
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
            week_start: None,
        };
        assert_eq!(
            validated(&RecurrenceRuleInput::Rule(rule)),
            json!({"valid": false, "errors": ["Failed to parse recurrence rule"], "description": null})
        );
    }
}
