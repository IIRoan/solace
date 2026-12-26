//! `/api/events` create, read, update, delete, ICS export, bulk actions and sealing, for every role.

use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;
use solace_api_types::categories::{Category, CategoryList};
use solace_api_types::common::OperationWarningCode;
use solace_api_types::events::{
    BulkEventAction, BulkEventRequest, BulkEventResult, Event, EventDeleted, SealEncryptionRequest,
    UpdateEventRequest,
};

use crate::event_fixtures::{
    FUTURE_END, FUTURE_START, StoredContent, calendar_id, create_event, encrypted_event,
    insert_calendar, insert_plaintext_event, insert_staging_calendar, iso_from_now, row_snapshot,
    stored_content, to_json, unbind,
};
use crate::helpers::{
    TestApp, TestUser, count, expect_unauthorized, expect_unknown_field, hex, ok,
};

const COLOR_MESSAGE: &str = "Color must be one of: blue, orange, violet, rose, emerald, red, cyan, lime, amber, indigo, pink, teal or a valid hex color (e.g., #FF0000)";

/// type, minutes, time, local time, zone, enabled, sent, title ciphertext.
type ScheduleRow = (
    String,
    i32,
    String,
    String,
    String,
    bool,
    bool,
    Option<String>,
);

fn issue_paths(error: &Value) -> Vec<String> {
    error["details"]["issues"]
        .as_array()
        .map(|issues| {
            issues
                .iter()
                .map(|issue| issue["path"].as_str().unwrap_or_default().to_owned())
                .collect()
        })
        .unwrap_or_default()
}

#[tokio::test]
async fn anonymous_callers_are_refused() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    let id = "cmanyeventid000000000000";
    for path in [
        "/api/events?start=2099-03-01T00:00:00.000Z&end=2099-03-31T00:00:00.000Z".to_owned(),
        format!("/api/events/{id}"),
        "/api/events/search?q=team".to_owned(),
        "/api/events/search-corpus".to_owned(),
        "/api/events/invitations/by-external-id?externalId=x".to_owned(),
    ] {
        expect_unauthorized(&ok(anon.get(&path).await));
    }
    let create = to_json(&encrypted_event("cal", FUTURE_START, FUTURE_END));
    for (path, body) in [
        ("/api/events".to_owned(), create),
        (
            format!("/api/events/{id}/rsvp"),
            json!({"status": "accepted"}),
        ),
        (
            format!("/api/events/{id}/seal-encryption"),
            json!({"encryptedContent": "x"}),
        ),
        (
            "/api/events/bulk".to_owned(),
            json!({"action": "delete", "eventIds": [id]}),
        ),
        (
            "/api/events/invitations/import-ics".to_owned(),
            json!({"icsContent": "x"}),
        ),
        (
            "/api/events/invitations/decline-ics".to_owned(),
            json!({"icsContent": "x"}),
        ),
    ] {
        expect_unauthorized(&ok(anon.post(&path, body).await));
    }
    expect_unauthorized(&ok(anon
        .put(&format!("/api/events/{id}"), json!({"color": "red"}))
        .await));
    expect_unauthorized(&ok(anon.delete(&format!("/api/events/{id}")).await));

    // The guard answers before a malformed body is validated.
    expect_unauthorized(&ok(anon.post("/api/events", json!({})).await));
}

