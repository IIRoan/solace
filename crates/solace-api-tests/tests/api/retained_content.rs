//! Historical names/settings use owner-scoped ciphertext CAS, with no row or metadata replacement.

use reqwest::Method;
use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;
use solace_api_types::e2ee::{RetainedContentInventory, RetainedContentKind};

use crate::calendars::create_calendar;
use crate::helpers::{TestApp, TestUser, expect_unauthorized, hex, ok};

mod domains;
mod extended;

const PATH: &str = "/api/e2ee/retained-content";
const HEADERS: [(&str, &str); 2] = [
    ("x-solace-encryption-version", "2"),
    ("x-solace-account-key-version", "2"),
];

async fn inventory(user: &mut TestUser) -> RetainedContentInventory {
    ok(user
        .agent
        .send(Method::GET, PATH, None, &HEADERS)
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()))
}

fn current() -> Value {
    let mut envelope: Value = serde_json::from_str(&fake_envelope()).expect("synthetic ciphertext");
    envelope["version"] = json!(2);
    envelope
}

async fn migrate(app: &TestApp, user: &TestUser) {
    sqlx::query("INSERT INTO user_encryption_password (id, user_id, kdf_salt, wrapped_account_key, wrapped_search_key, key_version, updated_at) VALUES ($1, $2, 'salt', 'wrapped', 'wrapped', 2, now())")
        .bind(hex(12)).bind(&user.id).execute(&app.db).await.expect("migrated metadata");
}

fn body(row: &solace_api_types::e2ee::RetainedContent) -> Value {
    json!({"kind": row.kind, "id": row.id, "encryptionKeyVersion": row.encryption_key_version, "expectedEncryptedContent": row.encrypted_content, "encryptedContent": current()})
}

#[tokio::test]
async fn anonymous_calls_are_refused_before_validation() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    expect_unauthorized(&ok(anon.get(PATH).await));
    expect_unauthorized(&ok(anon.put(PATH, json!({})).await));
}

