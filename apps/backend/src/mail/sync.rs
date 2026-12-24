//! `MailSyncService`: JMAP deltas since the stored state, read as the mailbox owner, with invitation auto-filing on the way.

mod routes;

pub use routes::routes;

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use solace_api_types::events::InvitationImportSummary;
use solace_api_types::mail::{MailCalendarImportSummary, MailSyncCollection, MailSyncResult};

use super::queries::{self, States};
use crate::db::entities::mail_jmap_sync_state;
use crate::error::AppError;
use crate::instant;
use crate::integrations::stalwart::{jmap, method_response};
use crate::invitations::service::{MailEmail, ingest_from_emails};
use crate::state::AppState;
use crate::telemetry::{log_ref, redact_pii};

const CORE_MAIL_CAPABILITIES: [&str; 2] =
    ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
const CACHE_TTL: Duration = Duration::from_secs(60);
/// Past this many entries a write first drops the expired ones, so the caches stay bounded by active mailboxes.
const CACHE_SWEEP_AT: usize = 4096;
const RECENT_INBOUND_BACKUP_WINDOW_MS: i64 = 5 * 60 * 1000;
const MAX_CHANGE_PAGES: usize = 25;
/// Keep webhook bursts and accumulated changes below Stalwart's 500-object get limit.
const GET_BATCH_SIZE: usize = 256;
const HEADER_PROPERTIES: [&str; 9] = [
    "id",
    "threadId",
    "mailboxIds",
    "from",
    "subject",
    "receivedAt",
    "keywords",
    "header:Authentication-Results:asText:all",
    "header:X-Solace-SimpleLogin:asText",
];
// A synced body can open without another Email/get, so it carries every header the readers use to answer, warn and verify.
const FULL_PROPERTIES: [&str; 30] = [
    "id",
    "blobId",
    "size",
    "threadId",
    "messageId",
    "inReplyTo",
    "references",
    "mailboxIds",
    "from",
    "replyTo",
    "subject",
    "receivedAt",
    "keywords",
    "to",
    "cc",
    "bcc",
    "header:Authentication-Results:asText:all",
    "header:Auto-Submitted:asText",
    "header:Delivered-To:asAddresses:all",
    "header:X-Original-To:asAddresses:all",
    "header:X-Solace-SimpleLogin:asText",
    "header:X-SimpleLogin-Envelope-To:asAddresses",
    "header:X-SimpleLogin-Unsub-Behaviour:asText",
    "header:List-Unsubscribe:asURLs",
    "header:List-Unsubscribe-Post:asText",
    "bodyStructure",
    "bodyValues",
    "textBody",
    "htmlBody",
    "attachments",
];
const MAILBOX_PROPERTIES: [&str; 5] = ["id", "name", "role", "parentId", "sortOrder"];
const THREAD_PROPERTIES: [&str; 2] = ["id", "emailIds"];

/// A 60 s cache, like the TypeScript `Map`s.
struct Ttl<T>(Mutex<HashMap<String, (Instant, T)>>);

impl<T> Default for Ttl<T> {
    fn default() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

impl<T: Clone> Ttl<T> {
    fn get(&self, key: &str) -> Option<T> {
        let mut entries = self.0.lock().ok()?;
        match entries.get(key) {
            Some((expires, value)) if *expires > Instant::now() => Some(value.clone()),
            Some(_) => {
                entries.remove(key);
                None
            }
            None => None,
        }
    }

    fn put(&self, key: String, value: T) -> T {
        if let Ok(mut entries) = self.0.lock() {
            if entries.len() >= CACHE_SWEEP_AT {
                let now = Instant::now();
                entries.retain(|_, (expires, _)| *expires > now);
            }
            entries.insert(key, (Instant::now() + CACHE_TTL, value.clone()));
        }
        value
    }

