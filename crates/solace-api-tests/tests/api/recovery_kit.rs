//! Recovery kits: storing one behind the current password and step-up, and the reset that consumes it.

use reqwest::Method;
use serde_json::{Value, json};
use solace_api_tests::client::{Agent, ResponseResult};
use solace_api_tests::seed::{fake_envelope, fake_token, passkey_sign_in};
use solace_api_types::e2ee::RecoveryKitStatus;

use crate::helpers::{
    TestApp, TestUser, auth_error, auth_key, count, expect_field_error, expect_unauthorized, hex,
    ok,
};
use crate::passkeys::register;

const INVALID_KIT: (&str, &str) = (
    "INVALID_RECOVERY_KIT",
    "Email or recovery key is incorrect.",
);

fn recovery_auth_key() -> String {
    format!("rk2:{}", fake_token())
}

fn kit_request(user: &TestUser, recovery_key: &str) -> Value {
    json!({
        "currentPassword": user.password,
        "recoveryAuthKey": recovery_key,
        "wrappedAccountKey": fake_envelope(),
        "wrappedSearchKey": fake_envelope(),
    })
}

async fn create_kit(user: &mut TestUser) -> String {
    let key = recovery_auth_key();
    let body = kit_request(user, &key);
    ok(user
        .put("/api/e2ee/recovery-kit", body)
        .await
        .expect_status(200));
    key
}

fn password_envelope() -> Value {
    json!({
        "kdfAlgorithm": "Argon2id",
        "kdfSalt": fake_token(),
        "kdfIterations": 3,
        "kdfMemoryKiB": 65536,
        "kdfParallelism": 4,
        "wrappedAccountKey": fake_envelope(),
        "wrappedSearchKey": fake_envelope(),
    })
}

fn complete_body(user: &TestUser, key: &str, new_password: &str) -> Value {
    json!({
        "email": user.email,
        "recoveryAuthKey": key,
        "newPassword": auth_key(new_password, &user.email),
        "passwordEnvelope": password_envelope(),
    })
}

async fn sign_in_status(app: &TestApp, email: &str, password: &str) -> u16 {
    ok(app
        .anonymous()
        .post(
            "/api/auth/sign-in/email",
            json!({"email": email, "password": password}),
        )
        .await)
    .status
    .as_u16()
}

async fn start(agent: &mut Agent, email: &str, key: &str) -> solace_api_tests::client::ApiResponse {
    ok(agent
        .post(
            "/api/auth/recovery/start",
            json!({"email": email, "recoveryAuthKey": key}),
        )
        .await)
}

#[tokio::test]
async fn obsolete_kit_verifiers_require_renewal_and_cannot_recover() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for prefix in ["", "rk2:"] {
        let proof = create_kit(&mut user).await;
        let obsolete = format!("{prefix}{}", "0".repeat(64));
        sqlx::query("UPDATE user_recovery_kit SET auth_key_hash=$1 WHERE user_id=$2")
            .bind(obsolete)
            .bind(&user.id)
            .execute(&app.db)
            .await
            .expect("old verifier fixture");
        let status: RecoveryKitStatus = ok(user.get("/api/e2ee/recovery-kit").await.dto());
        assert!(!status.exists);
        assert_eq!(status.requires_renewal, Some(true));
        auth_error(
            &start(&mut app.anonymous(), &user.email, &proof).await,
            401,
            INVALID_KIT.0,
            INVALID_KIT.1,
        );
        let replacement = create_kit(&mut user).await;
        assert_ne!(replacement, proof);
        let status: RecoveryKitStatus = ok(user.get("/api/e2ee/recovery-kit").await.dto());
        assert!(status.exists);
        assert_eq!(status.requires_renewal, None);
        ok(start(&mut app.anonymous(), &user.email, &replacement)
            .await
            .expect_status(200));
    }
}

