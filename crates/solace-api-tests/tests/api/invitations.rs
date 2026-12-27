//! Participants, invitation mail, mailed-invitation imports, RSVP replies and attendee copies.

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::Method;
use serde_json::json;
use solace_api_tests::seed::fake_envelope;
use solace_api_types::common::OperationWarningCode;
use solace_api_types::events::{
    BulkEventResult, Event, EventDeleted, EventList, EventSearchCorpus, ImportInvitationRequest,
    InvitationContent, InvitationDeclined, InvitationEncryptionEntry, InvitationImportStatus,
    InvitationImportSummary, InvitationLookup, ParticipantInput, ParticipantRole,
    ParticipantStatus, RsvpDeleted, UpdateEventRequest,
};
use sqlx::Connection;

use crate::event_fixtures::{
    FUTURE_END, FUTURE_START, StoredContent, assert_no_mail, calendar_id, create_event,
    encrypted_event, list_events, row_snapshot, sent_mail, stored_content, to_json, unfold,
};
use crate::helpers::{
    TestApp, TestUser, at_once, count, expect_unknown_field, hex, hold, ok, until_waiting,
};

fn guest() -> String {
    format!("guest-{}@example.com", hex(6))
}

fn participant(email: &str) -> ParticipantInput {
    ParticipantInput {
        email: email.into(),
        display_name: None,
        role: None,
        status: None,
    }
}

fn invitation(title: &str, invitees: &[&str]) -> InvitationContent {
    InvitationContent {
        invitees: invitees.iter().map(|email| email.to_string()).collect(),
        title: title.into(),
        description: None,
        location: None,
    }
}

/// People on an event as (email, role, status), sorted.
fn people(event: &Event) -> Vec<(String, String, String)> {
    let mut people: Vec<_> = event
        .participants
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|p| (p.email, p.role.into(), p.status.into()))
        .collect();
    people.sort();
    people
}

fn person(email: &str, role: &str, status: &str) -> (String, String, String) {
    (email.to_owned(), role.to_owned(), status.to_owned())
}

/// The organizer's mailed REQUEST as the attendee's client posts it back after decrypting.
fn request_ics(uid: &str, method: &str, organizer: &str, attendee: &str) -> String {
    [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Solace Calendar//Calendar Export//EN",
        &format!("METHOD:{method}"),
        "BEGIN:VEVENT",
        &format!("UID:{uid}"),
        "DTSTAMP:20990101T000000Z",
        "SUMMARY:Planning",
        "DTSTART:20990302T090000Z",
        "DTEND:20990302T100000Z",
        &format!("ORGANIZER;CN=Organizer:mailto:{organizer}"),
        &format!("ATTENDEE;CN=Bee;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{attendee}"),
        "END:VEVENT",
        "END:VCALENDAR",
        "",
    ]
    .join("\r\n")
}

/// A weekly series' REQUEST for four Mondays from 2 March 2099, the 9th excluded and the 16th moved; or only the move of the 23rd.
fn series_request(uid: &str, organizer: &str, attendee: &str, master: bool) -> String {
    let people = [
        format!("ORGANIZER;CN=Organizer:mailto:{organizer}"),
        format!("ATTENDEE;CN=Bee;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{attendee}"),
    ];
    let event = |lines: &[&str]| {
        let mut out = vec!["BEGIN:VEVENT".to_owned(), format!("UID:{uid}")];
        out.extend(lines.iter().map(|line| (*line).to_owned()));
        out.extend(people.iter().cloned());
        out.push("END:VEVENT".into());
        out
    };
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_owned(),
        "VERSION:2.0".into(),
        "METHOD:REQUEST".into(),
    ];
    if master {
        lines.extend(event(&[
            "SUMMARY:Weekly",
            "DTSTART:20990302T090000Z",
            "DTEND:20990302T100000Z",
            "RRULE:FREQ=WEEKLY;COUNT=4",
            "EXDATE:20990309T090000Z",
        ]));
        lines.extend(event(&[
            "SUMMARY:Moved",
            "RECURRENCE-ID:20990316T090000Z",
            "DTSTART:20990316T140000Z",
            "DTEND:20990316T150000Z",
        ]));
    } else {
        lines.extend(event(&[
            "SUMMARY:Moved later",
            "RECURRENCE-ID:20990323T090000Z",
            "DTSTART:20990323T160000Z",
            "DTEND:20990323T170000Z",
        ]));
    }
    lines.extend(["END:VCALENDAR".to_owned(), String::new()]);
    lines.join("\r\n")
}

#[tokio::test]
async fn invitation_content_sealed_without_its_row_id_is_refused_and_stores_nothing() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Work").await;
    let uid = format!("series-{}@example.com", hex(6));
    let email = attendee.email.clone();
    let mut request = import_request(
        series_request(&uid, "organizer@example.com", &email, true),
        Some(InvitationImportStatus::Accepted),
    );
    for version in [None, Some(1)] {
        request.encryption = Some(vec![InvitationEncryptionEntry {
            event_id: hex(16).into(),
            external_id: uid.clone(),
            encrypted_content: fake_envelope(),
            blind_index_tokens: None,
            encryption_key_version: version,
        }]);
        ok(attendee
            .post("/api/events/invitations/import-ics", to_json(&request))
            .await
            .expect_error(409, "Conflict", "Update the app to save this event."));
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE external_id LIKE $1 || '%'",
            &uid
        )
        .await,
        0
    );
}

#[tokio::test]
async fn mailed_series_skip_their_excluded_and_overridden_occurrences() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let uid = format!("series-{}@example.com", hex(6));
    let organizer = "organizer@example.com";
    let email = attendee.email.clone();
    let starts = |list: EventList| -> Vec<(String, String)> {
        list.events
            .into_iter()
            .map(|event| (event.start.0, event.end.0))
            .collect()
    };
    let at = |start: &str, end: &str| (start.to_owned(), end.to_owned());
    import(
        &mut attendee,
        &import_request(series_request(&uid, organizer, &email, true), None),
    )
    .await;
    let first = starts(
        list_events(
            &mut attendee,
            "2099-03-01T00:00:00.000Z",
            "2099-03-31T00:00:00.000Z",
        )
        .await,
    );
    import(
        &mut attendee,
        &import_request(series_request(&uid, organizer, &email, false), None),
    )
    .await;
    let second = starts(
        list_events(
            &mut attendee,
            "2099-03-01T00:00:00.000Z",
            "2099-03-31T00:00:00.000Z",
        )
        .await,
    );
    let monday = |day: u8| {
        at(
            &format!("2099-03-{day:02}T09:00:00.000Z"),
            &format!("2099-03-{day:02}T10:00:00.000Z"),
        )
    };
    assert_eq!(
        first,
        [
            monday(2),
            at("2099-03-16T14:00:00.000Z", "2099-03-16T15:00:00.000Z"),
            monday(23),
        ]
    );
    assert_eq!(
        second,
        [
            monday(2),
            at("2099-03-16T14:00:00.000Z", "2099-03-16T15:00:00.000Z"),
            at("2099-03-23T16:00:00.000Z", "2099-03-23T17:00:00.000Z"),
        ],
        "a later override joins without losing the series' earlier exceptions"
    );
}