    fn remove(&self, key: &str) {
        if let Ok(mut entries) = self.0.lock() {
            entries.remove(key);
        }
    }
}

/// The Solace user a mailbox belongs to, whose mail token every JMAP call for it uses.
#[derive(Clone)]
pub struct Owner {
    pub user_id: String,
    pub email: String,
}

#[derive(Clone)]
struct Directory {
    id: String,
    account_id: String,
}

/// The mailbox authorizations, stored states and owners sync looked up in the last minute, held in `AppState`.
#[derive(Default)]
pub struct SyncCache {
    directory: Ttl<Directory>,
    sync_state: Ttl<Option<mail_jmap_sync_state::Model>>,
    owner: Ttl<Owner>,
}

fn cache_owner(state: &AppState, account_id: &str, user_id: &str, email: &str) {
    state.mail_sync.owner.put(
        account_id.to_owned(),
        Owner {
            user_id: user_id.to_owned(),
            email: email.to_owned(),
        },
    );
}

fn cache_directory(state: &AppState, user_id: &str, id: &str, account_id: &str) -> Directory {
    state.mail_sync.directory.put(
        format!("{user_id}:{account_id}"),
        Directory {
            id: id.to_owned(),
            account_id: account_id.to_owned(),
        },
    )
}

fn cache_state(state: &AppState, row: &mail_jmap_sync_state::Model) {
    state
        .mail_sync
        .sync_state
        .put(row.directory_entry_id.clone(), Some(row.clone()));
}

/// `getAuthorizedDirectoryEntry`: the mailbox must be linked to this user.
async fn authorized_directory(
    state: &AppState,
    user_id: &str,
    account_id: &str,
) -> Result<Directory, AppError> {
    if let Some(cached) = state
        .mail_sync
        .directory
        .get(&format!("{user_id}:{account_id}"))
    {
        return Ok(cached);
    }
    let entry = queries::entry_by_account(&state.db, account_id)
        .await?
        .filter(|entry| entry.user_id.as_deref() == Some(user_id))
        .ok_or_else(|| {
            AppError::Forbidden("You are not authorized to sync that mailbox.".into())
        })?;
    cache_owner(state, &entry.stalwart_account_id, user_id, &entry.email);
    Ok(cache_directory(
        state,
        user_id,
        &entry.id,
        &entry.stalwart_account_id,
    ))
}

async fn stored_state(
    state: &AppState,
    directory_entry_id: &str,
) -> Result<Option<mail_jmap_sync_state::Model>, AppError> {
    if let Some(cached) = state.mail_sync.sync_state.get(directory_entry_id) {
        return Ok(cached);
    }
    let row = queries::sync_state(&state.db, directory_entry_id).await?;
    Ok(state
        .mail_sync
        .sync_state
        .put(directory_entry_id.to_owned(), row))
}

/// JMAP runs as the mailbox owner, so every call resolves its own credentials.
async fn mailbox_owner(state: &AppState, account_id: &str) -> Result<Owner, AppError> {
    if let Some(cached) = state.mail_sync.owner.get(account_id) {
        return Ok(cached);
    }
    let entry = queries::entry_by_account(&state.db, account_id).await?;
    let Some((user_id, email)) =
        entry.and_then(|entry| entry.user_id.map(|user_id| (user_id, entry.email)))
    else {
        return Err(AppError::Forbidden(
            "That mailbox is not linked to a Solace account.".into(),
        ));
    };
    Ok(state
        .mail_sync
        .owner
        .put(account_id.to_owned(), Owner { user_id, email }))
}

/// `callMethod`: one method call as the owner of the `accountId` argument.
async fn call(state: &AppState, method: &str, arguments: Value) -> Result<Value, AppError> {
    let account_id = arguments
        .get("accountId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AppError::field("A mail accountId is required.", "accountId"))?
        .to_owned();
    let envelope = request(state, &account_id, json!([[method, arguments, "c1"]])).await?;
    method_result(&envelope, method)
}

/// One JMAP request of these method calls as the owner of `account_id`.
async fn request(
    state: &AppState,
    account_id: &str,
    method_calls: Value,
) -> Result<Value, AppError> {
    let owner = mailbox_owner(state, account_id).await?;
    jmap::call(
        state,
        &owner.user_id,
        &owner.email,
        &CORE_MAIL_CAPABILITIES,
        method_calls,
    )
    .await
    .map_err(AppError::internal)
}

fn method_result(envelope: &Value, method: &str) -> Result<Value, AppError> {
    if let Some(result) = method_response(envelope, method) {
        return Ok(result.clone());
    }
    if let Some(error) = method_response(envelope, "error") {
        let kind = error.get("type").and_then(Value::as_str).unwrap_or("error");
        return Err(AppError::internal(format!(
            "Stalwart JMAP {method} failed ({kind})."
        )));
    }
    Err(AppError::internal(format!(
        "Stalwart JMAP response did not include {method}."
    )))
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

/// `uniqueIds`: first occurrence order, without blanks.
pub(super) fn unique(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    values
        .into_iter()
        .filter(|value| !value.is_empty() && seen.insert(value.clone()))
        .collect()
}

fn list(mut response: Value) -> Vec<Value> {
    match response.get_mut("list").map(Value::take) {
        Some(Value::Array(list)) => list,
        _ => Vec::new(),
    }
}

/// A string field of a JMAP result, empty when absent.
fn text(response: &Value, key: &str) -> String {
    response
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn received_ms(record: &Value) -> Option<i64> {
    record
        .get("receivedAt")
        .and_then(Value::as_str)
        .and_then(instant::parse_js_date)
}

fn sort_newest_first(records: &mut [Value]) {
    records.sort_by(|left, right| {
        received_ms(right)
            .unwrap_or(0)
            .cmp(&received_ms(left).unwrap_or(0))
    });
}

fn collection(
    old_state: Option<String>,
    new_state: String,
    changes: Changes,
    records: Vec<Value>,
) -> MailSyncCollection {
    MailSyncCollection {
        old_state,
        new_state,
        created: unique(changes.created),
        updated: unique(changes.updated),
        destroyed: unique(changes.destroyed),
        records,
    }
}

fn has_changes(collection: &MailSyncCollection) -> bool {
    !collection.created.is_empty()
        || !collection.updated.is_empty()
        || !collection.destroyed.is_empty()
}

#[derive(Default)]
struct Changes {
    created: Vec<String>,
    updated: Vec<String>,
    destroyed: Vec<String>,
}

impl Changes {
    /// The created and updated ids, once each.
    fn touched(&self) -> Vec<String> {
        unique(self.created.iter().chain(&self.updated).cloned())
    }
}

/// `collectChanges`: every page of `{type}/changes`, at most 25.
async fn collect_changes(
    state: &AppState,
    kind: &str,
    account_id: &str,
    since: &str,
) -> Result<(String, String, Changes), AppError> {
    let method = format!("{kind}/changes");
    let mut request_state = since.to_owned();
    let mut changes = Changes::default();
    for _ in 0..MAX_CHANGE_PAGES {
        let response = call(
            state,
            &method,
            json!({"accountId": account_id, "sinceState": request_state, "maxChanges": 200}),
        )
        .await?;
        let old_state = text(&response, "oldState");
        changes.created.extend(strings(response.get("created")));
        changes.updated.extend(strings(response.get("updated")));
        changes.destroyed.extend(strings(response.get("destroyed")));
        let new_state = text(&response, "newState");
        if !response
            .get("hasMoreChanges")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            return Ok((old_state, new_state, changes));
        }
        request_state = new_state;
    }
    Err(AppError::internal(format!(
        "Mail sync exceeded change pagination limit for {kind}."
    )))
}

/// A slow sweep can accumulate more ids than Stalwart accepts in one get.
async fn objects(
    state: &AppState,
    kind: &str,
    account_id: &str,
    ids: &[String],
    properties: &[&str],
) -> Result<Vec<Value>, AppError> {
    let method = format!("{kind}/get");
    let mut records = Vec::new();
    for batch in ids.chunks(GET_BATCH_SIZE) {
        let mut arguments =
            json!({"accountId": account_id, "ids": batch, "properties": properties});
        if properties.contains(&"bodyValues") {
            arguments["fetchTextBodyValues"] = json!(true);
            arguments["fetchHTMLBodyValues"] = json!(true);
            arguments["fetchAllBodyValues"] = json!(true);
        }
        records.extend(list(call(state, &method, arguments).await?));
    }
    Ok(records)
}

/// `getEmails`: full records with bodies, or headers only when that fetch fails.
async fn emails(
    state: &AppState,
    account_id: &str,
    ids: &[String],
) -> Result<Vec<Value>, AppError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    match objects(state, "Email", account_id, ids, &FULL_PROPERTIES).await {
        Ok(records) => Ok(records),
        Err(error) => {
            tracing::warn!(account_id, requested = ids.len(), error = %redact_pii(&error.to_string()), "Full email fetch failed; retrying headers only");
            objects(state, "Email", account_id, ids, &HEADER_PROPERTIES).await
        }
    }
}

async fn recent_ids(
    state: &AppState,
    account_id: &str,
    limit: u32,
) -> Result<Vec<String>, AppError> {
    let response = call(
        state,
        "Email/query",
        json!({"accountId": account_id, "sort": [{"property": "receivedAt", "isAscending": false}], "limit": limit}),
    )
    .await?;
    Ok(strings(response.get("ids")))
}

async fn email_changes(
    state: &AppState,
    account_id: &str,
    since: &str,
) -> Result<MailSyncCollection, AppError> {
    let (old_state, new_state, changes) =
        collect_changes(state, "Email", account_id, since).await?;
    let mut records = emails(state, account_id, &changes.touched()).await?;
    let found: HashSet<String> = records
        .iter()
        .filter_map(|r| r.get("id").and_then(Value::as_str))
        .map(str::to_owned)
        .collect();
    let missing = unique(
        changes
            .created
            .iter()
            .filter(|id| !found.contains(*id))
            .cloned(),
    );
    if !missing.is_empty() {
        match objects(state, "Email", account_id, &missing, &HEADER_PROPERTIES).await {
            Ok(extra) => records.extend(extra),
            Err(error) => {
                tracing::warn!(account_id, missing = missing.len(), error = %redact_pii(&error.to_string()), "Header backup fetch failed for created mail")
            }
        }
    }
    sort_newest_first(&mut records);
    Ok(collection(Some(old_state), new_state, changes, records))
}

/// Mailbox or Thread changes, with the records of those created or updated.
async fn object_changes(
    state: &AppState,
    kind: &str,
    properties: &[&str],
    account_id: &str,
    since: &str,
) -> Result<MailSyncCollection, AppError> {
    let (old_state, new_state, changes) = collect_changes(state, kind, account_id, since).await?;
    let ids = changes.touched();
    let records = objects(state, kind, account_id, &ids, properties).await?;
    Ok(collection(Some(old_state), new_state, changes, records))
}

fn summary(imported: InvitationImportSummary) -> MailCalendarImportSummary {
    let count = |value: i64| u32::try_from(value).unwrap_or(u32::MAX);
    MailCalendarImportSummary {
        messages_scanned: count(imported.messages_scanned),
        ics_parts_found: count(imported.ics_parts_found),
        events_created: count(imported.events_created),
        events_updated: count(imported.events_updated),
        events_deleted: count(imported.events_deleted),
        errors: imported.errors,
    }
}

fn has_keyword(email: &Value, keyword: &str) -> bool {
    email["keywords"][keyword] == json!(true)
}

/// An invitation in Spam waits there until its owner wants it; moving it leaves its `$junk` keyword behind, so its own folders decide when they are known.
fn outside_spam<'a>(emails: &'a [Value], mailboxes: &[Value]) -> Vec<&'a Value> {
    emails
        .iter()
        .filter(|email| {
            let roles: Vec<_> = mailboxes
                .iter()
                .filter(|mailbox| {
                    mailbox["id"]
                        .as_str()
                        .is_some_and(|id| email["mailboxIds"][id] == json!(true))
                })
                .map(|mailbox| mailbox["role"].as_str().unwrap_or_default())
                .collect();
            let thrown_away = roles.is_empty() || roles.contains(&"trash");
            !roles.contains(&"junk") && !(thrown_away && has_keyword(email, "$junk"))
        })
        .collect()
}

