//! `POST /api/internal/stalwart/webhook`: HMAC-signed Stalwart ingest events become opaque `new_mail` push jobs, deduplicated per message.

use serde_json::{Value, json};
use solace_api_tests::client::ApiResponse;
use solace_api_types::mail::StalwartWebhookResult;

use crate::helpers::{TestApp, hex, ok};
use crate::mail_support::{
    Mailbox, mailbox, method, post_signed, post_webhook, post_webhook_from, row_json,
    webhook_signature,
};

fn plain_error(response: &ApiResponse, status: u16, error: &str, message: &str) {
    assert_eq!(response.status.as_u16(), status, "{}", response.text());
    assert_eq!(
        ok(response.value()),
        json!({"error": error, "message": message}),
        "webhook errors are not the API envelope"
    );
}

fn result(response: &ApiResponse) -> StalwartWebhookResult {
    ok(ApiResponse {
        status: response.status,
        headers: response.headers.clone(),
        body: response.body.clone(),
    }
    .expect_status(200)
    .and_then(|r| r.dto()))
}

async fn append(owner: &mut Mailbox, sender: &str, message_id: &str) -> String {
    owner.append("inbox", json!({
        "from": [{"email": sender}], "to": [{"email": owner.user.email}], "subject": "Lunch?",
        "messageId": [message_id], "bodyValues": {"t": {"value": "Noon."}}, "textBody": [{"partId": "t", "type": "text/plain"}]
    })).await
}

async fn regular(owner: &mut Mailbox) -> String {
    append(owner, "sam@example.com", &format!("{}@example.com", hex(8))).await
}

fn ingest(data: Value) -> Value {
    json!({"id": hex(8), "createdAt": "2026-10-14T12:00:00Z", "type": "message-ingest.ham", "data": data})
}

#[tokio::test]
async fn an_outbox_insert_failure_is_retryable_and_replay_queues_once() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = regular(&mut owner).await;
    let trigger = format!("audit_outbox_{}", hex(8));
    sqlx::raw_sql(&format!("CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id = '{}' THEN RAISE EXCEPTION 'synthetic insert failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER {trigger} BEFORE INSERT ON notification_job FOR EACH ROW EXECUTE FUNCTION {trigger}();", owner.user.id)).execute(&app.db).await.unwrap();
    let payload = json!({"events": [ingest(json!({"accountId": owner.account_id(), "id": id}))]});
    assert_eq!(post_signed(&app, &payload).await.status.as_u16(), 500);
    assert!(new_mail_jobs(&app, &owner.user.id).await.is_empty());
    sqlx::raw_sql(&format!(
        "DROP TRIGGER {trigger} ON notification_job; DROP FUNCTION {trigger}();"
    ))
    .execute(&app.db)
    .await
    .unwrap();
    result(&post_signed(&app, &payload).await);
    result(&post_signed(&app, &payload).await);
    assert_eq!(new_mail_jobs(&app, &owner.user.id).await.len(), 1);
}

/// The `new_mail` push payloads queued for this user, oldest first.
async fn new_mail_jobs(app: &TestApp, user_id: &str) -> Vec<Value> {
    let rows: Vec<String> = sqlx::query_scalar(
        "SELECT payload::text FROM notification_job WHERE user_id = $1 AND kind = 'new_mail' ORDER BY created_at, id",
    )
    .bind(user_id)
    .fetch_all(&app.db)
    .await
    .expect("jobs");
    rows.iter()
        .map(|row| serde_json::from_str(row).expect("payload JSON"))
        .collect()
}

fn email_ids(jobs: &[Value]) -> Vec<String> {
    jobs.iter()
        .filter_map(|job| job["emailId"].as_str().map(str::to_owned))
        .collect()
}

/// Posts `payload`, which holds one linked ingest event; returns the email ids of the owner's push jobs.
async fn deliver(app: &TestApp, owner: &Mailbox, payload: &Value) -> Vec<String> {
    assert_eq!(result(&post_signed(app, payload).await).enqueued_count, 1);
    email_ids(&new_mail_jobs(app, &owner.user.id).await)
}

/// Marks the owner's push jobs as the notifications worker would.
async fn set_job_status(app: &TestApp, owner: &Mailbox, status: &str) {
    sqlx::query("UPDATE notification_job SET status = $2 WHERE user_id = $1")
        .bind(&owner.user.id)
        .bind(status)
        .execute(&app.db)
        .await
        .expect("job status");
}

