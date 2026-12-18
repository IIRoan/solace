use reqwest::Method;
use serde_json::json;
use solace_api_tests::client::{ApiResponse, ResponseResult};
use solace_api_types::push_devices::{NotificationPreviewAuthorization, PushDeviceRegistration};

use crate::helpers::{TestApp, TestUser, hex, ok};
use crate::mail_support::{Mailbox, mailbox};

const GRANT: &str = "/api/push/mail-preview-authorization";
const PREVIEW: &str = "/api/push/mail-preview";

async fn register(user: &mut TestUser, token: &str, bundle: &str) -> PushDeviceRegistration {
    ok(user
        .put(
            "/api/push/devices",
            json!({"token":token,"platform":"ios","bundleId":bundle,"environment":"sandbox"}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn authorize(user: &mut TestUser, token: &str) -> NotificationPreviewAuthorization {
    let response = ok(user
        .post(GRANT, json!({"token":token}))
        .await
        .expect_status(200));
    assert_eq!(response.headers.get("cache-control").unwrap(), "no-store");
    ok(response.dto())
}

async fn preview(user: &mut TestUser, token: &str, job: &str) -> ApiResponse {
    ok(user
        .agent
        .send(
            Method::POST,
            PREVIEW,
            Some(json!({"notificationJobId":job})),
            &[("authorization", &format!("Bearer {token}"))],
        )
        .await)
}

async fn enqueue_job(app: &TestApp, user: &TestUser, account: &str, email: &str) -> String {
    let id = hex(16);
    sqlx::query("INSERT INTO notification_job (id,user_id,kind,channel,payload,status,attempts,updated_at) VALUES ($1,$2,'new_mail','push',$3,'pending',1,NOW())")
        .bind(&id).bind(&user.id).bind(json!({"kind":"new_mail","emailId":email,"accountId":account}))
        .execute(&app.db).await.unwrap();
    id
}

async fn message(owner: &mut Mailbox) -> String {
    owner.append("inbox", json!({
        "from":[{"name":"Synthetic Sender","email":"sender@example.com"}],
        "to":[{"email":owner.user.email}],"subject":"Synthetic notification subject",
        "bodyValues":{"t":{"value":"Synthetic message text"}},"textBody":[{"partId":"t","type":"text/plain"}]
    })).await
}

#[tokio::test]
async fn preview_grants_need_a_session_and_its_own_enabled_mail_registration() {
    let app = TestApp::spawn().await;
    let mut anonymous = app.anonymous();
    ok(ok(anonymous.post(GRANT, json!({})).await).expect_status(401));
    ok(ok(anonymous.post(PREVIEW, json!({})).await).expect_status(401));
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let token = hex(32);
    let device = register(&mut owner, &token, "onl.solace.mail").await;
    ok(other
        .post(GRANT, json!({"token":token}))
        .await
        .expect_status(404));
    ok(owner
        .post(GRANT, json!({"token":"missing-device-token"}))
        .await
        .expect_status(404));
    let calendar = hex(32);
    register(&mut owner, &calendar, "onl.solace.calendar").await;
    ok(owner
        .post(GRANT, json!({"token":calendar}))
        .await
        .expect_status(404));
    let authorization = authorize(&mut owner, &token).await;
    assert!(authorization.token.starts_with("np1."));
    assert_ne!(authorization.token, token);
    sqlx::query("UPDATE push_device SET is_enabled=false WHERE id=$1")
        .bind(&device.device_id.0)
        .execute(&app.db)
        .await
        .unwrap();
    ok(owner
        .post(GRANT, json!({"token":token}))
        .await
        .expect_status(404));
}

#[tokio::test]
async fn a_preview_grant_reads_only_an_attempted_owned_notification_and_cannot_access_app_apis() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let message = message(&mut owner).await;
    let job = enqueue_job(&app, &owner.user, owner.account_id(), &message).await;
    let device_token = hex(32);
    register(&mut owner.user, &device_token, "onl.solace.mail").await;
    let grant = authorize(&mut owner.user, &device_token).await;
    let mut anonymous = app.anonymous();
    let response = ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(200));
    assert_eq!(response.headers.get("cache-control").unwrap(), "no-store");
    let value = ok(response.value());
    assert_eq!(value["sender"], "Synthetic Sender");
    assert_eq!(value["subject"], "Synthetic notification subject");
    assert_eq!(value.as_object().unwrap().len(), 3);
    ok(ok(anonymous
        .send(
            Method::POST,
            PREVIEW,
            Some(json!({"notificationJobId":job})),
            &[("authorization", &format!("Bearer {}", grant.token))],
        )
        .await)
    .expect_status(200));
    ok(owner
        .user
        .post(PREVIEW, json!({"notificationJobId":job}))
        .await
        .expect_status(401));
    ok(preview(&mut owner.user, "invalid-scope-token", &job)
        .await
        .expect_status(401));
    let mut tampered = grant.token.clone();
    tampered.push('x');
    ok(preview(&mut owner.user, &tampered, &job)
        .await
        .expect_status(401));
    ok(ok(anonymous
        .send(
            Method::GET,
            "/api/settings",
            None,
            &[("authorization", &format!("Bearer {}", grant.token))],
        )
        .await)
    .expect_status(401));
    ok(ok(anonymous
        .send(
            Method::POST,
            "/api/mail/jmap/jmap/",
            Some(
                json!({"using":["urn:ietf:params:jmap:core"],"methodCalls":[["Core/echo",{},"e"]]}),
            ),
            &[("authorization", &format!("Bearer {}", grant.token))],
        )
        .await)
    .expect_status(401));
    ok(ok(anonymous
        .send(
            Method::POST,
            PREVIEW,
            Some(json!({"notificationJobId":job,"emailId":message})),
            &[("authorization", &format!("Bearer {}", grant.token))],
        )
        .await)
    .expect_status(400));
    let other = app.user().await;
    let other_job = enqueue_job(&app, &other, owner.account_id(), &message).await;
    ok(preview(&mut owner.user, &grant.token, &other_job)
        .await
        .expect_status(404));
    sqlx::query("UPDATE notification_job SET attempts=0 WHERE id=$1")
        .bind(&job)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(404));
    sqlx::query("UPDATE notification_job SET attempts=1,status='sent' WHERE id=$1")
        .bind(&job)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(200));
    sqlx::query("UPDATE notification_job SET created_at=NOW()-interval '25 hours' WHERE id=$1")
        .bind(&job)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(404));
}

