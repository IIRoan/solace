//! Feed, trash and compact reminder writes preserve identities and every non-ciphertext field.

use super::*;
use crate::encryption_upgrades::upgrades;
use crate::event_fixtures::{FUTURE_END, FUTURE_START, create_event, encrypted_event};
use solace_api_types::e2ee::RetainedContent;

fn wire(byte: u8) -> String {
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    format!(
        "v1.{}.{}",
        URL_SAFE_NO_PAD.encode([byte; 12]),
        URL_SAFE_NO_PAD.encode([byte; 32])
    )
}

fn replacement(row: &RetainedContent) -> Value {
    let mut request = body(row);
    if matches!(
        row.kind,
        RetainedContentKind::ReminderTitle
            | RetainedContentKind::ReminderLead
            | RetainedContentKind::TrashReminderTitle
            | RetainedContentKind::TrashReminderLead
    ) {
        request["encryptedContent"] = json!(wire(2));
    }
    request
}

async fn event_with_reminder(app: &TestApp, owner: &mut TestUser) -> String {
    let calendar = create_calendar(owner, "blue").await.id.0;
    let event = create_event(owner, &encrypted_event(&calendar, FUTURE_START, FUTURE_END))
        .await
        .id
        .0;
    ok(owner.put(&format!("/api/notifications/event/{event}"), json!({"notifications": [{"notificationType": "browser", "minutesBefore": 15, "isEnabled": true}]})).await.expect_status(200));
    sqlx::query("UPDATE event_notification SET encrypted_display_title = $2, encrypted_lead = $2 WHERE event_id = $1").bind(&event).bind(wire(1)).execute(&app.db).await.expect("synthetic reminder wires");
    event
}

async fn trash_id(app: &TestApp, owner: &mut TestUser, event: &str) -> String {
    ok(owner
        .delete(&format!("/api/events/{event}"))
        .await
        .expect_status(200));
    sqlx::query_scalar("SELECT id FROM event_trash WHERE user_id = $1 AND event_id = $2")
        .bind(&owner.id)
        .bind(event)
        .fetch_one(&app.db)
        .await
        .expect("trash entry")
}

#[tokio::test]
async fn feed_url_cas_preserves_every_other_column_and_rejects_stale_or_foreign_writes() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = create_calendar(&mut owner, "blue").await.id.0;
    let id = hex(16);
    sqlx::query("INSERT INTO calendar_subscription (id, name, url, encrypted_url, user_id, calendar_id, last_sync_at, created_at, updated_at) VALUES ($1, 'Feed', $2, $3, $4, $5, now(), now(), now())").bind(&id).bind(format!("sealed:{id}")).bind(fake_envelope()).bind(&owner.id).bind(&calendar).execute(&app.db).await.expect("sealed feed");
    migrate(&app, &owner).await;
    migrate(&app, &other).await;
    let row = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .find(|r| r.kind == RetainedContentKind::SubscriptionUrl)
        .expect("feed candidate");
    assert_eq!(row.id, id);
    assert!(row.event_id.is_none());
    let before: Value = sqlx::query_scalar(
        "SELECT to_jsonb(s) - 'encrypted_url' FROM calendar_subscription s WHERE id = $1",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .expect("feed metadata");
    ok(other
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
    let mut invalid = body(&row);
    invalid["encryptedContent"] = json!(wire(2));
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(invalid), &HEADERS)
        .await
        .and_then(|r| r.expect_status(400)));
    sqlx::query("UPDATE calendar_subscription SET encrypted_url = $2 WHERE id = $1")
        .bind(&id)
        .bind(format!(" {}", row.encrypted_content))
        .execute(&app.db)
        .await
        .expect("concurrent feed edit");
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
    let row = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .find(|r| r.kind == RetainedContentKind::SubscriptionUrl)
        .expect("edited candidate");
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
        .await
        .and_then(|r| r.expect_status(200)));
    let after: Value = sqlx::query_scalar(
        "SELECT to_jsonb(s) - 'encrypted_url' FROM calendar_subscription s WHERE id = $1",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .expect("feed metadata");
    assert_eq!(before, after);
    assert!(
        !inventory(&mut owner)
            .await
            .batch
            .iter()
            .any(|r| r.kind == RetainedContentKind::SubscriptionUrl)
    );
}

