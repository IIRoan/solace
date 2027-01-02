//! Suite harness: one `TestApp` per test, fresh invited users, and database state checks.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use solace_api_tests::Result;
use solace_api_tests::client::{Agent, ApiResponse, CURRENT_ENCRYPTION_HEADERS, ClientKind};
use solace_api_tests::env::{
    BackendTarget, DEVELOPMENT_FRONTEND_URL, PRODUCTION_BACKEND_URL, PRODUCTION_FRONTEND_URL,
    TestEnv,
};
use solace_api_tests::guard;
use solace_api_tests::seed::insert_invite;
pub use solace_api_tests::seed::{auth_key, hex};
use solace_api_tests::stalwart::{REGISTRY, admin_jmap};
use solace_api_types::auth::AuthError;
use solace_server::config::Config;
use solace_server::db::scratch::ScratchDatabase;
use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection, PgPool};

/// `NODE_ENV` of the backend under test (`TEST_BACKEND_MODE`); production changes cookie names and attributes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Development,
    Production,
}

pub struct TestApp {
    pub base_url: String,
    /// The backend's own idea of its URL (`BACKEND_URL`), which it puts in links it hands out.
    pub public_api_url: String,
    pub origin: String,
    pub mode: Mode,
    pub env: TestEnv,
    /// The backend's own database, for state checks.
    pub db: PgPool,
    /// Its URL, for the server's own commands.
    pub database_url: String,
    root_user_id: String,
    /// The in-process server's database, dropped with the app.
    scratch: Option<ScratchDatabase>,
}

fn mode() -> Mode {
    match std::env::var("TEST_BACKEND_MODE").as_deref() {
        Ok("production") => Mode::Production,
        _ => Mode::Development,
    }
}

/// Clones the template, then serves the Rust backend on it.
async fn in_process(
    env: &TestEnv,
    mode: Mode,
    configure: impl FnOnce(&mut Config),
    local_feed: bool,
) -> (String, String, ScratchDatabase) {
    let scratch = ScratchDatabase::create().await;
    let database_url = scratch.url.clone();
    let base_url = serve_rust(env, mode, &database_url, configure, local_feed).await;
    (base_url, database_url, scratch)
}

/// Serves the Rust backend on a random port with the suite's backend settings.
async fn serve_rust(
    env: &TestEnv,
    mode: Mode,
    database_url: &str,
    configure: impl FnOnce(&mut Config),
    local_feed: bool,
) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind a port");
    let port = listener.local_addr().expect("local address").port();
    let mut state = backend_state(env, mode, database_url, port, configure).await;
    if local_feed {
        state.safe_fetch = solace_server::integrations::safe_fetch::SafeFetch::local_test_server()
            .expect("local feed fixture");
    }
    tokio::spawn(solace_server::serve(
        listener,
        state,
        std::future::pending(),
    ));
    format!("http://localhost:{port}")
}

async fn backend_state(
    env: &TestEnv,
    mode: Mode,
    database_url: &str,
    port: u16,
    configure: impl FnOnce(&mut Config),
) -> solace_server::state::AppState {
    static PROVISION_KEY: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
    let provision_key = PROVISION_KEY
        .get_or_try_init(|| solace_api_tests::stalwart::provision_key(env))
        .await
        .expect("the test Stalwart's provisioning key");
    let vars = env.backend_vars(&BackendTarget {
        port,
        production: mode == Mode::Production,
        database_url,
        stalwart_provision_token: provision_key,
    });
    let mut config = solace_server::config::Config::from_lookup(|wanted| {
        vars.iter()
            .find(|(name, _)| *name == wanted)
            .map(|(_, value)| value.clone())
    })
    .expect("server config");
    configure(&mut config);
    let pool = solace_server::db::connect(database_url, config.database_pool_size)
        .await
        .expect("server pool");
    solace_server::state::AppState::new(config, pool).expect("server state")
}

pub struct TestUser {
    pub db: PgPool,
    pub agent: Agent,
    pub id: String,
    pub email: String,
    /// The random auth key the disposable account signs in with.
    pub password: String,
    pub name: String,
}

impl TestApp {
    /// Another API process with its own caches and listeners on this test's database.
    pub async fn replica(&self, configure: impl FnOnce(&mut Config)) -> Self {
        assert!(
            self.scratch.is_some(),
            "requires an isolated in-process database"
        );
        let url = serve_rust(&self.env, self.mode, &self.database_url, configure, false).await;
        Self::connect(self.env.clone(), self.mode, url, &self.database_url, None).await
    }

