//! `EventService` writes: create, update, delete, bulk actions, sealing, single reads and ICS export.

use std::sync::LazyLock;

use regex_lite::Regex;
use sea_orm::{IntoActiveModel, Set, TransactionTrait};
use solace_api_types::events::{
    BulkEventAction, BulkEventRequest, BulkEventResult, CreateEventRequest, Event, EventDeleted,
    InvitationLookup, ParticipantInput, ParticipantRole, ParticipantStatus, RsvpStatus,
    SealEncryptionRequest, UpdateEventRequest,
};

use super::encryption::{
    BOUND_EVENT_CONTENT_VERSION, InvitationContentSource, clear_plaintext, require_bound_content,
    resolve_invitation_content, set_ciphertext,
};
use super::recurrence::{in_zone, zoned_rule};
use super::view::{self, Relations};
use super::{constraints, listing, queries, recurrence};
use super::{participants, rsvp, trash};
use crate::addresses::is_reserved_system_email;
use crate::auth::guard::RouteUser;
use crate::calendars::queries as calendars;
use crate::db::entities::{
    calendar, calendar_event, event_category, event_notification, user_settings,
};
use crate::email;
use crate::entity_metadata::{CALENDAR_COLORS, is_valid_calendar_color};
use crate::error::AppError;
use crate::http::zod::{js_trim, non_blank};
use crate::instant;
use crate::integrations::ics::export;
use crate::invitations::request;
use crate::notifications::calculator::{self, Occurrences};
use crate::notifications::job_payload::should_schedule_event_reminder;
use crate::recurring::queries::delete_series;
use crate::settings::queries as settings;
use crate::state::AppState;
use crate::telemetry::redact_pii;

/// A recurring instance id, `<seriesId>_<ISO instant>`; edits and deletes go to the series.
static INSTANCE_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"_\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}")
        .unwrap_or_else(|error| panic!("instance id pattern: {error}"))
});

pub fn series_id(id: &str) -> &str {
    match id.find('_') {
        Some(at) if INSTANCE_ID.is_match(id) => &id[..at],
        _ => id,
    }
}

fn target_not_found() -> AppError {
    AppError::field(
        "Target calendar not found or access denied",
        "targetCalendarId",
    )
}

/// The caller's own bulk target, refused when a subscription manages it, as create and update refuse it.
async fn writable_target(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    read_only: &str,
) -> Result<calendar::Model, AppError> {
    let target = calendars::find(&state.db, &user.id, id)
        .await?
        .ok_or_else(target_not_found)?;
    if is_writable(&target) {
        Ok(target)
    } else {
        Err(AppError::field(read_only, "targetCalendarId"))
    }
}

/// Writable calendars hold only ciphertext, so staged or legacy plaintext cannot be written, moved or copied into one.
pub fn refuse_plaintext<'a>(
    calendar: &calendar::Model,
    ciphertexts: impl IntoIterator<Item = Option<&'a str>>,
) -> Result<(), AppError> {
    if is_writable(calendar) && ciphertexts.into_iter().any(|c| non_blank(c).is_none()) {
        return Err(AppError::field(
            "Event encryption requires an active encryption session.",
            "encryptedContent",
        ));
    }
    Ok(())
}

pub fn refuse_synced(event: &calendar_event::Model, action: &str) -> Result<(), AppError> {
    if event.is_synced {
        return Err(AppError::validation(format!(
            "Cannot {action} synced events. Synced events are read-only."
        )));
    }
    Ok(())
}

/// Feed events are read-only, and so is an attendee's copy of an invitation that still stands.
pub fn assert_editable(
    user_id: &str,
    event: &calendar_event::Model,
    participants: &[(
        crate::db::entities::event_participant::Model,
        Option<crate::db::entities::user::Model>,
    )],
) -> Result<(), AppError> {
    refuse_synced(event, "edit")?;
    if attendee_copy(user_id, participants) && !event.is_cancelled {
        return Err(AppError::validation(
            "Imported invitation events are read-only for attendees.",
        ));
    }
    Ok(())
}

fn color_error() -> AppError {
    AppError::field(
        format!(
            "Color must be one of: {} or a valid hex color (e.g., #FF0000)",
            CALENDAR_COLORS.join(", ")
        ),
        "color",
    )
}

/// `isCalendarWritable`: owned and not managed by a subscription.
pub fn is_writable(calendar: &calendar::Model) -> bool {
    calendar.kind == "owned" && !calendar.is_sync_only
}

pub(crate) fn assert_writable(calendar: &calendar::Model, message: &str) -> Result<(), AppError> {
    if is_writable(calendar) {
        Ok(())
    } else {
        Err(AppError::field(message, "calendarId"))
    }
}

pub(crate) async fn own_calendar(
    state: &AppState,
    user: &RouteUser,
    id: &str,
) -> Result<calendar::Model, AppError> {
    calendars::find(&state.db, &user.id, id)
        .await?
        .ok_or_else(|| {
            AppError::field(
                "Invalid calendar or calendar does not belong to user",
                "calendarId",
            )
        })
}