async fn import(user: &mut TestUser, request: &ImportInvitationRequest) -> InvitationImportSummary {
    ok(user
        .post("/api/events/invitations/import-ics", to_json(request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

fn import_request(ics: String, status: Option<InvitationImportStatus>) -> ImportInvitationRequest {
    ImportInvitationRequest {
        ics_content: ics,
        status,
        calendar_id: None,
        encryption: None,
    }
}

async fn lookup(user: &mut TestUser, uid: &str) -> Option<Event> {
    let lookup: InvitationLookup = ok(user
        .get(&format!(
            "/api/events/invitations/by-external-id?externalId={}",
            percent_encode(uid)
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    lookup.event
}

fn percent_encode(value: &str) -> String {
    utf8_percent_encode(value, NON_ALPHANUMERIC).to_string()
}

fn summary(created: i64, updated: i64, errors: &[&str]) -> InvitationImportSummary {
    InvitationImportSummary {
        messages_scanned: 1,
        ics_parts_found: 1,
        events_created: created,
        events_updated: updated,
        events_deleted: 0,
        errors: errors.iter().map(|e| e.to_string()).collect(),
    }
}

/// An organizer's encrypted event inviting `attendee`, with its mailed invitation.
async fn invite(owner: &mut TestUser, attendee: &str) -> Event {
    let calendar = calendar_id(owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![participant(attendee)]);
    request.invitation_content = Some(invitation("Planning", &[attendee]));
    create_event(owner, &request).await
}

/// The attendee's staged copy of the organizer's invitation.
async fn staged_copy(attendee: &mut TestUser, organizer: &TestUser, event: &Event) -> Event {
    let uid = event.external_id.clone().expect("uid");
    let ics = request_ics(&uid, "REQUEST", &organizer.email, &attendee.email);
    import(attendee, &import_request(ics, None)).await;
    lookup(attendee, &uid).await.expect("staged copy")
}

#[tokio::test]
async fn new_invitees_get_a_noreply_invitation_with_an_ics_request() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let attendee = app.user().await;
    let outsider = guest();
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![
        ParticipantInput {
            email: attendee.email.to_uppercase(),
            display_name: Some("  Bee  ".into()),
            role: Some(ParticipantRole::Attendee),
            status: Some(ParticipantStatus::Pending),
        },
        participant(&outsider),
    ]);
    request.invitation_content = Some(InvitationContent {
        invitees: vec![attendee.email.to_uppercase(), outsider.clone()],
        title: "Planning".into(),
        description: Some("Agenda\nItems".into()),
        location: Some("Room 1".into()),
    });
    let event = create_event(&mut owner, &request).await;

    assert_eq!(event.warnings, None);
    assert_eq!(
        people(&event),
        {
            let mut expected = vec![
                person(&attendee.email, "attendee", "pending"),
                person(&outsider, "attendee", "pending"),
                person(&owner.email, "organizer", "accepted"),
            ];
            expected.sort();
            expected
        },
        "addresses are lowercased and the owner is the organizer"
    );
    let participants = event.participants.clone().expect("participants");
    let find = |email: &str| {
        participants
            .iter()
            .find(|p| p.email == email)
            .expect("participant")
            .clone()
    };
    assert_eq!(
        (
            find(&attendee.email).display_name.as_str(),
            find(&attendee.email).user_id.map(|id| id.0)
        ),
        ("Bee", Some(attendee.id.clone()))
    );
    assert_eq!(
        (
            find(&outsider).display_name.as_str(),
            find(&outsider).user_id
        ),
        (outsider.as_str(), None)
    );
    assert_eq!(
        stored_content(&app.db, &event.id.0).await.title,
        "",
        "the invitation copy is never stored"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE id = $1 AND (description IS NOT NULL OR location IS NOT NULL)",
            &event.id.0
        )
        .await,
        0
    );

    let uid = event.external_id.clone().expect("uid");
    for (email, name) in [
        (attendee.email.as_str(), "Bee"),
        (outsider.as_str(), outsider.as_str()),
    ] {
        let mail = sent_mail(&app, email, 1).await;
        assert_eq!(mail.len(), 1);
        let mail = &mail[0];
        assert_eq!(
            mail.subject, "Invitation: Planning @ Mon Mar 2, 2099 · 10:00 AM – 11:00 AM (CET)",
            "times show on the event's wall clock, like its invite.ics"
        );
        let lines: Vec<&str> = mail.text.lines().collect();
        assert_eq!(lines[0], format!("Hi {name},"));
        assert_eq!(
            lines[2],
            format!("{} invited you to \"Planning\".", owner.name)
        );
        assert_eq!(
            lines[3],
            "When: Mon Mar 2, 2099 · 10:00 AM – 11:00 AM (CET)"
        );
        assert_eq!(lines[4], "Location: Room 1");
        assert!(
            mail.text.contains("\n\nAgenda\nItems\n\n"),
            "missing invitation agenda"
        );
        assert!(
            mail.text.ends_with(&format!(
                "Open event: {}/calendar?eventId={}\n\nAn ICS calendar invite is attached.",
                app.origin, event.id
            )),
            "missing invitation link or attachment notice"
        );
        assert_eq!(mail.attachment_name.as_deref(), Some("invite.ics"));
        let ics = unfold(mail.ics.as_deref().expect("ics"));
        for line in [
            "METHOD:REQUEST".to_owned(),
            // The encrypted calendar name never leaves the device.
            "X-WR-CALNAME:Solace".to_owned(),
            format!("UID:{uid}"),
            "SUMMARY:Planning".to_owned(),
            "DESCRIPTION:Agenda\\nItems".to_owned(),
            "LOCATION:Room 1".to_owned(),
            "DTSTART:20990302T090000Z".to_owned(),
            format!("ORGANIZER;CN={}:mailto:{}", owner.name, owner.email),
            format!(
                "ATTENDEE;CN=Bee;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{}",
                attendee.email
            ),
            format!("ATTENDEE;CN={outsider};PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{outsider}"),
        ] {
            assert!(
                ics.split("\r\n").any(|l| l == line),
                "expected ICS property missing"
            );
        }
    }
    assert_no_mail(&app, &owner.email).await;

    let noreply = app
        .stalwart_account_id("noreply")
        .await
        .expect("noreply account");
    let kept = app
        .stalwart_admin(
            &["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
            json!([["Email/query", {"accountId": noreply, "filter": {"to": outsider}}, "q"]]),
        )
        .await;
    assert_eq!(
        kept["methodResponses"][0][1]["ids"],
        json!([]),
        "the noreply mailbox keeps no plaintext copy of the invitation"
    );
}

#[tokio::test]
async fn an_invitee_the_mail_server_refuses_is_reported_and_the_others_are_invited() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let invited = guest();
    // The test plan gives this domain neither mailboxes nor a catch-all, so Stalwart refuses every address in it.
    let refused = format!("nobody-{}@refused.example.com", hex(6));
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![participant(&refused), participant(&invited)]);
    request.invitation_content = Some(invitation("Planning", &[&refused, &invited]));
    let event = create_event(&mut owner, &request).await;

    let warnings = event.warnings.expect("a warning for the refused invitee");
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert_eq!(warnings[0].code, OperationWarningCode::EmailDeliveryFailed);
    assert_eq!(warnings[0].target.as_deref(), Some(refused.as_str()));
    assert_eq!(sent_mail(&app, &invited, 1).await.len(), 1);
}

#[tokio::test]
async fn encrypted_events_without_an_invitation_copy_send_no_mail() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let outsider = guest();
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![participant(&outsider)]);
    let event = create_event(&mut owner, &request).await;
    assert_eq!(people(&event), {
        let mut expected = vec![
            person(&outsider, "attendee", "pending"),
            person(&owner.email, "organizer", "accepted"),
        ];
        expected.sort();
        expected
    });
    assert_no_mail(&app, &outsider).await;
}

#[tokio::test]
async fn participant_lists_are_merged_and_normalized() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let first = guest();
    let second = guest();
    let chair = guest();
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![
        ParticipantInput {
            email: owner.email.clone(),
            display_name: Some("Me".into()),
            role: Some(ParticipantRole::Attendee),
            status: Some(ParticipantStatus::Declined),
        },
        ParticipantInput {
            email: first.clone(),
            display_name: Some("First".into()),
            role: None,
            status: Some(ParticipantStatus::Tentative),
        },
        ParticipantInput {
            email: first.to_uppercase(),
            display_name: None,
            role: None,
            status: Some(ParticipantStatus::Accepted),
        },
        ParticipantInput {
            email: second.clone(),
            display_name: None,
            role: None,
            status: Some(ParticipantStatus::Declined),
        },
        ParticipantInput {
            email: chair.clone(),
            display_name: None,
            role: Some(ParticipantRole::Organizer),
            status: Some(ParticipantStatus::Pending),
        },
    ]);
    request.invitation_content = Some(invitation("Planning", &[&first, &second, &chair]));
    let event = create_event(&mut owner, &request).await;
    let participants = event.participants.clone().expect("participants");
    let get = |email: &str| {
        participants
            .iter()
            .find(|p| p.email == email)
            .map(|p| {
                (
                    p.display_name.clone(),
                    String::from(p.role),
                    String::from(p.status),
                )
            })
            .expect("participant")
    };
    assert_eq!(participants.len(), 4, "duplicates merge");
    assert_eq!(
        get(&owner.email),
        (
            "Me".to_owned(),
            "organizer".to_owned(),
            "accepted".to_owned()
        ),
        "the owner is always the accepted organizer"
    );
    assert_eq!(
        get(&first),
        (
            "First".to_owned(),
            "attendee".to_owned(),
            "accepted".to_owned()
        ),
        "a later entry wins the status and keeps the earlier name"
    );
    assert_eq!(
        get(&second),
        (second.clone(), "attendee".to_owned(), "declined".to_owned())
    );
    assert_eq!(
        get(&chair),
        (chair.clone(), "organizer".to_owned(), "accepted".to_owned()),
        "a guest marked organizer stays one"
    );
    assert_eq!(sent_mail(&app, &first, 1).await.len(), 1);
    assert_eq!(sent_mail(&app, &second, 1).await.len(), 1);
    assert_no_mail(&app, &chair).await;
}

#[tokio::test]
async fn updating_participants_invites_only_new_people_and_removes_the_rest() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let kept = guest();
    let removed = guest();
    let added = guest();
    let calendar = calendar_id(&mut owner, "Work").await;
    let mut request = encrypted_event(&calendar, FUTURE_START, FUTURE_END);
    request.participants = Some(vec![participant(&kept), participant(&removed)]);
    request.invitation_content = Some(invitation("Planning", &[&kept, &removed]));
    let event = create_event(&mut owner, &request).await;
    assert_eq!(sent_mail(&app, &kept, 1).await.len(), 1);

    let update = UpdateEventRequest {
        encrypted_content: Some(fake_envelope()),
        encryption_key_version: Some(2),
        participants: Some(vec![participant(&kept), participant(&added)]),
        invitation_content: Some(invitation("Planning v2", &[&kept, &added])),
        ..UpdateEventRequest::default()
    };
    let updated: Event = ok(owner
        .put(&format!("/api/events/{}", event.id), to_json(&update))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let mut expected = vec![
        person(&added, "attendee", "pending"),
        person(&kept, "attendee", "pending"),
        person(&owner.email, "organizer", "accepted"),
    ];
    expected.sort();
    assert_eq!(people(&updated), expected);
    assert_eq!(
        updated
            .participants
            .as_ref()
            .map(|p| p.iter().map(|p| p.role.as_str()).collect::<Vec<_>>()),
        Some(vec!["organizer", "attendee", "attendee"]),
        "an update answers participants sorted, organizer first"
    );
    let added_mail = sent_mail(&app, &added, 1).await;
    assert_eq!(added_mail.len(), 1);
    assert!(
        added_mail[0]
            .subject
            .starts_with("Invitation: Planning v2 @ "),
        "{}",
        added_mail[0].subject
    );
    tokio::time::sleep(std::time::Duration::from_millis(750)).await;
    assert_eq!(
        sent_mail(&app, &kept, 1).await.len(),
        1,
        "no second invitation"
    );
    assert_eq!(
        sent_mail(&app, &removed, 1).await.len(),
        1,
        "removal sends nothing"
    );

    let cleared: Event = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"participants": []}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        people(&cleared),
        [person(&owner.email, "organizer", "accepted")]
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_participant WHERE event_id = $1",
            &event.id.0
        )
        .await,
        1
    );
}

#[tokio::test]
async fn reserved_addresses_are_hidden_and_purged_from_participants() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    sqlx::query(
        "INSERT INTO event_participant (id, event_id, email, role, status, created_at, updated_at) \
         VALUES ($1, $2, 'admin@solace.onl', 'attendee', 'accepted', now(), now())",
    )
    .bind(format!("suitepart{}", hex(8)))
    .bind(&event.id.0)
    .execute(&app.db)
    .await
    .expect("insert reserved participant");
    let fetched: Event = ok(owner
        .get(&format!("/api/events/{}", event.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        people(&fetched),
        [person(&owner.email, "organizer", "accepted")]
    );

    let error = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"participants": [{"email": "admin@solace.onl"}]}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Cannot invite system or administrative email addresses",
        ));
    assert_eq!(
        error["details"]["issues"][0]["path"],
        json!("participants.0.email")
    );
    ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"participants": []}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_participant WHERE event_id = $1 AND email = 'admin@solace.onl'",
            &event.id.0
        )
        .await,
        0,
        "any participant sync deletes reserved rows"
    );
}