    async fn worker_state(&self) -> solace_server::state::AppState {
        assert!(
            self.scratch.is_some(),
            "requires an isolated in-process database"
        );
        let port = url::Url::parse(&self.base_url).unwrap().port().unwrap();
        backend_state(&self.env, self.mode, &self.database_url, port, |_| {}).await
    }

    /// Start a fresh receipt worker after a missed webhook, with only persisted cursors to recover from.
    pub async fn start_receipt_polling(&self) -> tokio::task::JoinHandle<()> {
        solace_server::mail::realtime::start(self.worker_state().await)
    }

    /// One pass of the worker that finishes recorded account deletions.
    pub async fn retry_deletions(&self) {
        solace_server::account::service::retry_deletions(&self.worker_state().await)
            .await
            .expect("deletion pass");
    }

    /// One pass of the worker that ends expired masked addresses and repeats what the mail server missed.
    pub async fn settle_masked_addresses(&self) {
        solace_server::mail::masked::service::settle(&self.worker_state().await)
            .await
            .expect("masked address pass");
    }

    pub async fn spawn_with_feed() -> Self {
        let env = TestEnv::from_env().expect("test environment");
        let mode = mode();
        let (base_url, database_url, scratch) = in_process(&env, mode, |_| {}, true).await;
        Self::connect(env, mode, base_url, &database_url, Some(scratch)).await
    }
    /// Configuration cases need an isolated in-process server even when the suite targets `API_BASE_URL`.
    pub async fn spawn_with_config(configure: impl FnOnce(&mut Config)) -> Self {
        let env = TestEnv::from_env().expect("test environment");
        let mode = mode();
        let (base_url, database_url, scratch) = in_process(&env, mode, configure, false).await;
        Self::connect(env, mode, base_url, &database_url, Some(scratch)).await
    }

    /// The Rust server in-process on a random port with a fresh database, or `API_BASE_URL` (whose database is `TEST_DATABASE_URL`).
    pub async fn spawn() -> Self {
        let env = TestEnv::from_env().expect("test environment");
        let mode = mode();
        let (base_url, database_url, scratch) = match std::env::var("API_BASE_URL") {
            Ok(base_url) => {
                guard::check_service_url("API_BASE_URL", &base_url).expect("API_BASE_URL");
                (base_url, env.database_url.clone(), None)
            }
            Err(_) => {
                let (base_url, database_url, scratch) = in_process(&env, mode, |_| {}, false).await;
                (base_url, database_url, Some(scratch))
            }
        };
        Self::connect(env, mode, base_url, &database_url, scratch).await
    }

    async fn connect(
        env: TestEnv,
        mode: Mode,
        base_url: String,
        database_url: &str,
        scratch: Option<ScratchDatabase>,
    ) -> Self {
        let public_api_url = std::env::var("TEST_PUBLIC_API_URL").unwrap_or_else(|_| match mode {
            Mode::Development => base_url.trim_end_matches('/').to_owned(),
            Mode::Production => PRODUCTION_BACKEND_URL.into(),
        });
        let origin = std::env::var("TEST_WEB_ORIGIN").unwrap_or_else(|_| {
            match mode {
                Mode::Development => DEVELOPMENT_FRONTEND_URL,
                Mode::Production => PRODUCTION_FRONTEND_URL,
            }
            .into()
        });
        let db = PgPoolOptions::new()
            .max_connections(2)
            .connect(database_url)
            .await
            .expect("connect to the backend's test database");

        // Sign-up is invite-gated; a credential-less root user sends every invite.
        let root_user_id = format!("suiteroot{}", hex(8));
        sqlx::query(
            "INSERT INTO \"user\" (id, name, email, email_verified, created_at, updated_at) \
             VALUES ($1, 'Suite Root', $2, true, now(), now())",
        )
        .bind(&root_user_id)
        .bind(format!("{root_user_id}@example.com"))
        .execute(&db)
        .await
        .expect("insert root user");

        Self {
            base_url,
            public_api_url,
            origin,
            mode,
            env,
            db,
            database_url: database_url.to_owned(),
            root_user_id,
            scratch,
        }
    }

