//! `MailCalendarIngestionService` and `lib/mail-invitation-calendar.ts`: mailed ICS becomes the attendee's copy, staged until answered.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use sea_orm::{ConnectionTrait, DatabaseTransaction, Set, TransactionSession, TransactionTrait};
use serde::Deserialize;
use serde_json::{Map, Value};
use solace_api_types::events::{
    ImportInvitationRequest, InvitationDeclined, InvitationEncryptionEntry, InvitationImportStatus,
    InvitationImportSummary, ParticipantInput, ParticipantStatus, RecurrenceExceptionKind,
    RsvpStatus,
};

use super::queries;
use super::rsvp_reply::{self, Reply};
use crate::auth::guard::RouteUser;
use crate::calendars::queries as calendars;
use crate::db::entities::{calendar, calendar_event, event_participant, user_settings};
use crate::entity_metadata::is_mail_invitation_staging_calendar;
use crate::error::AppError;
use crate::events::encryption::{BOUND_EVENT_CONTENT_VERSION, require_bound_content};
use crate::events::{participants, queries as events, rsvp};
use crate::http::schemas::is_client_entity_id;
use crate::http::zod::js_trim;
use crate::instant;
use crate::integrations::ics::parse::{self, ParsedEvent};
use crate::integrations::ics::{ParticipantRole, RecurrenceRule, array_index, normalize_email};
use crate::recurring::queries as recurring;
use crate::settings::queries as settings;
use crate::state::AppState;
use crate::subscriptions::service::{
    self as subscriptions, link_series, participant_inputs, rows_by_uid, stored_participants,
};

const MAX_ICS_CONTENT_BYTES: usize = 1_048_576;
const MAX_ICS_EVENTS_PER_FILE: usize = 100;
const CALENDAR_MIME_TYPES: [&str; 5] = [
    "text/calendar",
    "text/x-vcalendar",
    "application/ics",
    "application/ical",
    "application/x-ical",
];

/// `resolveAcceptedInvitationTargetCalendar`: the requested, then the settings' default, then the first writable calendar.
pub async fn resolve_accepted_invitation_target_calendar<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    calendar_id: Option<&str>,
    settings: Option<&user_settings::Model>,
) -> Result<Option<calendar::Model>, sea_orm::DbErr> {
    let default_id = settings.and_then(|settings| settings.default_calendar_id.as_deref());
    for id in [calendar_id, default_id].into_iter().flatten() {
        if !id.is_empty()
            && let Some(calendar) = queries::writable_calendar(db, user_id, id).await?
        {
            return Ok(Some(calendar));
        }
    }
    queries::first_writable_calendar(db, user_id).await
}

/// `resolveInvitationStagingCalendar`: the hidden Invitations calendar, created on first use and only once.
pub async fn resolve_invitation_staging_calendar<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    user_id: &str,
) -> Result<calendar::Model, sea_orm::DbErr> {
    if let Some(existing) = queries::staging_calendar(db, user_id).await? {
        return Ok(existing);
    }
    let staging = calendar::ActiveModel {
        name: Set(crate::entity_metadata::MAIL_INVITATION_STAGING_CALENDAR_NAME.into()),
        color: Set("#78716c".into()),
        kind: Set("owned".into()),
        is_public: Set(false),
        is_visible: Set(false),
        is_default: Set(false),
        user_id: Set(user_id.to_owned()),
        ..Default::default()
    };
    let transaction = db.begin().await?;
    calendars::lock_owner(&transaction, user_id).await?;
    // Another device can have made it while this one waited.
    let staging = match queries::staging_calendar(&transaction, user_id).await? {
        Some(existing) => existing,
        None => calendars::insert(&transaction, staging).await?,
    };
    transaction.commit().await?;
    Ok(staging)
}

/// A JMAP `Email` as mail sync fetches it: the body structure and the decoded text parts.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailEmail {
    pub id: String,
    #[serde(default)]
    pub body_structure: Option<BodyPart>,
    /// Kept as an object so part ids iterate in the order JavaScript gives them.
    #[serde(default)]
    pub body_values: Map<String, Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyPart {
    #[serde(default)]
    pub part_id: Option<String>,
    #[serde(default)]
    pub r#type: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub sub_parts: Vec<BodyPart>,
}

struct Source {
    id: String,
    ics: String,
}

#[derive(Default)]
struct Ingest {
    status: Option<RsvpStatus>,
    /// The importing user's own address, whose attendee row takes `status`.
    attendee_email: Option<String>,
    calendar_id: Option<String>,
    encryption: HashMap<String, InvitationEncryptionEntry>,
}

