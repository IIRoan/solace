//! `/api/recurring`: rule validation, common patterns, and scoped series edits and deletes.

use std::time::{Duration, Instant};

use reqwest::Method;
use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;
use solace_api_types::events::{Event, InvitationContent, ParticipantInput, ParticipantStatus};
use solace_api_types::recurring::{
    EditRecurringRequest, MovedOccurrence, RecurrenceFrequency, RecurrencePatterns, RecurrenceRule,
    RecurrenceRuleInput, RecurrenceScope, RecurrenceValidation, RecurringDeleteAction,
    RecurringDeleted, RecurringUpdates, ValidateRecurrenceRequest,
};
use sqlx::Connection;

use crate::event_fixtures::{
    StoredContent, assert_no_mail, calendar_id, create_event, encrypted_event, insert_calendar,
    insert_plaintext_event, insert_staging_calendar, iso_from_now, list_events, row_snapshot,
    sent_mail, stored_content, to_json, unfold,
};
use crate::helpers::{
    TestApp, TestUser, at_once, count, expect_unauthorized, expect_unknown_field, hex, hold, ok,
    until_blocked, until_waiting,
};
use crate::notifications::{lead_ciphertext, title_ciphertext};

const WEEKLY_FIVE: &str = r#"{"frequency":"weekly","interval":1,"count":5,"timezone":"UTC"}"#;
const NO_LONGER_REPEATS: &str = "This event no longer repeats. Open it again and retry.";
const JUST_CHANGED: &str = "This event was just changed. Open it again and retry.";
const SERIES_START: &str = "2099-03-02T09:00:00.000Z";
const SERIES_END: &str = "2099-03-02T10:30:00.000Z";

fn rule(frequency: RecurrenceFrequency, interval: i32) -> RecurrenceRule {
    RecurrenceRule {
        frequency,
        interval,
        count: None,
        until: None,
        timezone: None,
        by_week_day: None,
        by_month_day: None,
        by_month: None,
        week_start: None,
    }
}