    /// Another in-process API on this app's database, as a second replica would run.
    pub async fn another_process(&self) -> String {
        serve_rust(&self.env, self.mode, &self.database_url, |_| {}, false).await
    }

    /// `better-auth.<suffix>`, with the `__Secure-` prefix in production.
    pub fn auth_cookie(&self, suffix: &str) -> String {
        match self.mode {
            Mode::Development => format!("better-auth.{suffix}"),
            Mode::Production => format!("__Secure-better-auth.{suffix}"),
        }
    }

    pub fn session_cookie(&self) -> String {
        self.auth_cookie("session_token")
    }

    pub async fn stalwart_admin(&self, using: &[&str], method_calls: Value) -> Value {
        ok(admin_jmap(&self.env, using, method_calls).await)
    }

    /// The Stalwart account id of a mailbox local part, if it exists.
    pub async fn stalwart_account_id(&self, local_part: &str) -> Option<String> {
        let response = self
            .stalwart_admin(
                &REGISTRY,
                json!([["x:Account/query", {"filter": {"name": local_part}}, "q"]]),
            )
            .await;
        response["methodResponses"][0][1]["ids"]
            .as_array()
            .and_then(|ids| ids.first())
            .and_then(Value::as_str)
            .map(str::to_owned)
    }

    /// A Stalwart account without encryption at rest, so tests can read app mail sent to `local_part`.
    pub async fn plain_mailbox(&self, local_part: &str) {
        let domain = self
            .stalwart_admin(
                &REGISTRY,
                json!([
                    ["x:Domain/query", {"filter": {"name": self.env.mail_domain}}, "q"]
                ]),
            )
            .await;
        let domain_id = domain["methodResponses"][0][1]["ids"][0].clone();
        let created = self
            .stalwart_admin(
                &REGISTRY,
                json!([["x:Account/set", {"create": {"a": {
                    "@type": "User",
                    "name": local_part,
                    "domainId": domain_id,
                    "roles": {"@type": "User"},
                    "credentials": {"0": {"@type": "Password", "secret": format!("solace-test-{}", hex(12))}},
                }}}, "s"]]),
            )
            .await;
        assert!(
            created["methodResponses"][0][1]["created"]["a"]["id"].is_string(),
            "plain mailbox not created: {created}"
        );
    }