#[tokio::test]
async fn all_five_kinds_reseal_without_changing_identity_aad_format_or_metadata() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    create_calendar(&mut user, "blue").await;
    ok(user
        .post(
            "/api/categories",
            json!({"encryptedName": fake_envelope(), "color": "blue"}),
        )
        .await
        .expect_status(200));
    ok(user.get("/api/settings").await.expect_status(200));
    sqlx::query("UPDATE user_settings SET encrypted_preferences = $2 WHERE user_id = $1")
        .bind(&user.id)
        .bind(fake_envelope())
        .execute(&app.db)
        .await
        .expect("settings");
    for path in ["/api/mail-settings", "/api/recent-contacts"] {
        ok(user
            .put(path, json!({"encryptedContent": fake_envelope()}))
            .await
            .expect_status(200));
    }
    let before = inventory(&mut user).await;
    assert!(
        before.batch.is_empty(),
        "activation is separate from historical work"
    );
    migrate(&app, &user).await;
    let report = inventory(&mut user).await;
    assert_eq!(report.batch.len(), 5);
    for row in &report.batch {
        let (table, column) = match row.kind {
            RetainedContentKind::CalendarName => ("calendar", "encrypted_name"),
            RetainedContentKind::CategoryName => ("event_category", "encrypted_name"),
            RetainedContentKind::AppSettings => ("user_settings", "encrypted_preferences"),
            RetainedContentKind::MailSettings => ("user_mail_settings", "encrypted_content"),
            RetainedContentKind::RecentContacts => ("user_recent_contacts", "encrypted_content"),
            _ => panic!("this fixture creates only the original five kinds"),
        };
        let query = format!("SELECT to_jsonb(t) - '{column}' FROM {table} t WHERE id = $1");
        let metadata: Value = sqlx::query_scalar(&query)
            .bind(&row.id)
            .fetch_one(&app.db)
            .await
            .expect("metadata");
        ok(user
            .agent
            .send(Method::PUT, PATH, Some(body(row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(200)));
        let after: Value = sqlx::query_scalar(&query)
            .bind(&row.id)
            .fetch_one(&app.db)
            .await
            .expect("metadata");
        assert_eq!(metadata, after, "only ciphertext may change");
        ok(user
            .agent
            .send(Method::PUT, PATH, Some(body(row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
        let current: String =
            sqlx::query_scalar(&format!("SELECT {column} FROM {table} WHERE id = $1"))
                .bind(&row.id)
                .fetch_one(&app.db)
                .await
                .expect("current generation");
        let mut request = body(row);
        request["expectedEncryptedContent"] = json!(current);
        ok(user
            .agent
            .send(Method::PUT, PATH, Some(request), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
    let report = inventory(&mut user).await;
    assert!(report.batch.is_empty());
    assert!(report.unmeasured.contains(&"mailMessages".into()));
    assert!(report.unmeasured.contains(&"infrastructureBackups".into()));
}

#[tokio::test]
async fn competing_devices_use_cas_and_foreign_accounts_never_replace_content() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    create_calendar(&mut owner, "blue").await;
    migrate(&app, &owner).await;
    migrate(&app, &other).await;
    let row = inventory(&mut owner).await.batch.remove(0);
    assert!(inventory(&mut other).await.batch.is_empty());
    ok(other
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
    let mut first = owner.agent.clone();
    let mut second = owner.agent.clone();
    let request = body(&row);
    let (a, b) = tokio::join!(
        first.send(Method::PUT, PATH, Some(request.clone()), &HEADERS),
        second.send(Method::PUT, PATH, Some(request), &HEADERS)
    );
    let mut statuses = [ok(a).status.as_u16(), ok(b).status.as_u16()];
    statuses.sort();
    assert_eq!(statuses, [200, 409]);
    assert!(inventory(&mut owner).await.batch.is_empty());
}

#[tokio::test]
async fn bounded_batches_resume_and_invalid_envelopes_remain_visible() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    for _ in 0..34 {
        create_calendar(&mut owner, "blue").await;
    }
    sqlx::query("UPDATE calendar SET encrypted_name = 'broken' WHERE id = (SELECT id FROM calendar WHERE user_id = $1 ORDER BY id LIMIT 1)").bind(&owner.id).execute(&app.db).await.expect("malformed");
    migrate(&app, &owner).await;
    let first = inventory(&mut owner).await;
    assert_eq!(first.batch.len(), 32);
    assert_eq!(
        first
            .counts
            .iter()
            .map(|count| count.kind.as_str())
            .collect::<Vec<_>>(),
        [
            "calendarName",
            "categoryName",
            "appSettings",
            "mailSettings",
            "recentContacts",
            "subscriptionUrls",
            "trashEvents",
            "reminderTitle",
            "reminderLead",
            "trashReminderTitle",
            "trashReminderLead",
            "listItems",
            "listShareKeys",
            "liveEvents",
            "pendingReminders",
            "storedReminders",
            "trashedReminders",
            "mailTrustDirectory",
            "mailTrustRecords",
            "mailVaultSecret"
        ]
    );
    let count = &first.counts[0];
    assert_eq!(
        (count.total, count.generation_one, count.unclassified),
        (34, 33, 1)
    );
    for row in first.batch {
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(200)));
    }
    assert_eq!(inventory(&mut owner).await.batch.len(), 1);
    let mut request = body(&inventory(&mut owner).await.batch[0]);
    request["encryptedContent"] =
        serde_json::from_str(&fake_envelope()).expect("historical envelope");
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|r| r.expect_status(400)));
}

#[tokio::test]
async fn trashed_ciphertext_and_all_stored_reminders_remain_retirement_dependencies() {
    use crate::event_fixtures::{FUTURE_END, FUTURE_START, create_event, encrypted_event};
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = create_calendar(&mut owner, "blue").await.id.0;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await
    .id;
    ok(owner.put(&format!("/api/notifications/event/{event}"), json!({"notifications": [{"notificationType": "browser", "minutesBefore": 15, "isEnabled": true}]})).await.expect_status(200));
    let report = inventory(&mut owner).await;
    let pending = report
        .counts
        .iter()
        .find(|c| c.kind == "pendingReminders")
        .expect("reminder count");
    assert_eq!(
        (pending.total, pending.generation_one, pending.unclassified),
        (1, 0, 1)
    );
    sqlx::query("UPDATE event_notification SET is_sent = true WHERE event_id = $1")
        .bind(&event.0)
        .execute(&app.db)
        .await
        .expect("sent");
    let report = inventory(&mut owner).await;
    assert_eq!(
        report
            .counts
            .iter()
            .find(|c| c.kind == "pendingReminders")
            .expect("pending")
            .total,
        0
    );
    assert_eq!(
        report
            .counts
            .iter()
            .find(|c| c.kind == "storedReminders")
            .expect("stored")
            .unclassified,
        1
    );
    ok(owner
        .delete(&format!("/api/events/{event}"))
        .await
        .expect_status(200));
    let report = inventory(&mut owner).await;
    let trash = report
        .counts
        .iter()
        .find(|c| c.kind == "trashEvents")
        .expect("trash");
    assert_eq!((trash.total, trash.generation_one), (1, 1));
    assert!(
        inventory(&mut app.user().await)
            .await
            .counts
            .iter()
            .all(|c| c.total == 0)
    );
}

#[tokio::test]
async fn obsolete_writers_and_ciphertext_or_aad_mismatches_cannot_replace_content() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    create_calendar(&mut owner, "blue").await;
    migrate(&app, &owner).await;
    let row = inventory(&mut owner).await.batch.remove(0);
    let legacy_headers = [
        ("x-solace-encryption-version", "1"),
        ("x-solace-account-key-version", "1"),
    ];
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &legacy_headers)
        .await
        .and_then(|r| r.expect_status(409)));
    let stale_headers = [
        ("x-solace-encryption-version", "2"),
        ("x-solace-account-key-version", "1"),
    ];
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &stale_headers)
        .await
        .and_then(|r| r.expect_status(409)));
    let mut request = body(&row);
    request["encryptionKeyVersion"] = json!(2);
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
    let mut request = body(&row);
    request["expectedEncryptedContent"] = json!(format!(" {}", row.encrypted_content));
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
    assert_eq!(inventory(&mut owner).await.batch, vec![row]);
}