async fn validate(user: &mut TestUser, rule: RecurrenceRuleInput) -> RecurrenceValidation {
    ok(user
        .post(
            "/api/recurring/validate",
            to_json(&ValidateRecurrenceRequest { rule }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn weekly_series(user: &mut TestUser, calendar: &str) -> Event {
    let mut request = encrypted_event(calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(WEEKLY_FIVE.into());
    request.reminder = Some(Some(10));
    request.timezone = Some("Europe/Amsterdam".into());
    create_event(user, &request).await
}

async fn edit(user: &mut TestUser, series: &str, request: &EditRecurringRequest) -> Event {
    ok(user
        .put(&format!("/api/recurring/event/{series}"), to_json(request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

/// An edit as current clients send it: new content is bound, and a child row gets its own id and content.
fn edit_request(
    scope: &str,
    occurrence: Option<&str>,
    mut updates: RecurringUpdates,
) -> EditRecurringRequest {
    let child = scope != "all";
    if child || updates.encrypted_content.is_some() {
        updates.encrypted_content.get_or_insert_with(fake_envelope);
        updates.encryption_key_version.get_or_insert(2);
    }
    EditRecurringRequest {
        edit_scope: RecurrenceScope::parse(scope).expect("a scope"),
        occurrence_date: occurrence.map(str::to_owned),
        new_event_id: child.then(|| hex(16).into()),
        moved_occurrence: None,
        detached_event_id: None,
        expected_updated_at: None,
        updates,
    }
}

async fn stored_rule(app: &TestApp, id: &str) -> Option<String> {
    sqlx::query_scalar("SELECT recurrence FROM calendar_event WHERE id = $1")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .expect("rule")
}

async fn exceptions(app: &TestApp, series: &str) -> Vec<(String, String, Option<String>)> {
    sqlx::query_as(
        "SELECT to_char(exception_date, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), type, modified_event_id \
         FROM recurrence_exception WHERE parent_event_id = $1 ORDER BY exception_date",
    )
    .bind(series)
    .fetch_all(&app.db)
    .await
    .expect("exceptions")
}

#[tokio::test]
async fn anonymous_callers_are_refused() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    let validate = to_json(&ValidateRecurrenceRequest {
        rule: RecurrenceRuleInput::Rule(rule(RecurrenceFrequency::Daily, 1)),
    });
    expect_unauthorized(&ok(anon.post("/api/recurring/validate", validate).await));
    expect_unauthorized(&ok(anon.get("/api/recurring/patterns").await));
    expect_unauthorized(&ok(anon
        .put(
            "/api/recurring/event/x",
            json!({"editScope": "all", "updates": {}}),
        )
        .await));
    expect_unauthorized(&ok(anon
        .delete("/api/recurring/event/x?deleteScope=all")
        .await));
}

#[tokio::test]
async fn rule_objects_validate_with_a_description() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut weekly = rule(RecurrenceFrequency::Weekly, 1);
    weekly.by_week_day = Some(vec![1, 3]);
    let result = validate(&mut user, RecurrenceRuleInput::Rule(weekly.clone())).await;
    assert_eq!(
        result,
        RecurrenceValidation {
            valid: true,
            errors: vec![],
            description: Some("Weekly on Mon, Wed".into()),
            rule: Some(serde_json::to_value(&weekly).expect("rule json")),
        }
    );
    let cases = [
        (
            json!({"frequency": "weekly", "interval": 2, "byWeekDay": [0, 6], "count": 3}),
            "Every 2 weeks on Sun, Sat, 3 times",
        ),
        (
            json!({"frequency": "daily", "interval": 1, "byWeekDay": [1, 2, 3, 4, 5]}),
            "Daily",
        ),
        (
            json!({"frequency": "monthly", "interval": 3, "count": 4}),
            "Every 3 months, 4 times",
        ),
        (
            json!({"frequency": "yearly", "interval": 1, "byMonth": [12], "byMonthDay": [25]}),
            "Yearly",
        ),
        (
            json!({"frequency": "daily", "interval": 10, "timezone": "Asia/Tokyo"}),
            "Every 10 days",
        ),
    ];
    for (rule, description) in cases {
        let result: RecurrenceValidation = ok(user
            .post("/api/recurring/validate", json!({"rule": rule}))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(result.description.as_deref(), Some(description), "{rule}");
        assert!(result.valid && result.errors.is_empty());
        assert_eq!(to_json(&result.rule), rule);
    }
}

#[tokio::test]
async fn rule_objects_with_semantic_errors_are_reported_invalid() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let cases = [
        (
            json!({"frequency": "daily", "interval": 1, "byMonth": [1]}),
            vec!["byMonth can only be used with yearly frequency"],
        ),
        (
            json!({"frequency": "monthly", "interval": 1, "byWeekDay": [1]}),
            vec!["byWeekDay can only be used with weekly or daily frequency"],
        ),
        (
            json!({"frequency": "weekly", "interval": 1, "byMonthDay": [1], "byMonth": [2]}),
            vec![
                "byMonthDay can only be used with monthly or yearly frequency",
                "byMonth can only be used with yearly frequency",
            ],
        ),
    ];
    for (rule, errors) in cases {
        let result: RecurrenceValidation = ok(user
            .post("/api/recurring/validate", json!({"rule": rule}))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(
            (result.valid, result.errors, result.description),
            (false, errors.iter().map(|e| e.to_string()).collect(), None),
            "{rule}"
        );
        assert_eq!(to_json(&result.rule), rule);
    }

    // An object `until` stays a string, and describing it throws inside the service.
    let mut until = rule(RecurrenceFrequency::Weekly, 1);
    until.until = Some("2099-12-01T00:00:00.000Z".into());
    assert_eq!(
        validate(&mut user, RecurrenceRuleInput::Rule(until)).await,
        RecurrenceValidation {
            valid: false,
            errors: vec!["Failed to parse recurrence rule".into()],
            description: None,
            rule: None,
        }
    );
}

#[tokio::test]
async fn rule_strings_are_parsed_leniently() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    assert_eq!(
        validate(&mut user, RecurrenceRuleInput::Json("nope".into())).await,
        RecurrenceValidation {
            valid: false,
            errors: vec!["Invalid recurrence rule format".into()],
            description: None,
            rule: None,
        }
    );
    for text in [
        r#"{"frequency":"hourly","interval":1}"#,
        r#"{"frequency":"daily","interval":0}"#,
        r#"{"frequency":"daily"}"#,
        r#"{"frequency":"daily","interval":"1"}"#,
        r#"{"frequency":"daily","interval":1000}"#,
        r#"{"frequency":"weekly","interval":1,"byWeekDay":[7]}"#,
    ] {
        let result = validate(&mut user, RecurrenceRuleInput::Json(text.into())).await;
        assert_eq!(result.errors, ["Invalid recurrence rule format"], "{text}");
    }
    let result = validate(
        &mut user,
        RecurrenceRuleInput::Json(
            r#"{"frequency":"daily","interval":1,"count":2,"until":"2099-01-01"}"#.into(),
        ),
    )
    .await;
    assert_eq!(
        (result.valid, result.errors, result.description),
        (
            false,
            vec!["Cannot specify both count and until date".to_owned()],
            None
        )
    );
    assert_eq!(
        result.rule.as_ref().and_then(|r| r["until"].as_str()),
        Some("2099-01-01T00:00:00.000Z"),
        "a string until comes back as an instant"
    );
    let result = validate(
        &mut user,
        RecurrenceRuleInput::Json(
            r#"{"frequency":"weekly","interval":1,"until":"2099-12-01T00:00:00.000Z"}"#.into(),
        ),
    )
    .await;
    assert_eq!(
        result.description.as_deref(),
        Some("Weekly, until 12/1/2099"),
        "en-US short date"
    );
    let lenient: Value = ok(user
        .post(
            "/api/recurring/validate",
            json!({"rule": r#"{"frequency":"daily","interval":1,"foo":1}"#}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(
        lenient,
        json!({"valid": true, "errors": [], "description": "Daily", "rule": {"frequency": "daily", "interval": 1, "foo": 1}}),
        "unknown keys in a rule string are echoed back"
    );
}

#[tokio::test]
async fn rule_objects_are_strictly_validated() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let cases = [
        (json!(5), "Invalid input", "rule"),
        (
            json!({"frequency": "hourly", "interval": 1}),
            "Invalid input",
            "rule",
        ),
        (
            json!({"frequency": "daily", "interval": 0}),
            "Number must be greater than or equal to 1",
            "rule.interval",
        ),
        (
            json!({"frequency": "daily", "interval": 1000}),
            "Number must be less than or equal to 999",
            "rule.interval",
        ),
        (
            json!({"frequency": "daily", "interval": 1.5}),
            "Expected integer, received float",
            "rule.interval",
        ),
        (
            json!({"frequency": "daily", "interval": 1, "count": 0}),
            "Number must be greater than or equal to 1",
            "rule.count",
        ),
        (
            json!({"frequency": "daily", "interval": 1, "byWeekDay": [7]}),
            "Number must be less than or equal to 6",
            "rule.byWeekDay.0",
        ),
        (
            json!({"frequency": "monthly", "interval": 1, "byMonthDay": [0]}),
            "Number must be greater than or equal to 1",
            "rule.byMonthDay.0",
        ),
        (
            json!({"frequency": "yearly", "interval": 1, "byMonth": [13]}),
            "Number must be less than or equal to 12",
            "rule.byMonth.0",
        ),
        (
            json!({"frequency": "daily", "interval": 1, "timezone": "Mars/X"}),
            "Invalid timezone identifier",
            "rule.timezone",
        ),
        (
            json!({"frequency": "daily", "interval": 1, "extra": 1}),
            "Unrecognized key(s) in object: 'extra'",
            "rule",
        ),
    ];
    for (rule, message, path) in cases {
        let error = ok(user
            .post("/api/recurring/validate", json!({"rule": rule}))
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(error["details"]["issues"][0]["path"], json!(path), "{rule}");
    }
    expect_unknown_field(
        &user
            .post(
                "/api/recurring/validate",
                json!({"rule": "{}", "userId": user.id}),
            )
            .await,
        "userId",
    );
}

#[tokio::test]
async fn common_patterns_are_fixed() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let response = user.get("/api/recurring/patterns").await;
    let patterns: RecurrencePatterns = ok(response.expect_status(200).and_then(|r| r.dto()));
    assert_eq!(
        to_json(&patterns),
        json!({"patterns": {
            "daily": {"rule": {"frequency": "daily", "interval": 1}, "description": "Daily"},
            "weekly": {"rule": {"frequency": "weekly", "interval": 1}, "description": "Weekly"},
            "biweekly": {"rule": {"frequency": "weekly", "interval": 2}, "description": "Every 2 weeks"},
            "monthly": {"rule": {"frequency": "monthly", "interval": 1}, "description": "Monthly"},
            "yearly": {"rule": {"frequency": "yearly", "interval": 1}, "description": "Yearly"},
            "weekdays": {"rule": {"frequency": "weekly", "interval": 1, "byWeekDay": [1, 2, 3, 4, 5]}, "description": "Every weekday"},
        }})
    );
}

#[tokio::test]
async fn editing_one_occurrence_detaches_it_with_its_own_ciphertext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;

    let request = edit_request(
        "this_only",
        Some("2099-03-16T09:00:00.000Z"),
        RecurringUpdates {
            color: Some("rose".into()),
            ..RecurringUpdates::default()
        },
    );
    let detached = edit(&mut owner, &series.id.0, &request).await;
    assert_ne!(detached.id, series.id);
    assert_eq!(detached.parent_event_id.as_ref(), Some(&series.id));
    assert_eq!(
        (detached.start.0.as_str(), detached.end.0.as_str()),
        ("2099-03-16T09:00:00.000Z", "2099-03-16T10:30:00.000Z"),
        "the occurrence date with the series duration"
    );
    assert_eq!(detached.recurrence, None);
    assert_eq!(detached.color.as_deref(), Some("rose"));
    assert_eq!(
        (detached.reminder, detached.timezone.as_str()),
        (Some(10), "Europe/Amsterdam")
    );
    assert_eq!(detached.external_id, None);
    assert_eq!(detached.calendar.id.0, calendar);
    assert_eq!(Some(&detached.id), request.new_event_id.as_ref());
    assert_eq!(
        stored_content(&app.db, &detached.id.0)
            .await
            .encrypted_content,
        request.updates.encrypted_content,
        "the occurrence takes the ciphertext bound to its own id"
    );
    let people = detached.participants.clone().expect("participants");
    assert_eq!(
        people
            .iter()
            .map(|p| (p.email.as_str(), p.role.as_str()))
            .collect::<Vec<_>>(),
        [(owner.email.as_str(), "organizer")]
    );
    assert_eq!(
        exceptions(&app, &series.id.0).await,
        [(
            "2099-03-16T09:00:00.000Z".to_owned(),
            "modified".to_owned(),
            Some(detached.id.0.clone())
        )]
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &detached.id.0
        )
        .await,
        1,
        "it keeps the reminder it had in its series"
    );

    let moved = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-23T09:00:00.000Z"),
            RecurringUpdates {
                start: Some("2099-03-24T14:00:00.000Z".into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        (moved.start.0.as_str(), moved.end.0.as_str()),
        ("2099-03-24T14:00:00.000Z", "2099-03-24T15:30:00.000Z")
    );
    let error = ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            to_json(&edit_request(
                "this_only",
                Some("2099-03-23T09:00:00.000Z"),
                RecurringUpdates::default(),
            )),
        )
        .await
        .expect_error(409, "Conflict", "Resource already exists"));
    assert!(error["requestId"].is_string());
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
            &series.id.0
        )
        .await,
        2,
        "a second detach of one occurrence fails on the unique exception and keeps no row"
    );
}

#[tokio::test]
async fn content_edits_need_ciphertext_and_store_no_plaintext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;

    // Plaintext keys fail the schema, so no scope (not even a split) writes anything.
    for (scope, updates) in [
        ("all", json!({"title": "Plain"})),
        ("this_only", json!({"title": "Plain"})),
        ("this_and_future", json!({"title": "Plain"})),
        (
            "all",
            json!({"location": "Room", "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        ),
        ("all", json!({"description": ""})),
    ] {
        let field = updates
            .as_object()
            .and_then(|fields| fields.keys().find(|key| *key != "encryptedContent"))
            .cloned()
            .expect("plaintext key");
        let error = ok(owner
            .put(
                &format!("/api/recurring/event/{}", series.id),
                json!({"editScope": scope, "occurrenceDate": "2099-03-30T09:00:00.000Z", "updates": updates}),
            )
            .await
            .expect_error(
                400,
                "Validation Error",
                &format!("Unrecognized key(s) in object: '{field}'"),
            ));
        assert_eq!(
            error["details"]["issues"][0]["path"],
            json!("updates"),
            "{scope}"
        );
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
    assert_eq!(exceptions(&app, &series.id.0).await, []);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
            &series.id.0
        )
        .await,
        0
    );

    let schedule_only = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "all",
            None,
            RecurringUpdates {
                start: Some("2099-03-02T08:00:00.000Z".into()),
                color: Some("lime".into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        schedule_only.participants, None,
        "whole-series edits without participants return none"
    );
    assert_eq!(
        (schedule_only.start.0.as_str(), schedule_only.end.0.as_str()),
        ("2099-03-02T08:00:00.000Z", SERIES_END),
        "the end is not moved along"
    );
    assert_eq!(
        stored_content(&app.db, &series.id.0)
            .await
            .encrypted_content,
        series.encrypted_content,
        "schedule-only edits leave the content alone"
    );
    assert!(schedule_only.updated_at > series.updated_at);

    let ciphertext = fake_envelope();
    edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "all",
            None,
            RecurringUpdates {
                encrypted_content: Some(ciphertext.clone()),
                encryption_key_version: Some(4),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        stored_content(&app.db, &series.id.0).await,
        StoredContent {
            title: String::new(),
            description: None,
            location: None,
            encrypted_content: Some(ciphertext.clone()),
            blind_index_tokens: None,
            encryption_state: "encrypted".into(),
            encryption_key_version: 4,
        },
        "new ciphertext stores no search tokens"
    );

    let occurrence_ciphertext = fake_envelope();
    let detached = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-09T09:00:00.000Z"),
            RecurringUpdates {
                encrypted_content: Some(occurrence_ciphertext.clone()),
                blind_index_tokens: Some(vec!["occurrence".into()]),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        stored_content(&app.db, &detached.id.0).await,
        StoredContent {
            title: String::new(),
            description: None,
            location: None,
            encrypted_content: Some(occurrence_ciphertext),
            blind_index_tokens: None,
            encryption_state: "encrypted".into(),
            encryption_key_version: 2,
        }
    );
    assert_eq!(
        stored_content(&app.db, &series.id.0)
            .await
            .encrypted_content,
        Some(ciphertext),
        "the series keeps its own ciphertext"
    );
}

#[tokio::test]
async fn this_and_future_splits_the_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;

    let future = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_and_future",
            Some("2099-03-16T09:00:00.000Z"),
            RecurringUpdates {
                start: Some("2099-03-16T13:00:00.000Z".into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        stored_rule(&app, &series.id.0).await.as_deref(),
        Some(
            r#"{"frequency":"weekly","interval":1,"timezone":"UTC","until":"2099-03-15T09:00:00.000Z"}"#
        ),
        "the old half ends a day before the split"
    );
    assert_eq!(future.parent_event_id.as_ref(), Some(&series.id));
    assert_eq!(
        future.recurrence.as_deref(),
        Some(r#"{"frequency":"weekly","interval":1,"count":3,"timezone":"UTC"}"#),
        "the old half keeps two of the five"
    );
    assert_eq!(
        (future.start.0.as_str(), future.end.0.as_str()),
        ("2099-03-16T13:00:00.000Z", "2099-03-16T14:30:00.000Z"),
        "the duration follows the new start"
    );
    assert_ne!(
        stored_content(&app.db, &future.id.0)
            .await
            .encrypted_content,
        stored_content(&app.db, &series.id.0)
            .await
            .encrypted_content,
        "the future half takes ciphertext bound to its own id"
    );
    assert_eq!(exceptions(&app, &series.id.0).await, []);

    let list = list_events(
        &mut owner,
        "2099-03-01T00:00:00.000Z",
        "2099-05-01T00:00:00.000Z",
    )
    .await;
    let starts: Vec<&str> = list.events.iter().map(|e| e.start.0.as_str()).collect();
    assert_eq!(
        starts,
        [
            "2099-03-02T09:00:00.000Z",
            "2099-03-09T09:00:00.000Z",
            "2099-03-16T13:00:00.000Z",
            "2099-03-23T13:00:00.000Z",
            "2099-03-30T13:00:00.000Z",
        ],
        "both halves together hold the five occurrences"
    );

    let renamed = edit(
        &mut owner,
        &future.id.0,
        &edit_request(
            "this_and_future",
            Some("2099-03-30T13:00:00.000Z"),
            RecurringUpdates {
                recurrence: Some(r#"{"frequency":"daily","interval":1,"count":2}"#.into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(
        renamed.recurrence.as_deref(),
        Some(r#"{"frequency":"daily","interval":1,"count":2,"timezone":"Europe/Amsterdam"}"#)
    );
    assert_eq!(
        (renamed.start.0.as_str(), renamed.parent_event_id.as_ref()),
        ("2099-03-30T13:00:00.000Z", Some(&future.id))
    );
}

#[tokio::test]
async fn splitting_at_the_first_occurrence_empties_the_old_half() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let future = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_and_future",
            Some(SERIES_START),
            RecurringUpdates::default(),
        ),
    )
    .await;
    let list = list_events(
        &mut owner,
        "2099-03-01T00:00:00.000Z",
        "2099-05-01T00:00:00.000Z",
    )
    .await;
    assert!(
        list.events.iter().all(|e| e.id.0.starts_with(&future.id.0)),
        "the original anchor is not regenerated"
    );
    assert_eq!(list.events.len(), 5);
}

#[tokio::test]
async fn series_and_occurrence_categories_follow_the_edit() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let insert_category = |user_id: String| {
        let db = app.db.clone();
        async move {
            let id = format!("suitecat{}", hex(8));
            sqlx::query(
                "INSERT INTO event_category (id, name, color, user_id, created_at, updated_at) \
                 VALUES ($1, 'Category', '#16a34a', $2, now(), now())",
            )
            .bind(&id)
            .bind(&user_id)
            .execute(&db)
            .await
            .expect("insert category");
            id
        }
    };
    let first = insert_category(owner.id.clone()).await;
    let second = insert_category(owner.id.clone()).await;
    let foreign = insert_category(other.id.clone()).await;
    let mut request = encrypted_event(&calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(WEEKLY_FIVE.into());
    request.category_id = Some(first.clone().into());
    let series = create_event(&mut owner, &request).await;
    let category = |event: &Event| event.category_id.as_ref().map(|id| id.0.clone());

    let kept = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-09T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;
    assert_eq!(category(&kept), Some(first.clone()));
    let picked = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-16T09:00:00.000Z"),
            RecurringUpdates {
                category_id: Some(second.clone()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(category(&picked), Some(second.clone()));
    let cleared = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-23T09:00:00.000Z"),
            RecurringUpdates {
                category_id: Some(String::new()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(category(&cleared), None);

    let untouched = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "all",
            None,
            RecurringUpdates {
                color: Some("red".into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(category(&untouched), Some(first.clone()));
    let error = ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            json!({"editScope": "all", "updates": {"categoryId": foreign}}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Invalid category or category does not belong to user",
        ));
    assert_eq!(error["details"], json!({"field": "categoryId"}));
    let series_cleared = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "all",
            None,
            RecurringUpdates {
                category_id: Some(String::new()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(category(&series_cleared), None);
    assert_eq!(series_cleared.category, None);
}

#[tokio::test]
async fn sealed_edits_drop_the_plaintext_colour_and_category() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(WEEKLY_FIVE.into());
    request.color = Some("red".into());
    let series = create_event(&mut owner, &request).await;
    let sealed = || RecurringUpdates {
        encrypted_content: Some(fake_envelope()),
        attributes_encrypted: Some(true),
        color: Some("blue".into()),
        category_id: Some("not-a-category".into()),
        ..RecurringUpdates::default()
    };

    let occurrence = edit(
        &mut owner,
        &series.id.0,
        &edit_request("this_only", Some("2099-03-09T09:00:00.000Z"), sealed()),
    )
    .await;
    assert_eq!((&occurrence.color, &occurrence.category_id), (&None, &None));
    let whole = edit(
        &mut owner,
        &series.id.0,
        &edit_request("all", None, sealed()),
    )
    .await;
    assert_eq!((&whole.color, &whole.category_id), (&None, &None));
}

#[tokio::test]
async fn edits_cannot_target_other_users_or_read_only_calendars() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let foreign = calendar_id(&mut other, "Work").await;
    let feed = insert_calendar(&app, &owner.id, "subscribed", false).await;
    let series = weekly_series(&mut owner, &calendar).await;
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;
    for (target, message) in [
        (
            &foreign,
            "Invalid calendar or calendar does not belong to user",
        ),
        (&feed, "Cannot move events to a read-only calendar."),
    ] {
        for scope in ["all", "this_only", "this_and_future"] {
            let error = ok(owner
                .put(
                    &format!("/api/recurring/event/{}", series.id),
                    json!({"editScope": scope, "occurrenceDate": "2099-03-09T09:00:00.000Z", "updates": {"calendarId": target}}),
                )
                .await
                .expect_error(400, "Validation Error", message));
            assert_eq!(error["details"], json!({"field": "calendarId"}));
        }
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
    assert_eq!(exceptions(&app, &series.id.0).await, []);
    let family = calendar_id(&mut owner, "Family").await;
    let moved = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "all",
            None,
            RecurringUpdates {
                calendar_id: Some(family.clone().into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(moved.calendar.id.0, family);
}

/// A plaintext series row, as feed sync, staged invitations or a released feed leave one.
async fn plaintext_series(app: &TestApp, user_id: &str, calendar: &str) -> String {
    let id =
        insert_plaintext_event(app, user_id, calendar, "Standup", SERIES_START, SERIES_END).await;
    sqlx::query("UPDATE calendar_event SET recurrence = $2, description = 'Agenda' WHERE id = $1")
        .bind(&id)
        .bind(WEEKLY_FIVE)
        .execute(&app.db)
        .await
        .expect("series rule");
    id
}

#[tokio::test]
async fn feed_series_and_invitation_copies_stay_read_only_and_plaintext_never_moves_in() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let feed = plaintext_series(
        &app,
        &owner.id,
        &insert_calendar(&app, &owner.id, "subscribed", true).await,
    )
    .await;
    sqlx::query("UPDATE calendar_event SET is_synced = true WHERE id = $1")
        .bind(&feed)
        .execute(&app.db)
        .await
        .expect("synced");
    let copy = plaintext_series(
        &app,
        &owner.id,
        &insert_staging_calendar(&app, &owner.id).await,
    )
    .await;
    sqlx::query(
        "INSERT INTO event_participant (id, event_id, user_id, email, status, role, updated_at) \
         VALUES ($1, $2, $3, $4, 'pending', 'attendee', now())",
    )
    .bind(format!("suitepart{}", hex(8)))
    .bind(&copy)
    .bind(&owner.id)
    .bind(&owner.email)
    .execute(&app.db)
    .await
    .expect("attendee row");
    // A deleted feed's calendar turns writable while its events stay plaintext.
    let released = plaintext_series(
        &app,
        &owner.id,
        &insert_calendar(&app, &owner.id, "owned", false).await,
    )
    .await;
    let before = [
        row_snapshot(&app.db, "calendar_event", &feed).await,
        row_snapshot(&app.db, "calendar_event", &copy).await,
        row_snapshot(&app.db, "calendar_event", &released).await,
    ];
    let cases = [
        (
            &feed,
            "Cannot edit synced events. Synced events are read-only.",
            None,
        ),
        (
            &copy,
            "Imported invitation events are read-only for attendees.",
            None,
        ),
        (
            &released,
            "Event encryption requires an active encryption session.",
            Some("encryptedContent"),
        ),
    ];
    for (series, message, field) in cases {
        for scope in ["all", "this_only", "this_and_future"] {
            for updates in [
                json!({"calendarId": work}),
                json!({"start": "2099-03-09T08:00:00.000Z"}),
            ] {
                let error = ok(owner
                    .put(
                        &format!("/api/recurring/event/{series}"),
                        json!({"editScope": scope, "occurrenceDate": "2099-03-09T09:00:00.000Z", "updates": updates}),
                    )
                    .await
                    .expect_error(400, "Validation Error", message));
                assert_eq!(
                    error["details"].get("field").and_then(Value::as_str),
                    field,
                    "{scope} {updates}"
                );
            }
        }
    }
    ok(owner
        .delete(&format!("/api/recurring/event/{feed}?deleteScope=all"))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot delete synced events. Synced events are read-only.",
        ));
    assert_eq!(
        [
            row_snapshot(&app.db, "calendar_event", &feed).await,
            row_snapshot(&app.db, "calendar_event", &copy).await,
            row_snapshot(&app.db, "calendar_event", &released).await,
        ],
        before
    );
    for series in [&feed, &copy, &released] {
        assert_eq!(exceptions(&app, series).await, []);
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
                series
            )
            .await,
            0
        );
    }

    let sealed = edit(
        &mut owner,
        &released,
        &edit_request(
            "this_only",
            Some("2099-03-09T09:00:00.000Z"),
            RecurringUpdates {
                calendar_id: Some(work.clone().into()),
                encrypted_content: Some(fake_envelope()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    assert_eq!(sealed.calendar.id.0, work);
    let stored = stored_content(&app.db, &sealed.id.0).await;
    assert_eq!(
        (
            stored.title.as_str(),
            stored.description,
            stored.location,
            stored.encryption_state.as_str()
        ),
        ("", None, None, "encrypted"),
        "ciphertext lets the occurrence in, without the series' plaintext"
    );
}

#[tokio::test]
async fn edit_requests_are_validated() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let single = create_event(
        &mut owner,
        &encrypted_event(&calendar, SERIES_START, SERIES_END),
    )
    .await;
    let path = format!("/api/recurring/event/{}", series.id);
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;

    let cases = [
        (
            json!({"editScope": "sometimes", "updates": {}}),
            "Invalid enum value. Expected 'this_only' | 'this_and_future' | 'all', received 'sometimes'",
            "editScope",
        ),
        (json!({"editScope": "all"}), "Required", "updates"),
        (
            json!({"editScope": "all", "updates": {"invitationContent": {"invitees": ["guest@example.com"], "title": "x"}}}),
            "Invitation content is only accepted with encrypted content and participants.",
            "updates.invitationContent",
        ),
        (
            json!({"editScope": "all", "updates": {"reminder": "5"}}),
            "Expected number, received string",
            "updates.reminder",
        ),
        (
            json!({"editScope": "all", "updates": {"reminder": 1.5}}),
            "Expected integer, received float",
            "updates.reminder",
        ),
        (
            json!({"editScope": "all", "updates": {"reminder": 1e10}}),
            "Number must be less than or equal to 43200",
            "updates.reminder",
        ),
        (
            json!({"editScope": "all", "updates": {"timezone": "Nowhere"}}),
            "Invalid timezone identifier",
            "updates.timezone",
        ),
        (
            json!({"editScope": "all", "updates": {"color": "plaid"}}),
            "Color must be one of: blue, orange, violet, rose, emerald, red, cyan, lime, amber, indigo, pink, teal or a valid hex color (e.g., #FF0000)",
            "updates.color",
        ),
        (
            json!({"editScope": "all", "updates": {"participants": [{"email": "admin@solace.onl"}]}}),
            "Cannot invite system or administrative email addresses",
            "updates.participants.0.email",
        ),
        (
            json!({"editScope": "all", "movedOccurrence": {"eventId": "x", "start": "nonsense", "end": SERIES_END}, "updates": {}}),
            "Invalid datetime",
            "movedOccurrence.start",
        ),
        (
            json!({"editScope": "all", "expectedUpdatedAt": "yesterday", "updates": {}}),
            "Invalid datetime",
            "expectedUpdatedAt",
        ),
    ];
    for (body, message, path_name) in cases {
        let error =
            ok(owner
                .put(&path, body.clone())
                .await
                .expect_error(400, "Validation Error", message));
        assert_eq!(
            error["details"]["issues"][0]["path"],
            json!(path_name),
            "{body}"
        );
    }
    let moved = json!({"eventId": "x", "start": SERIES_START, "end": SERIES_END});
    let (all, split) = (
        "Only an edit of all occurrences takes this.",
        "Only an edit of this and future occurrences takes this.",
    );
    for (field, value, message, scopes) in [
        (
            "movedOccurrence",
            moved,
            all,
            ["this_only", "this_and_future"],
        ),
        (
            "expectedUpdatedAt",
            json!(SERIES_START),
            all,
            ["this_only", "this_and_future"],
        ),
        ("detachedEventId", json!("x"), split, ["this_only", "all"]),
    ] {
        for scope in scopes {
            let mut body = json!({
                "editScope": scope,
                "occurrenceDate": SERIES_START,
                "newEventId": hex(16),
                "updates": {"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            });
            body[field] = value.clone();
            let error =
                ok(owner
                    .put(&path, body)
                    .await
                    .expect_error(400, "Validation Error", message));
            assert_eq!(error["details"]["issues"][0]["path"], json!(field));
        }
    }
    expect_unknown_field(
        &owner
            .put(
                &path,
                json!({"editScope": "all", "updates": {}, "userId": other.id}),
            )
            .await,
        "userId",
    );
    let error = ok(owner
        .put(
            &path,
            json!({"editScope": "all", "updates": {"userId": other.id}}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Unrecognized key(s) in object: 'userId'",
        ));
    assert_eq!(error["details"]["issues"][0]["path"], json!("updates"));
    for scope in ["this_only", "this_and_future"] {
        let error = ok(owner
            .put(&path, json!({"editScope": scope, "updates": {}}))
            .await
            .expect_error(
                400,
                "Validation Error",
                &format!("Occurrence date is required for '{scope}' edit"),
            ));
        assert_eq!(error["details"], json!({"field": "occurrenceDate"}));
    }
    ok(owner
        .put(
            &path,
            json!({"editScope": "this_only", "occurrenceDate": "nonsense", "newEventId": hex(16), "updates": {"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}}),
        )
        .await
        .expect_error(
            500,
            "Internal Server Error",
            "An unexpected error occurred. If this keeps happening, contact support and include the request id.",
        ));
    let recolor = json!({"editScope": "all", "updates": {"color": "red"}});
    ok(owner
        .put(
            &format!("/api/recurring/event/{}", single.id),
            recolor.clone(),
        )
        .await
        .expect_error(409, "Conflict", NO_LONGER_REPEATS));
    let body = ok(other.put(&path, recolor).await.expect_event_not_found());
    assert!(body.get("details").is_none());
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
    assert_eq!(exceptions(&app, &series.id.0).await, []);
}

#[tokio::test]
async fn edits_refuse_rules_that_event_saves_refuse() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let path = format!("/api/recurring/event/{}", series.id);
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;
    for rule in [
        r#"{"frequency":"weekly","interval":1e300,"byWeekDay":[9]}"#,
        r#"{"frequency":"weekly","interval":1e300}"#,
        r#"{"frequency":"weekly","interval":1,"byWeekDay":[9]}"#,
        r#"{"frequency":"monthly","interval":1,"byWeekDay":[1]}"#,
        r#"{"frequency":"daily","interval":1,"count":2,"until":"2099-04-01"}"#,
    ] {
        for scope in ["all", "this_only", "this_and_future"] {
            let request = edit_request(
                scope,
                Some("2099-03-16T09:00:00.000Z"),
                RecurringUpdates {
                    recurrence: Some(rule.into()),
                    ..RecurringUpdates::default()
                },
            );
            let started = Instant::now();
            let response = owner.put(&path, to_json(&request)).await;
            assert!(started.elapsed() < Duration::from_secs(5), "{scope} {rule}");
            let error = ok(response.expect_error(
                400,
                "Validation Error",
                "Invalid recurrence rule format",
            ));
            assert_eq!(
                error["details"],
                json!({"field": "recurrence"}),
                "{scope} {rule}"
            );
        }
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
    assert!(exceptions(&app, &series.id.0).await.is_empty());
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
            &series.id.0
        )
        .await,
        0,
        "no scope writes a row"
    );
}

#[tokio::test]
async fn listing_stays_prompt_over_rules_written_straight_to_the_database() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    for (rule, starts) in [
        (
            r#"{"frequency":"weekly","interval":1e300,"byWeekDay":[9]}"#,
            vec![],
        ),
        (
            r#"{"frequency":"daily","interval":7,"byWeekDay":[2]}"#,
            vec![SERIES_START],
        ),
    ] {
        sqlx::query("UPDATE calendar_event SET recurrence = $2 WHERE id = $1")
            .bind(&series.id.0)
            .bind(rule)
            .execute(&app.db)
            .await
            .expect("stored rule");
        let started = Instant::now();
        let list = list_events(
            &mut owner,
            "2099-01-01T00:00:00.000Z",
            "2099-12-31T00:00:00.000Z",
        )
        .await;
        assert!(started.elapsed() < Duration::from_secs(5), "{rule}");
        let listed: Vec<&str> = list.events.iter().map(|e| e.start.0.as_str()).collect();
        assert_eq!(listed, starts, "an unusable rule lists nothing: {rule}");
    }
}

#[tokio::test]
async fn listing_old_counted_series_keeps_only_unexhausted_occurrences() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    for frequency in ["monthly", "yearly"] {
        for count in [1, 32, 1000] {
            let mut request = encrypted_event(
                &calendar,
                "1600-01-01T09:00:00.000Z",
                "1600-01-01T10:00:00.000Z",
            );
            let mut rule = json!({
                "frequency": frequency, "interval": 1, "count": count, "timezone": "UTC",
                "byMonthDay": (1..=31).collect::<Vec<_>>()
            });
            if frequency == "yearly" {
                rule["byMonth"] = json!([1]);
            }
            request.recurrence = Some(rule.to_string());
            create_event(&mut owner, &request).await;
        }
    }
    let mut request = encrypted_event(
        &calendar,
        "1600-01-01T09:00:00.000Z",
        "1600-01-01T10:00:00.000Z",
    );
    request.recurrence =
        Some(r#"{"frequency":"monthly","interval":1,"count":5125,"timezone":"UTC"}"#.into());
    let active = create_event(&mut owner, &request).await;
    let list = list_events(
        &mut owner,
        "2027-01-01T00:00:00.000Z",
        "2027-02-01T00:00:00.000Z",
    )
    .await;
    assert_eq!(list.events.len(), 1);
    assert_eq!(list.events[0].start.0, "2027-01-01T09:00:00.000Z");
    assert!(list.events[0].id.0.starts_with(&active.id.0));
}

#[tokio::test]
async fn biweekly_series_skip_their_off_weeks() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, SERIES_START, SERIES_END);
    request.recurrence =
        Some(r#"{"frequency":"weekly","interval":2,"byWeekDay":[1,3],"timezone":"UTC"}"#.into());
    create_event(&mut owner, &request).await;
    let list = list_events(
        &mut owner,
        "2099-03-01T00:00:00.000Z",
        "2099-04-01T00:00:00.000Z",
    )
    .await;
    let starts: Vec<&str> = list.events.iter().map(|e| e.start.0.as_str()).collect();
    assert_eq!(
        starts,
        [
            "2099-03-02T09:00:00.000Z",
            "2099-03-04T09:00:00.000Z",
            "2099-03-16T09:00:00.000Z",
            "2099-03-18T09:00:00.000Z",
            "2099-03-30T09:00:00.000Z"
        ]
    );
}

#[tokio::test]
async fn scoped_edits_invite_new_attendees_with_transient_content() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    for (scope, occurrence) in [
        ("this_only", Some("2099-03-09T09:00:00.000Z")),
        ("this_and_future", Some("2099-03-23T09:00:00.000Z")),
        ("all", None),
    ] {
        let guest = format!("guest-{}@example.com", hex(6));
        let ciphertext = fake_envelope();
        let saved = edit(
            &mut owner,
            &series.id.0,
            &edit_request(
                scope,
                occurrence,
                RecurringUpdates {
                    encrypted_content: Some(ciphertext.clone()),
                    invitation_content: Some(InvitationContent {
                        invitees: vec![guest.clone()],
                        title: "Private meeting".into(),
                        description: Some("Agenda".into()),
                        location: None,
                    }),
                    participants: Some(vec![ParticipantInput {
                        email: guest.clone(),
                        display_name: None,
                        role: None,
                        status: None,
                    }]),
                    ..RecurringUpdates::default()
                },
            ),
        )
        .await;
        let mut people: Vec<(String, String)> = saved
            .participants
            .clone()
            .expect("participants")
            .into_iter()
            .map(|p| (p.email, p.role.into()))
            .collect();
        people.sort();
        let mut expected = vec![
            (guest.clone(), "attendee".to_owned()),
            (owner.email.clone(), "organizer".to_owned()),
        ];
        expected.sort();
        assert_eq!(people, expected, "{scope}");
        assert_eq!(
            stored_content(&app.db, &saved.id.0).await.encrypted_content,
            Some(ciphertext),
            "{scope}"
        );
        let leaked = count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1 \
             AND (title LIKE '%Private meeting%' OR description LIKE '%Agenda%')",
            &owner.id,
        )
        .await;
        assert_eq!(leaked, 0, "invitation content is never stored ({scope})");

        let mail = sent_mail(&app, &guest, 1).await;
        assert_eq!(mail.len(), 1, "{scope}");
        assert!(
            mail[0]
                .subject
                .starts_with("Invitation: Private meeting @ "),
            "{}",
            mail[0].subject
        );
        let ics = unfold(mail[0].ics.as_deref().expect("invite.ics"));
        assert!(ics.contains("METHOD:REQUEST\r\n"), "{ics}");
        assert!(ics.contains("SUMMARY:Private meeting\r\n"), "{ics}");
        assert!(ics.contains("DESCRIPTION:Agenda\r\n"), "{ics}");
        let uid = saved
            .external_id
            .clone()
            .unwrap_or_else(|| format!("{}@solace-calendar.local", saved.id));
        assert!(ics.contains(&format!("UID:{uid}\r\n")), "{ics}");
        assert!(ics.contains(&format!("mailto:{guest}\r\n")), "{ics}");
    }
}

#[tokio::test]
async fn a_split_off_event_mails_only_the_guests_the_client_names() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    for (scope, occurrence) in [
        ("this_only", "2099-03-09T09:00:00.000Z"),
        ("this_and_future", "2099-03-23T09:00:00.000Z"),
    ] {
        let invited = format!("invited-{}@example.com", hex(6));
        let planted = format!("planted-{}@example.com", hex(6));
        let guest = |email: &str| ParticipantInput {
            email: email.into(),
            display_name: None,
            role: None,
            status: None,
        };
        let saved = edit(
            &mut owner,
            &series.id.0,
            &edit_request(
                scope,
                Some(occurrence),
                RecurringUpdates {
                    invitation_content: Some(InvitationContent {
                        invitees: vec![invited.clone()],
                        title: "Private meeting".into(),
                        description: None,
                        location: None,
                    }),
                    participants: Some(vec![guest(&invited), guest(&planted)]),
                    ..RecurringUpdates::default()
                },
            ),
        )
        .await;
        assert_eq!(saved.participants.map(|people| people.len()), Some(3));
        assert_eq!(sent_mail(&app, &invited, 1).await.len(), 1, "{scope}");
        assert_no_mail(&app, &planted).await;
    }
}

#[tokio::test]
async fn an_edit_whose_guests_cannot_be_stored_changes_nothing() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;
    for (scope, occurrence) in [
        ("this_only", Some("2099-03-09T09:00:00.000Z")),
        ("this_and_future", Some("2099-03-23T09:00:00.000Z")),
        ("all", None),
    ] {
        let request = edit_request(
            scope,
            occurrence,
            RecurringUpdates {
                start: Some("2099-03-02T11:00:00.000Z".into()),
                end: Some("2099-03-02T12:00:00.000Z".into()),
                participants: Some(vec![ParticipantInput {
                    email: "guest@example.com".into(),
                    // Postgres stores no NUL, so the guest is refused after the event was written.
                    display_name: Some("Gu\u{0}est".into()),
                    role: None,
                    status: None,
                }]),
                ..RecurringUpdates::default()
            },
        );
        ok(owner
            .put(
                &format!("/api/recurring/event/{}", series.id),
                to_json(&request),
            )
            .await
            .expect_status(500));
        assert_eq!(
            row_snapshot(&app.db, "calendar_event", &series.id.0).await,
            before,
            "{scope}"
        );
        let rows = count(
            &app.db,
            "SELECT (SELECT count(*) FROM calendar_event WHERE user_id = $1) \
             + (SELECT count(*) FROM recurrence_exception)",
            &owner.id,
        )
        .await;
        assert_eq!(
            rows, 1,
            "neither a new event nor an exception is left ({scope})"
        );
    }
}

#[tokio::test]
async fn detached_occurrences_inherit_attendees_without_new_invitations() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let guest = format!("guest-{}@example.com", hex(6));
    let mut request = encrypted_event(&calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(WEEKLY_FIVE.into());
    request.participants = Some(vec![ParticipantInput {
        email: guest.clone(),
        display_name: None,
        role: None,
        status: Some(ParticipantStatus::Accepted),
    }]);
    request.invitation_content = Some(InvitationContent {
        invitees: vec![guest.clone()],
        title: "Weekly sync".into(),
        description: None,
        location: None,
    });
    let series = create_event(&mut owner, &request).await;
    assert_eq!(sent_mail(&app, &guest, 1).await.len(), 1);

    let detached = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-09T09:00:00.000Z"),
            RecurringUpdates {
                start: Some("2099-03-09T11:00:00.000Z".into()),
                ..RecurringUpdates::default()
            },
        ),
    )
    .await;
    let mut people: Vec<(String, String, String, String)> = detached
        .participants
        .clone()
        .expect("participants")
        .into_iter()
        .map(|p| (p.email, p.display_name, p.role.into(), p.status.into()))
        .collect();
    people.sort();
    let mut expected = vec![
        (
            guest.clone(),
            guest.clone(),
            "attendee".to_owned(),
            "accepted".to_owned(),
        ),
        (
            owner.email.clone(),
            owner.name.clone(),
            "organizer".to_owned(),
            "accepted".to_owned(),
        ),
    ];
    expected.sort();
    assert_eq!(people, expected);
    tokio::time::sleep(std::time::Duration::from_millis(750)).await;
    assert_eq!(
        sent_mail(&app, &guest, 1).await.len(),
        1,
        "the copy does not re-invite"
    );
}

#[tokio::test]
async fn deleting_one_occurrence_records_a_deleted_exception() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let path = |occurrence: &str| {
        format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate={occurrence}",
            series.id
        )
    };
    let deleted: RecurringDeleted = ok(owner
        .delete(&path("2099-03-09T09:00:00.000Z"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        RecurringDeleted {
            success: true,
            message: "Single occurrence deleted successfully".into(),
            deleted_event_id: series.id.clone(),
            action: RecurringDeleteAction::DeleteOccurrence,
            trash_id: None,
        }
    );
    ok(owner
        .delete(&path("2099-03-09T09:00:00.000Z"))
        .await
        .expect_status(200));

    let detached = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-16T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;
    ok(owner
        .delete(&path("2099-03-16T09:00:00.000Z"))
        .await
        .expect_status(200));
    assert_eq!(
        exceptions(&app, &series.id.0).await,
        [
            (
                "2099-03-09T09:00:00.000Z".to_owned(),
                "deleted".to_owned(),
                None
            ),
            (
                "2099-03-16T09:00:00.000Z".to_owned(),
                "deleted".to_owned(),
                Some(detached.id.0.clone())
            ),
        ],
        "an existing modified exception turns into a deletion and keeps its link"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1",
            &detached.id.0
        )
        .await,
        1,
        "the detached row itself stays"
    );
}

#[tokio::test]
async fn deleting_this_and_future_ends_the_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let deleted: RecurringDeleted = ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=this_and_future&occurrenceDate=2099-03-23T09:00:00.000Z",
            series.id
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        RecurringDeleted {
            success: true,
            message: "Future occurrences deleted successfully".into(),
            deleted_event_id: series.id.clone(),
            action: RecurringDeleteAction::DeleteFuture,
            trash_id: None,
        }
    );
    assert_eq!(
        stored_rule(&app, &series.id.0).await.as_deref(),
        Some(
            r#"{"frequency":"weekly","interval":1,"timezone":"UTC","until":"2099-03-22T09:00:00.000Z"}"#
        )
    );
    let list = list_events(
        &mut owner,
        "2099-03-01T00:00:00.000Z",
        "2099-05-01T00:00:00.000Z",
    )
    .await;
    assert_eq!(list.events.len(), 3);
}

#[tokio::test]
async fn single_bulk_and_calendar_deletes_take_the_series_exceptions() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let doomed = insert_calendar(&app, &owner.id, "owned", false).await;
    let mut excepted = Vec::new();
    for calendar in [&calendar, &calendar, &doomed] {
        let series = weekly_series(&mut owner, calendar).await;
        ok(owner
            .delete(&format!(
                "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate=2099-03-09T09:00:00.000Z",
                series.id
            ))
            .await
            .expect_status(200));
        assert_eq!(exceptions(&app, &series.id.0).await.len(), 1);
        excepted.push(series.id.0);
    }
    ok(owner
        .delete(&format!("/api/events/{}", excepted[0]))
        .await
        .expect_status(200));
    ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [excepted[1]]}),
        )
        .await
        .expect_status(200));
    ok(owner
        .delete(&format!("/api/calendars/{doomed}"))
        .await
        .expect_status(200));
    for series in &excepted {
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE id = $1",
                series
            )
            .await,
            0
        );
        // recurrence_exception has no foreign key, so the delete removes it explicitly.
        assert_eq!(exceptions(&app, series).await.len(), 0, "{series}");
    }
}

#[tokio::test]
async fn deleting_all_removes_the_series_and_its_children() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let detached = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-09T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;
    let future = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_and_future",
            Some("2099-03-23T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;
    let grandchild = edit(
        &mut owner,
        &future.id.0,
        &edit_request(
            "this_only",
            Some("2099-03-30T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate=2099-03-16T09:00:00.000Z",
            series.id
        ))
        .await
        .expect_status(200));

    let deleted: RecurringDeleted = ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=all",
            series.id
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        RecurringDeleted {
            success: true,
            message: "Entire recurring series deleted successfully".into(),
            deleted_event_id: series.id.clone(),
            action: RecurringDeleteAction::DeleteAll,
            trash_id: deleted.trash_id.clone(),
        }
    );
    for (id, expected) in [
        (&series.id.0, 0),
        (&detached.id.0, 0),
        (&future.id.0, 1),
        (&grandchild.id.0, 1),
    ] {
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE id = $1",
                id
            )
            .await,
            expected,
            "the half a split made is a series of its own"
        );
    }
    assert_eq!(exceptions(&app, &series.id.0).await, []);
    assert_eq!(exceptions(&app, &future.id.0).await.len(), 1);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &series.id.0
        )
        .await,
        0
    );
}