#[tokio::test]
async fn an_encrypted_event_is_stored_as_ciphertext_only() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.timezone = Some("Europe/Amsterdam".into());
    request.color = Some("blue".into());
    request.all_day = Some(false);
    request.encryption_key_version = Some(2);
    let ciphertext = request.encrypted_content.clone();
    assert!(
        request.blind_index_tokens.is_some(),
        "sent like a shipped binary"
    );

    let created = create_event(&mut owner, &request).await;

    assert_eq!(created.user_id.0, owner.id);
    assert_eq!(created.calendar_id.0, calendar);
    assert_eq!(
        created.calendar.name, "",
        "the calendar name is ciphertext too"
    );
    assert_eq!(created.category, None);
    assert_eq!(
        (
            created.title.as_str(),
            &created.description,
            &created.location
        ),
        ("", &None, &None)
    );
    assert_eq!(
        created.encrypted_content.as_deref(),
        Some(ciphertext.as_str())
    );
    assert_eq!(
        created.blind_index_tokens, None,
        "search tokens are dropped"
    );
    assert_eq!(
        (
            created.encryption_state.as_str(),
            created.encryption_key_version
        ),
        ("encrypted", 2)
    );
    assert_eq!(
        (created.start.0.as_str(), created.end.0.as_str()),
        (FUTURE_START, FUTURE_END)
    );
    assert_eq!(created.timezone, "Europe/Amsterdam");
    assert_eq!(created.color.as_deref(), Some("blue"));
    assert!(!created.all_day && !created.is_private && !created.is_cancelled && !created.is_synced);
    assert_eq!((created.reminder, &created.recurrence), (None, &None));
    let uid = created.external_id.clone().expect("external id");
    assert!(uid.ends_with("@solace-calendar.local"), "{uid}");
    assert_eq!(created.stalwart_uid.as_deref(), Some(uid.as_str()));
    assert_eq!(
        (&created.stalwart_event_id, &created.stalwart_synced_at),
        (&None, &None)
    );
    assert_eq!(created.created_at, created.updated_at);
    for stamp in [&created.created_at, &created.calendar.created_at] {
        let bytes = stamp.0.as_bytes();
        assert!(
            bytes.len() == 24 && bytes[10] == b'T' && bytes[19] == b'.' && bytes[23] == b'Z',
            "toISOString shape: {stamp:?}"
        );
    }
    let participants = created.participants.clone().expect("participants");
    assert_eq!(participants.len(), 1, "the owner becomes the organizer");
    assert_eq!(
        (
            participants[0].email.as_str(),
            participants[0].role.as_str(),
            participants[0].status.as_str()
        ),
        (owner.email.as_str(), "organizer", "accepted")
    );
    assert_eq!(participants[0].display_name, owner.name);
    assert_eq!(
        participants[0].user_id.as_ref().map(|id| id.0.as_str()),
        Some(owner.id.as_str())
    );

    assert_eq!(
        stored_content(&app.db, &created.id.0).await,
        StoredContent {
            title: String::new(),
            description: None,
            location: None,
            encrypted_content: Some(ciphertext),
            blind_index_tokens: None,
            encryption_state: "encrypted".into(),
            encryption_key_version: 2,
        }
    );

    let fetched: Event = ok(owner
        .get(&format!("/api/events/{}", created.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(fetched, created, "a read returns what create returned");
}

#[tokio::test]
async fn the_timezone_falls_back_to_the_settings_then_amsterdam() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Personal").await;
    let request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    assert_eq!(
        create_event(&mut owner, &request).await.timezone,
        "Europe/Amsterdam"
    );

    ok(owner
        .put("/api/settings", json!({"timezone": "America/New_York"}))
        .await
        .expect_status(200));
    assert_eq!(
        create_event(&mut owner, &request).await.timezone,
        "America/New_York"
    );
    let mut explicit = request.clone();
    explicit.timezone = Some("Asia/Tokyo".into());
    assert_eq!(
        create_event(&mut owner, &explicit).await.timezone,
        "Asia/Tokyo"
    );
}

#[tokio::test]
async fn named_and_hex_colors_are_accepted() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    for color in [
        "blue", "orange", "violet", "rose", "emerald", "red", "cyan", "lime", "amber", "indigo",
        "pink", "teal", "#3b82f6", "#FFF",
    ] {
        let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
        request.color = Some(color.into());
        let created = create_event(&mut owner, &request).await;
        assert_eq!(created.color.as_deref(), Some(color));
        let (stored,): (Option<String>,) =
            sqlx::query_as("SELECT color FROM calendar_event WHERE id = $1")
                .bind(&created.id.0)
                .fetch_one(&app.db)
                .await
                .expect("color");
        assert_eq!(stored.as_deref(), Some(color));
    }
    let uncolored = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    assert_eq!(uncolored.color, None, "no color is stored as null");

    let updated: Event = ok(owner
        .put(
            &format!("/api/events/{}", uncolored.id),
            json!({"color": "violet"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(updated.color.as_deref(), Some("violet"));
    let updated: Event = ok(owner
        .put(
            &format!("/api/events/{}", uncolored.id),
            json!({"color": "#10B981"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(updated.color.as_deref(), Some("#10B981"));
}

async fn stored_attributes(app: &TestApp, id: &str) -> (Option<String>, Option<String>) {
    sqlx::query_as("SELECT color, category_id FROM calendar_event WHERE id = $1")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .expect("event attributes")
}

async fn usage_count(user: &mut TestUser, category: &str) -> i64 {
    let list: CategoryList = ok(user
        .get("/api/categories")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    list.categories
        .iter()
        .find(|listed| listed.category.id.0 == category)
        .map_or(0, |listed| listed.usage_count)
}

#[tokio::test]
async fn sealed_colour_and_category_keep_no_plaintext_copy() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let category: Category = ok(owner
        .post(
            "/api/categories",
            json!({"color": "blue", "encryptedName": fake_envelope()}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let category = category.id.0;

    let mut older = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    older.color = Some("red".into());
    older.category_id = Some(category.clone().into());
    let older = create_event(&mut owner, &older).await;
    assert_eq!(
        stored_attributes(&app, &older.id.0).await,
        (Some("red".into()), Some(category.clone())),
        "older apps still store them in plaintext"
    );
    assert_eq!(usage_count(&mut owner, &category).await, 1);

    let mut sealed = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    sealed.color = Some("red".into());
    sealed.category_id = Some("not-a-category".to_owned().into());
    sealed.attributes_encrypted = Some(true);
    let sealed = create_event(&mut owner, &sealed).await;
    assert_eq!((&sealed.color, &sealed.category_id), (&None, &None));
    assert_eq!(stored_attributes(&app, &sealed.id.0).await, (None, None));

    let path = format!("/api/events/{}", older.id);
    ok(owner
        .put(&path, json!({"attributesEncrypted": true}))
        .await
        .expect_status(200));
    assert_eq!(
        stored_attributes(&app, &older.id.0).await,
        (Some("red".into()), Some(category.clone())),
        "without new ciphertext the plaintext copies are all there is"
    );
    let resealed: Event = ok(owner
        .put(
            &path,
            json!({"attributesEncrypted": true, "encryptedContent": fake_envelope(), "color": "blue", "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!((&resealed.color, &resealed.category_id), (&None, &None));
    assert_eq!(stored_attributes(&app, &older.id.0).await, (None, None));
    assert_eq!(usage_count(&mut owner, &category).await, 0);
}

#[tokio::test]
async fn invalid_colors_are_rejected_listing_every_allowed_color() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let existing = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    for color in ["chartreuse", "BLUE", "rgb(0,0,0)", "#GGGGGG", "#12345", ""] {
        let mut request = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        request["color"] = json!(color);
        let error = ok(owner.post("/api/events", request).await.expect_error(
            400,
            "Validation Error",
            COLOR_MESSAGE,
        ));
        assert_eq!(issue_paths(&error), ["color"], "{color}");

        let error = ok(owner
            .put(
                &format!("/api/events/{}", existing.id),
                json!({"color": color}),
            )
            .await
            .expect_error(400, "Validation Error", COLOR_MESSAGE));
        assert_eq!(issue_paths(&error), ["color"], "{color}");
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        1
    );
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &existing.id.0)
            .await
            .expect("row")["color"],
        Value::Null
    );
}

#[tokio::test]
async fn plaintext_content_beside_ciphertext_is_rejected() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let existing = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let before = row_snapshot(&app.db, "calendar_event", &existing.id.0).await;
    // Blank values are refused as well: the keys no longer exist.
    for (key, value) in [
        ("title", "Secret title"),
        ("description", "Secret notes"),
        ("location", "Secret place"),
        ("title", ""),
        ("description", "   "),
    ] {
        let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        body[key] = json!(value);
        expect_unknown_field(&owner.post("/api/events", body).await, key);

        let update =
            json!({key: value, "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2});
        expect_unknown_field(
            &owner
                .put(&format!("/api/events/{}", existing.id), update)
                .await,
            key,
        );
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        1
    );
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &existing.id.0).await,
        before
    );
}
#[tokio::test]
async fn invitation_content_needs_ciphertext_and_participants() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let message = "Invitation content is only accepted with encrypted content and participants.";

    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["invitationContent"] = json!({"invitees": ["guest@example.com"], "title": "Planning"});
    let error =
        ok(owner
            .post("/api/events", body)
            .await
            .expect_error(400, "Validation Error", message));
    assert_eq!(issue_paths(&error), ["invitationContent"]);

    let body = json!({
        "id": hex(16), "start": FUTURE_START, "end": FUTURE_END, "calendarId": calendar,
        "participants": [{"email": "guest@example.com"}],
        "invitationContent": {"invitees": ["guest@example.com"], "title": "Planning"},
    });
    let error =
        ok(owner
            .post("/api/events", body)
            .await
            .expect_error(400, "Validation Error", "Required"));
    assert_eq!(issue_paths(&error), ["encryptedContent"]);

    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["participants"] = json!([{"email": "guest@example.com"}]);
    body["invitationContent"] = json!({"title": "Planning"});
    let error =
        ok(owner
            .post("/api/events", body)
            .await
            .expect_error(400, "Validation Error", "Required"));
    assert_eq!(issue_paths(&error), ["invitationContent.invitees"]);

    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["participants"] = json!([{"email": "guest@example.com"}]);
    body["invitationContent"] = json!({"invitees": ["guest@example.com"], "title": ""});
    let error = ok(owner.post("/api/events", body).await.expect_error(
        400,
        "Validation Error",
        "String must contain at least 1 character(s)",
    ));
    assert_eq!(issue_paths(&error), ["invitationContent.title"]);
    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["participants"] = json!([{"email": "guest@example.com"}]);
    body["invitationContent"] =
        json!({"invitees": ["guest@example.com"], "title": "Planning", "notes": "x"});
    expect_unknown_field(&owner.post("/api/events", body).await, "notes");
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn client_controlled_encryption_state_is_rejected() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["encryptionState"] = json!("plaintext");
    expect_unknown_field(&owner.post("/api/events", body).await, "encryptionState");

    let existing = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    expect_unknown_field(
        &owner
            .put(
                &format!("/api/events/{}", existing.id),
                json!({"encryptionState": "plaintext"}),
            )
            .await,
        "encryptionState",
    );
    assert_eq!(
        stored_content(&app.db, &existing.id.0)
            .await
            .encryption_state,
        "encrypted"
    );
}

#[tokio::test]
async fn forged_owner_ids_are_rejected() {
    let app = TestApp::spawn().await;
    let mut victim = app.user().await;
    let mut attacker = app.user().await;
    let calendar = calendar_id(&mut attacker, "Work").await;
    let own = create_event(
        &mut attacker,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let victim_id = victim.id.clone();

    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["userId"] = json!(victim_id);
    expect_unknown_field(&attacker.post("/api/events", body).await, "userId");
    expect_unknown_field(
        &attacker
            .put(
                &format!("/api/events/{}", own.id),
                json!({"userId": victim_id}),
            )
            .await,
        "userId",
    );
    for path in [
        format!(
            "/api/events?start=2099-03-01T00:00:00.000Z&end=2099-03-31T00:00:00.000Z&userId={victim_id}"
        ),
        format!("/api/events/search?q=team&userId={victim_id}"),
        format!("/api/events/search-corpus?userId={victim_id}"),
        format!("/api/events/invitations/by-external-id?externalId=x&userId={victim_id}"),
    ] {
        expect_unknown_field(&attacker.get(&path).await, "userId");
    }
    for (path, body) in [
        (
            "/api/events/bulk".to_owned(),
            json!({"action": "delete", "eventIds": [own.id], "userId": victim_id}),
        ),
        (
            format!("/api/events/{}/rsvp", own.id),
            json!({"status": "accepted", "userId": victim_id}),
        ),
        (
            format!("/api/events/{}/seal-encryption", own.id),
            json!({"encryptedContent": "x", "userId": victim_id}),
        ),
        (
            "/api/events/invitations/import-ics".to_owned(),
            json!({"icsContent": "x", "userId": victim_id}),
        ),
        (
            "/api/events/invitations/decline-ics".to_owned(),
            json!({"icsContent": "x", "userId": victim_id}),
        ),
    ] {
        expect_unknown_field(&attacker.post(&path, body).await, "userId");
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &victim.id
        )
        .await,
        0
    );
    ok(victim
        .get(&format!("/api/events/{}", own.id))
        .await
        .expect_event_not_found());
}

#[tokio::test]
async fn object_shaped_fields_are_rejected() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let existing = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["calendarId"] = json!({"$ne": calendar});
    let error = ok(owner.post("/api/events", body).await.expect_error(
        400,
        "Validation Error",
        "Expected string, received object",
    ));
    assert_eq!(issue_paths(&error), ["calendarId"]);

    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["participants"] = json!([{"email": {"$ne": owner.email}, "role": "attendee"}]);
    let error = ok(owner.post("/api/events", body).await.expect_error(
        400,
        "Validation Error",
        "Expected string, received object",
    ));
    assert_eq!(issue_paths(&error), ["participants.0.email"]);

    let error = ok(owner
        .put(
            &format!("/api/events/{}", existing.id),
            json!({"participants": [{"email": {"$ne": ""}}]}),
        )
        .await
        .expect_error(400, "Validation Error", "Expected string, received object"));
    assert_eq!(issue_paths(&error), ["participants.0.email"]);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_participant WHERE event_id = $1",
            &existing.id.0
        )
        .await,
        1,
        "the organizer row is untouched"
    );
}

#[tokio::test]
async fn participant_addresses_are_validated() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let reserved = "Cannot invite system or administrative email addresses";
    let cases = [
        (
            json!({"email": "not-an-email"}),
            "Invalid",
            "participants.0.email",
        ),
        (json!({"email": "a@b"}), "Invalid", "participants.0.email"),
        (json!({"email": "x@y.z"}), "Invalid", "participants.0.email"),
        (
            json!({"email": "admin@solace.onl"}),
            reserved,
            "participants.0.email",
        ),
        (
            json!({"email": "noreply@example.com"}),
            reserved,
            "participants.0.email",
        ),
        (
            json!({"email": "postmaster@example.com"}),
            reserved,
            "participants.0.email",
        ),
        (
            json!({"email": "root@example.com"}),
            reserved,
            "participants.0.email",
        ),
        (
            json!({"email": "guest@example.com", "role": "owner"}),
            "Invalid enum value. Expected 'organizer' | 'attendee', received 'owner'",
            "participants.0.role",
        ),
        (
            json!({"email": "guest@example.com", "status": "maybe"}),
            "Invalid enum value. Expected 'pending' | 'accepted' | 'declined' | 'tentative', received 'maybe'",
            "participants.0.status",
        ),
        (
            json!({"email": "guest@example.com", "displayName": "x".repeat(121)}),
            "String must contain at most 120 character(s)",
            "participants.0.displayName",
        ),
    ];
    for (participant, message, path) in cases {
        let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        body["participants"] = json!([participant]);
        let error = ok(owner.post("/api/events", body).await.expect_error(
            400,
            "Validation Error",
            message,
        ));
        assert_eq!(issue_paths(&error), [path], "{participant}");
    }
    let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    body["participants"] = json!([{"email": "guest@example.com", "userId": owner.id}]);
    expect_unknown_field(&owner.post("/api/events", body).await, "userId");
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn field_shapes_are_validated_with_the_zod_message() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let cases = [
        (
            json!({"timezone": "Mars/Base"}),
            "Invalid timezone identifier",
            "timezone",
        ),
        (
            json!({"timezone": ""}),
            "Invalid timezone identifier",
            "timezone",
        ),
        (
            json!({"reminder": 43201}),
            "Number must be less than or equal to 43200",
            "reminder",
        ),
        (
            json!({"reminder": -1}),
            "Number must be greater than or equal to 0",
            "reminder",
        ),
        (
            json!({"reminder": 1.5}),
            "Expected integer, received float",
            "reminder",
        ),
        (json!({"reminder": "15"}), "Invalid input", "reminder"),
        (
            json!({"start": null}),
            "Expected string, received null",
            "start",
        ),
        (
            json!({"allDay": "yes"}),
            "Expected boolean, received string",
            "allDay",
        ),
        (
            json!({"blindIndexTokens": "tok"}),
            "Expected array, received string",
            "blindIndexTokens",
        ),
        (
            json!({"encryptionKeyVersion": 0}),
            "Number must be greater than or equal to 1",
            "encryptionKeyVersion",
        ),
        (
            json!({"recurrence": {"frequency": "daily"}}),
            "Expected string, received object",
            "recurrence",
        ),
    ];
    for (patch, message, path) in cases {
        let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        for (key, value) in patch.as_object().expect("object") {
            body[key] = value.clone();
        }
        let error = ok(owner.post("/api/events", body).await.expect_error(
            400,
            "Validation Error",
            message,
        ));
        assert_eq!(issue_paths(&error), [path], "{patch}");
    }
    let error = ok(owner
        .post(
            "/api/events",
            json!({"id": hex(16), "end": FUTURE_END, "calendarId": calendar, "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_error(400, "Validation Error", "Required"));
    assert_eq!(issue_paths(&error), ["start"]);

    let cases = [
        (json!({}), "Required", "encryptedContent"),
        (
            json!({"encryptedContent": 7}),
            "Expected string, received number",
            "encryptedContent",
        ),
        (
            json!({"encryptedContent": null}),
            "Expected string, received null",
            "encryptedContent",
        ),
    ];
    for (fields, message, path) in cases {
        let mut body = json!({"id": hex(16), "start": FUTURE_START, "end": FUTURE_END, "calendarId": calendar});
        for (key, value) in fields.as_object().expect("object") {
            body[key] = value.clone();
        }
        let error = ok(owner.post("/api/events", body).await.expect_error(
            400,
            "Validation Error",
            message,
        ));
        assert_eq!(issue_paths(&error), [path], "{path}");
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn service_rules_reject_inconsistent_events() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let foreign_calendar = calendar_id(&mut other, "Work").await;
    let feed = insert_calendar(&app, &owner.id, "subscribed", false).await;
    let sync_only = insert_calendar(&app, &owner.id, "owned", true).await;
    let read_only = "Cannot create events in a read-only calendar. This calendar is managed by a subscription or public feed.";
    let cases = [
        (
            json!({"end": "2099-03-02T08:00:00.000Z"}),
            "End time must be after start time",
            "end",
        ),
        (
            json!({"end": FUTURE_START}),
            "End time must be after start time",
            "end",
        ),
        (
            json!({"start": "nonsense"}),
            "Invalid start date format. Use ISO 8601 format",
            "start",
        ),
        (
            json!({"end": "nonsense"}),
            "Invalid end date format. Use ISO 8601 format",
            "end",
        ),
        (
            json!({"recurrence": "not json"}),
            "Invalid recurrence rule format",
            "recurrence",
        ),
        (
            json!({"recurrence": r#"{"frequency":"weekly","interval":1,"count":2,"until":"2099-04-01"}"#}),
            "Invalid recurrence rule format",
            "recurrence",
        ),
        (
            json!({"recurrence": r#"{"frequency":"hourly","interval":1}"#}),
            "Invalid recurrence rule format",
            "recurrence",
        ),
        (
            json!({"recurrence": r#"{"frequency":"daily","interval":1,"byMonth":[1]}"#}),
            "Invalid recurrence rule format",
            "recurrence",
        ),
        (
            json!({"categoryId": "nope"}),
            "Invalid category or category does not belong to user",
            "categoryId",
        ),
        (
            json!({"calendarId": foreign_calendar}),
            "Invalid calendar or calendar does not belong to user",
            "calendarId",
        ),
        (
            json!({"calendarId": ""}),
            "Calendar ID is required",
            "calendarId",
        ),
        (json!({"calendarId": feed}), read_only, "calendarId"),
        (json!({"calendarId": sync_only}), read_only, "calendarId"),
    ];
    for (patch, message, field) in cases {
        let mut body = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        for (key, value) in patch.as_object().expect("object") {
            body[key] = value.clone();
        }
        let error = ok(owner.post("/api/events", body).await.expect_error(
            400,
            "Validation Error",
            message,
        ));
        assert_eq!(error["details"], json!({"field": field}), "{patch}");
    }
    let error = ok(owner
        .post(
            "/api/events",
            json!({"id": hex(16), "start": FUTURE_START, "end": FUTURE_END, "calendarId": calendar, "title": "Plain"}),
        )
        .await
        .expect_error(400, "Validation Error", "Required"));
    assert_eq!(issue_paths(&error), ["encryptedContent", "root"]);
    let mut blank = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    blank["encryptedContent"] = json!("   ");
    let error = ok(owner.post("/api/events", blank).await.expect_error(
        400,
        "Validation Error",
        "Event encryption requires an active encryption session.",
    ));
    assert_eq!(error["details"], json!({"field": "encryptedContent"}));
    for user_id in [&owner.id, &other.id] {
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE user_id = $1",
                user_id
            )
            .await,
            0
        );
    }
}

#[tokio::test]
async fn a_reminder_on_create_schedules_an_email_notification() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(15));
    request.timezone = Some("Europe/Amsterdam".into());
    let created = create_event(&mut owner, &request).await;
    assert_eq!(created.reminder, Some(15));
    assert_eq!(
        stored_content(&app.db, &created.id.0)
            .await
            .encryption_state,
        "encrypted",
        "reminders do not need plaintext"
    );

    let rows: Vec<ScheduleRow> = sqlx::query_as(
        "SELECT notification_type, minutes_before, to_char(notification_time, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), \
         notification_date_local, notification_timezone, is_enabled, is_sent, encrypted_display_title \
         FROM event_notification WHERE event_id = $1",
    )
    .bind(&created.id.0)
    .fetch_all(&app.db)
    .await
    .expect("notifications");
    assert_eq!(
        rows,
        [(
            "email".to_owned(),
            15,
            "2099-03-02T08:45:00.000Z".to_owned(),
            "2099-03-02T09:45:00".to_owned(),
            "Europe/Amsterdam".to_owned(),
            true,
            false,
            None
        )]
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM notification_job WHERE user_id = $1",
            &owner.id
        )
        .await,
        0,
        "the worker, not the API, turns schedules into outbox jobs"
    );

    let past_start = iso_from_now(&app.db, -3600).await;
    let past_end = iso_from_now(&app.db, -1800).await;
    let mut past = encrypted_event(&calendar, &past_start, &past_end);
    past.reminder = Some(Some(15));
    let past = create_event(&mut owner, &past).await;
    assert_eq!(past.reminder, Some(15));
    let mut zero = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    zero.reminder = Some(Some(0));
    let zero = create_event(&mut owner, &zero).await;
    for event in [&past, &zero] {
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM event_notification WHERE event_id = $1",
                &event.id.0
            )
            .await,
            0
        );
    }

    ok(owner
        .put(
            "/api/settings",
            json!({"emailNotifications": false, "pushNotifications": false}),
        )
        .await
        .expect_status(200));
    let quiet = create_event(&mut owner, &request).await;
    assert_eq!(quiet.reminder, Some(15));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &quiet.id.0
        )
        .await,
        0,
        "no schedule when both channels are off"
    );
    ok(owner
        .put("/api/settings", json!({"pushNotifications": true}))
        .await
        .expect_status(200));
    let pushed = create_event(&mut owner, &request).await;
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &pushed.id.0
        )
        .await,
        1,
        "either channel is enough"
    );
}

#[tokio::test]
async fn an_overdue_reminder_on_an_upcoming_event_fires_on_the_next_minute() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let start = iso_from_now(&app.db, 2 * 3600).await;
    let end = iso_from_now(&app.db, 3 * 3600).await;
    let mut request = encrypted_event(&calendar, &start, &end);
    request.reminder = Some(Some(1440));
    let created = create_event(&mut owner, &request).await;

    assert_eq!(created.reminder, Some(1440));
    assert_eq!(created.warnings, None);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &created.id.0,
        )
        .await,
        1
    );
    assert_eq!(
        overdue_schedule_shape(&app, &created.id.0).await,
        (true, true, true, true),
        "after created_at, on a minute, within a minute, before the start"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1",
            &created.id.0
        )
        .await,
        1,
        "the event itself is saved"
    );
}

/// Whether an event's one schedule is after its row's `created_at`, minute-aligned, at most a minute later, and before the event.
pub async fn overdue_schedule_shape(app: &TestApp, event_id: &str) -> (bool, bool, bool, bool) {
    sqlx::query_as(
        "SELECT en.notification_time > en.created_at, \
                date_trunc('minute', en.notification_time) = en.notification_time, \
                en.notification_time <= en.created_at + interval '1 minute', \
                en.notification_time < ce.start \
         FROM event_notification en JOIN calendar_event ce ON ce.id = en.event_id WHERE en.event_id = $1",
    )
    .bind(event_id)
    .fetch_one(&app.db)
    .await
    .expect("schedule")
}

#[tokio::test]
async fn other_users_cannot_read_change_or_delete_an_event() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let other_calendar = calendar_id(&mut other, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(10));
    let event = create_event(&mut owner, &request).await;
    let before = row_snapshot(&app.db, "calendar_event", &event.id.0).await;
    let path = format!("/api/events/{}", event.id);

    for response in [
        other.get(&path).await,
        other
            .put(
                &path,
                json!({"encryptedContent": fake_envelope(), "calendarId": other_calendar, "encryptionKeyVersion": 2}),
            )
            .await,
        other.delete(&path).await,
        other
            .post(
                &format!("{path}/seal-encryption"),
                json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
            )
            .await,
        other
            .post(&format!("{path}/rsvp"), json!({"status": "accepted"}))
            .await,
    ] {
        let body = ok(response.expect_event_not_found());
        assert!(body.get("details").is_none(), "{body}");
    }
    for action in [
        BulkEventAction::Delete,
        BulkEventAction::Duplicate,
        BulkEventAction::Move,
    ] {
        let error = ok(other
            .post(
                "/api/events/bulk",
                to_json(&BulkEventRequest {
                    action,
                    event_ids: vec![event.id.clone()],
                    target_calendar_id: Some(other_calendar.clone().into()),
                }),
            )
            .await
            .expect_error(
                400,
                "Validation Error",
                "Some events not found or access denied",
            ));
        assert_eq!(error["details"], json!({"field": "eventIds"}));
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event.id.0).await,
        before
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &event.id.0
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &other.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn recurring_instance_ids_resolve_to_their_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":3}"#.into());
    let series = create_event(&mut owner, &request).await;
    let instance = format!("{}_2099-03-09T09:00:00.000Z", series.id);

    let fetched: Event = ok(owner
        .get(&format!("/api/events/{instance}"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        fetched.id, series.id,
        "a read of an instance returns the series"
    );

    let updated: Event = ok(owner
        .put(&format!("/api/events/{instance}"), json!({"color": "teal"}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (updated.id.clone(), updated.color.as_deref()),
        (series.id.clone(), Some("teal"))
    );

    let suffixed: Event = ok(owner
        .get(&format!("/api/events/{}_garbage", series.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        suffixed.id, series.id,
        "any suffix after an underscore falls back to the prefix"
    );

    let deleted: EventDeleted = ok(owner
        .delete(&format!("/api/events/{instance}"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        EventDeleted {
            success: true,
            message: "Event deleted successfully".into(),
            deleted_event_id: series.id.clone(),
            trash_id: deleted.trash_id.clone(),
        },
        "deleting an instance id deletes the whole series"
    );
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        None
    );

    ok(owner
        .get(&format!("/api/events/{}_garbage", series.id))
        .await
        .expect_event_not_found());
}

#[tokio::test]
async fn protected_fields_need_new_ciphertext_on_update() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let before = row_snapshot(&app.db, "calendar_event", &event.id.0).await;
    for (key, value) in [
        ("title", json!("Plain")),
        ("description", json!("")),
        ("location", json!("Room")),
        ("title", Value::Null),
    ] {
        expect_unknown_field(
            &owner
                .put(&format!("/api/events/{}", event.id), json!({key: value}))
                .await,
            key,
        );
    }
    let error = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"encryptedContent": ""}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Event encryption requires an active encryption session.",
        ));
    assert_eq!(error["details"], json!({"field": "encryptedContent"}));
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event.id.0).await,
        before
    );

    // A staged invitation copy is plaintext and takes no edit until it is sealed.
    let staging = insert_staging_calendar(&app, &owner.id).await;
    let staged =
        insert_plaintext_event(&app, &owner.id, &staging, "Plain", FUTURE_START, FUTURE_END).await;
    let staged_before = row_snapshot(&app.db, "calendar_event", &staged).await;
    let error = ok(owner
        .put(&format!("/api/events/{staged}"), json!({"color": "red"}))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Event encryption requires an active encryption session.",
        ));
    assert_eq!(error["details"], json!({"field": "encryptedContent"}));
    for action in ["move", "duplicate"] {
        let error = ok(owner
            .post(
                "/api/events/bulk",
                json!({"action": action, "eventIds": [staged], "targetCalendarId": calendar}),
            )
            .await
            .expect_error(
                400,
                "Validation Error",
                "Event encryption requires an active encryption session.",
            ));
        assert_eq!(
            error["details"],
            json!({"field": "encryptedContent"}),
            "{action}"
        );
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
            &calendar
        )
        .await,
        1,
        "no plaintext copy reaches the owned calendar"
    );
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &staged).await,
        staged_before
    );
}
#[tokio::test]
async fn an_update_stores_new_ciphertext_and_schedule() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let family = calendar_id(&mut owner, "Family").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    sqlx::query("UPDATE calendar_event SET blind_index_tokens = '[\"old\"]' WHERE id = $1")
        .bind(&event.id.0)
        .execute(&app.db)
        .await
        .expect("seed tokens an older server stored");
    let ciphertext = fake_envelope();
    let update = UpdateEventRequest {
        encrypted_content: Some(ciphertext.clone()),
        blind_index_tokens: Some(vec!["fresh-token".into()]),
        encryption_key_version: Some(3),
        start: Some("2099-03-03T09:00:00.000Z".into()),
        end: Some("2099-03-03T11:30:00.000Z".into()),
        all_day: Some(true),
        timezone: Some("Europe/Berlin".into()),
        calendar_id: Some(family.clone().into()),
        recurrence: Some(Some(r#"{"frequency":"daily","interval":2}"#.into())),
        ..UpdateEventRequest::default()
    };
    let updated: Event = ok(owner
        .put(&format!("/api/events/{}", event.id), to_json(&update))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        updated.encrypted_content.as_deref(),
        Some(ciphertext.as_str())
    );
    assert_eq!(
        updated.blind_index_tokens, None,
        "new ciphertext clears stored tokens and stores none"
    );
    assert_eq!(updated.encryption_key_version, 3);
    assert_eq!(
        (updated.start.0.as_str(), updated.end.0.as_str()),
        ("2099-03-03T09:00:00.000Z", "2099-03-03T11:30:00.000Z")
    );
    assert!(updated.all_day);
    assert_eq!(updated.timezone, "Europe/Berlin");
    assert_eq!(
        (
            updated.calendar_id.0.as_str(),
            updated.calendar.id.0.as_str()
        ),
        (family.as_str(), family.as_str())
    );
    assert_eq!(
        updated.recurrence.as_deref(),
        Some(r#"{"frequency":"daily","interval":2,"timezone":"Europe/Berlin"}"#)
    );
    assert!(updated.updated_at > event.updated_at);
    assert_eq!(updated.created_at, event.created_at);
    assert_eq!(
        updated.participants.as_ref().map(Vec::len),
        Some(1),
        "the organizer stays"
    );
    assert_eq!(
        stored_content(&app.db, &event.id.0).await,
        StoredContent {
            title: String::new(),
            description: None,
            location: None,
            encrypted_content: Some(ciphertext),
            blind_index_tokens: None,
            encryption_state: "encrypted".into(),
            encryption_key_version: 3,
        }
    );

    let cleared: Event = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"recurrence": null, "categoryId": ""}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!((cleared.recurrence, cleared.category_id), (None, None));
}

#[tokio::test]
async fn update_rules_mirror_create() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let foreign = calendar_id(&mut other, "Work").await;
    let feed = insert_calendar(&app, &owner.id, "subscribed", false).await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let before = row_snapshot(&app.db, "calendar_event", &event.id.0).await;
    let cases = [
        (
            json!({"start": "2099-03-02T11:00:00.000Z"}),
            "End time must be after start time",
            "end",
        ),
        (
            json!({"start": "nope"}),
            "Invalid start date format. Use ISO 8601 format",
            "start",
        ),
        (
            json!({"end": "nope"}),
            "Invalid end date format. Use ISO 8601 format",
            "end",
        ),
        (
            json!({"calendarId": foreign}),
            "Invalid calendar or calendar does not belong to user",
            "calendarId",
        ),
        (
            json!({"calendarId": feed}),
            "Cannot move events to a read-only calendar.",
            "calendarId",
        ),
        (
            json!({"categoryId": "nope"}),
            "Invalid category or category does not belong to user",
            "categoryId",
        ),
        (
            json!({"recurrence": "bad"}),
            "Invalid recurrence rule format",
            "recurrence",
        ),
    ];
    for (body, message, field) in cases {
        let error = ok(owner
            .put(&format!("/api/events/{}", event.id), body.clone())
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(error["details"], json!({"field": field}), "{body}");
    }
    let error = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"reminder": 43201}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Number must be less than or equal to 43200",
        ));
    assert_eq!(issue_paths(&error), ["reminder"]);
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event.id.0).await,
        before
    );
}