pub(crate) async fn own_category(
    state: &AppState,
    user: &RouteUser,
    id: &str,
) -> Result<event_category::Model, AppError> {
    queries::active_category(&state.db, &user.id, id)
        .await?
        .ok_or_else(|| {
            AppError::field(
                "Invalid category or category does not belong to user",
                "categoryId",
            )
        })
}

fn assert_no_reserved_participants(
    participants: Option<&[ParticipantInput]>,
) -> Result<(), AppError> {
    if participants
        .into_iter()
        .flatten()
        .any(|participant| is_reserved_system_email(&participant.email, None))
    {
        return Err(AppError::field(
            "Cannot invite system or administrative email addresses",
            "participants",
        ));
    }
    Ok(())
}

/// Any rule problem answers the same message, as the TypeScript catch-all did.
pub fn assert_recurrence(rule: &str) -> Result<(), AppError> {
    if !recurrence::is_valid(rule) {
        tracing::error!("Recurrence validation error");
        return Err(AppError::field(
            "Invalid recurrence rule format",
            "recurrence",
        ));
    }
    Ok(())
}

pub fn parse_instant(text: &str, field: &str) -> Result<time::PrimitiveDateTime, AppError> {
    instant::parse_js_date(text)
        .and_then(instant::from_unix_millis)
        .ok_or_else(|| {
            AppError::field(
                format!("Invalid {field} date format. Use ISO 8601 format"),
                field,
            )
        })
}

fn checked_reminder(minutes: Option<i32>) -> Result<Option<i32>, AppError> {
    constraints::validate_reminder_minutes(minutes.map(f64::from))?;
    Ok(minutes)
}

/// The keyed id a client gives an event it imported from a file, instead of an invitation's own UID.
static IMPORTED_FILE_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[A-Za-z0-9_-]{43}$")
        .unwrap_or_else(|error| panic!("imported file id pattern: {error}"))
});

/// A mailed invitation's copy held by the caller as an attendee; deleting one declines or removes it instead of trashing it.
pub fn is_attendee_invitation(
    user_id: &str,
    event: &calendar_event::Model,
    participants: &[(
        crate::db::entities::event_participant::Model,
        Option<crate::db::entities::user::Model>,
    )],
) -> bool {
    non_blank(event.external_id.as_deref()).is_some_and(|id| !IMPORTED_FILE_ID.is_match(id))
        && attendee_copy(user_id, participants)
}

/// `isAttendeeCopyForUser`: the caller is on the event as an attendee.
fn attendee_copy(
    user_id: &str,
    participants: &[(
        crate::db::entities::event_participant::Model,
        Option<crate::db::entities::user::Model>,
    )],
) -> bool {
    participants
        .iter()
        .find(|(row, _)| row.user_id.as_deref() == Some(user_id))
        .is_some_and(|(row, _)| row.role == "attendee")
}

/// A reminder's ciphertexts under the notification key, kept when its schedule is rebuilt.
#[derive(Default)]
pub struct Sealed {
    pub title: Option<String>,
    pub lead: Option<String>,
}

/// When the event next starts after `now`; a series goes on after its first occurrence.
pub async fn next_start<C: sea_orm::ConnectionTrait>(
    db: &C,
    event: &calendar_event::Model,
    now: time::PrimitiveDateTime,
) -> Result<Option<time::PrimitiveDateTime>, sea_orm::DbErr> {
    let exceptions = match &event.recurrence {
        Some(_) => queries::exceptions(db, vec![event.id.clone()]).await?,
        None => Vec::new(),
    };
    let dates = exceptions.into_iter().map(|row| row.exception_date);
    let occurrences = Occurrences::new(event.start, event.recurrence.as_deref(), dates);
    let next = occurrences.first_from(instant::unix_millis(now) + 1);
    Ok(next.and_then(instant::from_unix_millis))
}

/// Returns false when the event already started, or a series is over.
pub async fn insert_reminder<C: sea_orm::ConnectionTrait>(
    db: &C,
    event: &calendar_event::Model,
    minutes_before: i32,
    sealed: Sealed,
    notification_type: &str,
) -> Result<bool, AppError> {
    let now = instant::now();
    let Some(start) = next_start(db, event, now).await? else {
        return Ok(false);
    };
    let schedule = calculator::schedule_upcoming_reminder(
        instant::unix_millis(start),
        f64::from(minutes_before),
        Some(&event.timezone),
        instant::unix_millis(now),
    )
    .map_err(AppError::internal)?;
    let Some(schedule) = schedule else {
        return Ok(false);
    };
    let notification_time = instant::from_unix_millis(schedule.notification_time_ms)
        .ok_or_else(|| AppError::internal("reminder time out of range"))?;
    queries::insert_reminder(
        db,
        event_notification::ActiveModel {
            event_id: Set(event.id.clone()),
            notification_type: Set(notification_type.to_owned()),
            minutes_before: Set(minutes_before),
            notification_time: Set(notification_time),
            notification_date_local: Set(schedule.notification_date_local),
            notification_timezone: Set(schedule.notification_timezone),
            is_enabled: Set(true),
            is_sent: Set(false),
            encrypted_display_title: Set(sealed.title),
            encrypted_lead: Set(sealed.lead),
            // The schedule is after this instant, which chk_notification_time_future requires of created_at.
            created_at: Set(now),
            updated_at: Set(now),
            ..Default::default()
        },
    )
    .await?;
    Ok(true)
}

