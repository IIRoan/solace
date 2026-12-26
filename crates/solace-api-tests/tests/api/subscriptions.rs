//! `/api/subscriptions`: SSRF refusals, feed CRUD, snapshot reconciliation and ICS imports against isolated local fixtures.

use serde_json::{Value, json};
use solace_api_tests::client::ResponseResult;
use solace_api_tests::seed::{fake_envelope, fake_token};
use solace_api_types::Timestamp;
use solace_api_types::e2ee::EncryptionUpgrades;
use solace_api_types::events::InvitationImportSummary;
use solace_api_types::subscriptions::{
    CalendarSubscription, CreateSubscriptionRequest, DeleteSubscriptionResponse, EncryptedIcsEvent,
    EncryptedIcsImportRequest, ImportIcsResponse, SyncStatus, UpdateSubscriptionRequest,
};

use crate::helpers::{
    TestApp, TestUser, count, expect_field_error, expect_invalid, expect_unauthorized,
    expect_unknown_field, hex, json_body, ok,
};

const PRIVATE_NETWORK: &str = "URLs pointing to internal or private networks are not allowed";
const UNSUPPORTED_SCHEME: &str = "Only HTTP, HTTPS and webcal URLs are supported";
const INVALID_URL: &str = "Calendar URL is invalid";
const COLOR_MESSAGE: &str = "Color must be one of: blue, orange, violet, rose, emerald, red, cyan, lime, amber, indigo, pink, teal or a valid hex color (e.g., #FF0000)";
const NAMED_COLORS: [&str; 12] = [
    "blue", "orange", "violet", "rose", "emerald", "red", "cyan", "lime", "amber", "indigo",
    "pink", "teal",
];

/// The create flow wraps every fetch failure in this prefix.
fn create_error(reason: &str) -> String {
    format!("Unable to fetch or parse calendar from URL: {reason}")
}

/// `toISOString()` of a `TIMESTAMP(3)` column, for comparing database values with the wire.
fn iso(column: &str) -> String {
    format!("to_char({column}, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
}

struct Feed {
    subscription_id: String,
    calendar_id: String,
}

/// `(status, error, added, updated, deleted, http status, completed, timed)` of a sync log.
type SyncLogRow = (
    String,
    Option<String>,
    i32,
    i32,
    i32,
    Option<i32>,
    bool,
    bool,
);
/// `(email, display name, status, role, user id)` of a participant.
/// A sync-only calendar and its subscription; `last_sync_at = now()` keeps the 15-minute scheduler away from it.
async fn insert_feed(app: &TestApp, user: &TestUser, url: &str, age_minutes: i32) -> Feed {
    let feed = Feed {
        subscription_id: format!("suitesub{}", hex(8)),
        calendar_id: format!("suitecal{}", hex(8)),
    };
    sqlx::query(
        "INSERT INTO calendar (id, name, color, kind, is_sync_only, user_id, created_at, updated_at) \
         VALUES ($1, 'Feed', '#6366f1', 'subscribed', true, $2, now(), now())",
    )
    .bind(&feed.calendar_id)
    .bind(&user.id)
    .execute(&app.db)
    .await
    .expect("insert feed calendar");
    sqlx::query(
        "INSERT INTO calendar_subscription (id, name, url, user_id, calendar_id, last_sync_at, created_at, updated_at) \
         VALUES ($1, 'Feed', $2, $3, $4, now(), now() - make_interval(mins => $5), now())",
    )
    .bind(&feed.subscription_id)
    .bind(url)
    .bind(&user.id)
    .bind(&feed.calendar_id)
    .bind(age_minutes)
    .execute(&app.db)
    .await
    .expect("insert subscription");
    feed
}

async fn insert_synced_event(app: &TestApp, user: &TestUser, feed: &Feed) -> String {
    let event_id = format!("suiteevt{}", hex(8));
    sqlx::query(
        "INSERT INTO calendar_event (id, title, start, \"end\", user_id, calendar_id, is_synced, external_id, subscription_id, synced_at, created_at, updated_at) \
         VALUES ($1, 'Feed event', now(), now() + interval '1 hour', $2, $3, true, $4, $5, now(), now(), now())",
    )
    .bind(&event_id)
    .bind(&user.id)
    .bind(&feed.calendar_id)
    .bind(format!("{}@example.com", hex(6)))
    .bind(&feed.subscription_id)
    .execute(&app.db)
    .await
    .expect("insert synced event");
    event_id
}

async fn own_subscription_count(app: &TestApp, user: &TestUser) -> i64 {
    count(
        &app.db,
        "SELECT count(*) FROM calendar_subscription WHERE user_id = $1",
        &user.id,
    )
    .await
}

async fn own_calendar_count(app: &TestApp, user: &TestUser) -> i64 {
    count(
        &app.db,
        "SELECT count(*) FROM calendar WHERE user_id = $1",
        &user.id,
    )
    .await
}

/// `(name, is_active, sync_interval_minutes, last_sync_status, last_error_message)`.
async fn subscription_state(
    app: &TestApp,
    subscription_id: &str,
) -> (String, bool, i32, String, Option<String>) {
    sqlx::query_as(
        "SELECT name, is_active, sync_interval_minutes, last_sync_status, last_error_message \
         FROM calendar_subscription WHERE id = $1",
    )
    .bind(subscription_id)
    .fetch_one(&app.db)
    .await
    .expect("subscription row")
}

async fn calendar_state(app: &TestApp, calendar_id: &str) -> (String, String, String, bool) {
    sqlx::query_as("SELECT name, color, kind, is_sync_only FROM calendar WHERE id = $1")
        .bind(calendar_id)
        .fetch_one(&app.db)
        .await
        .expect("calendar row")
}

async fn create(user: &mut TestUser, url: &str) -> solace_api_tests::client::ApiResponse {
    user.post(
        "/api/subscriptions",
        json_body(&CreateSubscriptionRequest {
            id: hex(16).into(),
            encrypted_name: fake_envelope(),
            encryption_key_version: 1,
            url: url.into(),
            encrypted_url: fake_envelope(),
            color: None,
        }),
    )
    .await
}

async fn owned_calendar(user: &mut TestUser) -> String {
    let calendar = ok(user
        .post(
            "/api/calendars",
            json!({"encryptedName": fake_envelope(), "color": "#3b82f6"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    calendar["id"].as_str().expect("calendar id").to_owned()
}

#[tokio::test]
async fn anonymous_callers_are_refused() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let feed = insert_feed(&app, &owner, "https://example.com/feed.ics", 0).await;
    let calendar_id = owned_calendar(&mut owner).await;
    let mut anon = app.anonymous();
    let path = format!("/api/subscriptions/{}", feed.subscription_id);

    expect_unauthorized(&ok(anon.get("/api/subscriptions").await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/subscriptions",
            json!({"name": "X", "url": "https://example.com/x.ics"}),
        )
        .await));
    expect_unauthorized(&ok(anon.put(&path, json!({"name": "Mine"})).await));
    expect_unauthorized(&ok(anon.delete(&path).await));
    expect_unauthorized(&ok(anon.post(&format!("{path}/sync"), json!({})).await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/subscriptions/import-ics",
            encrypted_import(
                &calendar_id,
                vec![encrypted_event(
                    "x",
                    "2026-11-01T09:00:00.000Z",
                    "2026-11-01T10:00:00.000Z",
                )],
            ),
        )
        .await));

    assert_eq!(
        subscription_state(&app, &feed.subscription_id).await.0,
        "Feed"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_sync_log WHERE subscription_id = $1",
            &feed.subscription_id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn create_refuses_private_and_loopback_literals_before_connecting() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let urls = [
        "http://127.0.0.1/",
        "http://127.1/",
        "http://2130706433/",
        "http://0x7f000001/",
        "http://0x7f.1/",
        "http://0177.0.0.1/",
        "http://0.0.0.0/",
        "http://0.1.2.3/",
        "http://10.0.0.1/",
        "http://100.64.0.1/",
        "http://100.127.255.254/",
        "http://169.254.169.254/latest/meta-data",
        "http://172.16.0.1/",
        "http://192.168.0.1/",
        "http://198.18.0.1/",
        "http://192.0.2.10/feed.ics",
        "http://198.51.100.10/feed.ics",
        "http://203.0.113.10/feed.ics",
        "http://224.0.0.1/",
        "http://255.255.255.255/",
        "http://[::]/",
        "http://[::1]/",
        "http://[::ffff:127.0.0.1]/",
        "http://[::ffff:10.0.0.1]/",
        "http://[::ffff:169.254.169.254]/",
        "http://[::ffff:a9fe:a9fe]/",
        "http://[0:0:0:0:0:ffff:a9fe:a9fe]/",
        "http://[::127.0.0.1]/",
        "http://[64:ff9b::7f00:1]/",
        "http://[64:ff9b::a00:1]/",
        "http://[fc00::1]/",
        "http://[fd00::1]/",
        "http://[fd12:3456::1]/",
        "http://[fe80::1]/",
        "http://[ff02::1]/",
        "http://[2001:db8::1]/",
        "http://[2002:7f00:1::]/",
        "http://[2001:0:4136:e378::1]/",
        "http://localhost/",
        "http://LOCALHOST./",
        "http://foo.localhost/",
        "http://printer.local/",
        "http://metadata.google.internal/",
        "http://solace-api.solace-mail.svc.cluster.local/",
        "http://stalwart-gate.solace.internal/",
        "https://127.0.0.1:58080/jmap/session",
        "http://localhost:4131/api/health",
        "webcal://169.254.169.254/feed.ics",
        "webcal://localhost/feed.ics",
        "  http://127.0.0.1/padded.ics  ",
    ];
    for url in urls {
        let response = create(&mut user, url).await;
        expect_field_error(&response, &create_error(PRIVATE_NETWORK), "url");
    }
    assert_eq!(own_subscription_count(&app, &user).await, 0);
    assert_eq!(
        own_calendar_count(&app, &user).await,
        0,
        "no calendar is created for a refused feed"
    );
}

/// A plain DNS name the backend's host resolves to loopback, so only the connect-time check catches it; some containers know only `ip6-localhost`.
fn loopback_feed() -> String {
    let host =
        std::env::var("TEST_LOOPBACK_DNS_NAME").unwrap_or_else(|_| "localhost.localdomain".into());
    format!("http://{host}/feed.ics")
}

#[tokio::test]
async fn create_refuses_hosts_that_resolve_to_loopback_at_connect_time() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let response = create(&mut user, &loopback_feed()).await;
    expect_field_error(&response, &create_error(PRIVATE_NETWORK), "url");
    assert_eq!(own_subscription_count(&app, &user).await, 0);
}

#[tokio::test]
async fn create_rejects_unsupported_schemes_and_credentials() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let cases = [
        ("ftp://example.com/feed.ics", UNSUPPORTED_SCHEME),
        ("file:///etc/passwd", UNSUPPORTED_SCHEME),
        ("gopher://example.com/", UNSUPPORTED_SCHEME),
        ("javascript:alert(1)", UNSUPPORTED_SCHEME),
        ("data:text/calendar,BEGIN:VCALENDAR", UNSUPPORTED_SCHEME),
        ("http://user:secret@example.com/feed.ics", INVALID_URL),
        ("https://user@example.com/feed.ics", INVALID_URL),
        ("webcal://user:secret@example.com/feed.ics", INVALID_URL),
    ];
    for (url, reason) in cases {
        let response = create(&mut user, url).await;
        expect_field_error(&response, &create_error(reason), "url");
    }
    assert_eq!(own_subscription_count(&app, &user).await, 0);
}

#[tokio::test]
async fn create_validates_the_body() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for (field, invalid, message) in [
        ("id", json!("feed-1"), "Invalid"),
        ("url", json!("not a url"), "Invalid url"),
        ("url", json!("http://[fe80::1%25eth0]/"), "Invalid url"),
        (
            "encryptedName",
            json!(7),
            "Expected string, received number",
        ),
        ("color", json!("navy"), COLOR_MESSAGE),
        ("color", json!("#12345"), COLOR_MESSAGE),
        (
            "encryptionKeyVersion",
            json!(0),
            "Number must be greater than or equal to 1",
        ),
    ] {
        let mut body = json!({"id": hex(16), "encryptedName": fake_envelope(), "encryptionKeyVersion": 1, "encryptedUrl": fake_envelope(), "url": "https://example.com/feed.ics"});
        body[field] = invalid;
        expect_invalid(&user.post("/api/subscriptions", body).await, message, field);
    }
    let missing = ok(user
        .post("/api/subscriptions", json!({}))
        .await
        .expect_error(400, "Validation Error", "Required"));
    assert_eq!(
        missing["details"]["issues"],
        json!([
            {"path":"id","message":"Required"}, {"path":"encryptedName","message":"Required"},
            {"path":"encryptionKeyVersion","message":"Required"}, {"path":"url","message":"Required"}, {"path":"encryptedUrl","message":"Required"}
        ])
    );
    let body = json!({"id": hex(16), "encryptedName": fake_envelope(), "encryptionKeyVersion": 1, "encryptedUrl": fake_envelope(), "url": "https://example.com/feed.ics", "userId": user.id});
    expect_unknown_field(&user.post("/api/subscriptions", body).await, "userId");
    assert_eq!(own_subscription_count(&app, &user).await, 0);
}

