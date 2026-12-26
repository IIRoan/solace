//! `DELETE /api/account` removes every row, mailbox and avatar object the user owns; plus the public sign-up helpers under `/api/account`.

use std::collections::{BTreeMap, BTreeSet};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use solace_api_tests::client::{Agent, ResponseResult};
use solace_api_tests::seed::{fake_envelope, fake_token, passkey_sign_in};
use solace_api_tests::webauthn::SoftPasskey;
use solace_api_types::Timestamp;
use solace_api_types::account::{
    AuthStatus, DeleteAccountResponse, EmailAvailability, EmailAvailabilityCode, SignupConfig,
};
use solace_api_types::subscriptions::{EncryptedIcsEvent, EncryptedIcsImportRequest};
use sqlx::PgPool;

use crate::helpers::{
    TestApp, TestUser, auth_key, count, expect_field_error, expect_invalid, expect_unauthorized,
    expect_unknown_field, hex, json_body, ok,
};
use crate::mail_support::{bootstrap, bootstrap_request};
use crate::passkeys::{register, sha256_base64url};
use crate::profiles::{stored_objects_exist, upload_fixture};
use crate::recovery_kit::wait_for_database_waiters;

/// A recorded deletion finishes by itself, so its answer never offers to keep the account.
const DELETION_STARTED: &str = "Your account is being deleted. One step could not finish yet, so Solace keeps trying until it is done. You do not need to do anything else.";

/// `(table, id)` of a database row.
type RowKey = (String, Option<String>);

async fn tables(db: &PgPool) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT table_name::text FROM information_schema.tables \
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'seaql_migrations' ORDER BY 1",
    )
    .fetch_all(db)
    .await
    .expect("table list")
}

/// Every row in any table whose text mentions one of the needles, with its full text.
async fn rows_mentioning(db: &PgPool, needles: &BTreeSet<String>) -> BTreeMap<RowKey, String> {
    let needles: Vec<&String> = needles.iter().collect();
    let mut rows = BTreeMap::new();
    for table in tables(db).await {
        let found: Vec<(Option<String>, String)> = sqlx::query_as(&format!(
            "SELECT to_jsonb(x)->>'id', x::text FROM \"{table}\" x \
             WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) n WHERE strpos(x::text, n) > 0)"
        ))
        .bind(&needles)
        .fetch_all(db)
        .await
        .expect("scan table");
        for (id, text) in found {
            rows.insert((table.clone(), id), text);
        }
    }
    rows
}

/// The rows a user owns: everything mentioning their id or email, then everything mentioning those rows.
async fn owned_rows(db: &PgPool, user: &TestUser) -> (BTreeSet<String>, BTreeMap<RowKey, String>) {
    let mut needles = BTreeSet::from([user.id.clone(), user.email.clone()]);
    loop {
        let rows = rows_mentioning(db, &needles).await;
        let before = needles.len();
        needles.extend(rows.keys().filter_map(|(_, id)| id.clone()));
        if needles.len() == before {
            return (needles, rows);
        }
    }
}

/// The deleted user's own row ids are needles too, so a row is "found" if anything still points at it.
async fn remaining(db: &PgPool, needles: &BTreeSet<String>) -> BTreeSet<RowKey> {
    rows_mentioning(db, needles).await.into_keys().collect()
}

async fn admin_jmap(app: &TestApp, method_calls: Value) -> Value {
    let mut request = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .basic_auth("admin", Some(&app.env.stalwart_admin_password));
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    request
        .json(&json!({
            "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
            "methodCalls": method_calls,
        }))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .expect("test Stalwart admin JMAP")
        .json()
        .await
        .expect("JMAP response")
}

async fn stalwart_account_exists(app: &TestApp, account_id: &str) -> bool {
    let response = admin_jmap(
        app,
        json!([["x:Account/get", {"ids": [account_id], "properties": ["name"]}, "g"]]),
    )
    .await;
    let result = &response["methodResponses"][0][1];
    match (result["list"].as_array(), result["notFound"].as_array()) {
        (Some(list), _) if list.iter().any(|a| a["id"] == json!(account_id)) => true,
        (_, Some(missing)) if missing.contains(&json!(account_id)) => false,
        _ => panic!("unexpected x:Account/get answer: {response}"),
    }
}

/// Provisions the user's Stalwart mailbox the way the apps do; the PGP fixtures may be shared between users.
async fn bootstrap_mailbox(app: &TestApp, user: &mut TestUser) -> String {
    let request = bootstrap_request(rand::random_range(0..4));
    ok(bootstrap(user, &request).await.expect_status(200));
    sqlx::query_scalar("SELECT stalwart_account_id FROM mail_directory_entry WHERE user_id = $1")
        .bind(&user.id)
        .fetch_one(&app.db)
        .await
        .expect("directory entry")
}

/// An agent holding only the session token, so the check reads the session row instead of the 5-minute cookie cache.
fn session_token_only(agent: &Agent) -> Agent {
    let mut stripped = agent.clone();
    let token: Vec<(String, String)> = agent
        .cookies()
        .iter()
        .filter(|(name, _)| name.ends_with("session_token"))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    stripped.clear_cookies();
    for (name, value) in token {
        stripped.set_cookie(&name, &value);
    }
    stripped
}