/// Gives an event the reminders another one has; their sealed title and lead open only under that one's id, so a client seals these anew.
pub async fn copy_reminders<C: sea_orm::ConnectionTrait>(
    db: &C,
    from: &str,
    to: &calendar_event::Model,
) -> Result<(), AppError> {
    for row in queries::reminders(db, from).await? {
        if row.is_enabled {
            insert_reminder(
                db,
                to,
                row.minutes_before,
                Sealed::default(),
                &row.notification_type,
            )
            .await?;
        }
    }
    Ok(())
}

fn schedules_reminders(settings: Option<&user_settings::Model>) -> bool {
    should_schedule_event_reminder(
        settings.map(|s| s.email_notifications),
        settings.map(|s| s.push_notifications),
    )
}

/// `getById`: an instance id falls back to its series, which carries its exceptions so that a client can tell which occurrence a row of its own stands for.
pub async fn get(state: &AppState, user: &RouteUser, id: &str) -> Result<Event, AppError> {
    let mut found = queries::find(&state.db, &user.id, id).await?;
    if found.is_none() && id.contains('_') {
        let parent = id.split('_').next().unwrap_or_default();
        found = queries::find(&state.db, &user.id, parent).await?;
    }
    let found = found.ok_or(AppError::EventNotFound)?;
    let repeats = found.recurrence.is_some();
    let relations = Relations::load(&state.db, &[&found], repeats).await?;
    let mut event = view::with_participants(&found, &relations)?;
    event.recurrence_exceptions = repeats.then(|| listing::exceptions_of(&relations, &found.id));
    Ok(event)
}

/// `getInvitationByExternalId`: the local copy of a mailed invitation, outside subscriptions.
pub async fn invitation_by_external_id(
    state: &AppState,
    user: &RouteUser,
    external_id: &str,
) -> Result<InvitationLookup, AppError> {
    let external_id = js_trim(external_id);
    if external_id.is_empty() {
        return Err(AppError::field(
            "External event id is required",
            "externalId",
        ));
    }
    let event = match queries::by_external_id(&state.db, &user.id, external_id).await? {
        Some(found) => Some(view::one(&state.db, &found).await?),
        None => None,
    };
    Ok(InvitationLookup { event })
}