#[tokio::test]
async fn create_refuses_readable_or_blank_names_before_fetching() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut body = json!({"id": hex(16), "encryptedName": "   ", "encryptionKeyVersion": 1, "encryptedUrl": fake_envelope(), "url": "http://127.0.0.1/feed.ics"});
    expect_field_error(
        &user.post("/api/subscriptions", body.clone()).await,
        "Encrypted calendar name cannot be empty",
        "encryptedName",
    );
    body["encryptedName"] = json!(fake_envelope());
    body["name"] = json!("Synthetic private name");
    expect_unknown_field(&user.post("/api/subscriptions", body).await, "name");
    assert_eq!(own_subscription_count(&app, &user).await, 0);
}

/// `(name, calendar name, encrypted name, encryption state, tokens)` of a feed and its calendar.
async fn name_columns(
    app: &TestApp,
    feed: &Feed,
) -> (String, String, Option<String>, String, Option<String>) {
    sqlx::query_as(
        "SELECT s.name, c.name, c.encrypted_name, c.encryption_state, c.blind_index_tokens \
         FROM calendar_subscription s JOIN calendar c ON c.id = s.calendar_id WHERE s.id = $1",
    )
    .bind(&feed.subscription_id)
    .fetch_one(&app.db)
    .await
    .expect("name columns")
}

async fn readable_feed_names(user: &mut TestUser) -> Vec<String> {
    let report: EncryptionUpgrades = ok(user
        .get("/api/e2ee/upgrades")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    report
        .subscriptions_with_readable_names
        .into_iter()
        .map(|id| id.0)
        .collect()
}

#[tokio::test]
async fn sealing_a_feed_name_blanks_both_readable_copies_and_then_refuses_readable_renames() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut other = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    assert_eq!(
        readable_feed_names(&mut user).await,
        std::slice::from_ref(&feed.subscription_id)
    );
    assert!(readable_feed_names(&mut other).await.is_empty());

    let foreign = other
        .put(&path, json!({"encryptedName": fake_envelope()}))
        .await;
    assert_eq!(foreign.status.as_u16(), 404);
    expect_unknown_field(
        &user
            .put(
                &path,
                json!({"name":"Clinic", "encryptedName":fake_envelope()}),
            )
            .await,
        "name",
    );
    assert_eq!(name_columns(&app, &feed).await.0, "Feed");

    let sealed_name = fake_envelope();
    let sealed: CalendarSubscription = ok(user
        .put(
            &path,
            json!({"encryptedName": sealed_name, "encryptionKeyVersion": 1, "isActive": false}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(sealed.name, "");
    assert!(!sealed.is_active);
    assert_eq!(
        (
            sealed.calendar.name.as_str(),
            sealed.calendar.encrypted_name.as_deref(),
            sealed.calendar.encryption_state.as_str(),
        ),
        ("", Some(sealed_name.as_str()), "encrypted")
    );
    assert_eq!(
        name_columns(&app, &feed).await,
        (
            String::new(),
            String::new(),
            Some(sealed_name.clone()),
            "encrypted".into(),
            None
        )
    );
    assert!(readable_feed_names(&mut user).await.is_empty());

    expect_unknown_field(&user.put(&path, json!({"name":"Clinic"})).await, "name");
    let recolored: CalendarSubscription = ok(user
        .put(&path, json!({"color": "teal"}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(recolored.calendar.color, "teal");
    assert_eq!(name_columns(&app, &feed).await.2, Some(sealed_name));
}

#[tokio::test]
async fn sealing_with_a_stale_name_revision_preserves_newer_readable_and_sealed_names() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let other_feed = insert_feed(&app, &user, "https://example.com/other.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    let subscriptions: Vec<CalendarSubscription> = ok(user.get("/api/subscriptions").await.dto());
    let original = subscriptions
        .iter()
        .find(|entry| entry.id.0 == feed.subscription_id)
        .expect("feed");
    let other = subscriptions
        .iter()
        .find(|entry| entry.id.0 == other_feed.subscription_id)
        .expect("other feed");
    assert_ne!(
        original.name_revision, other.name_revision,
        "the revision is bound to the feed"
    );
    let renamed: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedName": fake_envelope()}))
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));

    ok(user
        .put(&path, json!({"encryptedName": fake_envelope(), "expectedNameRevision": original.name_revision, "isActive": false}))
        .await
        .expect_error(409, "Conflict", "The calendar name changed on another device. Try again."));
    assert_eq!(
        name_columns(&app, &feed).await.2,
        renamed.calendar.encrypted_name
    );
    let is_active: bool =
        sqlx::query_scalar("SELECT is_active FROM calendar_subscription WHERE id = $1")
            .bind(&feed.subscription_id)
            .fetch_one(&app.db)
            .await
            .expect("rejected changes are rolled back");
    assert!(is_active);

    let sealed: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedName": fake_envelope(), "expectedNameRevision": renamed.name_revision}))
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));
    let newest_name = fake_envelope();
    let newest: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedName": newest_name}))
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));
    assert_ne!(sealed.name_revision, newest.name_revision);
    ok(user
        .put(
            &path,
            json!({"encryptedName": fake_envelope(), "expectedNameRevision": sealed.name_revision}),
        )
        .await
        .expect_error(
            409,
            "Conflict",
            "The calendar name changed on another device. Try again.",
        ));
    assert_eq!(name_columns(&app, &feed).await.2, Some(newest_name));
}

#[tokio::test]
async fn sealing_url_with_a_stale_name_revision_preserves_newer_url() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/old.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    let subscriptions: Vec<CalendarSubscription> = ok(user.get("/api/subscriptions").await.dto());
    let original = subscriptions
        .iter()
        .find(|entry| entry.id.0 == feed.subscription_id)
        .expect("feed");
    let newer_url = fake_envelope();
    let updated: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedUrl": newer_url}))
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));
    assert_ne!(
        original.name_revision, updated.name_revision,
        "changing the feed URL invalidates an earlier revision"
    );

    ok(user
        .put(
            &path,
            json!({"encryptedUrl": fake_envelope(), "expectedNameRevision": original.name_revision}),
        )
        .await
        .expect_error(
            409,
            "Conflict",
            "The calendar name changed on another device. Try again.",
        ));
    let stored: Option<String> =
        sqlx::query_scalar("SELECT encrypted_url FROM calendar_subscription WHERE id = $1")
            .bind(&feed.subscription_id)
            .fetch_one(&app.db)
            .await
            .expect("newer url preserved");
    assert_eq!(stored.as_deref(), Some(newer_url.as_str()));

    let latest_url = fake_envelope();
    let sealed: CalendarSubscription = ok(user
        .put(
            &path,
            json!({"encryptedUrl": latest_url, "expectedNameRevision": updated.name_revision}),
        )
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));
    assert_ne!(updated.name_revision, sealed.name_revision);
    let stored: Option<String> =
        sqlx::query_scalar("SELECT encrypted_url FROM calendar_subscription WHERE id = $1")
            .bind(&feed.subscription_id)
            .fetch_one(&app.db)
            .await
            .expect("matching revision updates url");
    assert_eq!(stored.as_deref(), Some(latest_url.as_str()));
}