async fn owned_calendar(user: &mut TestUser) -> String {
    let created = ok(user
        .post(
            "/api/calendars",
            json!({"encryptedName": fake_envelope(), "color": "#3b82f6"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    created["id"].as_str().expect("calendar id").to_owned()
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
        timezone: "Europe/Amsterdam".into(),
        recurrence: None,
        encrypted_content: fake_envelope(),
        blind_index_tokens: Some(vec![fake_token()]),
        encryption_key_version: Some(2),
    }
}

async fn import(user: &mut TestUser, calendar_id: &str, events: Vec<EncryptedIcsEvent>) {
    ok(user
        .post(
            "/api/subscriptions/import-ics",
            json_body(&EncryptedIcsImportRequest {
                calendar_id: calendar_id.to_owned().into(),
                encrypted_events: events,
                skip_existing: false,
            }),
        )
        .await
        .expect_status(200));
}

async fn event_id(db: &PgPool, calendar_id: &str, external_id: &str) -> String {
    sqlx::query_scalar("SELECT id FROM calendar_event WHERE calendar_id = $1 AND external_id = $2")
        .bind(calendar_id)
        .bind(external_id)
        .fetch_one(db)
        .await
        .expect("event id")
}

async fn exec(db: &PgPool, sql: &str, binds: &[&str]) {
    let mut query = sqlx::query(sql);
    for bind in binds {
        query = query.bind(*bind);
    }
    query.execute(db).await.expect(sql);
}

/// Fills an account the way real use does: calendar data, reminders, devices, keys, feeds, mailbox, avatar and auth rows.
async fn fill_account(app: &TestApp, user: &mut TestUser) -> String {
    let db = &app.db;
    ok(user
        .put(
            "/api/settings",
            json!({"timezone": "Europe/Amsterdam", "weekStartDay": 1}),
        )
        .await
        .expect_status(200));
    let calendar = owned_calendar(user).await;
    ok(user
        .post(
            "/api/categories",
            json!({"color": "#16a34a", "encryptedName": fake_envelope(), "blindIndexTokens": [fake_token()], "encryptionKeyVersion": 1}),
        )
        .await
        .expect_status(200));
    let mut series = encrypted_event(
        "series",
        "2099-11-02T09:00:00.000Z",
        "2099-11-02T10:00:00.000Z",
    );
    series.recurrence = Some(r#"{"frequency":"daily","interval":1,"count":5}"#.into());
    series.excluded_dates = Some(vec![Timestamp("2099-11-03T09:00:00.000Z".into())]);
    let mut moved = encrypted_event(
        "moved",
        "2099-11-04T11:00:00.000Z",
        "2099-11-04T12:00:00.000Z",
    );
    moved.series_external_id = Some("series".into());
    moved.occurrence_date = Some(Timestamp("2099-11-04T09:00:00.000Z".into()));
    let binned = encrypted_event(
        "binned",
        "2099-11-06T09:00:00.000Z",
        "2099-11-06T10:00:00.000Z",
    );
    import(user, &calendar, vec![series, moved, binned]).await;
    let series_id = event_id(db, &calendar, "series").await;
    let moved_id = event_id(db, &calendar, "moved").await;
    exec(
        db,
        "INSERT INTO event_participant (id, event_id, user_id, email, display_name, status, role, created_at, updated_at) \
         VALUES ($1, $2, NULL, 'guest@example.com', 'Guest', 'pending', 'attendee', now(), now())",
        &[&format!("suitepart{}", hex(8)), &moved_id],
    )
    .await;
    // A deleted event waits in the trash, which the user row's cascade must take along.
    let binned_id = event_id(db, &calendar, "binned").await;
    ok(user
        .delete(&format!("/api/events/{binned_id}"))
        .await
        .expect_status(200));
    ok(user
        .put(
            &format!("/api/notifications/event/{series_id}"),
            json!({
                "notifications": [{"notificationType": "email", "minutesBefore": 30, "isEnabled": true}],
                "encryptedDisplayTitle": format!(
                    "v1.{}.{}",
                    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 12]>()),
                    URL_SAFE_NO_PAD.encode(rand::random::<[u8; 40]>())
                ),
            }),
        )
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/push/devices",
            json!({"token": hex(32), "platform": "ios", "bundleId": "onl.solace.calendar", "environment": "sandbox"}),
        )
        .await
        .expect_status(200));
    ok(user
        .post("/api/push/test", json!({}))
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/e2ee/device",
            json!({"deviceId": format!("device-{}", hex(4)), "publicKey":"local-device-key-v2","publicKeyAlgorithm":"AES-GCM-256-LOCAL-v2","wrapAlgorithm":"AES-GCM-256-LOCAL-v2","keyVersion":2}),
        )
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/e2ee/password",
            json!({"keyVersion":2,"enrollmentAuthKey":user.password,"kdfSalt": fake_token(), "wrappedAccountKey": fake_token(), "wrappedSearchKey": fake_token()}),
        )
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/recent-contacts",
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200));
    exec(
        db,
        "INSERT INTO list_access (user_id, granted_at) VALUES ($1, now())",
        &[&user.id],
    )
    .await;
    ok(user
        .post(
            "/api/lists/items",
            json!({"id": hex(16), "encryptedContent": fake_envelope(), "encryptionKeyVersion": 1}),
        )
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/mail-settings",
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200));
    ok(user
        .put(
            "/api/e2ee/recovery-kit",
            json!({
                "currentPassword": user.password,
                "recoveryAuthKey": format!("rk2:{}", fake_token()),
                "keyVersion":2,
                "wrappedAccountKey": fake_envelope(),
                "wrappedSearchKey": fake_envelope(),
            }),
        )
        .await
        .expect_status(200));
    let feed_calendar = format!("suitecal{}", hex(8));
    let feed = format!("suitesub{}", hex(8));
    exec(
        db,
        "INSERT INTO calendar (id, name, color, kind, is_sync_only, user_id, created_at, updated_at) \
         VALUES ($1, 'Feed', '#6366f1', 'subscribed', true, $2, now(), now())",
        &[&feed_calendar, &user.id],
    )
    .await;
    exec(
        db,
        "INSERT INTO calendar_subscription (id, name, url, user_id, calendar_id, last_sync_at, created_at, updated_at) \
         VALUES ($1, 'Feed', 'http://10.0.0.1/feed.ics', $2, $3, now(), now(), now())",
        &[&feed, &user.id, &feed_calendar],
    )
    .await;
    assert_eq!(
        user.post(
            &format!("/api/subscriptions/{feed}/sync"),
            json!({"url": "http://10.0.0.1/feed.ics"})
        )
        .await
        .status
        .as_u16(),
        400,
        "the refused sync still writes a sync log"
    );
    let directory_entry_stalwart = bootstrap_mailbox(app, user).await;
    exec(
        db,
        "INSERT INTO mail_jmap_sync_state (id, directory_entry_id, stalwart_account_id, email_state, mailbox_state, created_at, updated_at) \
         SELECT $1, id, stalwart_account_id, 's1', 'm1', now(), now() FROM mail_directory_entry WHERE user_id = $2",
        &[&format!("suitesync{}", hex(8)), &user.id],
    )
    .await;
    ok(user
        .post("/api/mail/masked-addresses", json!({"id": hex(16)}))
        .await
        .expect_status(200));
    upload_fixture(user, "avatar.png").await;
    // An abandoned passkey registration leaves its challenge behind.
    ok(user
        .get("/api/auth/passkey/generate-register-options")
        .await
        .expect_status(200));
    let suffix = hex(8);
    exec(
        db,
        "INSERT INTO notification_log (id, event_id, user_id, notification_type, minutes_before, sent_at, status) \
         VALUES ($1, $2, $3, 'email', 30, now(), 'sent')",
        &[&format!("suitelog{suffix}"), &series_id, &user.id],
    )
    .await;
    exec(
        db,
        "INSERT INTO invite (id, token, invited_by_id, email, status, expires_at, created_at, updated_at) \
         VALUES ($1, $1, $2, 'friend@example.com', 'pending', now() + interval '7 days', now(), now())",
        &[&format!("suitesent{suffix}"), &user.id],
    )
    .await;
    // A second device's session.
    ok(app
        .anonymous()
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .and_then(|r| r.expect_status(200)));
    // Registered last: once a passkey exists every session needs a passkey sign-in (step-up).
    let rp_id = url::Url::parse(&app.origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .expect("origin host");
    let mut passkey = SoftPasskey::new(&rp_id).expect("soft passkey");
    let options = ok(user
        .get("/api/auth/passkey/generate-register-options")
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    let registration = passkey.register(&options, &app.origin).expect("register");
    ok(user
        .post(
            "/api/auth/passkey/verify-registration",
            json!({"response": registration, "name": "Suite passkey"}),
        )
        .await
        .expect_status(200));
    let mut stepped_up = app.anonymous();
    ok(passkey_sign_in(&mut stepped_up, &mut passkey, &app.origin).await);
    user.agent = stepped_up;
    directory_entry_stalwart
}

/// A participant row as `(user_id, email, display_name, status)`.
type Participation = (Option<String>, String, Option<String>, String);

fn unlinked(email: &str, name: Option<&str>, status: &str) -> Participation {
    (
        None,
        email.to_owned(),
        name.map(str::to_owned),
        status.to_owned(),
    )
}

/// The kinds of the user's verification rows: reset tokens and challenges hold the user id, `one_time` names the token row.
async fn verifications(db: &PgPool, user_id: &str, one_time: &str) -> Vec<String> {
    sqlx::query_scalar(
        "SELECT CASE WHEN identifier = $2 THEN 'one-time-token' \
                     WHEN identifier LIKE 'reset-password:%' THEN 'reset-password' \
                     WHEN identifier LIKE 'passkey-bridge-step-up:%' THEN 'step-up-marker' \
                     ELSE 'passkey-challenge' END AS kind \
         FROM verification WHERE identifier = $2 OR strpos(value, $1) > 0 ORDER BY kind",
    )
    .bind(user_id)
    .bind(one_time)
    .fetch_all(db)
    .await
    .expect("verifications")
}

#[tokio::test]
async fn anonymous_callers_cannot_delete_an_account() {
    let app = TestApp::spawn().await;
    expect_unauthorized(&ok(app.anonymous().delete("/api/account").await));
}

async fn assert_untouched(app: &TestApp, user: &mut TestUser) {
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM account_deletion WHERE user_id = $1",
            &user.id
        )
        .await,
        0,
        "nothing is recorded for the deletion worker"
    );
    ok(user.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn a_session_alone_cannot_delete_its_account() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    ok(user.delete("/api/account").await.expect_status(400));
    expect_field_error(
        &user
            .delete_with(
                "/api/account",
                json!({"currentPassword": "a typed password"}),
            )
            .await,
        "Only a derived auth key is accepted",
        "currentPassword",
    );
    let wrong = json!({"currentPassword": auth_key(&fake_token(), &user.email)});
    expect_field_error(
        &user.delete_with("/api/account", wrong).await,
        "Incorrect password",
        "currentPassword",
    );
    assert_untouched(&app, &mut user).await;
    ok(user.delete_account().await.expect_status(200));
}

