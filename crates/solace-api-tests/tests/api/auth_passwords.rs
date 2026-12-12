//! Password change, auth keys, verification and profile updates through Better Auth; forgotten passwords go to support.

use serde_json::{Value, json};
use solace_api_tests::client::{ApiResponse, ResponseResult};
use solace_api_tests::seed::{fake_envelope, fake_token};
use solace_api_types::auth::{SessionWithUser, StatusFlag};

use crate::helpers::{
    TestApp, TestUser, auth_error, auth_key, count, expect_field_error, expect_unauthorized, hex,
    ok, set_cookies_named, signed_cookie_token, wrong_key,
};

const UPDATED_SUBJECT: &str = "Your Solace password was updated";

/// A password and the legacy hash sign-up stored for it before clients derived auth keys.
fn legacy_credential() -> (String, String) {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../apps/backend/tests/fixtures/passwords.json"
    );
    let vectors: Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("password vectors"))
            .expect("password vectors json");
    let field = |name: &str| {
        vectors["legacyHash"][name]
            .as_str()
            .expect("legacy hash vector")
            .to_owned()
    };
    (field("password"), field("hash"))
}

async fn password_hash(app: &TestApp, user: &TestUser) -> String {
    sqlx::query_scalar(
        "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("credential account")
}

async fn sign_in_status(app: &TestApp, email: &str, password: &str) -> u16 {
    let mut agent = app.anonymous();
    ok(agent
        .post(
            "/api/auth/sign-in/email",
            json!({"email": email, "password": password}),
        )
        .await)
    .status
    .as_u16()
}

/// The auth key of a fresh password for `user`.
fn new_key(user: &TestUser) -> String {
    auth_key(&format!("solace-test-{}", hex(8)), &user.email)
}

fn text_body(message: &Value) -> String {
    let part = message["textBody"][0]["partId"]
        .as_str()
        .unwrap_or_default();
    message["bodyValues"][part]["value"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

#[tokio::test]
async fn change_password_needs_the_current_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let before = password_hash(&app, &user).await;
    let changed = new_key(&user);
    let wrong = user
        .post(
            "/api/auth/change-password",
            json!({"email": user.email, "currentPassword": wrong_key(), "newPassword": changed}),
        )
        .await;
    auth_error(&wrong, 400, "INVALID_PASSWORD", "Invalid password");
    assert_eq!(password_hash(&app, &user).await, before);
}

#[tokio::test]
async fn change_password_replaces_the_hash_and_mails_a_confirmation() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    app.plain_mailbox(user.local_part()).await;
    let before = password_hash(&app, &user).await;
    let current = user.password.clone();
    let changed = new_key(&user);
    let response = user
        .post(
            "/api/auth/change-password",
            json!({"email": user.email, "currentPassword": current, "newPassword": changed}),
        )
        .await;
    let body = ok(response.expect_status(200).and_then(|r| r.value()));
    assert_eq!(body["user"]["id"], json!(user.id));
    assert_eq!(
        body["token"],
        json!(null),
        "no new session without revokeOtherSessions"
    );
    assert_ne!(password_hash(&app, &user).await, before);
    assert_eq!(sign_in_status(&app, &user.email, &current).await, 401);
    assert_eq!(sign_in_status(&app, &user.email, &changed).await, 200);

    let message = app
        .wait_for_message(user.local_part(), UPDATED_SUBJECT)
        .await;
    let text = text_body(&message);
    assert!(text.contains(&format!("Hi {},", user.name)), "{text}");
    assert!(
        text.contains("The password for your Solace account was changed."),
        "{text}"
    );
    assert!(
        text.contains("email support@solace.onl from another address"),
        "{text}"
    );
    assert_eq!(
        message["from"][0]["email"],
        json!(format!("noreply@{}", app.env.mail_domain))
    );
}

#[tokio::test]
async fn change_password_revokes_other_sessions_without_rotating_the_current_one() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut unrelated = app.user().await;
    let mut other = app.anonymous();
    ok(other
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    let current = user.password.clone();
    let changed = new_key(&user);
    let old_cookie = user
        .agent
        .cookie(&app.session_cookie())
        .expect("cookie")
        .to_owned();
    let before: SessionWithUser = ok(user.get("/api/auth/get-session").await.dto());
    let mut cached_cookie = app.expo("solace-mail");
    cached_cookie.set_cookie(&app.session_cookie(), &old_cookie);
    let response = user
        .post(
            "/api/auth/change-password",
            json!({"email": user.email, "currentPassword": current, "newPassword": changed, "revokeOtherSessions": true}),
        )
        .await;
    let body = ok(response.expect_status(200).and_then(|r| r.value()));
    let token = body["token"]
        .as_str()
        .expect("the current session token")
        .to_owned();
    let issued = signed_cookie_token(
        &app.env.better_auth_secret,
        user.agent.cookie(&app.session_cookie()).expect("cookie"),
    );
    assert_eq!(issued.as_deref(), Some(token.as_str()));
    assert_eq!(
        user.agent.cookie(&app.session_cookie()),
        Some(old_cookie.as_str())
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM session WHERE user_id = $1",
            &user.id
        )
        .await,
        1
    );
    let session: SessionWithUser = ok(user.get("/api/auth/get-session").await.dto());
    assert_eq!(session.session.token, token);
    assert_eq!(session.session.id, before.session.id);
    assert_eq!(token, before.session.token);
    let cached: SessionWithUser = ok(cached_cookie.get("/api/auth/get-session").await.dto());
    assert_eq!(cached.session.id, before.session.id);
    ok(cached_cookie.get("/api/settings").await.expect_status(200));
    expect_unauthorized(&ok(other.get("/api/settings").await));
    ok(unrelated.get("/api/settings").await.expect_status(200));
}