#[tokio::test]
async fn mailbox_aliases_link_to_their_solace_user() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let attendee = app.user().await;
    let alias = format!("alias-{}@{}", hex(6), app.env.mail_domain);
    let entry = format!("suitedir{}", hex(8));
    sqlx::query(
        "INSERT INTO mail_directory_entry (id, user_id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, \
         public_key_armored, public_key_fingerprint, created_at, updated_at) \
         VALUES ($1, $2, $3, 'alias', $4, $5, 'domain', 'key', 'fingerprint', now(), now())",
    )
    .bind(&entry)
    .bind(&attendee.id)
    .bind(&alias)
    .bind(&app.env.mail_domain)
    .bind(format!("suiteacct{}", hex(8)))
    .execute(&app.db)
    .await
    .expect("insert directory entry");
    let event = invite(&mut owner, &alias).await;
    // Mail sync polls every linked directory row against Stalwart, so the fake account must not outlive the create.
    sqlx::query("DELETE FROM mail_directory_entry WHERE id = $1")
        .bind(&entry)
        .execute(&app.db)
        .await
        .expect("remove directory entry");
    let linked = event
        .participants
        .clone()
        .expect("participants")
        .into_iter()
        .find(|p| p.email == alias)
        .expect("alias participant");
    assert_eq!(linked.user_id.map(|id| id.0), Some(attendee.id.clone()));
    assert_eq!(
        linked.display_name, alias,
        "the directory has no name to offer"
    );
    assert_eq!(
        sent_mail(&app, &alias, 1).await.len(),
        1,
        "mail goes to the alias itself"
    );
}

#[tokio::test]
async fn participant_pictures_never_expose_remote_urls() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    for (image, expected) in [
        (Some("https://cdn.example.com/bee.png"), None),
        (Some("http://127.0.0.1/tracker.png"), None),
        (Some("javascript:alert(1)"), None),
        (
            Some("/api/profiles/avatars/aaaaaaaaaaaaaaaaaaaaaa"),
            Some("/api/profiles/avatars/aaaaaaaaaaaaaaaaaaaaaa".to_owned()),
        ),
        (None, None),
    ] {
        sqlx::query("UPDATE \"user\" SET image = $2 WHERE id = $1")
            .bind(&attendee.id)
            .bind(image)
            .execute(&app.db)
            .await
            .expect("set image");
        let fetched: Event = ok(owner
            .get(&format!("/api/events/{}", event.id))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        let picture = fetched
            .participants
            .expect("participants")
            .into_iter()
            .find(|p| p.email == attendee.email)
            .expect("attendee")
            .image;
        assert_eq!(picture, expected, "{image:?}");
    }
}

#[tokio::test]
async fn concurrent_imports_of_one_invitation_keep_separate_copies() {
    let app = TestApp::spawn().await;
    let mut first = app.user().await;
    let mut second = app.user().await;
    let organizer = guest();
    let uid = hex(16);
    let request =
        |email: &str| import_request(request_ics(&uid, "REQUEST", &organizer, email), None);
    let first_request = request(&first.email);
    let second_request = request(&second.email);
    let (a, b) = tokio::join!(
        import(&mut first, &first_request),
        import(&mut second, &second_request)
    );
    assert_eq!(a, summary(1, 0, &[]));
    assert_eq!(b, summary(1, 0, &[]));
    for user in [&mut first, &mut second] {
        let copy = lookup(user, &uid).await.expect("staged invitation");
        assert_eq!(copy.user_id.0, user.id);
    }
}

#[tokio::test]
async fn staged_invitations_land_in_the_hidden_invitations_calendar() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let uid = event.external_id.clone().expect("uid");
    assert_eq!(lookup(&mut attendee, &uid).await, None);
    let ics = request_ics(&uid, "REQUEST", &owner.email, &attendee.email);

    assert_eq!(
        import(&mut attendee, &import_request(ics.clone(), None)).await,
        summary(1, 0, &[])
    );
    let copy = lookup(&mut attendee, &uid).await.expect("copy");
    assert_eq!(copy.user_id.0, attendee.id);
    assert_eq!(
        (
            copy.calendar.name.as_str(),
            copy.calendar.is_visible,
            copy.calendar.color.as_str(),
            copy.calendar.kind.as_str()
        ),
        ("Invitations", false, "#78716c", "owned")
    );
    assert_eq!(
        (copy.title.as_str(), copy.encryption_state.as_str()),
        ("Planning", "plaintext"),
        "a staged import keeps the decrypted title on the server"
    );
    assert_eq!(copy.timezone, "Etc/UTC");
    assert!(copy.synced_at.is_some() && !copy.is_synced && copy.subscription_id.is_none());
    let mut expected = vec![
        person(&owner.email, "organizer", "accepted"),
        person(&attendee.email, "attendee", "pending"),
    ];
    expected.sort();
    assert_eq!(people(&copy), expected);
    let organizer = copy
        .participants
        .clone()
        .expect("participants")
        .into_iter()
        .find(|p| p.role == ParticipantRole::Organizer)
        .expect("organizer");
    assert_eq!(
        (
            organizer.display_name.as_str(),
            organizer.user_id.map(|id| id.0)
        ),
        ("Organizer", Some(owner.id.clone()))
    );
    assert_eq!(
        import(&mut attendee, &import_request(ics, None)).await,
        summary(0, 0, &[]),
        "an unchanged invitation is not rewritten"
    );
    let lookup_query: InvitationLookup = ok(attendee
        .get(&format!(
            "/api/events/invitations/by-external-id?externalId={}&syncRemote=false",
            percent_encode(&uid)
        ))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(lookup_query.event.map(|e| e.id), Some(copy.id.clone()));
    assert_eq!(
        lookup(&mut owner, &uid).await.map(|e| e.id),
        Some(event.id.clone()),
        "the organizer's own row answers the same id"
    );
    let list = list_events(
        &mut attendee,
        "2099-03-01T00:00:00.000Z",
        "2099-03-31T00:00:00.000Z",
    )
    .await;
    assert_eq!(
        list.calendars
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ["Invitations"],
        "a user whose first calendar is the staging one never gets the defaults"
    );
    assert_eq!(list.events.len(), 1);
}

#[tokio::test]
async fn accepting_needs_a_writable_calendar() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let uid = event.external_id.clone().expect("uid");
    let ics = request_ics(&uid, "REQUEST", &owner.email, &attendee.email);
    import(&mut attendee, &import_request(ics.clone(), None)).await;
    assert_eq!(
        import(
            &mut attendee,
            &import_request(ics, Some(InvitationImportStatus::Accepted))
        )
        .await,
        summary(
            0,
            0,
            &["No writable calendar is available for ICS mail imports."]
        )
    );
}

#[tokio::test]
async fn answering_a_staged_copy_needs_a_writable_calendar() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    let statuses = || async {
        sqlx::query_scalar::<_, String>(
            "SELECT string_agg(email || '=' || status, ',' ORDER BY email) FROM event_participant WHERE event_id = $1",
        )
        .bind(&copy.id.0)
        .fetch_one(&app.db)
        .await
        .expect("statuses")
    };
    let before = (
        row_snapshot(&app.db, "calendar_event", &copy.id.0).await,
        statuses().await,
    );
    // A bundle that predates client-seeded calendars has none, and the copy must not stay hidden as accepted.
    for status in ["accepted", "tentative"] {
        ok(attendee
            .post(
                &format!("/api/events/{}/rsvp", copy.id),
                json!({"status": status}),
            )
            .await
            .expect_error(
                400,
                "Validation Error",
                "No writable calendar is available. Create a calendar before accepting invitations.",
            ));
    }
    assert_eq!(
        (
            row_snapshot(&app.db, "calendar_event", &copy.id.0).await,
            statuses().await
        ),
        before
    );
    assert_no_mail(&app, &owner.email).await;
}

#[tokio::test]
async fn accepting_moves_the_copy_to_the_default_calendar_and_replies() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let personal = calendar_id(&mut attendee, "Personal").await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;

    let accepted: Event = ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "accepted"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(accepted.calendar.id.0, personal);
    let mut expected = vec![
        person(&owner.email, "organizer", "accepted"),
        person(&attendee.email, "attendee", "accepted"),
    ];
    expected.sort();
    assert_eq!(people(&accepted), expected);

    let replies = sent_mail(&app, &owner.email, 1).await;
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0].subject, "Accepted: Planning");
    assert_eq!(replies[0].text, "Bee accepted the invitation.");
    assert_eq!(replies[0].attachment_name.as_deref(), Some("reply.ics"));
    let ics = unfold(replies[0].ics.as_deref().expect("reply ics"));
    for line in [
        "METHOD:REPLY".to_owned(),
        format!("UID:{}", event.external_id.clone().expect("uid")),
        format!("ORGANIZER:mailto:{}", owner.email),
        format!(
            "ATTENDEE;CN=Bee;PARTSTAT=ACCEPTED:mailto:{}",
            attendee.email
        ),
    ] {
        assert!(
            ics.split("\r\n").any(|l| l == line),
            "expected ICS property missing"
        );
    }

    let tentative: Event = ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "tentative"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(people(&tentative).contains(&person(&attendee.email, "attendee", "tentative")));
    let replies = sent_mail(&app, &owner.email, 2).await;
    assert_eq!(replies.len(), 2);
    assert_eq!(replies[1].subject, "Tentative: Planning");
    assert!(
        unfold(replies[1].ics.as_deref().expect("ics"))
            .contains(&format!("PARTSTAT=TENTATIVE:mailto:{}", attendee.email))
    );
}