#[tokio::test]
async fn updates_reschedule_reminders_and_keep_the_title_ciphertext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(15));
    request.timezone = Some("UTC".into());
    let event = create_event(&mut owner, &request).await;
    let title = format!("v1.{}.{}", "A".repeat(16), "B".repeat(40));
    ok(owner
        .put(
            &format!("/api/notifications/event/{}", event.id),
            json!({
                "notifications": [
                    {"notificationType": "email", "minutesBefore": 15, "isEnabled": true},
                    {"notificationType": "browser", "minutesBefore": 5, "isEnabled": true},
                ],
                "encryptedDisplayTitle": title,
            }),
        )
        .await
        .expect_status(200));

    ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"start": "2099-03-05T09:00:00.000Z", "end": "2099-03-05T10:00:00.000Z"}),
        )
        .await
        .expect_status(200));
    let rows: Vec<(String, i32, String, Option<String>)> = sqlx::query_as(
        "SELECT notification_type, minutes_before, notification_date_local, encrypted_display_title \
         FROM event_notification WHERE event_id = $1 ORDER BY notification_type",
    )
    .bind(&event.id.0)
    .fetch_all(&app.db)
    .await
    .expect("notifications");
    assert_eq!(
        rows,
        [
            (
                "browser".to_owned(),
                5,
                "2099-03-05T08:55:00".to_owned(),
                Some(title.clone())
            ),
            (
                "email".to_owned(),
                15,
                "2099-03-05T08:45:00".to_owned(),
                Some(title.clone())
            ),
        ],
        "a time change moves every schedule"
    );

    let updated: Event = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"reminder": 60}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(updated.reminder, Some(60));
    let rows: Vec<(String, i32, Option<String>)> = sqlx::query_as(
        "SELECT notification_type, minutes_before, encrypted_display_title FROM event_notification WHERE event_id = $1",
    )
    .bind(&event.id.0)
    .fetch_all(&app.db)
    .await
    .expect("notifications");
    assert_eq!(
        rows,
        [("email".to_owned(), 60, Some(title))],
        "a reminder change replaces the schedules with one email reminder"
    );

    let cleared: Event = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"reminder": null}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(cleared.reminder, None);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &event.id.0
        )
        .await,
        0
    );
}