#[tokio::test]
async fn raw_passwords_are_refused_wherever_a_password_is_taken() {
    const RAW: &str = "solace-test-raw-password";
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let before = password_hash(&app, &user).await;
    let refused = |response: &ApiResponse| {
        auth_error(
            response,
            400,
            "AUTH_KEY_REQUIRED",
            "Update Solace to continue",
        );
    };
    let mut agent = app.anonymous();
    let invited = format!("u{}@{}", hex(6), app.env.mail_domain);
    ok(agent
        .post(
            "/api/account/invite/claim",
            json!({"token": app.invite_token().await, "chosenEmail": invited}),
        )
        .await
        .expect_status(200));
    refused(&ok(agent
        .post(
            "/api/auth/sign-up/email",
            json!({"email": invited, "password": RAW, "name": "Raw"}),
        )
        .await));
    for email in [
        user.email.clone(),
        format!("nobody{}@{}", hex(4), app.env.mail_domain),
    ] {
        refused(&ok(agent
            .post(
                "/api/auth/sign-in/email",
                json!({"email": email, "password": RAW}),
            )
            .await));
    }
    let changed = new_key(&user);
    for (current, new) in [
        (user.password.clone(), RAW.to_owned()),
        (RAW.to_owned(), changed),
    ] {
        refused(
            &user
                .post(
                    "/api/auth/change-password",
                    json!({"email": user.email, "currentPassword": current, "newPassword": new}),
                )
                .await,
        );
    }
    refused(
        &user
            .post("/api/auth/verify-password", json!({"password": RAW}))
            .await,
    );
    refused(&ok(agent
        .post(
            "/api/auth/recovery/complete",
            json!({
                "email": user.email,
                "recoveryAuthKey": format!("rk2:{}", fake_token()),
                "newPassword": RAW,
                "passwordEnvelope": envelope(&fake_token()),
            }),
        )
        .await));
    expect_field_error(
        &user
            .put(
                "/api/e2ee/recovery-kit",
                json!({
                    "currentPassword": RAW,
                    "recoveryAuthKey": format!("rk2:{}", fake_token()),
                    "wrappedAccountKey": fake_envelope(),
                    "wrappedSearchKey": fake_envelope(),
                }),
            )
            .await,
        "Only a derived auth key is accepted",
        "currentPassword",
    );
    let mut enrollment = envelope(&fake_token());
    enrollment["enrollmentAuthKey"] = json!(RAW);
    expect_field_error(
        &user.put("/api/e2ee/password", enrollment.clone()).await,
        "Only a derived auth key is accepted",
        "enrollmentAuthKey",
    );
    expect_field_error(
        &user
            .put(
                "/api/e2ee/migrate",
                json!({"expectedKdfSalt": fake_token(), "expectedWrappedAccountKey": fake_token(), "passwordEnvelope": enrollment}),
            )
            .await,
        "Only a derived auth key is accepted",
        "enrollmentAuthKey",
    );
    assert_eq!(password_hash(&app, &user).await, before);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM \"user\" WHERE email = $1",
            &invited
        )
        .await,
        0
    );
}

