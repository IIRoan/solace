//! `SubscriptionService`: feeds fetched only through safe fetch, mirrored into read-only calendars, and ICS file imports.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use reqwest::header::{
    ACCEPT, ACCEPT_LANGUAGE, CACHE_CONTROL, ETAG, HeaderMap, HeaderValue, IF_MODIFIED_SINCE,
    IF_NONE_MATCH, LAST_MODIFIED, USER_AGENT,
};
use reqwest::{Method, StatusCode};
use sea_orm::{ConnectionTrait, Set, TransactionTrait};
use sha2::{Digest, Sha256};
use solace_api_types::Timestamp;
use solace_api_types::events::ParticipantInput;
use solace_api_types::subscriptions::{
    CalendarSubscription, CreateSubscriptionRequest, DeleteSubscriptionResponse,
    EncryptedIcsImportRequest, ImportIcsResponse, SubscribedCalendar, SubscriptionSyncResult,
    SyncLogCount, SyncStatus, UpdateSubscriptionRequest,
};

use super::holidays;
use super::queries::{self, FeedChanges, SyncOutcome};
use crate::auth::guard::RouteUser;
use crate::db::entities::{
    calendar, calendar_event, calendar_subscription, calendar_sync_log, event_participant,
};
use crate::entity_metadata::{
    EncryptedName, NameInput, calendar_kind, encryption_state, resolve_name_persistence,
};
use crate::error::AppError;
use crate::events::encryption::{BOUND_EVENT_CONTENT_VERSION, require_bound_content};
use crate::events::participants;
use crate::events::queries as events_queries;
use crate::events::recurrence::in_zone;
use crate::events::service::assert_recurrence;
use crate::instant;
use crate::integrations::ics::Participant;
use crate::integrations::ics::parse::{self, ParsedEvent, StoredEvent, StoredParticipant};
use crate::integrations::safe_fetch::{
    BROWSER_USER_AGENT, SafeFetchError, SafeRequest, SafeResponse,
};
use crate::state::AppState;
use crate::telemetry::redact_pii;

const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REDIRECTS: usize = 5;
const MAX_RESPONSE_BYTES: usize = 15 * 1024 * 1024;
const DEFAULT_COLOR: &str = "#6366f1";
/// Holiday feeds change rarely, so they poll weekly.
const HOLIDAY_SYNC_INTERVAL_MINUTES: i32 = 10080;
const SYNC_INTERVAL_MINUTES: i32 = 15;
const NOT_FOUND: &str = "Subscription not found";
const CALENDAR_NOT_FOUND: &str = "Calendar not found or not owned by user";

/// A feed's name as client ciphertext, stored on its mirrored calendar.
fn sealed_name(
    encrypted_name: Option<&str>,
    encryption_key_version: Option<i32>,
) -> Result<Option<EncryptedName>, AppError> {
    resolve_name_persistence(NameInput {
        entity_label: "Calendar",
        encrypted_name,
        encryption_key_version,
    })
}

fn fetch_error_message(error: SafeFetchError) -> String {
    match error {
        SafeFetchError::PrivateNetworkHost => {
            "URLs pointing to internal or private networks are not allowed".into()
        }
        SafeFetchError::UnsupportedScheme => {
            "Only HTTP, HTTPS and webcal URLs are supported".into()
        }
        SafeFetchError::InvalidUrl => "Calendar URL is invalid".into(),
        SafeFetchError::TooManyRedirects => "Too many redirects while fetching calendar URL".into(),
        SafeFetchError::RedirectWithoutLocation => {
            "Calendar server returned a redirect without a location".into()
        }
        SafeFetchError::Timeout => format!(
            "Calendar request timed out after {} seconds",
            FETCH_TIMEOUT.as_secs()
        ),
        SafeFetchError::ResponseTooLarge => format!(
            "Calendar is larger than {} MB",
            MAX_RESPONSE_BYTES / (1024 * 1024)
        ),
        SafeFetchError::RequestFailed => "Could not connect to the calendar server".into(),
    }
}