/// `ingestCalendarEventsFromMail`: a failed import is reported in the summary, never as a failed sync.
async fn ingest(state: &AppState, user_id: &str, records: &[&Value]) -> MailCalendarImportSummary {
    let emails: Vec<MailEmail> = records
        .iter()
        .filter_map(|record| serde_json::from_value((*record).clone()).ok())
        .collect();
    match ingest_from_emails(state, user_id, &emails).await {
        Ok(imported) => summary(imported),
        Err(error) => {
            tracing::error!(error = %redact_pii(&error.to_string()), "Mail calendar import failed");
            MailCalendarImportSummary {
                messages_scanned: u32::try_from(records.len()).unwrap_or(u32::MAX),
                ics_parts_found: 0,
                events_created: 0,
                events_updated: 0,
                events_deleted: 0,
                errors: vec![error.client_message()],
            }
        }
    }
}

/// `initializeSyncState`: stores today's states and reports only mail received in the last five minutes.
async fn initialize(
    state: &AppState,
    directory: &Directory,
    user_id: &str,
) -> Result<MailSyncResult, AppError> {
    let account_id = &directory.account_id;
    let (mailboxes, email_state, thread_state) = tokio::try_join!(
        call(
            state,
            "Mailbox/get",
            json!({"accountId": account_id, "properties": MAILBOX_PROPERTIES})
        ),
        call(
            state,
            "Email/get",
            json!({"accountId": account_id, "ids": [], "properties": ["id"]})
        ),
        call(
            state,
            "Thread/get",
            json!({"accountId": account_id, "ids": [], "properties": THREAD_PROPERTIES})
        ),
    )?;
    let (mailbox_state, email_state, thread_state) = (
        text(&mailboxes, "state"),
        text(&email_state, "state"),
        text(&thread_state, "state"),
    );
    let stored = queries::store_initial(
        &state.db,
        &directory.id,
        account_id,
        &States {
            email: &email_state,
            mailbox: &mailbox_state,
            thread: Some(&thread_state),
        },
    )
    .await?;
    cache_state(state, &stored);
    let recent = emails(state, account_id, &recent_ids(state, account_id, 50).await?).await?;
    let mailboxes = list(mailboxes);
    let calendar_import = ingest(state, user_id, &outside_spam(&recent, &mailboxes)).await;
    let now = instant::unix_millis(instant::now());
    let inbound: Vec<Value> = recent
        .into_iter()
        .filter(|record| {
            received_ms(record)
                .is_some_and(|received| now - received <= RECENT_INBOUND_BACKUP_WINDOW_MS)
        })
        .collect();
    let created = inbound
        .iter()
        .filter_map(|r| r.get("id").and_then(Value::as_str))
        .map(str::to_owned)
        .collect();
    Ok(MailSyncResult {
        account_id: account_id.clone().into(),
        initialized: true,
        changed_types: if inbound.is_empty() {
            Vec::new()
        } else {
            vec!["Email".into()]
        },
        email: collection(
            None,
            email_state,
            Changes {
                created,
                ..Changes::default()
            },
            inbound,
        ),
        mailbox: collection(None, mailbox_state, Changes::default(), mailboxes),
        thread: collection(None, thread_state, Changes::default(), Vec::new()),
        calendar_import,
    })
}