#[tokio::test]
async fn unsigned_and_badly_signed_posts_are_refused() {
    let app = TestApp::spawn().await;
    let body = serde_json::to_vec(&json!({"events": []})).expect("body");
    let good = webhook_signature(&app.env.stalwart_webhook_secret, &body);
    let other_body = webhook_signature(&app.env.stalwart_webhook_secret, b"{}");
    let mut cases = vec![
        None,
        Some(webhook_signature("solace-test-wrong-secret", &body)),
        Some(good[..good.len() - 4].to_owned()),
        Some(format!("{good}AAAA")),
        Some("not base64!".to_owned()),
        Some(other_body),
        Some(String::new()),
    ];
    // Only the standard alphabet is accepted, although the decoder would take URL-safe input.
    let url_safe = good.replace('+', "-").replace('/', "_");
    if url_safe != good {
        cases.push(Some(url_safe));
    }
    for signature in cases {
        let response = post_webhook(&app, &body, signature.as_deref()).await;
        plain_error(&response, 401, "Unauthorized", "Invalid webhook signature.");
    }
    let response = post_webhook(&app, &body, Some(&format!("  {good} "))).await;
    assert_eq!(
        result(&response).processed_count,
        0,
        "the header is trimmed"
    );
}

#[tokio::test]
async fn unsigned_posts_are_rate_limited_per_address() {
    let app = TestApp::spawn().await;
    let address = format!("2001:db8:6::{}", hex(2));
    for _ in 0..30 {
        let response = post_webhook_from(&app, &address, b"{}", None).await;
        assert_eq!(response.status.as_u16(), 401);
    }
    let limited = post_webhook_from(&app, &address, b"{}", None).await;
    assert_eq!(limited.status.as_u16(), 429, "{}", limited.text());
    let body = ok(limited.value());
    assert_eq!(body["error"], json!("Too many requests"));
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|m| m.starts_with("Rate limit exceeded. Try again in ")),
        "{body}"
    );
    assert_eq!(body.as_object().map(|b| b.len()), Some(2), "{body}");

    let signed = post_signed(&app, &json!({"events": []})).await;
    assert_eq!(
        signed.status.as_u16(),
        200,
        "signed posts are limited separately"
    );
}

#[tokio::test]
async fn signed_bodies_must_be_well_formed_payloads() {
    let app = TestApp::spawn().await;
    let secret = &app.env.stalwart_webhook_secret;
    let post_raw = |body: &'static [u8]| {
        let signature = webhook_signature(secret, body);
        let app = &app;
        async move { post_webhook(app, body, Some(&signature)).await }
    };
    plain_error(
        &post_raw(b"{not-json").await,
        400,
        "Bad request",
        "Webhook body must be valid JSON.",
    );
    for body in [
        &br#"{"events":"not-an-array"}"#[..],
        br#"{"events":[{"data":{}}]}"#,
        br#"{"events":[{"type":7}]}"#,
        br#"[]"#,
    ] {
        let signature = webhook_signature(secret, body);
        plain_error(
            &post_webhook(&app, body, Some(&signature)).await,
            400,
            "Bad request",
            "Webhook payload is invalid.",
        );
    }
    let empty = post_raw(b"{}").await;
    assert_eq!(
        result(&empty),
        StalwartWebhookResult {
            ok: true,
            processed_count: 0,
            enqueued_count: 0,
            ignored_count: 0
        },
        "events default to none"
    );
}

#[tokio::test]
async fn oversized_bodies_are_rejected_before_the_signature_check() {
    let app = TestApp::spawn().await;
    let body = vec![b'x'; 256 * 1024 + 1];
    plain_error(
        &post_webhook(&app, &body, None).await,
        413,
        "Payload too large",
        "Webhook body exceeds the allowed size.",
    );
    let signature = webhook_signature(&app.env.stalwart_webhook_secret, &body);
    plain_error(
        &post_webhook(&app, &body, Some(&signature)).await,
        413,
        "Payload too large",
        "Webhook body exceeds the allowed size.",
    );

    // Without a Content-Length the body is measured after reading it.
    let path = std::env::temp_dir().join(format!("solace-webhook-{}.json", hex(6)));
    std::fs::write(&path, vec![b'x'; 300 * 1024]).expect("temp body");
    let file = tokio::fs::File::open(&path).await.expect("temp body");
    let streamed = reqwest::Client::new()
        .post(format!("{}/api/internal/stalwart/webhook", app.base_url))
        .header("content-type", "application/json")
        .header("x-forwarded-for", format!("2001:db8:7::{}", hex(2)))
        .body(reqwest::Body::from(file))
        .send()
        .await
        .expect("streamed webhook");
    std::fs::remove_file(&path).expect("remove temp body");
    let status = streamed.status().as_u16();
    let body: Value = streamed.json().await.expect("JSON");
    assert_eq!(status, 413, "{body}");
    assert_eq!(body["error"], json!("Payload too large"));
}