#[tokio::test]
async fn readable_renames_are_rejected_for_historical_and_sealed_feeds() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    expect_unknown_field(
        &user.put(&path, json!({"name":"Synthetic name"})).await,
        "name",
    );
    let ciphertext = fake_envelope();
    ok(user
        .put(&path, json!({"encryptedName": ciphertext}))
        .await
        .expect_status(200));
    expect_unknown_field(
        &user.put(&path, json!({"name":"Synthetic name"})).await,
        "name",
    );
    assert_eq!(name_columns(&app, &feed).await.2, Some(ciphertext));
}

#[tokio::test]
async fn create_refuses_a_url_the_user_already_follows() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let url = format!("http://127.0.0.1/{}.ics", hex(4));
    insert_feed(&app, &owner, &url, 0).await;

    expect_field_error(
        &create(&mut owner, &url).await,
        "You are already subscribed to this calendar URL",
        "url",
    );
    // Uniqueness is per user, so someone else reaches the fetch (and its refusal) instead.
    expect_field_error(
        &create(&mut other, &url).await,
        &create_error(PRIVATE_NETWORK),
        "url",
    );
    assert_eq!(own_subscription_count(&app, &owner).await, 1);
    assert_eq!(own_subscription_count(&app, &other).await, 0);
}

#[tokio::test]
async fn list_returns_own_feeds_newest_first_with_calendar_and_sync_log_count() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let other = app.user().await;
    let older = insert_feed(&app, &owner, "https://example.com/older.ics", 30).await;
    let newer = insert_feed(&app, &owner, "https://example.com/newer.ics", 5).await;
    insert_feed(&app, &other, "https://example.com/other.ics", 0).await;
    for status in ["success", "error"] {
        sqlx::query(
            "INSERT INTO calendar_sync_log (id, subscription_id, status) VALUES ($1, $2, $3)",
        )
        .bind(format!("suitelog{}", hex(8)))
        .bind(&older.subscription_id)
        .bind(status)
        .execute(&app.db)
        .await
        .expect("insert sync log");
    }

    let list: Vec<CalendarSubscription> = ok(owner
        .get("/api/subscriptions")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));

    let ids: Vec<&str> = list.iter().map(|s| s.id.0.as_str()).collect();
    assert_eq!(
        ids,
        [
            newer.subscription_id.as_str(),
            older.subscription_id.as_str()
        ]
    );
    let first = &list[1];
    assert_eq!(first.url, "https://example.com/older.ics");
    assert_eq!(first.user_id.0, owner.id);
    assert_eq!(first.calendar_id.0, older.calendar_id);
    assert_eq!(
        (
            first.is_active,
            first.sync_interval_minutes,
            first.last_sync_status.as_str()
        ),
        (true, 15, "pending")
    );
    assert_eq!(
        (&first.last_error_message, &first.etag, &first.last_modified),
        (&None, &None, &None)
    );
    assert_eq!(first.count.as_ref().map(|c| c.sync_logs), Some(2));
    assert_eq!(list[0].count.as_ref().map(|c| c.sync_logs), Some(0));
    let calendar = &first.calendar;
    assert_eq!(calendar.id.0, older.calendar_id);
    assert_eq!(
        (
            calendar.kind.as_str(),
            calendar.is_sync_only,
            calendar.color.as_str()
        ),
        ("subscribed", true, "#6366f1")
    );
    assert_eq!(calendar.blind_index_tokens, None);
    let (last_sync_at, created_at): (String, String) = sqlx::query_as(&format!(
        "SELECT {}, {} FROM calendar_subscription WHERE id = $1",
        iso("last_sync_at"),
        iso("created_at")
    ))
    .bind(&older.subscription_id)
    .fetch_one(&app.db)
    .await
    .expect("subscription times");
    assert_eq!(first.last_sync_at, Some(Timestamp(last_sync_at)));
    assert_eq!(first.created_at, Timestamp(created_at));

    let forged: Vec<CalendarSubscription> = ok(owner
        .get(&format!("/api/subscriptions?userId={}", other.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(forged, list, "a userId in the query is ignored");

    let empty: Vec<CalendarSubscription> = ok(app
        .user()
        .await
        .get("/api/subscriptions")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(empty.is_empty());
}

#[tokio::test]
async fn update_changes_the_feed_and_its_mirrored_calendar() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;

    let updated: CalendarSubscription = ok(user
        .put(
            &format!("/api/subscriptions/{}", feed.subscription_id),
            json_body(&UpdateSubscriptionRequest {
                encrypted_name: Some(fake_envelope()),
                color: Some("teal".into()),
                is_active: Some(false),
                sync_interval_minutes: Some(60),
                ..Default::default()
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));

    assert_eq!(updated.name, "");
    assert_eq!(
        (updated.is_active, updated.sync_interval_minutes),
        (false, 60)
    );
    assert_eq!(
        (
            updated.calendar.name.as_str(),
            updated.calendar.color.as_str()
        ),
        ("", "teal")
    );
    assert_eq!(updated.count, None, "only the list carries _count");
    assert_eq!(
        subscription_state(&app, &feed.subscription_id).await,
        ("".into(), false, 60, "pending".into(), None)
    );
    assert_eq!(
        calendar_state(&app, &feed.calendar_id).await,
        ("".into(), "teal".into(), "subscribed".into(), true)
    );

    let paused_only: CalendarSubscription = ok(user
        .put(
            &format!("/api/subscriptions/{}", feed.subscription_id),
            json!({"isActive": true}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(paused_only.is_active);
    assert_eq!(
        (
            paused_only.name.as_str(),
            paused_only.calendar.color.as_str()
        ),
        ("", "teal"),
        "omitted fields stay"
    );
}

#[tokio::test]
async fn update_accepts_every_named_color_and_hex_colors() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    for color in NAMED_COLORS.into_iter().chain(["#FF5733", "#abc"]) {
        let updated: CalendarSubscription = ok(user
            .put(&path, json!({"color": color}))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(updated.calendar.color, color);
        assert_eq!(calendar_state(&app, &feed.calendar_id).await.1, color);
    }
    let renamed: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedName": fake_envelope()}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        renamed.calendar.color, "#abc",
        "an update without color keeps it"
    );
}

#[tokio::test]
async fn update_rejects_invalid_colors_listing_every_allowed_one() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    for color in [
        "chartreuse",
        "BLUE",
        "navy",
        "#GGG",
        "#12345",
        "rgb(0,0,0)",
        "invalid",
    ] {
        let error = expect_invalid(
            &user.put(&path, json!({"color": color})).await,
            COLOR_MESSAGE,
            "color",
        );
        for allowed in NAMED_COLORS {
            assert!(
                error["message"]
                    .as_str()
                    .is_some_and(|m| m.contains(allowed)),
                "{error}"
            );
        }
    }
    assert_eq!(calendar_state(&app, &feed.calendar_id).await.1, "#6366f1");
}

#[tokio::test]
async fn update_validates_names_intervals_and_fields() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);

    expect_field_error(
        &user.put(&path, json!({"encryptedName":"   "})).await,
        "Encrypted calendar name cannot be empty",
        "encryptedName",
    );
    expect_unknown_field(
        &user.put(&path, json!({"name":"a".repeat(101)})).await,
        "name",
    );
    for (body, message, field) in [
        (
            json!({"syncIntervalMinutes": 4}),
            "Number must be greater than or equal to 5",
            "syncIntervalMinutes",
        ),
        (
            json!({"syncIntervalMinutes": 1441}),
            "Number must be less than or equal to 1440",
            "syncIntervalMinutes",
        ),
        (
            json!({"syncIntervalMinutes": 5.5}),
            "Expected integer, received float",
            "syncIntervalMinutes",
        ),
        (
            json!({"isActive": "yes"}),
            "Expected boolean, received string",
            "isActive",
        ),
        (
            json!({"encryptedName": null}),
            "Expected string, received null",
            "encryptedName",
        ),
    ] {
        expect_invalid(&user.put(&path, body).await, message, field);
    }
    expect_unknown_field(
        &user
            .put(
                &path,
                json!({"encryptedName": fake_envelope(), "userId": user.id}),
            )
            .await,
        "userId",
    );
    expect_unknown_field(
        &user
            .put(&path, json!({"url": "https://example.com/other.ics"}))
            .await,
        "url",
    );
    assert_eq!(
        subscription_state(&app, &feed.subscription_id).await,
        ("Feed".into(), true, 15, "pending".into(), None)
    );

    let longest: CalendarSubscription = ok(user
        .put(
            &path,
            json!({"encryptedName": "b".repeat(100), "syncIntervalMinutes": 1440}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (
            longest.calendar.encrypted_name.unwrap().len(),
            longest.sync_interval_minutes
        ),
        (100, 1440)
    );
}

#[tokio::test]
async fn missing_and_foreign_feeds_are_not_found() {
    let app = TestApp::spawn().await;
    let owner = app.user().await;
    let mut other = app.user().await;
    let feed = insert_feed(&app, &owner, "https://example.com/feed.ics", 0).await;
    let event_id = insert_synced_event(&app, &owner, &feed).await;
    let foreign = format!("/api/subscriptions/{}", feed.subscription_id);

    for path in [foreign.as_str(), "/api/subscriptions/does-not-exist"] {
        for response in [
            other.put(path, json!({"color": "rose"})).await,
            other.delete(path).await,
            other.post(&format!("{path}/sync"), json!({})).await,
        ] {
            ok(response.expect_error(404, "Not Found", "Subscription not found"));
        }
    }

    assert_eq!(
        subscription_state(&app, &feed.subscription_id).await,
        ("Feed".into(), true, 15, "pending".into(), None)
    );
    assert_eq!(calendar_state(&app, &feed.calendar_id).await.1, "#6366f1");
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1 AND is_synced",
            &event_id
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_sync_log WHERE subscription_id = $1",
            &feed.subscription_id
        )
        .await,
        0,
        "a foreign sync never starts"
    );
}

#[tokio::test]
async fn delete_keeps_events_and_turns_the_calendar_into_an_owned_one() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for query in ["", "?deleteEvents=false", "?deleteEvents="] {
        let feed = insert_feed(
            &app,
            &user,
            &format!("https://example.com/{}.ics", hex(4)),
            0,
        )
        .await;
        let event_id = insert_synced_event(&app, &user, &feed).await;
        sqlx::query("INSERT INTO calendar_sync_log (id, subscription_id, status) VALUES ($1, $2, 'success')")
            .bind(format!("suitelog{}", hex(8)))
            .bind(&feed.subscription_id)
            .execute(&app.db)
            .await
            .expect("insert sync log");

        let deleted: DeleteSubscriptionResponse = ok(user
            .delete(&format!(
                "/api/subscriptions/{}{query}",
                feed.subscription_id
            ))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(deleted, DeleteSubscriptionResponse { success: true });

        let event: (Option<String>, bool, Option<String>, bool, String) = sqlx::query_as(
            "SELECT subscription_id, is_synced, external_id, synced_at IS NULL, calendar_id FROM calendar_event WHERE id = $1",
        )
        .bind(&event_id)
        .fetch_one(&app.db)
        .await
        .expect("kept event");
        assert_eq!(
            event,
            (None, false, None, true, feed.calendar_id.clone()),
            "{query}"
        );
        let calendar = calendar_state(&app, &feed.calendar_id).await;
        assert_eq!(
            (calendar.2.as_str(), calendar.3),
            ("owned", false),
            "{query}"
        );
        for table in [
            "calendar_subscription WHERE id",
            "calendar_sync_log WHERE subscription_id",
        ] {
            assert_eq!(
                count(
                    &app.db,
                    &format!("SELECT count(*) FROM {table} = $1"),
                    &feed.subscription_id
                )
                .await,
                0,
                "{table} {query}"
            );
        }
    }
}

#[tokio::test]
async fn a_kept_feed_calendar_and_its_events_can_be_sealed_until_no_plaintext_is_left() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/kept.ics", 0).await;
    let events = [
        insert_synced_event(&app, &user, &feed).await,
        insert_synced_event(&app, &user, &feed).await,
    ];
    sqlx::query(
        "UPDATE calendar_event SET description = 'Agenda', location = 'Room 1' WHERE id = $1",
    )
    .bind(&events[0])
    .execute(&app.db)
    .await
    .expect("feed details");
    ok(user
        .delete(&format!("/api/subscriptions/{}", feed.subscription_id))
        .await
        .expect_status(200));
    // The released calendar is writable, so plaintext edits are refused until a client seals it.
    expect_field_error(
        &user
            .put(
                &format!("/api/events/{}", events[0]),
                json!({"color": "red"}),
            )
            .await,
        "Event encryption requires an active encryption session.",
        "encryptedContent",
    );

    ok(user
        .put(
            &format!("/api/calendars/{}", feed.calendar_id),
            json!({"encryptedName": fake_envelope(), "blindIndexTokens": [fake_token()]}),
        )
        .await
        .expect_status(200));
    for event in &events {
        ok(user
            .post(
                &format!("/api/events/{event}/seal-encryption"),
                json!({"encryptedContent": fake_envelope(), "blindIndexTokens": [fake_token()], "encryptionKeyVersion": 2}),
            )
            .await
            .expect_status(200));
    }

    let calendar: (String, bool, String) = sqlx::query_as(
        "SELECT name, encrypted_name IS NOT NULL, encryption_state FROM calendar WHERE id = $1",
    )
    .bind(&feed.calendar_id)
    .fetch_one(&app.db)
    .await
    .expect("calendar row");
    assert_eq!(calendar, (String::new(), true, "encrypted".into()));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE calendar_id = $1 \
             AND (title <> '' OR description IS NOT NULL OR location IS NOT NULL OR encryption_state <> 'encrypted' OR encrypted_content IS NULL)",
            &feed.calendar_id
        )
        .await,
        0,
        "no plaintext is left once the client has sealed everything"
    );
    ok(user
        .put(
            &format!("/api/events/{}", events[0]),
            json!({"color": "red"}),
        )
        .await
        .expect_status(200));
}