#[tokio::test]
async fn declining_keeps_a_hidden_tombstone_that_blocks_restaging() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Personal").await;
    let event = invite(&mut owner, &attendee.email).await;
    let uid = event.external_id.clone().expect("uid");
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "accepted"}),
        )
        .await
        .expect_status(200));
    ok(attendee
        .put(
            &format!("/api/notifications/event/{}", copy.id),
            json!({"notifications": [{"notificationType": "email", "minutesBefore": 30, "isEnabled": true}]}),
        )
        .await
        .expect_status(200));

    let declined: RsvpDeleted = ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "declined"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(declined, RsvpDeleted { deleted: true });
    let row = row_snapshot(&app.db, "calendar_event", &copy.id.0)
        .await
        .expect("tombstone stays");
    let staging: String = sqlx::query_scalar("SELECT name FROM calendar WHERE id = $1")
        .bind(row["calendar_id"].as_str().expect("calendar id"))
        .fetch_one(&app.db)
        .await
        .expect("calendar");
    assert_eq!(staging, "Invitations");
    assert_eq!(
        (
            row["title"].as_str(),
            row["description"].is_null(),
            row["location"].is_null()
        ),
        (Some(""), true, true),
        "a declined copy keeps no readable text"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_notification WHERE event_id = $1",
            &copy.id.0
        )
        .await,
        0,
        "reminders go with the decline"
    );
    let list = list_events(
        &mut attendee,
        "2099-03-01T00:00:00.000Z",
        "2099-03-31T00:00:00.000Z",
    )
    .await;
    assert!(list.events.is_empty(), "a declined copy is hidden");
    let replies = sent_mail(&app, &owner.email, 2).await;
    assert_eq!(
        replies
            .iter()
            .map(|m| m.subject.as_str())
            .collect::<Vec<_>>(),
        ["Accepted: Planning", "Declined: Planning"]
    );
    assert!(
        unfold(replies[1].ics.as_deref().expect("ics"))
            .contains(&format!("PARTSTAT=DECLINED:mailto:{}", attendee.email))
    );

    let ics = request_ics(&uid, "REQUEST", &owner.email, &attendee.email);
    assert_eq!(
        import(&mut attendee, &import_request(ics.clone(), None)).await,
        summary(0, 0, &[]),
        "a declined invitation is not staged again"
    );
    let fetched: Event = ok(attendee
        .get(&format!("/api/events/{}", copy.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(people(&fetched).contains(&person(&attendee.email, "attendee", "declined")));
    let unsealed = import(
        &mut attendee,
        &import_request(ics.clone(), Some(InvitationImportStatus::Accepted)),
    )
    .await;
    assert_eq!(
        unsealed.errors,
        [
            "Decrypted mail invitation: This calendar requires encrypted event details; automatic server-side mail import is unavailable."
        ],
        "an accepted copy outside staging needs its sealed details"
    );
    let mut sealed = import_request(ics, Some(InvitationImportStatus::Accepted));
    sealed.encryption = Some(vec![InvitationEncryptionEntry {
        event_id: hex(16).into(),
        external_id: uid.clone(),
        encrypted_content: fake_envelope(),
        blind_index_tokens: None,
        encryption_key_version: Some(2),
    }]);
    assert_eq!(
        import(&mut attendee, &sealed).await,
        summary(0, 1, &[]),
        "accepting again revives the copy"
    );
}

async fn readable_invitations(user: &mut TestUser) -> Vec<String> {
    ok(user
        .get("/api/events/search-corpus?readableInvitations=true")
        .await
        .expect_status(200)
        .and_then(|r| r.dto::<EventSearchCorpus>()))
    .events
    .into_iter()
    .map(|event| event.id.0)
    .collect()
}

#[tokio::test]
async fn the_corpus_lists_the_invitation_copies_still_readable_for_sealing() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let personal = calendar_id(&mut attendee, "Personal").await;
    create_event(
        &mut attendee,
        &encrypted_event(&personal, FUTURE_START, FUTURE_END),
    )
    .await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    assert_eq!(
        readable_invitations(&mut attendee).await,
        [copy.id.0.as_str()],
        "only the staged copy is readable"
    );

    ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "declined"}),
        )
        .await
        .expect_status(200));
    assert!(
        readable_invitations(&mut attendee).await.is_empty(),
        "a declined copy keeps no text to seal"
    );
    sqlx::query("UPDATE calendar_event SET title = 'Planning' WHERE id = $1")
        .bind(&copy.id.0)
        .execute(&app.db)
        .await
        .expect("an older tombstone kept its text");
    assert_eq!(
        readable_invitations(&mut attendee).await,
        [copy.id.0.as_str()],
        "declined copies that kept their text are listed too"
    );

    ok(attendee
        .post(
            &format!("/api/events/{}/seal-encryption", copy.id),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200));
    assert!(readable_invitations(&mut attendee).await.is_empty());
}

#[tokio::test]
async fn attendee_copies_are_read_only_and_deleting_declines() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let target = calendar_id(&mut attendee, "Family").await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    let before = row_snapshot(&app.db, "calendar_event", &copy.id.0).await;

    ok(attendee
        .put(&format!("/api/events/{}", copy.id), json!({"color": "red"}))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Imported invitation events are read-only for attendees.",
        ));
    for action in ["move", "duplicate"] {
        ok(attendee
            .post(
                "/api/events/bulk",
                json!({"action": action, "eventIds": [copy.id], "targetCalendarId": target}),
            )
            .await
            .expect_error(
                400,
                "Validation Error",
                "Imported invitation events are read-only for attendees (1 selected).",
            ));
    }
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &copy.id.0).await,
        before
    );

    let deleted: EventDeleted = ok(attendee
        .delete(&format!("/api/events/{}", copy.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted,
        EventDeleted {
            success: true,
            message: "Invitation declined and removed from your calendar".into(),
            deleted_event_id: copy.id.clone(),
            trash_id: None,
        }
    );
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &copy.id.0).await,
        None
    );
    let replies = sent_mail(&app, &owner.email, 1).await;
    assert_eq!(
        replies
            .iter()
            .map(|m| m.subject.as_str())
            .collect::<Vec<_>>(),
        ["Declined: Planning"]
    );

    let second = staged_copy(&mut attendee, &owner, &event).await;
    let bulk: BulkEventResult = ok(attendee
        .post(
            "/api/events/bulk",
            json!({"action": "delete", "eventIds": [second.id]}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (bulk.events_processed, bulk.message.as_str()),
        (1, "Successfully deleted 1 events")
    );
    assert!(
        row_snapshot(&app.db, "calendar_event", &second.id.0)
            .await
            .is_some(),
        "a bulk delete declines but keeps the tombstone"
    );
    assert_eq!(sent_mail(&app, &owner.email, 2).await.len(), 2);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM event_trash WHERE user_id = $1",
            &attendee.id
        )
        .await,
        0,
        "invitation copies are never trashed"
    );
}

#[tokio::test]
async fn cancellation_counts_each_distinct_uid_once_and_leaves_other_copies_alone() {
    let app = TestApp::spawn().await;
    let owner = app.user().await;
    let mut attendee = app.user().await;
    for uid in ["one", "two", "three"] {
        let ics = request_ics(uid, "REQUEST", &owner.email, &attendee.email);
        assert_eq!(
            import(&mut attendee, &import_request(ics, None)).await,
            summary(1, 0, &[])
        );
    }
    let cancel = request_ics("one", "CANCEL", &owner.email, &attendee.email);
    let (header, body) = cancel.split_once("BEGIN:VEVENT").unwrap();
    let event = body.split_once("END:VCALENDAR").unwrap().0;
    let second = event.replace("UID:one", "UID:two");
    let payload = format!(
        "{header}BEGIN:VEVENT{event}BEGIN:VEVENT{second}BEGIN:VEVENT{event}END:VCALENDAR\r\n"
    );
    assert_eq!(
        import(&mut attendee, &import_request(payload, None)).await,
        summary(0, 2, &[])
    );
    for uid in ["one", "two", "three"] {
        assert_eq!(
            lookup(&mut attendee, uid).await.unwrap().is_cancelled,
            uid != "three"
        );
    }
}

#[tokio::test]
async fn cancelled_copies_can_be_edited_and_removed() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let uid = event.external_id.clone().expect("uid");
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    let cancel = request_ics(&uid, "CANCEL", &owner.email, &attendee.email);
    assert_eq!(
        import(&mut attendee, &import_request(cancel, None)).await,
        summary(0, 1, &[])
    );
    let cancelled = lookup(&mut attendee, &uid).await.expect("copy");
    assert!(cancelled.is_cancelled);
    let error = ok(attendee
        .put(&format!("/api/events/{}", copy.id), json!({"color": "red"}))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Event encryption requires an active encryption session.",
        ));
    assert_eq!(
        error["details"],
        json!({"field": "encryptedContent"}),
        "a plaintext copy in a writable calendar must be sealed to change"
    );
    let edited: Event = ok(attendee
        .put(
            &format!("/api/events/{}", copy.id),
            json!({"color": "red", "encryptedContent": fake_envelope(), "encryptionKeyVersion": 2}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (edited.color.as_deref(), edited.title.as_str()),
        (Some("red"), "")
    );
    let deleted: EventDeleted = ok(attendee
        .delete(&format!("/api/events/{}", copy.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        deleted.message,
        "Cancelled event removed from your calendar"
    );
    assert_no_mail(&app, &owner.email).await;
}

#[tokio::test]
async fn only_the_invited_attendee_can_rsvp() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let mut stranger = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;

    let error = ok(owner
        .post(
            &format!("/api/events/{}/rsvp", event.id),
            json!({"status": "accepted"}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "This event does not have an attendee invitation for your account.",
        ));
    assert_eq!(error["details"], json!({"field": "eventId"}));
    for (user, id) in [(&mut attendee, &event.id), (&mut stranger, &copy.id)] {
        ok(user
            .post(
                &format!("/api/events/{id}/rsvp"),
                json!({"status": "accepted"}),
            )
            .await
            .expect_event_not_found());
    }
    let error = ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "maybe"}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "Invalid enum value. Expected 'accepted' | 'declined' | 'tentative', received 'maybe'",
        ));
    assert_eq!(error["details"]["issues"][0]["path"], json!("status"));
    ok(attendee
        .post(&format!("/api/events/{}/rsvp", copy.id), json!({"status": "pending"}))
        .await
        .expect_error(
            400,
            "Validation Error",
            "Invalid enum value. Expected 'accepted' | 'declined' | 'tentative', received 'pending'",
        ));
    expect_unknown_field(
        &attendee
            .post(
                &format!("/api/events/{}/rsvp", copy.id),
                json!({"status": "accepted", "eventId": event.id}),
            )
            .await,
        "eventId",
    );
    sqlx::query("UPDATE calendar_event SET subscription_id = 'suitesub' WHERE id = $1")
        .bind(&copy.id.0)
        .execute(&app.db)
        .await
        .expect("mark subscribed");
    ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", copy.id),
            json!({"status": "accepted"}),
        )
        .await
        .expect_event_not_found());
    assert_eq!(
        lookup(&mut attendee, &event.external_id.clone().expect("uid")).await,
        None,
        "subscription rows are not invitations"
    );
    assert_no_mail(&app, &owner.email).await;
}

/// Every route on someone else's event answers the same not-found error.
async fn assert_unreachable(user: &mut TestUser, event: &Event) {
    let path = format!("/api/events/{}", event.id);
    for response in [
        user.get(&path).await,
        user.put(&path, json!({"color": "red"})).await,
        user.post(&format!("{path}/rsvp"), json!({"status": "accepted"}))
            .await,
        user.delete(&path).await,
    ] {
        ok(response.expect_event_not_found());
    }
}