#[tokio::test]
async fn a_password_changed_after_its_proof_deletes_nothing() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let proof = json!({"currentPassword": user.password});
    let mut agent = user.agent.clone();
    let mut change = app.db.begin().await.expect("transaction");
    sqlx::query("SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE")
        .bind(&user.id)
        .execute(&mut *change)
        .await
        .expect("owner lock");
    let deleting = tokio::spawn(async move {
        agent
            .delete_with("/api/account", proof)
            .await
            .expect("deletion request")
    });
    wait_for_database_waiters(&app, 1).await;
    sqlx::query("UPDATE account SET password = 'ak1:changed:changed' WHERE user_id = $1")
        .bind(&user.id)
        .execute(&mut *change)
        .await
        .expect("password change");
    change.commit().await.expect("release owner");
    expect_field_error(
        &deleting.await.expect("deletion answered"),
        "Incorrect password",
        "currentPassword",
    );
    assert_untouched(&app, &mut user).await;
}

#[tokio::test]
async fn an_account_without_a_password_cannot_be_deleted_by_its_session() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    exec(
        &app.db,
        "DELETE FROM account WHERE user_id = $1",
        &[&user.id],
    )
    .await;
    expect_field_error(
        &user.delete_account().await,
        "Incorrect password",
        "currentPassword",
    );
    assert_untouched(&app, &mut user).await;
}