#[tokio::test]
async fn delete_requests_are_validated() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let single = create_event(
        &mut owner,
        &encrypted_event(&calendar, SERIES_START, SERIES_END),
    )
    .await;
    let base = format!("/api/recurring/event/{}", series.id);
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;
    for (query, message) in [
        ("", "Required"),
        (
            "?deleteScope=nope",
            "Invalid enum value. Expected 'this_only' | 'this_and_future' | 'all', received 'nope'",
        ),
    ] {
        let error = ok(owner.delete(&format!("{base}{query}")).await.expect_error(
            400,
            "Validation Error",
            message,
        ));
        assert_eq!(error["details"]["issues"][0]["path"], json!("deleteScope"));
    }
    expect_unknown_field(
        &owner
            .delete(&format!("{base}?deleteScope=all&userId={}", other.id))
            .await,
        "userId",
    );
    for scope in ["this_only", "this_and_future"] {
        let error = ok(owner
            .delete(&format!("{base}?deleteScope={scope}"))
            .await
            .expect_error(
                400,
                "Validation Error",
                &format!("Occurrence date is required for '{scope}' delete"),
            ));
        assert_eq!(error["details"], json!({"field": "occurrenceDate"}));
    }
    ok(owner
        .delete(&format!("{base}?deleteScope=this_only&occurrenceDate=nonsense"))
        .await
        .expect_error(
            500,
            "Internal Server Error",
            "An unexpected error occurred. If this keeps happening, contact support and include the request id.",
        ));
    for (query, field) in [
        (
            "all&detachedEventId=x&expectedUpdatedAt=2099-03-09T09:00:00.000Z",
            "detachedEventId",
        ),
        ("this_only&detachedEventId=x", "expectedUpdatedAt"),
        (
            "this_only&expectedUpdatedAt=2099-03-09T09:00:00.000Z",
            "expectedUpdatedAt",
        ),
        (
            "this_only&detachedEventId=x&expectedUpdatedAt=yesterday",
            "expectedUpdatedAt",
        ),
        (
            "this_and_future&detachedEventId=x&expectedUpdatedAt=2099-03-09T09:00:00.000Z",
            "expectedUpdatedAt",
        ),
    ] {
        let refused = ok(owner
            .delete(&format!(
                "{base}?occurrenceDate=2099-03-09T09:00:00.000Z&deleteScope={query}"
            ))
            .await
            .expect_status(400));
        let error: Value = ok(refused.dto());
        assert_eq!(
            error["details"]["issues"][0]["path"],
            json!(field),
            "{query}"
        );
    }
    for scope in ["all", "this_only&occurrenceDate=2099-03-09T09:00:00.000Z"] {
        ok(owner
            .delete(&format!(
                "/api/recurring/event/{}?deleteScope={scope}",
                single.id
            ))
            .await
            .expect_error(409, "Conflict", NO_LONGER_REPEATS));
        ok(other
            .delete(&format!("{base}?deleteScope={scope}"))
            .await
            .expect_event_not_found());
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
    assert_eq!(exceptions(&app, &series.id.0).await, []);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1",
            &single.id.0
        )
        .await,
        1
    );
}