#[tokio::test]
async fn a_hash_stored_before_auth_keys_answers_like_a_wrong_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let (legacy_password, legacy_hash) = legacy_credential();
    sqlx::query(
        "UPDATE account SET password = $1 WHERE user_id = $2 AND provider_id = 'credential'",
    )
    .bind(&legacy_hash)
    .bind(&user.id)
    .execute(&app.db)
    .await
    .expect("legacy hash");
    let key = auth_key(&legacy_password, &user.email);
    let mut agent = app.anonymous();
    for email in [
        user.email.clone(),
        format!("nobody{}@{}", hex(4), app.env.mail_domain),
    ] {
        let refused = ok(agent
            .post(
                "/api/auth/sign-in/email",
                json!({"email": email, "password": key}),
            )
            .await);
        auth_error(
            &refused,
            401,
            "INVALID_EMAIL_OR_PASSWORD",
            "Invalid email or password",
        );
    }
    let verify = user
        .post("/api/auth/verify-password", json!({"password": key}))
        .await;
    auth_error(&verify, 400, "INVALID_PASSWORD", "Invalid password");
    assert_eq!(password_hash(&app, &user).await, legacy_hash);
}

#[tokio::test]
async fn change_password_takes_auth_keys_salted_with_the_account_email() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let current = user.password.clone();
    let new = new_key(&user);
    let before = password_hash(&app, &user).await;
    for elsewhere in [
        json!({"currentPassword": current, "newPassword": new, "email": "someone@else.test"}),
        json!({"currentPassword": current, "newPassword": new}),
    ] {
        let response = user.post("/api/auth/change-password", elsewhere).await;
        auth_error(
            &response,
            400,
            "AUTH_KEY_EMAIL_MISMATCH",
            "Enter the email address of this account",
        );
    }
    assert_eq!(password_hash(&app, &user).await, before);
    ok(user
        .post(
            "/api/auth/change-password",
            json!({"currentPassword": current, "newPassword": new, "email": user.email.to_uppercase()}),
        )
        .await
        .expect_status(200));
    assert_eq!(sign_in_status(&app, &user.email, &new).await, 200);
    assert_eq!(sign_in_status(&app, &user.email, &current).await, 401);
}

async fn envelope_salt(app: &TestApp, user: &TestUser) -> Option<String> {
    sqlx::query_scalar("SELECT kdf_salt FROM user_encryption_password WHERE user_id = $1")
        .bind(&user.id)
        .fetch_optional(&app.db)
        .await
        .expect("password envelope")
}

fn envelope(salt: &str) -> Value {
    json!({"kdfSalt": salt, "wrappedAccountKey": fake_token(), "wrappedSearchKey": fake_token()})
}

