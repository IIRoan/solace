//! The operator's hand-off to the mail host and its authorizer: key-gated, rate-limited, single use, session-bound and explicitly allowlisted.

use reqwest::{StatusCode, header};
use solace_api_tests::env::BackendTarget;
use solace_server::auth::cookies::CookieSettings;
use solace_server::config::Config;

use crate::helpers::{TestApp, TestUser, hex};

const GATE_KEY: &str = "solace-test-admin-gate-key-0000000000000001";
const OWNER_ID: &str = "solace-test-admin-owner";
const ENTRY: &str = "https://mail.solace.test/admin/";
const ADMIN_COOKIE: &str = "__Host-solace-mail-admin";
const IP: &str = "203.0.113.11";

async fn app(allow_owner: bool, gate_key: Option<&str>) -> TestApp {
    let key = gate_key.map(str::to_owned);
    TestApp::spawn_with_config(move |config| {
        config.stalwart_admin_user_ids = if allow_owner {
            vec![OWNER_ID.to_owned()]
        } else {
            Vec::new()
        };
        config.stalwart_admin_gate_key = key;
        config.stalwart_admin_url = Some(ENTRY.to_owned());
    })
    .await
}

async fn owner(app: &TestApp) -> TestUser {
    let token = hex(32);
    let email = format!("{OWNER_ID}@solace.test");
    sqlx::query("INSERT INTO \"user\" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, 'Admin Test', $2, true, now(), now())")
        .bind(OWNER_ID).bind(&email).execute(&app.db).await.expect("seed owner");
    sqlx::query("INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at) VALUES ($1, $2, $3, now() + interval '14 days', now(), now())")
        .bind(hex(16)).bind(&token).bind(OWNER_ID).execute(&app.db).await.expect("seed session");
    let options = app.db.connect_options();
    let database_url = app
        .env
        .database_url_for(options.get_database().expect("database"))
        .expect("test URL");
    let vars = app.env.backend_vars(&BackendTarget {
        port: reqwest::Url::parse(&app.base_url)
            .expect("API URL")
            .port()
            .expect("test port"),
        production: app.mode == crate::helpers::Mode::Production,
        database_url: &database_url,
        stalwart_provision_token: "solace-test-unused-admin-gate",
    });
    let config = Config::from_lookup(|name| {
        vars.iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.clone())
    })
    .expect("cookie config");
    let cookies = CookieSettings::new(&config);
    let signed = cookies.signed(&app.session_cookie(), &token, None);
    let value = signed
        .split(';')
        .next()
        .expect("cookie")
        .split_once('=')
        .expect("value")
        .1;
    let mut agent = app.anonymous();
    agent.set_cookie(&app.session_cookie(), value);
    TestUser {
        db: app.db.clone(),
        agent,
        id: OWNER_ID.into(),
        email,
        password: "solace-test-unused-password".into(),
        name: "Admin Test".into(),
    }
}