fn summary(messages_scanned: usize, parts: usize) -> InvitationImportSummary {
    InvitationImportSummary {
        messages_scanned: messages_scanned as i64,
        ics_parts_found: parts as i64,
        events_created: 0,
        events_updated: 0,
        events_deleted: 0,
        errors: Vec::new(),
    }
}

/// `ingestIcsContent` for a decrypted invitation the client posts; a status accepts it, otherwise it is staged.
pub async fn import_ics(
    state: &AppState,
    user: &RouteUser,
    request: ImportInvitationRequest,
) -> Result<InvitationImportSummary, AppError> {
    let status = request.status.map(|status| match status {
        InvitationImportStatus::Accepted => RsvpStatus::Accepted,
        InvitationImportStatus::Tentative => RsvpStatus::Tentative,
    });
    let source = Source {
        id: "Decrypted mail invitation".into(),
        ics: request.ics_content,
    };
    let encryption = request.encryption.unwrap_or_default();
    for entry in &encryption {
        require_bound_content(Some(&entry.encrypted_content), entry.encryption_key_version)?;
    }
    let options = Ingest {
        status,
        attendee_email: own_email(user),
        calendar_id: request.calendar_id.map(|id| id.0),
        encryption: index_encryption(encryption),
    };
    let (summary, answered) = ingest(state, &user.id, 1, vec![source], options).await?;
    if let (Some(event), Some(status)) = (answered, status) {
        reply(state, user, &event, status).await;
    }
    Ok(summary)
}

/// Tells the organizer named in a mailed invitation of the answer to it.
async fn reply(state: &AppState, user: &RouteUser, event: &ParsedEvent, status: RsvpStatus) {
    let organizer = event
        .participants
        .as_deref()
        .unwrap_or_default()
        .iter()
        .find(|p| p.role == Some(ParticipantRole::Organizer));
    let (Some(organizer), Some(email)) = (organizer, own_email(user)) else {
        return;
    };
    rsvp_reply::send(
        state,
        &Reply {
            organizer_email: &organizer.email,
            attendee_email: &email,
            attendee_display_name: None,
            title: &event.title,
            external_id: &event.uid,
            start: event.start,
            end: event.end,
            all_day: event.all_day,
            timezone: event.timezone.as_deref(),
            status,
        },
    )
    .await;
}

/// `ingestFromEmails`: background mail sync stages every ICS part it finds and sends no scheduling mail.
pub async fn ingest_from_emails(
    state: &AppState,
    user_id: &str,
    emails: &[MailEmail],
) -> Result<InvitationImportSummary, AppError> {
    let sources: Vec<Source> = emails
        .iter()
        .flat_map(|email| {
            ics_payloads(email).into_iter().map(|ics| Source {
                id: format!("Message {}", email.id),
                ics,
            })
        })
        .collect();
    if sources.is_empty() {
        return Ok(summary(emails.len(), 0));
    }
    // A receipt and a client sync on different replicas can both try to create the same staging copy.
    let _lock = crate::mail::queries::acquire_provisioning_lock(state, user_id).await?;
    let (summary, _) = ingest(state, user_id, emails.len(), sources, Ingest::default()).await?;
    Ok(summary)
}

/// Entries by trimmed UID, without blank ones.
fn index_encryption(
    entries: Vec<InvitationEncryptionEntry>,
) -> HashMap<String, InvitationEncryptionEntry> {
    entries
        .into_iter()
        .filter_map(|entry| {
            let external_id = js_trim(&entry.external_id).to_owned();
            let content = js_trim(&entry.encrypted_content).to_owned();
            (!external_id.is_empty() && !content.is_empty()).then(|| {
                let entry = InvitationEncryptionEntry {
                    external_id: external_id.clone(),
                    encrypted_content: content,
                    ..entry
                };
                (external_id, entry)
            })
        })
        .collect()
}

fn is_calendar_part(part: &BodyPart) -> bool {
    let media = part
        .r#type
        .as_deref()
        .and_then(|value| value.split(';').next())
        .map(|value| js_trim(value).to_lowercase())
        .unwrap_or_default();
    let name = part
        .name
        .as_deref()
        .map(|value| js_trim(value).to_lowercase())
        .unwrap_or_default();
    CALENDAR_MIME_TYPES.contains(&media.as_str())
        || name.ends_with(".ics")
        || name.ends_with(".ical")
}