async fn bound_series(user: &mut TestUser, calendar: &str) -> Event {
    let mut request = encrypted_event(calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(WEEKLY_FIVE.into());
    create_event(user, &request).await
}

#[tokio::test]
async fn a_detached_occurrence_takes_the_client_proposed_id_with_its_own_content() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = bound_series(&mut owner, &calendar).await;
    let child_id = hex(16);
    let content = fake_envelope();
    let mut request = edit_request(
        "this_only",
        Some("2099-03-16T09:00:00.000Z"),
        RecurringUpdates {
            encrypted_content: Some(content.clone()),
            encryption_key_version: Some(2),
            ..RecurringUpdates::default()
        },
    );
    request.new_event_id = Some(child_id.clone().into());

    let detached = edit(&mut owner, &series.id.0, &request).await;
    assert_eq!(detached.id.0, child_id);
    let stored = stored_content(&app.db, &child_id).await;
    assert_eq!(
        (stored.encrypted_content, stored.encryption_key_version),
        (Some(content), 2)
    );
    assert_eq!(
        exceptions(&app, &series.id.0).await,
        vec![(
            "2099-03-16T09:00:00.000Z".to_owned(),
            "modified".to_owned(),
            Some(child_id)
        )]
    );
}

#[tokio::test]
async fn a_child_row_needs_its_own_id_and_content_bound_to_it() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = bound_series(&mut owner, &calendar).await;
    let path = format!("/api/recurring/event/{}", series.id);
    let moved = RecurringUpdates {
        start: Some("2099-03-16T14:00:00.000Z".into()),
        end: Some("2099-03-16T15:00:00.000Z".into()),
        ..RecurringUpdates::default()
    };

    for scope in ["this_only", "this_and_future"] {
        let mut without_content =
            edit_request(scope, Some("2099-03-16T09:00:00.000Z"), moved.clone());
        without_content.updates.encrypted_content = None;
        let mut without_id = edit_request(scope, Some("2099-03-16T09:00:00.000Z"), moved.clone());
        without_id.new_event_id = None;
        for request in [without_content, without_id] {
            let refused = owner.put(&path, to_json(&request)).await;
            ok(refused.expect_error(
                409,
                "Conflict",
                "Update the app to edit one occurrence of this event.",
            ));
        }
        let mut unbound = edit_request(scope, Some("2099-03-16T09:00:00.000Z"), moved.clone());
        unbound.updates.encryption_key_version = Some(1);
        ok(owner.put(&path, to_json(&unbound)).await.expect_error(
            409,
            "Conflict",
            "Update the app to save this event.",
        ));
    }
    assert_eq!(
        stored_rule(&app, &series.id.0).await.as_deref(),
        Some(WEEKLY_FIVE),
        "a refused split leaves the series whole"
    );
    assert!(exceptions(&app, &series.id.0).await.is_empty());
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
            &series.id.0,
        )
        .await,
        0
    );

    let downgrade = edit_request(
        "all",
        None,
        RecurringUpdates {
            encrypted_content: Some(fake_envelope()),
            encryption_key_version: Some(1),
            ..RecurringUpdates::default()
        },
    );
    ok(owner.put(&path, to_json(&downgrade)).await.expect_error(
        409,
        "Conflict",
        "Update the app to save this event.",
    ));
}

#[tokio::test]
async fn a_malformed_child_id_is_refused() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = bound_series(&mut owner, &calendar).await;
    let mut request = edit_request(
        "this_only",
        Some("2099-03-16T09:00:00.000Z"),
        RecurringUpdates::default(),
    );
    request.new_event_id = Some("not-a-client-id".to_owned().into());
    let response = owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            to_json(&request),
        )
        .await;
    assert_eq!(response.status.as_u16(), 400);
}

/// Every event of March and April 2099 by id and times, a generated occurrence told apart from a row of its own.
async fn listed(user: &mut TestUser) -> Vec<(String, String, bool)> {
    list_events(user, "2099-03-01T00:00:00.000Z", "2099-04-30T00:00:00.000Z")
        .await
        .events
        .into_iter()
        .map(|event| {
            let own_row = event.recurrence.is_none();
            (event.start.0, event.end.0, own_row)
        })
        .collect()
}

fn times(start: &str, end: &str) -> RecurringUpdates {
    RecurringUpdates {
        start: Some(start.into()),
        end: Some(end.into()),
        ..RecurringUpdates::default()
    }
}