#[tokio::test]
async fn events_for_unlinked_mailboxes_and_other_types_are_not_pushed() {
    let app = TestApp::spawn().await;
    let stranger = format!("nobody-{}@{}", hex(4), app.env.mail_domain);
    let response = post_signed(
        &app,
        &json!({"events": [
            ingest(json!({"accountId": 99_999_999, "id": "b", "to": [stranger]})),
            {"type": "message-ingest.spam", "data": {"accountId": "x", "documentId": "8"}},
            {"type": "jmap-append", "data": {"accountId": "x", "documentId": "9"}},
            {"type": "telemetry.alert"},
            ingest(json!({"accountId": "x", "subject": "no document id"})),
            ingest(json!({"accountId": "", "documentId": "10"})),
        ]}),
    )
    .await;
    assert_eq!(
        result(&response),
        StalwartWebhookResult {
            ok: true,
            processed_count: 1,
            enqueued_count: 0,
            ignored_count: 5
        }
    );
}

#[tokio::test]
async fn linked_mailboxes_get_one_opaque_push_job_per_message() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let email = owner.user.email.clone();
    let id = regular(&mut owner).await;

    let first = post_signed(
        &app,
        &json!({"events": [
            ingest(json!({"accountId": account, "id": id, "to": [email], "from": "Sam <sam@example.com>", "subject": "Quarterly numbers", "messageId": "<abc@example.com>"})),
            {"type": "telemetry.alert"},
        ]}),
    )
    .await;
    assert_eq!(
        result(&first),
        StalwartWebhookResult {
            ok: true,
            processed_count: 1,
            enqueued_count: 1,
            ignored_count: 1
        }
    );
    let job = row_json(
        &app.db,
        "SELECT to_jsonb(j) - 'id' - 'user_id' - 'created_at' - 'updated_at' - 'available_at' FROM notification_job j \
         WHERE user_id = $1 AND kind = 'new_mail'",
        &owner.user.id,
    )
    .await;
    assert_eq!(
        job,
        json!({
            "kind": "new_mail",
            "channel": "push",
            "event_id": null,
            "payload": {"kind": "new_mail", "inboundCount": 1, "emailId": id, "accountId": account},
            "status": "pending",
            "attempts": 0,
            "claimed_at": null,
            "last_error": null,
        }),
        "no sender, subject or Message-ID reaches the outbox"
    );

    let second = regular(&mut owner).await;
    assert_ne!(id, second);
    let account_number = owner.telemetry_account_id();
    let batch = json!({"events": [
        ingest(json!({"accountId": account_number, "id": second, "subject": "Lunch?"})),
        ingest(json!({"accountId": account_number, "id": id, "subject": "Lunch?"})),
    ]});
    for _ in 0..2 {
        assert_eq!(result(&post_signed(&app, &batch).await).enqueued_count, 2);
        assert_eq!(
            email_ids(&new_mail_jobs(&app, &owner.user.id).await),
            [id.clone(), second.clone()]
        );
    }

    let third = regular(&mut owner).await;
    let invalid = json!({"events": [
        ingest(json!({"accountId": account, "documentId": third, "subject": "Lunch?"})),
        ingest(json!({"accountId": account, "id": third, "documentId": 0})),
        ingest(json!({"accountId": account, "id": 123})),
        ingest(json!({"accountId": account, "id": "bad id"})),
        ingest(json!({"accountId": account, "id": "p333333333331"})),
        ingest(json!({"accountId": 99_999_999, "id": third, "to": [email]})),
    ]});
    assert_eq!(result(&post_signed(&app, &invalid).await).enqueued_count, 0);
    ok(owner
        .user
        .put("/api/settings", json!({"pushNotifications": false}))
        .await
        .expect_status(200));
    let muted = json!({"events":[ingest(json!({"accountId": account, "id": third}))]});
    assert_eq!(result(&post_signed(&app, &muted).await).enqueued_count, 1);
    assert_eq!(
        email_ids(&new_mail_jobs(&app, &owner.user.id).await),
        [id, second]
    );
}

#[tokio::test]
async fn a_redelivered_message_is_pushed_again_only_after_its_push_was_skipped() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = regular(&mut owner).await;
    let delivery = json!({"events": [ingest(json!({"accountId": owner.account_id(), "id": id}))]});
    assert_eq!(
        deliver(&app, &owner, &delivery).await,
        std::slice::from_ref(&id)
    );
    assert_eq!(
        deliver(&app, &owner, &delivery).await,
        std::slice::from_ref(&id),
        "a pending push is not queued twice"
    );
    set_job_status(&app, &owner, "sent").await;
    assert_eq!(
        deliver(&app, &owner, &delivery).await,
        std::slice::from_ref(&id),
        "a sent push is not repeated"
    );
    set_job_status(&app, &owner, "skipped").await;
    assert_eq!(deliver(&app, &owner, &delivery).await, [id.clone(), id]);
}