fn collect_calendar_parts(part: Option<&BodyPart>, ids: &mut Vec<String>) {
    let Some(part) = part else {
        return;
    };
    if let Some(id) = part.part_id.as_ref().filter(|id| !id.is_empty())
        && is_calendar_part(part)
        && !ids.contains(id)
    {
        ids.push(id.clone());
    }
    for sub in &part.sub_parts {
        collect_calendar_parts(Some(sub), ids);
    }
}

/// `extractIcsPayloads`: calendar parts first, then any other decoded part that holds a VCALENDAR.
fn ics_payloads(email: &MailEmail) -> Vec<String> {
    let value_of = |id: &str| {
        email
            .body_values
            .get(id)
            .and_then(|value| value.get("value"))
            .and_then(Value::as_str)
            .map(js_trim)
            .filter(|value| {
                !value.is_empty() && value.to_ascii_uppercase().contains("BEGIN:VCALENDAR")
            })
            .map(str::to_owned)
    };
    let mut ids = Vec::new();
    collect_calendar_parts(email.body_structure.as_ref(), &mut ids);
    let mut payloads: Vec<(String, String)> = ids
        .iter()
        .filter_map(|id| value_of(id).map(|value| (id.clone(), value)))
        .collect();
    let mut keys: Vec<&String> = email.body_values.keys().collect();
    keys.sort_by_key(|key| array_index(key).map_or((1, 0), |index| (0, index)));
    for key in keys {
        if let Some(value) = value_of(key) {
            match payloads.iter_mut().find(|(id, _)| id == key) {
                Some(slot) => slot.1 = value,
                None => payloads.push((key.clone(), value)),
            }
        }
    }
    payloads.into_iter().map(|(_, value)| value).collect()
}

fn timezone_of(settings: Option<&user_settings::Model>) -> String {
    instant::resolve_timezone(settings.map(|settings| settings.timezone.as_str()))
}

/// The caller's address as attendee rows are matched against it.
fn own_email(user: &RouteUser) -> Option<String> {
    Some(js_trim(&user.email).to_lowercase()).filter(|email| !email.is_empty())
}

/// `ingestPayloadSources`: parse errors and per-file failures land in the summary, not in the response status. Returns the event whose answer was stored, too.
async fn ingest(
    state: &AppState,
    user_id: &str,
    messages_scanned: usize,
    sources: Vec<Source>,
    options: Ingest,
) -> Result<(InvitationImportSummary, Option<ParsedEvent>), AppError> {
    let mut summary = summary(messages_scanned, sources.len());
    let mut answered = None;
    if sources.is_empty() {
        return Ok((summary, answered));
    }
    let settings = settings::find(&state.db, user_id).await?;
    let timezone = timezone_of(settings.as_ref());
    let target = match options.status {
        Some(_) => {
            resolve_accepted_invitation_target_calendar(
                &state.db,
                user_id,
                options.calendar_id.as_deref(),
                settings.as_ref(),
            )
            .await?
        }
        None => Some(resolve_invitation_staging_calendar(&state.db, user_id).await?),
    };
    let Some(target) = target else {
        summary
            .errors
            .push("No writable calendar is available for ICS mail imports.".into());
        return Ok((summary, answered));
    };
    // Only the hidden staging calendar holds server-readable copies; other calendars take client-sealed ones.
    let needs_seal = !is_mail_invitation_staging_calendar(
        &target.kind,
        target.is_sync_only,
        target.is_visible,
        &target.name,
    );
    let account_id = queries::stalwart_account_id(&state.db, user_id).await?;
    let place = Target {
        calendar: &target,
        account_id: account_id.as_deref(),
    };
    for source in sources {
        if source.ics.len() > MAX_ICS_CONTENT_BYTES {
            summary.errors.push(format!(
                "{}: ICS content exceeds the 1 MB size limit and was skipped.",
                source.id
            ));
            continue;
        }
        let parsed = parse::invitation(source.ics, timezone.clone()).await?;
        summary.errors.extend(
            parsed
                .errors
                .iter()
                .map(|error| format!("{}: {error}", source.id)),
        );
        if parsed.events.is_empty() {
            summary
                .errors
                .push(format!("{}: no valid ICS events found.", source.id));
            continue;
        }
        if parsed.events.len() > MAX_ICS_EVENTS_PER_FILE {
            summary.errors.push(format!(
                "{}: ICS file contains {} events which exceeds the limit of {MAX_ICS_EVENTS_PER_FILE}; skipped.",
                source.id,
                parsed.events.len()
            ));
            continue;
        }
        if needs_seal
            && parsed.method != "CANCEL"
            && parsed
                .events
                .iter()
                .any(|event| !options.encryption.contains_key(&event.uid))
        {
            summary.errors.push(format!(
                "{}: This calendar requires encrypted event details; automatic server-side mail import is unavailable.",
                source.id
            ));
            continue;
        }
        let outcome = if parsed.method == "CANCEL" {
            cancel(state, user_id, &parsed.events).await.map(|n| (0, n))
        } else {
            let stored = upsert(state, user_id, &place, &parsed.events, &options).await;
            if stored.is_ok() && expects_reply(&parsed, options.attendee_email.as_deref()) {
                answered = parsed.events.into_iter().next();
            }
            stored
        };
        match outcome {
            Ok((created, updated)) => {
                summary.events_created += created as i64;
                summary.events_updated += updated as i64;
            }
            Err(error) => {
                summary
                    .errors
                    .push(format!("{}: {}", source.id, import_error_message(&error)))
            }
        }
    }
    if summary.events_created > 0 || summary.events_updated > 0 {
        tracing::info!(
            calendar_id = %target.id,
            events_created = summary.events_created,
            events_updated = summary.events_updated,
            events_deleted = summary.events_deleted,
            "Imported calendar changes from mail"
        );
    }
    Ok((summary, answered))
}