#[tokio::test]
async fn deleting_an_event_removes_its_reminders_and_logs() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(30));
    let event = create_event(&mut owner, &request).await;
    sqlx::query(
        "INSERT INTO notification_log (id, event_id, user_id, notification_type, minutes_before, sent_at, created_at) \
         VALUES ($1, $2, $3, 'email', 30, now(), now())",
    )
    .bind(format!("suitelog{}", hex(8)))
    .bind(&event.id.0)
    .bind(&owner.id)
    .execute(&app.db)
    .await
    .expect("insert log");

    let deleted: EventDeleted = ok(owner
        .delete(&format!("/api/events/{}", event.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        EventDeleted {
            success: true,
            message: "Event deleted successfully".into(),
            deleted_event_id: event.id.clone(),
            trash_id: deleted.trash_id.clone(),
        }
    );
    for table in [
        "event_notification",
        "notification_log",
        "event_participant",
    ] {
        assert_eq!(
            count(
                &app.db,
                &format!("SELECT count(*) FROM {table} WHERE event_id = $1"),
                &event.id.0
            )
            .await,
            0,
            "{table}"
        );
    }
    ok(owner
        .delete(&format!("/api/events/{}", event.id))
        .await
        .expect_event_not_found());
    ok(owner
        .get(&format!("/api/events/{}", event.id))
        .await
        .expect_event_not_found());
}

#[tokio::test]
async fn synced_events_are_read_only() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let feed = insert_calendar(&app, &owner.id, "subscribed", true).await;
    let event =
        insert_plaintext_event(&app, &owner.id, &feed, "Holiday", FUTURE_START, FUTURE_END).await;
    sqlx::query("UPDATE calendar_event SET is_synced = true WHERE id = $1")
        .bind(&event)
        .execute(&app.db)
        .await
        .expect("mark synced");
    let before = row_snapshot(&app.db, "calendar_event", &event).await;
    ok(owner
        .put(&format!("/api/events/{event}"), json!({"color": "red"}))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot edit synced events. Synced events are read-only.",
        ));
    ok(owner
        .delete(&format!("/api/events/{event}"))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot delete synced events. Synced events are read-only.",
        ));
    ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot seal encryption for synced subscription events.",
        ));
    ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [event]}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot modify synced events. Synced events are read-only (1 selected).",
        ));
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event).await,
        before
    );
}