#[tokio::test]
async fn change_password_stores_the_envelope_for_the_new_password_with_it() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    ok(user
        .put("/api/e2ee/password", envelope(&fake_token()))
        .await
        .expect_status(200));
    let current = user.password.clone();
    let changed = new_key(&user);
    let new_salt = fake_token();
    let response = ok(user
        .post(
            "/api/auth/change-password",
            json!({
                "email": user.email,
                "currentPassword": current,
                "newPassword": changed,
                "passwordEnvelope": envelope(&format!(" {new_salt} ")),
                "revokeOtherSessions": true,
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(
        response["envelopeStored"],
        json!(true),
        "clients only skip their fallback upload when the API says so"
    );
    assert_eq!(
        envelope_salt(&app, &user).await.as_deref(),
        Some(new_salt.as_str())
    );
    assert_eq!(sign_in_status(&app, &user.email, &changed).await, 200);

    let argon_salt = fake_token();
    let mut argon = envelope(&argon_salt);
    argon["kdfAlgorithm"] = json!("Argon2id");
    argon["kdfIterations"] = json!(3);
    argon["kdfMemoryKiB"] = json!(65_536);
    argon["kdfParallelism"] = json!(4);
    let again = new_key(&user);
    let response = ok(user
        .post(
            "/api/auth/change-password",
            json!({
                "email": user.email,
                "currentPassword": changed,
                "newPassword": again,
                "passwordEnvelope": argon,
                "revokeOtherSessions": true,
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(response["envelopeStored"], json!(true));
    let bootstrap = ok(user
        .get("/api/e2ee/bootstrap")
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    let stored = &bootstrap["passwordEnvelope"];
    assert_eq!(
        (
            &stored["kdfAlgorithm"],
            &stored["kdfSalt"],
            &stored["kdfIterations"],
            &stored["kdfMemoryKiB"],
            &stored["kdfParallelism"]
        ),
        (
            &json!("Argon2id"),
            &json!(argon_salt),
            &json!(3),
            &json!(65_536),
            &json!(4)
        )
    );
}

#[tokio::test]
async fn a_refused_password_change_keeps_the_previous_password_and_envelope() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let old_salt = fake_token();
    ok(user
        .put("/api/e2ee/password", envelope(&old_salt))
        .await
        .expect_status(200));
    let before = password_hash(&app, &user).await;
    let current = user.password.clone();
    let changed = new_key(&user);
    let wrong = user
        .post(
            "/api/auth/change-password",
            json!({
                "email": user.email,
                "currentPassword": wrong_key(),
                "newPassword": changed,
                "passwordEnvelope": envelope(&fake_token()),
            }),
        )
        .await;
    auth_error(&wrong, 400, "INVALID_PASSWORD", "Invalid password");
    // A salt that is blank once trimmed passes the schema and is refused by the envelope check.
    for broken in [
        json!({"kdfSalt": fake_token(), "wrappedAccountKey": fake_token()}),
        json!({"kdfSalt": " \u{a0} ", "wrappedAccountKey": fake_token(), "wrappedSearchKey": fake_token()}),
    ] {
        let response = user
            .post(
                "/api/auth/change-password",
                json!({
                    "email": user.email,
                    "currentPassword": current,
                    "newPassword": changed,
                    "passwordEnvelope": broken,
                }),
            )
            .await;
        assert_eq!(response.status.as_u16(), 400, "{}", response.text());
    }
    assert_eq!(password_hash(&app, &user).await, before);
    assert_eq!(
        envelope_salt(&app, &user).await.as_deref(),
        Some(old_salt.as_str())
    );
}

#[tokio::test]
async fn an_account_with_an_envelope_needs_it_rewrapped_with_the_new_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let salt = fake_token();
    ok(user
        .put("/api/e2ee/password", envelope(&salt))
        .await
        .expect_status(200));
    let before = password_hash(&app, &user).await;
    let current = user.password.clone();
    let changed = new_key(&user);
    let bare = user
        .post(
            "/api/auth/change-password",
            json!({"email": user.email, "currentPassword": current, "newPassword": changed}),
        )
        .await;
    auth_error(
        &bare,
        400,
        "PASSWORD_ENVELOPE_REQUIRED",
        "Update Solace to change your password",
    );
    assert_eq!(password_hash(&app, &user).await, before);
    assert_eq!(
        envelope_salt(&app, &user).await.as_deref(),
        Some(salt.as_str())
    );
}

#[tokio::test]
async fn a_new_envelope_needs_the_passkey_step_up() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    crate::passkeys::register(&app, &mut user, "Laptop").await;
    let mut without_passkey = app.anonymous();
    ok(without_passkey
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    let before = password_hash(&app, &user).await;
    let changed = new_key(&user);
    let planted = without_passkey
        .post(
            "/api/auth/change-password",
            json!({
                "email": user.email,
                "currentPassword": user.password,
                "newPassword": changed,
                "passwordEnvelope": envelope(&fake_token()),
            }),
        )
        .await;
    auth_error(
        &ok(planted),
        403,
        "PASSKEY_STEP_UP_REQUIRED",
        "Passkey verification required.",
    );
    assert_eq!(password_hash(&app, &user).await, before);
    assert_eq!(envelope_salt(&app, &user).await, None);

    let plain = ok(without_passkey
        .post(
            "/api/auth/change-password",
            json!({"email": user.email, "currentPassword": user.password, "newPassword": changed}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    assert_eq!(
        plain["envelopeStored"],
        json!(false),
        "a change without an envelope still works and says nothing was stored"
    );
}

#[tokio::test]
async fn verify_password_checks_the_current_password() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let password = user.password.clone();
    let ok_body: StatusFlag = ok(user
        .post("/api/auth/verify-password", json!({"password": password}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(ok_body.status);
    let wrong = user
        .post(
            "/api/auth/verify-password",
            json!({"password": wrong_key()}),
        )
        .await;
    auth_error(&wrong, 400, "INVALID_PASSWORD", "Invalid password");
}

#[tokio::test]
async fn update_user_renames_and_reissues_the_session_cookie() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let response = user
        .post("/api/auth/update-user", json!({"name": "Renamed Person"}))
        .await;
    assert_eq!(set_cookies_named(&response, &app.session_cookie()).len(), 1);
    let body: StatusFlag = ok(response.expect_status(200).and_then(|r| r.dto()));
    assert!(body.status);
    let name: String = sqlx::query_scalar("SELECT name FROM \"user\" WHERE id = $1")
        .bind(&user.id)
        .fetch_one(&app.db)
        .await
        .expect("user");
    assert_eq!(name, "Renamed Person");
    let session: SessionWithUser = ok(user.get("/api/auth/get-session").await.dto());
    assert_eq!(session.user.name, "Renamed Person");
}

#[tokio::test]
async fn set_password_reset_and_delete_user_are_not_exposed() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for path in [
        "/api/auth/set-password",
        "/api/auth/request-password-reset",
        "/api/auth/reset-password",
        "/api/auth/delete-user",
    ] {
        let response = user
            .post(path, json!({"newPassword": "solace-test-new-password"}))
            .await;
        assert_eq!(response.status.as_u16(), 404, "{path}: {}", response.text());
        assert!(response.body.is_empty(), "{path}");
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM \"user\" WHERE id = $1",
            &user.id
        )
        .await,
        1
    );
}

#[tokio::test]
async fn stale_automatic_rewrap_cannot_replace_a_changed_password_envelope() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let first = envelope(&fake_token());
    ok(user
        .put("/api/e2ee/password", first.clone())
        .await
        .expect_status(200));
    let next = envelope(&fake_token());
    let changed = auth_key("New synthetic password 12", &user.email);
    ok(user.post("/api/auth/change-password", json!({"email": user.email, "currentPassword": user.password, "newPassword": changed, "passwordEnvelope": next, "revokeOtherSessions": true})).await.expect_status(200));
    let mut stale = envelope(&fake_token());
    stale["expectedKdfSalt"] = first["kdfSalt"].clone();
    stale["expectedWrappedAccountKey"] = first["wrappedAccountKey"].clone();
    ok(user
        .put("/api/e2ee/password", stale)
        .await
        .expect_status(409));
    let stored: String = sqlx::query_scalar(
        "SELECT wrapped_account_key FROM user_encryption_password WHERE user_id = $1",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(stored, next["wrappedAccountKey"].as_str().unwrap());
}

#[tokio::test]
async fn password_and_envelope_roll_back_when_session_revocation_fails() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut other = app.anonymous();
    ok(other
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .expect_status(200));
    let initial = envelope(&fake_token());
    ok(user
        .put("/api/e2ee/password", initial.clone())
        .await
        .expect_status(200));
    let before: String = sqlx::query_scalar("SELECT password FROM account WHERE user_id = $1")
        .bind(&user.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    let trigger = format!("audit_session_{}", hex(8));
    sqlx::raw_sql(&format!("CREATE FUNCTION {trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.user_id = '{}' THEN RAISE EXCEPTION 'synthetic deletion failure'; END IF; RETURN OLD; END $$; CREATE TRIGGER {trigger} BEFORE DELETE ON session FOR EACH ROW EXECUTE FUNCTION {trigger}();", user.id)).execute(&app.db).await.unwrap();
    let changed = auth_key("Another synthetic password 12", &user.email);
    let request = json!({"email": user.email, "currentPassword": user.password, "newPassword": changed, "passwordEnvelope": envelope(&fake_token()), "revokeOtherSessions": true});
    ok(user
        .post("/api/auth/change-password", request.clone())
        .await
        .expect_status(500));
    let after: String = sqlx::query_scalar("SELECT password FROM account WHERE user_id = $1")
        .bind(&user.id)
        .fetch_one(&app.db)
        .await
        .unwrap();
    assert_eq!(after, before);
    let salt: String =
        sqlx::query_scalar("SELECT kdf_salt FROM user_encryption_password WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .unwrap();
    assert_eq!(salt, initial["kdfSalt"].as_str().unwrap());
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM session WHERE user_id = $1",
            &user.id
        )
        .await,
        2
    );
    sqlx::raw_sql(&format!(
        "DROP TRIGGER {trigger} ON session; DROP FUNCTION {trigger}();"
    ))
    .execute(&app.db)
    .await
    .unwrap();
    ok(user
        .post("/api/auth/change-password", request)
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM session WHERE user_id = $1",
            &user.id
        )
        .await,
        1
    );
}
