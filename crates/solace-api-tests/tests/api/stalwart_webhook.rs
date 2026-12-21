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

fn ingest(data: Value) -> Value {
    json!({"id": hex(8), "createdAt": "2026-10-14T12:00:00Z", "type": "message-ingest.ham", "data": data})
}

async fn store(owner: &mut Mailbox, from: &str, message_id: &str) -> String {
    owner
        .append(
            "inbox",
            json!({
                "from": [{"email": from}], "to": [{"email": owner.user.email}],
                "subject": "Inbox fixture", "messageId": [message_id],
                "bodyValues": {"t": {"value": "Test message."}},
                "textBody": [{"partId": "t", "type": "text/plain"}],
            }),
        )
        .await
}

#[tokio::test]
async fn an_outbox_insert_failure_is_retryable_and_replay_queues_once() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = store(&mut owner, "sam@example.com", "retry@example.com").await;
    let trigger = format!("audit_outbox_{}", hex(8));
    sqlx::raw_sql(&format!("CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id = '{}' THEN RAISE EXCEPTION 'synthetic insert failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER {trigger} BEFORE INSERT ON notification_job FOR EACH ROW EXECUTE FUNCTION {trigger}();", owner.user.id)).execute(&app.db).await.unwrap();
    let payload = json!({"events": [ingest(json!({"accountId": owner.telemetry_account_id(), "id": id, "documentId": 1}))]});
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
    let owner = mailbox(&app).await;
    let account = owner.telemetry_account_id();
    let response = post_signed(
        &app,
        &json!({"events": [
            ingest(json!({"accountId": 99_999_999, "id": "eaaaaab", "to": [owner.user.email]})),
            {"type": "message-ingest.spam", "data": {"accountId": account, "id": "eaaaaab"}},
            {"type": "jmap-append", "data": {"accountId": account, "id": "eaaaaab"}},
            {"type": "telemetry.alert"},
            ingest(json!({"accountId": account, "documentId": 1})),
            ingest(json!({"accountId": account, "id": " ", "documentId": 2})),
            ingest(json!({"accountId": account, "id": 3, "documentId": 3})),
            ingest(json!({"accountId": "", "id": "eaaaaab"})),
        ]}),
    )
    .await;
    assert_eq!(
        result(&response),
        StalwartWebhookResult {
            ok: true,
            processed_count: 1,
            enqueued_count: 0,
            ignored_count: 7
        }
    );
    assert!(new_mail_jobs(&app, &owner.user.id).await.is_empty());
}

#[tokio::test]
async fn linked_mailboxes_get_one_opaque_push_job_per_message() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let email = owner.user.email.clone();
    let id = store(&mut owner, "sam@example.com", "abc@example.com").await;

    let first = post_signed(
        &app,
        &json!({"events": [
            ingest(json!({"accountId": owner.telemetry_account_id(), "id": id, "documentId": 1, "to": [email], "from": "Sam <sam@example.com>", "subject": "Quarterly numbers", "messageId": "<abc@example.com>"})),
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

    // A redelivered event is counted but not queued twice.
    let again = post_signed(
        &app,
        &json!({"events": [ingest(json!({"accountId": owner.telemetry_account_id(), "id": id, "documentId": 1}))]}),
    )
    .await;
    assert_eq!(result(&again).enqueued_count, 1);
    assert_eq!(email_ids(&new_mail_jobs(&app, &owner.user.id).await), [id]);

    // With app notifications off the event still counts as enqueued, but nothing is queued.
    ok(owner
        .user
        .put("/api/settings", json!({"pushNotifications": false}))
        .await
        .expect_status(200));
    let muted_id = store(&mut owner, "sam@example.com", "muted@example.com").await;
    let muted = post_signed(
        &app,
        &json!({"events": [ingest(json!({"accountId": owner.telemetry_account_id(), "id": muted_id, "documentId": 2}))]}),
    )
    .await;
    assert_eq!(result(&muted).enqueued_count, 1);
    assert_eq!(new_mail_jobs(&app, &owner.user.id).await.len(), 1);
}

#[tokio::test]
async fn a_redelivered_message_is_pushed_again_only_after_its_push_was_skipped() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = store(&mut owner, "sam@example.com", "skipped@example.com").await;
    let delivery =
        json!({"events": [ingest(json!({"accountId": owner.telemetry_account_id(), "id": id}))]});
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
    let mut owner = mailbox(&app).await;
    let account = owner.telemetry_account_id();
    let noreply = format!("noreply@{}", app.env.mail_domain);
    let reminder_id = format!("solace-reminder.{}@{}", hex(3), app.env.mail_domain);
    let reminder = store(&mut owner, &noreply, &reminder_id).await;
    let mut regular = Vec::new();
    for (from, message_id) in [
        ("other@example.com", reminder_id.as_str()),
        (&noreply, "solace-reminder.foreign@example.com"),
        (&noreply, "re.solace-reminder.lookalike@solace.test"),
        (&noreply, "ordinary@solace.test"),
    ] {
        regular.push(store(&mut owner, from, message_id).await);
    }
    // Envelope fields can differ from the stored headers, including for a redelivery.
    let mut events = vec![ingest(
        json!({"accountId": account, "id": reminder, "from": "other@example.com"}),
    )];
    for id in &regular {
        events.push(ingest(
            json!({"accountId": account, "id": id, "from": noreply, "messageId": reminder_id}),
        ));
    }
    let response = post_signed(&app, &json!({"events": events})).await;
    assert_eq!(result(&response).enqueued_count, 4);
    assert_eq!(
        email_ids(&new_mail_jobs(&app, &owner.user.id).await),
        regular
    );
}

#[tokio::test]
async fn a_deleted_delivery_never_redirects_a_push_to_a_recent_message() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let id = store(&mut owner, "sam@example.com", "gone@example.com").await;
    store(&mut owner, "sam@example.com", "newer@example.com").await;
    let deleted = owner
        .jmap(json!([["Email/set", {
        "accountId": owner.account_id(), "destroy": [id]
    }, "delete"]]))
        .await;
    assert_eq!(method(&deleted, "delete")["destroyed"], json!([id]));
    let delivery =
        ingest(json!({"accountId": owner.telemetry_account_id(), "id": id, "documentId": 1}));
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
        ingest(json!({"accountId": owner.telemetry_account_id(), "id": first, "documentId": 1,
                      "subject": subject, "messageId": "<second@example.com>"})),
        ingest(json!({"accountId": owner.telemetry_account_id(), "id": second, "documentId": 2})),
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