/// Nobody waits for an answer to an event that was only published, unless it names the reader as a guest.
fn expects_reply(file: &parse::ParseResult, email: Option<&str>) -> bool {
    file.method == "REQUEST"
        || file.events.first().is_some_and(|event| {
            event.participants.iter().flatten().any(|guest| {
                guest.role != Some(ParticipantRole::Organizer)
                    && Some(normalize_email(&guest.email).as_str()) == email
            })
        })
}

/// Validation messages are user-safe; anything else would leak database internals.
fn import_error_message(error: &AppError) -> String {
    match error {
        AppError::Validation { message, .. } => message.clone(),
        _ => "Unknown ICS import error".into(),
    }
}

/// The UIDs a file names, and those of the series its overrides belong to.
fn named_uids(parsed: &[ParsedEvent]) -> Vec<String> {
    parsed
        .iter()
        .flat_map(|event| [event.uid.clone(), event.source_uid.clone()])
        .collect()
}

/// Whether the reader made this event: a mail that names its UID never changes it.
fn is_own(
    user_id: &str,
    event: &calendar_event::Model,
    people: &[event_participant::Model],
) -> bool {
    match people.iter().find(|row| row.role == "organizer") {
        Some(organizer) => organizer.user_id.as_deref() == Some(user_id),
        None => people.is_empty() && event.invitation_sequence.is_none(),
    }
}

async fn cancel(state: &AppState, user_id: &str, parsed: &[ParsedEvent]) -> Result<u64, AppError> {
    let uids = named_uids(parsed);
    let transaction = state.db.begin().await?;
    queries::lock_copies(&transaction, user_id, uids.clone()).await?;
    let copies = queries::copies(&transaction, user_id, uids).await?;
    let ids = copies.iter().map(|copy| copy.id.clone()).collect();
    let people = events::participants_by_event(&transaction, ids).await?;
    let copies = rows_by_uid(copies);
    let mut seen = HashSet::new();
    let mut cancelled = 0;
    for event in parsed {
        // A date without a copy of its own is left out of its series.
        let (copy, date) = match (copies.get(&event.uid), event.occurrence) {
            (Some(copy), _) => (copy, None),
            (None, Some(date)) => match copies.get(&event.source_uid) {
                Some(series) if series.recurrence.is_some() => (series, Some(date)),
                // Stored without a rule Solace cannot repeat by, it is only its first date.
                Some(first) if first.start == date => (first, None),
                _ => continue,
            },
            (None, None) => continue,
        };
        let guests = people.get(&copy.id).map_or(&[][..], Vec::as_slice);
        if !seen.insert(&event.uid) || is_own(user_id, copy, guests) {
            continue;
        }
        // The organizer invited again after this cancellation.
        if version_order(copy, event) == Some(Ordering::Less) {
            tracing::info!(event_id = %copy.id, "Skipped a cancellation older than its copy");
            continue;
        }
        if let Some(date) = date {
            if recurring::exception(&transaction, &copy.id, date)
                .await?
                .is_some()
            {
                continue;
            }
            let kind = RecurrenceExceptionKind::Deleted;
            recurring::insert_exception(&transaction, &copy.id, date, kind, None).await?;
        } else {
            queries::cancel_occurrences(&transaction, user_id, &copy.id).await?;
            let mut row: calendar_event::ActiveModel = copy.clone().into();
            row.is_cancelled = Set(true);
            row.synced_at = Set(Some(instant::now()));
            apply_version(&mut row, event);
            events::update(&transaction, row).await?;
        }
        cancelled += 1;
    }
    transaction.commit().await?;
    Ok(cancelled)
}