fn cookie_header(user: &TestUser) -> String {
    user.agent
        .cookies()
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

/// Opens `/api/mail/admin` as the browser would and returns where it is sent.
async fn open(app: &TestApp, user: Option<&TestUser>) -> reqwest::Response {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("client");
    let mut request = client.get(format!("{}/api/mail/admin", app.base_url));
    if let Some(user) = user {
        request = request.header(header::COOKIE, cookie_header(user));
    }
    let response = request.send().await.expect("request");
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    response
}

fn location(response: &reqwest::Response) -> String {
    assert_eq!(response.status(), StatusCode::FOUND);
    response.headers()[header::LOCATION]
        .to_str()
        .expect("location")
        .to_owned()
}

async fn handoff(app: &TestApp, user: &TestUser) -> String {
    location(&open(app, Some(user)).await)
        .strip_prefix(&format!("{ENTRY}?handoff="))
        .expect("hand-off")
        .to_owned()
}

fn access(app: &TestApp, key: Option<&str>, ip: &str) -> reqwest::RequestBuilder {
    let request = reqwest::Client::new()
        .get(format!(
            "{}/api/internal/stalwart/admin-access",
            app.base_url
        ))
        .header("x-real-ip", ip);
    match key {
        Some(key) => request.header("x-solace-admin-gate", key),
        None => request,
    }
}

async fn redeem(app: &TestApp, token: &str) -> reqwest::Response {
    access(app, Some(GATE_KEY), IP)
        .header("x-solace-admin-handoff", token)
        .send()
        .await
        .expect("request")
}

/// The admin cookie's `name=value` a fresh hand-off is traded for.
async fn admin_cookie(app: &TestApp, user: &TestUser) -> String {
    let response = redeem(app, &handoff(app, user).await).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let cookie = response.headers()[header::SET_COOKIE]
        .to_str()
        .expect("cookie");
    assert!(cookie.starts_with(&format!("{ADMIN_COOKIE}=")), "{cookie}");
    assert!(
        cookie.ends_with("; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax"),
        "{cookie}"
    );
    cookie.split(';').next().expect("pair").to_owned()
}

async fn status(app: &TestApp, cookie: &str) -> StatusCode {
    access(app, Some(GATE_KEY), IP)
        .header(header::COOKIE, cookie)
        .send()
        .await
        .expect("request")
        .status()
}

#[tokio::test]
async fn only_a_live_allowlisted_session_opens_the_admin_gate() {
    let app = app(true, Some(GATE_KEY)).await;
    let mut owner = owner(&app).await;
    let other = app.user().await;
    let login = format!("{}/login?next=%2Fadmin", app.origin);
    assert_eq!(location(&open(&app, None).await), login);
    assert_eq!(
        open(&app, Some(&other)).await.status(),
        StatusCode::NOT_FOUND
    );

    let cookie = admin_cookie(&app, &owner).await;
    assert_eq!(status(&app, &cookie).await, StatusCode::NO_CONTENT);
    assert_eq!(
        status(&app, &format!("{cookie}x")).await,
        StatusCode::UNAUTHORIZED
    );
    let pending = handoff(&app, &owner).await;
    assert_eq!(
        owner
            .post("/api/auth/sign-out", serde_json::json!({}))
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(status(&app, &cookie).await, StatusCode::UNAUTHORIZED);
    assert_eq!(
        redeem(&app, &pending).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn the_session_cookie_itself_does_not_open_the_gate() {
    let app = app(true, Some(GATE_KEY)).await;
    let owner = owner(&app).await;
    assert_eq!(
        status(&app, &cookie_header(&owner)).await,
        StatusCode::UNAUTHORIZED
    );
    let session = owner.agent.cookie(&app.session_cookie()).expect("session");
    assert_eq!(
        status(&app, &format!("{ADMIN_COOKIE}={session}")).await,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn a_handoff_works_once_and_only_while_fresh() {
    let app = app(true, Some(GATE_KEY)).await;
    let owner = owner(&app).await;
    let token = handoff(&app, &owner).await;
    let stored: Vec<(String, String)> =
        sqlx::query_as("SELECT identifier, value FROM verification")
            .fetch_all(&app.db)
            .await
            .expect("rows");
    assert!(
        stored
            .iter()
            .all(|(identifier, value)| !identifier.contains(&token) && !value.contains(&token)),
        "only a digest of the token is stored"
    );
    let (first, second) = tokio::join!(redeem(&app, &token), redeem(&app, &token));
    let mut statuses = [first.status(), second.status()];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::NO_CONTENT, StatusCode::UNAUTHORIZED]);
    let replayed = redeem(&app, &token).await;
    assert_eq!(replayed.status(), StatusCode::UNAUTHORIZED);
    assert!(!replayed.headers().contains_key(header::SET_COOKIE));

    let late = handoff(&app, &owner).await;
    sqlx::query("UPDATE verification SET expires_at = now() - interval '1 second'")
        .execute(&app.db)
        .await
        .expect("expire");
    assert_eq!(redeem(&app, &late).await.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        redeem(&app, "unknown").await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn the_gateway_key_is_required_before_a_handoff_or_cookie_counts() {
    let app = app(true, Some(GATE_KEY)).await;
    let owner = owner(&app).await;
    let cookie = admin_cookie(&app, &owner).await;
    let token = handoff(&app, &owner).await;
    for key in [None, Some("wrong")] {
        let response = access(&app, key, "203.0.113.12")
            .header(header::COOKIE, &cookie)
            .header("x-solace-admin-handoff", &token)
            .send()
            .await
            .expect("public probe");
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert!(!response.headers().contains_key(header::SET_COOKIE));
    }
    let missing_ip = access(&app, Some(GATE_KEY), "invalid")
        .header(header::COOKIE, &cookie)
        .send()
        .await
        .expect("invalid address");
    assert_eq!(missing_ip.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        redeem(&app, &token).await.status(),
        StatusCode::NO_CONTENT,
        "a refused caller did not use the hand-off up"
    );
}

#[tokio::test]
async fn an_unconfigured_gate_does_not_grant_access() {
    for key in [None, Some(GATE_KEY)] {
        let app = app(false, key).await;
        let owner = owner(&app).await;
        assert_eq!(
            open(&app, Some(&owner)).await.status(),
            StatusCode::NOT_FOUND
        );
    }
    let app = TestApp::spawn_with_config(|config| {
        config.stalwart_admin_user_ids = vec![OWNER_ID.to_owned()];
        config.stalwart_admin_gate_key = Some(GATE_KEY.to_owned());
        config.stalwart_admin_url = None;
    })
    .await;
    let owner = owner(&app).await;
    for user in [None, Some(&owner)] {
        assert_eq!(open(&app, user).await.status(), StatusCode::NOT_FOUND);
    }
}

#[tokio::test]
async fn a_passkey_account_requires_its_session_bound_step_up() {
    let app = app(true, Some(GATE_KEY)).await;
    let mut owner = owner(&app).await;
    let before_passkey = admin_cookie(&app, &owner).await;
    crate::passkeys::register(&app, &mut owner, "Admin gate test").await;
    assert_eq!(
        status(&app, &before_passkey).await,
        StatusCode::UNAUTHORIZED,
        "a grant made without the passkey ends once the account has one"
    );
    let verified = owner
        .agent
        .cookie("solace-passkey-step-up")
        .expect("verified step-up")
        .to_owned();
    owner.agent.set_cookie("solace-passkey-step-up", "invalid");
    assert_eq!(
        location(&open(&app, Some(&owner)).await),
        format!("{}/login?next=%2Fadmin&stepUp=1", app.origin)
    );
    owner.agent.set_cookie("solace-passkey-step-up", &verified);
    let cookie = admin_cookie(&app, &owner).await;
    assert_eq!(status(&app, &cookie).await, StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn gateway_requests_are_limited_per_client_address() {
    let app = app(false, Some(GATE_KEY)).await;
    let ip = format!("2001:db8:{}::1", hex(2));
    let status = async |ip: &str| {
        access(&app, Some(GATE_KEY), ip)
            .send()
            .await
            .expect("request")
            .status()
    };
    for _ in 0..240 {
        assert_eq!(status(&ip).await, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(status(&ip).await, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        status("2001:db8:ffff::1").await,
        StatusCode::UNAUTHORIZED,
        "another address"
    );
}