#[tokio::test]
async fn moving_all_occurrences_takes_the_one_it_was_made_on_along() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let detach = |occurrence: &str, start: &str, end: &str| {
        edit_request("this_only", Some(occurrence), times(start, end))
    };
    let other = edit(
        &mut owner,
        &series.id.0,
        &detach(
            "2099-03-09T09:00:00.000Z",
            "2099-03-09T15:00:00.000Z",
            "2099-03-09T16:00:00.000Z",
        ),
    )
    .await;
    let dragged = edit(
        &mut owner,
        &series.id.0,
        &detach(
            "2099-03-16T09:00:00.000Z",
            "2099-03-16T12:00:00.000Z",
            "2099-03-16T13:00:00.000Z",
        ),
    )
    .await;
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate=2099-03-23T09:00:00.000Z",
            series.id
        ))
        .await
        .expect_status(200));

    let mut request = edit_request(
        "all",
        None,
        RecurringUpdates {
            timezone: Some("Europe/Paris".into()),
            ..times("2099-03-03T10:00:00.000Z", "2099-03-03T11:30:00.000Z")
        },
    );
    request.moved_occurrence = Some(MovedOccurrence {
        event_id: dragged.id.clone(),
        start: "2099-03-17T13:00:00.000Z".into(),
        end: "2099-03-17T14:00:00.000Z".into(),
    });
    let moved = edit(&mut owner, &series.id.0, &request).await;
    assert_eq!(moved.id, series.id, "the answer is the series");

    let at = |start: &str, end: &str, own_row| (start.to_owned(), end.to_owned(), own_row);
    assert_eq!(
        listed(&mut owner).await,
        [
            at(
                "2099-03-03T10:00:00.000Z",
                "2099-03-03T11:30:00.000Z",
                false
            ),
            at("2099-03-09T15:00:00.000Z", "2099-03-09T16:00:00.000Z", true),
            at("2099-03-17T13:00:00.000Z", "2099-03-17T14:00:00.000Z", true),
            at(
                "2099-03-31T10:00:00.000Z",
                "2099-03-31T11:30:00.000Z",
                false
            ),
        ],
        "the dragged one moves, the other keeps its times, and neither those two nor the deleted one is listed a second time on its new day"
    );
    assert_eq!(
        exceptions(&app, &series.id.0).await,
        [
            (
                "2099-03-10T10:00:00.000Z".to_owned(),
                "modified".to_owned(),
                Some(other.id.0.clone())
            ),
            (
                "2099-03-17T10:00:00.000Z".to_owned(),
                "modified".to_owned(),
                Some(dragged.id.0.clone())
            ),
            (
                "2099-03-24T10:00:00.000Z".to_owned(),
                "deleted".to_owned(),
                None
            ),
        ]
    );
    let stored: (String, String) =
        sqlx::query_as("SELECT timezone, encrypted_content FROM calendar_event WHERE id = $1")
            .bind(&dragged.id.0)
            .fetch_one(&app.db)
            .await
            .expect("the dragged occurrence");
    assert_eq!(stored.0, "Europe/Paris");
    assert_eq!(
        Some(stored.1),
        dragged.encrypted_content,
        "its own content stays"
    );
}

#[tokio::test]
async fn weekly_exceptions_can_trade_places_when_a_series_moves_a_week() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    for day in ["09", "16"] {
        ok(owner
            .delete(&format!(
                "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate=2099-03-{day}T09:00:00.000Z",
                series.id
            ))
            .await
            .expect_status(200));
    }
    let week_later = times("2099-03-09T09:00:00.000Z", "2099-03-09T10:30:00.000Z");
    edit(
        &mut owner,
        &series.id.0,
        &edit_request("all", None, week_later),
    )
    .await;
    let starts: Vec<String> = listed(&mut owner).await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        starts,
        [
            "2099-03-09T09:00:00.000Z",
            "2099-03-30T09:00:00.000Z",
            "2099-04-06T09:00:00.000Z"
        ],
        "the second and third occurrence stay deleted"
    );

    let renamed = RecurringUpdates {
        encrypted_content: Some(fake_envelope()),
        ..RecurringUpdates::default()
    };
    let before = exceptions(&app, &series.id.0).await;
    edit(
        &mut owner,
        &series.id.0,
        &edit_request("all", None, renamed),
    )
    .await;
    assert_eq!(exceptions(&app, &series.id.0).await, before);
}

#[tokio::test]
async fn only_an_occurrence_of_the_series_moves_along_with_it() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut stranger = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let path = format!("/api/recurring/event/{}", series.id);
    let foreign_calendar = calendar_id(&mut stranger, "Work").await;
    let foreign_series = weekly_series(&mut stranger, &foreign_calendar).await;
    let occurrence = || {
        edit_request(
            "this_only",
            Some("2099-03-16T09:00:00.000Z"),
            RecurringUpdates::default(),
        )
    };
    let foreign = edit(&mut stranger, &foreign_series.id.0, &occurrence()).await;
    let own = edit(&mut owner, &series.id.0, &occurrence()).await;
    let single = create_event(
        &mut owner,
        &encrypted_event(&calendar, SERIES_START, SERIES_END),
    )
    .await;
    let half = edit(
        &mut owner,
        &series.id.0,
        &edit_request(
            "this_and_future",
            Some("2099-03-30T09:00:00.000Z"),
            RecurringUpdates::default(),
        ),
    )
    .await;

    let moved = |event_id: &str, start: &str, end: &str| {
        let mut request = edit_request(
            "all",
            None,
            times("2099-03-03T09:00:00.000Z", "2099-03-03T10:30:00.000Z"),
        );
        request.moved_occurrence = Some(MovedOccurrence {
            event_id: event_id.to_owned().into(),
            start: start.into(),
            end: end.into(),
        });
        to_json(&request)
    };
    let (start, end) = ("2099-03-17T09:00:00.000Z", "2099-03-17T10:30:00.000Z");
    let ids = [
        &foreign.id,
        &foreign_series.id,
        &single.id,
        &half.id,
        &series.id,
    ];
    let mut snapshots = Vec::new();
    for id in ids.iter().chain([&&own.id]) {
        snapshots.push(row_snapshot(&app.db, "calendar_event", &id.0).await);
    }
    for id in ids {
        let refused = owner.put(&path, moved(&id.0, start, end)).await;
        assert_eq!(refused.status.as_u16(), 404, "{id}");
    }
    let refused = owner.put(&path, moved(&own.id.0, end, start)).await;
    ok(refused.expect_error(400, "Validation Error", "End time must be after start time"));
    let refused = owner.put(&path, moved(&own.id.0, "nonsense", end)).await;
    assert_eq!(refused.status.as_u16(), 400);
    let mut unknown = moved(&own.id.0, start, end);
    unknown["movedOccurrence"]["userId"] = json!(stranger.id);
    assert_eq!(owner.put(&path, unknown).await.status.as_u16(), 400);
    for (id, before) in ids.iter().chain([&&own.id]).zip(snapshots) {
        assert_eq!(
            row_snapshot(&app.db, "calendar_event", &id.0).await,
            before,
            "a refused move changes neither the series nor another row"
        );
    }
}

/// `(due, title, lead)` of an event's reminders.
async fn reminders(app: &TestApp, event: &str) -> Vec<(String, Option<String>, Option<String>)> {
    sqlx::query_as(
        "SELECT to_char(notification_time, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), encrypted_display_title, \
         encrypted_lead FROM event_notification WHERE event_id = $1 ORDER BY minutes_before",
    )
    .bind(event)
    .fetch_all(&app.db)
    .await
    .expect("reminders")
}

#[tokio::test]
async fn reminders_follow_a_moved_series_and_the_occurrence_dragged_with_it() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let mut detached = Vec::new();
    for day in ["09", "16"] {
        let date = format!("2099-03-{day}T09:00:00.000Z");
        let request = edit_request("this_only", Some(&date), RecurringUpdates::default());
        detached.push(edit(&mut owner, &series.id.0, &request).await.id.0);
    }
    let (title, lead) = (title_ciphertext(), lead_ciphertext('a'));
    for id in detached.iter().chain([&series.id.0]) {
        ok(owner
            .put(
                &format!("/api/notifications/event/{id}"),
                json!({
                    "notifications": [{
                        "notificationType": "email",
                        "minutesBefore": 10,
                        "isEnabled": true,
                        "encryptedLead": lead,
                    }],
                    "encryptedDisplayTitle": title,
                }),
            )
            .await
            .expect_status(200));
    }
    let due = |time: &str| vec![(time.to_owned(), Some(title.clone()), Some(lead.clone()))];

    let mut request = edit_request(
        "all",
        None,
        times("2099-03-03T11:00:00.000Z", "2099-03-03T12:30:00.000Z"),
    );
    request.moved_occurrence = Some(MovedOccurrence {
        event_id: detached[1].clone().into(),
        start: "2099-03-17T11:00:00.000Z".into(),
        end: "2099-03-17T12:30:00.000Z".into(),
    });
    edit(&mut owner, &series.id.0, &request).await;

    assert_eq!(
        reminders(&app, &series.id.0).await,
        due("2099-03-03T10:50:00.000Z")
    );
    assert_eq!(
        reminders(&app, &detached[1]).await,
        due("2099-03-17T10:50:00.000Z")
    );
    assert_eq!(
        reminders(&app, &detached[0]).await,
        due("2099-03-09T08:50:00.000Z"),
        "an occurrence that keeps its time keeps its reminder"
    );
}

#[tokio::test]
async fn a_series_moved_into_the_past_and_back_keeps_its_reminder() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let (title, lead) = (title_ciphertext(), lead_ciphertext('a'));
    ok(owner
        .put(
            &format!("/api/notifications/event/{}", series.id),
            json!({
                "notifications": [{
                    "notificationType": "email",
                    "minutesBefore": 10,
                    "isEnabled": true,
                    "encryptedLead": lead,
                }],
                "encryptedDisplayTitle": title,
            }),
        )
        .await
        .expect_status(200));
    let unsent = async || {
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM event_notification WHERE event_id = $1 AND NOT is_sent",
        )
        .bind(&series.id.0)
        .fetch_one(&app.db)
        .await
        .unwrap()
    };
    let stored = reminders(&app, &series.id.0).await;

    let past = times("2020-03-02T09:00:00.000Z", "2020-03-02T10:00:00.000Z");
    edit(&mut owner, &series.id.0, &edit_request("all", None, past)).await;
    assert_eq!(unsent().await, 0, "nothing is due for a past event");

    let back = times(SERIES_START, SERIES_END);
    edit(&mut owner, &series.id.0, &edit_request("all", None, back)).await;
    assert_eq!(reminders(&app, &series.id.0).await, stored);
    assert_eq!(unsent().await, 1);
}

#[tokio::test]
async fn a_running_series_reminds_of_its_next_occurrence() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let day = 24 * 60 * 60;
    // Weekly since 13 days ago, so the next two occurrences are tomorrow and in eight days.
    let mut request = encrypted_event(
        &calendar,
        &iso_from_now(&app.db, -13 * day).await,
        &iso_from_now(&app.db, -13 * day + 3600).await,
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"timezone":"UTC"}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    let saved = ok(owner
        .put(
            &format!("/api/notifications/event/{series}"),
            json!({"notifications": [{"notificationType": "email", "minutesBefore": 10, "isEnabled": true}]}),
        )
        .await
        .expect_status(200).and_then(|r| r.json::<Value>()));
    assert_eq!(saved["data"]["created"], 1, "{saved}");
    let pending = async |event: &str| {
        sqlx::query_scalar::<_, i32>(
            "SELECT ROUND(EXTRACT(EPOCH FROM notification_time - (now() AT TIME ZONE 'UTC')) / 86400)::int \
             FROM event_notification WHERE event_id = $1 AND NOT is_sent",
        )
        .bind(event)
        .fetch_all(&app.db)
        .await
        .expect("pending")
    };
    assert_eq!(pending(&series).await, [1]);

    let events = list_events(
        &mut owner,
        &iso_from_now(&app.db, 0).await,
        &iso_from_now(&app.db, 9 * day).await,
    )
    .await
    .events;
    let dates: Vec<&str> = events.iter().map(|event| event.start.0.as_str()).collect();
    let mut moved = edit_request("this_only", Some(dates[0]), RecurringUpdates::default());
    moved.updates.start = Some(iso_from_now(&app.db, 2 * day).await);
    moved.updates.end = Some(iso_from_now(&app.db, 2 * day + 3600).await);
    let own = edit(&mut owner, &series, &moved).await;
    assert_eq!(
        pending(&own.id.0).await,
        [2],
        "it reminds of the time it was moved to"
    );

    let split = edit_request(
        "this_and_future",
        Some(dates[1]),
        RecurringUpdates::default(),
    );
    let half = edit(&mut owner, &series, &split).await;
    assert_eq!(pending(&half.id.0).await, [8]);

    let daily = RecurringUpdates {
        recurrence: Some(r#"{"frequency":"daily","interval":3,"timezone":"UTC"}"#.into()),
        ..Default::default()
    };
    edit(&mut owner, &series, &edit_request("all", None, daily)).await;
    assert_eq!(
        pending(&series).await,
        [2],
        "another rule has another next date"
    );

    sqlx::query("UPDATE event_notification SET notification_time = created_at + interval '1 ms' WHERE event_id = $1")
        .bind(&series)
        .execute(&app.db)
        .await
        .expect("overdue");
    let deleted = ok(owner
        .delete(&format!("/api/events/{series}"))
        .await
        .expect_status(200)
        .and_then(|r| r.json::<Value>()));
    let entry = deleted["trashId"].as_str().expect("an entry").to_owned();
    ok(owner
        .post(&format!("/api/events/trash/{entry}/restore"), json!({}))
        .await
        .expect_status(200));
    assert_eq!(
        pending(&series).await.len(),
        1,
        "the worker moves it on from the date it missed in the trash"
    );
}

#[tokio::test]
async fn a_series_cannot_be_made_to_end_before_it_starts() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let before = row_snapshot(&app.db, "calendar_event", &series.id.0).await;
    let only = |start: Option<&str>, end: Option<&str>| RecurringUpdates {
        start: start.map(str::to_owned),
        end: end.map(str::to_owned),
        ..RecurringUpdates::default()
    };
    for updates in [
        only(Some(SERIES_END), Some(SERIES_START)),
        only(Some(SERIES_END), None),
        only(None, Some("2099-03-02T08:00:00.000Z")),
    ] {
        let refused = owner
            .put(
                &format!("/api/recurring/event/{}", series.id),
                to_json(&edit_request("all", None, updates)),
            )
            .await;
        ok(refused.expect_error(400, "Validation Error", "End time must be after start time"));
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        before
    );
}