pub async fn create(
    state: &AppState,
    user: &RouteUser,
    request: CreateEventRequest,
) -> Result<Event, AppError> {
    if request.start.is_empty() {
        return Err(AppError::field("Start date is required", "start"));
    }
    if request.end.is_empty() {
        return Err(AppError::field("End date is required", "end"));
    }
    let start = parse_instant(&request.start, "start")?;
    let end = parse_instant(&request.end, "end")?;
    if start >= end {
        return Err(AppError::field("End time must be after start time", "end"));
    }
    if let Some(color) = request.color.as_deref().filter(|c| !c.is_empty())
        && !is_valid_calendar_color(color)
    {
        return Err(color_error());
    }
    assert_no_reserved_participants(request.participants.as_deref())?;
    if let Some(rule) = request.recurrence.as_deref().filter(|r| !r.is_empty()) {
        assert_recurrence(rule)?;
    }
    // Encrypted colour and category live only in the ciphertext.
    let sealed = request.attributes_encrypted == Some(true);
    let category_id = request
        .category_id
        .as_ref()
        .map(|id| id.0.clone())
        .filter(|id| !sealed && !id.is_empty());
    let category = match &category_id {
        Some(id) => Some(own_category(state, user, id).await?),
        None => None,
    };
    if request.calendar_id.0.is_empty() {
        return Err(AppError::field("Calendar ID is required", "calendarId"));
    }
    let calendar = own_calendar(state, user, &request.calendar_id.0).await?;
    assert_writable(
        &calendar,
        "Cannot create events in a read-only calendar. This calendar is managed by a subscription or public feed.",
    )?;
    let reminder = checked_reminder(request.reminder.flatten())?;
    let settings = settings::find(&state.db, &user.id).await?;
    let timezone = instant::resolve_timezone(
        request
            .timezone
            .as_deref()
            .or(settings.as_ref().map(|s| s.timezone.as_str())),
    );
    if non_blank(Some(&request.encrypted_content)).is_none() {
        return Err(AppError::field(
            "Event encryption requires an active encryption session.",
            "encryptedContent",
        ));
    }
    require_bound_content(
        Some(&request.encrypted_content),
        request.encryption_key_version,
    )?;
    let uid = format!("{}@solace-calendar.local", uuid::Uuid::new_v4());
    let mut row = calendar_event::ActiveModel {
        start: Set(start),
        end: Set(end),
        timezone: Set(timezone.clone()),
        all_day: Set(request.all_day.unwrap_or(false)),
        encrypted_content: Set(Some(request.encrypted_content.clone())),
        color: Set(request.color.clone().filter(|c| !sealed && !c.is_empty())),
        calendar_id: Set(request.calendar_id.0.clone()),
        category_id: Set(category_id),
        reminder: Set(reminder),
        recurrence: Set(request
            .recurrence
            .clone()
            .filter(|r| !r.is_empty())
            .map(|rule| in_zone(rule, &timezone))),
        user_id: Set(user.id.clone()),
        external_id: Set(Some(uid.clone())),
        stalwart_event_id: Set(None),
        stalwart_uid: Set(Some(uid)),
        stalwart_synced_at: Set(None),
        ..Default::default()
    };
    clear_plaintext(&mut row);
    row.encryption_key_version = Set(request
        .encryption_key_version
        .unwrap_or(BOUND_EVENT_CONTENT_VERSION));
    row.id = Set(request.id.0.clone());
    // One transaction, so a create that fails leaves no event for its retry under the same id to collide with.
    let transaction = state.db.begin().await?;
    let event = queries::insert(&transaction, row).await?;
    let synced = participants::sync(
        &transaction,
        &event.id,
        request.participants.as_deref().unwrap_or_default(),
        Some(user),
    )
    .await?;
    let invitation = resolve_invitation_content(request.invitation_content.as_ref())
        .map(|content| invitation_event(&event, content))
        .transpose()?;
    let mut reminder_warning = None;
    if let Some(minutes) = reminder.filter(|m| *m > 0)
        && schedules_reminders(settings.as_ref())
    {
        // A savepoint, so a reminder that cannot be stored costs a warning and not the event.
        let savepoint = transaction.begin().await?;
        let inserted =
            insert_reminder(&savepoint, &event, minutes, Sealed::default(), "email").await;
        match inserted {
            Ok(_) => savepoint.commit().await?,
            Err(error) => {
                savepoint.rollback().await?;
                tracing::error!(error = %redact_pii(&error.to_string()), "Failed to create notifications");
                reminder_warning = Some(email::reminder_schedule_warning(
                    email::ReminderContext::Create,
                ));
            }
        }
    }
    transaction.commit().await?;
    // Mail goes out only once the participant rows are committed.
    let mut warnings = match &invitation {
        Some(invitation) => {
            request::send_pending(state, &event.id, &synced, &calendar.name, invitation).await
        }
        None => Vec::new(),
    };
    warnings.extend(reminder_warning);
    let relations = Relations::held(&state.db, &event, calendar, category).await?;
    let mut created = view::event_dto(&event, &relations)?;
    created.participants = Some(synced.participants);
    created.warnings = (!warnings.is_empty()).then_some(warnings);
    Ok(created)
}

/// The REQUEST a new invitee is mailed: the stored event with the invitation's plaintext.
pub fn invitation_event(
    event: &calendar_event::Model,
    content: InvitationContentSource,
) -> Result<request::Invitation, AppError> {
    let event = export::to_build_event(&export::ExportEvent {
        title: &content.title,
        description: content.description.as_deref(),
        location: content.location.as_deref(),
        ..export_event(event, &[])
    })
    .map_err(AppError::internal)?;
    Ok(request::Invitation {
        event,
        invitees: content.invitees,
    })
}