#[tokio::test]
async fn all_retained_schedule_states_support_exact_field_cas_without_false_generation_claims() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let event = event_with_reminder(&app, &mut owner).await;
    migrate(&app, &owner).await;
    migrate(&app, &other).await;
    for (enabled, sent, past) in [
        (true, false, false),
        (false, false, false),
        (true, true, true),
    ] {
        sqlx::query("UPDATE event_notification SET is_enabled = $2, is_sent = $3, created_at = (now() AT TIME ZONE 'UTC') - CASE WHEN $4 THEN interval '2 days' ELSE interval '0 seconds' END, notification_time = (now() AT TIME ZONE 'UTC') + CASE WHEN $4 THEN interval '-1 day' ELSE interval '1 day' END, encrypted_display_title = $5, encrypted_lead = $5 WHERE event_id = $1").bind(&event).bind(enabled).bind(sent).bind(past).bind(wire(1)).execute(&app.db).await.expect("schedule state");
        let before: Value = sqlx::query_scalar("SELECT to_jsonb(n) - 'encrypted_display_title' - 'encrypted_lead' FROM event_notification n WHERE event_id = $1").bind(&event).fetch_one(&app.db).await.expect("schedule metadata");
        let report = inventory(&mut owner).await;
        let rows: Vec<_> = report
            .batch
            .into_iter()
            .filter(|r| {
                matches!(
                    r.kind,
                    RetainedContentKind::ReminderTitle | RetainedContentKind::ReminderLead
                )
            })
            .collect();
        assert_eq!(rows.len(), 2);
        for row in &rows {
            assert_eq!(row.event_id.as_deref(), Some(event.as_str()));
            assert_eq!(row.encryption_key_version, 1);
            ok(other
                .agent
                .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
                .await
                .and_then(|r| r.expect_status(409)));
            ok(owner
                .agent
                .send(Method::PUT, PATH, Some(body(row)), &HEADERS)
                .await
                .and_then(|r| r.expect_status(400)));
            for invalid in [
                "v2.a.b".to_owned(),
                "v1.bad.bad".to_owned(),
                format!("{}.extra", wire(2)),
            ] {
                let mut request = replacement(row);
                request["encryptedContent"] = json!(invalid);
                ok(owner
                    .agent
                    .send(Method::PUT, PATH, Some(request), &HEADERS)
                    .await
                    .and_then(|r| r.expect_status(400)));
            }
            ok(owner
                .agent
                .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
                .await
                .and_then(|r| r.expect_status(200)));
            ok(owner
                .agent
                .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
                .await
                .and_then(|r| r.expect_status(409)));
        }
        let after: Value = sqlx::query_scalar("SELECT to_jsonb(n) - 'encrypted_display_title' - 'encrypted_lead' FROM event_notification n WHERE event_id = $1").bind(&event).fetch_one(&app.db).await.expect("schedule metadata");
        assert_eq!(before, after);
        let report = inventory(&mut owner).await;
        assert_eq!(
            report
                .batch
                .iter()
                .filter(|r| r.event_id.as_deref() == Some(event.as_str()))
                .count(),
            2,
            "compact wire generation remains unknown"
        );
        for kind in ["storedReminders", "reminderTitle", "reminderLead"] {
            let count = report
                .counts
                .iter()
                .find(|c| c.kind == kind)
                .expect("conservative count");
            assert_eq!(
                (count.total, count.generation_one, count.unclassified),
                (1, 0, 1)
            );
        }
    }
}