#[tokio::test]
async fn revoking_a_session_or_push_registration_revokes_its_preview_credential() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let message = message(&mut owner).await;
    let job = enqueue_job(&app, &owner.user, owner.account_id(), &message).await;
    let token = hex(32);
    let device = register(&mut owner.user, &token, "onl.solace.mail").await;
    let grant = authorize(&mut owner.user, &token).await;
    sqlx::query("UPDATE push_device SET is_enabled=false WHERE id=$1")
        .bind(&device.device_id.0)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(401));
    sqlx::query("UPDATE push_device SET is_enabled=true WHERE id=$1")
        .bind(&device.device_id.0)
        .execute(&app.db)
        .await
        .unwrap();
    let mut other = app.user().await;
    register(&mut other, &token, "onl.solace.mail").await;
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(401));
    let token = hex(32);
    register(&mut owner.user, &token, "onl.solace.mail").await;
    let grant = authorize(&mut owner.user, &token).await;
    sqlx::query("UPDATE session SET expires_at=NOW()-interval '1 second' WHERE user_id=$1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(401));
}

#[tokio::test]
async fn notification_previews_use_the_current_mailbox_binding_and_reject_nonmail_jobs() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let message = message(&mut owner).await;
    let job = enqueue_job(&app, &owner.user, owner.account_id(), &message).await;
    let token = hex(32);
    register(&mut owner.user, &token, "onl.solace.mail").await;
    let grant = authorize(&mut owner.user, &token).await;
    for statement in [
        "UPDATE notification_job SET kind='event_reminder' WHERE id=$1",
        "UPDATE notification_job SET kind='new_mail',channel='email' WHERE id=$1",
        "UPDATE notification_job SET channel='push',status='skipped' WHERE id=$1",
    ] {
        sqlx::query(statement)
            .bind(&job)
            .execute(&app.db)
            .await
            .unwrap();
        ok(preview(&mut owner.user, &grant.token, &job)
            .await
            .expect_status(404));
    }
    sqlx::query("UPDATE notification_job SET status='sent' WHERE id=$1")
        .bind(&job)
        .execute(&app.db)
        .await
        .unwrap();
    let other = app.user().await;
    sqlx::query("UPDATE mail_directory_entry SET user_id=$1 WHERE user_id=$2")
        .bind(&other.id)
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    ok(preview(&mut owner.user, &grant.token, &job)
        .await
        .expect_status(404));
}