#[tokio::test]
async fn strict_typed_envelopes_preserve_ciphertext_and_enforce_serialized_byte_limits() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = create_calendar(&mut owner, "blue").await;
    migrate(&app, &owner).await;
    let row = inventory(&mut owner).await.batch.remove(0);
    let original = body(&row);
    let envelope = current();
    let mut extra = envelope.clone();
    extra["unexpected"] = json!({"nested": ["field"]});
    let mut nested = envelope.clone();
    nested["ciphertext"] = json!(["unexpected"]);
    let mut old = envelope.clone();
    old["version"] = json!(1);
    let mut empty = envelope.clone();
    empty["iv"] = json!("");
    for value in [json!("{"), extra, nested, old, empty] {
        let mut request = original.clone();
        request["encryptedContent"] = value;
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(request), &HEADERS)
            .await
            .and_then(|r| r.expect_status(400)));
        assert_eq!(inventory(&mut owner).await.batch, vec![row.clone()]);
    }
    for ciphertext in ["é".repeat(40_000), "\"".repeat(40_000)] {
        let mut request = original.clone();
        request["encryptedContent"]["ciphertext"] = json!(ciphertext);
        let response = ok(owner
            .agent
            .send(Method::PUT, PATH, Some(request), &HEADERS)
            .await);
        ok(response.expect_error(
            400,
            "Validation Error",
            "Ciphertext envelope exceeds its byte limit.",
        ));
        assert_eq!(inventory(&mut owner).await.batch, vec![row.clone()]);
    }
    let overhead =
        envelope.to_string().len() - envelope["ciphertext"].as_str().expect("ciphertext").len();
    let mut at_limit = envelope;
    at_limit["ciphertext"] = json!("a".repeat(65_536 - overhead));
    assert_eq!(at_limit.to_string().len(), 65_536);
    let mut request = original;
    request["encryptedContent"] = at_limit.clone();
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|r| r.expect_status(200)));
    let (stored, aad): (String, i32) =
        sqlx::query_as("SELECT encrypted_name, encryption_key_version FROM calendar WHERE id = $1")
            .bind(&calendar.id.0)
            .fetch_one(&app.db)
            .await
            .expect("resealed envelope");
    let stored: Value = serde_json::from_str(&stored).expect("stored envelope");
    assert_eq!(stored, at_limit);
    assert_eq!(
        aad, 1,
        "AAD format stays independent of payload generation 2"
    );
}