#[tokio::test]
async fn a_second_deletion_that_waited_for_the_first_finds_the_account_gone() {
    let app = TestApp::spawn().await;
    let user = app.user().await;
    let proof = json!({"currentPassword": user.password});
    let mut owner = app.db.begin().await.expect("transaction");
    sqlx::query("SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE")
        .bind(&user.id)
        .execute(&mut *owner)
        .await
        .expect("owner lock");
    let requests = [user.agent.clone(), user.agent.clone()].map(|mut agent| {
        let proof = proof.clone();
        tokio::spawn(async move { ok(agent.delete_with("/api/account", proof).await) })
    });
    // Each request opens its own connection for the provisioning lock, which only one of them gets.
    let proven = "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND query LIKE $1";
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        while count(&app.db, proven, "SELECT pg_try_advisory_lock(%").await < 2 {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("both requests proved the password");
    owner.rollback().await.expect("release owner");
    let mut answers = Vec::new();
    for request in requests {
        answers.push(request.await.expect("deletion answered"));
    }
    answers.sort_by_key(|answer| answer.status);
    let [deleted, gone] = <[_; 2]>::try_from(answers).expect("two answers");
    ok(deleted.expect_status(200));
    // Both clients read this code as an account that is already deleted.
    let gone = ok(gone.expect_error(404, "Not Found", "User account not found"));
    assert_eq!(gone["code"], "ACCOUNT_NOT_FOUND", "{gone}");
}

#[tokio::test]
async fn deletion_proofs_are_limited_per_account() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for _ in 0..5 {
        ok(user
            .delete_with(
                "/api/account",
                json!({"currentPassword": "a typed password"}),
            )
            .await
            .expect_status(400));
    }
    ok(user.delete_account().await.expect_status(429));
    assert_untouched(&app, &mut user).await;
    ok(app.user().await.delete_account().await.expect_status(200));
}

#[tokio::test]
async fn an_account_with_a_passkey_also_needs_its_step_up() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let (mut passkey, _) = register(&app, &mut user, "Laptop").await;
    let proof = json!({"currentPassword": user.password});
    let mut password_only = app.anonymous();
    ok(password_only
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    ok(password_only
        .delete_with("/api/account", proof.clone())
        .await
        .expect_status(403));
    assert_untouched(&app, &mut user).await;

    let mut stepped_up = app.anonymous();
    ok(passkey_sign_in(&mut stepped_up, &mut passkey, &app.origin).await);
    ok(stepped_up
        .delete_with("/api/account", proof)
        .await
        .expect_status(200));
}