#[tokio::test]
async fn delete_with_delete_events_removes_events_and_the_calendar() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let event_id = insert_synced_event(&app, &user, &feed).await;
    let unrelated = owned_calendar(&mut user).await;

    let deleted: DeleteSubscriptionResponse = ok(user
        .delete(&format!(
            "/api/subscriptions/{}?deleteEvents=true",
            feed.subscription_id
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(deleted.success);
    for (sql, id) in [
        (
            "SELECT count(*) FROM calendar_event WHERE id = $1",
            &event_id,
        ),
        (
            "SELECT count(*) FROM calendar WHERE id = $1",
            &feed.calendar_id,
        ),
        (
            "SELECT count(*) FROM calendar_subscription WHERE id = $1",
            &feed.subscription_id,
        ),
    ] {
        assert_eq!(count(&app.db, sql, id).await, 0, "{sql}");
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar WHERE id = $1",
            &unrelated
        )
        .await,
        1
    );
}

#[tokio::test]
async fn delete_validates_its_query() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    for (query, message, field) in [
        (
            "?deleteEvents=maybe",
            "Expected boolean, received string",
            "deleteEvents",
        ),
        (
            "?deleteEvents=1",
            "Expected boolean, received string",
            "deleteEvents",
        ),
    ] {
        expect_invalid(
            &user.delete(&format!("{path}{query}")).await,
            message,
            field,
        );
    }
    expect_unknown_field(
        &user.delete(&format!("{path}?userId={}", user.id)).await,
        "userId",
    );
    assert_eq!(own_subscription_count(&app, &user).await, 1);
}

#[tokio::test]
async fn sync_refuses_a_stored_private_url_and_records_the_failure() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "http://169.254.169.254/latest/meta-data", 0).await;
    let event_id = insert_synced_event(&app, &user, &feed).await;
    let (before,): (String,) = sqlx::query_as(&format!(
        "SELECT {} FROM calendar_subscription WHERE id = $1",
        iso("last_sync_at")
    ))
    .bind(&feed.subscription_id)
    .fetch_one(&app.db)
    .await
    .expect("last sync");

    let response = user
        .post(
            &format!("/api/subscriptions/{}/sync", feed.subscription_id),
            json!({}),
        )
        .await;
    expect_field_error(&response, PRIVATE_NETWORK, "url");

    let logs: Vec<SyncLogRow> = sqlx::query_as(
        "SELECT status, error_message, events_added, events_updated, events_deleted, http_status_code, \
         completed_at IS NOT NULL, sync_duration_ms IS NOT NULL FROM calendar_sync_log WHERE subscription_id = $1",
    )
    .bind(&feed.subscription_id)
    .fetch_all(&app.db)
    .await
    .expect("sync logs");
    assert_eq!(
        logs,
        [(
            "error".into(),
            Some(PRIVATE_NETWORK.into()),
            0,
            0,
            0,
            None,
            true,
            true
        )]
    );
    let state = subscription_state(&app, &feed.subscription_id).await;
    assert_eq!(
        (state.3.as_str(), state.4.as_deref()),
        ("error", Some(PRIVATE_NETWORK))
    );
    let (after,): (String,) = sqlx::query_as(&format!(
        "SELECT {} FROM calendar_subscription WHERE id = $1",
        iso("last_sync_at")
    ))
    .bind(&feed.subscription_id)
    .fetch_one(&app.db)
    .await
    .expect("last sync");
    assert!(after >= before, "a failed sync still stamps last_sync_at");
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1 AND is_synced",
            &event_id
        )
        .await,
        1,
        "events survive a failed sync"
    );

    let listed: Vec<CalendarSubscription> = ok(user.get("/api/subscriptions").await.dto());
    assert_eq!(listed[0].last_sync_status, SyncStatus::Error);
    assert_eq!(
        listed[0].last_error_message.as_deref(),
        Some(PRIVATE_NETWORK)
    );
    assert_eq!(listed[0].count.as_ref().map(|c| c.sync_logs), Some(1));
}

#[tokio::test]
async fn sync_revalidates_every_stored_url() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let loopback = loopback_feed();
    let cases = [
        (loopback.as_str(), PRIVATE_NETWORK),
        ("webcal://[::ffff:10.0.0.1]/feed.ics", PRIVATE_NETWORK),
        ("http://0x7f000001/feed.ics", PRIVATE_NETWORK),
        ("ftp://example.com/feed.ics", UNSUPPORTED_SCHEME),
        ("https://user:secret@example.com/feed.ics", INVALID_URL),
        ("not a url", INVALID_URL),
    ];
    for (url, message) in cases {
        let feed = insert_feed(&app, &user, url, 0).await;
        let response = user
            .post(
                &format!("/api/subscriptions/{}/sync", feed.subscription_id),
                json!({}),
            )
            .await;
        expect_field_error(&response, message, "url");
        let state = subscription_state(&app, &feed.subscription_id).await;
        assert_eq!(
            (state.3.as_str(), state.4.as_deref()),
            ("error", Some(message)),
            "{url}"
        );
    }
}

#[tokio::test]
async fn manual_sync_also_runs_for_paused_feeds() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "http://10.0.0.1/feed.ics", 0).await;
    sqlx::query("UPDATE calendar_subscription SET is_active = false WHERE id = $1")
        .bind(&feed.subscription_id)
        .execute(&app.db)
        .await
        .expect("pause feed");
    let path = format!("/api/subscriptions/{}/sync", feed.subscription_id);
    expect_field_error(&user.post(&path, json!({})).await, PRIVATE_NETWORK, "url");
    // Shipped binaries may send no body at all.
    let no_body = ok(user
        .agent
        .send(reqwest::Method::POST, &path, None, &[])
        .await);
    expect_field_error(&no_body, PRIVATE_NETWORK, "url");
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_sync_log WHERE subscription_id = $1 AND status = 'error'",
            &feed.subscription_id
        )
        .await,
        2
    );
}

/// `(url, encrypted_url)` of a feed as stored.
async fn stored_url(app: &TestApp, feed: &Feed) -> (String, Option<String>) {
    sqlx::query_as("SELECT url, encrypted_url FROM calendar_subscription WHERE id = $1")
        .bind(&feed.subscription_id)
        .fetch_one(&app.db)
        .await
        .expect("feed url")
}