pub async fn update(
    state: &AppState,
    user: &RouteUser,
    requested: &str,
    request: UpdateEventRequest,
) -> Result<Event, AppError> {
    let id = series_id(requested).to_owned();
    let existing = queries::find(&state.db, &user.id, &id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    let existing_participants =
        queries::participants_with_users(&state.db, std::slice::from_ref(&existing.id)).await?;
    assert_editable(&user.id, &existing, &existing_participants)?;
    require_bound_content(
        request.encrypted_content.as_deref(),
        request.encryption_key_version,
    )?;
    let start = request
        .start
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| parse_instant(s, "start"))
        .transpose()?;
    let end = request
        .end
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| parse_instant(s, "end"))
        .transpose()?;
    let final_start = start.unwrap_or(existing.start);
    let final_end = end.unwrap_or(existing.end);
    if final_start >= final_end {
        return Err(AppError::field("End time must be after start time", "end"));
    }
    let reminder_value = checked_reminder(request.reminder.flatten())?;
    if let Some(color) = request.color.as_deref().filter(|c| !c.is_empty())
        && !is_valid_calendar_color(color)
    {
        return Err(color_error());
    }
    let target = match &request.calendar_id {
        Some(calendar_id) => {
            let target = own_calendar(state, user, &calendar_id.0).await?;
            assert_writable(&target, "Cannot move events to a read-only calendar.")?;
            Some(target)
        }
        None => None,
    };
    // New ciphertext that carries colour and category replaces their plaintext copies.
    let sealed = request.attributes_encrypted == Some(true)
        && non_blank(request.encrypted_content.as_deref()).is_some();
    let category = match request
        .category_id
        .as_deref()
        .filter(|id| !sealed && !id.is_empty())
    {
        Some(id) => Some(own_category(state, user, id).await?),
        None => None,
    };
    let final_calendar = match target {
        Some(target) => target,
        None => own_calendar(state, user, &existing.calendar_id).await?,
    };
    let settings = settings::find(&state.db, &user.id).await?;
    let timezone = match &request.timezone {
        Some(zone) => instant::resolve_timezone(
            Some(zone.as_str()).or(settings.as_ref().map(|s| s.timezone.as_str())),
        ),
        None => existing.timezone.clone(),
    };
    let ciphertext = request
        .encrypted_content
        .as_deref()
        .or(existing.encrypted_content.as_deref());
    refuse_plaintext(&final_calendar, [ciphertext])?;
    let has_encrypted = non_blank(ciphertext).is_some();
    let final_reminder = match request.reminder {
        Some(_) => reminder_value,
        None => existing.reminder,
    };
    let seen = existing.updated_at;
    let moves = existing.calendar_id != final_calendar.id;
    // A series that gets another zone takes its rule along, whether or not the edit names one.
    let rezoned = (existing.timezone != timezone).then(|| existing.recurrence.clone());
    let was = existing.timezone.clone();
    let mut row = existing.into_active_model();
    if has_encrypted {
        clear_plaintext(&mut row);
    }
    if let Some(start) = start {
        row.start = Set(start);
    }
    if let Some(end) = end {
        row.end = Set(end);
    }
    if let Some(all_day) = request.all_day {
        row.all_day = Set(all_day);
    }
    if request.timezone.is_some() {
        row.timezone = Set(timezone.clone());
    }
    if sealed {
        row.color = Set(None);
        row.category_id = Set(None);
    } else {
        if let Some(color) = &request.color {
            row.color = Set(Some(color.clone()).filter(|c| !c.is_empty()));
        }
        if let Some(category_id) = &request.category_id {
            row.category_id = Set(Some(category_id.clone()).filter(|c| !c.is_empty()));
        }
    }
    if let Some(calendar_id) = &request.calendar_id {
        row.calendar_id = Set(calendar_id.0.clone());
    }
    assert_no_reserved_participants(request.participants.as_deref())?;
    if request.reminder.is_some() {
        row.reminder = Set(reminder_value);
    }
    if let Some(Some(rule)) = request.recurrence.as_ref()
        && !rule.is_empty()
    {
        assert_recurrence(rule)?;
    }
    if let Some(recurrence) = request.recurrence.clone().or(rezoned) {
        let start = instant::unix_millis(final_start);
        row.recurrence = Set(recurrence
            .filter(|r| !r.is_empty())
            .map(|rule| zoned_rule(rule, &was, start, &timezone)));
    }
    if let Some(content) = &request.encrypted_content {
        set_ciphertext(&mut row, content.clone(), request.encryption_key_version);
    }
    row.updated_at = Set(instant::now());
    // One transaction, so the reminders and guests are always those of the event as it was last saved.
    let transaction = state.db.begin().await?;
    if moves {
        calendars::lock_owner(&transaction, &user.id).await?;
        let series = vec![id.clone()];
        queries::move_occurrences(&transaction, &user.id, series, &final_calendar.id).await?;
    }
    let updated = queries::update_if_unchanged(&transaction, row, &id, seen)
        .await?
        .ok_or_else(|| {
            AppError::Conflict(
                "Event was modified by another process. Please refresh and try again.".into(),
            )
        })?;
    let synced = match &request.participants {
        Some(given) => {
            Some(participants::sync(&transaction, &updated.id, given, Some(user)).await?)
        }
        None => None,
    };
    let invitation = resolve_invitation_content(request.invitation_content.as_ref())
        .map(|content| invitation_event(&updated, content))
        .transpose()?;
    let mut reminder_warning = None;
    if start.is_some()
        || end.is_some()
        || request.reminder.is_some()
        || request.recurrence.is_some()
    {
        // A savepoint, so reminders that cannot be stored cost a warning and not the edit.
        let savepoint = transaction.begin().await?;
        let rescheduled = reschedule_reminders(
            &savepoint,
            &updated,
            request.reminder.is_some().then(|| {
                final_reminder.filter(|m| *m > 0 && schedules_reminders(settings.as_ref()))
            }),
        )
        .await;
        match rescheduled {
            Ok(()) => savepoint.commit().await?,
            Err(error) => {
                savepoint.rollback().await?;
                tracing::error!(error = %redact_pii(&error.to_string()), "Failed to update notifications");
                reminder_warning = Some(email::reminder_schedule_warning(
                    email::ReminderContext::Update,
                ));
            }
        }
    }
    transaction.commit().await?;
    // Mail goes out only once the participant rows are committed.
    let mut warnings = match (&synced, &invitation) {
        (Some(synced), Some(invitation)) => {
            request::send_pending(state, &updated.id, synced, &final_calendar.name, invitation)
                .await
        }
        _ => Vec::new(),
    };
    warnings.extend(reminder_warning);
    let relations = Relations::held(&state.db, &updated, final_calendar, category).await?;
    let mut event = view::event_dto(&updated, &relations)?;
    // Participants the edit did not send are the rows read for the attendee check.
    event.participants = Some(match synced {
        Some(synced) => participants::sort(synced.participants),
        None => participants::map_and_sort(&existing_participants),
    });
    event.warnings = (!warnings.is_empty()).then_some(warnings);
    Ok(event)
}