#[tokio::test]
async fn bulk_move_and_duplicate_refuse_a_read_only_target() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let feed = calendar_id(&mut owner, "Family").await;
    sqlx::query("UPDATE calendar SET is_sync_only = true WHERE id = $1")
        .bind(&feed)
        .execute(&app.db)
        .await
        .expect("make the feed calendar sync-only");
    let event = create_event(
        &mut owner,
        &encrypted_event(&work, FUTURE_START, FUTURE_END),
    )
    .await;
    for (action, message) in [
        ("move", "Cannot move events to a read-only calendar."),
        ("duplicate", "Cannot copy events to a read-only calendar."),
    ] {
        let error = ok(owner
            .post(
                "/api/events/bulk",
                json!({"action": action, "eventIds": [event.id], "targetCalendarId": feed}),
            )
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(error["details"], json!({"field": "targetCalendarId"}));
    }
    let stored = count(
        &app.db,
        "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
        &feed,
    )
    .await;
    assert_eq!(stored, 0, "nothing landed in the feed calendar");
}

#[tokio::test]
async fn bulk_move_checks_the_target_calendar() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let family = calendar_id(&mut owner, "Family").await;
    let foreign = calendar_id(&mut other, "Work").await;
    let first = create_event(
        &mut owner,
        &encrypted_event(&work, FUTURE_START, FUTURE_END),
    )
    .await;
    let second = create_event(
        &mut owner,
        &encrypted_event(&work, FUTURE_START, FUTURE_END),
    )
    .await;
    let ids = vec![first.id.clone(), second.id.clone()];

    let error = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "move", "eventIds": ids}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Target calendar ID is required for move operation",
        ));
    assert_eq!(error["details"], json!({"field": "targetCalendarId"}));
    let error = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "move", "eventIds": ids, "targetCalendarId": foreign}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Target calendar not found or access denied",
        ));
    assert_eq!(error["details"], json!({"field": "targetCalendarId"}));

    let moved: BulkEventResult = ok(owner
        .post(
            "/api/events/bulk",
            to_json(&BulkEventRequest {
                action: BulkEventAction::Move,
                event_ids: ids.clone(),
                target_calendar_id: Some(family.clone().into()),
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        moved,
        BulkEventResult {
            success: true,
            message: "Successfully moved 2 events".into(),
            events_processed: 2,
            action: BulkEventAction::Move,
            created_events: None,
        }
    );
    assert_eq!(
        count(
            &app.db,
            &format!(
                "SELECT count(*) FROM calendar_event WHERE calendar_id = $1 AND id IN ('{}', '{}')",
                first.id, second.id
            ),
            &family
        )
        .await,
        2
    );
}

#[tokio::test]
async fn bulk_validation_uses_the_zod_messages() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let cases = [
        (
            json!({"action": "nuke", "eventIds": ["x"]}),
            "Invalid enum value. Expected 'move' | 'delete' | 'duplicate', received 'nuke'",
            "action",
        ),
        (
            json!({"action": "delete", "eventIds": []}),
            "Array must contain at least 1 element(s)",
            "eventIds",
        ),
        (
            json!({"action": "delete", "eventIds": "x"}),
            "Expected array, received string",
            "eventIds",
        ),
        (json!({"action": "delete"}), "Required", "eventIds"),
    ];
    for (body, message, path) in cases {
        let error = ok(owner
            .post("/api/events/bulk", body.clone())
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(issue_paths(&error), [path], "{body}");
    }
    let error = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": ["missing"]}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Some events not found or access denied",
        ));
    assert_eq!(error["details"], json!({"field": "eventIds"}));
}