#[tokio::test]
async fn a_child_is_never_made_from_a_series_that_moved_while_it_was_saved() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    for scope in ["this_only", "this_and_future"] {
        let series = weekly_series(&mut owner, &calendar).await.id.0;
        // This transaction stands in for a move that is still being stored.
        let mut moving = app.db.begin().await.expect("transaction");
        let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *moving)
            .await
            .expect("backend pid");
        sqlx::query(
            "UPDATE calendar_event SET start = start + interval '1 day', \"end\" = \"end\" + interval '1 day' \
             WHERE id = $1",
        )
        .bind(&series)
        .execute(&mut *moving)
        .await
        .expect("move the series");
        let mut twin = owner.agent.clone();
        let path = format!("/api/recurring/event/{series}");
        let body = to_json(&edit_request(
            scope,
            Some("2099-03-16T09:00:00.000Z"),
            RecurringUpdates::default(),
        ));
        let edit = tokio::spawn(async move { twin.put(&path, body).await });
        until_blocked(&app.db, pid, &edit).await;
        moving.commit().await.expect("commit");

        let refused = ok(edit.await.expect("edit task"));
        ok(refused.expect_error(
            409,
            "Conflict",
            "This event was just changed. Open it again and retry.",
        ));
        assert_eq!(
            count(
                &app.db,
                "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
                &series,
            )
            .await,
            0,
            "{scope}"
        );
        assert_eq!(
            stored_rule(&app, &series).await.as_deref(),
            Some(WEEKLY_FIVE),
            "{scope}"
        );
    }
}

#[tokio::test]
async fn a_delete_waits_for_a_move_of_its_series_instead_of_being_lost_in_it() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    for scope in ["this_only", "this_and_future"] {
        for moves in [false, true] {
            let series = weekly_series(&mut owner, &calendar).await.id.0;
            // This transaction stands in for an edit of the series that has read its exceptions.
            let mut editing = app.db.begin().await.expect("transaction");
            let pid: i32 = sqlx::query_scalar(
                "SELECT pg_backend_pid() FROM calendar_event WHERE id = $1 FOR UPDATE",
            )
            .bind(&series)
            .fetch_one(&mut *editing)
            .await
            .expect("series lock");
            let mut twin = owner.agent.clone();
            let path = format!(
                "/api/recurring/event/{series}?deleteScope={scope}&occurrenceDate=2099-03-16T09:00:00.000Z"
            );
            let delete = tokio::spawn(async move { twin.delete(&path).await });
            until_blocked(&app.db, pid, &delete).await;
            assert!(!delete.is_finished(), "{scope} went past the series lock");
            if moves {
                sqlx::query(
                    "UPDATE calendar_event SET start = start + interval '1 day', \"end\" = \"end\" + interval '1 day' \
                     WHERE id = $1",
                )
                .bind(&series)
                .execute(&mut *editing)
                .await
                .expect("move the series");
            }
            editing.commit().await.expect("commit");
            let answer = ok(delete.await.expect("delete task"));

            let left: Vec<String> = exceptions(&app, &series)
                .await
                .into_iter()
                .map(|e| e.0)
                .collect();
            let rule = stored_rule(&app, &series).await;
            if moves {
                ok(answer.expect_error(
                    409,
                    "Conflict",
                    "This event was just changed. Open it again and retry.",
                ));
                assert_eq!(
                    (left.len(), rule.as_deref()),
                    (0, Some(WEEKLY_FIVE)),
                    "{scope}"
                );
            } else {
                ok(answer.expect_status(200));
                if scope == "this_only" {
                    assert_eq!(left, ["2099-03-16T09:00:00.000Z"]);
                } else {
                    assert_ne!(rule.as_deref(), Some(WEEKLY_FIVE));
                }
            }
        }
    }
}

const CHANGED_AGAIN: &str = "This event was changed again, so this can't be undone.";

#[tokio::test]
async fn an_undone_occurrence_belongs_to_its_series_again() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut stranger = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let date = "2099-03-09T09:00:00.000Z";
    let later = times("2099-03-09T10:00:00.000Z", "2099-03-09T11:30:00.000Z");
    let made = edit(
        &mut owner,
        &series.id.0,
        &edit_request("this_only", Some(date), later),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    ok(owner
        .put(
            &format!("/api/notifications/event/{}", made.id),
            json!({"notifications": [{"notificationType": "email", "minutesBefore": 10, "isEnabled": true}]}),
        )
        .await
        .expect_status(200));
    let undo = |date: &str, id: &str, version: &str| {
        format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate={date}&detachedEventId={id}&expectedUpdatedAt={version}",
            series.id
        )
    };
    let current: Event = ok(owner
        .get(&format!("/api/events/{}", made.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let version = current.updated_at.0.as_str();
    let stored = exceptions(&app, &series.id.0).await;
    for (path, why) in [
        (
            undo(date, &made.id.0, &made.updated_at.0),
            "a reminder set since",
        ),
        (undo(date, &series.id.0, version), "another event"),
        (
            undo("2099-03-16T09:00:00.000Z", &made.id.0, version),
            "an exception that moved",
        ),
    ] {
        let refused = owner.delete(&path).await;
        ok(refused.expect_error(409, "Conflict", CHANGED_AGAIN));
        assert_eq!(exceptions(&app, &series.id.0).await, stored, "{why}");
    }
    ok(stranger
        .delete(&undo(date, &made.id.0, version))
        .await
        .expect_event_not_found());

    for sent in ["first", "again because the answer was lost"] {
        let undone: RecurringDeleted = ok(owner
            .delete(&undo(date, &made.id.0, version))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(
            (undone.action, undone.trash_id),
            (RecurringDeleteAction::RestoreOccurrence, None),
            "{sent}"
        );
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &made.id.0).await,
        None
    );
    assert_eq!(reminders(&app, &made.id.0).await, []);
    assert_eq!(exceptions(&app, &series.id.0).await, []);

    let moved = times("2099-03-02T11:00:00.000Z", "2099-03-02T12:30:00.000Z");
    edit(&mut owner, &series.id.0, &edit_request("all", None, moved)).await;
    let starts: Vec<String> = listed(&mut owner).await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        starts,
        ["02", "09", "16", "23", "30"].map(|day| format!("2099-03-{day}T11:00:00.000Z")),
        "the undone occurrence moves with the others"
    );
}

#[tokio::test]
async fn an_undo_leaves_a_series_changed_since_alone() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let path = format!("/api/recurring/event/{}", series.id);
    let at = |hour: &str| {
        times(
            &format!("2099-03-02T{hour}:00:00.000Z"),
            &format!("2099-03-02T{hour}:30:00.000Z"),
        )
    };
    let undo = |version: &str| {
        let mut body = to_json(&edit_request("all", None, at("09")));
        body["expectedUpdatedAt"] = json!(version);
        body
    };
    let first = edit(
        &mut owner,
        &series.id.0,
        &edit_request("all", None, at("10")),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    let second = edit(
        &mut owner,
        &series.id.0,
        &edit_request("all", None, at("12")),
    )
    .await;
    let stored = row_snapshot(&app.db, "calendar_event", &series.id.0).await;

    let stale = owner.put(&path, undo(&first.updated_at.0)).await;
    ok(stale.expect_error(409, "Conflict", CHANGED_AGAIN));
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &series.id.0).await,
        stored
    );

    let mut versions = Vec::new();
    for _sent_again in [false, true] {
        let undone: Event = ok(owner
            .put(&path, undo(&second.updated_at.0))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(undone.start.0, SERIES_START);
        versions.push(undone.updated_at.0);
    }
    assert_eq!(versions[0], versions[1], "the second one changes nothing");
}

/// Makes the occurrence of `date` a row of its own at these times.
async fn detach(user: &mut TestUser, series: &str, date: &str, start: &str, end: &str) -> Event {
    let request = edit_request("this_only", Some(date), times(start, end));
    edit(user, series, &request).await
}

async fn parent_of(app: &TestApp, id: &str) -> Option<String> {
    let parent = "SELECT parent_event_id FROM calendar_event WHERE id = $1";
    let found = sqlx::query_scalar(parent).bind(id).fetch_optional(&app.db);
    found.await.expect("parent").flatten()
}

async fn starts(user: &mut TestUser) -> Vec<String> {
    listed(user).await.into_iter().map(|e| e.0).collect()
}

fn on(day: &str, hour: &str) -> String {
    format!("2099-{day}T{hour}:00:00.000Z")
}

#[tokio::test]
async fn a_series_that_no_longer_repeats_stays_listed_once() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let calendar = calendar_id(&mut user, "Work").await;
    let end_repeating = || RecurringUpdates {
        recurrence: Some(String::new()),
        ..RecurringUpdates::default()
    };

    let series = weekly_series(&mut user, &calendar).await.id.0;
    let days = starts(&mut user).await;
    let own = |day: &str| {
        (
            format!("{day}T14:00:00.000Z"),
            format!("{day}T15:00:00.000Z"),
        )
    };
    let (second, fourth) = (own(&days[1][..10]), own(&days[3][..10]));
    let early = detach(&mut user, &series, &days[1], &second.0, &second.1).await;
    let late = detach(&mut user, &series, &days[3], &fourth.0, &fourth.1).await;
    let future = edit_request("this_and_future", Some(&days[2]), end_repeating());
    let last = edit(&mut user, &series, &future).await;
    let left = [&days[0], &second.0, &days[2], &fourth.0].map(String::clone);
    assert_eq!(starts(&mut user).await, left);

    let all = edit_request("all", None, end_repeating());
    edit(&mut user, &series, &all).await;
    assert_eq!(starts(&mut user).await, left);
    for id in [&series, &last.id.0, &early.id.0, &late.id.0] {
        assert_eq!(stored_rule(&app, id).await, None);
        assert_eq!(parent_of(&app, id).await, None);
        assert!(exceptions(&app, id).await.is_empty());
    }
}

#[tokio::test]
async fn an_undo_leaves_a_dragged_occurrence_changed_since_alone() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let (from, to) = (on("03-16", "12"), on("03-16", "13"));
    let own = detach(&mut owner, &series, &on("03-16", "09"), &from, &to).await;
    let path = format!("/api/recurring/event/{series}");
    let body = |hours: [&str; 4], version: Option<&str>| {
        let at = times(&on("03-02", hours[0]), &on("03-02", hours[1]));
        let mut request = edit_request("all", None, at);
        request.moved_occurrence = Some(MovedOccurrence {
            event_id: own.id.clone(),
            start: on("03-16", hours[2]),
            end: on("03-16", hours[3]),
        });
        request.expected_updated_at = version.map(Into::into);
        request
    };
    let (moved, back) = (["10", "11", "13", "14"], ["09", "10", "12", "13"]);

    let first = edit(&mut owner, &series, &body(moved, None)).await;
    tokio::time::sleep(Duration::from_millis(5)).await;
    ok(owner
        .put(
            &format!("/api/events/{}", own.id),
            json!({"start": on("03-16", "18"), "end": on("03-16", "19")}),
        )
        .await
        .expect_status(200));
    let undo = to_json(&body(back, Some(&first.updated_at.0)));
    let refused = owner.put(&path, undo).await;
    ok(refused.expect_error(409, "Conflict", CHANGED_AGAIN));
    let kept = starts(&mut owner).await;
    assert_eq!(kept[0], on("03-02", "10"), "the series stays as it is too");
    assert!(kept.contains(&on("03-16", "18")), "{kept:?}");

    let second = edit(&mut owner, &series, &body(moved, None)).await;
    for sent in ["first", "again because the answer was lost"] {
        let undo = to_json(&body(back, Some(&second.updated_at.0)));
        ok(owner.put(&path, undo).await.expect_status(200));
        let undone = starts(&mut owner).await;
        assert_eq!(undone[0], on("03-02", "09"), "{sent}");
        assert!(undone.contains(&on("03-16", "12")), "{sent}: {undone:?}");
    }
}

#[tokio::test]
async fn the_half_a_split_makes_owns_the_rows_of_its_occurrences() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let mut own = Vec::new();
    for day in ["03-09", "03-30"] {
        let (from, to) = (on(day, "15"), on(day, "16"));
        let row = detach(&mut owner, &series, &on(day, "09"), &from, &to).await;
        own.push(row.id.0);
    }
    let split = edit_request(
        "this_and_future",
        Some(&on("03-16", "09")),
        RecurringUpdates::default(),
    );
    let half = edit(&mut owner, &series, &split).await.id.0;
    assert_eq!(
        [
            parent_of(&app, &own[0]).await,
            parent_of(&app, &own[1]).await
        ],
        [Some(series.clone()), Some(half.clone())]
    );

    let mut all = edit_request("all", None, times(&on("03-16", "11"), &on("03-16", "12")));
    all.moved_occurrence = Some(MovedOccurrence {
        event_id: own[1].clone().into(),
        start: on("03-30", "17"),
        end: on("03-30", "18"),
    });
    edit(&mut owner, &half, &all).await;
    let both = starts(&mut owner).await;
    assert_eq!(
        both[..5],
        [
            on("03-02", "09"),
            on("03-09", "15"),
            on("03-16", "11"),
            on("03-23", "11"),
            on("03-30", "17"),
        ],
        "all occurrences of the second half move, and only those"
    );

    let half_exceptions = exceptions(&app, &half).await;
    let deleted: RecurringDeleted = ok(owner
        .delete(&format!("/api/recurring/event/{series}?deleteScope=all"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(starts(&mut owner).await, both[2..], "the second half stays");
    assert_eq!(exceptions(&app, &half).await, half_exceptions);
    let trash_id = deleted.trash_id.expect("trash id");
    ok(owner
        .post(&format!("/api/events/trash/{trash_id}/restore"), json!({}))
        .await
        .expect_status(200));
    assert_eq!(starts(&mut owner).await, both);

    ok(owner
        .delete(&format!("/api/recurring/event/{half}?deleteScope=all"))
        .await
        .expect_status(200));
    assert_eq!(
        starts(&mut owner).await,
        both[..2],
        "deleting the second half leaves none of it behind"
    );
}

#[tokio::test]
async fn both_halves_of_a_split_can_be_deleted_together() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let split = edit_request(
        "this_and_future",
        Some(&on("03-16", "09")),
        RecurringUpdates::default(),
    );
    let half = edit(&mut owner, &series, &split).await.id.0;
    ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [series, half]}),
        )
        .await
        .expect_status(200));
    assert_eq!(starts(&mut owner).await, [""; 0]);
}