async fn readable_feed_urls(user: &mut TestUser) -> Vec<String> {
    let report: EncryptionUpgrades = ok(user
        .get("/api/e2ee/upgrades")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    report
        .subscriptions_with_readable_urls
        .into_iter()
        .map(|id| id.0)
        .collect()
}

#[tokio::test]
async fn sealing_a_feed_url_leaves_only_a_placeholder_and_the_ciphertext() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut other = app.user().await;
    let feed = insert_feed(
        &app,
        &user,
        "https://example.com/private.ics?token=secret",
        0,
    )
    .await;
    let path = format!("/api/subscriptions/{}", feed.subscription_id);
    assert_eq!(
        readable_feed_urls(&mut user).await,
        std::slice::from_ref(&feed.subscription_id)
    );
    assert!(readable_feed_urls(&mut other).await.is_empty());
    expect_invalid(
        &user.put(&path, json!({"encryptedUrl": ""})).await,
        "String must contain at least 1 character(s)",
        "encryptedUrl",
    );
    let foreign = other
        .put(&path, json!({"encryptedUrl": fake_envelope()}))
        .await;
    assert_eq!(foreign.status.as_u16(), 404);

    let sealed_url = fake_envelope();
    let sealed: CalendarSubscription = ok(user
        .put(&path, json!({"encryptedUrl": sealed_url}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let placeholder = format!("sealed:{}", feed.subscription_id);
    assert_eq!(
        (sealed.url.as_str(), sealed.encrypted_url.as_deref()),
        (placeholder.as_str(), Some(sealed_url.as_str()))
    );
    assert_eq!(
        stored_url(&app, &feed).await,
        (placeholder.clone(), Some(sealed_url.clone()))
    );
    let listed: Vec<CalendarSubscription> = ok(user.get("/api/subscriptions").await.dto());
    assert_eq!(
        listed[0].encrypted_url.as_deref(),
        Some(sealed_url.as_str())
    );
    assert_eq!(listed[0].url, placeholder);
    assert!(readable_feed_urls(&mut user).await.is_empty());
}

#[tokio::test]
async fn a_sealed_feed_syncs_only_from_the_url_in_the_request() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let sealed = insert_feed(&app, &user, "https://example.com/sealed.ics", 0).await;
    let readable = insert_feed(&app, &user, "http://10.0.0.1/feed.ics", 0).await;
    ok(user
        .put(
            &format!("/api/subscriptions/{}", sealed.subscription_id),
            json!({"encryptedUrl": fake_envelope()}),
        )
        .await
        .expect_status(200));
    let sync = |feed: &Feed| format!("/api/subscriptions/{}/sync", feed.subscription_id);
    let update = "Update the app to sync this calendar.";

    expect_field_error(&user.post(&sync(&sealed), json!({})).await, update, "url");
    expect_field_error(&user.post(&sync(&sealed), json!(null)).await, update, "url");
    let no_body = ok(user
        .agent
        .send(reqwest::Method::POST, &sync(&sealed), None, &[])
        .await);
    expect_field_error(&no_body, update, "url");
    expect_invalid(
        &user.post(&sync(&sealed), json!({"url": "not a url"})).await,
        "Invalid url",
        "url",
    );
    expect_unknown_field(
        &user
            .post(
                &sync(&sealed),
                json!({"url": "https://example.com/x.ics", "id": "x"}),
            )
            .await,
        "id",
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_sync_log WHERE subscription_id = $1",
            &sealed.subscription_id
        )
        .await,
        0,
        "refused requests never start a sync"
    );

    // The body URL is fetched, so its refusal is recorded; the stored placeholder would answer an unsupported scheme.
    expect_field_error(
        &user
            .post(&sync(&sealed), json!({"url": "http://127.0.0.1/feed.ics"}))
            .await,
        PRIVATE_NETWORK,
        "url",
    );
    let state = subscription_state(&app, &sealed.subscription_id).await;
    assert_eq!(
        (state.3.as_str(), state.4.as_deref()),
        ("error", Some(PRIVATE_NETWORK))
    );
    assert_eq!(
        stored_url(&app, &sealed).await.0,
        format!("sealed:{}", sealed.subscription_id),
        "the body URL is never stored"
    );

    // A readable feed keeps syncing its stored URL, whatever the body says.
    expect_field_error(
        &user
            .post(
                &sync(&readable),
                json!({"url": "ftp://example.com/feed.ics"}),
            )
            .await,
        PRIVATE_NETWORK,
        "url",
    );
}

#[tokio::test]
async fn a_sealed_create_with_a_private_url_is_refused_and_stores_nothing() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let response = user
        .post(
            "/api/subscriptions",
            json!({
                "id": hex(16),
                "encryptedName": fake_envelope(),
                "encryptionKeyVersion": 1,
                "url": "http://169.254.169.254/latest/meta-data",
                "encryptedUrl": fake_envelope(),
            }),
        )
        .await;
    expect_field_error(&response, &create_error(PRIVATE_NETWORK), "url");
    expect_invalid(
        &user
            .post(
                "/api/subscriptions",
                json!({"id": hex(16), "encryptedName": fake_envelope(), "encryptionKeyVersion": 1, "url": "https://example.com/feed.ics", "encryptedUrl": "x".repeat(4097)}),
            )
            .await,
        "String must contain at most 4096 character(s)",
        "encryptedUrl",
    );
    assert_eq!(own_subscription_count(&app, &user).await, 0);
    assert_eq!(own_calendar_count(&app, &user).await, 0);
}

#[tokio::test]
async fn non_ascii_rule_parts_and_property_names_still_import() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VTIMEZONE",
        "TZID:Snow time",
        "BEGIN:STANDARD",
        "DTSTART:19701025T030000",
        "TZOFFSETFROM:+0200",
        "TZOFFSETTO:+0100",
        "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=☃",
        "END:STANDARD",
        "END:VTIMEZONE",
        "BEGIN:VEVENT",
        "UID:snow@example.com",
        "DTSTART;TZID=Snow time:20261101T090000",
        "SUMMARY:Snow",
        "€X-A:1",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
    ]
    .join("\r\n");
    // A staged invitation is the last route that parses a posted file on the server.
    ok(user
        .post(
            "/api/events/invitations/import-ics",
            json!({"icsContent": ics}),
        )
        .await
        .expect_status(200));
    let events = count(
        &app.db,
        "SELECT count(*) FROM calendar_event WHERE external_id = 'snow@example.com' AND user_id = $1",
        &user.id,
    )
    .await;
    assert_eq!(events, 1);
}

/// Stages `lines` through the invitation import, which parses on the server like feed sync.
async fn stage(user: &mut TestUser, lines: &[&str]) -> InvitationImportSummary {
    ok(user
        .post(
            "/api/events/invitations/import-ics",
            json!({"icsContent": lines.join("\r\n")}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

/// `(external id, timezone, start, end, all day, rule)` of the user's staged rows.
async fn staged_rows(
    app: &TestApp,
    user: &TestUser,
) -> Vec<(String, String, String, String, bool, Option<String>)> {
    sqlx::query_as(&format!(
        "SELECT external_id, timezone, {}, {}, all_day, recurrence FROM calendar_event WHERE user_id = $1 ORDER BY external_id",
        iso("start"),
        iso("\"end\"")
    ))
    .bind(&user.id)
    .fetch_all(&app.db)
    .await
    .expect("staged rows")
}

async fn amsterdam_user(app: &TestApp) -> TestUser {
    let mut user = app.user().await;
    ok(user
        .put("/api/settings", json!({"timezone": "Europe/Amsterdam"}))
        .await
        .expect_status(200));
    user
}

#[tokio::test]
async fn an_unreadable_rule_fails_only_its_event() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let summary = stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VEVENT",
            "UID:broken@example.com",
            "DTSTART:20261101T090000Z",
            "SUMMARY:Broken",
            "RRULE:FREQ=FORTNIGHTLY",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:yearly@example.com",
            "DTSTART:20260715T090000Z",
            "DTSTART:20260716T090000Z",
            "SUMMARY:Yearly",
            "RRULE:FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=15",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:offset@example.com",
            "DTSTART;TZID=+0100:20261102T090000",
            "SUMMARY:Offset",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    assert_eq!(summary.events_created, 2);
    assert_eq!(
        summary.errors,
        [
            "Decrypted mail invitation: Failed to parse event broken@example.com: Invalid FREQ value: FORTNIGHTLY"
        ]
    );
    let rows = staged_rows(&app, &user).await;
    assert_eq!(
        (
            rows[0].0.as_str(),
            rows[0].1.as_str(),
            rows[0].2.as_str(),
            &rows[0].5
        ),
        (
            "offset@example.com",
            "Etc/GMT-1",
            "2026-11-02T08:00:00.000Z",
            &None
        ),
        "an offset TZID is a fixed offset"
    );
    assert_eq!(
        (rows[1].0.as_str(), rows[1].2.as_str()),
        ("yearly@example.com", "2026-07-15T09:00:00.000Z"),
        "the first DTSTART wins"
    );
    let rule: Value = serde_json::from_str(rows[1].5.as_deref().expect("rule")).expect("rule json");
    assert_eq!(
        (&rule["byMonth"], &rule["byMonthDay"]),
        (&json!([7]), &json!([15]))
    );
}

#[tokio::test]
async fn staged_rules_keep_only_what_event_saves_accept() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let summary = stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VEVENT",
            "UID:a-thanksgiving@example.com",
            "DTSTART:20991126T170000Z",
            "SUMMARY:Thanksgiving",
            "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=4TH",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:b-both-ends@example.com",
            "DTSTART:20990302T090000Z",
            "SUMMARY:Both ends",
            "RRULE:FREQ=DAILY;COUNT=3;UNTIL=20990310T090000Z",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:c-sparse@example.com",
            "DTSTART:20990302T090000Z",
            "SUMMARY:Sparse",
            "RRULE:FREQ=DAILY;INTERVAL=1000",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    assert_eq!(summary.events_created, 3, "{:?}", summary.errors);
    let rules: Vec<Option<Value>> = staged_rows(&app, &user)
        .await
        .into_iter()
        .map(|row| {
            row.5
                .map(|rule| serde_json::from_str(&rule).expect("rule json"))
        })
        .collect();
    assert_eq!(
        rules,
        [
            Some(
                json!({"frequency": "yearly", "interval": 1, "byMonth": [11], "timezone": "Etc/UTC"})
            ),
            Some(
                json!({"frequency": "daily", "interval": 1, "until": "2099-03-10T09:00:00.000Z", "timezone": "Etc/UTC"})
            ),
            None,
        ],
        "weekdays a yearly rule ignores and a COUNT beside UNTIL are dropped; a rule events refuse leaves one event"
    );
}

#[tokio::test]
async fn floating_times_are_read_in_the_users_zone() {
    let app = TestApp::spawn().await;
    let mut user = amsterdam_user(&app).await;
    stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VEVENT",
            "UID:floating@example.com",
            "DTSTART:20260715T090000",
            "DTEND:20260715T100000",
            "SUMMARY:Floating",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    let rows = staged_rows(&app, &user).await;
    assert_eq!(
        (rows[0].1.as_str(), rows[0].2.as_str(), rows[0].3.as_str()),
        (
            "Europe/Amsterdam",
            "2026-07-15T07:00:00.000Z",
            "2026-07-15T08:00:00.000Z"
        ),
        "09:00 in Amsterdam, as the on-device import reads it"
    );
}

#[tokio::test]
async fn imported_zones_are_tz_database_zones_never_labels() {
    let app = TestApp::spawn().await;
    let mut user = amsterdam_user(&app).await;
    let event = |uid: &str, tzid: &str| {
        format!(
            "BEGIN:VEVENT\r\nUID:{uid}\r\nDTSTART;TZID={tzid}:20260715T090000\r\nSUMMARY:Zone\r\nEND:VEVENT"
        )
    };
    let windows = event("a-windows", "Romance Standard Time");
    let label = event("b-label", "\"(UTC+05:45) Somewhere new\"");
    let unknown = event("c-unknown", "Mars/Olympus_Mons");
    stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR\r\nVERSION:2.0",
            &windows,
            &label,
            &unknown,
            "END:VCALENDAR\r\n",
        ],
    )
    .await;
    let zones: Vec<(String, String)> = staged_rows(&app, &user)
        .await
        .into_iter()
        .map(|row| (row.1, row.2))
        .collect();
    // A label CLDR cannot map files under the user's zone, which also reads an unknown zone's times.
    assert_eq!(
        zones,
        [
            ("Europe/Paris", "2026-07-15T07:00:00.000Z"),
            ("Europe/Amsterdam", "2026-07-15T03:15:00.000Z"),
            ("Europe/Amsterdam", "2026-07-15T07:00:00.000Z"),
        ]
        .map(|(zone, start)| (zone.to_owned(), start.to_owned()))
    );
}