#[tokio::test]
async fn removed_attendees_never_reach_the_organizers_event() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let event = invite(&mut owner, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &owner, &event).await;
    assert_unreachable(&mut attendee, &event).await;
    let before = row_snapshot(&app.db, "calendar_event", &event.id.0).await;

    let updated: Event = ok(owner
        .put(
            &format!("/api/events/{}", event.id),
            json!({"participants": []}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        people(&updated),
        [person(&owner.email, "organizer", "accepted")]
    );
    assert_unreachable(&mut attendee, &event).await;
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event.id.0)
            .await
            .map(|row| row["encrypted_content"].clone()),
        before.map(|row| row["encrypted_content"].clone())
    );
    assert!(
        lookup(&mut attendee, &event.external_id.clone().expect("uid"))
            .await
            .is_some_and(|e| e.id == copy.id),
        "the attendee's own copy stays until the organizer sends a cancellation"
    );
    assert_eq!(
        sent_mail(&app, &attendee.email, 1).await.len(),
        1,
        "removal mails nothing"
    );
}

#[tokio::test]
async fn declining_from_mail_replies_and_records_a_tombstone() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let organizer = guest();
    let uid = format!("{}@example.com", hex(8));
    let ics = request_ics(&uid, "REQUEST", &organizer, &attendee.email);
    let declined: InvitationDeclined = ok(attendee
        .post(
            "/api/events/invitations/decline-ics",
            json!({"icsContent": ics}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(declined, InvitationDeclined { declined: true });
    let replies = sent_mail(&app, &organizer, 1).await;
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0].subject, "Declined: Planning");
    assert_eq!(
        replies[0].text,
        format!("{} declined the invitation.", attendee.email),
        "a mail decline names the address"
    );
    let reply = unfold(replies[0].ics.as_deref().expect("ics"));
    assert!(
        reply.contains(&format!("UID:{uid}\r\n")),
        "reply is missing the event UID"
    );
    assert!(
        reply.contains(&format!(
            "ATTENDEE;PARTSTAT=DECLINED:mailto:{}\r\n",
            attendee.email
        )),
        "reply is missing the declining attendee"
    );

    let tombstone = lookup(&mut attendee, &uid).await.expect("tombstone");
    assert_eq!(tombstone.calendar.name, "Invitations");
    assert!(people(&tombstone).contains(&person(&attendee.email, "attendee", "declined")));
    let stored = stored_content(&app.db, &tombstone.id.0).await;
    assert_eq!(
        (stored.title.as_str(), stored.description, stored.location),
        ("", None, None),
        "a declined invitation keeps none of its text"
    );
    assert_eq!(
        import(&mut attendee, &import_request(ics.clone(), None)).await,
        summary(0, 0, &[])
    );
    ok(attendee
        .post(
            "/api/events/invitations/decline-ics",
            json!({"icsContent": ics}),
        )
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &attendee.id
        )
        .await,
        1,
        "declining twice keeps one tombstone"
    );
    assert_eq!(sent_mail(&app, &organizer, 2).await.len(), 2);
}