#[tokio::test]
async fn splitting_at_an_occurrence_with_its_own_row_lists_it_once() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let date = on("03-16", "09");
    let guest = |email: &str| ParticipantInput {
        email: email.into(),
        display_name: None,
        role: None,
        status: Some(ParticipantStatus::Accepted),
    };
    let own_guests = RecurringUpdates {
        participants: Some(vec![guest("own-guest@example.com")]),
        ..times(&on("03-17", "12"), &on("03-17", "13"))
    };
    let own = edit(
        &mut owner,
        &series,
        &edit_request("this_only", Some(&date), own_guests),
    )
    .await
    .id;
    let (from, to) = (on("03-30", "15"), on("03-30", "16"));
    let later = detach(&mut owner, &series, &on("03-30", "09"), &from, &to).await;
    ok(owner
        .put(
            &format!("/api/notifications/event/{own}"),
            json!({
                "notifications": [{
                    "notificationType": "email",
                    "minutesBefore": 10,
                    "isEnabled": true,
                    "encryptedLead": lead_ciphertext('a'),
                }],
                "encryptedDisplayTitle": title_ciphertext(),
            }),
        )
        .await
        .expect_status(200));
    let known: Event = ok(owner
        .get(&format!("/api/events/{series}"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let named: Vec<_> = known
        .recurrence_exceptions
        .expect("the exceptions of a series")
        .into_iter()
        .map(|row| (row.exception_date.0, row.modified_event_id))
        .collect();
    assert_eq!(
        named,
        [
            (date.clone(), Some(own.clone())),
            (on("03-30", "09"), Some(later.id.clone())),
        ],
        "a client finds the date a row stands for in its series"
    );

    let mut split = edit_request(
        "this_and_future",
        Some(&date),
        times(&on("03-18", "12"), &on("03-18", "13")),
    );
    let before = starts(&mut owner).await;
    let path = format!("/api/recurring/event/{series}");
    for named in [None, Some(later.id.clone()), Some(series.clone().into())] {
        split.detached_event_id = named;
        let refused = owner.put(&path, to_json(&split)).await;
        ok(refused.expect_error(409, "Conflict", JUST_CHANGED));
        assert_eq!(starts(&mut owner).await, before);
    }
    split.detached_event_id = Some(own.clone());
    let half = edit(&mut owner, &series, &split).await;
    assert_eq!(
        starts(&mut owner).await,
        [
            on("03-02", "09"),
            on("03-09", "09"),
            on("03-18", "12"),
            on("03-25", "12"),
            on("03-30", "15"),
        ],
        "the dragged one shows once, and the later one still stands in for its own week"
    );
    assert_eq!(parent_of(&app, &own.0).await, None, "its old row is gone");
    assert_eq!(exceptions(&app, &series).await, []);
    assert_eq!(
        exceptions(&app, &half.id.0).await,
        [(
            on("04-01", "12"),
            "modified".to_owned(),
            Some(later.id.0.clone())
        )]
    );
    let mut guests = half.participants.into_iter().flatten();
    assert!(
        guests.any(|guest| guest.email == "own-guest@example.com"),
        "the occurrence's own guests come along"
    );
    assert_eq!(
        reminders(&app, &half.id.0).await,
        [("2099-03-18T11:50:00.000Z".to_owned(), None, None)],
        "the reminder comes along, without text that only opens under the old id"
    );
    let again = owner.put(&path, to_json(&split)).await;
    ok(again.expect_error(409, "Conflict", JUST_CHANGED));
}

#[tokio::test]
async fn a_split_that_keeps_the_time_keeps_that_of_the_occurrence_itself() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let date = on("03-16", "09");
    let (from, to) = (on("03-17", "12"), on("03-17", "13"));
    let own = detach(&mut owner, &series, &date, &from, &to).await;
    let mut split = edit_request("this_and_future", Some(&date), RecurringUpdates::default());
    split.detached_event_id = Some(own.id);
    let half = edit(&mut owner, &series, &split).await;
    assert_eq!((half.start.0, half.end.0), (from, to));
}

#[tokio::test]
async fn deleting_from_an_occurrence_with_its_own_row_takes_it_along() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let date = on("03-16", "09");
    let (from, to) = (on("03-17", "12"), on("03-17", "13"));
    let own = detach(&mut owner, &series, &date, &from, &to).await.id;
    let elsewhere = owner
        .delete(&format!(
            "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={}&detachedEventId={own}",
            on("03-09", "09")
        ))
        .await;
    ok(elsewhere.expect_error(409, "Conflict", JUST_CHANGED));
    assert_eq!(
        stored_rule(&app, &series).await.as_deref(),
        Some(WEEKLY_FIVE),
        "a row that stands elsewhere in its series, or in another one, changes nothing"
    );
    // A device that still showed the occurrence on its old day deleted that one, which leaves the row.
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{series}?deleteScope=this_only&occurrenceDate={date}"
        ))
        .await
        .expect_status(200));
    for sent in ["first", "again because the answer was lost"] {
        ok(owner
            .delete(&format!(
                "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={date}&detachedEventId={own}"
            ))
            .await
            .expect_status(200));
        assert_eq!(
            starts(&mut owner).await,
            [on("03-02", "09"), on("03-09", "09")],
            "{sent}"
        );
    }
    assert_eq!(exceptions(&app, &series).await, []);
}

/// A row whose series was changed without its exception following it, and the address that deletes from it on.
async fn left_behind(
    app: &TestApp,
    user: &mut TestUser,
    (before, day): (&str, &str),
    after: &str,
) -> (String, EditRecurringRequest, String) {
    let calendar = calendar_id(user, "Work").await;
    let mut request = encrypted_event(&calendar, SERIES_START, SERIES_END);
    request.recurrence = Some(before.into());
    let series = create_event(user, &request).await.id.0;
    let date = on(day, "09");
    let own = detach(user, &series, &date, &on(day, "12"), &on(day, "13")).await;
    let mut updates = times(&on("03-02", "10"), &on("03-02", "11"));
    updates.recurrence = Some(after.into());
    edit(user, &series, &edit_request("all", None, updates)).await;
    // Moved by a release that left the exceptions where they were.
    sqlx::query("UPDATE recurrence_exception SET exception_date = $1::timestamp WHERE modified_event_id = $2")
        .bind(date.trim_end_matches('Z'))
        .bind(&own.id.0)
        .execute(&app.db)
        .await
        .expect("exception date");
    let mut updates = times(&on(day, "14"), &on(day, "15"));
    updates.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":1}"#.into());
    let mut request = edit_request("this_and_future", Some(&date), updates);
    request.detached_event_id = Some(own.id.0.clone().into());
    let address = format!(
        "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={date}&detachedEventId={}",
        own.id
    );
    (series, request, address)
}

#[tokio::test]
async fn a_row_its_series_left_behind_still_splits_it() {
    let app = TestApp::spawn().await;
    let daily = r#"{"frequency":"daily","interval":1,"count":5}"#;
    let monthly = r#"{"frequency":"monthly","interval":1}"#;
    let kept_daily = vec![on("03-02", "10"), on("03-03", "10"), on("03-04", "10")];
    for (name, before, after, day, kept) in [
        ("another time", daily, daily, "03-05", kept_daily),
        (
            "another shape",
            WEEKLY_FIVE,
            monthly,
            "03-16",
            vec![on("03-02", "10")],
        ),
    ] {
        let mut owner = app.user().await;
        let (series, request, _) = left_behind(&app, &mut owner, (before, day), after).await;
        edit(&mut owner, &series, &request).await;
        let mut both = kept.clone();
        both.push(on(day, "14"));
        assert_eq!(starts(&mut owner).await, both, "{name}: edited");
        assert_eq!(exceptions(&app, &series).await, [], "{name}: edited");

        let mut owner = app.user().await;
        let (series, _, address) = left_behind(&app, &mut owner, (before, day), after).await;
        ok(owner.delete(&address).await.expect_status(200));
        assert_eq!(starts(&mut owner).await, kept, "{name}: deleted");
        assert_eq!(exceptions(&app, &series).await, [], "{name}: deleted");
    }
}

#[tokio::test]
async fn a_row_past_the_end_of_its_series_never_makes_that_longer() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let twice = r#"{"frequency":"weekly","interval":2,"count":2,"timezone":"UTC"}"#;
    let (series, request, address) =
        left_behind(&app, &mut owner, (WEEKLY_FIVE, "03-30"), twice).await;
    let refused = owner
        .put(&format!("/api/recurring/event/{series}"), to_json(&request))
        .await;
    ok(refused.expect_error(409, "Conflict", JUST_CHANGED));
    ok(owner.delete(&address).await.expect_status(200));
    assert_eq!(
        starts(&mut owner).await,
        [on("03-02", "10"), on("03-16", "10")]
    );
    assert_eq!(stored_rule(&app, &series).await.as_deref(), Some(twice));
}

#[tokio::test]
async fn deleting_from_a_row_deleted_meanwhile_leaves_its_series_alone() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let date = on("03-23", "09");
    // Moved to the time of an earlier occurrence, so the date it is shown on names that one.
    let shown = on("03-09", "09");
    let own = detach(&mut owner, &series, &date, &shown, &on("03-09", "10")).await;
    ok(owner
        .delete(&format!("/api/events/{}", own.id))
        .await
        .expect_status(200));
    let left = starts(&mut owner).await;
    for sent in [&shown, &date] {
        let stale = owner
            .delete(&format!(
                "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={sent}&detachedEventId={}",
                own.id
            ))
            .await;
        ok(stale.expect_error(409, "Conflict", JUST_CHANGED));
        assert_eq!(starts(&mut owner).await, left, "{sent}");
    }
    assert_eq!(
        stored_rule(&app, &series).await.as_deref(),
        Some(WEEKLY_FIVE)
    );
}

#[tokio::test]
async fn a_stale_request_never_brings_deleted_occurrences_back() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let path = format!("/api/recurring/event/{series}");
    let delete =
        |scope: &str, date: &str| format!("{path}?deleteScope={scope}&occurrenceDate={date}");
    ok(owner
        .delete(&delete("this_and_future", &on("03-16", "09")))
        .await
        .expect_status(200));
    let ended = stored_rule(&app, &series).await;

    for scope in ["this_and_future", "this_only"] {
        let stale = owner.delete(&delete(scope, &on("03-30", "09"))).await;
        ok(stale.expect_status(200));
        assert_eq!(stored_rule(&app, &series).await, ended, "{scope}");
        assert_eq!(exceptions(&app, &series).await, [], "{scope}");
    }
    let split = edit_request(
        "this_and_future",
        Some(&on("03-30", "09")),
        RecurringUpdates::default(),
    );
    let refused = owner.put(&path, to_json(&split)).await;
    ok(refused.expect_error(409, "Conflict", JUST_CHANGED));
    assert_eq!(
        starts(&mut owner).await,
        [on("03-02", "09"), on("03-09", "09")]
    );

    let moved = times(&on("03-03", "09"), &on("03-03", "10"));
    edit(&mut owner, &series, &edit_request("all", None, moved)).await;
    let rule = stored_rule(&app, &series).await;
    for scope in ["this_and_future", "this_only"] {
        let stale = owner.delete(&delete(scope, &on("03-09", "09"))).await;
        ok(stale.expect_error(409, "Conflict", JUST_CHANGED));
        assert_eq!(stored_rule(&app, &series).await, rule, "{scope}");
        assert_eq!(exceptions(&app, &series).await, [], "{scope}");
    }
}

#[tokio::test]
async fn an_all_day_series_split_after_the_clocks_go_forward_keeps_the_day_before() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    // Whole days in Amsterdam, whose clocks go forward on 29 March 2099.
    let mut request = encrypted_event(&calendar, &on("03-26", "23"), &on("03-27", "23"));
    request.recurrence =
        Some(r#"{"frequency":"daily","interval":1,"timezone":"Europe/Amsterdam"}"#.into());
    request.timezone = Some("Europe/Amsterdam".into());
    request.all_day = Some(true);
    let series = create_event(&mut owner, &request).await.id;
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={}",
            on("03-29", "22")
        ))
        .await
        .expect_status(200));
    assert_eq!(
        starts(&mut owner).await,
        [on("03-26", "23"), on("03-27", "23"), on("03-28", "23")]
    );
}

#[tokio::test]
async fn deleting_a_calendar_waits_for_its_series_before_it_touches_their_exceptions() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    calendar_id(&mut owner, "Work").await;
    let doomed = insert_calendar(&app, &owner.id, "owned", false).await;
    let series = weekly_series(&mut owner, &doomed).await.id.0;
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{series}?deleteScope=this_only&occurrenceDate={}",
            on("03-09", "09")
        ))
        .await
        .expect_status(200));
    // This transaction stands in for an edit that locked the series and changes its exceptions next.
    let mut editing = app.db.begin().await.expect("transaction");
    let pid: i32 =
        sqlx::query_scalar("SELECT pg_backend_pid() FROM calendar_event WHERE id = $1 FOR UPDATE")
            .bind(&series)
            .fetch_one(&mut *editing)
            .await
            .expect("series lock");
    let mut twin = owner.agent.clone();
    let path = format!("/api/calendars/{doomed}");
    let delete = tokio::spawn(async move { twin.delete(&path).await });
    until_blocked(&app.db, pid, &delete).await;
    let free: Result<Vec<String>, sqlx::Error> = sqlx::query_scalar(
        "SELECT id FROM recurrence_exception WHERE parent_event_id = $1 FOR UPDATE NOWAIT",
    )
    .bind(&series)
    .fetch_all(&mut *editing)
    .await;
    assert_eq!(free.expect("the exceptions are not locked yet").len(), 1);
    editing.commit().await.expect("commit");
    ok(delete
        .await
        .expect("delete task")
        .and_then(|response| response.expect_status(200)));
    assert_eq!(exceptions(&app, &series).await, []);
}

#[tokio::test]
async fn moving_the_events_of_a_deleted_calendar_waits_for_their_series_first() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let doomed = insert_calendar(&app, &owner.id, "owned", false).await;
    let series = weekly_series(&mut owner, &work).await.id.0;
    let (from, to) = (on("03-16", "12"), on("03-16", "13"));
    let own = detach(&mut owner, &series, &on("03-16", "09"), &from, &to).await;
    // Written in this order, the occurrence is the first of the two an unordered update reaches.
    for id in [&own.id.0, &series] {
        sqlx::query("UPDATE calendar_event SET calendar_id = $1 WHERE id = $2")
            .bind(&doomed)
            .bind(id)
            .execute(&app.db)
            .await
            .expect("calendar");
    }
    // This transaction stands in for a split that locked the series and gives the occurrence to its new half next.
    let mut splitting = app.db.begin().await.expect("transaction");
    let pid: i32 =
        sqlx::query_scalar("SELECT pg_backend_pid() FROM calendar_event WHERE id = $1 FOR UPDATE")
            .bind(&series)
            .fetch_one(&mut *splitting)
            .await
            .expect("series lock");
    let mut twin = owner.agent.clone();
    let path = format!("/api/calendars/{doomed}?action=move_events&targetCalendarId={work}");
    let delete = tokio::spawn(async move { twin.delete(&path).await });
    until_blocked(&app.db, pid, &delete).await;
    let free = sqlx::query("SELECT id FROM calendar_event WHERE id = $1 FOR UPDATE NOWAIT")
        .bind(&own.id.0)
        .execute(&mut *splitting)
        .await;
    assert!(free.is_ok(), "the occurrence is not locked yet: {free:?}");
    splitting.commit().await.expect("commit");
    ok(delete
        .await
        .expect("delete task")
        .and_then(|response| response.expect_status(200)));
    let moved = count(
        &app.db,
        "SELECT count(*) FROM calendar_event WHERE calendar_id = $1",
        &work,
    );
    assert_eq!(moved.await, 2);
}