#[tokio::test]
async fn custom_tzids_are_read_by_their_vtimezone() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VEVENT",
            "UID:custom@example.com",
            "DTSTART;TZID=Office time:20261102T090000",
            "SUMMARY:After the change",
            "END:VEVENT",
            "BEGIN:VTIMEZONE",
            "TZID:Office time",
            "X-LIC-LOCATION:Europe/Amsterdam",
            "BEGIN:STANDARD",
            "DTSTART:19701025T030000",
            "TZOFFSETFROM:+0200",
            "TZOFFSETTO:+0100",
            "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
            "END:STANDARD",
            "BEGIN:DAYLIGHT",
            "DTSTART:19700329T020000",
            "TZOFFSETFROM:+0100",
            "TZOFFSETTO:+0200",
            "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
            "END:DAYLIGHT",
            "END:VTIMEZONE",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    let rows = staged_rows(&app, &user).await;
    assert_eq!(
        (rows[0].1.as_str(), rows[0].2.as_str()),
        ("Europe/Amsterdam", "2026-11-02T08:00:00.000Z")
    );
}

#[tokio::test]
async fn skipped_wall_times_keep_the_offset_before_the_jump() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VTIMEZONE",
            "TZID:W. Europe Standard Time",
            "BEGIN:STANDARD",
            "DTSTART:16011028T030000",
            "TZOFFSETFROM:+0200",
            "TZOFFSETTO:+0100",
            "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10",
            "END:STANDARD",
            "BEGIN:DAYLIGHT",
            "DTSTART:16010325T020000",
            "TZOFFSETFROM:+0100",
            "TZOFFSETTO:+0200",
            "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3",
            "END:DAYLIGHT",
            "END:VTIMEZONE",
            "BEGIN:VEVENT",
            "UID:gap@example.com",
            "DTSTART;TZID=W. Europe Standard Time:20260329T023000",
            "DTEND;TZID=W. Europe Standard Time:20260329T040000",
            "SUMMARY:In the gap",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    let rows = staged_rows(&app, &user).await;
    // 02:30 does not exist that night, so it reads at +01:00 like the hour before it.
    assert_eq!(
        (rows[0].2.as_str(), rows[0].3.as_str()),
        ("2026-03-29T01:30:00.000Z", "2026-03-29T02:00:00.000Z")
    );
}

#[tokio::test]
async fn all_day_ends_are_exclusive_and_a_single_day_stays_one_day() {
    let app = TestApp::spawn().await;
    let mut user = amsterdam_user(&app).await;
    stage(
        &mut user,
        &[
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "BEGIN:VEVENT",
            "UID:a-single-day",
            "DTSTART;VALUE=DATE:20990302",
            "DTEND;VALUE=DATE:20990303",
            "SUMMARY:Single-day holiday",
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:b-three-days",
            "DTSTART;VALUE=DATE:20990305",
            "DTEND;VALUE=DATE:20990308",
            "SUMMARY:Offsite",
            "END:VEVENT",
            "END:VCALENDAR",
            "",
        ],
    )
    .await;
    let rows: Vec<(String, String, String, bool)> = staged_rows(&app, &user)
        .await
        .into_iter()
        .map(|row| (row.1, row.2, row.3, row.4))
        .collect();
    // Dates are whole days in the user's zone, ending the millisecond before DTEND.
    assert_eq!(
        rows,
        [
            ("2099-03-01T23:00:00.000Z", "2099-03-02T22:59:59.999Z"),
            ("2099-03-04T23:00:00.000Z", "2099-03-07T22:59:59.999Z"),
        ]
        .map(|(start, end)| (
            "Europe/Amsterdam".to_owned(),
            start.to_owned(),
            end.to_owned(),
            true
        ))
    );
}

fn encrypted_event(external_id: &str, start: &str, end: &str) -> EncryptedIcsEvent {
    EncryptedIcsEvent {
        id: crate::helpers::hex(16).into(),
        external_id: external_id.into(),
        series_external_id: None,
        occurrence_date: None,
        excluded_dates: None,
        start: Timestamp(start.into()),
        end: Timestamp(end.into()),
        all_day: false,
        timezone: "UTC".into(),
        recurrence: None,
        encrypted_content: fake_envelope(),
        blind_index_tokens: None,
        encryption_key_version: Some(2),
    }
}

fn encrypted_import(calendar_id: &str, events: Vec<EncryptedIcsEvent>) -> Value {
    json_body(&EncryptedIcsImportRequest {
        calendar_id: calendar_id.to_owned().into(),
        encrypted_events: events,
        skip_existing: false,
    })
}

type EncryptedRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
    i32,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    bool,
);