    /// Messages in a mailbox, newest first, with subject, from, to and text body.
    pub async fn mailbox_messages(&self, local_part: &str) -> Vec<Value> {
        let Some(account_id) = self.stalwart_account_id(local_part).await else {
            return Vec::new();
        };
        let response = self
            .stalwart_admin(
                &["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
                json!([
                    ["Email/query", {"accountId": account_id, "sort": [{"property": "receivedAt", "isAscending": false}], "limit": 50}, "q"],
                    ["Email/get", {
                        "accountId": account_id,
                        "#ids": {"resultOf": "q", "name": "Email/query", "path": "/ids"},
                        "properties": ["subject", "from", "to", "receivedAt", "textBody", "bodyValues", "attachments"],
                        "fetchTextBodyValues": true,
                    }, "g"],
                ]),
            )
            .await;
        response["methodResponses"][1][1]["list"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    /// Waits up to five seconds for a message whose subject contains `subject`.
    pub async fn wait_for_message(&self, local_part: &str, subject: &str) -> Value {
        for _ in 0..50 {
            let messages = self.mailbox_messages(local_part).await;
            if let Some(message) = messages
                .into_iter()
                .find(|m| m["subject"].as_str().is_some_and(|s| s.contains(subject)))
            {
                return message;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        panic!("no message with subject containing {subject:?} for {local_part}");
    }

    pub fn anonymous(&self) -> Agent {
        Agent::new(&self.base_url, &self.origin, ClientKind::Browser).expect("agent")
    }

    pub fn expo(&self, scheme: &str) -> Agent {
        Agent::new(&self.base_url, &format!("{scheme}://"), ClientKind::Expo).expect("agent")
    }

    /// An invite from the root user for someone outside Solace, straight in the database.
    pub async fn invite_token(&self) -> String {
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
        ok(insert_invite(
            &self.db,
            &format!("suiteinvite{}", hex(8)),
            &token,
            &self.root_user_id,
            &format!("invitee-{}@example.com", hex(6)),
        )
        .await);
        token
    }

    /// A fresh user signed up through the invite flow as current clients do, with a browser agent holding its session.
    pub async fn user(&self) -> TestUser {
        let handle = format!("u{}", hex(6));
        let email = format!("{handle}@{}", self.env.mail_domain);
        let password = format!(
            "solace-ak1:{}",
            URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>())
        );
        let name = format!("Test {handle}");
        let mut agent = self.anonymous();
        let token = self.invite_token().await;
        agent
            .post(
                "/api/account/invite/claim",
                json!({"token": token, "chosenEmail": email}),
            )
            .await
            .and_then(|r| r.expect_status(200))
            .expect("claim invite");
        let signed_up = agent
            .post(
                "/api/auth/sign-up/email",
                json!({"email": email, "password": password, "name": name}),
            )
            .await
            .and_then(|r| r.expect_status(200))
            .and_then(|r| r.value())
            .expect("sign up");
        let id = signed_up["user"]["id"]
            .as_str()
            .expect("user id")
            .to_owned();
        TestUser {
            db: self.db.clone(),
            agent,
            id,
            email,
            password,
            name,
        }
    }
}

impl TestUser {
    pub fn local_part(&self) -> &str {
        self.email.split('@').next().unwrap_or_default()
    }

    pub async fn get(&mut self, path: &str) -> ApiResponse {
        self.agent.get(path).await.expect("request")
    }

    pub async fn delete(&mut self, path: &str) -> ApiResponse {
        self.agent.delete(path).await.expect("request")
    }

    pub async fn delete_with(&mut self, path: &str, body: Value) -> ApiResponse {
        self.agent.delete_with(path, body).await.expect("request")
    }

    /// Deletes the account as its owner, who proves it with the current password.
    pub async fn delete_account(&mut self) -> ApiResponse {
        let body = json!({"currentPassword": self.password});
        self.delete_with("/api/account", body).await
    }

    pub async fn post(&mut self, path: &str, body: Value) -> ApiResponse {
        self.agent.post(path, body).await.expect("request")
    }

    pub async fn put(&mut self, path: &str, body: Value) -> ApiResponse {
        self.agent.put(path, body).await.expect("request")
    }

    pub async fn patch(&mut self, path: &str, body: Value) -> ApiResponse {
        self.agent.patch(path, body).await.expect("request")
    }
}

/// The auth guard's 401: no request id, fixed message.
pub fn expect_unauthorized(response: &ApiResponse) {
    let body = response
        .expect_error(401, "Unauthorized", "Unauthorized access")
        .expect("401 envelope");
    assert!(
        body.get("requestId").is_none(),
        "guard 401 has no requestId: {body}"
    );
}

/// A strict-schema rejection of an extra field such as a forged `userId`.
pub fn expect_unknown_field(response: &ApiResponse, field: &str) {
    let message = format!("Unrecognized key(s) in object: '{field}'");
    let body = response
        .expect_error(400, "Validation Error", &message)
        .expect("400 envelope");
    assert_eq!(
        body["details"]["issues"][0]["message"],
        json!(message),
        "{body}"
    );
}

/// The cookies called `name` a response writes, leaving out production's clears of their former root-domain copies.
pub fn set_cookies_named(response: &ApiResponse, name: &str) -> Vec<String> {
    response
        .set_cookies()
        .into_iter()
        .filter(|cookie| {
            cookie
                .split_once('=')
                .is_some_and(|(n, _)| n.trim() == name)
                && !cookie.contains("; Domain=")
        })
        .collect()
}

/// Better Auth's signed cookie value (`encodeURIComponent(value + "." + base64(HMAC-SHA256))`), verified and unwrapped.
pub fn signed_cookie_token(secret: &str, cookie_value: &str) -> Option<String> {
    use base64::engine::general_purpose::STANDARD;
    use hmac::{KeyInit, Mac};
    let decoded = percent_encoding::percent_decode_str(cookie_value)
        .decode_utf8()
        .ok()?;
    let (value, signature) = decoded.rsplit_once('.')?;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(value.as_bytes());
    (STANDARD.encode(mac.finalize().into_bytes()) == signature).then(|| value.to_owned())
}

pub async fn count(db: &PgPool, sql: &str, bind: &str) -> i64 {
    sqlx::query_scalar(sql)
        .bind(bind)
        .fetch_one(db)
        .await
        .expect("count query")
}

/// Sends every request at the same moment, each from a device of its own, and returns the statuses.
pub async fn at_once(
    user: &TestUser,
    requests: impl IntoIterator<Item = (reqwest::Method, String, Option<Value>)>,
) -> Vec<u16> {
    let mut sending = tokio::task::JoinSet::new();
    for (method, path, body) in requests {
        let mut device = user.agent.clone();
        sending.spawn(async move {
            let answer = device
                .send(method, &path, body, &CURRENT_ENCRYPTION_HEADERS)
                .await;
            ok(answer).status.as_u16()
        });
    }
    sending.join_all().await
}

/// Waits until `request` is held up by the transaction of backend `pid`, or answered without it.
pub async fn until_blocked<T>(db: &PgPool, pid: i32, request: &tokio::task::JoinHandle<T>) {
    for attempt in 0.. {
        let waiting: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
        )
        .bind(pid)
        .fetch_one(db)
        .await
        .expect("blocked queries");
        if waiting > 0 || request.is_finished() {
            return;
        }
        assert!(attempt < 1200, "the request never reached the series");
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
}

/// Locks the row `sql` selects as another device's change of it does, until the returned connection closes.
pub async fn hold(app: &TestApp, sql: &str, id: &str) -> sqlx::PgConnection {
    let mut device = sqlx::PgConnection::connect(&app.database_url)
        .await
        .expect("connection");
    sqlx::query("BEGIN")
        .execute(&mut device)
        .await
        .expect("begin");
    let held = sqlx::query(sql).bind(id).fetch_all(&mut device).await;
    assert_eq!(held.expect("hold a row").len(), 1);
    device
}

/// Waits until `waiting` queries on this database are held up by another transaction.
pub async fn until_waiting(db: &PgPool, waiting: i64) {
    let blocked =
        "SELECT count(*) FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'";
    let database: String = sqlx::query_scalar("SELECT current_database()::text")
        .fetch_one(db)
        .await
        .expect("database name");
    for _ in 0..1200 {
        if count(db, blocked, &database).await >= waiting {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    panic!("never {waiting} blocked queries");
}

/// Turns a request failure into a test failure with the server's answer.
pub fn ok<T>(result: Result<T>) -> T {
    result.unwrap_or_else(|error| panic!("{error}"))
}

/// The guard's 403 for a session that still owes a passkey check.
pub fn expect_step_up_required(response: &ApiResponse) {
    let body = ok(response.expect_error(403, "Forbidden", "Passkey verification required."));
    assert_eq!(body["code"], json!("PASSKEY_STEP_UP_REQUIRED"), "{body}");
    assert!(body.get("requestId").is_none(), "{body}");
}

/// A Zod rejection: Zod v3's message and the path of the first issue.
pub fn expect_invalid(response: &ApiResponse, message: &str, path: &str) -> Value {
    let body = ok(response.expect_error(400, "Validation Error", message));
    assert_eq!(body["details"]["issues"][0]["path"], json!(path), "{body}");
    body
}

/// A service-level validation error: message plus `details.field`.
pub fn expect_field_error(response: &ApiResponse, message: &str, field: &str) -> Value {
    let body = ok(response.expect_error(400, "Validation Error", message));
    assert_eq!(body["details"], json!({ "field": field }), "{body}");
    assert!(body["requestId"].is_string(), "{body}");
    body
}

/// A request DTO as the JSON body to send.
pub fn json_body<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("request DTO serializes")
}

/// Bytes of a file in `crates/solace-api-tests/fixtures`.
pub fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).expect("fixture")
}

/// A service validation error without a field: no `details` at all.
pub fn expect_plain_error(response: &ApiResponse, message: &str) {
    let body = ok(response.expect_error(400, "Validation Error", message));
    assert!(body.get("details").is_none(), "{body}");
}

/// A Better Auth error: the status and its `{ code, message }` body.
pub fn auth_error(response: &ApiResponse, status: u16, code: &str, message: &str) {
    assert_eq!(response.status.as_u16(), status, "{}", response.text());
    let error: AuthError = ok(response.dto());
    assert_eq!(
        (error.code.as_str(), error.message.as_str()),
        (code, message)
    );
}

pub fn header<'a>(response: &'a ApiResponse, name: &str) -> Option<&'a str> {
    response.headers.get(name).and_then(|v| v.to_str().ok())
}

/// A well-formed auth key that no test account signs in with.
pub fn wrong_key() -> String {
    format!("solace-ak1:{}", "A".repeat(43))
}