#[tokio::test]
async fn malformed_stored_metadata_is_unclassified_and_cannot_pass_cas() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let bad = create_calendar(&mut owner, "blue").await.id.0;
    let good = create_calendar(&mut owner, "violet").await.id.0;
    migrate(&app, &owner).await;
    let row = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .find(|row| row.id == bad)
        .expect("bad row candidate");
    let mut extra: Value =
        serde_json::from_str(&row.encrypted_content).expect("historical envelope");
    extra["extra"] = json!(true);
    let cases = [
        ("syntax", "{".into(), 409),
        (
            "nul",
            r#"{"version":1,"algorithm":"AES-GCM","iv":"iv","ciphertext":"\u0000"}"#.into(),
            409,
        ),
        (
            "surrogate",
            r#"{"version":1,"algorithm":"AES-GCM","iv":"iv","ciphertext":"\ud800"}"#.into(),
            409,
        ),
        (
            "numeric",
            r#"{"version":1e1000000000,"algorithm":"AES-GCM","iv":"iv","ciphertext":"ct"}"#.into(),
            409,
        ),
        (
            "duplicate",
            r#"{"version":1,"version":1,"algorithm":"AES-GCM","iv":"iv","ciphertext":"ct"}"#.into(),
            409,
        ),
        ("unknown", extra.to_string(), 409),
        (
            "unsupported generation",
            r#"{"version":3,"algorithm":"AES-GCM","iv":"iv","ciphertext":"ct"}"#.into(),
            409,
        ),
        (
            "wrong scalar",
            r#"{"version":1,"algorithm":"AES-GCM","iv":true,"ciphertext":"ct"}"#.into(),
            409,
        ),
        (
            "missing scalar",
            r#"{"version":1,"algorithm":"AES-GCM","iv":"iv"}"#.into(),
            409,
        ),
        (
            "nested",
            format!(
                r#"{{"version":1,"algorithm":"AES-GCM","iv":"iv","ciphertext":{}0{}}}"#,
                "[".repeat(20_000),
                "]".repeat(20_000)
            ),
            409,
        ),
        ("oversized", "[".repeat(65_537), 400),
    ];
    for (label, raw, status) in cases {
        sqlx::query("UPDATE calendar SET encrypted_name = $2 WHERE id = $1")
            .bind(&bad)
            .bind(&raw)
            .execute(&app.db)
            .await
            .expect("malformed stored metadata");
        let report = inventory(&mut owner).await;
        assert_eq!(report.batch.len(), 1, "{label}");
        assert_eq!(report.batch[0].id, good, "{label}");
        let count = report
            .counts
            .iter()
            .find(|count| count.kind == "calendarName")
            .expect("calendar count");
        assert_eq!(
            (count.total, count.generation_one, count.unclassified),
            (2, 1, 1),
            "{label}"
        );
        let mut request = body(&row);
        request["expectedEncryptedContent"] = json!(raw);
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(request), &HEADERS)
            .await
            .and_then(|r| r.expect_status(status)));
        let stored: String =
            sqlx::query_scalar("SELECT encrypted_name FROM calendar WHERE id = $1")
                .bind(&bad)
                .fetch_one(&app.db)
                .await
                .expect("unchanged malformed row");
        assert_eq!(stored, raw, "{label}");
    }
    let mut boundary: Value =
        serde_json::from_str(&row.encrypted_content).expect("historical envelope");
    let overhead =
        boundary.to_string().len() - boundary["ciphertext"].as_str().expect("ciphertext").len();
    boundary["ciphertext"] = json!("a".repeat(65_536 - overhead));
    let boundary = boundary.to_string();
    assert_eq!(boundary.len(), 65_536);
    sqlx::query("UPDATE calendar SET encrypted_name = $2 WHERE id = $1")
        .bind(&bad)
        .bind(&boundary)
        .execute(&app.db)
        .await
        .expect("boundary stored metadata");
    let mut request = body(&row);
    request["expectedEncryptedContent"] = json!(boundary);
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|r| r.expect_status(200)));
}

#[tokio::test]
async fn metadata_validation_does_not_swallow_statement_cancellation() {
    let app = TestApp::spawn().await;
    let mut transaction = app.db.begin().await.expect("transaction");
    sqlx::query("SET LOCAL statement_timeout = '10ms'")
        .execute(&mut *transaction)
        .await
        .expect("local timeout");
    let result = sqlx::query_scalar::<_, i64>("SELECT count(public.solace_retained_content_generation($1 || repeat(' ', n % 32))) FROM generate_series(1, 10000000) n")
        .bind(fake_envelope()).fetch_one(&mut *transaction).await;
    let error = result.expect_err("cancellation must propagate");
    assert_eq!(
        error
            .as_database_error()
            .and_then(|error| error.code())
            .as_deref(),
        Some("57014")
    );
    transaction
        .rollback()
        .await
        .expect("rollback cancelled query");
    let (invoker, settings): (bool, Vec<String>) = sqlx::query_as("SELECT NOT prosecdef, proconfig FROM pg_proc WHERE oid = 'public.solace_retained_content_generation(text)'::regprocedure")
        .fetch_one(&app.db).await.expect("function security");
    assert!(invoker);
    assert_eq!(settings, vec!["search_path=pg_catalog"]);
}