#[tokio::test]
async fn replies_never_go_to_yourself_or_reserved_addresses() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let mut checked = Vec::new();
    for organizer in [
        attendee.email.clone(),
        format!("noreply+{}@example.com", hex(4)),
    ] {
        let uid = format!("{}@example.com", hex(8));
        let ics = request_ics(&uid, "REQUEST", &organizer, &attendee.email);
        ok(attendee
            .post(
                "/api/events/invitations/decline-ics",
                json!({"icsContent": ics}),
            )
            .await
            .expect_status(200));
        checked.push(organizer);
    }
    for organizer in &checked {
        assert_no_mail(&app, organizer).await;
    }
    let empty: InvitationDeclined = ok(attendee
        .post(
            "/api/events/invitations/decline-ics",
            json!({"icsContent": "BEGIN:VCALENDAR\r\nEND:VCALENDAR"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(empty.declined, "nothing to decline still answers declined");
    let error = ok(attendee
        .post(
            "/api/events/invitations/decline-ics",
            json!({"icsContent": ""}),
        )
        .await
        .expect_error(
            400,
            "Validation Error",
            "String must contain at least 1 character(s)",
        ));
    assert_eq!(error["details"]["issues"][0]["path"], json!("icsContent"));
}

#[tokio::test]
async fn invitation_lookups_are_validated_and_scoped() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut stranger = app.user().await;
    let event = invite(&mut owner, &guest()).await;
    let uid = event.external_id.clone().expect("uid");
    assert_eq!(
        lookup(&mut stranger, &uid).await,
        None,
        "scoped to the caller"
    );
    let cases = [
        (
            "externalId=",
            "String must contain at least 1 character(s)",
            "externalId",
        ),
        ("syncRemote=true", "Required", "externalId"),
        (
            "externalId=x&syncRemote=maybe",
            "Expected boolean, received string",
            "syncRemote",
        ),
    ];
    for (query, message, path) in cases {
        let error = ok(owner
            .get(&format!("/api/events/invitations/by-external-id?{query}"))
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(
            error["details"]["issues"][0]["path"],
            json!(path),
            "{query}"
        );
    }
    let long = "x".repeat(513);
    ok(owner
        .get(&format!(
            "/api/events/invitations/by-external-id?externalId={long}"
        ))
        .await
        .expect_error(
            400,
            "Validation Error",
            "String must contain at most 512 character(s)",
        ));
    let error = ok(owner
        .get("/api/events/invitations/by-external-id?externalId=%20%20")
        .await
        .expect_error(400, "Validation Error", "External event id is required"));
    assert_eq!(error["details"], json!({"field": "externalId"}));
    for flag in ["true", "false", ""] {
        let found: InvitationLookup = ok(owner
            .get(&format!(
                "/api/events/invitations/by-external-id?externalId=%20{}%20&syncRemote={flag}",
                percent_encode(&uid)
            ))
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(
            found.event.map(|e| e.id),
            Some(event.id.clone()),
            "trimmed, {flag}"
        );
    }
}

#[tokio::test]
async fn invitation_imports_are_validated() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let cases = [
        (
            json!({"icsContent": ""}),
            "String must contain at least 1 character(s)",
            "icsContent",
        ),
        (
            json!({"icsContent": "x", "status": "declined"}),
            "Invalid enum value. Expected 'accepted' | 'tentative', received 'declined'",
            "status",
        ),
        (
            json!({"icsContent": "x", "calendarId": "c".repeat(65)}),
            "String must contain at most 64 character(s)",
            "calendarId",
        ),
        (
            json!({"icsContent": "x", "encryption": [{"eventId": "e1", "externalId": "", "encryptedContent": "x"}]}),
            "String must contain at least 1 character(s)",
            "encryption.0.externalId",
        ),
        (
            json!({"icsContent": "x", "encryption": [{"eventId": "e1", "externalId": "u", "encryptedContent": "x", "blindIndexTokens": [""]}]}),
            "String must contain at least 1 character(s)",
            "encryption.0.blindIndexTokens.0",
        ),
        (
            json!({"icsContent": "x".repeat(1_048_577)}),
            "String must contain at most 1048576 character(s)",
            "icsContent",
        ),
    ];
    for (body, message, path) in cases {
        let error = ok(attendee
            .post("/api/events/invitations/import-ics", body)
            .await
            .expect_error(400, "Validation Error", message));
        assert_eq!(error["details"]["issues"][0]["path"], json!(path), "{path}");
    }
    expect_unknown_field(
        &attendee
            .post(
                "/api/events/invitations/import-ics",
                json!({"icsContent": "x", "encryption": [{"eventId": "e1", "externalId": "u", "encryptedContent": "x", "title": "Plain"}]}),
            )
            .await,
        "title",
    );
    assert_eq!(
        import(
            &mut attendee,
            &import_request("BEGIN:VCALENDAR\r\nEND:VCALENDAR".into(), None)
        )
        .await,
        summary(
            0,
            0,
            &["Decrypted mail invitation: no valid ICS events found."]
        )
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM calendar_event WHERE user_id = $1",
            &attendee.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn a_deeply_nested_invitation_fails_to_parse_and_the_server_keeps_serving() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let deep = format!(
        "BEGIN:VCALENDAR\r\n{}{}END:VCALENDAR\r\n",
        "BEGIN:X\r\n".repeat(50_000),
        "END:X\r\n".repeat(50_000)
    );
    assert_eq!(
        import(&mut attendee, &import_request(deep, None)).await,
        summary(
            0,
            0,
            &[
                "Decrypted mail invitation: Failed to parse ICS file: components nest more than 64 deep",
                "Decrypted mail invitation: no valid ICS events found."
            ]
        )
    );
    let ics = request_ics(
        &format!("deep-{}@example.com", hex(8)),
        "REQUEST",
        &guest(),
        &attendee.email,
    );
    assert_eq!(
        import(&mut attendee, &import_request(ics, None)).await,
        summary(1, 0, &[])
    );
}

#[tokio::test]
async fn imports_with_ciphertext_store_no_plaintext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut attendee = app.user().await;
    let personal = calendar_id(&mut attendee, "Personal").await;
    let event = invite(&mut owner, &attendee.email).await;
    let uid = event.external_id.clone().expect("uid");
    let ics = request_ics(&uid, "REQUEST", &owner.email, &attendee.email);
    let staged = staged_copy(&mut attendee, &owner, &event).await;
    assert_eq!(
        stored_content(&app.db, &staged.id.0).await.title,
        "Planning"
    );

    let ciphertext = fake_envelope();
    let mut request = import_request(ics, Some(InvitationImportStatus::Accepted));
    request.encryption = Some(vec![InvitationEncryptionEntry {
        event_id: staged.id.clone(),
        external_id: uid.clone(),
        encrypted_content: ciphertext.clone(),
        blind_index_tokens: Some(vec!["invite-token".into()]),
        encryption_key_version: Some(2),
    }]);
    assert_eq!(import(&mut attendee, &request).await, summary(0, 1, &[]));
    assert_eq!(
        stored_content(&app.db, &staged.id.0).await,
        StoredContent {
            title: String::new(),
            description: None,
            location: None,
            encrypted_content: Some(ciphertext),
            blind_index_tokens: None,
            encryption_state: "encrypted".into(),
            encryption_key_version: 2,
        },
        "the accepted copy is sealed in place"
    );
    let accepted = lookup(&mut attendee, &uid).await.expect("copy");
    assert_eq!(accepted.calendar.id.0, personal);
    assert!(people(&accepted).contains(&person(&attendee.email, "attendee", "accepted")));

    let sealed: Event = ok(attendee
        .post(
            &format!("/api/events/{}/rsvp", staged.id),
            json!({"status": "tentative"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(sealed.title, "");
    let replies = sent_mail(&app, &owner.email, 2).await;
    assert_eq!(
        replies
            .iter()
            .map(|m| m.subject.as_str())
            .collect::<Vec<_>>(),
        ["Accepted: Planning", "Tentative: Invitation"],
        "a sealed copy replies with a generic title"
    );
}

fn bound_entry(uid: &str, event_id: &str) -> InvitationEncryptionEntry {
    InvitationEncryptionEntry {
        external_id: uid.into(),
        event_id: event_id.to_owned().into(),
        encrypted_content: fake_envelope(),
        blind_index_tokens: None,
        encryption_key_version: Some(2),
    }
}

#[tokio::test]
async fn a_new_invitation_copy_takes_the_id_its_content_is_bound_to() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let uid = format!("bound-{}@example.com", hex(6));
    let id = hex(16);
    let mut request = import_request(
        request_ics(&uid, "REQUEST", "organizer@example.com", &attendee.email),
        None,
    );
    request.encryption = Some(vec![bound_entry(&uid, &id)]);

    import(&mut attendee, &request).await;
    let copy = lookup(&mut attendee, &uid).await.expect("copy");
    assert_eq!(copy.id.0, id);
    let stored = stored_content(&app.db, &id).await;
    assert_eq!(
        (
            stored.title.as_str(),
            stored.encryption_state.as_str(),
            stored.encryption_key_version
        ),
        ("", "encrypted", 2)
    );

    let other = format!("bound-{}@example.com", hex(6));
    let mut foreign = import_request(
        request_ics(&other, "REQUEST", "organizer@example.com", &attendee.email),
        None,
    );
    foreign.encryption = Some(vec![bound_entry(&other, "not-a-client-id")]);
    import(&mut attendee, &foreign).await;
    let staged = lookup(&mut attendee, &other).await.expect("staged copy");
    assert_ne!(staged.id.0, "not-a-client-id");
    assert_eq!(
        stored_content(&app.db, &staged.id.0)
            .await
            .encrypted_content,
        None,
        "content bound to an id the new copy cannot take is not stored"
    );
}

#[tokio::test]
async fn an_existing_copy_is_sealed_only_with_content_bound_to_its_own_id() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let uid = format!("bound-{}@example.com", hex(6));
    let ics = request_ics(&uid, "REQUEST", "organizer@example.com", &attendee.email);
    import(&mut attendee, &import_request(ics.clone(), None)).await;
    let staged = lookup(&mut attendee, &uid).await.expect("staged copy");

    let mut mismatched = import_request(ics.clone(), None);
    mismatched.encryption = Some(vec![bound_entry(&uid, &hex(16))]);
    import(&mut attendee, &mismatched).await;
    let stored = stored_content(&app.db, &staged.id.0).await;
    assert_eq!(
        (stored.title.as_str(), stored.encrypted_content),
        ("Planning", None),
        "content bound to another id would not open here, so the copy waits for the sweep"
    );

    let mut matching = import_request(ics, None);
    matching.encryption = Some(vec![bound_entry(&uid, &staged.id.0)]);
    import(&mut attendee, &matching).await;
    let stored = stored_content(&app.db, &staged.id.0).await;
    assert_eq!(
        (
            stored.title.as_str(),
            stored.encryption_state.as_str(),
            stored.encryption_key_version
        ),
        ("", "encrypted", 2)
    );
}

const IMPORT: &str = "/api/events/invitations/import-ics";
const DECLINE: &str = "/api/events/invitations/decline-ics";

#[tokio::test]
async fn an_invitation_opened_on_many_devices_at_once_is_stored_once() {
    let app = TestApp::spawn().await;
    for _ in 0..3 {
        let user = app.user().await;
        let ics = request_ics(&hex(16), "REQUEST", &guest(), &user.email);
        let statuses = at_once(
            &user,
            (0..8).map(|_| {
                let body = to_json(&import_request(ics.clone(), None));
                (Method::POST, IMPORT.to_owned(), Some(body))
            }),
        )
        .await;
        assert_eq!(statuses, [200; 8]);
        for table in ["calendar", "calendar_event"] {
            let rows = format!("SELECT count(*) FROM {table} WHERE user_id = $1");
            assert_eq!(count(&app.db, &rows, &user.id).await, 1, "{table}");
        }
    }
}

#[tokio::test]
async fn an_invitation_declined_while_other_devices_open_it_stays_declined() {
    let app = TestApp::spawn().await;
    for _ in 0..3 {
        let user = app.user().await;
        let ics = request_ics(&hex(16), "REQUEST", &guest(), &user.email);
        let statuses = at_once(
            &user,
            (0..8).map(|i| match i % 2 {
                0 => {
                    let body = to_json(&import_request(ics.clone(), None));
                    (Method::POST, IMPORT.to_owned(), Some(body))
                }
                _ => {
                    let body = json!({"icsContent": ics});
                    (Method::POST, DECLINE.to_owned(), Some(body))
                }
            }),
        )
        .await;
        assert_eq!(statuses, [200; 8]);
        let copies = "SELECT count(*) FROM calendar_event WHERE user_id = $1";
        assert_eq!(count(&app.db, copies, &user.id).await, 1);
        let declined = "SELECT count(*) FROM calendar_event e JOIN event_participant p ON p.event_id = e.id \
             WHERE p.user_id = $1 AND p.status = 'declined' AND e.title = ''";
        assert_eq!(count(&app.db, declined, &user.id).await, 1);
    }
}

#[tokio::test]
async fn an_invitation_accepted_while_other_devices_open_it_stays_accepted() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let personal = calendar_id(&mut user, "Personal").await;
    let uid = hex(16);
    let ics = request_ics(&uid, "REQUEST", &guest(), &user.email);
    // Each device found no copy yet and seals the content for an id of its own.
    let request = |ics: &str, status| {
        let mut request = import_request(ics.to_owned(), status);
        request.encryption = Some(vec![bound_entry(&uid, &hex(16))]);
        request
    };
    let statuses = at_once(
        &user,
        (0..8).map(|i| {
            let status = (i % 2 == 0).then_some(InvitationImportStatus::Accepted);
            let body = to_json(&request(&ics, status));
            (Method::POST, IMPORT.to_owned(), Some(body))
        }),
    )
    .await;
    assert_eq!(statuses, [200; 8]);
    assert_eq!(
        import(&mut user, &request(&ics, None)).await,
        summary(0, 0, &[]),
        "the last device to open it changes nothing"
    );
    let accepted = person(&user.email, "attendee", "accepted");
    let copy = lookup(&mut user, &uid).await.expect("copy");
    assert_eq!(copy.calendar.id.0, personal);
    assert!(people(&copy).contains(&accepted));
    let copies = "SELECT count(*) FROM calendar_event WHERE user_id = $1";
    assert_eq!(count(&app.db, copies, &user.id).await, 1);

    let moved = ics.replace("DTSTART:20990302T09", "DTSTART:20990302T08");
    import(&mut user, &request(&moved, None)).await;
    let copy = lookup(&mut user, &uid).await.expect("copy");
    assert_eq!(copy.calendar.name, "Invitations");
    assert!(
        !people(&copy).contains(&accepted),
        "a new time asks for a new answer"
    );
}

#[tokio::test]
async fn an_invitation_accepted_and_declined_at_once_ends_as_one_of_the_two() {
    let app = TestApp::spawn().await;
    let mut organizer = app.user().await;
    for _ in 0..4 {
        let mut attendee = app.user().await;
        calendar_id(&mut attendee, "Work").await;
        let event = invite(&mut organizer, &attendee.email).await;
        let copy = staged_copy(&mut attendee, &organizer, &event).await.id;
        let statuses = at_once(
            &attendee,
            (0..8).map(|i| {
                let status = ["accepted", "declined"][i % 2];
                let path = format!("/api/events/{copy}/rsvp");
                (Method::POST, path, Some(json!({"status": status})))
            }),
        )
        .await;
        assert_eq!(statuses, [200; 8]);
        let (status, visible, title): (String, bool, String) = sqlx::query_as(
            "SELECT p.status, c.is_visible, e.title FROM calendar_event e \
             JOIN calendar c ON c.id = e.calendar_id JOIN event_participant p ON p.event_id = e.id \
             WHERE e.id = $1 AND p.email = $2",
        )
        .bind(&copy.0)
        .bind(&attendee.email)
        .fetch_one(&app.db)
        .await
        .expect("answer");
        assert_eq!(visible, status == "accepted", "{status}");
        assert!(status == "accepted" || title.is_empty(), "{status}");
    }
}

#[tokio::test]
async fn an_event_the_database_refuses_leaves_the_ones_before_it() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let event = |title: &str| {
        let uid = hex(16);
        format!(
            "BEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:{title}\r\nDTSTART:20990302T090000Z\r\nDTEND:20990302T100000Z\r\nEND:VEVENT\r\n"
        )
    };
    // PostgreSQL stores no zero byte in text.
    let ics = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n{}{}END:VCALENDAR\r\n",
        event("Fine"),
        event("Not \0 fine")
    );
    assert_eq!(
        import(&mut user, &import_request(ics, None)).await,
        summary(
            0,
            0,
            &["Decrypted mail invitation: Unknown ICS import error"]
        )
    );
    let titles: Vec<String> =
        sqlx::query_scalar("SELECT title FROM calendar_event WHERE user_id = $1")
            .bind(&user.id)
            .fetch_all(&app.db)
            .await
            .expect("titles");
    assert_eq!(titles, ["Fine"]);
}

#[tokio::test]
async fn an_edit_whose_guests_are_refused_is_not_stored() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let calendar = calendar_id(&mut owner, "Work").await;
    let event = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await
    .id
    .0;
    let before = row_snapshot(&app.db, "calendar_event", &event).await;
    let mut unstorable = participant(&guest());
    // PostgreSQL stores no zero byte in text.
    unstorable.display_name = Some("\0".into());
    let update = UpdateEventRequest {
        start: Some("2099-03-02T08:00:00.000Z".into()),
        participants: Some(vec![participant(&guest()), unstorable]),
        ..UpdateEventRequest::default()
    };
    ok(owner
        .put(&format!("/api/events/{event}"), to_json(&update))
        .await
        .expect_status(500));
    assert_eq!(
        row_snapshot(&app.db, "calendar_event", &event).await,
        before
    );
    let guests = "SELECT count(*) FROM event_participant WHERE event_id = $1 AND role = 'attendee'";
    assert_eq!(count(&app.db, guests, &event).await, 0);
}

const HOLD_COPY: &str = "SELECT id FROM calendar_event WHERE id = $1 FOR UPDATE";

#[tokio::test]
async fn an_answer_is_returned_although_its_calendar_goes_while_the_organizer_is_mailed() {
    let app = TestApp::spawn().await;
    let mut organizer = app.user().await;
    let mut attendee = app.user().await;
    let target = calendar_id(&mut attendee, "Personal").await;
    let event = invite(&mut organizer, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &organizer, &event).await.id.0;
    let holding = hold(&app, HOLD_COPY, &copy).await;
    let mut phone = attendee.agent.clone();
    let path = format!("/api/events/{copy}/rsvp");
    let answer = json!({"status": "accepted"});
    let answering = tokio::spawn(async move { phone.post(&path, answer).await });
    until_waiting(&app.db, 1).await;
    // Another device's delete of the calendar, which waits for the account and runs before the mail is out.
    let delete = "WITH owner AS MATERIALIZED (SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE) \
         DELETE FROM calendar WHERE id = $2 AND user_id = (SELECT id FROM owner)";
    let delete = sqlx::query(delete)
        .bind(attendee.id.clone())
        .bind(target.clone());
    let db = app.db.clone();
    let deleting = tokio::spawn(async move { delete.execute(&db).await });
    until_waiting(&app.db, 2).await;
    holding.close().await.expect("let go");
    let deleted = deleting.await.expect("task").expect("delete");
    assert_eq!(deleted.rows_affected(), 1);
    let accepted: Event = ok(ok(answering.await.expect("request"))
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(accepted.calendar.id.0, target);
}

#[tokio::test]
async fn an_invitation_deleted_on_one_device_is_not_accepted_on_another() {
    let app = TestApp::spawn().await;
    let mut organizer = app.user().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Work").await;
    let event = invite(&mut organizer, &attendee.email).await;
    let copy = staged_copy(&mut attendee, &organizer, &event).await.id.0;
    let holding = hold(&app, HOLD_COPY, &copy).await;
    let (mut phone, mut laptop) = (attendee.agent.clone(), attendee.agent.clone());
    let path = format!("/api/events/{copy}");
    let deleting = tokio::spawn(async move { phone.delete(&path).await });
    until_waiting(&app.db, 1).await;
    let path = format!("/api/events/{copy}/rsvp");
    let answer = json!({"status": "accepted"});
    let accepting = tokio::spawn(async move { laptop.post(&path, answer).await });
    until_waiting(&app.db, 2).await;
    holding.close().await.expect("let go");
    ok(ok(deleting.await.expect("request")).expect_status(200));
    ok(ok(accepting.await.expect("request")).expect_status(404));
    let replies = sent_mail(&app, &organizer.email, 1).await;
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0].subject, "Declined: Planning");
}