#[tokio::test]
async fn adding_a_passkey_invalidates_a_preview_grant_issued_without_step_up() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let message = message(&mut owner).await;
    let job = enqueue_job(&app, &owner.user, owner.account_id(), &message).await;
    let token = hex(32);
    register(&mut owner.user, &token, "onl.solace.mail").await;
    let before = authorize(&mut owner.user, &token).await;
    ok(preview(&mut owner.user, &before.token, &job)
        .await
        .expect_status(200));
    let (mut authenticator, _) =
        crate::passkeys::register(&app, &mut owner.user, "Synthetic device").await;
    ok(preview(&mut owner.user, &before.token, &job)
        .await
        .expect_status(401));
    let mut stepped_up = app.anonymous();
    ok(
        solace_api_tests::seed::passkey_sign_in(&mut stepped_up, &mut authenticator, &app.origin)
            .await,
    );
    let grant = ok(ok(stepped_up.post(GRANT, json!({"token":token})).await).expect_status(200))
        .dto::<NotificationPreviewAuthorization>()
        .unwrap();
    ok(ok(stepped_up
        .send(
            Method::POST,
            PREVIEW,
            Some(json!({"notificationJobId":job})),
            &[("authorization", &format!("Bearer {}", grant.token))],
        )
        .await)
    .expect_status(200));
}

#[tokio::test]
async fn a_migrated_account_can_unregister_push_without_unlocked_keys() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let token = hex(32);
    register(&mut owner, &token, "onl.solace.mail").await;
    ok(owner.put("/api/e2ee/password", json!({"keyVersion":2,"enrollmentAuthKey":owner.password,"kdfSalt":"AAAAAAAAAAAAAAAAAAAAAA==","wrappedAccountKey":solace_api_tests::seed::fake_envelope(),"wrappedSearchKey":solace_api_tests::seed::fake_envelope()})).await.expect_status(200));
    sqlx::query("UPDATE user_encryption_password SET key_version=2 WHERE user_id=$1")
        .bind(&owner.id)
        .execute(&app.db)
        .await
        .unwrap();
    ok(owner.agent.send(Method::PUT, "/api/push/devices", Some(json!({"token":token,"platform":"ios","bundleId":"onl.solace.mail","environment":"sandbox"})), &[]).await.expect_status(409));
    ok(owner
        .agent
        .send(
            Method::DELETE,
            "/api/push/devices",
            Some(json!({"token":token})),
            &[],
        )
        .await
        .expect_status(200));
}

#[tokio::test]
async fn revoked_preview_grants_are_rate_limited_before_repeated_owner_lookups() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let token = hex(32);
    let device = register(&mut owner, &token, "onl.solace.mail").await;
    let grant = authorize(&mut owner, &token).await;
    sqlx::query("UPDATE push_device SET is_enabled=false WHERE id=$1")
        .bind(&device.device_id.0)
        .execute(&app.db)
        .await
        .unwrap();
    for _ in 0..120 {
        ok(preview(&mut owner, &grant.token, "synthetic-job")
            .await
            .expect_status(401));
    }
    ok(preview(&mut owner, &grant.token, "synthetic-job")
        .await
        .expect_status(429));
}