#[tokio::test]
async fn keyset_pages_cover_unchanged_leaders_and_never_cross_owners() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    for _ in 0..35 {
        create_calendar(&mut owner, "blue").await;
    }
    create_calendar(&mut other, "blue").await;
    migrate(&app, &owner).await;
    migrate(&app, &other).await;
    let first = inventory(&mut owner).await;
    assert_eq!(first.batch.len(), 32);
    let cursor = first.next_cursor.expect("more unchanged rows");
    let kind = serde_json::to_value(cursor.kind).expect("kind");
    let path = format!(
        "{PATH}?afterKind={}&afterId={}",
        kind.as_str().expect("kind string"),
        cursor.id
    );
    let second: RetainedContentInventory = ok(owner
        .agent
        .send(Method::GET, &path, None, &HEADERS)
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(second.batch.len(), 3);
    assert!(second.next_cursor.is_none());
    assert!(second.batch.iter().all(|row| row.id > cursor.id));
    let mut ids = first
        .batch
        .iter()
        .chain(&second.batch)
        .map(|row| &row.id)
        .collect::<Vec<_>>();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 35);
    assert_eq!(
        inventory(&mut owner).await.batch,
        first.batch,
        "no reseal or deletion was needed to advance"
    );
    let foreign: RetainedContentInventory = ok(other
        .agent
        .send(Method::GET, &path, None, &HEADERS)
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert!(foreign.batch.iter().all(|row| !ids.contains(&&row.id)));
    assert_eq!(foreign.counts[0].total, 1);
    for path in [
        format!("{PATH}?afterKind=calendarName"),
        format!("{PATH}?afterId=opaque"),
        format!("{PATH}?afterKind=unknown&afterId=opaque"),
        format!("{PATH}?afterKind=calendarName&afterId="),
        format!("{PATH}?unexpected=true"),
    ] {
        ok(owner
            .agent
            .send(Method::GET, &path, None, &HEADERS)
            .await
            .and_then(|r| r.expect_status(400)));
    }
}

#[tokio::test]
async fn byte_limited_keyset_pages_continue_into_later_kinds_without_skipping_rows() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    for _ in 0..10 {
        create_calendar(&mut owner, "blue").await;
    }
    ok(owner
        .post(
            "/api/categories",
            json!({"encryptedName":fake_envelope(),"color":"blue"}),
        )
        .await
        .expect_status(200));
    migrate(&app, &owner).await;
    let original = inventory(&mut owner).await;
    let mut big: Value = serde_json::from_str(&fake_envelope()).expect("historical envelope");
    let overhead = big.to_string().len() - big["ciphertext"].as_str().expect("ciphertext").len();
    big["ciphertext"] = json!("a".repeat(65_536 - overhead));
    let big = big.to_string();
    for row in original
        .batch
        .iter()
        .filter(|row| row.kind == RetainedContentKind::CalendarName)
        .take(9)
    {
        sqlx::query("UPDATE calendar SET encrypted_name=$2 WHERE id=$1")
            .bind(&row.id)
            .bind(&big)
            .execute(&app.db)
            .await
            .expect("large historical row");
    }
    let first = inventory(&mut owner).await;
    assert_eq!(first.batch.len(), 8);
    assert_eq!(
        first
            .batch
            .iter()
            .map(|row| row.encrypted_content.len())
            .sum::<usize>(),
        524_288
    );
    let cursor = first.next_cursor.expect("remaining rows");
    let path = format!("{PATH}?afterKind=calendarName&afterId={}", cursor.id);
    let second: RetainedContentInventory = ok(owner
        .agent
        .send(Method::GET, &path, None, &HEADERS)
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(second.batch.len(), 3);
    assert!(
        second
            .batch
            .iter()
            .any(|row| row.kind == RetainedContentKind::CategoryName)
    );
    assert!(second.next_cursor.is_none());
    assert!(
        second
            .batch
            .iter()
            .all(|row| !first.batch.iter().any(|previous| previous.id == row.id))
    );
    assert_eq!(
        inventory(&mut owner).await.batch,
        first.batch,
        "pagination is read-only"
    );
}
