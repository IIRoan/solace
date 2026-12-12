//! Caps on what one request may store and one listing may return: sealed event content, sealed names, participants and date ranges.

use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;

use crate::event_fixtures::{
    FUTURE_END, FUTURE_START, calendar_id, create_event, encrypted_event, list_events,
    stored_content, to_json,
};
use crate::helpers::{TestApp, TestUser, count, expect_invalid, expect_plain_error, hex, ok};

const CONTENT_CAP: usize = 65_536;
const NAME_CAP: usize = 4_096;
const PARTICIPANT_CAP: usize = 200;

/// A valid `POST /api/subscriptions/import-ics` body with one entry.
fn import_body(calendar: &str) -> Value {
    json!({
        "calendarId": calendar,
        "encryptedEvents": [{
            "id": hex(16),
            "externalId": "limits",
            "start": FUTURE_START,
            "end": FUTURE_END,
            "allDay": false,
            "timezone": "Europe/Amsterdam",
            "encryptedContent": fake_envelope(),
            "encryptionKeyVersion": 2,
        }],
        "skipExisting": false,
    })
}

fn guests(count: usize) -> Value {
    (0..count)
        .map(|index| json!({"email": format!("guest-{index}@example.com")}))
        .collect()
}

async fn created_id(user: &mut TestUser, path: &str, body: Value) -> String {
    let created: Value = ok(user
        .post(path, body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    created["id"].as_str().expect("created id").to_owned()
}

#[tokio::test]
async fn sealed_event_content_is_capped_on_every_writer() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.encrypted_content = "y".repeat(CONTENT_CAP);
    let id = create_event(&mut owner, &request).await.id.0;
    let over = "z".repeat(CONTENT_CAP + 1);
    let message = "String must contain at most 65536 character(s)";

    let mut create = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    create["encryptedContent"] = json!(over);
    expect_invalid(
        &owner.post("/api/events", create).await,
        message,
        "encryptedContent",
    );
    let sealed = json!({"encryptedContent": over, "encryptionKeyVersion": 2});
    expect_invalid(
        &owner
            .put(&format!("/api/events/{id}"), sealed.clone())
            .await,
        message,
        "encryptedContent",
    );
    expect_invalid(
        &owner
            .post(&format!("/api/events/{id}/seal-encryption"), sealed.clone())
            .await,
        message,
        "encryptedContent",
    );
    expect_invalid(
        &owner
            .put(
                &format!("/api/recurring/event/{id}"),
                json!({"editScope": "all", "updates": sealed}),
            )
            .await,
        message,
        "updates.encryptedContent",
    );
    let mut import = import_body(&calendar);
    import["encryptedEvents"][0]["encryptedContent"] = json!(over);
    expect_invalid(
        &owner.post("/api/subscriptions/import-ics", import).await,
        message,
        "encryptedEvents.0.encryptedContent",
    );
    let invitation = json!({
        "icsContent": "BEGIN:VCALENDAR",
        "encryption": [{"externalId": "limits", "eventId": hex(16), "encryptedContent": over}],
    });
    expect_invalid(
        &owner
            .post("/api/events/invitations/import-ics", invitation)
            .await,
        message,
        "encryption.0.encryptedContent",
    );
    assert_eq!(
        stored_content(&app.db, &id).await.encrypted_content,
        Some("y".repeat(CONTENT_CAP))
    );
}

#[tokio::test]
async fn sealed_names_are_capped() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let at_cap = "n".repeat(NAME_CAP);
    let over = "o".repeat(NAME_CAP + 1);
    let message = "String must contain at most 4096 character(s)";
    let calendar = created_id(
        &mut owner,
        "/api/calendars",
        json!({"color": "teal", "encryptedName": at_cap}),
    )
    .await;
    let category = created_id(
        &mut owner,
        "/api/categories",
        json!({"color": "teal", "encryptedName": at_cap}),
    )
    .await;
    let named = json!({"color": "teal", "encryptedName": over});
    for path in ["/api/calendars", "/api/categories"] {
        expect_invalid(
            &owner.post(path, named.clone()).await,
            message,
            "encryptedName",
        );
    }
    for path in [
        format!("/api/calendars/{calendar}"),
        format!("/api/categories/{category}"),
        format!("/api/subscriptions/{}", hex(16)),
    ] {
        expect_invalid(
            &owner.put(&path, json!({"encryptedName": over})).await,
            message,
            "encryptedName",
        );
    }
    for field in ["encryptedName", "name"] {
        expect_invalid(
            &owner
                .post(
                    "/api/subscriptions",
                    json!({"id": hex(16), field: over, "url": "https://example.com/feed.ics", "encryptedUrl": fake_envelope()}),
                )
                .await,
            message,
            field,
        );
    }
}

#[tokio::test]
async fn participant_lists_are_capped() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let message = "Array must contain at most 200 element(s)";
    let mut full = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    full["participants"] = guests(PARTICIPANT_CAP);
    let id = created_id(&mut owner, "/api/events", full).await;
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_participant WHERE event_id = $1 AND role = 'attendee'",
            &id
        )
        .await,
        200
    );

    let mut over = to_json(&encrypted_event(&calendar, FUTURE_START, FUTURE_END));
    over["participants"] = guests(PARTICIPANT_CAP + 1);
    expect_invalid(
        &owner.post("/api/events", over).await,
        message,
        "participants",
    );
    let too_many = json!({"participants": guests(PARTICIPANT_CAP + 1)});
    expect_invalid(
        &owner
            .put(&format!("/api/events/{id}"), too_many.clone())
            .await,
        message,
        "participants",
    );
    expect_invalid(
        &owner
            .put(
                &format!("/api/recurring/event/{id}"),
                json!({"editScope": "all", "updates": too_many}),
            )
            .await,
        message,
        "updates.participants",
    );
    let mut import = import_body(&calendar);
    import["encryptedEvents"][0]["participants"] = guests(PARTICIPANT_CAP + 1);
    expect_invalid(
        &owner.post("/api/subscriptions/import-ics", import).await,
        message,
        "encryptedEvents.0.participants",
    );
}

#[tokio::test]
async fn listed_ranges_are_capped_at_732_days() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let start = "2099-01-01T00:00:00.000Z";
    list_events(&mut owner, start, "2101-01-03T00:00:00.000Z").await;
    expect_plain_error(
        &owner
            .get(&format!(
                "/api/events?start={start}&end=2101-01-03T00:00:00.001Z"
            ))
            .await,
        "Date range must not exceed 732 days",
    );
}

#[tokio::test]
async fn a_listing_over_the_response_budget_is_refused() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut daily = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    daily.encrypted_content = "x".repeat(CONTENT_CAP);
    daily.recurrence = Some(r#"{"frequency":"daily","interval":1}"#.into());
    create_event(&mut owner, &daily).await;
    // A year of daily copies of a 64 KiB event is about 24 MB of JSON.
    expect_plain_error(
        &owner
            .get("/api/events?start=2099-03-01T00:00:00.000Z&end=2100-03-01T00:00:00.000Z")
            .await,
        "Too many events in this date range. Request a shorter range.",
    );
    let month = list_events(
        &mut owner,
        "2099-03-01T00:00:00.000Z",
        "2099-03-31T00:00:00.000Z",
    )
    .await;
    assert_eq!(month.events.len(), 29);
}