/// `GET /api/mail/sync`: the first call stores the states; later calls return the deltas and advance them.
pub async fn sync_for_user(
    state: &AppState,
    user_id: &str,
    account_id: &str,
) -> Result<MailSyncResult, AppError> {
    let account_id = account_id.trim();
    if account_id.is_empty() {
        return Err(AppError::field(
            "A mail accountId is required.",
            "accountId",
        ));
    }
    let directory = authorized_directory(state, user_id, account_id).await?;
    let Some(existing) = stored_state(state, &directory.id).await? else {
        let initialized = initialize(state, &directory, user_id).await?;
        tracing::info!(account_id, "Initialized mail sync state");
        return Ok(initialized);
    };
    let thread_since = existing
        .thread_state
        .clone()
        .unwrap_or_else(|| existing.email_state.clone());
    let fetched = tokio::try_join!(
        email_changes(state, account_id, &existing.email_state),
        object_changes(
            state,
            "Mailbox",
            &MAILBOX_PROPERTIES,
            account_id,
            &existing.mailbox_state
        ),
        object_changes(
            state,
            "Thread",
            &THREAD_PROPERTIES,
            account_id,
            &thread_since
        ),
    );
    let (email, mut mailbox, thread) = match fetched {
        Ok(fetched) => fetched,
        Err(error) => {
            tracing::warn!(account_id, error = %redact_pii(&error.to_string()), "Mail sync changes failed; reinitializing JMAP state");
            state.mail_sync.sync_state.remove(&directory.id);
            return initialize(state, &directory, user_id).await;
        }
    };
    let updated = queries::advance(
        &state.db,
        existing,
        &States {
            email: &email.new_state,
            mailbox: &mailbox.new_state,
            thread: Some(&thread.new_state),
        },
    )
    .await?;
    cache_state(state, &updated);
    let known: HashSet<&str> = mailbox
        .records
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .collect();
    let missing = unique(
        email
            .records
            .iter()
            .filter_map(|record| record.get("mailboxIds").and_then(Value::as_object))
            .flat_map(|ids| {
                ids.iter()
                    .filter(|(_, included)| included.as_bool() == Some(true))
                    .map(|(id, _)| id.clone())
            })
            .filter(|id| !known.contains(id.as_str())),
    );
    if !missing.is_empty() {
        match objects(state, "Mailbox", account_id, &missing, &MAILBOX_PROPERTIES).await {
            Ok(extra) => mailbox.records.extend(extra),
            Err(error) => {
                tracing::warn!(account_id, missing = missing.len(), error = %redact_pii(&error.to_string()), "Failed to hydrate mailboxes for inbound detection")
            }
        }
    }
    let changed_types = [
        ("Email", has_changes(&email)),
        ("Mailbox", has_changes(&mailbox)),
        ("Thread", has_changes(&thread)),
    ]
    .into_iter()
    .filter(|(_, changed)| *changed)
    .map(|(kind, _)| kind.to_owned())
    .collect();
    let calendar_import = ingest(
        state,
        user_id,
        &outside_spam(&email.records, &mailbox.records),
    )
    .await;
    tracing::info!(account_id, "Mail sync completed");
    Ok(MailSyncResult {
        account_id: account_id.to_owned().into(),
        initialized: false,
        changed_types,
        email,
        mailbox,
        thread,
        calendar_import,
    })
}

/// Whether the `{kind}/changes` call (its call id is `kind`) reported anything; a missing answer or a method error forces a sync.
fn moved_since(envelope: Option<&Value>, kind: &str, account_id: &str) -> bool {
    let Some(envelope) = envelope else {
        return true;
    };
    let answer = envelope
        .get("methodResponses")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|response| response.get(2).and_then(Value::as_str) == Some(kind));
    let method = format!("{kind}/changes");
    let Some(result) = answer
        .filter(|response| response.get(0).and_then(Value::as_str) == Some(method.as_str()))
        .and_then(|response| response.get(1))
    else {
        let error = answer
            .and_then(|response| response.pointer("/1/type"))
            .and_then(Value::as_str)
            .unwrap_or("missing");
        tracing::warn!(account_id, kind, error = %redact_pii(error), "JMAP changes check failed; forcing sync");
        return true;
    };
    // Incomplete results need a sync too.
    result.get("hasMoreChanges").and_then(Value::as_bool) != Some(false)
        || ["created", "updated", "destroyed"].iter().any(|key| {
            result
                .get(*key)
                .and_then(Value::as_array)
                .is_none_or(|ids| !ids.is_empty())
        })
}