#[tokio::test]
async fn a_cancellation_opened_while_another_device_opens_the_invitation_is_stored() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let run = hex(6);
    let guest = attendee.email.clone();
    let uids = ["c", "b", "a"].map(|name| format!("{name}-{run}"));
    let file = |method: &str, uids: &[&String]| {
        let one = |uid: &str| request_ics(uid, method, "boss@example.com", &guest);
        let whole = one("");
        let (header, _) = whole.split_once("BEGIN:VEVENT").expect("header");
        let events = uids.iter().map(|uid| {
            let ics = one(uid);
            let start = ics.find("BEGIN:VEVENT").expect("event");
            ics[start..ics.find("END:VCALENDAR").expect("end")].to_owned()
        });
        format!("{header}{}END:VCALENDAR\r\n", events.collect::<String>())
    };
    let [c, b, a] = &uids;
    let cancelled = to_json(&import_request(file("CANCEL", &[a, b, c]), None));
    let opened = to_json(&import_request(file("REQUEST", &[c, a]), None));
    for uid in &uids {
        import(
            &mut attendee,
            &import_request(file("REQUEST", &[uid]), None),
        )
        .await;
    }
    // The organizer moved two of them since, so they are found in another order than they were made in.
    for (uid, hours) in [(b, 1), (c, 2)] {
        let moved = "UPDATE calendar_event SET start = start + make_interval(hours => $2), \
             \"end\" = \"end\" + make_interval(hours => $2) WHERE external_id = $1";
        sqlx::query(moved)
            .bind(uid)
            .bind(hours)
            .execute(&app.db)
            .await
            .expect("change");
    }
    let between = lookup(&mut attendee, b).await.expect("copy").id.0;
    let holding = hold(&app, HOLD_COPY, &between).await;
    let mut requests = Vec::new();
    for (waiting, body) in [(1, cancelled), (2, opened)] {
        let mut device = attendee.agent.clone();
        requests.push(tokio::spawn(async move { device.post(IMPORT, body).await }));
        until_waiting(&app.db, waiting).await;
    }
    holding.close().await.expect("let go");
    // The older file takes back the one move it knows nothing of.
    for (request, updated) in requests.into_iter().zip([3, 1]) {
        let imported: InvitationImportSummary = ok(ok(request.await.expect("request"))
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert_eq!(imported, summary(0, updated, &[]));
    }
}

/// The organizer's mail about an event at this hour, as its version `sequence` or, for the same one, at `stamp`.
fn version(ics: &str, hour: &str, sequence: u32, stamp: &str) -> String {
    ics.replace("T090000Z", &format!("T{hour}0000Z"))
        .replace("T100000Z", &format!("T{hour}3000Z"))
        .replace(
            "DTSTAMP:20990101T000000Z",
            &format!("DTSTAMP:{stamp}\r\nSEQUENCE:{sequence}"),
        )
}

#[tokio::test]
async fn an_older_mail_never_undoes_a_newer_one() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Work").await;
    let guest = attendee.email.clone();
    let uid = format!("versions-{}", hex(6));
    let file = |method: &str| request_ics(&uid, method, "boss@example.com", &guest);
    let (monday, tuesday) = ("20990101T000000Z", "20990102T000000Z");
    let first = version(&file("REQUEST"), "09", 0, monday);
    let cancelled = version(&file("CANCEL"), "09", 1, monday);
    let again = version(&file("REQUEST"), "09", 1, tuesday);
    let moved = version(&file("REQUEST"), "14", 2, tuesday);
    let stored = async |user: &mut TestUser| {
        let copy = lookup(user, &uid).await.expect("copy");
        (copy.start.0[11..13].to_owned(), copy.is_cancelled)
    };
    let mut open = async |ics: &str| {
        let answer = import(&mut attendee, &import_request(ics.to_owned(), None)).await;
        (answer.events_updated, stored(&mut attendee).await)
    };
    let at = |hour: &str, is_cancelled| (hour.to_owned(), is_cancelled);
    assert_eq!(open(&first).await, (0, at("09", false)));
    assert_eq!(open(&cancelled).await, (1, at("09", true)));
    assert_eq!(open(&first).await, (0, at("09", true)));
    assert_eq!(open(&again).await, (1, at("09", false)), "invited again");
    assert_eq!(open(&cancelled).await, (0, at("09", false)));
    assert_eq!(open(&moved).await, (1, at("14", false)));
    assert_eq!(open(&first).await, (0, at("14", false)));
    // This mail changes nothing people see, but a cancellation from before it is still older.
    let same = version(&file("REQUEST"), "14", 4, tuesday);
    let late = version(&file("CANCEL"), "14", 3, tuesday);
    open(&same).await;
    assert_eq!(open(&late).await, (0, at("14", false)));

    let event_id = lookup(&mut attendee, &uid).await.expect("copy").id.0;
    let mut accept = import_request(first, Some(InvitationImportStatus::Accepted));
    accept.encryption = Some(vec![bound_entry(&uid, &event_id)]);
    let answer = import(&mut attendee, &accept).await;
    assert_eq!((answer.events_updated, answer.errors.len()), (0, 1));
    assert!(answer.errors[0].contains("changed since"), "{answer:?}");
    assert_eq!(stored(&mut attendee).await, at("14", false));
}

#[tokio::test]
async fn deleting_a_whole_invited_series_declines_it_once() {
    let app = TestApp::spawn().await;
    let organizer = app.user().await;
    let mut attendee = app.user().await;
    let uid = format!("series-{}@example.com", hex(6));
    let ics = series_request(&uid, &organizer.email, &attendee.email, true);
    import(&mut attendee, &import_request(ics, None)).await;
    let copy = lookup(&mut attendee, &uid).await.expect("copy");
    ok(attendee
        .delete(&format!("/api/recurring/event/{}?deleteScope=all", copy.id))
        .await
        .expect_status(200));
    let list = list_events(
        &mut attendee,
        "2099-03-01T00:00:00.000Z",
        "2099-04-30T00:00:00.000Z",
    );
    assert_eq!(list.await.events, []);
    sent_mail(&app, &organizer.email, 1).await;
    tokio::time::sleep(std::time::Duration::from_millis(750)).await;
    let replies = sent_mail(&app, &organizer.email, 1).await;
    assert_eq!(replies.len(), 1, "{replies:?}");
    let reply = replies[0].ics.as_deref().map(unfold).expect("a reply");
    assert!(reply.contains("PARTSTAT=DECLINED"), "{reply}");
}

/// The mail as the client answers it, with content sealed for each external id.
fn answer(
    ics: &str,
    status: InvitationImportStatus,
    sealed: &[(&str, &str)],
) -> ImportInvitationRequest {
    let mut request = import_request(ics.to_owned(), Some(status));
    let entries = sealed.iter().map(|(uid, id)| bound_entry(uid, id));
    request.encryption = Some(entries.collect());
    request
}