/// How a mail's version of an event compares to the one its copy holds, by SEQUENCE and then DTSTAMP (RFC 5546); `None` when either does not say.
fn version_order(copy: &calendar_event::Model, parsed: &ParsedEvent) -> Option<Ordering> {
    let order = parsed.sequence.cmp(&copy.invitation_sequence?);
    if order.is_ne() {
        return Some(order);
    }
    Some(parsed.stamp?.cmp(&copy.invitation_stamp?))
}

fn apply_version(row: &mut calendar_event::ActiveModel, parsed: &ParsedEvent) {
    row.invitation_sequence = Set(Some(parsed.sequence));
    row.invitation_stamp = Set(parsed.stamp);
}

struct Target<'a> {
    calendar: &'a calendar::Model,
    account_id: Option<&'a str>,
}

/// The ciphertext a client sealed for one UID.
struct Sealed {
    encrypted_content: String,
    encryption_key_version: i32,
}

/// `buildInvitationLocalEventData`: scheduling fields, plus the parsed plaintext for staging or the client's ciphertext.
struct LocalData {
    start: time::PrimitiveDateTime,
    end: time::PrimitiveDateTime,
    all_day: bool,
    recurrence: Option<String>,
    timezone: String,
    synced_at: time::PrimitiveDateTime,
    /// Absent when the stored copy is already encrypted and the mail brought no ciphertext for it.
    content: Option<(String, Option<String>, Option<String>)>,
    sealed: Option<Sealed>,
}

fn local_data(
    parsed: &ParsedEvent,
    encryption: Option<&InvitationEncryptionEntry>,
    existing_state: Option<&str>,
) -> LocalData {
    let mut data = LocalData {
        start: parsed.start,
        end: parsed.end,
        all_day: parsed.all_day,
        recurrence: parsed
            .recurrence
            .as_ref()
            .and_then(RecurrenceRule::stored_json),
        timezone: instant::resolve_timezone(parsed.timezone.as_deref()),
        synced_at: instant::now(),
        content: Some((
            parsed.title.clone(),
            parsed.description.clone(),
            parsed.location.clone(),
        )),
        sealed: None,
    };
    let Some(entry) = encryption.filter(|e| !js_trim(&e.encrypted_content).is_empty()) else {
        if existing_state == Some("encrypted") {
            data.content = None;
        }
        return data;
    };
    data.content = Some((String::new(), None, None));
    data.sealed = Some(Sealed {
        encrypted_content: entry.encrypted_content.clone(),
        encryption_key_version: entry
            .encryption_key_version
            .unwrap_or(BOUND_EVENT_CONTENT_VERSION),
    });
    data
}

impl LocalData {
    fn apply_schedule(&self, row: &mut calendar_event::ActiveModel) {
        row.start = Set(self.start);
        row.end = Set(self.end);
        row.all_day = Set(self.all_day);
        row.recurrence = Set(self.recurrence.clone());
        row.timezone = Set(self.timezone.clone());
        row.is_cancelled = Set(false);
        row.synced_at = Set(Some(self.synced_at));
    }

    /// `extractEncryptionOnlyFields`.
    fn apply_content(&self, row: &mut calendar_event::ActiveModel) {
        if let Some((title, description, location)) = &self.content {
            row.title = Set(title.clone());
            row.description = Set(description.clone());
            row.location = Set(location.clone());
        }
        if let Some(sealed) = &self.sealed {
            row.encrypted_content = Set(Some(sealed.encrypted_content.clone()));
            row.blind_index_tokens = Set(None);
            row.encryption_state = Set("encrypted".into());
            row.encryption_key_version = Set(sealed.encryption_key_version);
        }
    }

    /// A new plaintext or sealed copy of the invitation.
    fn new_row(
        &self,
        parsed: &ParsedEvent,
        user_id: &str,
        calendar_id: &str,
    ) -> calendar_event::ActiveModel {
        let mut row = calendar_event::ActiveModel {
            title: Set(parsed.title.clone()),
            external_id: Set(Some(parsed.uid.clone())),
            is_synced: Set(false),
            user_id: Set(user_id.to_owned()),
            calendar_id: Set(calendar_id.to_owned()),
            ..Default::default()
        };
        self.apply_schedule(&mut row);
        self.apply_content(&mut row);
        apply_version(&mut row, parsed);
        row
    }
}