#[tokio::test]
async fn the_half_a_split_makes_keeps_the_exceptions_of_its_occurrences() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await;
    let day = |day: &str, hour: &str| format!("2099-03-{day}T{hour}:00:00.000Z");
    let mut detached = Vec::new();
    for date in [day("09", "09"), day("30", "09")] {
        let own = times(&date.replace("T09", "T15"), &date.replace("T09", "T16"));
        let request = edit_request("this_only", Some(&date), own);
        detached.push(edit(&mut owner, &series.id.0, &request).await.id.0);
    }
    ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate={}",
            series.id,
            day("23", "09")
        ))
        .await
        .expect_status(200));

    let next_day = times(&day("17", "13"), &day("17", "14"));
    let split = edit_request("this_and_future", Some(&day("16", "09")), next_day);
    let half = edit(&mut owner, &series.id.0, &split).await;

    let modified = |date: String, id: &String| (date, "modified".to_owned(), Some(id.clone()));
    assert_eq!(
        exceptions(&app, &series.id.0).await,
        [modified(day("09", "09"), &detached[0])]
    );
    assert_eq!(
        exceptions(&app, &half.id.0).await,
        [
            (day("24", "13"), "deleted".to_owned(), None),
            modified(day("31", "13"), &detached[1]),
        ],
        "each one follows its occurrence to the half's days"
    );
    let starts: Vec<String> = listed(&mut owner).await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        starts,
        [
            day("02", "09"),
            day("09", "15"),
            day("17", "13"),
            day("30", "15"),
        ],
        "the deleted one stays away and the changed one shows once"
    );
    let rule = r#"{"frequency":"daily","interval":7,"count":2,"timezone":"UTC"}"#;
    let on_deleted_day = RecurringUpdates {
        recurrence: Some(rule.into()),
        ..times(&day("24", "13"), &day("24", "14"))
    };
    let split = edit_request("this_and_future", Some(&day("17", "13")), on_deleted_day);
    edit(&mut owner, &half.id.0, &split).await;
    let starts: Vec<String> = listed(&mut owner).await.into_iter().map(|e| e.0).collect();
    assert_eq!(
        starts,
        [
            day("02", "09"),
            day("09", "15"),
            day("24", "13"),
            day("30", "15")
        ],
        "an occurrence put on a deleted day shows, and the changed one still shows once"
    );
}

#[tokio::test]
async fn a_series_split_on_many_devices_at_once_is_split_once() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let day = "2099-03-16T09:00:00.000Z";
    let mut statuses = at_once(
        &owner,
        (0..8).map(|_| {
            let edit = edit_request("this_and_future", Some(day), RecurringUpdates::default());
            let path = format!("/api/recurring/event/{series}");
            (Method::PUT, path, Some(to_json(&edit)))
        }),
    )
    .await;
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409, 409, 409, 409, 409, 409, 409]);
    let list = list_events(&mut owner, day, "2099-03-17T00:00:00.000Z").await;
    assert_eq!(list.events.len(), 1);
}

#[tokio::test]
async fn a_series_edited_while_its_calendar_is_emptied_keeps_the_edit() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let kept = calendar_id(&mut owner, "Work").await;
    let emptied = calendar_id(&mut owner, "Family").await;
    // Another event being added holds the calendar's key, so the delete waits before it has the calendar.
    let key = "SELECT id FROM calendar WHERE id = $1 FOR KEY SHARE";
    let adding = hold(&app, key, &emptied).await;
    let mut laptop = owner.agent.clone();
    let path = format!("/api/calendars/{emptied}?action=move_events&targetCalendarId={kept}");
    let emptying = tokio::spawn(async move { laptop.delete(&path).await });
    until_waiting(&app.db, 1).await;
    let series = weekly_series(&mut owner, &emptied).await.id.0;
    let row = "SELECT id FROM calendar_event WHERE id = $1 FOR UPDATE";
    let holding = hold(&app, row, &series).await;
    let mut phone = owner.agent.clone();
    let day = Some("2099-03-16T09:00:00.000Z");
    let body = to_json(&edit_request("this_only", day, RecurringUpdates::default()));
    let path = format!("/api/recurring/event/{series}");
    let editing = tokio::spawn(async move { phone.put(&path, body).await });
    until_waiting(&app.db, 2).await;
    adding.close().await.expect("let go");
    // Both now wait for the series, the delete with the calendar the edit needs next.
    tokio::time::sleep(Duration::from_millis(300)).await;
    holding.close().await.expect("let go");
    for request in [emptying, editing] {
        ok(ok(request.await.expect("request")).expect_status(200));
    }
    let events = "SELECT count(*) FROM calendar_event WHERE calendar_id = $1";
    assert_eq!(count(&app.db, events, &kept).await, 2);
}

#[tokio::test]
async fn a_series_keeps_its_time_when_the_clocks_change() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let daily = r#"{"frequency":"daily","interval":1,"count":2}"#;
    let zoned = r#"{"frequency":"daily","interval":1,"count":2,"timezone":"Europe/Amsterdam"}"#;
    // Amsterdam goes from UTC+1 to UTC+2 in the night before 29 March 2099.
    let (start, end) = (on("03-28", "09"), on("03-28", "10"));
    let kept = [start.clone(), on("03-29", "08")];
    let mut request = encrypted_event(&calendar, &start, &end);
    request.timezone = Some("Europe/Amsterdam".into());
    request.recurrence = Some(daily.into());
    let created = create_event(&mut owner, &request).await;
    assert_eq!(created.recurrence.as_deref(), Some(zoned));
    assert_eq!(starts(&mut owner).await, kept);

    ok(owner
        .put(
            &format!("/api/events/{}", created.id),
            json!({"recurrence": daily}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        stored_rule(&app, &created.id.0).await.as_deref(),
        Some(zoned)
    );
    let updates = RecurringUpdates {
        recurrence: Some(daily.into()),
        ..RecurringUpdates::default()
    };
    let edited = edit(
        &mut owner,
        &created.id.0,
        &edit_request("all", None, updates),
    )
    .await;
    assert_eq!(edited.recurrence.as_deref(), Some(zoned));

    // An entry trashed before rules named a zone.
    let deleted: Value = ok(owner
        .delete(&format!("/api/events/{}", created.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    sqlx::query("UPDATE event_trash SET rows = jsonb_set(rows, '{events,0,recurrence}', to_jsonb($1::text))")
        .bind(daily)
        .execute(&app.db)
        .await
        .expect("trash");
    let restore = format!(
        "/api/events/trash/{}/restore",
        deleted["trashId"].as_str().expect("trash id")
    );
    ok(owner.post(&restore, json!({})).await.expect_status(200));
    assert_eq!(starts(&mut owner).await, kept);
}

#[tokio::test]
async fn deleting_all_that_is_left_of_a_series_moves_it_to_the_trash() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let delete = |series: &str, scope: &str, day: &str| {
        let date = on(day, "09");
        format!("/api/recurring/event/{series}?deleteScope={scope}&occurrenceDate={date}")
    };
    for (deleted_first, detached) in [(false, false), (true, false), (true, true)] {
        let series = weekly_series(&mut owner, &calendar).await.id.0;
        let mut day = "03-02";
        if deleted_first {
            ok(owner
                .delete(&delete(&series, "this_only", day))
                .await
                .expect_status(200));
            day = "03-09";
        }
        let mut path = delete(&series, "this_and_future", day);
        let mut own = None;
        if detached {
            let (start, end) = (on(day, "11"), on(day, "12"));
            let row = detach(&mut owner, &series, &on(day, "09"), &start, &end).await;
            path = format!("{path}&detachedEventId={}", row.id);
            own = Some(row.id.0);
        }
        let before = starts(&mut owner).await;
        let answer: RecurringDeleted = ok(owner
            .delete(&path)
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(answer.action, RecurringDeleteAction::DeleteAll);
        assert_eq!(starts(&mut owner).await, Vec::<String>::new());
        let left = row_snapshot(&app.db, "calendar_event", &series).await;
        assert_eq!(left, None, "no series without an occurrence stays behind");

        let trash = answer.trash_id.expect("a trash entry");
        ok(owner
            .post(&format!("/api/events/trash/{trash}/restore"), json!({}))
            .await
            .expect_status(200));
        assert_eq!(starts(&mut owner).await, before, "Undo brings it all back");
        if let Some(own) = own {
            assert_eq!(parent_of(&app, &own).await, Some(series.clone()));
        }
        ok(owner
            .delete(&format!("/api/events/{series}"))
            .await
            .expect_status(200));
    }
}

#[tokio::test]
async fn deleting_the_rest_keeps_an_earlier_occurrence_with_a_row_of_its_own() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let (start, end) = (on("03-02", "11"), on("03-02", "12"));
    detach(&mut owner, &series, SERIES_START, &start, &end).await;
    let date = on("03-09", "09");
    let answer: RecurringDeleted = ok(owner
        .delete(&format!(
            "/api/recurring/event/{series}?deleteScope=this_and_future&occurrenceDate={date}"
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(answer.action, RecurringDeleteAction::DeleteFuture);
    assert_eq!(starts(&mut owner).await, [start]);
}

#[tokio::test]
async fn changing_all_that_is_left_of_a_series_replaces_it() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let series = weekly_series(&mut owner, &calendar).await.id.0;
    let (start, end) = (on("03-16", "11"), on("03-16", "12"));
    let own = detach(&mut owner, &series, &on("03-16", "09"), &start, &end).await;
    let request = edit_request(
        "this_and_future",
        Some(SERIES_START),
        times(&on("03-02", "13"), &on("03-02", "14")),
    );
    let half = edit(&mut owner, &series, &request).await;

    let left = row_snapshot(&app.db, "calendar_event", &series).await;
    assert_eq!(left, None, "no series without an occurrence stays behind");
    assert_eq!(half.parent_event_id, None);
    assert_eq!(parent_of(&app, &own.id.0).await, Some(half.id.0.clone()));
    let days = ["03-02", "03-09", "03-16", "03-23", "03-30"];
    let listed = days.map(|day| on(day, if day == "03-16" { "11" } else { "13" }));
    assert_eq!(starts(&mut owner).await, listed);
    assert_eq!(
        reminders(&app, &half.id.0).await,
        [("2099-03-02T12:50:00.000Z".to_owned(), None, None)],
        "its reminder comes along"
    );

    let path = format!("/api/recurring/event/{series}");
    ok(owner
        .put(&path, to_json(&request))
        .await
        .expect_error(409, "Conflict", JUST_CHANGED));
    assert_eq!(
        starts(&mut owner).await,
        listed,
        "a retry stores nothing more"
    );
}

#[tokio::test]
async fn occurrences_with_rows_of_their_own_move_calendar_with_their_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let family = calendar_id(&mut owner, "Family").await;
    let personal = calendar_id(&mut owner, "Personal").await;
    let series = weekly_series(&mut owner, &work).await.id.0;
    let mut rows = Vec::new();
    for day in ["03-09", "03-16"] {
        let (start, end) = (on(day, "11"), on(day, "12"));
        let row = detach(&mut owner, &series, &on(day, "09"), &start, &end).await;
        rows.push(row.id.0);
    }
    // The user put this one elsewhere on purpose.
    ok(owner
        .put(
            &format!("/api/events/{}", rows[1]),
            json!({"calendarId": personal}),
        )
        .await
        .expect_status(200));
    let calendar_of = async |id: &str| {
        sqlx::query_scalar::<_, String>("SELECT calendar_id FROM calendar_event WHERE id = $1")
            .bind(id)
            .fetch_one(&app.db)
            .await
            .expect("calendar")
    };
    let moves = [
        (
            Method::PUT,
            format!("/api/recurring/event/{series}"),
            json!({"editScope": "all", "updates": {"calendarId": family}}),
            &family,
        ),
        (
            Method::PUT,
            format!("/api/events/{series}"),
            json!({"calendarId": work}),
            &work,
        ),
        (
            Method::POST,
            "/api/events/bulk".to_owned(),
            json!({"action": "move", "eventIds": [series], "targetCalendarId": family}),
            &family,
        ),
    ];
    for (method, path, body, target) in moves {
        let answer = if method == Method::PUT {
            owner.put(&path, body).await
        } else {
            owner.post(&path, body).await
        };
        ok(answer.expect_status(200));
        assert_eq!(&calendar_of(&series).await, target, "{path}");
        assert_eq!(&calendar_of(&rows[0]).await, target, "{path}");
        assert_eq!(calendar_of(&rows[1]).await, personal, "{path}");
    }
}

#[tokio::test]
async fn a_series_that_changes_zone_takes_its_rule_along() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    // Monday 23:30 in UTC is Tuesday 00:30 in Amsterdam, whose clocks change on 29 March 2099.
    let (start, end) = ("2099-03-23T23:30:00.000Z", "2099-03-24T00:00:00.000Z");
    let zone = json!({"timezone": "Europe/Amsterdam"});
    for all in [false, true] {
        let mut request = encrypted_event(&calendar, start, end);
        request.timezone = Some("UTC".into());
        request.recurrence =
            Some(r#"{"frequency":"weekly","interval":1,"byWeekDay":[1],"count":2}"#.into());
        let series = create_event(&mut owner, &request).await.id.0;
        let answer = if all {
            let edit = json!({"editScope": "all", "updates": zone});
            owner
                .put(&format!("/api/recurring/event/{series}"), edit)
                .await
        } else {
            owner
                .put(&format!("/api/events/{series}"), zone.clone())
                .await
        };
        ok(answer.expect_status(200));
        assert_eq!(
            stored_rule(&app, &series).await.as_deref(),
            Some(
                r#"{"frequency":"weekly","interval":1,"byWeekDay":[2],"count":2,"timezone":"Europe/Amsterdam"}"#
            )
        );
        assert_eq!(
            starts(&mut owner).await,
            [start, "2099-03-30T22:30:00.000Z"]
        );
        ok(owner
            .delete(&format!("/api/events/{series}"))
            .await
            .expect_status(200));
    }
}

#[tokio::test]
async fn a_new_series_repeats_on_the_days_that_were_picked() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    // An all-day Saturday in Amsterdam is Friday evening in UTC, a day this rule names too.
    let mut request = encrypted_event(
        &calendar,
        "2099-03-06T23:00:00.000Z",
        "2099-03-07T22:59:59.999Z",
    );
    request.timezone = Some("Europe/Amsterdam".into());
    request.recurrence =
        Some(r#"{"frequency":"weekly","interval":1,"byWeekDay":[1,2,3,4,5],"count":6}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    assert_eq!(
        stored_rule(&app, &series).await.as_deref(),
        Some(
            r#"{"frequency":"weekly","interval":1,"byWeekDay":[1,2,3,4,5],"count":6,"timezone":"Europe/Amsterdam"}"#
        )
    );
}