#[tokio::test]
async fn trashed_events_and_reminders_reseal_under_one_lock_and_restore_original_ids() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let event = event_with_reminder(&app, &mut owner).await;
    migrate(&app, &owner).await;
    migrate(&app, &other).await;
    let trash = trash_id(&app, &mut owner, &event).await;
    let before: Value = sqlx::query_scalar("SELECT to_jsonb(t) FROM event_trash t WHERE id = $1")
        .bind(&trash)
        .fetch_one(&app.db)
        .await
        .expect("saved trash");
    let rows: Vec<_> = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .filter(|r| r.id.starts_with(&format!("{trash}:")))
        .collect();
    assert_eq!(rows.len(), 3);
    for row in &rows {
        assert_eq!(row.event_id.as_deref(), Some(event.as_str()));
        ok(other
            .agent
            .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
    let mut first = owner.agent.clone();
    let mut second = owner.agent.clone();
    let mut third = owner.agent.clone();
    let (a, b, c) = tokio::join!(
        first.send(Method::PUT, PATH, Some(replacement(&rows[0])), &HEADERS),
        second.send(Method::PUT, PATH, Some(replacement(&rows[1])), &HEADERS),
        third.send(Method::PUT, PATH, Some(replacement(&rows[2])), &HEADERS)
    );
    for result in [a, b, c] {
        ok(ok(result).expect_status(200));
    }
    for row in &rows {
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
    let mut after: Value =
        sqlx::query_scalar("SELECT to_jsonb(t) FROM event_trash t WHERE id = $1")
            .bind(&trash)
            .fetch_one(&app.db)
            .await
            .expect("resealed trash");
    let saved = after.clone();
    after["rows"]["events"][0]["encrypted_content"] =
        before["rows"]["events"][0]["encrypted_content"].clone();
    after["rows"]["reminders"][0]["encrypted_display_title"] =
        before["rows"]["reminders"][0]["encrypted_display_title"].clone();
    after["rows"]["reminders"][0]["encrypted_lead"] =
        before["rows"]["reminders"][0]["encrypted_lead"].clone();
    assert_eq!(
        before, after,
        "no other saved row or trash metadata changes"
    );
    ok(owner
        .post(&format!("/api/events/trash/{trash}/restore"), json!({}))
        .await
        .expect_status(200));
    let restored: String =
        sqlx::query_scalar("SELECT encrypted_content FROM calendar_event WHERE id = $1")
            .bind(&event)
            .fetch_one(&app.db)
            .await
            .expect("restored original event");
    assert_eq!(
        Some(restored.as_str()),
        saved["rows"]["events"][0]["encrypted_content"].as_str()
    );
    let (title, lead): (String, String) = sqlx::query_as("SELECT encrypted_display_title, encrypted_lead FROM event_notification WHERE event_id = $1").bind(&event).fetch_one(&app.db).await.expect("restored schedule");
    assert_eq!((title, lead), (wire(2), wire(2)));
    for row in &rows {
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(replacement(row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
}

#[tokio::test]
async fn restore_and_purge_racing_a_trash_reseal_never_recreate_or_overwrite_rows() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    migrate(&app, &owner).await;
    for restore in [true, false] {
        let event = event_with_reminder(&app, &mut owner).await;
        let trash = trash_id(&app, &mut owner, &event).await;
        let row = inventory(&mut owner)
            .await
            .batch
            .into_iter()
            .find(|r| {
                r.kind == RetainedContentKind::TrashEvent
                    && r.event_id.as_deref() == Some(event.as_str())
            })
            .expect("trash event");
        let mut migrator = owner.agent.clone();
        let mut remover = owner.agent.clone();
        let (method, path, payload) = if restore {
            (
                Method::POST,
                format!("/api/events/trash/{trash}/restore"),
                Some(json!({})),
            )
        } else {
            (Method::DELETE, format!("/api/events/trash/{trash}"), None)
        };
        let request = body(&row);
        let (migration, removal) = tokio::join!(
            migrator.send(Method::PUT, PATH, Some(request.clone()), &HEADERS),
            remover.send(method, &path, payload, &HEADERS)
        );
        ok(ok(removal).expect_status(200));
        let migration = ok(migration);
        assert!([200, 409].contains(&migration.status.as_u16()));
        let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM event_trash WHERE id = $1")
            .bind(&trash)
            .fetch_one(&app.db)
            .await
            .expect("removed trash");
        assert_eq!(remaining, 0);
        let restored: Option<String> =
            sqlx::query_scalar("SELECT encrypted_content FROM calendar_event WHERE id = $1")
                .bind(&event)
                .fetch_optional(&app.db)
                .await
                .expect("event state");
        if restore {
            let ciphertext = restored.expect("restored original id");
            if migration.status.as_u16() == 200 {
                assert_eq!(
                    serde_json::from_str::<Value>(&ciphertext).expect("current envelope"),
                    request["encryptedContent"]
                );
            } else {
                assert_eq!(ciphertext, row.encrypted_content);
            }
        } else {
            assert!(restored.is_none());
        }
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
}

/// Saved events the unbound-content reader must open, beside all saved events.
fn unbound_trash(report: &RetainedContentInventory) -> (i64, i64) {
    let count = report
        .readers
        .iter()
        .find(|count| count.reader == "unboundTrashEvent")
        .expect("reader count");
    (count.total, count.dependents)
}

#[tokio::test]
async fn malformed_saved_aad_versions_and_containers_remain_unclassified_without_breaking_inventory()
 {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let event = event_with_reminder(&app, &mut owner).await;
    migrate(&app, &owner).await;
    let trash = trash_id(&app, &mut owner, &event).await;
    let row = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .find(|r| r.kind == RetainedContentKind::TrashEvent)
        .expect("trash event");
    let original: Value = sqlx::query_scalar("SELECT rows FROM event_trash WHERE id = $1")
        .bind(&trash)
        .fetch_one(&app.db)
        .await
        .expect("saved snapshot");
    for version in [
        json!("bad"),
        json!("1"),
        json!(2147483648_i64),
        json!(-1),
        json!(null),
        json!({"version": 2}),
    ] {
        let mut malformed = original.clone();
        malformed["events"][0]["encryption_key_version"] = version;
        sqlx::query("UPDATE event_trash SET rows = $2 WHERE id = $1")
            .bind(&trash)
            .bind(&malformed)
            .execute(&app.db)
            .await
            .expect("malformed saved metadata");
        let report = inventory(&mut owner).await;
        let count = report
            .counts
            .iter()
            .find(|c| c.kind == "trashEvents")
            .expect("trash count");
        assert_eq!(
            (count.total, count.generation_one, count.unclassified),
            (1, 0, 1)
        );
        assert_eq!(unbound_trash(&report), (1, 1));
        assert_eq!(upgrades(&mut owner).await.trash_with_unbound_content, 1);
        assert!(
            !report
                .batch
                .iter()
                .any(|r| r.kind == RetainedContentKind::TrashEvent)
        );
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
        let unchanged: Value = sqlx::query_scalar("SELECT rows FROM event_trash WHERE id = $1")
            .bind(&trash)
            .fetch_one(&app.db)
            .await
            .expect("unchanged malformed snapshot");
        assert_eq!(unchanged, malformed);
    }
    for container in [json!(null), json!({}), json!("not an array"), json!([{}])] {
        let mut malformed = original.clone();
        malformed["events"] = container.clone();
        malformed["reminders"] = container;
        sqlx::query("UPDATE event_trash SET rows = $2 WHERE id = $1")
            .bind(&trash)
            .bind(&malformed)
            .execute(&app.db)
            .await
            .expect("malformed saved arrays");
        assert_eq!(upgrades(&mut owner).await.trash_with_unbound_content, 1);
        let report = inventory(&mut owner).await;
        assert_eq!(unbound_trash(&report), (1, 1));
        for kind in ["trashEvents", "trashedReminders"] {
            let count = report
                .counts
                .iter()
                .find(|c| c.kind == kind)
                .expect("unknown retained count");
            assert_eq!(
                (count.total, count.generation_one, count.unclassified),
                (1, 0, 1)
            );
        }
        assert!(
            !report
                .batch
                .iter()
                .any(|r| r.id.starts_with(&format!("{trash}:")))
        );
        ok(owner
            .agent
            .send(Method::PUT, PATH, Some(body(&row)), &HEADERS)
            .await
            .and_then(|r| r.expect_status(409)));
    }
}

#[tokio::test]
async fn live_reminder_reseal_racing_trash_creation_copies_exactly_the_committed_ciphertext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let event = event_with_reminder(&app, &mut owner).await;
    migrate(&app, &owner).await;
    let row = inventory(&mut owner)
        .await
        .batch
        .into_iter()
        .find(|r| r.kind == RetainedContentKind::ReminderTitle)
        .expect("live reminder");
    let mut migrator = owner.agent.clone();
    let mut remover = owner.agent.clone();
    let path = format!("/api/events/{event}");
    let (migration, deletion) = tokio::join!(
        migrator.send(Method::PUT, PATH, Some(replacement(&row)), &HEADERS),
        remover.send(Method::DELETE, &path, None, &HEADERS)
    );
    ok(ok(deletion).expect_status(200));
    let migration = ok(migration);
    assert!([200, 409].contains(&migration.status.as_u16()));
    let saved: Value =
        sqlx::query_scalar("SELECT rows FROM event_trash WHERE user_id = $1 AND event_id = $2")
            .bind(&owner.id)
            .bind(&event)
            .fetch_one(&app.db)
            .await
            .expect("saved reminder");
    assert_eq!(saved["reminders"][0]["id"], row.id);
    let expected = if migration.status.as_u16() == 200 {
        wire(2)
    } else {
        wire(1)
    };
    assert_eq!(saved["reminders"][0]["encrypted_display_title"], expected);
    assert_eq!(saved["reminders"][0]["encrypted_lead"], wire(1));
    let remaining: i64 =
        sqlx::query_scalar("SELECT count(*) FROM event_notification WHERE event_id = $1")
            .bind(&event)
            .fetch_one(&app.db)
            .await
            .expect("no resurrected schedule");
    assert_eq!(remaining, 0);
    ok(owner
        .agent
        .send(Method::PUT, PATH, Some(replacement(&row)), &HEADERS)
        .await
        .and_then(|r| r.expect_status(409)));
}

#[tokio::test]
async fn current_generation_feed_url_cas_supports_binding_without_widening_inventory_or_other_kinds()
 {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = create_calendar(&mut owner, "blue").await.id.0;
    let initial_cal = serde_json::to_string(&current()).expect("current envelope");
    sqlx::query("UPDATE calendar SET encrypted_name = $2 WHERE id = $1")
        .bind(&calendar)
        .bind(&initial_cal)
        .execute(&app.db)
        .await
        .expect("current calendar name");
    let feed_id = hex(16);
    let initial_url = serde_json::to_string(&current()).expect("current feed envelope");
    sqlx::query("INSERT INTO calendar_subscription (id, name, url, encrypted_url, user_id, calendar_id, last_sync_at, created_at, updated_at) VALUES ($1, 'Feed', $2, $3, $4, $5, now(), now(), now())")
        .bind(&feed_id)
        .bind(format!("sealed:{feed_id}"))
        .bind(&initial_url)
        .bind(&owner.id)
        .bind(&calendar)
        .execute(&app.db)
        .await
        .expect("current sealed feed");
    migrate(&app, &owner).await;

    let report = inventory(&mut owner).await;
    assert!(
        !report
            .batch
            .iter()
            .any(|r| r.id == feed_id || r.id == calendar),
        "inventory only batches historical generation-1 envelopes"
    );

    let mut rebound = current();
    rebound["ciphertext"] = json!("rebound-ciphertext");
    let rebound_str = serde_json::to_string(&rebound).expect("rebound envelope");

    // Non-feed kinds remain strictly historical-only (generation 1) on CAS.
    ok(owner
        .agent
        .send(
            Method::PUT,
            PATH,
            Some(json!({
                "kind": RetainedContentKind::CalendarName,
                "id": calendar,
                "encryptionKeyVersion": 1,
                "expectedEncryptedContent": initial_cal,
                "encryptedContent": rebound,
            })),
            &HEADERS,
        )
        .await
        .and_then(|r| r.expect_status(409)));

    let before: Value = sqlx::query_scalar(
        "SELECT to_jsonb(s) - 'encrypted_url' FROM calendar_subscription s WHERE id = $1",
    )
    .bind(&feed_id)
    .fetch_one(&app.db)
    .await
    .expect("feed metadata");

    // A stale expectation (e.g. after a concurrent URL edit) is rejected without clobbering.
    ok(owner
        .agent
        .send(
            Method::PUT,
            PATH,
            Some(json!({
                "kind": RetainedContentKind::SubscriptionUrl,
                "id": feed_id,
                "encryptionKeyVersion": 1,
                "expectedEncryptedContent": format!(" {initial_url}"),
                "encryptedContent": rebound,
            })),
            &HEADERS,
        )
        .await
        .and_then(|r| r.expect_status(409)));

    // Exact generation-2 ciphertext CAS succeeds for subscriptionUrl binding and preserves all other columns.
    ok(owner
        .agent
        .send(
            Method::PUT,
            PATH,
            Some(json!({
                "kind": RetainedContentKind::SubscriptionUrl,
                "id": feed_id,
                "encryptionKeyVersion": 1,
                "expectedEncryptedContent": initial_url,
                "encryptedContent": rebound,
            })),
            &HEADERS,
        )
        .await
        .and_then(|r| r.expect_status(200)));

    let (stored, after): (String, Value) = sqlx::query_as(
        "SELECT encrypted_url, to_jsonb(s) - 'encrypted_url' FROM calendar_subscription s WHERE id = $1",
    )
    .bind(&feed_id)
    .fetch_one(&app.db)
    .await
    .expect("rebound feed");
    assert_eq!(stored, rebound_str);
    assert_eq!(before, after);

    // A raced second binding carrying the old ciphertext fails with 409 and preserves the rebound value.
    ok(owner
        .agent
        .send(
            Method::PUT,
            PATH,
            Some(json!({
                "kind": RetainedContentKind::SubscriptionUrl,
                "id": feed_id,
                "encryptionKeyVersion": 1,
                "expectedEncryptedContent": initial_url,
                "encryptedContent": current(),
            })),
            &HEADERS,
        )
        .await
        .and_then(|r| r.expect_status(409)));
    let preserved: String =
        sqlx::query_scalar("SELECT encrypted_url FROM calendar_subscription WHERE id = $1")
            .bind(&feed_id)
            .fetch_one(&app.db)
            .await
            .expect("preserved feed");
    assert_eq!(preserved, rebound_str);
}