/// The answer on the user's own attendee row.
fn own_status<'a>(user_id: &str, rows: &'a [event_participant::Model]) -> &'a str {
    rows.iter()
        .find(|row| row.user_id.as_deref() == Some(user_id) && row.role != "organizer")
        .map_or("pending", |row| row.status.as_str())
}

/// Whether the organizer changed or revived the event the copy holds, whose sealed text cannot be compared.
fn changed_since(existing: &calendar_event::Model, parsed: &ParsedEvent) -> bool {
    let mut stored = subscriptions::stored(existing);
    if existing.encryption_state == "encrypted" {
        stored.title = &parsed.title;
        stored.description = parsed.description.as_deref().filter(|d| !d.is_empty());
        stored.location = parsed.location.as_deref().filter(|l| !l.is_empty());
    }
    existing.is_cancelled || parse::is_modified(&stored, parsed)
}

async fn apply_attendee_status(
    db: &DatabaseTransaction,
    options: &Ingest,
    event_id: &str,
) -> Result<(), AppError> {
    if let (Some(status), Some(email)) = (options.status, options.attendee_email.as_deref()) {
        queries::set_status_by_email(db, event_id, email, status.as_str(), instant::now()).await?;
    }
    Ok(())
}

/// `upsertEvents`: stores every event of a file and counts the new and the changed copies.
async fn upsert(
    state: &AppState,
    user_id: &str,
    target: &Target<'_>,
    parsed_events: &[ParsedEvent],
    options: &Ingest,
) -> Result<(u64, u64), AppError> {
    let uids: Vec<String> = parsed_events
        .iter()
        .map(|event| event.uid.clone())
        .collect();
    let transaction = state.db.begin().await?;
    queries::lock_copies(&transaction, user_id, uids.clone()).await?;
    let existing = queries::copies(&transaction, user_id, uids).await?;
    let rows = events::participants_by_event(
        &transaction,
        existing.iter().map(|e| e.id.clone()).collect(),
    )
    .await?;
    let by_uid: HashMap<&str, &calendar_event::Model> = existing
        .iter()
        .filter_map(|event| event.external_id.as_deref().map(|uid| (uid, event)))
        .collect();
    let (mut created, mut updated) = (0, 0);
    for parsed in parsed_events {
        let known = by_uid.get(parsed.uid.as_str()).map(|event| {
            let people = rows.get(&event.id).map_or(&[][..], Vec::as_slice);
            (*event, people)
        });
        // A savepoint, so an event the database refuses leaves the ones before it stored.
        let savepoint = transaction.begin().await?;
        let stored = match known {
            Some(known) => change_copy(&savepoint, user_id, target, parsed, known, options)
                .await
                .map(|changed| (0, u64::from(changed))),
            None => add_copy(&savepoint, user_id, target, parsed, options)
                .await
                .map(|()| (1, 0)),
        };
        match stored {
            Ok((added, changed)) => {
                savepoint.commit().await?;
                created += added;
                updated += changed;
            }
            Err(error) => {
                savepoint.rollback().await?;
                transaction.commit().await?;
                return Err(error);
            }
        }
    }
    link_copies(&transaction, user_id, parsed_events).await?;
    transaction.commit().await?;
    Ok((created, updated))
}

/// Hangs the overrides a file names under their series.
async fn link_copies(
    db: &DatabaseTransaction,
    user_id: &str,
    parsed: &[ParsedEvent],
) -> Result<(), AppError> {
    let copies = queries::copies(db, user_id, named_uids(parsed)).await?;
    link_series(db, &rows_by_uid(copies), parsed).await
}

/// A copy of an invitation the account does not have yet.
async fn add_copy(
    db: &DatabaseTransaction,
    user_id: &str,
    target: &Target<'_>,
    parsed: &ParsedEvent,
    options: &Ingest,
) -> Result<(), AppError> {
    // A new copy takes the id its content is bound to; content bound to any other id stays out.
    let encryption = options
        .encryption
        .get(&parsed.uid)
        .filter(|entry| is_client_entity_id(&entry.event_id.0));
    let mut new_row =
        local_data(parsed, encryption, None).new_row(parsed, user_id, &target.calendar.id);
    if let Some(entry) = encryption {
        new_row.id = Set(entry.event_id.0.clone());
    }
    let row = events::insert(db, new_row).await?;
    let inputs = participant_inputs(parsed.participants.as_deref());
    if !inputs.is_empty() {
        participants::sync(db, &row.id, &inputs, None).await?;
    }
    apply_attendee_status(db, options, &row.id).await
}