#[tokio::test]
async fn encrypted_import_reads_fraction_digits_like_javascript() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let calendar_id = owned_calendar(&mut user).await;
    let long = encrypted_event(
        "long-fraction",
        "2026-11-01T09:00:00.1234567890Z",
        "2026-11-01T10:00:00.9876543210Z",
    );
    // `new Date` keeps three digits, so this ends a millisecond after it starts.
    let before_epoch = encrypted_event(
        "before-epoch",
        "1969-12-31T23:59:59.9991Z",
        "1970-01-01T00:00:00.000Z",
    );
    let imported: ImportIcsResponse = ok(user
        .post(
            "/api/subscriptions/import-ics",
            encrypted_import(&calendar_id, vec![long, before_epoch]),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!((imported.events_created, imported.errors), (2, None));
    let mut stored: Vec<(String, String, String)> = sqlx::query_as(&format!(
        "SELECT external_id, {}, {} FROM calendar_event WHERE calendar_id = $1",
        iso("start"),
        iso("\"end\"")
    ))
    .bind(&calendar_id)
    .fetch_all(&app.db)
    .await
    .expect("imported events");
    stored.sort();
    let times: Vec<(&str, &str)> = stored
        .iter()
        .map(|(_, start, end)| (start.as_str(), end.as_str()))
        .collect();
    assert_eq!(
        times,
        [
            ("1969-12-31T23:59:59.999Z", "1970-01-01T00:00:00.000Z"),
            ("2026-11-01T09:00:00.123Z", "2026-11-01T10:00:00.987Z"),
        ]
    );
}

#[tokio::test]
async fn encrypted_import_stores_ciphertext_as_sent_and_links_overrides() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let calendar_id = owned_calendar(&mut user).await;
    let token = fake_token();
    let mut series = encrypted_event(
        "series-1",
        "2026-11-01T09:00:00.000Z",
        "2026-11-01T10:00:00.000Z",
    );
    series.timezone = "Europe/Amsterdam".into();
    series.recurrence = Some(r#"{"frequency":"daily","interval":1,"count":3}"#.into());
    series.excluded_dates = Some(vec![Timestamp("2026-11-02T09:00:00.000Z".into())]);
    series.blind_index_tokens = Some(vec![token.clone()]);
    series.encryption_key_version = Some(3);
    let mut moved = encrypted_event(
        "override-1",
        "2026-11-03T11:00:00.000Z",
        "2026-11-03T12:00:00.000Z",
    );
    moved.series_external_id = Some("series-1".into());
    moved.occurrence_date = Some(Timestamp("2026-11-03T09:00:00.000Z".into()));
    moved.recurrence = Some(r#"{"frequency":"daily","interval":1}"#.into());
    let mut orphan = moved.clone();
    orphan.external_id = "override-2".into();
    orphan.series_external_id = Some("missing-series".into());
    let series_content = series.encrypted_content.clone();
    let moved_content = moved.encrypted_content.clone();

    // Overrides come first on purpose: the server imports series before their overrides.
    let imported: ImportIcsResponse = ok(user
        .post(
            "/api/subscriptions/import-ics",
            encrypted_import(&calendar_id, vec![moved, orphan, series]),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        imported,
        ImportIcsResponse {
            success: true,
            events_created: 2,
            events_total: 3,
            errors: Some(vec![
                "An occurrence could not be linked to its series.".into()
            ]),
        }
    );

    let rows: Vec<EncryptedRow> = sqlx::query_as(
        "SELECT external_id, title, description, location, encryption_state, encrypted_content, encryption_key_version, \
         blind_index_tokens, recurrence, parent_event_id, timezone, is_synced FROM calendar_event \
         WHERE calendar_id = $1 ORDER BY external_id DESC",
    )
    .bind(&calendar_id)
    .fetch_all(&app.db)
    .await
    .expect("imported events");
    let (series_id,): (String,) = sqlx::query_as(
        "SELECT id FROM calendar_event WHERE calendar_id = $1 AND external_id = 'series-1'",
    )
    .bind(&calendar_id)
    .fetch_one(&app.db)
    .await
    .expect("series id");
    assert_eq!(
        rows,
        [
            (
                "series-1".into(),
                String::new(),
                None,
                None,
                "encrypted".into(),
                Some(series_content),
                3,
                None,
                Some(
                    r#"{"frequency":"daily","interval":1,"count":3,"timezone":"Europe/Amsterdam"}"#
                        .into()
                ),
                None,
                "Europe/Amsterdam".into(),
                false,
            ),
            (
                "override-1".into(),
                String::new(),
                None,
                None,
                "encrypted".into(),
                Some(moved_content),
                2,
                None,
                None,
                Some(series_id.clone()),
                "UTC".into(),
                false,
            ),
        ]
    );
    let exceptions: Vec<(String, String, Option<String>)> = sqlx::query_as(&format!(
        "SELECT type, {}, modified_event_id FROM recurrence_exception WHERE parent_event_id = $1 ORDER BY exception_date",
        iso("exception_date")
    ))
    .bind(&series_id)
    .fetch_all(&app.db)
    .await
    .expect("exceptions");
    let (override_id,): (String,) = sqlx::query_as(
        "SELECT id FROM calendar_event WHERE calendar_id = $1 AND external_id = 'override-1'",
    )
    .bind(&calendar_id)
    .fetch_one(&app.db)
    .await
    .expect("override id");
    assert_eq!(
        exceptions,
        [
            ("deleted".into(), "2026-11-02T09:00:00.000Z".into(), None),
            (
                "modified".into(),
                "2026-11-03T09:00:00.000Z".into(),
                Some(override_id)
            ),
        ]
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM notification_job WHERE user_id = $1",
            &user.id
        )
        .await,
        0,
        "imports send no invitations"
    );
}

#[tokio::test]
async fn encrypted_import_reports_events_already_in_the_calendar() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let calendar_id = owned_calendar(&mut user).await;
    let event = encrypted_event(
        "uid-1",
        "2026-11-01T09:00:00.000Z",
        "2026-11-01T10:00:00.000Z",
    );
    ok(user
        .post(
            "/api/subscriptions/import-ics",
            encrypted_import(&calendar_id, vec![event.clone()]),
        )
        .await
        .expect_status(200));

    let again: ImportIcsResponse = ok(user
        .post(
            "/api/subscriptions/import-ics",
            encrypted_import(&calendar_id, vec![event]),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        again,
        ImportIcsResponse {
            success: true,
            events_created: 0,
            events_total: 1,
            errors: Some(vec!["An event already exists in this calendar.".into()]),
        }
    );
}

#[tokio::test]
async fn encrypted_import_refuses_read_only_calendars() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let feed = insert_feed(&app, &user, "https://example.com/feed.ics", 0).await;
    let event = encrypted_event(
        "uid-1",
        "2026-11-01T09:00:00.000Z",
        "2026-11-01T10:00:00.000Z",
    );
    expect_field_error(
        &user
            .post(
                "/api/subscriptions/import-ics",
                encrypted_import(&feed.calendar_id, vec![event]),
            )
            .await,
        "Cannot import events into a read-only calendar.",
        "calendarId",
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
            &feed.calendar_id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn imports_into_missing_or_foreign_calendars_are_not_found() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar_id = owned_calendar(&mut owner).await;
    let event = encrypted_event(
        "uid-1",
        "2026-11-01T09:00:00.000Z",
        "2026-11-01T10:00:00.000Z",
    );
    for target in [calendar_id.as_str(), "does-not-exist"] {
        ok(other
            .post(
                "/api/subscriptions/import-ics",
                encrypted_import(target, vec![event.clone()]),
            )
            .await
            .expect_error(404, "Not Found", "Calendar not found or not owned by user"));
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
            &calendar_id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn imports_are_validated() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let calendar_id = owned_calendar(&mut user).await;
    let event = || {
        serde_json::to_value(encrypted_event(
            "uid-1",
            "2026-11-01T09:00:00.000Z",
            "2026-11-01T10:00:00.000Z",
        ))
        .expect("event json")
    };
    let with = |field: &str, value: Value| {
        let mut event = event();
        event[field] = value;
        json!({"calendarId": calendar_id, "encryptedEvents": [event]})
    };
    let cases = [
        (json!({}), "Required", "calendarId"),
        (
            json!({"calendarId": calendar_id}),
            "Required",
            "encryptedEvents",
        ),
        // A raw ICS file is not an import body; the server never parses a plaintext import.
        (
            json!({"calendarId": calendar_id, "icsContent": "BEGIN:VCALENDAR"}),
            "Required",
            "encryptedEvents",
        ),
        (
            json!({"calendarId": calendar_id, "encryptedEvents": []}),
            "Array must contain at least 1 element(s)",
            "encryptedEvents",
        ),
        (
            json!({"calendarId": calendar_id, "encryptedEvents": vec![event(); 101]}),
            "Array must contain at most 100 element(s)",
            "encryptedEvents",
        ),
        (
            with("end", json!("2026-11-01T08:00:00.000Z")),
            "End must follow start",
            "encryptedEvents.0",
        ),
        (
            with("seriesExternalId", json!("series-1")),
            "An override requires a series and occurrence date",
            "encryptedEvents.0",
        ),
        (
            with("recurrence", json!("{\"frequency\":\"hourly\"}")),
            "Invalid recurrence rule",
            "encryptedEvents.0",
        ),
        (
            with("title", json!("Plaintext title")),
            "Unrecognized key(s) in object: 'title'",
            "encryptedEvents.0",
        ),
    ];
    for (body, message, path) in cases {
        expect_invalid(
            &user
                .post("/api/subscriptions/import-ics", body.clone())
                .await,
            message,
            path,
        );
    }
    for forged in ["userId", "icsContent", "fileName"] {
        let mut body = with("allDay", json!(false));
        body[forged] = json!("x");
        expect_unknown_field(
            &user.post("/api/subscriptions/import-ics", body).await,
            forged,
        );
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
            &calendar_id
        )
        .await,
        0
    );
}

struct FeedServer {
    url: String,
    answer: std::sync::Arc<std::sync::Mutex<(u16, String, String)>>,
    requests: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for FeedServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl FeedServer {
    async fn start() -> Self {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://feeds.solace.test:{}/feed.ics",
            listener.local_addr().unwrap().port()
        );
        let answer = std::sync::Arc::new(std::sync::Mutex::new((200, feed(true), "good".into())));
        let requests = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let (served, seen) = (answer.clone(), requests.clone());
        let task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut bytes = vec![0; 8192];
                let size = stream.read(&mut bytes).await.unwrap();
                seen.lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&bytes[..size]).into_owned());
                let (status, body, etag) = served.lock().unwrap().clone();
                let response = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: text/calendar\r\nETag: \"{etag}\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        Self {
            url,
            answer,
            requests,
            task,
        }
    }
}

fn feed(details: bool) -> String {
    let extra = if details {
        "DESCRIPTION:Synthetic description\r\nLOCATION:Example meeting room\r\n"
    } else {
        ""
    };
    format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solace Test//EN\r\nBEGIN:VEVENT\r\nUID:stable@example.com\r\nDTSTART:20261214T090000Z\r\nDTEND:20261214T100000Z\r\nSUMMARY:Synthetic feed event\r\n{extra}END:VEVENT\r\nEND:VCALENDAR\r\n"
    )
}

async fn subscribe(user: &mut TestUser, server: &FeedServer) -> (String, Value) {
    let id = hex(16);
    let request = json!({"id": id, "encryptedName": fake_envelope(), "encryptionKeyVersion": 1, "encryptedUrl": fake_envelope(), "url": server.url});
    ok(user
        .post("/api/subscriptions", request.clone())
        .await
        .expect_status(200));
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM calendar_subscription WHERE id = $1 AND last_sync_status = 'success'",
            )
            .bind(&id)
            .fetch_one(&user.db)
            .await
            .unwrap();
            if count == 1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    (id, request)
}

#[tokio::test]
async fn subscription_creation_requires_sealed_fields_and_rolls_back_replays() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    for field in ["encryptedName", "encryptedUrl", "encryptionKeyVersion"] {
        let mut request = json!({"id": hex(16), "encryptedName": fake_envelope(), "encryptionKeyVersion": 1, "encryptedUrl": fake_envelope(), "url": server.url});
        request.as_object_mut().unwrap().remove(field);
        ok(user
            .post("/api/subscriptions", request)
            .await
            .expect_status(400));
    }
    assert!(server.requests.lock().unwrap().is_empty());
    let (_, request) = subscribe(&mut user, &server).await;
    assert_eq!(
        server.requests.lock().unwrap().len(),
        1,
        "the first sync mirrors what the probe fetched"
    );
    ok(user
        .post("/api/subscriptions", request)
        .await
        .expect_status(409));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_subscription WHERE user_id = $1",
            &user.id
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar WHERE user_id = $1 AND is_sync_only",
            &user.id
        )
        .await,
        1
    );
}