#[tokio::test]
async fn bulk_duplicate_refuses_another_users_calendar() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let foreign = calendar_id(&mut other, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&work, FUTURE_START, FUTURE_END),
    )
    .await;
    let error = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "duplicate", "eventIds": [event.id], "targetCalendarId": foreign}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Target calendar not found or access denied",
        ));
    assert_eq!(error["details"], json!({"field": "targetCalendarId"}));
    let stored = count(
        &app.db,
        "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
        &foreign,
    )
    .await;
    assert_eq!(stored, 0);
}

#[tokio::test]
async fn bulk_delete_removes_events_and_their_reminders() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(5));
    let first = create_event(&mut owner, &request).await;
    let second = create_event(&mut owner, &request).await;
    let kept = create_event(&mut owner, &request).await;
    let result: BulkEventResult = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [first.id, second.id]}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        result,
        BulkEventResult {
            success: true,
            message: "Successfully deleted 2 events".into(),
            events_processed: 2,
            action: BulkEventAction::Delete,
            created_events: None,
        }
    );
    for (event, expected) in [(&first, 0), (&second, 0), (&kept, 1)] {
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE id = $1",
                &event.id.0
            )
            .await,
            expected
        );
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM event_notification WHERE event_id = $1",
                &event.id.0
            )
            .await,
            expected
        );
    }
}