/// Rewrites a changed copy and moves it to the target; a declined one stays put unless answered again. Returns whether anything changed.
async fn change_copy(
    db: &DatabaseTransaction,
    user_id: &str,
    target: &Target<'_>,
    parsed: &ParsedEvent,
    (existing, people): (&calendar_event::Model, &[event_participant::Model]),
    options: &Ingest,
) -> Result<bool, AppError> {
    if is_own(user_id, existing, people) {
        return Ok(false);
    }
    let order = version_order(existing, parsed);
    if order == Some(Ordering::Less) {
        tracing::info!(event_id = %existing.id, "Skipped an invitation mail older than its copy");
        return match options.status {
            Some(_) => Err(AppError::validation(
                "This invitation was changed since. Answer it from the newest mail about it.",
            )),
            None => Ok(false),
        };
    }
    if order != Some(Ordering::Equal) {
        queries::set_version(db, &existing.id, parsed.sequence, parsed.stamp).await?;
    }
    // Opening the mail again never undoes an answer; only a change by the organizer asks for a new one.
    let answered = existing.calendar_id != target.calendar.id && !changed_since(existing, parsed);
    if options.status.is_none() && (answered || own_status(user_id, people) == "declined") {
        return Ok(false);
    }
    // Content bound to another row id would not open on this copy, so the copy stays readable for the sweep.
    // A sealed copy takes the text of the mail that is answered or newer than it, not of one opened again.
    let takes_text = existing.encryption_state != "encrypted"
        || options.status.is_some()
        || order == Some(Ordering::Greater);
    let encryption = options
        .encryption
        .get(&parsed.uid)
        .filter(|entry| takes_text && entry.event_id.0 == existing.id);
    let participants_changed =
        parse::participants_differ(&stored_participants(people), parsed.participants.as_deref());
    let data = local_data(parsed, encryption, Some(&existing.encryption_state));
    let apply_encryption = encryption.is_some();
    let revived = existing.is_cancelled && order == Some(Ordering::Greater);
    let event_changed = revived || parse::is_modified(&subscriptions::stored(existing), parsed);
    let should_update = event_changed
        || existing.calendar_id != target.calendar.id
        || options.status.is_some()
        || apply_encryption;
    if let Some(status) = options.status {
        let answer = (own_status(user_id, people), status.as_str());
        let email = options.attendee_email.as_deref().unwrap_or_default();
        let ids = vec![existing.id.clone()];
        events::move_occurrences(db, user_id, ids, &target.calendar.id).await?;
        events::answer_occurrences(db, user_id, email, &existing.id, answer).await?;
    }
    if should_update {
        let remote_id = existing.stalwart_event_id.clone();
        let mut row: calendar_event::ActiveModel = existing.clone().into();
        if event_changed {
            data.apply_schedule(&mut row);
            data.apply_content(&mut row);
        } else if apply_encryption {
            data.apply_content(&mut row);
        }
        row.calendar_id = Set(target.calendar.id.clone());
        row.stalwart_account_id = Set(target.account_id.map(str::to_owned));
        row.stalwart_calendar_id = Set(target.calendar.stalwart_calendar_id.clone());
        row.stalwart_synced_at = Set(remote_id.as_ref().map(|_| instant::now()));
        row.stalwart_event_id = Set(remote_id);
        row.stalwart_uid = Set(Some(parsed.uid.clone()));
        events::update(db, row).await?;
    }
    if participants_changed {
        let inputs = participant_inputs(parsed.participants.as_deref());
        participants::sync(db, &existing.id, &inputs, None).await?;
    }
    apply_attendee_status(db, options, &existing.id).await?;
    Ok(should_update || participants_changed)
}

/// `declineIcsInvitation`: replies to the organizer and keeps a hidden declined copy, so mail never stages it again.
pub async fn decline_ics(
    state: &AppState,
    user: &RouteUser,
    ics_content: &str,
) -> Result<InvitationDeclined, AppError> {
    let declined = InvitationDeclined { declined: true };
    if ics_content.len() > MAX_ICS_CONTENT_BYTES {
        return Err(AppError::internal(
            "ICS content exceeds the 1 MB size limit.",
        ));
    }
    let timezone = timezone_of(settings::find(&state.db, &user.id).await?.as_ref());
    let parsed = parse::invitation(ics_content.to_owned(), timezone).await?;
    let Some(event) = parsed.events.first() else {
        return Ok(declined);
    };
    let transaction = state.db.begin().await?;
    record_declined_tombstone(&transaction, &user.id, event, own_email(user).as_deref()).await?;
    transaction.commit().await?;
    reply(state, user, event, RsvpStatus::Declined).await;
    Ok(declined)
}