/// `detectChanges`: whether Email or Mailbox moved past the stored state, in one JMAP request, without advancing it.
pub async fn detect_changes(
    state: &AppState,
    user_id: &str,
    account_id: &str,
) -> Result<Vec<String>, AppError> {
    let account_id = account_id.trim();
    if account_id.is_empty() {
        return Ok(Vec::new());
    }
    let directory = authorized_directory(state, user_id, account_id).await?;
    let Some(stored) = stored_state(state, &directory.id).await? else {
        return Ok(vec!["Email".into(), "Mailbox".into()]);
    };
    let checks = [
        ("Email", &stored.email_state),
        ("Mailbox", &stored.mailbox_state),
    ];
    let method_calls = checks
        .iter()
        .map(|(kind, since)| {
            json!([format!("{kind}/changes"), {"accountId": account_id, "sinceState": since, "maxChanges": 1}, kind])
        })
        .collect();
    let envelope = match request(state, account_id, Value::Array(method_calls)).await {
        Ok(envelope) => Some(envelope),
        Err(error) => {
            tracing::warn!(account_id, error = %redact_pii(&error.to_string()), "JMAP changes check failed; forcing sync");
            None
        }
    };
    Ok(checks
        .into_iter()
        .filter(|(kind, _)| moved_since(envelope.as_ref(), kind, account_id))
        .map(|(kind, _)| kind.to_owned())
        .collect())
}

/// `listAuthorizedAccountIdsForUser`.
pub async fn authorized_account_ids(
    state: &AppState,
    user_id: &str,
) -> Result<Vec<String>, AppError> {
    let Some(entry) = queries::entry_by_user(&state.db, user_id).await? else {
        return Ok(Vec::new());
    };
    cache_directory(state, user_id, &entry.id, &entry.stalwart_account_id);
    Ok(vec![entry.stalwart_account_id])
}

/// The linked mailboxes whose Email or Mailbox state moved past the stored one, one JMAP request each; one failure doesn't stop the rest.
pub async fn changed_mailboxes(state: &AppState) -> Result<Vec<String>, AppError> {
    let mut changed = Vec::new();
    for entry in queries::linked_mailboxes(&state.db).await? {
        let Some(user_id) = entry.user_id else {
            continue;
        };
        cache_owner(state, &entry.stalwart_account_id, &user_id, &entry.email);
        cache_directory(state, &user_id, &entry.id, &entry.stalwart_account_id);
        match detect_changes(state, &user_id, &entry.stalwart_account_id).await {
            Ok(types) if types.is_empty() => {}
            Ok(_) => changed.push(entry.stalwart_account_id),
            Err(error) => tracing::warn!(
                account_id = entry.stalwart_account_id,
                user_ref = log_ref(&user_id),
                error = %redact_pii(&error.to_string()),
                "Receipt-time mail change check failed"
            ),
        }
    }
    Ok(changed)
}

/// `syncAccount`: the linked owner's sync, or `None` for an unlinked mailbox.
pub async fn sync_account(
    state: &AppState,
    account_id: &str,
) -> Result<Option<MailSyncResult>, AppError> {
    let account_id = account_id.trim();
    if account_id.is_empty() {
        return Ok(None);
    }
    let Some(entry) = queries::entry_by_account(&state.db, account_id).await? else {
        return Ok(None);
    };
    let Some(user_id) = entry.user_id.clone() else {
        return Ok(None);
    };
    cache_owner(state, &entry.stalwart_account_id, &user_id, &entry.email);
    cache_directory(state, &user_id, &entry.id, &entry.stalwart_account_id);
    sync_for_user(state, &user_id, &entry.stalwart_account_id)
        .await
        .map(Some)
}

pub(super) struct IngestedEmail {
    pub message_ids: Vec<String>,
    pub from_email: Option<String>,
    /// Filed in Spam by the owner's own block list, which the spam filter's verdict does not know.
    pub is_junk: bool,
    /// Marked as read by one of the owner's rules, or already read.
    pub is_read: bool,
}

/// Read reminder headers as the owner. Match by ID because JMAP may reorder or omit records.
pub(super) async fn ingested_emails(
    state: &AppState,
    account_id: &str,
    ids: &[String],
) -> Result<HashMap<String, IngestedEmail>, AppError> {
    let records = objects(
        state,
        "Email",
        account_id,
        ids,
        &["id", "from", "messageId", "keywords"],
    )
    .await?;
    let requested: HashSet<_> = ids.iter().map(String::as_str).collect();
    Ok(records
        .into_iter()
        .filter_map(|email| {
            let id = email.get("id")?.as_str()?;
            requested.contains(id).then(|| {
                (
                    id.to_owned(),
                    IngestedEmail {
                        message_ids: strings(email.get("messageId")),
                        from_email: email
                            .pointer("/from/0/email")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        is_junk: has_keyword(&email, "$junk"),
                        is_read: has_keyword(&email, "$seen"),
                    },
                )
            })
        })
        .collect())
}