#[tokio::test]
async fn sealing_replaces_plaintext_with_ciphertext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    // A staged invitation copy is the plaintext row a client seals once it is accepted.
    let staging = insert_staging_calendar(&app, &owner.id).await;
    let event = insert_plaintext_event(
        &app,
        &owner.id,
        &staging,
        "Imported",
        FUTURE_START,
        FUTURE_END,
    )
    .await;
    sqlx::query("UPDATE calendar_event SET description = 'Body', location = 'Room' WHERE id = $1")
        .bind(&event)
        .execute(&app.db)
        .await
        .expect("details");

    let error = ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            json!({"encryptedContent": ""}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "String must contain at least 1 character(s)",
        ));
    assert_eq!(issue_paths(&error), ["encryptedContent"]);
    let error = ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            json!({"encryptedContent": "   "}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Encrypted content payload is required.",
        ));
    assert_eq!(error["details"], json!({"field": "encryptedContent"}));
    let error = ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            json!({"encryptedContent": "x", "blindIndexTokens": [""]}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "String must contain at least 1 character(s)",
        ));
    assert_eq!(issue_paths(&error), ["blindIndexTokens.0"]);
    assert_eq!(stored_content(&app.db, &event).await.title, "Imported");

    let ciphertext = fake_envelope();
    let sealed: Event = ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            to_json(&SealEncryptionRequest {
                encrypted_content: ciphertext.clone(),
                blind_index_tokens: Some(vec!["seal-token".into()]),
                encryption_key_version: Some(2),
                expected_encrypted_content: None,
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (sealed.title.as_str(), &sealed.description, &sealed.location),
        ("", &None, &None)
    );
    let stored = StoredContent {
        title: String::new(),
        description: None,
        location: None,
        encrypted_content: Some(ciphertext),
        blind_index_tokens: None,
        encryption_state: "encrypted".into(),
        encryption_key_version: 2,
    };
    assert_eq!(stored_content(&app.db, &event).await, stored);

    let again: Event = ok(owner
        .post(
            &format!("/api/events/{event}/seal-encryption"),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 5}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        again.encrypted_content, stored.encrypted_content,
        "sealing a sealed event changes nothing"
    );
    assert_eq!(stored_content(&app.db, &event).await, stored);
}