/// `recordDeclinedInvitationTombstone`: the copy moves to (or is created in) the staging calendar with the user declined.
async fn record_declined_tombstone(
    db: &DatabaseTransaction,
    user_id: &str,
    parsed: &ParsedEvent,
    email: Option<&str>,
) -> Result<(), AppError> {
    queries::lock_copies(db, user_id, named_uids(std::slice::from_ref(parsed))).await?;
    let mut inputs = participant_inputs(parsed.participants.as_deref());
    let named = |input: &&mut ParticipantInput| {
        email == Some(js_trim(&input.email).to_lowercase().as_str())
    };
    if let Some(input) = inputs.iter_mut().find(named) {
        input.status = Some(ParticipantStatus::Declined);
    } else if let Some(email) = email {
        // Invited through a list: without a row of the reader's own the copy would still show.
        inputs.push(ParticipantInput {
            email: email.to_owned(),
            display_name: None,
            role: Some(ParticipantRole::Attendee),
            status: Some(ParticipantStatus::Declined),
        });
    }
    // A tombstone only blocks re-importing the invitation, so the declined event's text is not kept.
    let event_id = match events::by_external_id(db, user_id, &parsed.uid).await? {
        Some(existing) => {
            let people = events::participants_by_event(db, vec![existing.id.clone()]).await?;
            let people = people.get(&existing.id).map_or(&[][..], Vec::as_slice);
            if is_own(user_id, &existing, people) {
                return Ok(());
            }
            let answer = ("", ParticipantStatus::Declined.as_str());
            let own = email.unwrap_or_default();
            events::answer_occurrences(db, user_id, own, &existing.id, answer).await?;
            rsvp::hide_declined(db, user_id, &existing.id).await?;
            existing.id
        }
        None => {
            let staging = resolve_invitation_staging_calendar(db, user_id).await?;
            let mut data = local_data(parsed, None, None);
            data.content = Some((String::new(), None, None));
            events::insert(db, data.new_row(parsed, user_id, &staging.id))
                .await?
                .id
        }
    };
    participants::sync(db, &event_id, &inputs, None).await?;
    link_copies(db, user_id, std::slice::from_ref(parsed)).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn email(body: Value) -> MailEmail {
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn calendar_parts_come_first_then_any_part_holding_a_vcalendar() {
        let message = email(json!({
            "id": "m1",
            "bodyStructure": {"partId": "0", "type": "multipart/mixed", "subParts": [
                {"partId": "text", "type": "text/plain"},
                {"partId": "cal", "type": "Text/Calendar; method=REQUEST"},
                {"partId": "file", "type": "application/octet-stream", "name": "Invite.ICS"},
            ]},
            "bodyValues": {
                "text": {"value": "  begin:vcalendar inline  "},
                "file": {"value": "BEGIN:VCALENDAR file"},
                "cal": {"value": "BEGIN:VCALENDAR cal"},
                "2": {"value": "BEGIN:VCALENDAR two"},
                "1": {"value": "no calendar here"},
            },
        }));
        assert_eq!(
            ics_payloads(&message),
            [
                "BEGIN:VCALENDAR cal",
                "BEGIN:VCALENDAR file",
                "BEGIN:VCALENDAR two",
                "begin:vcalendar inline",
            ]
        );
        assert!(ics_payloads(&email(json!({"id": "m2"}))).is_empty());
    }

    #[test]
    fn encryption_entries_are_indexed_by_trimmed_uid() {
        let entry = |uid: &str, content: &str| InvitationEncryptionEntry {
            external_id: uid.into(),
            event_id: "0123456789abcdef0123456789abcdef".to_owned().into(),
            encrypted_content: content.into(),
            blind_index_tokens: None,
            encryption_key_version: Some(2),
        };
        let index = index_encryption(vec![entry(" a ", " x "), entry("b", "  "), entry(" ", "y")]);
        assert_eq!(index.len(), 1);
        assert_eq!(index["a"].encrypted_content, "x");
        assert_eq!(index["a"].encryption_key_version, Some(2));
    }
}
