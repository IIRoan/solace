//! `/api/events/trash`: deletes move events into the owner's trash, restores bring them back under the same ids and ciphertext, purges delete for good.

use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;
use solace_api_types::SuccessMessage;
use solace_api_types::events::{
    BulkEventResult, Event, EventDeleted, ParticipantInput, ParticipantStatus, TrashedEvent,
    TrashedEventList,
};
use solace_api_types::recurring::RecurringDeleted;
use sqlx::{Connection, PgConnection, PgPool};

use crate::event_fixtures::{
    FUTURE_END, FUTURE_START, calendar_id, create_event, encrypted_event, insert_plaintext_event,
    insert_staging_calendar, list_events, row_snapshot,
};
use crate::helpers::{TestApp, TestUser, count, expect_unauthorized, hex, ok, until_blocked};

const NOT_FOUND: &str = "Trashed event not found";

async fn trash(user: &mut TestUser) -> Vec<TrashedEvent> {
    ok(user
        .get("/api/events/trash")
        .await
        .expect_status(200)
        .and_then(|r| r.dto::<TrashedEventList>()))
    .events
}

async fn delete(user: &mut TestUser, id: &str) -> String {
    let deleted: EventDeleted = ok(user
        .delete(&format!("/api/events/{id}"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    deleted.trash_id.expect("trash id").0
}

async fn restore(user: &mut TestUser, trash_id: &str) -> Event {
    ok(user
        .post(&format!("/api/events/trash/{trash_id}/restore"), json!({}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn trash_rows(db: &PgPool, user: &TestUser) -> i64 {
    count(
        db,
        "SELECT count(*) FROM event_trash WHERE user_id = $1",
        &user.id,
    )
    .await
}

/// A row as JSON without `updated_at`, which a restore stamps.
async fn snapshot(db: &PgPool, table: &str, id: &str) -> Option<Value> {
    row_snapshot(db, table, id).await.map(|mut row| {
        if let Some(row) = row.as_object_mut() {
            row.remove("updated_at");
        }
        row
    })
}

/// `(id, minutes_before, is_sent)` of an event's reminders, by minutes.
async fn reminders(db: &PgPool, event_id: &str) -> Vec<(String, i32, bool)> {
    sqlx::query_as(
        "SELECT id, minutes_before, is_sent FROM event_notification WHERE event_id = $1 ORDER BY minutes_before",
    )
    .bind(event_id)
    .fetch_all(db)
    .await
    .expect("reminders")
}

/// `(email, role, status)` of an event's participants, by email.
async fn participants(db: &PgPool, event_id: &str) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT p.email, p.role, p.status FROM event_participant p WHERE p.event_id = $1 ORDER BY p.email",
    )
    .bind(event_id)
    .fetch_all(db)
    .await
    .expect("participants")
}

/// `(date, type, modified event)` of a series' exceptions, oldest first.
async fn exceptions(db: &PgPool, series_id: &str) -> Vec<(String, String, Option<String>)> {
    sqlx::query_as(
        "SELECT to_char(exception_date, 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), type, modified_event_id \
         FROM recurrence_exception WHERE parent_event_id = $1 ORDER BY exception_date",
    )
    .bind(series_id)
    .fetch_all(db)
    .await
    .expect("exceptions")
}

#[tokio::test]
async fn a_deleted_event_waits_in_the_trash_and_comes_back_unchanged() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![ParticipantInput {
        email: "guest@example.com".into(),
        display_name: Some("Guest".into()),
        role: None,
        status: Some(ParticipantStatus::Tentative),
    }]);
    let event = create_event(&mut owner, &request).await;
    ok(owner
        .put(
            &format!("/api/notifications/event/{}", event.id),
            json!({"notifications": [
                {"notificationType": "browser", "minutesBefore": 15, "isEnabled": true},
                {"notificationType": "email", "minutesBefore": 60, "isEnabled": true},
            ]}),
        )
        .await
        .expect_status(200));
    sqlx::query(
        "UPDATE event_notification SET is_sent = true WHERE event_id = $1 AND minutes_before = 60",
    )
    .bind(&event.id.0)
    .execute(&app.db)
    .await
    .expect("mark sent");
    let row = snapshot(&app.db, "calendar_event", &event.id.0).await;
    let people = participants(&app.db, &event.id.0).await;
    let unsent = reminders(&app.db, &event.id.0).await[0].clone();

    let trash_id = delete(&mut owner, &event.id.0).await;
    ok(owner
        .get(&format!("/api/events/{}", event.id))
        .await
        .expect_event_not_found());
    assert!(reminders(&app.db, &event.id.0).await.is_empty());
    assert!(participants(&app.db, &event.id.0).await.is_empty());

    let listed = trash(&mut owner).await;
    assert_eq!(listed.len(), 1);
    let entry = &listed[0];
    assert_eq!(
        (
            entry.id.0.as_str(),
            &entry.event_id,
            entry.calendar_id.0.as_str()
        ),
        (trash_id.as_str(), &event.id, calendar.as_str())
    );
    assert_eq!(
        (
            entry.title.as_str(),
            entry.encrypted_content.as_ref(),
            entry.calendar_missing
        ),
        ("", event.encrypted_content.as_ref(), false),
        "the trash holds ciphertext only"
    );
    assert_eq!(
        (entry.start.0.as_str(), entry.end.0.as_str()),
        (FUTURE_START, FUTURE_END)
    );
    let purge_at: String = sqlx::query_scalar(
        "SELECT to_char(trashed_at + interval '30 days', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') FROM event_trash WHERE id = $1",
    )
    .bind(&trash_id)
    .fetch_one(&app.db)
    .await
    .expect("trashed at");
    assert_eq!(entry.purge_at.0, purge_at);

    let restored = restore(&mut owner, &trash_id).await;
    assert_eq!(
        (
            &restored.id,
            &restored.encrypted_content,
            restored.calendar_id.0.as_str()
        ),
        (&event.id, &event.encrypted_content, calendar.as_str())
    );
    assert_eq!(snapshot(&app.db, "calendar_event", &event.id.0).await, row);
    assert_eq!(
        reminders(&app.db, &event.id.0).await,
        [unsent],
        "only the unsent upcoming reminder comes back"
    );
    assert_eq!(participants(&app.db, &event.id.0).await, people);
    assert!(trash(&mut owner).await.is_empty());
    ok(owner
        .post(&format!("/api/events/trash/{trash_id}/restore"), json!({}))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
}

#[tokio::test]
async fn a_series_comes_back_with_its_exceptions_and_detached_occurrence() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(
        r#"{"frequency":"weekly","interval":1,"count":4,"timezone":"Europe/Amsterdam"}"#.into(),
    );
    let series = create_event(&mut owner, &request).await;
    let only: RecurringDeleted = ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=this_only&occurrenceDate=2099-03-09T09:00:00.000Z",
            series.id
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(only.trash_id, None, "one occurrence is deleted for good");
    let detached: Event = ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {"start": "2099-03-16T14:00:00.000Z", "end": "2099-03-16T15:00:00.000Z", "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(trash_rows(&app.db, &owner).await, 0);
    let listed = |events: Vec<Event>| events.into_iter().map(|e| e.id.0).collect::<Vec<_>>();
    let before = listed(
        list_events(
            &mut owner,
            "2099-03-01T00:00:00.000Z",
            "2099-03-31T23:59:59.000Z",
        )
        .await
        .events,
    );
    let stored = exceptions(&app.db, &series.id.0).await;
    assert_eq!(stored.len(), 2);

    let deleted: RecurringDeleted = ok(owner
        .delete(&format!(
            "/api/recurring/event/{}?deleteScope=all",
            series.id
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let trash_id = deleted.trash_id.expect("trash id").0;
    for id in [&series.id.0, &detached.id.0] {
        assert_eq!(row_snapshot(&app.db, "calendar_event", id).await, None);
    }
    assert!(exceptions(&app.db, &series.id.0).await.is_empty());
    assert_eq!(
        trash(&mut owner).await[0].recurrence.as_deref(),
        Some(r#"{"frequency":"weekly","interval":1,"count":4,"timezone":"Europe/Amsterdam"}"#)
    );

    restore(&mut owner, &trash_id).await;
    assert_eq!(
        listed(
            list_events(
                &mut owner,
                "2099-03-01T00:00:00.000Z",
                "2099-03-31T23:59:59.000Z"
            )
            .await
            .events
        ),
        before
    );
    assert_eq!(exceptions(&app.db, &series.id.0).await, stored);
}

#[tokio::test]
async fn a_series_from_before_rules_named_a_zone_comes_back_with_its_deleted_days() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    // All-day from Monday 2 March in Amsterdam; its Monday to Friday was shown from Tuesday to Saturday.
    let mut request = encrypted_event(
        &calendar,
        "2099-03-01T23:00:00.000Z",
        "2099-03-02T22:59:59.999Z",
    );
    request.timezone = Some("Europe/Amsterdam".into());
    request.recurrence =
        Some(r#"{"frequency":"weekly","interval":1,"byWeekDay":[1,2,3,4,5]}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    sqlx::query(
        "UPDATE calendar_event SET recurrence = $2, updated_at = '2026-12-01' WHERE id = $1",
    )
    .bind(&series)
    .bind(&request.recurrence)
    .execute(&app.db)
    .await
    .expect("an old rule");
    // The Friday and the Saturday of the second week.
    sqlx::query(
        "INSERT INTO recurrence_exception (id, parent_event_id, exception_date, type, updated_at)
         VALUES ('a' || $1, $1, '2099-03-12 23:00', 'deleted', now()), ('b' || $1, $1, '2099-03-13 23:00', 'deleted', now())",
    )
    .bind(&series)
    .execute(&app.db)
    .await
    .expect("two deleted days");
    let trash_id = delete(&mut owner, &series).await;
    restore(&mut owner, &trash_id).await;
    let days: Vec<String> = exceptions(&app.db, &series)
        .await
        .into_iter()
        .map(|(date, ..)| date)
        .collect();
    assert_eq!(days.len(), 2, "{days:?}");
    assert!(days[0].starts_with("2099-03-11"), "{days:?}");
    assert!(days[1].starts_with("2099-03-12"), "{days:?}");
}

#[tokio::test]
async fn a_detached_occurrence_restored_alone_relinks_to_its_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":4}"#.into());
    let series = create_event(&mut owner, &request).await;
    let detached: Event = ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {"start": "2099-03-16T14:00:00.000Z", "end": "2099-03-16T15:00:00.000Z", "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let linked = exceptions(&app.db, &series.id.0).await;

    let trash_id = delete(&mut owner, &detached.id.0).await;
    assert_eq!(
        exceptions(&app.db, &series.id.0).await[0].2,
        None,
        "the series forgets the deleted occurrence"
    );
    restore(&mut owner, &trash_id).await;
    assert_eq!(exceptions(&app.db, &series.id.0).await, linked);

    let trash_id = delete(&mut owner, &detached.id.0).await;
    ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            json!({"editScope": "all", "updates": {"start": "2099-03-03T09:00:00.000Z", "end": "2099-03-03T10:00:00.000Z"}}),
        )
        .await
        .expect_status(200));
    restore(&mut owner, &trash_id).await;
    assert_eq!(
        exceptions(&app.db, &series.id.0).await,
        [(
            "2099-03-17T09:00:00.000Z".to_owned(),
            "modified".to_owned(),
            Some(detached.id.0.clone())
        )],
        "it stands in for the same occurrence after the series moved"
    );
}

#[tokio::test]
async fn deleting_and_restoring_a_detached_occurrence_waits_for_an_edit_of_its_series() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":4}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    let detached: Event = ok(owner
        .put(
            &format!("/api/recurring/event/{series}"),
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    for restores in [false, true] {
        // This transaction stands in for a move that has read the series' exceptions.
        let mut moving = app.db.begin().await.expect("transaction");
        let pid: i32 = sqlx::query_scalar(
            "SELECT pg_backend_pid() FROM calendar_event WHERE id = $1 FOR UPDATE",
        )
        .bind(&series)
        .fetch_one(&mut *moving)
        .await
        .expect("series lock");
        let mut twin = owner.agent.clone();
        let entries = trash(&mut owner).await;
        let id = detached.id.0.clone();
        let request = tokio::spawn(async move {
            match entries.first().filter(|_| restores) {
                Some(entry) => {
                    let path = format!("/api/events/trash/{}/restore", entry.id);
                    twin.post(&path, json!({})).await
                }
                None => twin.delete(&format!("/api/events/{id}")).await,
            }
        });
        until_blocked(&app.db, pid, &request).await;
        assert!(!request.is_finished(), "restores: {restores}");
        moving.commit().await.expect("commit");
        ok(request
            .await
            .expect("request task")
            .and_then(|response| response.expect_status(200)));
    }
}

#[tokio::test]
async fn deleting_and_restoring_an_occurrence_also_locks_the_half_a_split_gave_it_to() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":4}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    let half = create_event(&mut owner, &request).await.id.0;
    let own: Event = ok(owner
        .put(
            &format!("/api/recurring/event/{series}"),
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let own = own.id.0;
    for (restores, from, to) in [(false, &series, &half), (true, &half, &series)] {
        // These transactions stand in for a split that hands the occurrence over and an edit of the half right after it.
        let mut other_connection = PgConnection::connect_with(&app.db.connect_options())
            .await
            .expect("connection");
        let mut splitting = app.db.begin().await.expect("transaction");
        let mut editing = other_connection.begin().await.expect("transaction");
        let mut pids: Vec<i32> = Vec::new();
        for (transaction, id) in [(&mut splitting, from), (&mut editing, to)] {
            let lock = "SELECT pg_backend_pid() FROM calendar_event WHERE id = $1 FOR UPDATE";
            let pid = sqlx::query_scalar(lock).bind(id);
            pids.push(pid.fetch_one(&mut **transaction).await.expect("lock"));
        }
        for hand_over in [
            "UPDATE calendar_event SET parent_event_id = $2 WHERE parent_event_id = $1",
            "UPDATE recurrence_exception SET parent_event_id = $2 WHERE parent_event_id = $1",
        ] {
            let update = sqlx::query(hand_over).bind(from).bind(to);
            update.execute(&mut *splitting).await.expect("hand over");
        }
        let entries = trash(&mut owner).await;
        let mut twin = owner.agent.clone();
        let id = own.clone();
        let request = tokio::spawn(async move {
            match entries.first().filter(|_| restores) {
                Some(entry) => {
                    let path = format!("/api/events/trash/{}/restore", entry.id);
                    twin.post(&path, json!({})).await
                }
                None => twin.delete(&format!("/api/events/{id}")).await,
            }
        });
        until_blocked(&app.db, pids[0], &request).await;
        splitting.commit().await.expect("commit");
        until_blocked(&app.db, pids[1], &request).await;
        assert!(!request.is_finished(), "restores: {restores}");
        editing.commit().await.expect("commit");
        ok(request
            .await
            .expect("request task")
            .and_then(|response| response.expect_status(200)));
    }
    let parent: Option<String> =
        sqlx::query_scalar("SELECT parent_event_id FROM calendar_event WHERE id = $1")
            .bind(&own)
            .fetch_one(&app.db)
            .await
            .expect("the restored occurrence");
    assert_eq!(
        parent.as_ref(),
        Some(&series),
        "it belongs to the series that holds its exception now"
    );
    assert_eq!(exceptions(&app.db, &series).await[0].2, Some(own));
}

/// The row an edit makes of the occurrence at 09:00 on a day in March 2099, by itself or with those that follow.
async fn child(user: &mut TestUser, series: &str, scope: &str, day: &str, hour: &str) -> String {
    let made: Event = ok(user
        .put(
            &format!("/api/recurring/event/{series}"),
            json!({
                "editScope": scope,
                "occurrenceDate": march(day, "09"),
                "newEventId": hex(16),
                "updates": {"start": march(day, hour), "end": march(day, "15"), "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    made.id.0
}

fn march(day: &str, hour: &str) -> String {
    format!("2099-03-{day}T{hour}:00:00.000Z")
}

#[tokio::test]
async fn an_occurrence_and_the_half_it_belongs_to_find_each_other_in_either_order() {
    let app = TestApp::spawn().await;
    for occurrence_first in [true, false] {
        let mut owner = app.user().await;
        let calendar = calendar_id(&mut owner, "Work").await;
        let mut request = encrypted_event(&calendar, &march("02", "09"), &march("02", "10"));
        request.recurrence = Some(r#"{"frequency":"weekly","interval":1}"#.into());
        let series = create_event(&mut owner, &request).await.id.0;
        let own = child(&mut owner, &series, "this_only", "23", "14").await;
        let mut trashed = vec![delete(&mut owner, &own).await];
        let half = child(&mut owner, &series, "this_and_future", "16", "09").await;
        trashed.push(delete(&mut owner, &half).await);

        if !occurrence_first {
            trashed.reverse();
        }
        for trash_id in trashed {
            restore(&mut owner, &trash_id).await;
        }
        let name = format!("occurrence first: {occurrence_first}");
        assert_eq!(exceptions(&app.db, &series).await, [], "{name}");
        assert_eq!(
            exceptions(&app.db, &half).await,
            [(march("23", "09"), "modified".into(), Some(own))],
            "{name}"
        );
        let listed = list_events(&mut owner, &march("20", "00"), &march("28", "00")).await;
        let listed: Vec<_> = listed
            .events
            .into_iter()
            .map(|event| (event.start.0, event.parent_event_id.map(|id| id.0)))
            .collect();
        assert_eq!(listed, [(march("23", "14"), Some(half))], "{name}");
    }
}

#[tokio::test]
async fn an_occurrence_edited_while_its_series_is_trashed_waits_and_is_never_left_behind() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":4}"#.into());
    let series = create_event(&mut owner, &request).await.id.0;
    // This transaction stands in for a trash that has saved the family it locked.
    let mut trashing = app.db.begin().await.expect("transaction");
    let pid: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
        .fetch_one(&mut *trashing)
        .await
        .expect("backend pid");
    sqlx::query("SELECT id FROM calendar_event WHERE id = $1 FOR UPDATE")
        .bind(&series)
        .execute(&mut *trashing)
        .await
        .expect("series lock");
    let mut twin = owner.agent.clone();
    let path = format!("/api/recurring/event/{series}");
    let edit = tokio::spawn(async move {
        twin.put(
            &path,
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {
                    "start": "2099-03-16T14:00:00.000Z",
                    "end": "2099-03-16T15:00:00.000Z",
                    "encryptedContent": fake_envelope(),
                    "encryptionKeyVersion": 2,
                },
            }),
        )
        .await
    });
    until_blocked(&app.db, pid, &edit).await;
    sqlx::query("DELETE FROM calendar_event WHERE id = $1")
        .bind(&series)
        .execute(&mut *trashing)
        .await
        .expect("delete the saved family");
    trashing.commit().await.expect("commit");

    ok(edit
        .await
        .expect("edit task")
        .and_then(|response| response.expect_event_not_found()));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE parent_event_id = $1",
            &series,
        )
        .await,
        0,
        "no occurrence outlives its trashed series"
    );
}

#[tokio::test]
async fn a_restore_without_its_calendar_lands_in_the_default_one_and_drops_a_deleted_category() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let work = calendar_id(&mut owner, "Work").await;
    let personal = calendar_id(&mut owner, "Personal").await;
    let category = format!("suitecat{}", hex(8));
    sqlx::query(
        "INSERT INTO event_category (id, name, color, is_active, user_id, created_at, updated_at) \
         VALUES ($1, '', '#16a34a', true, $2, now(), now())",
    )
    .bind(&category)
    .bind(&owner.id)
    .execute(&app.db)
    .await
    .expect("insert category");
    let mut request = encrypted_event(&work, FUTURE_START, FUTURE_END);
    request.category_id = Some(category.clone().into());
    let event = create_event(&mut owner, &request).await;
    assert_eq!(
        event.category_id.as_ref().map(|id| id.0.as_str()),
        Some(category.as_str())
    );
    let trash_id = delete(&mut owner, &event.id.0).await;
    for (table, id) in [("event_category", &category), ("calendar", &work)] {
        sqlx::query(&format!("DELETE FROM {table} WHERE id = $1"))
            .bind(id)
            .execute(&app.db)
            .await
            .expect("delete");
    }
    assert!(trash(&mut owner).await[0].calendar_missing);

    let restored = restore(&mut owner, &trash_id).await;
    assert_eq!(
        (restored.id, restored.calendar_id.0, restored.category_id),
        (event.id, personal, None)
    );
}

#[tokio::test]
async fn a_staged_invitation_copy_comes_back_to_the_hidden_calendar_it_left() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    calendar_id(&mut owner, "Personal").await;
    let staging = insert_staging_calendar(&app, &owner.id).await;
    let staged =
        insert_plaintext_event(&app, &owner.id, &staging, "Plain", FUTURE_START, FUTURE_END).await;
    let trash_id = delete(&mut owner, &staged).await;
    assert!(!trash(&mut owner).await[0].calendar_missing);

    let restored = restore(&mut owner, &trash_id).await;
    assert_eq!(
        restored.calendar_id.0, staging,
        "it never surfaces in a visible calendar"
    );
}

#[tokio::test]
async fn the_trash_is_private_to_its_owner() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let trash_id = delete(&mut owner, &event.id.0).await;

    assert!(trash(&mut other).await.is_empty());
    ok(other
        .post(&format!("/api/events/trash/{trash_id}/restore"), json!({}))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
    ok(other
        .delete(&format!("/api/events/trash/{trash_id}"))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
    ok(other.delete("/api/events/trash").await.expect_status(200));
    let mut anonymous = app.anonymous();
    expect_unauthorized(&ok(anonymous.get("/api/events/trash").await));
    expect_unauthorized(&ok(anonymous.delete("/api/events/trash").await));
    expect_unauthorized(&ok(anonymous
        .post(&format!("/api/events/trash/{trash_id}/restore"), json!({}))
        .await));
    expect_unauthorized(&ok(anonymous
        .delete(&format!("/api/events/trash/{trash_id}"))
        .await));
    assert_eq!(trash_rows(&app.db, &owner).await, 1);
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event.id.0).await,
        None
    );
}

#[tokio::test]
async fn bulk_deletes_trash_each_event_once_and_purges_delete_for_good() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let single = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let mut request = encrypted_event(
        &calendar,
        "2099-03-02T09:00:00.000Z",
        "2099-03-02T10:00:00.000Z",
    );
    request.recurrence = Some(r#"{"frequency":"weekly","interval":1,"count":4}"#.into());
    let series = create_event(&mut owner, &request).await;
    let detached: Event = ok(owner
        .put(
            &format!("/api/recurring/event/{}", series.id),
            json!({
                "editScope": "this_only",
                "occurrenceDate": "2099-03-16T09:00:00.000Z",
                "newEventId": hex(16),
                "updates": {"start": "2099-03-16T14:00:00.000Z", "end": "2099-03-16T15:00:00.000Z", "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2},
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));

    let bulk: BulkEventResult = ok(owner
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [single.id, series.id, detached.id]}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(bulk.events_processed, 3);
    let listed = trash(&mut owner).await;
    let mut roots: Vec<&str> = listed
        .iter()
        .map(|entry| entry.event_id.0.as_str())
        .collect();
    roots.sort_unstable();
    let mut expected = [single.id.0.as_str(), series.id.0.as_str()];
    expected.sort_unstable();
    assert_eq!(roots, expected, "the occurrence goes with its series");
    let mut stored: Vec<(String, Vec<String>, i64)> = sqlx::query_as(
        "SELECT event_id, (SELECT array_agg(e ->> 'id' ORDER BY e ->> 'id') FROM jsonb_array_elements(rows -> 'events') e), \
         jsonb_array_length(rows -> 'exceptions')::int8 FROM event_trash WHERE user_id = $1 ORDER BY event_id",
    )
    .bind(&owner.id)
    .fetch_all(&app.db)
    .await
    .expect("entries");
    stored.sort_unstable();
    let mut family = vec![series.id.0.clone(), detached.id.0.clone()];
    family.sort_unstable();
    let mut expected = vec![
        (single.id.0.clone(), vec![single.id.0.clone()], 0),
        (series.id.0.clone(), family, 1),
    ];
    expected.sort_unstable();
    assert_eq!(stored, expected, "each entry holds only its own rows");

    let purged: SuccessMessage = ok(owner
        .delete(&format!("/api/events/trash/{}", listed[0].id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(purged.success);
    assert_eq!(trash(&mut owner).await.len(), 1);
    ok(owner
        .delete(&format!("/api/events/trash/{}", listed[0].id))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
    ok(owner.delete("/api/events/trash").await.expect_status(200));
    assert_eq!(trash_rows(&app.db, &owner).await, 0);
    ok(owner
        .post(
            &format!("/api/events/trash/{}/restore", listed[1].id),
            json!({}),
        )
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
}

#[tokio::test]
async fn racing_deletes_of_one_event_leave_one_trash_entry() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut twin = owner.agent.clone();
    let mut events = Vec::new();
    // Two requests interleave most of the time, not every time, so several races run.
    for round in 0..6 {
        let request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
        let id = create_event(&mut owner, &request).await.id.0;
        let single = format!("/api/events/{id}");
        let (first, second) = if round % 2 == 0 {
            tokio::join!(owner.agent.delete(&single), twin.delete(&single))
        } else {
            let bulk = json!({"action": "delete", "eventIds": [id]});
            tokio::join!(
                owner.agent.delete(&single),
                twin.post("/api/events/bulk", bulk)
            )
        };
        // The later single delete misses its event; the later bulk delete refuses its list.
        for response in [first, second].map(ok) {
            assert!(
                matches!(response.status.as_u16(), 200 | 400 | 404),
                "{}",
                response.status
            );
        }
        events.push(id);
    }

    let mut roots: Vec<String> = trash(&mut owner)
        .await
        .into_iter()
        .map(|entry| entry.event_id.0)
        .collect();
    roots.sort_unstable();
    events.sort_unstable();
    assert_eq!(roots, events, "a raced delete trashes the event once");
}

#[tokio::test]
async fn the_trash_lists_its_newest_500_entries() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    let newest = delete(&mut owner, &event.id.0).await;
    sqlx::query(
        "INSERT INTO event_trash (id, user_id, event_id, calendar_id, rows, trashed_at) \
         SELECT id || g, user_id, event_id, calendar_id, rows, trashed_at - g * interval '1 minute' \
         FROM event_trash, generate_series(1, 500) g WHERE id = $1",
    )
    .bind(&newest)
    .execute(&app.db)
    .await
    .expect("older entries");

    let listed = trash(&mut owner).await;
    assert_eq!(listed.len(), 500);
    assert_eq!(
        (listed[0].id.0.as_str(), listed[499].id.0.clone()),
        (newest.as_str(), format!("{newest}499"))
    );
}

#[tokio::test]
async fn a_restored_bound_event_keeps_the_id_and_ciphertext_it_is_bound_to() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    let event = create_event(&mut owner, &request).await;
    let before = snapshot(&app.db, "calendar_event", &event.id.0).await;

    let trash_id = delete(&mut owner, &event.id.0).await;
    let listed = trash(&mut owner).await;
    assert_eq!(
        listed
            .iter()
            .map(|entry| (&entry.event_id, entry.encryption_key_version))
            .collect::<Vec<_>>(),
        vec![(&event.id, 2)],
        "the trash lists the version a client needs to open the title"
    );
    let restored = restore(&mut owner, &trash_id).await;

    assert_eq!(restored.id, event.id);
    assert_eq!(restored.encryption_key_version, 2);
    assert_eq!(
        snapshot(&app.db, "calendar_event", &event.id.0).await,
        before
    );
}