/// Rebuilds the event's reminders after its times changed, or as the one `chosen` when the edit sets it, keeping the encrypted title and leads.
pub async fn reschedule_reminders<C: sea_orm::ConnectionTrait>(
    db: &C,
    event: &calendar_event::Model,
    chosen: Option<Option<i32>>,
) -> Result<(), AppError> {
    // Moving the event back, as Undo does, needs its reminders again.
    if chosen.is_none() && next_start(db, event, instant::now()).await?.is_none() {
        return queries::mark_reminders_sent(db, &event.id)
            .await
            .map_err(Into::into);
    }
    let existing = queries::reminders(db, &event.id).await?;
    let preserved = existing
        .iter()
        .find_map(|n| n.encrypted_display_title.clone());
    let lead_for = |minutes: i32| {
        existing
            .iter()
            .find(|n| n.minutes_before == minutes)
            .and_then(|n| n.encrypted_lead.clone())
    };
    let configs: Vec<(String, i32, bool, Sealed)> = match chosen {
        Some(None) => Vec::new(),
        Some(Some(minutes)) => {
            let sealed = Sealed {
                title: preserved,
                lead: lead_for(minutes),
            };
            vec![("email".into(), minutes, true, sealed)]
        }
        None => existing
            .iter()
            .map(|n| {
                let sealed = Sealed {
                    title: n
                        .encrypted_display_title
                        .clone()
                        .or_else(|| preserved.clone()),
                    lead: n.encrypted_lead.clone(),
                };
                (
                    n.notification_type.clone(),
                    n.minutes_before,
                    n.is_enabled,
                    sealed,
                )
            })
            .collect(),
    };
    queries::delete_reminders(db, vec![event.id.clone()]).await?;
    for (kind, minutes, enabled, sealed) in configs {
        if enabled {
            insert_reminder(db, event, minutes, sealed, &kind).await?;
        }
    }
    Ok(())
}