#[tokio::test]
async fn migrating_keys_retires_the_old_kit_and_a_retry_keeps_its_replacement() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let new_password = fake_token();
    let old = password_envelope();
    ok(user
        .put("/api/e2ee/password", old.clone())
        .await
        .expect_status(200));
    let (_, _) = register(&app, &mut user, "Synthetic device").await;
    let key = create_kit(&mut user).await;
    let mut recovery = app.anonymous();
    ok(start(&mut recovery, &user.email, &key)
        .await
        .expect_status(200));
    let before: (String, i64, i64) = sqlx::query_as(
        "SELECT password, (SELECT count(*) FROM session WHERE user_id = $1), (SELECT count(*) FROM passkey WHERE user_id = $1) FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    ).bind(&user.id).fetch_one(&app.db).await.expect("account snapshot");
    let mut next = password_envelope();
    next["keyVersion"] = json!(2);
    next["enrollmentAuthKey"] = json!(user.password);
    let migration = json!({
        "expectedKdfSalt": old["kdfSalt"],
        "expectedWrappedAccountKey": old["wrappedAccountKey"],
        "passwordEnvelope": next,
    });
    let headers = [
        ("x-solace-encryption-version", "2"),
        ("x-solace-account-key-version", "2"),
    ];
    ok(user
        .agent
        .send(
            Method::PUT,
            "/api/e2ee/migrate",
            Some(migration.clone()),
            &headers,
        )
        .await
        .expect_status(200));
    let mut stale_reset = complete_body(&user, &key, &new_password);
    stale_reset["removePasskeys"] = json!(true);
    auth_error(
        &ok(recovery
            .post("/api/auth/recovery/complete", stale_reset)
            .await),
        401,
        INVALID_KIT.0,
        INVALID_KIT.1,
    );
    let after: (String, i64, i64) = sqlx::query_as(
        "SELECT password, (SELECT count(*) FROM session WHERE user_id = $1), (SELECT count(*) FROM passkey WHERE user_id = $1) FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    ).bind(&user.id).fetch_one(&app.db).await.expect("unchanged account");
    assert_eq!(before, after);
    let status = ok(user
        .agent
        .send(Method::GET, "/api/e2ee/recovery-kit", None, &headers)
        .await
        .expect_status(200)
        .and_then(|response| response.value()));
    assert_eq!(status["exists"], false);
    assert_eq!(status["requiresRenewal"], true);
    ok(user
        .agent
        .send(Method::DELETE, "/api/e2ee/recovery-kit", None, &headers)
        .await
        .expect_status(404));
    let retained = ok(user
        .agent
        .send(Method::GET, "/api/e2ee/recovery-kit", None, &headers)
        .await
        .value());
    assert_eq!(retained["requiresRenewal"], true);
    let replacement_key = recovery_auth_key();
    let mut replacement = kit_request(&user, &replacement_key);
    ok(user
        .agent
        .send(
            Method::PUT,
            "/api/e2ee/recovery-kit",
            Some(replacement.clone()),
            &headers,
        )
        .await
        .expect_status(409));
    replacement["keyVersion"] = json!(2);
    ok(user
        .agent
        .send(
            Method::PUT,
            "/api/e2ee/recovery-kit",
            Some(replacement),
            &headers,
        )
        .await
        .expect_status(200));
    ok(user
        .agent
        .send(Method::PUT, "/api/e2ee/migrate", Some(migration), &headers)
        .await
        .expect_status(200));
    ok(start(&mut recovery, &user.email, &replacement_key)
        .await
        .expect_status(200));
    let mut fresh_reset = complete_body(&user, &replacement_key, &new_password);
    auth_error(
        &ok(recovery
            .post("/api/auth/recovery/complete", fresh_reset.clone())
            .await),
        401,
        INVALID_KIT.0,
        INVALID_KIT.1,
    );
    fresh_reset["passwordEnvelope"]["keyVersion"] = json!(2);
    ok(recovery
        .post("/api/auth/recovery/complete", fresh_reset)
        .await
        .expect_status(200));
    let generation: i32 =
        sqlx::query_scalar("SELECT key_version FROM user_encryption_password WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .expect("root generation");
    assert_eq!(generation, 2);
}

async fn wait_for_database_waiters(app: &TestApp, expected: i64) {
    tokio::time::timeout(std::time::Duration::from_secs(8), async {
        loop {
            let waiting: i64 = sqlx::query_scalar("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
                .fetch_one(&app.db).await.expect("lock waiters");
            if waiting >= expected { break; }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    }).await.expect("requests reached the controlled database lock");
}

#[tokio::test]
async fn key_migration_and_recovery_cannot_commit_over_each_other() {
    for recovery_first in [true, false] {
        let app = TestApp::spawn().await;
        let mut user = app.user().await;
        let old = password_envelope();
        ok(user
            .put("/api/e2ee/password", old.clone())
            .await
            .expect_status(200));
        let key = create_kit(&mut user).await;
        let mut next = password_envelope();
        next["keyVersion"] = json!(2);
        next["enrollmentAuthKey"] = json!(user.password);
        let migration = json!({"expectedKdfSalt":old["kdfSalt"], "expectedWrappedAccountKey":old["wrappedAccountKey"], "passwordEnvelope":next});
        let reset = complete_body(&user, &key, &fake_token());
        let mut owner = user.agent.clone();
        let mut anonymous = app.anonymous();
        let mut lock = app.db.begin().await.expect("transaction");
        sqlx::query("SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE")
            .bind(&user.id)
            .execute(&mut *lock)
            .await
            .expect("owner lock");
        let migrate = async move {
            owner
                .send(
                    Method::PUT,
                    "/api/e2ee/migrate",
                    Some(migration),
                    &[
                        ("x-solace-encryption-version", "2"),
                        ("x-solace-account-key-version", "2"),
                    ],
                )
                .await
                .expect("migration request")
        };
        let recover = async move {
            anonymous
                .post("/api/auth/recovery/complete", reset)
                .await
                .expect("recovery request")
        };
        let (recovered, migrated) = if recovery_first {
            let recovered = tokio::spawn(recover);
            wait_for_database_waiters(&app, 1).await;
            let migrated = tokio::spawn(migrate);
            (recovered, migrated)
        } else {
            let migrated = tokio::spawn(migrate);
            wait_for_database_waiters(&app, 1).await;
            let recovered = tokio::spawn(recover);
            (recovered, migrated)
        };
        wait_for_database_waiters(&app, 2).await;
        lock.rollback().await.expect("release owner");
        let recovered = recovered.await.expect("recovery completed");
        let migrated = migrated.await.expect("migration completed");
        let generation: i32 = sqlx::query_scalar(
            "SELECT key_version FROM user_encryption_password WHERE user_id = $1",
        )
        .bind(&user.id)
        .fetch_one(&app.db)
        .await
        .expect("generation");
        if recovery_first {
            ok(recovered.expect_status(200));
            ok(migrated.expect_status(409));
            assert_eq!(generation, 1);
        } else {
            ok(migrated.expect_status(200));
            auth_error(&recovered, 401, INVALID_KIT.0, INVALID_KIT.1);
            assert_eq!(generation, 2);
        }
    }
}

#[tokio::test]
async fn a_password_change_cannot_overwrite_a_recovery_after_verifying_the_old_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let recovered_password = fake_token();
    let stale_password = fake_token();
    ok(user
        .put("/api/e2ee/password", password_envelope())
        .await
        .expect_status(200));
    let key = create_kit(&mut user).await;
    let reset = complete_body(&user, &key, &recovered_password);
    let change = json!({
        "email":user.email,
        "currentPassword":user.password,
        "newPassword":auth_key(&stale_password, &user.email),
        "passwordEnvelope":password_envelope(),
    });
    let mut owner = user.agent.clone();
    let mut anonymous = app.anonymous();
    let mut lock = app.db.begin().await.expect("transaction");
    sqlx::query("SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE")
        .bind(&user.id)
        .execute(&mut *lock)
        .await
        .expect("owner lock");
    let recovered = tokio::spawn(async move {
        anonymous
            .post("/api/auth/recovery/complete", reset)
            .await
            .expect("recovery request")
    });
    wait_for_database_waiters(&app, 1).await;
    let changed = tokio::spawn(async move {
        owner
            .post("/api/auth/change-password", change)
            .await
            .expect("password change")
    });
    wait_for_database_waiters(&app, 2).await;
    lock.rollback().await.expect("release owner");
    ok(recovered
        .await
        .expect("recovery completed")
        .expect_status(200));
    let changed = changed.await.expect("password change completed");
    ok(changed.expect_status(400));
    assert_eq!(
        sign_in_status(
            &app,
            &user.email,
            &auth_key(&recovered_password, &user.email)
        )
        .await,
        200
    );
    assert_eq!(
        sign_in_status(&app, &user.email, &auth_key(&stale_password, &user.email)).await,
        401
    );
}

#[tokio::test]
async fn first_enrollment_and_an_envelopeless_password_change_cannot_leave_an_old_password_wrap() {
    for enrollment_first in [true, false] {
        let app = TestApp::spawn().await;
        let user = app.user().await;
        let changed_password = fake_token();
        let mut enrollment = password_envelope();
        enrollment["keyVersion"] = json!(2);
        enrollment["createOnly"] = json!(true);
        enrollment["enrollmentAuthKey"] = json!(user.password);
        let change = json!({"email":user.email,"currentPassword":user.password,"newPassword":auth_key(&changed_password,&user.email)});
        let mut enrolling = user.agent.clone();
        let mut changing = user.agent.clone();
        let mut lock = app.db.begin().await.expect("transaction");
        sqlx::query("SELECT id FROM \"user\" WHERE id = $1 FOR UPDATE")
            .bind(&user.id)
            .execute(&mut *lock)
            .await
            .expect("owner lock");
        let enroll = async move {
            enrolling
                .put("/api/e2ee/password", enrollment)
                .await
                .expect("enrollment request")
        };
        let change = async move {
            changing
                .post("/api/auth/change-password", change)
                .await
                .expect("password change")
        };
        let (enrolled, changed) = if enrollment_first {
            let enrolled = tokio::spawn(enroll);
            wait_for_database_waiters(&app, 1).await;
            let changed = tokio::spawn(change);
            (enrolled, changed)
        } else {
            let changed = tokio::spawn(change);
            wait_for_database_waiters(&app, 1).await;
            let enrolled = tokio::spawn(enroll);
            (enrolled, changed)
        };
        wait_for_database_waiters(&app, 2).await;
        lock.rollback().await.expect("release owner");
        let enrolled = enrolled.await.expect("enrollment finished");
        let changed = changed.await.expect("password change finished");
        let envelopes = count(
            &app.db,
            "SELECT count(*) FROM user_encryption_password WHERE user_id = $1",
            &user.id,
        )
        .await;
        if enrollment_first {
            ok(enrolled.expect_status(200));
            assert_eq!(
                ok(changed
                    .expect_status(400)
                    .and_then(|response| response.value()))["code"],
                "PASSWORD_ENVELOPE_REQUIRED"
            );
            assert_eq!(envelopes, 1);
            assert_eq!(sign_in_status(&app, &user.email, &user.password).await, 200);
        } else {
            ok(changed.expect_status(200));
            ok(enrolled.expect_status(409));
            assert_eq!(envelopes, 0);
            assert_eq!(
                sign_in_status(&app, &user.email, &auth_key(&changed_password, &user.email)).await,
                200
            );
        }
    }
}

#[tokio::test]
async fn a_late_old_password_session_cannot_enroll_a_backup_under_that_old_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let current_password = fake_token();
    let mut lock = app.db.begin().await.expect("transaction");
    sqlx::query("LOCK TABLE session IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *lock)
        .await
        .expect("session issuance lock");
    let mut signing_in = app.anonymous();
    let signin = json!({"email":user.email,"password":user.password});
    let pending = tokio::spawn(async move {
        let response = signing_in
            .post("/api/auth/sign-in/email", signin)
            .await
            .expect("sign in request");
        (signing_in, response)
    });
    wait_for_database_waiters(&app, 1).await;
    ok(user.post("/api/auth/change-password",json!({"email":user.email,"currentPassword":user.password,"newPassword":auth_key(&current_password,&user.email)})).await.expect_status(200));
    lock.rollback().await.expect("release session issuance");
    let (mut late, response) = pending.await.expect("sign in finished");
    ok(response.expect_status(200));
    let mut envelope = password_envelope();
    envelope["keyVersion"] = json!(2);
    envelope["enrollmentAuthKey"] = json!(user.password);
    ok(late
        .put("/api/e2ee/password", envelope.clone())
        .await
        .expect_status(409));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_encryption_password WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
    envelope["enrollmentAuthKey"] = json!(auth_key(&current_password, &user.email));
    let response = ok(late
        .put("/api/e2ee/password", envelope)
        .await
        .expect_status(200));
    assert!(ok(response.value()).get("enrollmentAuthKey").is_none());
}

#[tokio::test]
async fn a_kit_only_account_keeps_its_original_keys_until_recovery() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let key = create_kit(&mut user).await;
    let before: String = sqlx::query_scalar(
        "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("credential");
    assert_eq!(
        ok(user.get("/api/e2ee/bootstrap").await.value())["recoveryKitRequired"],
        true
    );
    let mut envelope = password_envelope();
    envelope["keyVersion"] = json!(2);
    envelope["enrollmentAuthKey"] = json!(user.password);
    ok(user
        .put("/api/e2ee/password", envelope.clone())
        .await
        .expect_status(409));
    let mut legacy = envelope.clone();
    legacy["keyVersion"] = json!(1);
    ok(user
        .put("/api/e2ee/password", legacy)
        .await
        .expect_status(409));
    ok(user
        .put(
            "/api/e2ee/device",
            json!({"deviceId":"legacy-device", "publicKey":"legacy-key", "keyVersion":1}),
        )
        .await
        .expect_status(409));
    let (mut authenticator, _) = register(&app, &mut user, "Synthetic authenticator").await;
    let mut passkey = app.anonymous();
    ok(passkey_sign_in(&mut passkey, &mut authenticator, &app.origin).await);
    ok(passkey.put("/api/e2ee/device",json!({"deviceId":"synthetic-device","publicKey":"local-device-key-v2","publicKeyAlgorithm":"AES-GCM-256-LOCAL-v2","wrapAlgorithm":"AES-GCM-256-LOCAL-v2","keyVersion":2})).await.expect_status(409));
    ok(passkey.post("/api/auth/change-password",json!({"email":user.email,"currentPassword":user.password,"newPassword":auth_key(&fake_token(),&user.email),"passwordEnvelope":envelope})).await.expect_status(409));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_encryption_password WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_encryption_device WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
    let after: String = sqlx::query_scalar(
        "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("credential");
    assert_eq!(before, after);
    let mut recovery = app.anonymous();
    ok(start(&mut recovery, &user.email, &key)
        .await
        .expect_status(200));
    ok(recovery
        .post(
            "/api/auth/recovery/complete",
            complete_body(&user, &key, &fake_token()),
        )
        .await
        .expect_status(200));
    let generation: i32 =
        sqlx::query_scalar("SELECT key_version FROM user_encryption_password WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .expect("recovered root");
    assert_eq!(generation, 1);
}

#[tokio::test]
async fn initial_v2_enrollment_requires_a_derived_proof_even_without_create_only() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut envelope = password_envelope();
    envelope["keyVersion"] = json!(2);
    ok(user
        .put("/api/e2ee/password", envelope.clone())
        .await
        .expect_status(409));
    envelope["enrollmentAuthKey"] = json!("synthetic-raw-input");
    ok(user
        .put("/api/e2ee/password", envelope.clone())
        .await
        .expect_status(400));
    envelope["enrollmentAuthKey"] = json!(auth_key(&fake_token(), &user.email));
    ok(user
        .put("/api/e2ee/password", envelope.clone())
        .await
        .expect_status(409));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_encryption_password WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
    envelope["enrollmentAuthKey"] = json!(user.password);
    let response = ok(user
        .put("/api/e2ee/password", envelope)
        .await
        .expect_status(200));
    assert!(ok(response.value()).get("enrollmentAuthKey").is_none());
}

#[tokio::test]
async fn enrollment_proofs_share_the_credential_hashing_rate_budget() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut envelope = password_envelope();
    envelope["keyVersion"] = json!(2);
    envelope["enrollmentAuthKey"] = json!("synthetic-raw-input");
    for _ in 0..5 {
        ok(user
            .put("/api/e2ee/password", envelope.clone())
            .await
            .expect_status(400));
    }
    ok(user
        .put("/api/e2ee/password", envelope)
        .await
        .expect_status(429));
}

#[tokio::test]
async fn a_kit_is_stored_behind_the_current_password_and_reported_by_status() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let status: RecoveryKitStatus = ok(user.get("/api/e2ee/recovery-kit").await.dto());
    assert_eq!(
        status,
        RecoveryKitStatus {
            exists: false,
            requires_renewal: None,
            created_at: None
        }
    );

    let key = recovery_auth_key();
    let mut wrong = kit_request(&user, &key);
    wrong["currentPassword"] = json!(auth_key(&fake_token(), &user.email));
    expect_field_error(
        &user.put("/api/e2ee/recovery-kit", wrong).await,
        "Incorrect password",
        "currentPassword",
    );
    let mut malformed = kit_request(&user, &key);
    malformed["recoveryAuthKey"] = json!(format!("ak1:{}", fake_token()));
    expect_field_error(
        &user.put("/api/e2ee/recovery-kit", malformed).await,
        "Recovery key is malformed",
        "recoveryAuthKey",
    );
    let mut extra = kit_request(&user, &key);
    extra["recoveryKey"] = json!("ABCD-EFGH");
    assert_eq!(
        user.put("/api/e2ee/recovery-kit", extra)
            .await
            .status
            .as_u16(),
        400,
        "the key itself is never accepted"
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_recovery_kit WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );

    let body = kit_request(&user, &key);
    let stored: RecoveryKitStatus = ok(user
        .put("/api/e2ee/recovery-kit", body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(stored.exists && stored.created_at.is_some());
    assert_eq!(
        ok(user
            .get("/api/e2ee/recovery-kit")
            .await
            .dto::<RecoveryKitStatus>()),
        stored
    );
    let hash: String =
        sqlx::query_scalar("SELECT auth_key_hash FROM user_recovery_kit WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .expect("kit row");
    let verifier = hash.strip_prefix("rk2:scrypt:").expect("current verifier");
    let (salt, derived) = verifier.split_once(':').expect("salted verifier");
    assert_eq!(salt.len(), 32);
    assert_eq!(derived.len(), 128);
    assert!(
        salt.bytes()
            .chain(derived.bytes())
            .all(|b| b.is_ascii_hexdigit())
    );
    assert!(!hash.contains(&key));

    let mut anonymous = app.anonymous();
    expect_unauthorized(&ok(anonymous.get("/api/e2ee/recovery-kit").await));
    let body = kit_request(&user, &key);
    expect_unauthorized(&ok(anonymous.put("/api/e2ee/recovery-kit", body).await));
    expect_unauthorized(&ok(anonymous.delete("/api/e2ee/recovery-kit").await));

    ok(user
        .delete("/api/e2ee/recovery-kit")
        .await
        .expect_status(200));
    assert!(
        !ok(user
            .get("/api/e2ee/recovery-kit")
            .await
            .dto::<RecoveryKitStatus>())
        .exists
    );
    assert_eq!(
        user.delete("/api/e2ee/recovery-kit").await.status.as_u16(),
        404
    );
}

#[tokio::test]
async fn a_new_kit_replaces_the_old_one_and_tells_the_owner() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    app.plain_mailbox(user.local_part()).await;
    let first = create_kit(&mut user).await;
    let second = create_kit(&mut user).await;

    let mut agent = app.anonymous();
    let response = start(&mut agent, &user.email, &first).await;
    auth_error(&response, 401, INVALID_KIT.0, INVALID_KIT.1);
    ok(start(&mut agent, &user.email, &second)
        .await
        .expect_status(200));
    let message = app
        .wait_for_message(user.local_part(), "A new Solace recovery kit was created")
        .await;
    assert!(!message.to_string().contains(&second), "{message}");
}

#[tokio::test]
async fn storing_a_kit_needs_step_up_once_the_account_has_a_passkey() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let (mut passkey, _) = register(&app, &mut user, "Laptop").await;
    let mut password_only = app.anonymous();
    ok(password_only
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    let response = ok(password_only
        .put(
            "/api/e2ee/recovery-kit",
            kit_request(&user, &recovery_auth_key()),
        )
        .await);
    assert_eq!(response.status.as_u16(), 403, "{}", response.text());

    let mut stepped_up = app.anonymous();
    ok(passkey_sign_in(&mut stepped_up, &mut passkey, &app.origin).await);
    ok(stepped_up
        .put(
            "/api/e2ee/recovery-kit",
            kit_request(&user, &recovery_auth_key()),
        )
        .await
        .expect_status(200));
}

#[tokio::test]
async fn start_answers_one_way_for_an_unknown_email_no_kit_and_a_wrong_key() {
    let app = TestApp::spawn().await;
    let mut with_kit = app.user().await;
    let without_kit = app.user().await;
    let key = create_kit(&mut with_kit).await;
    let mut agent = app.anonymous();

    let mut bodies = Vec::new();
    for (email, presented) in [
        (format!("nobody-{}@example.com", hex(6)), key.clone()),
        (without_kit.email.clone(), key.clone()),
        (with_kit.email.clone(), recovery_auth_key()),
        (with_kit.email.clone(), "rk2:short".to_owned()),
    ] {
        let response = start(&mut agent, &email, &presented).await;
        auth_error(&response, 401, INVALID_KIT.0, INVALID_KIT.1);
        bodies.push(response.text());
    }
    assert!(
        bodies.windows(2).all(|pair| pair[0] == pair[1]),
        "{bodies:?}"
    );

    let envelope = ok(start(&mut agent, &with_kit.email.to_uppercase(), &key)
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    let stored: (String, String) = sqlx::query_as(
        "SELECT wrapped_account_key, wrapped_search_key FROM user_recovery_kit WHERE user_id = $1",
    )
    .bind(&with_kit.id)
    .fetch_one(&app.db)
    .await
    .expect("kit");
    assert_eq!(
        envelope,
        json!({"wrappedAccountKey": stored.0, "wrappedSearchKey": stored.1, "keyVersion": 1})
    );
}

#[tokio::test]
async fn start_reads_the_kit_table_even_for_an_unknown_email() {
    let app = TestApp::spawn().await;
    let mut agent = app.anonymous();
    let mut lock = app.db.begin().await.expect("transaction");
    sqlx::query("LOCK TABLE user_recovery_kit IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *lock)
        .await
        .expect("lock");
    let email = format!("nobody-{}@example.com", hex(6));
    let key = recovery_auth_key();
    let mut pending = Box::pin(start(&mut agent, &email, &key));

    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(500), &mut pending)
            .await
            .is_err(),
        "an unknown email waits on the same kit lookup as a known one"
    );
    lock.rollback().await.expect("unlock");
    auth_error(&pending.await, 401, INVALID_KIT.0, INVALID_KIT.1);
}

#[tokio::test]
async fn completing_a_recovery_resets_the_password_ends_sessions_and_consumes_the_kit() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    app.plain_mailbox(user.local_part()).await;
    let key = create_kit(&mut user).await;
    let mut other_device = app.anonymous();
    ok(other_device
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    let new_password = format!("solace-test-{}", hex(8));
    let mut agent = app.anonymous();

    let wrong_key = complete_body(&user, &recovery_auth_key(), &new_password);
    auth_error(
        &ok(agent.post("/api/auth/recovery/complete", wrong_key).await),
        401,
        INVALID_KIT.0,
        INVALID_KIT.1,
    );
    let unchanged = sqlx::query_scalar::<_, String>(
        "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("password");

    let body = complete_body(&user, &key, &new_password);
    let salt = body["passwordEnvelope"]["kdfSalt"].clone();
    let done = ok(agent
        .post("/api/auth/recovery/complete", body)
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(done, json!({"status": true}));

    assert_eq!(
        sign_in_status(&app, &user.email, &auth_key(&new_password, &user.email)).await,
        200
    );
    assert_eq!(sign_in_status(&app, &user.email, &user.password).await, 401);
    let stored: String = sqlx::query_scalar(
        "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("password");
    assert_ne!(stored, unchanged);
    let envelope: (String, String) = sqlx::query_as(
        "SELECT kdf_salt, kdf_algorithm FROM user_encryption_password WHERE user_id = $1",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("envelope");
    assert_eq!((json!(envelope.0), envelope.1.as_str()), (salt, "Argon2id"));

    for agent in [&mut user.agent, &mut other_device] {
        expect_unauthorized(&ok(agent.get("/api/settings").await));
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_recovery_kit WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
    auth_error(
        &start(&mut agent, &user.email, &key).await,
        401,
        INVALID_KIT.0,
        INVALID_KIT.1,
    );
    let again = complete_body(&user, &key, &format!("solace-test-{}", hex(8)));
    auth_error(
        &ok(agent.post("/api/auth/recovery/complete", again).await),
        401,
        INVALID_KIT.0,
        INVALID_KIT.1,
    );
    app.wait_for_message(
        user.local_part(),
        "Your Solace password was reset with your recovery kit",
    )
    .await;
}

#[tokio::test]
async fn a_recovery_can_remove_lost_passkeys() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let key = create_kit(&mut user).await;
    register(&app, &mut user, "Lost phone").await;
    let new_password = format!("solace-test-{}", hex(8));
    let mut remove = complete_body(&user, &key, &new_password);
    remove["removePasskeys"] = json!(true);
    ok(app
        .anonymous()
        .post("/api/auth/recovery/complete", remove)
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM passkey WHERE \"userId\" = $1",
            &user.id
        )
        .await,
        0
    );
    let mut signed_in = app.anonymous();
    ok(signed_in
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": auth_key(&new_password, &user.email)}),
        )
        .await
        .expect_status(200));
    ok(signed_in.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn a_recovery_keeps_passkeys_unless_asked() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let key = create_kit(&mut user).await;
    register(&app, &mut user, "Laptop").await;
    let new_password = format!("solace-test-{}", hex(8));
    ok(app
        .anonymous()
        .post(
            "/api/auth/recovery/complete",
            complete_body(&user, &key, &new_password),
        )
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM passkey WHERE \"userId\" = $1",
            &user.id
        )
        .await,
        1
    );
}

#[tokio::test]
async fn start_allows_ten_attempts_per_client_in_fifteen_minutes() {
    let app = TestApp::spawn().await;
    let user = app.user().await;
    let mut agent = app.anonymous();
    for _ in 0..10 {
        assert_eq!(
            start(&mut agent, &user.email, &recovery_auth_key())
                .await
                .status
                .as_u16(),
            401
        );
    }
    let limited = start(&mut agent, &user.email, &recovery_auth_key()).await;
    assert_eq!(limited.status.as_u16(), 429, "{}", limited.text());
}