/// The browser-like request feeds get, conditional when the last full fetch left validators.
fn feed_request(etag: Option<&str>, last_modified: Option<&str>) -> SafeRequest {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_USER_AGENT));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/calendar,text/plain,*/*"),
    );
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("en-US,en;q=0.9"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    for (name, value) in [(IF_NONE_MATCH, etag), (IF_MODIFIED_SINCE, last_modified)] {
        if let Some(value) = value
            .filter(|value| !value.is_empty())
            .and_then(|value| HeaderValue::from_str(value).ok())
        {
            headers.insert(name, value);
        }
    }
    SafeRequest {
        method: Method::GET,
        headers,
        timeout: FETCH_TIMEOUT,
        max_bytes: MAX_RESPONSE_BYTES,
        max_redirects: MAX_REDIRECTS,
        body: None,
    }
}

async fn fetch(
    state: &AppState,
    url: &str,
    request: &SafeRequest,
) -> Result<SafeResponse, AppError> {
    state
        .safe_fetch
        .fetch(url, request)
        .await
        .map_err(|error| AppError::field(fetch_error_message(error), "url"))
}

/// `Response.text()`: UTF-8 with replacement characters, without a byte-order mark.
fn text(mut body: Vec<u8>) -> String {
    if body.starts_with(b"\xEF\xBB\xBF") {
        body.drain(..3);
    }
    String::from_utf8(body)
        .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned())
}

fn status_text(status: StatusCode) -> &'static str {
    status.canonical_reason().unwrap_or_default()
}

fn header(headers: &HeaderMap, name: reqwest::header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

fn calendar_dto(model: calendar::Model) -> SubscribedCalendar {
    SubscribedCalendar {
        id: model.id.into(),
        name: model.name,
        encrypted_name: model.encrypted_name,
        blind_index_tokens: model.blind_index_tokens,
        encryption_state: encryption_state(&model.encryption_state),
        encryption_key_version: model.encryption_key_version,
        color: model.color,
        kind: calendar_kind(&model.kind),
        is_public: model.is_public,
        is_visible: model.is_visible,
        is_default: model.is_default,
        is_sync_only: model.is_sync_only,
        stalwart_account_id: model.stalwart_account_id,
        stalwart_calendar_id: model.stalwart_calendar_id,
        stalwart_synced_at: model.stalwart_synced_at.map(instant::iso),
        user_id: model.user_id.into(),
        created_at: instant::iso(model.created_at),
        updated_at: instant::iso(model.updated_at),
    }
}

/// Opaque compare-and-replace token over a feed's name and URL state; bound to the feed ID.
fn name_revision(feed: &calendar_subscription::Model, calendar: &calendar::Model) -> String {
    let mut hash = Sha256::new();
    for value in [
        feed.id.as_str(),
        feed.name.as_str(),
        feed.url.as_str(),
        feed.encrypted_url.as_deref().unwrap_or_default(),
        calendar.name.as_str(),
        calendar.encrypted_name.as_deref().unwrap_or_default(),
        calendar.encryption_state.as_str(),
    ] {
        hash.update(value.len().to_string().as_bytes());
        hash.update(b":");
        hash.update(value.as_bytes());
    }
    hash.update(calendar.encryption_key_version.to_be_bytes());
    hex::encode(hash.finalize())
}

fn dto(
    feed: calendar_subscription::Model,
    calendar: calendar::Model,
    sync_logs: Option<i64>,
) -> CalendarSubscription {
    CalendarSubscription {
        name_revision: name_revision(&feed, &calendar),
        id: feed.id.into(),
        name: feed.name,
        url: feed.url,
        encrypted_url: feed.encrypted_url,
        is_active: feed.is_active,
        sync_interval_minutes: feed.sync_interval_minutes,
        last_sync_at: feed.last_sync_at.map(instant::iso),
        last_sync_status: SyncStatus::parse(&feed.last_sync_status).unwrap_or(SyncStatus::Pending),
        last_error_message: feed.last_error_message,
        etag: feed.etag,
        last_modified: feed.last_modified,
        user_id: feed.user_id.into(),
        calendar_id: feed.calendar_id.into(),
        created_at: instant::iso(feed.created_at),
        updated_at: instant::iso(feed.updated_at),
        calendar: calendar_dto(calendar),
        count: sync_logs.map(|sync_logs| SyncLogCount { sync_logs }),
    }
}

/// The caller's feeds, newest first, with their calendars and sync log counts.
pub async fn list(
    state: &AppState,
    user: &RouteUser,
) -> Result<Vec<CalendarSubscription>, AppError> {
    let feeds = queries::owned_with_calendars(&state.db, &user.id).await?;
    let ids = feeds.iter().map(|(feed, _)| feed.id.clone()).collect();
    let counts = queries::sync_log_counts(&state.db, ids).await?;
    Ok(feeds
        .into_iter()
        .filter_map(|(feed, calendar)| {
            let sync_logs = counts.get(&feed.id).copied().unwrap_or(0);
            Some(dto(feed, calendar?, Some(sync_logs)))
        })
        .collect())
}

/// Subscribes to a feed that answers, in a new read-only calendar, and syncs it in the background.
pub async fn create(
    state: &AppState,
    user: &RouteUser,
    request: CreateSubscriptionRequest,
) -> Result<CalendarSubscription, AppError> {
    let sealed = sealed_name(
        Some(&request.encrypted_name),
        Some(request.encryption_key_version),
    )?;
    let name = "";
    if queries::by_url(&state.db, &user.id, &request.url)
        .await?
        .is_some()
    {
        return Err(AppError::field(
            "You are already subscribed to this calendar URL",
            "url",
        ));
    }
    let probed = probe(state, &user.id, &request.url)
        .await
        .map_err(|error| {
            AppError::field(
                format!(
                    "Unable to fetch or parse calendar from URL: {}",
                    error.client_message()
                ),
                "url",
            )
        })?;
    let holiday = holidays::is_national_holiday_calendar(&request.url);
    let color = request.color.unwrap_or_else(|| {
        if holiday {
            holidays::DEFAULT_COLOR
        } else {
            DEFAULT_COLOR
        }
        .into()
    });
    let transaction = state.db.begin().await?;
    let calendar =
        queries::insert_feed_calendar(&transaction, &user.id, name, sealed, &color, holiday)
            .await?;
    let interval = if holiday {
        HOLIDAY_SYNC_INTERVAL_MINUTES
    } else {
        SYNC_INTERVAL_MINUTES
    };
    let feed = queries::insert_feed(
        &transaction,
        &request.id.0,
        &calendar,
        &request.url,
        Some(&request.encrypted_url),
        interval,
    )
    .await?;
    transaction.commit().await?;
    // The first sync mirrors what the probe fetched, so the feed is requested once and its URL is not kept.
    let (background, initial) = (state.clone(), feed.clone());
    tokio::spawn(async move {
        let first = logged(&background, &initial, |log, started| {
            apply(&background, &initial, probed, log, started)
        });
        if let Err(error) = first.await {
            tracing::error!(
                subscription_id = %initial.id,
                message = redact_pii(&error.to_string()),
                "Initial sync failed for subscription"
            );
        }
    });
    Ok(dto(feed, calendar, None))
}

/// Fetches and parses the feed once, so a subscription is only created for one that answers.
async fn probe(state: &AppState, user_id: &str, url: &str) -> Result<Snapshot, AppError> {
    let response = fetch(state, url, &feed_request(None, None)).await?;
    let status = response.status;
    if !status.is_success() {
        let code = status.as_u16();
        return Err(match code {
            500.. => AppError::field(
                format!(
                    "The calendar server is currently unavailable ({code}). Please try again later or contact the calendar provider."
                ),
                "url",
            ),
            404 => AppError::NotFound(
                "Calendar not found at the provided URL. Please check the URL and try again."
                    .into(),
            ),
            401 | 403 => AppError::field(
                "Access denied to the calendar. The calendar may be private or require authentication.",
                "url",
            ),
            _ => AppError::field(
                format!("Failed to fetch calendar: {code} {}", status_text(status)),
                "url",
            ),
        });
    }
    snapshot(state, user_id, response).await
}

/// A parsed feed, with the validators and status of the response that carried it.
struct Snapshot {
    events: Vec<ParsedEvent>,
    unreadable: HashSet<Option<String>>,
    validators: (Option<String>, Option<String>),
    http_status: i32,
}

/// Reads a successful feed response in the owner's zone; one that is no calendar or holds only unreadable events is refused.
async fn snapshot(
    state: &AppState,
    user_id: &str,
    response: SafeResponse,
) -> Result<Snapshot, AppError> {
    let timezone = queries::user_timezone(&state.db, user_id).await?;
    let mut parsed = parse::subscription(text(response.body), timezone).await?;
    if !parsed.calendar || (parsed.events.is_empty() && !parsed.unreadable.is_empty()) {
        return Err(AppError::field("The calendar feed is invalid", "url"));
    }
    for event in &mut parsed.events {
        if let Some(people) = &mut event.participants {
            people.truncate(crate::http::schemas::MAX_EVENT_PARTICIPANTS);
        }
    }
    Ok(Snapshot {
        events: parsed.events,
        unreadable: parsed.unreadable,
        validators: (
            header(&response.headers, ETAG),
            header(&response.headers, LAST_MODIFIED),
        ),
        http_status: i32::from(response.status.as_u16()),
    })
}

/// Renames, recolors, pauses or re-times a feed; name and color also change its calendar.
pub async fn update(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: UpdateSubscriptionRequest,
) -> Result<CalendarSubscription, AppError> {
    let transaction = state.db.begin().await?;
    let Some((feed, calendar)) = queries::owned_for_update(&transaction, id, &user.id).await?
    else {
        return Err(AppError::NotFound(NOT_FOUND.into()));
    };
    if let Some(expected) = &request.expected_name_revision
        && *expected != name_revision(&feed, &calendar)
    {
        return Err(AppError::Conflict(
            "The calendar name changed on another device. Try again.".into(),
        ));
    }
    let sealed = sealed_name(
        request.encrypted_name.as_deref(),
        request.encryption_key_version,
    )?;
    let changes = FeedChanges {
        sealed,
        color: request.color.as_deref(),
        is_active: request.is_active,
        sync_interval_minutes: request.sync_interval_minutes,
        sealed_url: request.encrypted_url.as_deref(),
    };
    let (feed, calendar) = queries::update_feed(&transaction, feed, calendar, changes).await?;
    transaction.commit().await?;
    Ok(dto(feed, calendar, None))
}

/// Deletes a feed; with `delete_events` its events and calendar go too, otherwise both become ordinary.
pub async fn delete(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    delete_events: bool,
) -> Result<DeleteSubscriptionResponse, AppError> {
    let Some(feed) = queries::owned(&state.db, id, &user.id).await? else {
        return Err(AppError::NotFound(NOT_FOUND.into()));
    };
    if delete_events {
        queries::delete_feed_events(&state.db, &feed.id).await?;
        queries::delete_feed(&state.db, &feed.id).await?;
        queries::delete_sync_only_calendar(&state.db, &feed.calendar_id, &user.id).await?;
    } else {
        queries::detach_feed_events(&state.db, &feed.id).await?;
        queries::release_calendar(&state.db, &feed.calendar_id, &user.id).await?;
        queries::delete_feed(&state.db, &feed.id).await?;
    }
    Ok(DeleteSubscriptionResponse { success: true })
}

/// Syncs one of the caller's feeds now, paused or not; a sealed feed syncs from the URL its client sent, which is never stored.
pub async fn sync(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    url: Option<String>,
) -> Result<SubscriptionSyncResult, AppError> {
    let Some(feed) = queries::owned(&state.db, id, &user.id).await? else {
        return Err(AppError::NotFound(NOT_FOUND.into()));
    };
    let url = match (feed.encrypted_url.is_some(), url) {
        (false, _) => feed.url.clone(),
        (true, Some(url)) => url,
        (true, None) => {
            return Err(AppError::field(
                "Update the app to sync this calendar.",
                "url",
            ));
        }
    };
    sync_feed(state, &feed, &url).await
}

fn elapsed_ms(started: Instant) -> i32 {
    i32::try_from(started.elapsed().as_millis()).unwrap_or(i32::MAX)
}

/// `syncCalendarSubscription`: mirrors the feed into its calendar; every attempt leaves a sync log and stamps the feed, and a failure is also returned.
pub async fn sync_feed(
    state: &AppState,
    feed: &calendar_subscription::Model,
    url: &str,
) -> Result<SubscriptionSyncResult, AppError> {
    logged(state, feed, |log, started| {
        mirror(state, feed, url, log, started)
    })
    .await
}

/// Runs one sync attempt under a new sync log; a failure is recorded on the log and the feed, then returned.
async fn logged<F>(
    state: &AppState,
    feed: &calendar_subscription::Model,
    attempt: impl FnOnce(calendar_sync_log::Model, Instant) -> F,
) -> Result<SubscriptionSyncResult, AppError>
where
    F: Future<Output = Result<SubscriptionSyncResult, AppError>>,
{
    let log = queries::start_sync_log(&state.db, &feed.id).await?;
    let started = Instant::now();
    match attempt(log.clone(), started).await {
        Ok(result) => Ok(result),
        Err(error) => {
            let message = error.client_message();
            let outcome = SyncOutcome {
                error_message: Some(message.clone()),
                added: 0,
                updated: 0,
                deleted: 0,
                duration_ms: elapsed_ms(started),
                http_status: None,
            };
            queries::finish_sync_log(&state.db, log, outcome).await?;
            queries::record_sync(&state.db, &feed.id, Some(message), None).await?;
            Err(error)
        }
    }
}

async fn mirror(
    state: &AppState,
    feed: &calendar_subscription::Model,
    url: &str,
    log: calendar_sync_log::Model,
    started: Instant,
) -> Result<SubscriptionSyncResult, AppError> {
    let request = feed_request(feed.etag.as_deref(), feed.last_modified.as_deref());
    let response = fetch(state, url, &request).await?;
    let status = response.status;
    if status == StatusCode::NOT_MODIFIED {
        let outcome = SyncOutcome {
            error_message: None,
            added: 0,
            updated: 0,
            deleted: 0,
            duration_ms: elapsed_ms(started),
            http_status: Some(304),
        };
        queries::finish_sync_log(&state.db, log, outcome).await?;
        queries::record_sync(&state.db, &feed.id, None, None).await?;
        return Ok(SubscriptionSyncResult {
            status: SyncStatus::Success,
            message: Some("Calendar not modified, no sync needed".into()),
            events_added: None,
            events_updated: None,
            events_deleted: None,
            errors: None,
        });
    }
    if !status.is_success() {
        return Err(AppError::field(
            format!("HTTP {}: {}", status.as_u16(), status_text(status)),
            "url",
        ));
    }
    let fetched = snapshot(state, &feed.user_id, response).await?;
    apply(state, feed, fetched, log, started).await
}

/// Mirrors a parsed feed into its calendar under the feed lock, then stamps the feed and the log.
async fn apply(
    state: &AppState,
    feed: &calendar_subscription::Model,
    fetched: Snapshot,
    log: calendar_sync_log::Model,
    started: Instant,
) -> Result<SubscriptionSyncResult, AppError> {
    let mirror = state.db.begin().await?;
    queries::lock_feed_mirror(&mirror, &feed.id).await?;
    let counts = reconcile(&mirror, feed, &fetched).await?;
    queries::record_sync(&mirror, &feed.id, None, Some(fetched.validators)).await?;
    mirror.commit().await?;
    let outcome = SyncOutcome {
        error_message: None,
        added: counts.added,
        updated: counts.updated,
        deleted: counts.deleted,
        duration_ms: elapsed_ms(started),
        http_status: Some(fetched.http_status),
    };
    queries::finish_sync_log(&state.db, log, outcome).await?;
    Ok(SubscriptionSyncResult {
        status: SyncStatus::Success,
        message: None,
        events_added: Some(i64::from(counts.added)),
        events_updated: Some(i64::from(counts.updated)),
        events_deleted: Some(i64::from(counts.deleted)),
        errors: None,
    })
}

#[derive(Default)]
struct Counts {
    added: i32,
    updated: i32,
    deleted: i32,
}

/// A parsed file's people as the participant sync takes them.
pub(crate) fn participant_inputs(participants: Option<&[Participant]>) -> Vec<ParticipantInput> {
    participants
        .unwrap_or_default()
        .iter()
        .map(|participant| ParticipantInput {
            email: participant.email.clone(),
            display_name: participant.display_name.clone(),
            role: participant.role,
            status: participant.status,
        })
        .collect()
}

pub(crate) fn stored_participants(rows: &[event_participant::Model]) -> Vec<StoredParticipant<'_>> {
    rows.iter()
        .map(|row| StoredParticipant {
            email: &row.email,
            display_name: row.display_name.as_deref(),
            role: &row.role,
            status: &row.status,
        })
        .collect()
}

pub(crate) fn stored(event: &calendar_event::Model) -> StoredEvent<'_> {
    StoredEvent {
        title: &event.title,
        description: event.description.as_deref(),
        start: event.start,
        end: event.end,
        all_day: event.all_day,
        location: event.location.as_deref(),
        recurrence: event.recurrence.as_deref(),
        timezone: &event.timezone,
    }
}

/// Creates new feed events, updates changed ones and deletes those the feed dropped, never one it still lists unreadably; a UID-less stored event keys on `""`.
async fn reconcile<C: ConnectionTrait>(
    db: &C,
    feed: &calendar_subscription::Model,
    fetched: &Snapshot,
) -> Result<Counts, AppError> {
    let events = &fetched.events;
    let current = queries::feed_events(db, &feed.id).await?;
    let ids = current.iter().map(|event| event.id.clone()).collect();
    let people = events_queries::participants_by_event(db, ids).await?;
    let by_uid = rows_by_uid(current);
    let incoming: HashSet<&str> = events.iter().map(|event| event.uid.as_str()).collect();
    let mut counts = Counts::default();
    for parsed in events {
        let Some(existing) = by_uid.get(&parsed.uid) else {
            let row = parse::to_new_event(parsed, &feed.user_id, &feed.calendar_id, Some(&feed.id));
            let created = queries::insert_event(db, row).await?;
            let inputs = participant_inputs(parsed.participants.as_deref());
            if !inputs.is_empty() {
                participants::sync(db, &created.id, &inputs, None).await?;
            }
            counts.added += 1;
            continue;
        };
        let changed = parse::is_modified(&stored(existing), parsed);
        let rows = stored_participants(people.get(&existing.id).map_or(&[], Vec::as_slice));
        let people_changed = parse::participants_differ(&rows, parsed.participants.as_deref());
        if changed {
            queries::update_feed_event(db, existing.clone(), parsed).await?;
        }
        if people_changed {
            let inputs = participant_inputs(parsed.participants.as_deref());
            participants::sync(db, &existing.id, &inputs, None).await?;
        }
        if changed || people_changed {
            counts.updated += 1;
        }
    }
    // An override's unreadable RECURRENCE-ID leaves only its UID, so that keeps the whole series; without a UID it could be any event.
    let unreadable = |uid: &str| {
        let source = uid.split("::RECURRENCE::").next().unwrap_or(uid);
        [None, Some(uid.to_owned()), Some(source.to_owned())]
            .iter()
            .any(|lost| fetched.unreadable.contains(lost))
    };
    let dropped: Vec<String> = by_uid
        .iter()
        .filter(|(uid, _)| !incoming.contains(uid.as_str()) && !unreadable(uid))
        .map(|(_, event)| event.id.clone())
        .collect();
    if !dropped.is_empty() {
        counts.deleted = i32::try_from(dropped.len()).unwrap_or(i32::MAX);
        for ids in dropped.chunks(10_000) {
            queries::delete_events(db, ids).await?;
        }
    }
    // The rows read above are still the feed's rows when this sync wrote none.
    let rows = if counts.added == 0 && counts.updated == 0 && counts.deleted == 0 {
        by_uid
    } else {
        rows_by_uid(queries::feed_events(db, &feed.id).await?)
    };
    link_series(db, &rows, events).await?;
    Ok(counts)
}

/// Rows of `events` (and their series) by UID, as `link_series` takes them.
pub(crate) fn rows_by_uid(
    rows: Vec<calendar_event::Model>,
) -> HashMap<String, calendar_event::Model> {
    rows.into_iter()
        .map(|row| (row.external_id.clone().unwrap_or_default(), row))
        .collect()
}

/// Overrides among `rows` hang under their series, and a series' EXDATEs and overrides become its exceptions, so the list shows each occurrence once. A file without the series' master only adds its overrides.
pub(crate) async fn link_series<C: ConnectionTrait>(
    db: &C,
    rows: &HashMap<String, calendar_event::Model>,
    events: &[ParsedEvent],
) -> Result<(), AppError> {
    let series_of = |uid: &str| rows.get(uid).filter(|row| row.recurrence.is_some());
    let masters: HashMap<&str, &ParsedEvent> = events
        .iter()
        .filter(|parsed| parsed.recurrence.is_some())
        .filter_map(|parsed| series_of(&parsed.uid).map(|row| (row.id.as_str(), parsed)))
        .collect();
    let mut overrides: HashMap<&str, Vec<(time::PrimitiveDateTime, String)>> = HashMap::new();
    for parsed in events {
        let (Some(at), Some(row)) = (parsed.occurrence, rows.get(&parsed.uid)) else {
            continue;
        };
        let series = series_of(&parsed.source_uid);
        let parent = series.map(|series| series.id.clone());
        if row.parent_event_id != parent {
            queries::set_parent(db, row.clone(), parent).await?;
        }
        if let Some(series) = series {
            overrides
                .entry(series.id.as_str())
                .or_default()
                .push((at, row.id.clone()));
        }
    }
    let series: Vec<&calendar_event::Model> = rows
        .values()
        .filter(|row| row.recurrence.is_some())
        .collect();
    if series.is_empty() {
        return Ok(());
    }
    let mut stored: HashMap<String, queries::ExceptionSet> = HashMap::new();
    for exception in
        events_queries::exceptions(db, series.iter().map(|row| row.id.clone()).collect()).await?
    {
        stored.entry(exception.parent_event_id).or_default().push((
            exception.exception_date,
            exception.r#type,
            exception.modified_event_id,
        ));
    }
    for row in series {
        let have = stored.remove(&row.id).unwrap_or_default();
        // By date: an override of an excluded occurrence still shows, once.
        let mut dates: std::collections::BTreeMap<
            time::PrimitiveDateTime,
            (String, Option<String>),
        > = std::collections::BTreeMap::new();
        let master = masters.get(row.id.as_str());
        if let Some(master) = master {
            for at in &master.excluded_dates {
                dates.insert(*at, ("deleted".into(), None));
            }
        }
        // A master is authoritative for EXDATEs; overrides from earlier files stay while their rows do.
        for (at, kind, modified) in &have {
            if master.is_none() || modified.is_some() {
                dates.insert(*at, (kind.clone(), modified.clone()));
            }
        }
        for (at, id) in overrides.remove(row.id.as_str()).unwrap_or_default() {
            dates.insert(at, ("modified".into(), Some(id)));
        }
        let wanted: queries::ExceptionSet = dates
            .into_iter()
            .map(|(at, (kind, modified))| (at, kind, modified))
            .collect();
        if have != wanted {
            queries::replace_exceptions(db, &row.id, wanted).await?;
        }
    }
    Ok(())
}

/// The caller's calendar an import writes into: it must be their own and not managed by a feed.
async fn import_target(
    db: &impl ConnectionTrait,
    user: &RouteUser,
    calendar_id: &str,
) -> Result<calendar::Model, AppError> {
    let Some(calendar) = queries::lock_import_calendar(db, &user.id, calendar_id).await? else {
        return Err(AppError::NotFound(CALENDAR_NOT_FOUND.into()));
    };
    if !crate::events::service::is_writable(&calendar) {
        return Err(AppError::field(
            "Cannot import events into a read-only calendar.",
            "calendarId",
        ));
    }
    Ok(calendar)
}

/// `new Date(iso)` of an instant the schema already checked.
fn stored_instant(value: &Timestamp) -> Result<time::PrimitiveDateTime, AppError> {
    instant::parse_js_date(&value.0)
        .and_then(instant::from_unix_millis)
        .ok_or_else(|| AppError::validation("Invalid datetime"))
}

/// Series import before their overrides, in one transaction; only ciphertext and keyed ids are stored.
pub async fn import_ics(
    state: &AppState,
    user: &RouteUser,
    request: EncryptedIcsImportRequest,
) -> Result<ImportIcsResponse, AppError> {
    for entry in &request.encrypted_events {
        require_bound_content(Some(&entry.encrypted_content), entry.encryption_key_version)?;
        if let Some(rule) = entry.recurrence.as_deref().filter(|rule| !rule.is_empty()) {
            assert_recurrence(rule)?;
        }
    }
    let calendar_id = request.calendar_id.0.as_str();
    let mut entries: Vec<_> = request.encrypted_events.iter().collect();
    entries.sort_by_key(|entry| entry.series_external_id.is_some());
    let transaction = state.db.begin().await?;
    // A calendar lock prevents duplicate keyed IDs when multiple devices import together.
    import_target(&transaction, user, calendar_id).await?;
    let named = entries
        .iter()
        .flat_map(|entry| [Some(&entry.external_id), entry.series_external_id.as_ref()])
        .flatten()
        .cloned()
        .collect();
    // A series may have arrived in an earlier request, so the calendar is asked once for every id this one names.
    let mut existing = HashSet::new();
    let mut series = HashMap::new();
    for (external_id, id, recurs) in
        queries::imported_events(&transaction, &user.id, calendar_id, named).await?
    {
        if recurs {
            series.insert(external_id.clone(), id);
        }
        existing.insert(external_id);
    }
    let mut created = 0;
    let mut errors = Vec::new();
    for entry in entries {
        if existing.contains(&entry.external_id) {
            if !request.skip_existing {
                errors.push("An event already exists in this calendar.".to_owned());
            }
            continue;
        }
        let parent = match entry.series_external_id.as_ref() {
            Some(external_id) => {
                let Some(parent) = series.get(external_id) else {
                    errors.push("An occurrence could not be linked to its series.".to_owned());
                    continue;
                };
                Some(parent.clone())
            }
            None => None,
        };
        let mut row = calendar_event::ActiveModel {
            user_id: Set(user.id.clone()),
            calendar_id: Set(calendar_id.to_owned()),
            external_id: Set(Some(entry.external_id.clone())),
            title: Set(String::new()),
            description: Set(None),
            location: Set(None),
            encrypted_content: Set(Some(entry.encrypted_content.clone())),
            encryption_state: Set("encrypted".into()),
            encryption_key_version: Set(entry
                .encryption_key_version
                .unwrap_or(BOUND_EVENT_CONTENT_VERSION)),
            start: Set(stored_instant(&entry.start)?),
            end: Set(stored_instant(&entry.end)?),
            all_day: Set(entry.all_day),
            timezone: Set(entry.timezone.clone()),
            recurrence: Set(if parent.is_some() {
                None
            } else {
                let rule = entry.recurrence.clone();
                rule.map(|rule| in_zone(rule, &entry.timezone))
            }),
            parent_event_id: Set(parent.clone()),
            ..Default::default()
        };
        row.id = Set(entry.id.0.clone());
        let event = events_queries::insert(&transaction, row).await?;
        existing.insert(entry.external_id.clone());
        if event.recurrence.is_some() {
            series.insert(entry.external_id.clone(), event.id.clone());
        }
        let excluded = entry
            .excluded_dates
            .iter()
            .flatten()
            .map(|date| Ok((stored_instant(date)?, "deleted".to_owned(), None)))
            .collect::<Result<_, AppError>>()?;
        queries::insert_exceptions(&transaction, &event.id, excluded).await?;
        if let (Some(parent), Some(date)) = (&parent, &entry.occurrence_date) {
            queries::upsert_modified_exception(
                &transaction,
                parent,
                stored_instant(date)?,
                &event.id,
            )
            .await?;
        }
        created += 1;
    }
    transaction.commit().await?;
    Ok(ImportIcsResponse {
        success: true,
        events_created: created,
        events_total: request.encrypted_events.len() as i64,
        errors: (!errors.is_empty()).then_some(errors),
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use axum::Router;
    use axum::http::header;
    use axum::response::IntoResponse;
    use axum::routing::get;
    use sea_orm::Statement;

    use super::*;
    use crate::config::Config;
    use crate::db::scratch::ScratchDatabase;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    const FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:feed-1@example.com\r\nDTSTAMP:20261001T000000Z\r\nDTSTART:20261101T090000Z\r\nDTEND:20261101T100000Z\r\nSUMMARY:Planning\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    const SERIES_FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n\
        BEGIN:VEVENT\r\nUID:weekly@example.com\r\nDTSTART:20991102T090000Z\r\nDTEND:20991102T100000Z\r\nSUMMARY:Weekly\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20991109T090000Z\r\nEND:VEVENT\r\n\
        BEGIN:VEVENT\r\nUID:weekly@example.com\r\nRECURRENCE-ID:20991116T090000Z\r\nDTSTART:20991116T140000Z\r\nDTEND:20991116T150000Z\r\nSUMMARY:Moved\r\nEND:VEVENT\r\n\
        BEGIN:VEVENT\r\nUID:daily@example.com\r\nDTSTART;VALUE=DATE:20991102\r\nSUMMARY:Daily\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEXDATE;VALUE=DATE:20991103\r\nEND:VEVENT\r\n\
        END:VCALENDAR\r\n";

    /// Non-ASCII where the parser once sliced bytes: a VTIMEZONE weekday and an `X-` property name.
    const MALFORMED_FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n\
        BEGIN:VTIMEZONE\r\nTZID:Snow time\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=☃\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n\
        BEGIN:VEVENT\r\nUID:snow@example.com\r\nDTSTART;TZID=Snow time:20261101T090000\r\nSUMMARY:Snow\r\n€X-A:1\r\nEND:VEVENT\r\n\
        END:VCALENDAR\r\n";

    /// A scratch database with one user, and a feed server that safe fetch may reach.
    pub(crate) struct Fixture {
        pub state: AppState,
        pub user: RouteUser,
        pub origin: String,
        _database: ScratchDatabase,
    }

    async fn feed_server() -> String {
        let app = Router::new()
            .route(
                "/feed.ics",
                get(|| async { ([(header::ETAG, "\"v1\"")], FEED).into_response() }),
            )
            .route("/series.ics", get(|| async { SERIES_FEED.into_response() }))
            .route(
                "/malformed.ics",
                get(|| async { MALFORMED_FEED.into_response() }),
            )
            .route(
                "/missing.ics",
                get(|| async { StatusCode::NOT_FOUND.into_response() }),
            )
            .route(
                "/slow.ics",
                get(|| async {
                    tokio::time::sleep(FETCH_TIMEOUT + Duration::from_secs(1)).await;
                    FEED.into_response()
                }),
            )
            .route(
                "/private-redirect",
                get(|| async {
                    (
                        StatusCode::FOUND,
                        [(header::LOCATION, "http://10.0.0.1/feed.ics")],
                    )
                        .into_response()
                }),
            );
        format!("http://feeds.test:{}", serve(app).await)
    }

    pub(crate) async fn fixture() -> Fixture {
        let database = ScratchDatabase::create().await;
        let url = database.url.clone();
        let config = Config::from_lookup(|name| match name {
            "DATABASE_URL" => Some(url.clone()),
            "BETTER_AUTH_SECRET" => Some("solace-test-auth-secret-0123456789abcdef".into()),
            _ => Config::test_value(name),
        })
        .unwrap();
        let mut state = AppState::new(config, database.db.clone()).unwrap();
        state.safe_fetch = safe_fetch(public_lookup());
        let user = RouteUser {
            id: "feed-test-user".into(),
            email: "feed-test@example.com".into(),
            name: "Feed Test".into(),
        };
        let fixture = Fixture {
            state,
            user,
            origin: feed_server().await,
            _database: database,
        };
        fixture
            .sql(
                "INSERT INTO \"user\" (id, name, email, email_verified, created_at, updated_at) \
                 VALUES ('feed-test-user', 'Feed Test', 'feed-test@example.com', true, now(), now())",
            )
            .await;
        fixture
    }

    impl Fixture {
        /// A feed of the test server at `path`, last synced `synced_minutes_ago` (never when `None`).
        pub(crate) async fn feed(
            &self,
            path: &str,
            synced_minutes_ago: Option<i64>,
            interval_minutes: i32,
        ) -> calendar_subscription::Model {
            let db = &self.state.db;
            let calendar = queries::insert_feed_calendar(
                db,
                &self.user.id,
                "Feed",
                None,
                DEFAULT_COLOR,
                false,
            )
            .await
            .unwrap();
            // A feed URL is unique per user, so each feed gets its own query.
            let url = format!("{}{path}?feed={}", self.origin, crate::db::cuid());
            let feed = queries::insert_feed(
                db,
                &crate::db::cuid(),
                &calendar,
                &url,
                None,
                interval_minutes,
            )
            .await
            .unwrap();
            if let Some(minutes) = synced_minutes_ago {
                self.sql(&format!(
                    "UPDATE calendar_subscription SET last_sync_at = now() - make_interval(mins => {minutes}) WHERE id = '{}'",
                    feed.id
                ))
                .await;
            }
            feed
        }

        pub(crate) async fn sql(&self, sql: &str) {
            self.state.db.execute_unprepared(sql).await.unwrap();
        }

        /// The `(status, error message)` of every sync log of a feed, oldest first.
        pub(crate) async fn logs(&self, subscription_id: &str) -> Vec<(String, Option<String>)> {
            let db = &self.state.db;
            let sql = format!(
                "SELECT status, error_message FROM calendar_sync_log WHERE subscription_id = '{subscription_id}' ORDER BY started_at"
            );
            db.query_all_raw(Statement::from_string(db.get_database_backend(), sql))
                .await
                .unwrap()
                .iter()
                .map(|row| {
                    (
                        row.try_get("", "status").unwrap(),
                        row.try_get("", "error_message").unwrap(),
                    )
                })
                .collect()
        }

        /// `(last_sync_status, last_error_message, etag)` of a feed.
        pub(crate) async fn feed_state(
            &self,
            id: &str,
        ) -> (String, Option<String>, Option<String>) {
            let db = &self.state.db;
            let sql = format!(
                "SELECT last_sync_status, last_error_message, etag FROM calendar_subscription WHERE id = '{id}'"
            );
            let row = db
                .query_one_raw(Statement::from_string(db.get_database_backend(), sql))
                .await
                .unwrap()
                .unwrap();
            (
                row.try_get("", "last_sync_status").unwrap(),
                row.try_get("", "last_error_message").unwrap(),
                row.try_get("", "etag").unwrap(),
            )
        }
    }

    #[tokio::test]
    async fn create_fetches_with_the_redirect_time_and_size_caps() {
        let request = feed_request(None, None);
        assert_eq!(
            (request.max_redirects, request.timeout, request.max_bytes),
            (5, Duration::from_secs(10), 15 * 1024 * 1024)
        );
        assert_eq!(request.headers[ACCEPT], "text/calendar,text/plain,*/*");
        assert!(request.headers.get(IF_NONE_MATCH).is_none());
        let conditional = feed_request(Some("\"v1\""), Some("Sun, 01 Nov 2026 09:00:00 GMT"));
        assert_eq!(conditional.headers[IF_NONE_MATCH], "\"v1\"");
        assert_eq!(
            conditional.headers[IF_MODIFIED_SINCE],
            "Sun, 01 Nov 2026 09:00:00 GMT"
        );

        let fixture = fixture().await;
        let request = CreateSubscriptionRequest {
            id: "0123456789abcdef0123456789abcdef".to_owned().into(),

            encrypted_name: "sealed-name".into(),
            encryption_key_version: 1,
            url: format!("{}/private-redirect", fixture.origin),
            encrypted_url: "sealed-url".into(),
            color: None,
        };
        let refused = create(&fixture.state, &fixture.user, request)
            .await
            .unwrap_err();
        assert_eq!(
            refused.client_message(),
            "Unable to fetch or parse calendar from URL: URLs pointing to internal or private networks are not allowed"
        );
        assert!(
            list(&fixture.state, &fixture.user)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn a_sealed_name_is_stored_only_as_ciphertext_on_the_mirrored_calendar() {
        let fixture = fixture().await;
        let request = CreateSubscriptionRequest {
            id: "0123456789abcdef0123456789abcdef".to_owned().into(),

            encrypted_name: "sealed-name".into(),
            encryption_key_version: 2,
            url: format!("{}/feed.ics", fixture.origin),
            encrypted_url: "sealed-url".into(),
            color: None,
        };
        let created = create(&fixture.state, &fixture.user, request)
            .await
            .unwrap();
        assert_eq!(created.id.0, "0123456789abcdef0123456789abcdef");
        assert_eq!(created.name, "");
        assert_eq!(
            (
                created.calendar.name.as_str(),
                created.calendar.encrypted_name.as_deref(),
                created.calendar.encryption_state.as_str(),
                created.calendar.encryption_key_version,
                created.calendar.blind_index_tokens.as_deref(),
            ),
            ("", Some("sealed-name"), "encrypted", 2, None)
        );
        let (feed, calendar) =
            queries::owned_with_calendar(&fixture.state.db, &created.id.0, &fixture.user.id)
                .await
                .unwrap()
                .unwrap();
        let calendar = calendar.unwrap();
        assert_eq!((feed.name.as_str(), calendar.name.as_str()), ("", ""));
        assert_eq!(calendar.encrypted_name.as_deref(), Some("sealed-name"));
    }

    #[tokio::test]
    async fn sync_timeout_is_recorded_on_the_log_and_the_feed() {
        let fixture = fixture().await;
        let feed = fixture.feed("/slow.ics", None, 15).await;
        let message = "Calendar request timed out after 10 seconds";
        let error = sync_feed(&fixture.state, &feed, &feed.url)
            .await
            .unwrap_err();
        assert_eq!(error.client_message(), message);
        assert_eq!(
            fixture.logs(&feed.id).await,
            [("error".to_owned(), Some(message.to_owned()))]
        );
        assert_eq!(
            fixture.feed_state(&feed.id).await,
            ("error".to_owned(), Some(message.to_owned()), None)
        );
    }

    #[tokio::test]
    async fn synced_series_skip_their_excluded_and_overridden_occurrences() {
        let fixture = fixture().await;
        let feed = fixture.feed("/series.ics", None, 15).await;
        let starts = || async {
            crate::events::listing::list(
                &fixture.state,
                &fixture.user,
                "2099-11-01T00:00:00.000Z",
                "2099-11-30T23:59:59.000Z",
            )
            .await
            .unwrap()
            .events
            .into_iter()
            .map(|event| (event.title, event.start.0))
            .collect::<Vec<_>>()
        };
        let exceptions = || async {
            let db = &fixture.state.db;
            db.query_all_raw(Statement::from_string(
                db.get_database_backend(),
                "SELECT id FROM recurrence_exception ORDER BY id".to_owned(),
            ))
            .await
            .unwrap()
            .iter()
            .map(|row| row.try_get::<String>("", "id").unwrap())
            .collect::<Vec<_>>()
        };
        sync_feed(&fixture.state, &feed, &feed.url).await.unwrap();
        let expected = [
            ("Daily", "2099-11-02T00:00:00.000Z"),
            ("Weekly", "2099-11-02T09:00:00.000Z"),
            ("Daily", "2099-11-04T00:00:00.000Z"),
            ("Moved", "2099-11-16T14:00:00.000Z"),
            ("Weekly", "2099-11-23T09:00:00.000Z"),
        ]
        .map(|(title, start)| (title.to_owned(), start.to_owned()));
        assert_eq!(starts().await, expected);
        let first = exceptions().await;
        assert_eq!(first.len(), 3, "two EXDATEs and one override");
        sync_feed(&fixture.state, &feed, &feed.url).await.unwrap();
        assert_eq!(starts().await, expected);
        assert_eq!(
            exceptions().await,
            first,
            "an unchanged feed rewrites nothing"
        );
    }

    #[tokio::test]
    async fn a_sync_mirrors_the_feed_and_keeps_its_validators() {
        let fixture = fixture().await;
        let feed = fixture.feed("/feed.ics", None, 15).await;
        let first = sync_feed(&fixture.state, &feed, &feed.url).await.unwrap();
        assert_eq!(
            (
                first.events_added,
                first.events_updated,
                first.events_deleted
            ),
            (Some(1), Some(0), Some(0))
        );
        assert_eq!(
            fixture.feed_state(&feed.id).await,
            ("success".to_owned(), None, Some("\"v1\"".to_owned()))
        );
        let again = sync_feed(&fixture.state, &feed, &feed.url).await.unwrap();
        assert_eq!(
            (
                again.events_added,
                again.events_updated,
                again.events_deleted
            ),
            (Some(0), Some(0), Some(0))
        );
    }

    #[tokio::test]
    async fn a_sealed_create_stores_only_the_ciphertext_and_syncs_through_the_request_url() {
        let fixture = fixture().await;
        let request = CreateSubscriptionRequest {
            id: "0123456789abcdef0123456789abcdef".to_owned().into(),

            encrypted_name: "sealed-name".into(),
            encryption_key_version: 1,
            url: format!("{}/feed.ics?private=token", fixture.origin),
            encrypted_url: "sealed-url".into(),
            color: None,
        };
        let created = create(&fixture.state, &fixture.user, request)
            .await
            .unwrap();
        let placeholder = format!("sealed:{}", created.id.0);
        assert_eq!(
            (created.url.as_str(), created.encrypted_url.as_deref()),
            (placeholder.as_str(), Some("sealed-url"))
        );
        let db = &fixture.state.db;
        let stored = queries::owned(db, &created.id.0, &fixture.user.id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            (stored.url.as_str(), stored.encrypted_url.as_deref()),
            (placeholder.as_str(), Some("sealed-url"))
        );
        for _ in 0..400 {
            if fixture.feed_state(&created.id.0).await.0 != "pending" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(fixture.feed_state(&created.id.0).await.0, "success");
        assert_eq!(
            queries::feed_events(db, &created.id.0).await.unwrap().len(),
            1,
            "the initial sync mirrored the feed through the transient URL"
        );
    }

    #[tokio::test]
    async fn sealed_feeds_are_never_due_for_the_background_sync() {
        let fixture = fixture().await;
        let readable = fixture.feed("/feed.ics", None, 15).await;
        let sealed = fixture.feed("/feed.ics", None, 15).await;
        fixture
            .sql(&format!(
                "UPDATE calendar_subscription SET encrypted_url = 'sealed-url', url = 'sealed:{0}' WHERE id = '{0}'",
                sealed.id
            ))
            .await;
        let due: Vec<String> = queries::due(&fixture.state.db, instant::now())
            .await
            .unwrap()
            .into_iter()
            .map(|feed| feed.id)
            .collect();
        assert_eq!(due, [readable.id]);
    }
}