#[tokio::test]
async fn answering_from_mail_tells_the_organizer() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Work").await;
    let organizer = guest();
    let uid = format!("{}@example.com", hex(8));
    let id = hex(16);
    let ics = request_ics(&uid, "REQUEST", &organizer, &attendee.email);
    import(&mut attendee, &import_request(ics.clone(), None)).await;
    let staged = lookup(&mut attendee, &uid).await.expect("copy").id.0;
    let unsealed = import_request(ics.clone(), Some(InvitationImportStatus::Accepted));
    assert_eq!(import(&mut attendee, &unsealed).await.errors.len(), 1);
    assert_no_mail(&app, &organizer).await;
    for (sent, status, subject, partstat) in [
        (
            1,
            InvitationImportStatus::Accepted,
            "Accepted: Planning",
            "ACCEPTED",
        ),
        (
            2,
            InvitationImportStatus::Tentative,
            "Tentative: Planning",
            "TENTATIVE",
        ),
    ] {
        let request = answer(&ics, status, &[(&uid, &staged)]);
        assert_eq!(import(&mut attendee, &request).await, summary(0, 1, &[]));
        let replies = sent_mail(&app, &organizer, sent).await;
        assert_eq!(replies.len(), sent);
        assert_eq!(replies[sent - 1].subject, subject);
        let reply = unfold(replies[sent - 1].ics.as_deref().expect("ics"));
        for line in [
            "METHOD:REPLY".to_owned(),
            format!("UID:{uid}"),
            format!("ATTENDEE;PARTSTAT={partstat}:mailto:{}", attendee.email),
        ] {
            assert!(reply.split("\r\n").any(|l| l == line), "{line}: {reply}");
        }
    }

    let publisher = guest();
    let published = request_ics("open-day", "PUBLISH", &publisher, "somebody@example.com");
    let request = answer(
        &published,
        InvitationImportStatus::Accepted,
        &[("open-day", &id)],
    );
    assert_eq!(import(&mut attendee, &request).await, summary(1, 0, &[]));
    assert_no_mail(&app, &publisher).await;
}

/// A mail about one date of `series_request`'s series.
fn one_date(uid: &str, method: &str, date: &str, organizer: &str, attendee: &str) -> String {
    let at = format!("RECURRENCE-ID:{date}T090000Z");
    request_ics(uid, method, organizer, attendee)
        .replace("DTSTAMP:20990101T000000Z", &at)
        .replace("20990302T", &format!("{date}T"))
}

/// The days of March and their hours the reader's calendar shows.
async fn days(user: &mut TestUser) -> Vec<String> {
    let list = list_events(user, "2099-03-01T00:00:00.000Z", "2099-03-31T00:00:00.000Z").await;
    let cancelled = |event: &Event| if event.is_cancelled { " cancelled" } else { "" };
    list.events
        .iter()
        .map(|event| format!("{}{}", &event.start.0[8..13], cancelled(event)))
        .collect()
}

#[tokio::test]
async fn cancelling_one_date_keeps_the_rest_of_the_series() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let email = attendee.email.clone();
    let uid = format!("series-{}@example.com", hex(6));
    let boss = "boss@example.com";
    let ics = series_request(&uid, boss, &email, true);
    import(&mut attendee, &import_request(ics, None)).await;
    assert_eq!(days(&mut attendee).await, ["02T09", "16T14", "23T09"]);

    let monday = one_date(&uid, "CANCEL", "20990323", boss, &email);
    let request = import_request(monday, None);
    assert_eq!(import(&mut attendee, &request).await, summary(0, 1, &[]));
    assert_eq!(days(&mut attendee).await, ["02T09", "16T14"]);
    assert_eq!(import(&mut attendee, &request).await, summary(0, 0, &[]));
    assert!(
        !lookup(&mut attendee, &uid)
            .await
            .expect("series")
            .is_cancelled
    );

    let moved = one_date(&uid, "CANCEL", "20990316", boss, &email);
    let request = import_request(moved, None);
    assert_eq!(import(&mut attendee, &request).await, summary(0, 1, &[]));
    assert_eq!(days(&mut attendee).await, ["02T09", "16T14 cancelled"]);
    let own = format!("{uid}::RECURRENCE::2099-03-16T09:00:00.000Z");
    let date = lookup(&mut attendee, &own).await.expect("the moved date");
    ok(attendee
        .delete(&format!("/api/events/{}", date.id))
        .await
        .expect_status(200));
    assert_eq!(days(&mut attendee).await, ["02T09"]);

    let ics = series_request(&uid, boss, &email, true);
    import(&mut attendee, &import_request(ics, None)).await;
    let whole = request_ics(&uid, "CANCEL", boss, &email);
    import(&mut attendee, &import_request(whole, None)).await;
    let after = days(&mut attendee).await;
    assert!(
        after.iter().all(|day| day.ends_with("cancelled")),
        "{after:?}"
    );
}

#[tokio::test]
async fn cancelling_the_date_a_series_is_kept_as_cancels_it() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let email = attendee.email.clone();
    let uid = format!("series-{}@example.com", hex(6));
    let boss = "boss@example.com";
    let ics = series_request(&uid, boss, &email, true);
    let numbered = ics.replace("RRULE:FREQ=WEEKLY;COUNT=4", "RRULE:FREQ=MONTHLY;BYDAY=1MO");
    import(&mut attendee, &import_request(numbered, None)).await;
    let first = one_date(&uid, "CANCEL", "20990302", boss, &email);
    assert_eq!(
        import(&mut attendee, &import_request(first, None)).await,
        summary(0, 1, &[])
    );
    assert_eq!(days(&mut attendee).await, ["02T09 cancelled", "16T14"]);
}

#[tokio::test]
async fn declining_one_date_from_mail_keeps_the_rest_of_the_series() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let email = attendee.email.clone();
    let organizer = guest();
    let uid = format!("series-{}@example.com", hex(6));
    let ics = series_request(&uid, &organizer, &email, true);
    import(&mut attendee, &import_request(ics, None)).await;
    for (sent, date, left) in [
        (1, "20990323", &["02T09", "16T14"][..]),
        (2, "20990316", &["02T09"][..]),
    ] {
        let mail = one_date(&uid, "REQUEST", date, &organizer, &email);
        ok(attendee
            .post(DECLINE, json!({"icsContent": mail}))
            .await
            .expect_status(200));
        assert_eq!(days(&mut attendee).await, left);
        let replies = sent_mail(&app, &organizer, sent).await;
        let reply = unfold(replies[sent - 1].ics.as_deref().expect("ics"));
        for line in [
            format!("UID:{uid}"),
            format!("RECURRENCE-ID:{date}T090000Z"),
            format!("ATTENDEE;PARTSTAT=DECLINED:mailto:{email}"),
        ] {
            assert!(reply.split("\r\n").any(|l| l == line), "{line}: {reply}");
        }
    }
    let series = lookup(&mut attendee, &uid).await.expect("series");
    assert!(people(&series).contains(&person(&email, "attendee", "pending")));
}

#[tokio::test]
async fn an_answer_to_a_series_covers_the_dates_moved_before_it() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    let personal = calendar_id(&mut attendee, "Personal").await;
    let email = attendee.email.clone();
    let uid = format!("series-{}@example.com", hex(6));
    let ics = series_request(&uid, "boss@example.com", &email, true);
    import(&mut attendee, &import_request(ics.clone(), None)).await;
    let series = lookup(&mut attendee, &uid).await.expect("series").id.0;
    let own = format!("{uid}::RECURRENCE::2099-03-16T09:00:00.000Z");
    let moved = lookup(&mut attendee, &own).await.expect("moved date").id.0;
    let rsvp = format!("/api/events/{series}/rsvp");
    ok(attendee
        .post(&rsvp, json!({"status": "accepted"}))
        .await
        .expect_status(200));
    let copy = lookup(&mut attendee, &own).await.expect("moved date");
    assert_eq!(copy.calendar.id.0, personal);
    assert!(people(&copy).contains(&person(&email, "attendee", "accepted")));

    ok(attendee
        .post(DECLINE, json!({"icsContent": ics}))
        .await
        .expect_status(200));
    assert!(
        days(&mut attendee).await.is_empty(),
        "the moved date goes with its series"
    );

    let status = InvitationImportStatus::Accepted;
    let request = answer(&ics, status, &[(&uid, &series), (&own, &moved)]);
    assert_eq!(import(&mut attendee, &request).await.errors, [""; 0]);
    assert_eq!(days(&mut attendee).await, ["02T09", "16T14", "23T09"]);
}

#[tokio::test]
async fn mail_about_an_event_its_reader_made_changes_nothing() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let guest = guest();
    let invited = invite(&mut owner, &guest).await;
    let calendar = invited.calendar.id.0.clone();
    let alone = create_event(
        &mut owner,
        &encrypted_event(&calendar, FUTURE_START, FUTURE_END),
    )
    .await;
    for event in [invited, alone] {
        let uid = event.external_id.clone().expect("uid");
        for method in ["CANCEL", "REQUEST"] {
            let ics = request_ics(&uid, method, "somebody@example.com", &owner.email);
            import(&mut owner, &import_request(ics, None)).await;
        }
        let ics = request_ics(&uid, "REQUEST", "somebody@example.com", &owner.email);
        ok(owner
            .post(DECLINE, json!({"icsContent": ics}))
            .await
            .expect_status(200));
        let kept = lookup(&mut owner, &uid).await.expect("event");
        assert_eq!(
            (
                kept.is_cancelled,
                &kept.calendar.id.0,
                &kept.start,
                people(&kept)
            ),
            (false, &calendar, &event.start, people(&event))
        );
    }
}

#[tokio::test]
async fn a_sealed_copy_takes_the_text_of_the_newest_answered_mail() {
    let app = TestApp::spawn().await;
    let mut attendee = app.user().await;
    calendar_id(&mut attendee, "Personal").await;
    let uid = format!("versions-{}", hex(6));
    let file = request_ics(&uid, "REQUEST", "boss@example.com", &attendee.email);
    let first = version(&file, "09", 0, "20990101T000000Z");
    let id = hex(16);
    let accepted = InvitationImportStatus::Accepted;
    let mut open = async |ics: &str, status| {
        let mut request = answer(ics, accepted, &[(&uid, &id)]);
        request.status = status;
        let sealed = request.encryption.as_ref().unwrap()[0]
            .encrypted_content
            .clone();
        assert_eq!(import(&mut attendee, &request).await.errors, [""; 0]);
        let stored = stored_content(&app.db, &id).await;
        assert_eq!(stored.title, "");
        stored.encrypted_content == Some(sealed)
    };
    assert!(open(&first, Some(accepted)).await);
    assert!(
        !open(&first, None).await,
        "opening a mail again rewrites nothing"
    );
    let renamed = version(&file, "14", 1, "20990102T000000Z").replace("Planning", "Retro");
    assert!(
        open(&renamed, None).await,
        "a newer mail brings its own text"
    );
    assert!(!open(&renamed, None).await);
    assert!(
        open(&renamed, Some(accepted)).await,
        "so does the one answered"
    );
}