#[tokio::test]
async fn deleting_an_account_removes_every_row_mailbox_and_avatar_it_owns() {
    let app = TestApp::spawn().await;
    let mut victim = app.user().await;
    let mut bystander = app.user().await;
    let stalwart_account = fill_account(&app, &mut victim).await;
    let (avatar_id,): (String,) = sqlx::query_as("SELECT avatar_id FROM \"user\" WHERE id = $1")
        .bind(&victim.id)
        .fetch_one(&app.db)
        .await
        .expect("avatar id");

    let bystander_calendar = owned_calendar(&mut bystander).await;
    import(
        &mut bystander,
        &bystander_calendar,
        vec![
            encrypted_event(
                "meeting",
                "2099-11-05T09:00:00.000Z",
                "2099-11-05T10:00:00.000Z",
            ),
            encrypted_event(
                "copy",
                "2099-11-06T09:00:00.000Z",
                "2099-11-06T10:00:00.000Z",
            ),
            encrypted_event(
                "typed",
                "2099-11-07T09:00:00.000Z",
                "2099-11-07T10:00:00.000Z",
            ),
        ],
    )
    .await;
    let bystander_event = event_id(&app.db, &bystander_calendar, "meeting").await;
    let bystander_copy = event_id(&app.db, &bystander_calendar, "copy").await;
    let bystander_typed = event_id(&app.db, &bystander_calendar, "typed").await;
    ok(bystander
        .put(
            "/api/push/devices",
            json!({"token": hex(32), "platform": "ios", "bundleId": "onl.solace.mail", "environment": "production"}),
        )
        .await
        .expect_status(200));
    let participant = format!("suitepart{}", hex(8));
    exec(
        &app.db,
        "INSERT INTO event_participant (id, event_id, user_id, email, display_name, status, role, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, 'Victim', 'accepted', 'attendee', now(), now())",
        &[&participant, &bystander_event, &victim.id, &victim.email],
    )
    .await;
    // The victim organizes the bystander's invitation copy, and is typed by address alone on another event.
    let organizer = format!("suitepart{}", hex(8));
    exec(
        &app.db,
        "INSERT INTO event_participant (id, event_id, user_id, email, display_name, status, role, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, 'Victim', 'accepted', 'organizer', now(), now())",
        &[&organizer, &bystander_copy, &victim.id, &victim.email],
    )
    .await;
    let typed = format!("suitepart{}", hex(8));
    let upper = victim.email.to_uppercase();
    exec(
        &app.db,
        "INSERT INTO event_participant (id, event_id, user_id, email, display_name, status, role, created_at, updated_at) \
         VALUES ($1, $2, NULL, $3, 'Typed name', 'tentative', 'attendee', now(), now())",
        &[&typed, &bystander_typed, &upper],
    )
    .await;
    let participants = [participant.clone(), organizer.clone(), typed.clone()];

    // Reset links are gone, but production still holds unexpired ones until the hourly cleanup.
    let reset_id = format!("reset-{}", crate::helpers::hex(8));
    let reset_identifier = format!("reset-password:{}", crate::helpers::hex(12));
    exec(
        &app.db,
        "INSERT INTO verification (id, identifier, value, expires_at, created_at, updated_at) \
         VALUES ($1, $2, $3, now() + interval '1 hour', now(), now())",
        &[&reset_id, &reset_identifier, &victim.id],
    )
    .await;
    let one_time_token = ok(victim
        .get("/api/auth/one-time-token/generate")
        .await
        .expect_status(200)
        .and_then(|r| r.value()))["token"]
        .as_str()
        .expect("one-time token")
        .to_owned();
    let one_time = format!("one-time-token:{}", sha256_base64url(&one_time_token));
    // Each passkey sign-in, and each token a stepped-up session hands over, leaves a step-up marker for complete-step-up.
    assert_eq!(
        verifications(&app.db, &victim.id, &one_time).await,
        [
            "one-time-token",
            "passkey-challenge",
            "reset-password",
            "step-up-marker"
        ]
    );

    let (needles, owned) = owned_rows(&app.db, &victim).await;
    let owned_tables: BTreeSet<&str> = owned.keys().map(|(table, _)| table.as_str()).collect();
    for table in [
        "account",
        "calendar",
        "calendar_event",
        "calendar_subscription",
        "calendar_sync_log",
        "event_category",
        "event_notification",
        "event_participant",
        "invite",
        "list_access",
        "list_item",
        "mail_directory_entry",
        "mail_jmap_sync_state",
        "mail_masked_address",
        "mail_vault_backup",
        "notification_job",
        "notification_log",
        "passkey",
        "push_device",
        "recurrence_exception",
        "session",
        "user",
        "user_encryption_device",
        "user_encryption_password",
        "user_mail_settings",
        "user_recent_contacts",
        "user_recovery_kit",
        "user_settings",
        "verification",
    ] {
        assert!(
            owned_tables.contains(table),
            "the filled account has a {table} row"
        );
    }
    let (bystander_needles, bystander_before) = owned_rows(&app.db, &bystander).await;
    assert!(stalwart_account_exists(&app, &stalwart_account).await);
    assert_eq!(
        victim
            .get(&format!("/api/profiles/avatars/{avatar_id}"))
            .await
            .status
            .as_u16(),
        200
    );

    let deleted: DeleteAccountResponse = ok(victim
        .delete_account()
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        DeleteAccountResponse {
            success: true,
            message: "Account deleted successfully".into(),
            deleted_user_id: victim.id.clone().into(),
        }
    );

    let expected_leftovers: BTreeSet<RowKey> = owned
        .keys()
        .filter(|(table, id)| {
            table == "event_participant" && id.as_ref().is_some_and(|id| participants.contains(id))
        })
        .cloned()
        .collect();
    assert_eq!(remaining(&app.db, &needles).await, expected_leftovers);
    assert_eq!(
        verifications(&app.db, &victim.id, &one_time).await,
        Vec::<String>::new()
    );
    let mut kept = Vec::new();
    for id in &participants {
        let row: Participation = sqlx::query_as(
            "SELECT user_id, email, display_name, status FROM event_participant WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&app.db)
        .await
        .expect("bystander's participant row");
        kept.push(row);
    }
    // The typed address stays; the account's RSVP and a name that may come from its profile go.
    assert_eq!(
        kept,
        [
            unlinked(&victim.email, None, "pending"),
            unlinked(&victim.email, None, "accepted"),
            unlinked(&upper, None, "pending"),
        ]
    );

    let mut bystander_after = rows_mentioning(&app.db, &bystander_needles).await;
    let mut expected_bystander = bystander_before.clone();
    for id in &participants {
        let key = ("event_participant".to_owned(), Some(id.clone()));
        assert!(bystander_after.remove(&key).is_some());
        expected_bystander.remove(&key);
    }
    assert_eq!(
        bystander_after, expected_bystander,
        "the other account's rows are untouched"
    );

    assert!(
        !stalwart_account_exists(&app, &stalwart_account).await,
        "the Stalwart mailbox is deleted"
    );
    assert!(
        !stored_objects_exist(&app, &mut bystander, &avatar_id).await,
        "the avatar objects are deleted"
    );
    let mut stale = session_token_only(&victim.agent);
    expect_unauthorized(&ok(stale.get("/api/settings").await));
    let signed_in = ok(app
        .anonymous()
        .post(
            "/api/auth/sign-in/email",
            json!({"email": victim.email, "password": victim.password}),
        )
        .await);
    assert_eq!(signed_in.status.as_u16(), 401, "{}", signed_in.text());
    let local_part = victim.email.split('@').next().expect("local part");
    let availability: EmailAvailability = ok(app
        .anonymous()
        .get(&format!(
            "/api/account/email-availability?email={local_part}"
        ))
        .await
        .and_then(|r| r.dto()));
    assert!(availability.available, "the address can be used again");
    ok(bystander.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn deletion_finishes_after_the_remote_mailbox_was_already_removed() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let account_id = bootstrap_mailbox(&app, &mut user).await;
    let removed = admin_jmap(
        &app,
        json!([["x:Account/set", {"destroy":[account_id]}, "remove"]]),
    )
    .await;
    assert!(
        removed["methodResponses"][0][1]["destroyed"]
            .as_array()
            .unwrap()
            .contains(&json!(account_id))
    );
    let deleted: DeleteAccountResponse = ok(user
        .delete_account()
        .await
        .expect_status(200)
        .and_then(|response| response.dto()));
    assert!(deleted.success);
    assert!(!stalwart_account_exists(&app, &account_id).await);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM \"user\" WHERE id=$1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn a_failed_mailbox_deletion_keeps_the_account() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let stalwart_account = bootstrap_mailbox(&app, &mut user).await;
    let domain_id: String =
        sqlx::query_scalar("SELECT stalwart_domain_id FROM mail_directory_entry WHERE user_id=$1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    let protected = admin_jmap(&app, json!([["x:Account/set", {"create":{"fixture":{"@type":"User","name":format!("delete-refusal-{}",hex(6)),"domainId":domain_id,"description":"Synthetic deletion refusal fixture","roles":{"@type":"Admin"},"permissions":{"@type":"Merge","disabledPermissions":{"emailReceive":true}},"credentials":{"0":{"@type":"Password","secret":format!("solace-test-refusal-{}",hex(16))}}}}}, "fixture"]])).await;
    let protected_id = protected["methodResponses"][0][1]["created"]["fixture"]["id"]
        .as_str()
        .expect("synthetic privileged account")
        .to_owned();
    let (needles, before) = owned_rows(&app.db, &user).await;
    // The scoped provisioner cannot delete this synthetic privileged account, so no real admin principal is at risk.
    exec(
        &app.db,
        "UPDATE mail_directory_entry SET stalwart_account_id = $1 WHERE user_id = $2",
        &[&protected_id, &user.id],
    )
    .await;

    let failed = ok(user.delete_account().await.expect_error(
        503,
        "Upstream Service Error",
        DELETION_STARTED,
    ));
    assert!(failed.get("details").is_none(), "{failed}");
    exec(
        &app.db,
        "UPDATE mail_directory_entry SET stalwart_account_id = $1 WHERE user_id = $2",
        &[&stalwart_account, &user.id],
    )
    .await;
    assert_eq!(
        rows_mentioning(&app.db, &needles)
            .await
            .into_keys()
            .filter(|(table, _)| table != "account_deletion")
            .collect::<Vec<_>>(),
        before.into_keys().collect::<Vec<_>>(),
        "nothing is deleted when the mailbox cannot be"
    );
    assert!(stalwart_account_exists(&app, &stalwart_account).await);
    ok(user.get("/api/settings").await.expect_status(409));

    let deleted: DeleteAccountResponse = ok(user.delete_account().await.dto());
    assert!(deleted.success, "a retry succeeds");
    assert!(!stalwart_account_exists(&app, &stalwart_account).await);
    let cleanup = admin_jmap(
        &app,
        json!([["x:Account/set",{"destroy":[protected_id]},"cleanup"]]),
    )
    .await;
    assert!(
        cleanup["methodResponses"][0][1]["destroyed"]
            .as_array()
            .unwrap()
            .contains(&json!(protected_id))
    );
}

#[tokio::test]
async fn a_stale_mailbox_id_still_removes_the_mailbox_found_by_name() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let stalwart_account = bootstrap_mailbox(&app, &mut user).await;
    // The stored id names no Stalwart account, so deletion falls back to the mailbox name.
    exec(
        &app.db,
        "UPDATE mail_directory_entry SET stalwart_account_id = 'zz2345' WHERE user_id = $1",
        &[&user.id],
    )
    .await;
    let deleted: DeleteAccountResponse = ok(user
        .delete_account()
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(deleted.deleted_user_id.0, user.id);
    assert!(!stalwart_account_exists(&app, &stalwart_account).await);
    assert_eq!(
        crate::helpers::count(
            &app.db,
            "SELECT count(*) FROM mail_directory_entry WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn forged_user_ids_never_delete_another_account() {
    let app = TestApp::spawn().await;
    let mut victim = app.user().await;
    let mut attacker = app.user().await;
    let forged = attacker
        .delete_with(
            "/api/account",
            json!({"currentPassword": attacker.password, "userId": victim.id}),
        )
        .await;
    expect_unknown_field(&forged, "userId");
    let response = attacker
        .delete_with(
            &format!("/api/account?userId={}", victim.id),
            json!({"currentPassword": attacker.password}),
        )
        .await;
    let deleted: DeleteAccountResponse = ok(response.expect_status(200).and_then(|r| r.dto()));
    assert_eq!(deleted.deleted_user_id.0, attacker.id);
    let users: i64 = sqlx::query_scalar("SELECT count(*) FROM \"user\" WHERE id = ANY($1)")
        .bind(vec![victim.id.clone(), attacker.id.clone()])
        .fetch_one(&app.db)
        .await
        .expect("users");
    assert_eq!(users, 1);
    ok(victim.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn the_signup_config_is_public() {
    let app = TestApp::spawn().await;
    let config: SignupConfig = ok(app
        .anonymous()
        .get("/api/account/signup-config")
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(
        config,
        SignupConfig {
            default_email_domain: app.env.mail_domain.clone()
        }
    );
}

#[tokio::test]
async fn email_availability_normalizes_and_classifies_handles() {
    let app = TestApp::spawn().await;
    let existing = app.user().await;
    let domain = app.env.mail_domain.clone();
    let mut anon = app.anonymous();
    let handle = format!("Suite-Handle-{}", hex(4));
    let check = |email: &str| format!("/api/account/email-availability?email={email}");
    let cases = [
        (
            handle.clone(),
            EmailAvailability {
                email: handle.clone(),
                local_part: Some(handle.to_lowercase()),
                domain: domain.clone(),
                normalized_email: format!("{}@{domain}", handle.to_lowercase()),
                available: true,
                code: EmailAvailabilityCode::Available,
                message: "That email address is available.".into(),
            },
        ),
        (
            "admin".to_owned(),
            EmailAvailability {
                email: "admin".into(),
                local_part: Some("admin".into()),
                domain: domain.clone(),
                normalized_email: format!("admin@{domain}"),
                available: false,
                code: EmailAvailabilityCode::Reserved,
                message: "That email address is reserved.".into(),
            },
        ),
        (
            "a%20b".to_owned(),
            EmailAvailability {
                email: "a b".into(),
                local_part: Some("a b".into()),
                domain: domain.clone(),
                normalized_email: "a b".into(),
                available: false,
                code: EmailAvailabilityCode::InvalidEmail,
                message: "Use only lowercase letters, numbers, dots, underscores, and hyphens in your Solace email.".into(),
            },
        ),
        (
            "x@example.com".to_owned(),
            EmailAvailability {
                email: "x@example.com".into(),
                local_part: Some("x".into()),
                domain: domain.clone(),
                normalized_email: "x@example.com".into(),
                available: false,
                code: EmailAvailabilityCode::InvalidEmail,
                message: format!("Use your @{domain} email address for Solace sign-up."),
            },
        ),
        (
            existing.email.to_uppercase(),
            EmailAvailability {
                email: existing.email.to_uppercase(),
                local_part: existing.email.split('@').next().map(str::to_owned),
                domain: domain.clone(),
                normalized_email: existing.email.clone(),
                available: false,
                code: EmailAvailabilityCode::AlreadyInUse,
                message: "That email address is already in use.".into(),
            },
        ),
    ];
    for (query, expected) in cases {
        let answer: EmailAvailability = ok(anon
            .get(&check(&query))
            .await
            .and_then(|r| r.expect_status(200))
            .and_then(|r| r.dto()));
        assert_eq!(answer, expected, "{query}");
    }
    let alert: EmailAvailability = ok(anon.get(&check("alert")).await.and_then(|r| r.dto()));
    assert_eq!(
        (alert.code, alert.available),
        (EmailAvailabilityCode::Reserved, false)
    );

    expect_invalid(
        &ok(anon.get("/api/account/email-availability").await),
        "Required",
        "email",
    );
    expect_invalid(
        &ok(anon.get(&check(&"a".repeat(321))).await),
        "String must contain at most 320 character(s)",
        "email",
    );
    expect_unknown_field(
        &ok(anon.get(&format!("{}&userId=x", check("someone"))).await),
        "userId",
    );
}

#[tokio::test]
async fn auth_status_reports_the_session_and_is_never_cached() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for (mut agent, authenticated) in [(app.anonymous(), false), (user.agent.clone(), true)] {
        let response = ok(agent.get("/api/account/auth-status").await);
        assert_eq!(
            response
                .headers
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store, max-age=0")
        );
        let status: AuthStatus = ok(response.expect_status(200).and_then(|r| r.dto()));
        assert_eq!(
            status,
            AuthStatus {
                authenticated,
                has_passkeys: false,
                requires_passkey_step_up: false
            }
        );
    }
    ok(user.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn failed_account_cleanup_stays_pending_and_retries_without_losing_its_mailbox() {
    let app = TestApp::spawn_with_config(|config| {
        config.avatar_bucket = None;
        config.database_pool_size = 1;
    })
    .await;
    let mut mailbox = crate::mail_support::mailbox(&app).await;
    sqlx::query("UPDATE \"user\" SET avatar_id = $2 WHERE id = $1")
        .bind(&mailbox.user.id)
        .bind(hex(16))
        .execute(&app.db)
        .await
        .unwrap();
    ok(mailbox.user.delete_account().await.expect_error(
        503,
        "Upstream Service Error",
        DELETION_STARTED,
    ));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM account_deletion WHERE user_id = $1",
            &mailbox.user.id
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM mail_directory_entry WHERE user_id = $1",
            &mailbox.user.id
        )
        .await,
        1
    );
    ok(mailbox.user.get("/api/settings").await.expect_status(409));
    let wrong = json!({"currentPassword": auth_key(&fake_token(), &mailbox.user.email)});
    expect_field_error(
        &mailbox.user.delete_with("/api/account", wrong).await,
        "Incorrect password",
        "currentPassword",
    );
    sqlx::query("UPDATE \"user\" SET avatar_id = NULL WHERE id = $1")
        .bind(&mailbox.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    let retried = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        mailbox.user.delete_account(),
    )
    .await
    .expect("cleanup uses its transaction without borrowing another connection");
    ok(retried.expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM account_deletion WHERE user_id = $1",
            &mailbox.user.id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM mail_directory_entry WHERE user_id = $1",
            &mailbox.user.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn a_recorded_deletion_never_reads_as_one_that_can_still_be_stopped() {
    let app = TestApp::spawn_with_config(|_| {}).await;
    let mut user = app.user().await;
    for (code, status, label) in [
        ("P0001", 500, "Internal Server Error"),
        ("57P01", 503, "Service Unavailable"),
    ] {
        sqlx::raw_sql(&format!(
            "CREATE OR REPLACE FUNCTION refuse_deletion() RETURNS trigger LANGUAGE plpgsql AS $$ \
             BEGIN RAISE EXCEPTION 'refused' USING ERRCODE = '{code}'; END $$; \
             CREATE OR REPLACE TRIGGER refuse_deletion BEFORE DELETE ON \"user\" \
             FOR EACH ROW EXECUTE FUNCTION refuse_deletion()"
        ))
        .execute(&app.db)
        .await
        .expect("failing database");
        ok(user
            .delete_account()
            .await
            .expect_error(status, label, DELETION_STARTED));
    }
    // A retry that cannot even start still belongs to a deletion already recorded.
    let mut busy = app.db.acquire().await.expect("connection");
    sqlx::query("SELECT pg_advisory_lock(hashtextextended($1, 110013))")
        .bind(&user.id)
        .execute(&mut *busy)
        .await
        .expect("provisioning lock");
    ok(user
        .delete_account()
        .await
        .expect_error(503, "Upstream Service Error", DELETION_STARTED));
    sqlx::query("SELECT pg_advisory_unlock(hashtextextended($1, 110013))")
        .bind(&user.id)
        .execute(&mut *busy)
        .await
        .expect("release");
    exec(&app.db, "DROP TRIGGER refuse_deletion ON \"user\"", &[]).await;
    app.retry_deletions().await;
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM \"user\" WHERE id = $1",
            &user.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn the_worker_finishes_a_recorded_deletion_without_the_password() {
    let app = TestApp::spawn().await;
    let user = app.user().await;
    let bystander = app.user().await;
    exec(
        &app.db,
        "INSERT INTO account_deletion (user_id) VALUES ($1)",
        &[&user.id],
    )
    .await;
    app.retry_deletions().await;
    let left: Vec<String> = sqlx::query_scalar("SELECT id FROM \"user\" WHERE id = ANY($1)")
        .bind(vec![user.id, bystander.id.clone()])
        .fetch_all(&app.db)
        .await
        .expect("users");
    assert_eq!(left, [bystander.id]);
}

#[tokio::test]
async fn deleted_accounts_cannot_reacquire_notification_logs() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let job_id = hex(16);
    sqlx::query("INSERT INTO notification_job (id,user_id,kind,channel,payload,updated_at) VALUES ($1,$2,'new_mail','push','{\"kind\":\"new_mail\"}',NOW())")
        .bind(&job_id).bind(&user.id).execute(&app.db).await.unwrap();
    sqlx::query("INSERT INTO notification_push_delivery (job_id,token_hash) VALUES ($1,'synthetic-token-hash')")
        .bind(&job_id).execute(&app.db).await.unwrap();
    sqlx::query("INSERT INTO notification_log (id, event_id, user_id, notification_type, minutes_before, sent_at) VALUES ($1, 'event', $2, 'push', 5, NOW())").bind(hex(16)).bind(&user.id).execute(&app.db).await.unwrap();
    ok(user.delete_account().await.expect_status(200));
    let late = sqlx::query("INSERT INTO notification_log (id, event_id, user_id, notification_type, minutes_before, sent_at) VALUES ($1, 'event', $2, 'push', 5, NOW())").bind(hex(16)).bind(&user.id).execute(&app.db).await;
    assert!(late.is_err());
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM notification_push_delivery WHERE job_id = $1",
            &job_id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM notification_log WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
}

#[derive(Clone, Default)]
struct CapturedLog(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn provisioning_and_deletion_logs_do_not_keep_account_mappings() {
    let captured = CapturedLog::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .without_time()
        .with_ansi(false)
        .with_env_filter("solace_server::mail::service=info")
        .with_writer(move || writer.clone())
        .finish();
    tracing::subscriber::set_global_default(subscriber).unwrap();
    let app = TestApp::spawn().await;
    let mut mailbox = crate::mail_support::mailbox(&app).await;
    ok(mailbox.user.delete_account().await.expect_status(200));
    let bytes = captured.0.lock().unwrap().clone();
    let text = String::from_utf8(bytes).unwrap();
    assert!(text.contains("Deleted linked mailbox"));
    for value in [
        mailbox.user.id.as_str(),
        mailbox.user.email.as_str(),
        "stalwart_account_id",
        "recipient_ref",
        "user_id",
    ] {
        assert!(!text.contains(value), "{value}: {text}");
    }
    // Stalwart ids can be one letter, so match them only as whole words.
    let account_id = mailbox.account_id();
    assert!(
        !text
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|word| word == account_id),
        "account id: {text}"
    );
}