#[tokio::test]
async fn broken_feeds_preserve_the_mirror_and_validators_but_valid_empty_calendars_clear_it() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    let (id, _) = subscribe(&mut user, &server).await;
    let path = format!("/api/subscriptions/{id}/sync");
    for broken in [
        "not a calendar",
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:broken@example.com\r\nDTSTART:invalid\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
    ] {
        *server.answer.lock().unwrap() = (200, broken.into(), "broken".into());
        ok(user
            .post(&path, json!({"url": server.url}))
            .await
            .expect_status(400));
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE user_id = $1",
                &user.id
            )
            .await,
            1
        );
        let etag: Option<String> =
            sqlx::query_scalar("SELECT etag FROM calendar_subscription WHERE id = $1")
                .bind(&id)
                .fetch_one(&app.db)
                .await
                .unwrap();
        assert_eq!(etag.as_deref(), Some("\"good\""));
    }
    *server.answer.lock().unwrap() = (304, String::new(), "good".into());
    ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &user.id
        )
        .await,
        1
    );
    *server.answer.lock().unwrap() = (
        200,
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n".into(),
        "empty".into(),
    );
    ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn an_unreadable_event_neither_stops_a_feed_nor_deletes_what_was_stored() {
    let server = FeedServer::start().await;
    let calendar = |events: &[&str]| {
        let events: String = events
            .iter()
            .map(|event| {
                format!("BEGIN:VEVENT\r\nDTSTART:20261214T090000Z\r\n{event}\r\nEND:VEVENT\r\n")
            })
            .collect();
        format!("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n{events}END:VCALENDAR\r\n")
    };
    let moved = "UID:rule@example.com\r\nRECURRENCE-ID:20261221T090000Z\r\nSUMMARY:Moved";
    *server.answer.lock().unwrap() = (
        200,
        calendar(&[
            "UID:untitled@example.com",
            "UID:rule@example.com\r\nSUMMARY:Weekly\r\nRRULE:FREQ=WEEKLY",
            moved,
            "UID:gone@example.com\r\nSUMMARY:Gone",
        ]),
        "first".into(),
    );
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    let (id, _) = subscribe(&mut user, &server).await;
    let stored = async |db: &sqlx::PgPool| -> Vec<(String, String)> {
        sqlx::query_as(
            "SELECT id, title FROM calendar_event WHERE subscription_id = $1 ORDER BY title",
        )
        .bind(&id)
        .fetch_all(db)
        .await
        .unwrap()
    };
    let first = stored(&app.db).await;
    let titles = |rows: &[(String, String)]| -> Vec<String> {
        rows.iter().map(|(_, title)| title.clone()).collect()
    };
    assert_eq!(
        titles(&first),
        ["Gone", "Moved", "Untitled event", "Weekly"]
    );

    let path = format!("/api/subscriptions/{id}/sync");
    let broken_rule = "UID:rule@example.com\r\nSUMMARY:Weekly\r\nRRULE:FREQ=WEEKLY;BYDAY=XX";
    for (events, expected) in [
        // An event without a UID could be any stored one, so nothing is deleted.
        (
            vec![
                "UID:untitled@example.com\r\nSUMMARY:Named",
                broken_rule,
                "SUMMARY:No UID",
            ],
            vec!["Gone", "Moved", "Named", "Weekly"],
        ),
        (
            vec!["UID:untitled@example.com\r\nSUMMARY:Named", broken_rule],
            vec!["Moved", "Named", "Weekly"],
        ),
        (
            vec![
                "UID:untitled@example.com\r\nSUMMARY:Named",
                "UID:rule@example.com\r\nSUMMARY:Weekly\r\nRRULE:FREQ=WEEKLY",
                "UID:rule@example.com\r\nRECURRENCE-ID:soon\r\nSUMMARY:Moved",
            ],
            vec!["Moved", "Named", "Weekly"],
        ),
        (
            vec!["UID:untitled@example.com\r\nSUMMARY:Named"],
            vec!["Named"],
        ),
    ] {
        *server.answer.lock().unwrap() = (200, calendar(&events), "next".into());
        ok(user
            .post(&path, json!({"url": server.url}))
            .await
            .expect_status(200));
        let rows = stored(&app.db).await;
        assert_eq!(titles(&rows), expected);
        assert!(
            rows.iter()
                .all(|(id, _)| first.iter().any(|(known, _)| known == id)),
            "stored events keep their rows"
        );
    }
}

#[tokio::test]
async fn concurrent_syncs_never_mirror_one_uid_twice() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    let (id, _) = subscribe(&mut user, &server).await;
    let events: String = (0..40)
        .map(|n| format!("BEGIN:VEVENT\r\nUID:burst-{n}@example.com\r\nDTSTART:20261214T090000Z\r\nDTEND:20261214T100000Z\r\nSUMMARY:Synthetic burst {n}\r\nEND:VEVENT\r\n"))
        .collect();
    *server.answer.lock().unwrap() = (
        200,
        format!(
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solace Test//EN\r\n{events}END:VCALENDAR\r\n"
        ),
        "burst".into(),
    );
    let path = format!("/api/subscriptions/{id}/sync");
    let mut syncs = tokio::task::JoinSet::new();
    for _ in 0..4 {
        let (mut agent, path) = (user.agent.clone(), path.clone());
        let body = json!({"url": server.url});
        syncs.spawn(async move { agent.post(&path, body).await });
    }
    for response in syncs.join_all().await {
        ok(response.expect_status(200));
    }
    let mirrored: (i64, i64) = sqlx::query_as(
        "SELECT count(*), count(DISTINCT external_id) FROM calendar_event WHERE subscription_id = $1",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(mirrored, (40, 40));
}

#[tokio::test]
async fn feed_details_removed_by_the_provider_are_cleared_once() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    let (id, _) = subscribe(&mut user, &server).await;
    *server.answer.lock().unwrap() = (200, feed(false), "removed".into());
    let path = format!("/api/subscriptions/{id}/sync");
    let changed = ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(changed["eventsUpdated"], 1);
    let details: (Option<String>, Option<String>) = sqlx::query_as(
        "SELECT description, location FROM calendar_event WHERE subscription_id = $1",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(details, (None, None));
    let unchanged = ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(unchanged["eventsUpdated"], 0);
}

const WEEKLY_SERIES: &str = "BEGIN:VEVENT\r\nUID:weekly@example.com\r\nDTSTART:20991102T090000Z\r\nDTEND:20991102T100000Z\r\nSUMMARY:Synthetic weekly\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20991109T090000Z\r\nEND:VEVENT\r\n\
    BEGIN:VEVENT\r\nUID:weekly@example.com\r\nRECURRENCE-ID:20991116T090000Z\r\nDTSTART:20991116T140000Z\r\nDTEND:20991116T150000Z\r\nSUMMARY:Synthetic moved\r\nEND:VEVENT\r\n";
const DAILY_SERIES: &str = "BEGIN:VEVENT\r\nUID:daily@example.com\r\nDTSTART;VALUE=DATE:20991102\r\nSUMMARY:Synthetic daily\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEXDATE;VALUE=DATE:20991103\r\nEND:VEVENT\r\n";

fn series_feed(events: &[&str]) -> String {
    format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solace Test//EN\r\n{}END:VCALENDAR\r\n",
        events.concat()
    )
}

#[tokio::test]
async fn an_unchanged_series_feed_rewrites_nothing_and_a_dropped_series_takes_its_exceptions() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    *server.answer.lock().unwrap() = (
        200,
        series_feed(&[WEEKLY_SERIES, DAILY_SERIES]),
        "series".into(),
    );
    let (id, _) = subscribe(&mut user, &server).await;
    // `(id, series UID, type, has an override)` of every exception of the feed's series.
    let exceptions = || {
        sqlx::query_as::<_, (String, String, String, bool)>(
            "SELECT x.id, e.external_id, x.type, x.modified_event_id IS NOT NULL FROM recurrence_exception x \
             JOIN calendar_event e ON e.id = x.parent_event_id WHERE e.subscription_id = $1 ORDER BY x.id",
        )
        .bind(&id)
        .fetch_all(&app.db)
    };
    let first = exceptions().await.unwrap();
    let mut kinds: Vec<(&str, &str, bool)> = first
        .iter()
        .map(|(_, uid, kind, moved)| (uid.as_str(), kind.as_str(), *moved))
        .collect();
    kinds.sort_unstable();
    assert_eq!(
        kinds,
        [
            ("daily@example.com", "deleted", false),
            ("weekly@example.com", "deleted", false),
            ("weekly@example.com", "modified", true),
        ]
    );
    let weekly: String = sqlx::query_scalar(
        "SELECT id FROM calendar_event WHERE subscription_id = $1 AND external_id = 'weekly@example.com'",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .unwrap();

    // The fixture answers 200 whatever validators it is sent, so this is a full second mirror.
    let path = format!("/api/subscriptions/{id}/sync");
    let again = ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(
        (
            &again["eventsAdded"],
            &again["eventsUpdated"],
            &again["eventsDeleted"]
        ),
        (&json!(0), &json!(0), &json!(0))
    );
    assert_eq!(
        exceptions().await.unwrap(),
        first,
        "an unchanged feed rewrites no exception"
    );

    *server.answer.lock().unwrap() = (200, series_feed(&[DAILY_SERIES]), "daily".into());
    let dropped = ok(user
        .post(&path, json!({"url": server.url}))
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(dropped["eventsDeleted"], 2, "the series and its override");
    let kept: Vec<_> = first
        .into_iter()
        .filter(|(_, uid, ..)| uid == "daily@example.com")
        .collect();
    assert_eq!(exceptions().await.unwrap(), kept);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM recurrence_exception WHERE parent_event_id = $1",
            &weekly
        )
        .await,
        0,
        "a dropped series leaves no exception behind"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE subscription_id = $1",
            &id
        )
        .await,
        1
    );
}

#[tokio::test]
async fn oversized_feeds_keep_the_organizer_and_cap_participants_on_every_sync() {
    let server = FeedServer::start().await;
    let app = TestApp::spawn_with_feed().await;
    let mut user = app.user().await;
    let attendees: String = (0..250)
        .map(|n| format!("ATTENDEE;CN=Guest {n}:mailto:guest-{n}@example.com\r\n"))
        .collect();
    let content = feed(false).replace(
        "END:VEVENT",
        &format!("ORGANIZER;CN=Host:mailto:host@example.com\r\n{attendees}END:VEVENT"),
    );
    *server.answer.lock().unwrap() = (
        200,
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n".into(),
        "empty".into(),
    );
    let (id, _) = subscribe(&mut user, &server).await;
    // Await the large import through HTTP instead of racing its 200 participant writes against background setup.
    *server.answer.lock().unwrap() = (200, content.clone(), "large".into());
    let imported = ok(user
        .post(
            &format!("/api/subscriptions/{id}/sync"),
            json!({"url": server.url}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(imported["eventsAdded"], 1);
    let counts = || {
        sqlx::query_as::<_, (i64, i64)>("SELECT count(*), count(*) FILTER (WHERE p.role = 'organizer' AND p.email = 'host@example.com') FROM event_participant p JOIN calendar_event e ON e.id = p.event_id WHERE e.subscription_id = $1").bind(&id).fetch_one(&app.db)
    };
    assert_eq!(counts().await.unwrap(), (200, 1));
    *server.answer.lock().unwrap() = (200, content, "again".into());
    let result = ok(user
        .post(
            &format!("/api/subscriptions/{id}/sync"),
            json!({"url": server.url}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(result["eventsUpdated"], 0);
    assert_eq!(counts().await.unwrap(), (200, 1));
}