/// Files the invitations among these delivered emails without advancing the stored state, whose delta a subscriber on another API process may still need.
pub(super) async fn file_invitations(
    state: &AppState,
    account_id: &str,
    user_id: &str,
    email_ids: &[String],
) -> Result<(), AppError> {
    if queries::linked_mailbox(&state.db, account_id)
        .await?
        .as_deref()
        != Some(user_id)
    {
        return Ok(());
    }
    for ids in email_ids.chunks(GET_BATCH_SIZE) {
        let records = objects(
            state,
            "Email",
            account_id,
            ids,
            &["id", "keywords", "bodyStructure", "bodyValues"],
        )
        .await?;
        let wanted: Vec<_> = records
            .iter()
            .filter(|email| !has_keyword(email, "$junk"))
            .collect();
        ingest(state, user_id, &wanted).await;
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use std::sync::{Arc, Mutex as StdMutex};

    use sea_orm::ConnectionTrait;
    use serde_json::json;

    use super::*;
    use crate::db::scratch::ScratchDatabase;
    use crate::integrations::stalwart::fake::{FakeStalwart, Reply};
    use crate::mail::service::tests::{
        OWNER, cache_token, cache_token_for, insert_user, mail_state, seed_entry, seed_mailbox,
    };

    /// A Stalwart with an idle EventSource whose JMAP answers every method call with `answer(method, arguments)`, as `[name, result]` under its call id.
    pub async fn stalwart(
        answer: impl Fn(&str, &Value) -> (String, Value) + Send + Sync + 'static,
    ) -> FakeStalwart {
        FakeStalwart::start(move |request| {
            if request.path.starts_with("/jmap/eventsource") {
                return Reply::status(204);
            }
            let body = request.json();
            let responses: Vec<Value> = body["methodCalls"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|call| {
                    let (name, result) = answer(call[0].as_str().unwrap_or_default(), &call[1]);
                    json!([name, result, call[2]])
                })
                .collect();
            Reply::json(json!({"methodResponses": responses, "sessionState": "s"}))
        })
        .await
    }

    /// The JMAP requests the fake received, without EventSource connections.
    pub fn jmap_requests(fake: &FakeStalwart) -> Vec<Value> {
        fake.requests()
            .iter()
            .filter(|request| request.path == "/jmap/")
            .map(|request| request.json())
            .collect()
    }

    pub fn unchanged(method: &str) -> (String, Value) {
        (
            method.to_owned(),
            json!({"oldState": "state-0", "newState": "state-0", "hasMoreChanges": false, "created": [], "updated": [], "destroyed": []}),
        )
    }

    pub async fn ready(database: &ScratchDatabase, fake: &FakeStalwart, stored: bool) -> AppState {
        ready_account(database, fake, "acct-1", stored).await
    }

    /// The owner's linked mailbox `account_id` (`entry-1`), with a cached token and, when `stored`, a stored sync state.
    pub async fn ready_account(
        database: &ScratchDatabase,
        fake: &FakeStalwart,
        account_id: &str,
        stored: bool,
    ) -> AppState {
        let state = mail_state(database, fake).await;
        seed_mailbox(&state, account_id).await;
        cache_token(&state, "owner-token");
        if stored {
            state
                .db
                .execute_unprepared(&format!(
                    "INSERT INTO mail_jmap_sync_state (id, directory_entry_id, stalwart_account_id, email_state, mailbox_state, thread_state, created_at, updated_at) \
                     VALUES ('sync-1', 'entry-1', '{account_id}', 'email-state-1', 'mailbox-state-1', 'thread-state-1', now(), now())"
                ))
                .await
                .unwrap();
        }
        state
    }

    #[tokio::test]
    async fn reuses_cached_authorization_and_state() {
        let database = ScratchDatabase::create().await;
        let since = Arc::new(StdMutex::new(Vec::new()));
        let seen = since.clone();
        let fake = stalwart(move |method, arguments| {
            if method == "Email/changes" {
                seen.lock().unwrap().push(arguments["sinceState"].clone());
            }
            unchanged(method)
        })
        .await;
        let state = ready(&database, &fake, true).await;
        assert!(
            detect_changes(&state, OWNER, "acct-1")
                .await
                .unwrap()
                .is_empty()
        );
        state
            .db
            .execute_unprepared(
                "DELETE FROM mail_jmap_sync_state; UPDATE mail_directory_entry SET user_id = NULL",
            )
            .await
            .unwrap();
        assert!(
            detect_changes(&state, OWNER, "acct-1")
                .await
                .unwrap()
                .is_empty(),
            "the cached link and state answer"
        );
        assert_eq!(
            *since.lock().unwrap(),
            [json!("email-state-1"), json!("email-state-1")]
        );
    }

    #[tokio::test]
    async fn reinitializes_when_changes_cannot_be_calculated() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, _| match method {
            "Email/changes" => ("error".into(), json!({"type": "cannotCalculateChanges"})),
            other => unchanged(other),
        })
        .await;
        let state = ready(&database, &fake, true).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Email"]
        );
    }

    #[tokio::test]
    async fn a_burst_larger_than_one_get_keeps_every_record() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, arguments| {
            let ids = arguments["ids"].as_array().unwrap();
            assert!(ids.len() <= GET_BATCH_SIZE);
            (method.into(), json!({"list": ids}))
        })
        .await;
        let state = ready(&database, &fake, true).await;
        let ids = (0..=GET_BATCH_SIZE)
            .map(|id| id.to_string())
            .collect::<Vec<_>>();
        let records = objects(&state, "Email", "acct-1", &ids, &HEADER_PROPERTIES)
            .await
            .unwrap();
        assert_eq!(json!(records), json!(ids));
        assert_eq!(jmap_requests(&fake).len(), 2);
    }

    #[tokio::test]
    async fn retries_without_bodies_when_the_full_fetch_fails() {
        let database = ScratchDatabase::create().await;
        let full_fetches = Arc::new(StdMutex::new(0));
        let counted = full_fetches.clone();
        let fake = stalwart(move |method, arguments| match method {
            "Email/changes" => (
                method.into(),
                json!({"oldState": "email-state-1", "newState": "email-state-2", "hasMoreChanges": false, "created": ["in-1"], "updated": [], "destroyed": []}),
            ),
            "Email/get" if arguments["fetchAllBodyValues"] == json!(true) => {
                let properties = arguments["properties"].as_array().unwrap();
                assert!(properties.contains(&json!("blobId")));
                assert!(properties.contains(&json!("size")));
                assert!(properties.contains(&json!("header:Auto-Submitted:asText")));
                *counted.lock().unwrap() += 1;
                ("error".into(), json!({"type": "invalidArguments"}))
            }
            "Email/get" => {
                let properties = arguments["properties"].as_array().unwrap();
                assert!(properties.contains(&json!("header:Authentication-Results:asText:all")));
                assert!(properties.contains(&json!("header:X-Solace-SimpleLogin:asText")));
                (
                    method.into(),
                    json!({"state": "email-state-2", "list": [{"id": "in-1", "subject": "Lunch", "mailboxIds": {"mb-inbox": true}, "from": [{"email": "a@example.com", "name": "Sam"}]}]}),
                )
            }
            "Mailbox/get" => (method.into(), json!({"state": "m", "list": []})),
            other => unchanged(other),
        })
        .await;
        let state = ready(&database, &fake, true).await;
        let result = sync_for_user(&state, OWNER, "acct-1").await.unwrap();
        assert_eq!(*full_fetches.lock().unwrap(), 1);
        assert_eq!(result.email.created, ["in-1"]);
        assert_eq!(result.email.records.len(), 1);
        assert_eq!(
            (
                result.email.records[0]["id"].clone(),
                result.email.records[0]["subject"].clone()
            ),
            (json!("in-1"), json!("Lunch"))
        );
    }

    fn initial(method: &str, arguments: &Value) -> (String, Value) {
        match method {
            "Mailbox/get" => (
                method.into(),
                json!({"state": "mailbox-state-1", "list": []}),
            ),
            "Thread/get" => (
                method.into(),
                json!({"state": "thread-state-1", "list": []}),
            ),
            "Email/query" => (method.into(), json!({"ids": ["email-1"]})),
            "Email/get" if arguments["ids"].as_array().is_some_and(Vec::is_empty) => {
                (method.into(), json!({"state": "email-state-1", "list": []}))
            }
            "Email/get" => (
                method.into(),
                json!({"state": "email-state-1", "list": [{"id": "email-1", "subject": "Google invite", "bodyValues": {"calendar": {"value": "BEGIN:VCALENDAR"}}}]}),
            ),
            other => unchanged(other),
        }
    }

    #[tokio::test]
    async fn imports_recent_invites_on_the_initial_sync() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(initial).await;
        let state = ready(&database, &fake, false).await;
        let result = sync_for_user(&state, OWNER, "acct-1").await.unwrap();
        assert!(result.initialized);
        assert_eq!(
            (
                result.calendar_import.messages_scanned,
                result.calendar_import.ics_parts_found
            ),
            (1, 1),
            "the recent invite went through ingestion"
        );
        let stored: (String, String, Option<String>) = {
            let row = state
                .db
                .query_one_raw(sea_orm::Statement::from_string(
                    state.db.get_database_backend(),
                    "SELECT email_state, mailbox_state, thread_state FROM mail_jmap_sync_state WHERE directory_entry_id = 'entry-1'",
                ))
                .await
                .unwrap()
                .unwrap();
            (
                row.try_get("", "email_state").unwrap(),
                row.try_get("", "mailbox_state").unwrap(),
                row.try_get("", "thread_state").unwrap(),
            )
        };
        assert_eq!(
            stored,
            (
                "email-state-1".into(),
                "mailbox-state-1".into(),
                Some("thread-state-1".into())
            )
        );
    }

    fn email_changed(method: &str) -> (String, Value) {
        (
            method.into(),
            json!({"oldState": "email-state-1", "newState": "email-state-2", "hasMoreChanges": false, "created": ["in-1"], "updated": [], "destroyed": []}),
        )
    }

    #[tokio::test]
    async fn checks_email_and_mailbox_changes_in_one_request() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, _| match method {
            "Email/changes" => email_changed(method),
            other => unchanged(other),
        })
        .await;
        let state = ready(&database, &fake, true).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Email"]
        );
        let requests = jmap_requests(&fake);
        assert_eq!(requests.len(), 1, "one request for both checks");
        assert_eq!(
            requests[0]["methodCalls"],
            json!([
                ["Email/changes", {"accountId": "acct-1", "sinceState": "email-state-1", "maxChanges": 1}, "Email"],
                ["Mailbox/changes", {"accountId": "acct-1", "sinceState": "mailbox-state-1", "maxChanges": 1}, "Mailbox"],
            ])
        );
    }

    #[tokio::test]
    async fn a_method_error_or_missing_answer_forces_only_its_kind() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, _| match method {
            "Mailbox/changes" => ("error".into(), json!({"type": "cannotCalculateChanges"})),
            other => unchanged(other),
        })
        .await;
        let state = ready(&database, &fake, true).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Mailbox"]
        );

        let database = ScratchDatabase::create().await;
        let fake = FakeStalwart::start(|_| {
            Reply::json(json!({"methodResponses": [
                ["Email/changes", {"oldState": "e", "newState": "e", "hasMoreChanges": true, "created": [], "updated": [], "destroyed": []}, "Email"],
                ["Mailbox/changes", {"oldState": "m", "newState": "m2", "created": [], "updated": [], "destroyed": []}, "Email"],
            ]}))
        })
        .await;
        let state = ready(&database, &fake, true).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Email", "Mailbox"],
            "more pending Email changes count; a Mailbox answer under another call id does not"
        );
    }

    #[tokio::test]
    async fn a_failed_request_forces_both_kinds_once() {
        let database = ScratchDatabase::create().await;
        let fake = FakeStalwart::start(|_| Reply::status(503)).await;
        let state = ready(&database, &fake, true).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Email", "Mailbox"]
        );
        assert_eq!(jmap_requests(&fake).len(), 1);
    }

    #[tokio::test]
    async fn a_mailbox_without_stored_state_needs_no_request() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, _| unchanged(method)).await;
        let state = ready(&database, &fake, false).await;
        assert_eq!(
            detect_changes(&state, OWNER, "acct-1").await.unwrap(),
            ["Email", "Mailbox"]
        );
        assert!(jmap_requests(&fake).is_empty());
    }

    #[tokio::test]
    async fn receipt_polling_checks_each_linked_mailbox_as_its_owner() {
        const SECOND: &str = "mail-test-second";
        let database = ScratchDatabase::create().await;
        let fake = FakeStalwart::start(|request| {
            let body = request.json();
            let account = body["methodCalls"][0][1]["accountId"].clone();
            let expected = match account.as_str() {
                Some("acct-1") => "Bearer owner-token",
                Some("acct-2") => "Bearer second-token",
                _ => return Reply::status(500),
            };
            assert_eq!(request.authorization.as_deref(), Some(expected));
            if account == json!("acct-1") {
                return Reply::status(503);
            }
            let responses: Vec<Value> = body["methodCalls"]
                .as_array()
                .unwrap()
                .iter()
                .map(|call| {
                    let (name, result) = match call[0].as_str().unwrap() {
                        "Email/changes" => email_changed("Email/changes"),
                        other => unchanged(other),
                    };
                    json!([name, result, call[2]])
                })
                .collect();
            Reply::json(json!({"methodResponses": responses}))
        })
        .await;
        let state = ready(&database, &fake, true).await;
        insert_user(&state, SECOND, "bob@solace.test").await;
        seed_entry(&state, "entry-2", "bob@solace.test", "acct-2", Some(SECOND)).await;
        seed_entry(&state, "entry-3", "carol@solace.test", "acct-3", None).await;
        cache_token_for(&state, SECOND, "second-token");
        state
            .db
            .execute_unprepared(
                "INSERT INTO mail_jmap_sync_state (id, directory_entry_id, stalwart_account_id, email_state, mailbox_state, thread_state, created_at, updated_at) \
                 VALUES ('sync-2', 'entry-2', 'acct-2', 'email-state-1', 'mailbox-state-1', 'thread-state-1', now(), now())",
            )
            .await
            .unwrap();
        let mut changed = changed_mailboxes(&state).await.unwrap();
        changed.sort();
        assert_eq!(
            changed,
            ["acct-1", "acct-2"],
            "a failed check forces its own mailbox and leaves the other's result alone"
        );
        assert_eq!(
            jmap_requests(&fake).len(),
            2,
            "one request per linked mailbox, none for the unlinked one"
        );
        let stored: String = state
            .db
            .query_one_raw(sea_orm::Statement::from_string(
                state.db.get_database_backend(),
                "SELECT email_state FROM mail_jmap_sync_state WHERE id = 'sync-2'",
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get("", "email_state")
            .unwrap();
        assert_eq!(stored, "email-state-1", "checking never advances");
    }

    #[test]
    fn spam_is_told_by_its_folder_and_by_its_keyword_while_the_folders_are_unknown() {
        let emails = [
            json!({"id": "moved-out", "mailboxIds": {"inbox": true}, "keywords": {"$junk": true}}),
            json!({"id": "in-spam", "mailboxIds": {"spam": true}, "keywords": {"$junk": true}}),
            json!({"id": "thrown-away", "mailboxIds": {"trash": true}, "keywords": {"$junk": true}}),
            json!({"id": "wanted", "mailboxIds": {"inbox": true}, "keywords": {}}),
        ];
        let ids = |mailboxes: &[Value]| -> Vec<String> {
            outside_spam(&emails, mailboxes)
                .iter()
                .filter_map(|email| email["id"].as_str().map(str::to_owned))
                .collect()
        };
        let folders = [
            json!({"id": "inbox", "role": "inbox"}),
            json!({"id": "spam", "role": "junk"}),
            json!({"id": "trash", "role": "trash"}),
        ];
        assert_eq!(ids(&folders), ["moved-out", "wanted"]);
        assert_eq!(
            ids(&folders[..1]),
            ["moved-out", "wanted"],
            "its own folder is enough"
        );
        assert_eq!(ids(&[]), ["wanted"]);
    }

    #[tokio::test]
    async fn delivery_filing_reads_only_the_delivered_emails_and_keeps_the_stored_state() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, arguments| {
            assert_eq!(method, "Email/get");
            assert_eq!(arguments["ids"], json!(["eaaaaab", "eaaaaac"]));
            assert_eq!(arguments["fetchAllBodyValues"], json!(true));
            assert_eq!(arguments["properties"], json!(["id", "keywords", "bodyStructure", "bodyValues"]));
            let invite = |uid: &str| format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:{uid}@example.com\r\nDTSTAMP:20261014T120000Z\r\nDTSTART:20261120T090000Z\r\nDTEND:20261120T100000Z\r\nSUMMARY:Lunch\r\nORGANIZER:mailto:sam@example.com\r\nATTENDEE:mailto:alice@solace.test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
            (
                method.into(),
                json!({"list": [
                    {"id": "eaaaaab", "bodyValues": {"calendar": {"value": invite("receipt")}}},
                    {"id": "eaaaaac", "keywords": {"$junk": true}, "bodyValues": {"calendar": {"value": invite("spam")}}},
                ]}),
            )
        })
        .await;
        let state = ready(&database, &fake, true).await;
        let delivered = ["eaaaaab".into(), "eaaaaac".into()];
        file_invitations(&state, "acct-1", "other-owner", &delivered)
            .await
            .unwrap();
        assert!(jmap_requests(&fake).is_empty());
        file_invitations(&state, "acct-1", OWNER, &delivered)
            .await
            .unwrap();
        assert_eq!(jmap_requests(&fake).len(), 1);
        let stored = state
            .db
            .query_one_raw(sea_orm::Statement::from_string(
                state.db.get_database_backend(),
                "SELECT email_state, (SELECT count(*) FROM calendar_event WHERE external_id = 'receipt@example.com') AS copies, (SELECT count(*) FROM calendar_event) AS events FROM mail_jmap_sync_state WHERE id = 'sync-1'",
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(stored.try_get::<i64>("", "copies").unwrap(), 1);
        assert_eq!(
            stored.try_get::<i64>("", "events").unwrap(),
            1,
            "an invitation filed in Spam stays there"
        );
        assert_eq!(
            stored.try_get::<String>("", "email_state").unwrap(),
            "email-state-1"
        );
    }

    #[tokio::test]
    async fn ingest_requests_only_the_exact_messages_and_reminder_headers() {
        let database = ScratchDatabase::create().await;
        let fake = stalwart(|method, args| {
            assert_eq!(method, "Email/get");
            assert_eq!(
                args["properties"],
                json!(["id", "from", "messageId", "keywords"])
            );
            assert_eq!(args["ids"], json!(["c", "b"]));
            (
                method.into(),
                json!({"list":[{"id":"b", "keywords": {"$seen": true}}, {"id":"d"}]}),
            )
        })
        .await;
        let state = ready(&database, &fake, false).await;
        let found = ingested_emails(&state, "acct-1", &["c".into(), "b".into()])
            .await
            .unwrap();
        assert_eq!(found.len(), 1);
        assert!(found["b"].message_ids.is_empty());
        assert_eq!(found["b"].from_email, None);
        assert!(found["b"].is_read && !found["b"].is_junk);
    }
}