#[tokio::test]
async fn a_client_proposed_id_is_kept_and_must_be_new() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    let id = request.id.clone();

    let created: Event = ok(owner
        .post("/api/events", to_json(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(created.id, id);
    assert_eq!(
        stored_content(&app.db, &id.0).await.encryption_key_version,
        2
    );

    let taken = owner.post("/api/events", to_json(&request)).await;
    assert_eq!(taken.status.as_u16(), 409);
    let theirs = calendar_id(&mut other, "Work").await;
    let mut foreign = encrypted_event(&theirs, FUTURE_START, FUTURE_END);
    foreign.id = id.clone();
    assert_eq!(
        other
            .post("/api/events", to_json(&foreign))
            .await
            .status
            .as_u16(),
        409,
        "another account's id is never reused"
    );

    for malformed in [
        hex(15),
        format!("{}A", hex(15)),
        "series_2099-03-02T09:00:00.000Z".into(),
    ] {
        let mut body = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
        body.id = malformed.into();
        let response = owner.post("/api/events", to_json(&body)).await;
        assert_eq!(response.status.as_u16(), 400, "{:?}", response.value());
    }
}

async fn create_with_insert_failure(
    app: &TestApp,
    owner: &mut TestUser,
    request: &solace_api_types::events::CreateEventRequest,
    table: &str,
) -> solace_api_tests::client::ApiResponse {
    let id = &request.id.0;
    let trigger = format!("fail_insert_{}", hex(8));
    sqlx::raw_sql(&format!(
        "CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'synthetic insert failure'; END $$;
         CREATE TRIGGER {trigger} BEFORE INSERT ON {table} FOR EACH ROW
         WHEN (NEW.event_id = '{id}') EXECUTE FUNCTION {trigger}();"
    ))
    .execute(&app.db)
    .await
    .unwrap();
    let response = owner.post("/api/events", to_json(request)).await;
    sqlx::raw_sql(&format!(
        "DROP TRIGGER {trigger} ON {table}; DROP FUNCTION {trigger}();"
    ))
    .execute(&app.db)
    .await
    .unwrap();
    response
}

#[tokio::test]
async fn a_create_that_fails_midway_stores_nothing_and_can_be_retried() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(15));
    let id = request.id.0.clone();
    let failed = create_with_insert_failure(&app, &mut owner, &request, "event_participant").await;
    assert_eq!(failed.status.as_u16(), 500);
    for table in [
        "calendar_event WHERE id",
        "event_notification WHERE event_id",
    ] {
        assert_eq!(
            count(&app.db, &format!("SELECT count(*) FROM {table} = $1"), &id).await,
            0,
            "{table}"
        );
    }

    let created: Event = ok(owner
        .post("/api/events", to_json(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(created.id.0, id);
    for table in ["event_participant", "event_notification"] {
        assert_eq!(
            count(
                &app.db,
                &format!("SELECT count(*) FROM {table} WHERE event_id = $1"),
                &id
            )
            .await,
            1,
            "{table}"
        );
    }
}

#[tokio::test]
async fn a_reminder_insert_failure_keeps_the_event_and_returns_a_warning() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.reminder = Some(Some(15));
    let id = request.id.0.clone();
    let response =
        create_with_insert_failure(&app, &mut owner, &request, "event_notification").await;
    let created: Event = ok(response.expect_status(200).and_then(|r| r.dto()));
    assert_eq!(created.id.0, id);
    assert_eq!(
        created.warnings.unwrap()[0].code,
        OperationWarningCode::ReminderScheduleFailed
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_participant WHERE event_id = $1",
            &id
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn event_content_is_only_ever_written_bound_to_its_row_id() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let legacy = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    unbind(&app.db, &legacy.id.0).await;
    let path = format!("/api/events/{}", event.id);
    let before = stored_content(&app.db, &event.id.0).await;
    let unbound = "Update the app to save this event.";

    let mut create = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    if let Some(body) = create.as_object_mut() {
        body.remove("id");
    }
    let missing = ok(owner
        .post("/api/events", create.clone())
        .await
        .expect_error(400, "Validation Error", "Required"));
    assert_eq!(issue_paths(&missing), ["id"]);
    for version in [json!(1), Value::Null] {
        let mut create = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
        if let Some(body) = create.as_object_mut() {
            body.remove("encryptionKeyVersion");
        }
        if !version.is_null() {
            create["encryptionKeyVersion"] = version.clone();
        }
        ok(owner
            .post("/api/events", create)
            .await
            .expect_error(409, "Conflict", unbound));
        let mut body = json!({"encryptedContent": fake_envelope()});
        if !version.is_null() {
            body["encryptionKeyVersion"] = version;
        }
        for target in [&event.id.0, &legacy.id.0] {
            let path = format!("/api/events/{target}");
            ok(owner
                .put(&path, body.clone())
                .await
                .expect_error(409, "Conflict", unbound));
            ok(owner
                .post(&format!("{path}/seal-encryption"), body.clone())
                .await
                .expect_error(409, "Conflict", unbound));
        }
    }
    assert_eq!(stored_content(&app.db, &event.id.0).await, before);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id
        )
        .await,
        2,
        "no unbound event was created"
    );

    ok(owner
        .put(
            &path,
            json!({"encryptionKeyVersion": 1, "start": FUTURE_START}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        stored_content(&app.db, &event.id.0)
            .await
            .encryption_key_version,
        2,
        "the version only changes with the ciphertext it names"
    );

    let content = fake_envelope();
    ok(owner
        .put(
            &path,
            json!({"encryptedContent": content, "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        stored_content(&app.db, &event.id.0).await.encrypted_content,
        Some(content)
    );
}

#[tokio::test]
async fn unbound_content_can_be_rebound_by_an_update() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    unbind(&app.db, &event.id.0).await;
    ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        stored_content(&app.db, &event.id.0)
            .await
            .encryption_key_version,
        2
    );
}

#[tokio::test]
async fn bulk_duplicate_refuses_sealed_content_bound_or_not() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let bound = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let unbound = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    unbind(&app.db, &unbound.id.0).await;
    let before = count(
        &app.db,
        "SELECT count(*) FROM calendar_event WHERE user_id = $1",
        &owner.id,
    )
    .await;

    for event in [&bound, &unbound] {
        let response = owner
            .post(
                "/api/events/bulk",
                json!({"action": "duplicate", "eventIds": [event.id]}),
            )
            .await;
        ok(response.expect_error(400, "Validation Error", "Duplicate this event in the app."));
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &owner.id,
        )
        .await,
        before
    );
}