#[tokio::test]
async fn reminder_mail_is_not_pushed_but_lookalikes_are() {
    let app = TestApp::spawn().await;
    let mut owner: Mailbox = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let noreply = format!("noreply@{}", app.env.mail_domain);
    let reminder_id =
        |label: &str| format!("solace-reminder.{label}{}@{}", hex(3), app.env.mail_domain);

    let reminder = append(&mut owner, &noreply, &reminder_id("real")).await;
    let other_sender = append(&mut owner, "sam@example.com", &reminder_id("lookalike")).await;
    let other_domain = append(&mut owner, &noreply, "solace-reminder.a@example.com").await;
    let mixed = json!({"events": [
        ingest(json!({"accountId": account, "id": reminder})),
        ingest(json!({"accountId": account, "id": other_sender})),
        ingest(json!({"accountId": account, "id": other_domain})),
    ]});
    assert_eq!(result(&post_signed(&app, &mixed).await).enqueued_count, 2);
    assert_eq!(
        email_ids(&new_mail_jobs(&app, &owner.user.id).await),
        [other_sender, other_domain]
    );
}

#[tokio::test]
async fn blocked_mail_and_mail_a_rule_marked_as_read_are_not_pushed() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let blocked = regular(&mut owner).await;
    let read = regular(&mut owner).await;
    let unread = regular(&mut owner).await;
    let marked = owner
        .jmap(json!([["Email/set", {
            "accountId": account,
            "update": {&blocked: {"keywords/$junk": true}, &read: {"keywords/$seen": true}}
        }, "mark"]]))
        .await;
    assert!(method(&marked, "mark")["notUpdated"].is_null(), "{marked}");
    let events: Vec<Value> = [&blocked, &read, &unread]
        .map(|id| ingest(json!({"accountId": account, "id": id})))
        .into();
    let response = post_signed(&app, &json!({"events": events})).await;
    assert_eq!(result(&response).enqueued_count, 1);
    assert_eq!(
        email_ids(&new_mail_jobs(&app, &owner.user.id).await),
        [unread]
    );
}

#[tokio::test]
async fn a_deleted_delivery_never_redirects_a_push_to_a_recent_message() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = append(&mut owner, "sam@example.com", "gone@example.com").await;
    append(&mut owner, "sam@example.com", "newer@example.com").await;
    let deleted = owner
        .jmap(json!([["Email/set", {
        "accountId": owner.account_id(), "destroy": [id]
    }, "delete"]]))
        .await;
    assert_eq!(method(&deleted, "delete")["destroyed"], json!([id]));
    let delivery = ingest(json!({"accountId": owner.telemetry_account_id(), "id": id}));
    let response = post_signed(&app, &json!({"events": [delivery]})).await;
    assert_eq!(result(&response).enqueued_count, 0);
    assert!(new_mail_jobs(&app, &owner.user.id).await.is_empty());
}

#[tokio::test]
async fn identical_subjects_keep_the_exact_jmap_id_even_with_conflicting_metadata() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let subject = "Lunch?";
    let mail = |label: &str| {
        json!({
            "from": [{"email": "sam@example.com"}], "to": [{"email": owner.user.email}],
            "subject": subject, "messageId": [format!("{label}@example.com")],
            "bodyValues": {"t": {"value": label}}, "textBody": [{"partId": "t", "type": "text/plain"}],
        })
    };
    let (a, b) = (mail("first"), mail("second"));
    let first = owner.append("inbox", a).await;
    let second = owner.append("inbox", b).await;
    assert_ne!(first, second);

    let batch = json!({"events": [
        ingest(json!({"accountId": owner.telemetry_account_id(), "id": first,
                      "subject": subject, "messageId": "<second@example.com>"})),
        ingest(json!({"accountId": owner.telemetry_account_id(), "id": second})),
    ]});
    for _ in 0..2 {
        assert_eq!(result(&post_signed(&app, &batch).await).enqueued_count, 2);
    }
    let ids = email_ids(&new_mail_jobs(&app, &owner.user.id).await);
    assert_eq!(ids, [first, second]);
    let reply = owner
        .jmap(json!([["Email/get", {
            "accountId": account, "ids": ids, "properties": ["id", "messageId"]
        }, "g"]]))
        .await;
    let opened = method(&reply, "g");
    for (id, label) in ids.iter().zip(["first", "second"]) {
        assert!(
            opened["list"]
                .as_array()
                .unwrap()
                .iter()
                .any(|message| message["id"] == *id
                    && message["messageId"] == json!([format!("{label}@example.com")])),
            "the pushed id must open the corresponding stored message"
        );
    }
}