pub async fn delete(
    state: &AppState,
    user: &RouteUser,
    requested: &str,
) -> Result<EventDeleted, AppError> {
    let id = series_id(requested).to_owned();
    let existing = queries::find(&state.db, &user.id, &id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    refuse_synced(&existing, "delete")?;
    let participants =
        queries::participants_with_users(&state.db, std::slice::from_ref(&existing.id)).await?;
    let attendee_invitation = is_attendee_invitation(&user.id, &existing, &participants);
    if attendee_invitation && !existing.is_cancelled {
        rsvp::respond(state, user, &id, RsvpStatus::Declined, false).await?;
        return Ok(EventDeleted {
            success: true,
            message: "Invitation declined and removed from your calendar".into(),
            deleted_event_id: id.into(),
            trash_id: None,
        });
    }
    let transaction = state.db.begin().await?;
    let trash_id = if attendee_invitation {
        calendars::lock_owner(&transaction, &user.id).await?;
        queries::lock(&transaction, &user.id, &id).await?;
        queries::delete_notification_logs(&transaction, Some(&user.id), vec![id.clone()]).await?;
        delete_series(&transaction, &user.id, &id).await?;
        None
    } else {
        trash::trash_events(&transaction, &user.id, std::slice::from_ref(&id))
            .await?
            .into_iter()
            .next()
    };
    transaction.commit().await?;
    let message = if attendee_invitation {
        "Cancelled event removed from your calendar"
    } else {
        "Event deleted successfully"
    };
    Ok(EventDeleted {
        success: true,
        message: message.into(),
        deleted_event_id: id.into(),
        trash_id: trash_id.map(Into::into),
    })
}

pub async fn bulk(
    state: &AppState,
    user: &RouteUser,
    request: BulkEventRequest,
) -> Result<BulkEventResult, AppError> {
    if request.event_ids.is_empty() {
        return Err(AppError::field("Event IDs array is required", "eventIds"));
    }
    let ids: Vec<String> = request.event_ids.iter().map(|id| id.0.clone()).collect();
    let events = queries::find_many(&state.db, &user.id, ids.clone()).await?;
    if events.len() != ids.len() {
        return Err(AppError::field(
            "Some events not found or access denied",
            "eventIds",
        ));
    }
    // Counts, not titles: an error message must not carry user content.
    let synced = events.iter().filter(|e| e.is_synced).count();
    if synced > 0 {
        return Err(AppError::validation(format!(
            "Cannot modify synced events. Synced events are read-only ({synced} selected)."
        )));
    }
    let mut relations =
        Relations::load(&state.db, &events.iter().collect::<Vec<_>>(), false).await?;
    let attendee = |event: &calendar_event::Model| {
        attendee_copy(&user.id, relations.participants_of(&event.id))
    };
    let read_only = events
        .iter()
        .filter(|e| attendee(e) && !e.is_cancelled)
        .count();
    if read_only > 0 && request.action != BulkEventAction::Delete {
        return Err(AppError::validation(format!(
            "Imported invitation events are read-only for attendees ({read_only} selected)."
        )));
    }
    match request.action {
        BulkEventAction::Move => {
            let Some(target_id) = request
                .target_calendar_id
                .as_ref()
                .filter(|id| !id.0.is_empty())
            else {
                return Err(AppError::field(
                    "Target calendar ID is required for move operation",
                    "targetCalendarId",
                ));
            };
            let target = writable_target(
                state,
                user,
                &target_id.0,
                "Cannot move events to a read-only calendar.",
            )
            .await?;
            refuse_plaintext(
                &target,
                events.iter().map(|e| e.encrypted_content.as_deref()),
            )?;
            let transaction = state.db.begin().await?;
            calendars::lock_owner(&transaction, &user.id).await?;
            let moved =
                queries::move_to_calendar(&transaction, &user.id, ids, &target.id, instant::now())
                    .await?;
            transaction.commit().await?;
            Ok(BulkEventResult {
                success: true,
                message: format!("Successfully moved {moved} events"),
                events_processed: i64::try_from(moved).unwrap_or(i64::MAX),
                action: request.action,
                created_events: None,
            })
        }
        BulkEventAction::Delete => {
            let invitation = |e: &calendar_event::Model| {
                is_attendee_invitation(&user.id, e, relations.participants_of(&e.id))
            };
            let mut declined: u64 = 0;
            for event in events.iter().filter(|e| invitation(e) && !e.is_cancelled) {
                rsvp::respond(state, user, &event.id, RsvpStatus::Declined, true).await?;
                declined += 1;
            }
            let (cancelled, trashable): (Vec<&calendar_event::Model>, Vec<_>) = events
                .iter()
                .filter(|e| !invitation(e) || e.is_cancelled)
                .partition(|e| invitation(e));
            let ids = |rows: Vec<&calendar_event::Model>| -> Vec<String> {
                rows.into_iter().map(|e| e.id.clone()).collect()
            };
            let (cancelled, trashable) = (ids(cancelled), ids(trashable));
            let mut deleted = declined + trashable.len() as u64;
            if !cancelled.is_empty() || !trashable.is_empty() {
                let transaction = state.db.begin().await?;
                trash::trash_events(&transaction, &user.id, &trashable).await?;
                queries::delete_reminders(&transaction, cancelled.clone()).await?;
                queries::delete_notification_logs(&transaction, None, cancelled.clone()).await?;
                deleted += queries::delete(&transaction, &user.id, cancelled).await?;
                transaction.commit().await?;
            }
            Ok(BulkEventResult {
                success: true,
                message: format!("Successfully deleted {deleted} events"),
                events_processed: i64::try_from(deleted).unwrap_or(i64::MAX),
                action: request.action,
                created_events: None,
            })
        }
        BulkEventAction::Duplicate => {
            let target = request
                .target_calendar_id
                .as_ref()
                .map(|id| id.0.as_str())
                .filter(|id| !id.is_empty());
            // Copies land only in the caller's own calendars; TypeScript wrote into any id and returned its share token.
            if let Some(id) = target {
                let target = writable_target(
                    state,
                    user,
                    id,
                    "Cannot copy events to a read-only calendar.",
                )
                .await?;
                refuse_plaintext(
                    &target,
                    events.iter().map(|e| e.encrypted_content.as_deref()),
                )?;
                relations.calendars.insert(target.id.clone(), target);
            }
            duplicate(state, user, &events, &relations, target).await
        }
    }
}

async fn duplicate(
    state: &AppState,
    user: &RouteUser,
    events: &[calendar_event::Model],
    relations: &Relations,
    target_calendar_id: Option<&str>,
) -> Result<BulkEventResult, AppError> {
    // Sealed content opens only under its own row id, or is unbound content that is never written again, so a copy needs new ciphertext from the client.
    if events
        .iter()
        .any(|event| non_blank(event.encrypted_content.as_deref()).is_some())
    {
        return Err(AppError::validation("Duplicate this event in the app."));
    }
    let settings = settings::find(&state.db, &user.id).await?;
    let mut created = Vec::new();
    for event in events {
        let title = if event.encryption_state == "encrypted" {
            event.title.clone()
        } else {
            format!("{} (Copy)", event.title)
        };
        let copy = queries::insert(
            &state.db,
            calendar_event::ActiveModel {
                title: Set(title),
                description: Set(event.description.clone()),
                encrypted_content: Set(event.encrypted_content.clone()),
                encryption_state: Set(event.encryption_state.clone()),
                encryption_key_version: Set(event.encryption_key_version),
                start: Set(event.start),
                end: Set(event.end),
                all_day: Set(event.all_day),
                location: Set(event.location.clone()),
                color: Set(event.color.clone()),
                is_private: Set(event.is_private),
                reminder: Set(event.reminder),
                recurrence: Set(None),
                calendar_id: Set(
                    target_calendar_id.map_or_else(|| event.calendar_id.clone(), str::to_owned)
                ),
                category_id: Set(event.category_id.clone()),
                user_id: Set(user.id.clone()),
                ..Default::default()
            },
        )
        .await?;
        let attendees: Vec<ParticipantInput> = relations
            .participants_of(&event.id)
            .iter()
            .filter(|(row, _)| row.role != "organizer")
            .map(|(row, owner)| ParticipantInput {
                email: row.email.clone(),
                display_name: row
                    .display_name
                    .clone()
                    .or_else(|| owner.as_ref().map(|u| u.name.clone())),
                role: Some(ParticipantRole::Attendee),
                status: ParticipantStatus::parse(&row.status),
            })
            .collect();
        let synced = participants::sync(&state.db, &copy.id, &attendees, Some(user)).await?;
        if let Some(minutes) = event.reminder.filter(|m| *m > 0)
            && schedules_reminders(settings.as_ref())
            && let Err(error) =
                insert_reminder(&state.db, &copy, minutes, Sealed::default(), "email").await
        {
            tracing::error!(error = %redact_pii(&error.to_string()), "Failed to create notifications for a duplicated event");
        }
        let mut dto = view::event_dto(&copy, relations)?;
        dto.participants = Some(synced.participants);
        created.push(dto);
    }
    Ok(BulkEventResult {
        success: true,
        message: format!("Successfully duplicated {} events", created.len()),
        events_processed: i64::try_from(created.len()).unwrap_or(i64::MAX),
        action: BulkEventAction::Duplicate,
        created_events: Some(created),
    })
}

/// Stores ciphertext for an imported invitation without touching its schedule.
pub async fn seal(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: SealEncryptionRequest,
) -> Result<Event, AppError> {
    if non_blank(Some(&request.encrypted_content)).is_none() {
        return Err(AppError::field(
            "Encrypted content payload is required.",
            "encryptedContent",
        ));
    }
    require_bound_content(
        Some(&request.encrypted_content),
        request.encryption_key_version,
    )?;
    let existing = queries::find(&state.db, &user.id, id)
        .await?
        .ok_or(AppError::EventNotFound)?;
    if existing.is_synced {
        return Err(AppError::validation(
            "Cannot seal encryption for synced subscription events.",
        ));
    }
    if existing.encryption_state == "encrypted" {
        let Some(expected) = request.expected_encrypted_content.clone() else {
            return view::one(&state.db, &existing).await;
        };
        return reseal(state, user, id, &expected, request).await;
    }
    let mut row = existing.into_active_model();
    clear_plaintext(&mut row);
    set_ciphertext(
        &mut row,
        request.encrypted_content,
        request.encryption_key_version,
    );
    let updated = queries::update(&state.db, row).await?;
    view::one(&state.db, &updated).await
}

/// Moves a sealed event's colour and category into new ciphertext, over the ciphertext the client read so a newer edit is never lost.
async fn reseal(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    expected: &str,
    request: SealEncryptionRequest,
) -> Result<Event, AppError> {
    let row = calendar_event::ActiveModel {
        encrypted_content: Set(Some(request.encrypted_content)),
        color: Set(None),
        category_id: Set(None),
        blind_index_tokens: Set(None),
        encryption_key_version: Set(request
            .encryption_key_version
            .unwrap_or(BOUND_EVENT_CONTENT_VERSION)),
        updated_at: Set(instant::now()),
        ..Default::default()
    };
    let updated = queries::reseal_if_unchanged(&state.db, &user.id, id, expected, row)
        .await?
        .ok_or_else(|| {
            AppError::Conflict("The event changed on another device. Try again.".into())
        })?;
    view::one(&state.db, &updated).await
}

/// A stored row as the ICS export reads it.
pub fn export_event<'a>(
    event: &'a calendar_event::Model,
    participants: &'a [export::ExportParticipant<'a>],
) -> export::ExportEvent<'a> {
    export::ExportEvent {
        id: &event.id,
        external_id: event.external_id.as_deref(),
        title: &event.title,
        description: event.description.as_deref(),
        start: event.start,
        end: event.end,
        all_day: event.all_day,
        timezone: Some(&event.timezone),
        location: event.location.as_deref(),
        recurrence: event.recurrence.as_deref(),
        created_at: event.created_at,
        updated_at: event.updated_at,
        participants,
    }
}
