//! `/api/mail/masked-addresses`: short random aliases of the caller's own mailbox, kept equal to their rows on the mail server.

use axum::body::Bytes;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use serde_json::{Value, json};
use solace_api_tests::client::ApiResponse;
use solace_api_tests::stalwart::REGISTRY;
use solace_api_types::mail::{MailMaskedAddress, MailMaskedAddressList};
use sqlx::Connection;

use crate::helpers::{
    TestApp, TestUser, count, expect_unauthorized, expect_unknown_field, hex, ok,
};
use crate::mail_support::{Mailbox, mailbox, method, unique_subject};

const PATH: &str = "/api/mail/masked-addresses";
const NAMES: &str = "SELECT count(*) FROM mail_masked_address_name WHERE email = $1";
const ROWS: &str = "SELECT count(*) FROM mail_masked_address WHERE user_id = $1";

/// Text in the form `@workspace/e2ee` seals labels in.
fn sealed() -> String {
    format!("enc1.{}.{}", hex(8), hex(24))
}

async fn create(user: &mut TestUser, body: Value) -> MailMaskedAddress {
    ok(user
        .post(PATH, body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn change(user: &mut TestUser, id: &str, body: Value) -> MailMaskedAddress {
    ok(user
        .put(&format!("{PATH}/{id}"), body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn listed(user: &mut TestUser) -> Vec<MailMaskedAddress> {
    let list: MailMaskedAddressList = ok(user
        .get(PATH)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    list.addresses
}

/// The enabled alias names Stalwart holds for the mailbox, sorted.
async fn aliases(app: &TestApp, mailbox: &Mailbox) -> Vec<String> {
    let reply = app
        .stalwart_admin(
            &REGISTRY,
            json!([["x:Account/get", {"ids": [mailbox.account_id()], "properties": ["aliases"]}, "a"]]),
        )
        .await;
    let mut names: Vec<String> = method(&reply, "a")["list"][0]["aliases"]
        .as_object()
        .into_iter()
        .flat_map(|aliases| aliases.values())
        .filter(|alias| alias["enable"] == json!(true))
        .map(|alias| alias["name"].as_str().expect("alias name").to_owned())
        .collect();
    names.sort();
    names
}

fn local(address: &MailMaskedAddress) -> String {
    address.email.split('@').next().expect("local part").into()
}

fn missing(response: &ApiResponse) {
    ok(response.expect_error(404, "Not Found", "Masked address not found."));
}

#[tokio::test]
async fn masked_addresses_need_a_session_before_anything_is_read() {
    let app = TestApp::spawn().await;
    let mut anonymous = app.anonymous();
    let one = format!("{PATH}/{}", hex(16));
    expect_unauthorized(&ok(anonymous.get(PATH).await));
    expect_unauthorized(&ok(anonymous.post(PATH, json!({})).await));
    expect_unauthorized(&ok(anonymous.put(&one, json!({"x": 1})).await));
    expect_unauthorized(&ok(anonymous.delete(&one).await));
}

#[tokio::test]
async fn masked_address_requests_take_nothing_but_sealed_details_a_switch_and_an_expiry() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let id = hex(16);
    for body in [
        json!({}),
        json!({"id": "short"}),
        json!({"id": id.to_uppercase()}),
        json!({"id": id, "expiresInDays": 0}),
        json!({"id": id, "expiresInDays": 366}),
        json!({"id": id, "expiresInDays": 1.5}),
        json!({"id": id, "expiresInDays": null}),
        json!({"id": id, "encryptedDetails": ""}),
        json!({"id": id, "encryptedDetails": "Bookshop"}),
        json!({"id": id, "encryptedDetails": "enc1.Bookshop"}),
        json!({"id": id, "encryptedDetails": format!("{}{}", sealed(), "x".repeat(4_096))}),
    ] {
        let refused = user.post(PATH, body.clone()).await;
        assert_eq!(refused.status.as_u16(), 400, "{body}");
    }
    expect_unknown_field(
        &user.post(PATH, json!({"id": id, "email": "ana"})).await,
        "email",
    );
    expect_unknown_field(
        &user
            .put(&format!("{PATH}/{id}"), json!({"expiresInDays": 3}))
            .await,
        "expiresInDays",
    );
    ok(user.post(PATH, json!({"id": id})).await.expect_error(
        409,
        "Conflict",
        "This Solace account does not have a mailbox yet.",
    ));
    assert_eq!(listed(&mut user).await, []);
}

#[tokio::test]
async fn a_masked_address_is_short_delivers_and_belongs_to_one_account() {
    let app = TestApp::spawn().await;
    let (mut owner, mut other) = tokio::join!(mailbox(&app), mailbox(&app));
    let (id, details) = (hex(16), sealed());
    let request = json!({"id": id, "encryptedDetails": details, "expiresInDays": 7});
    let made = create(&mut owner.user, request.clone()).await;

    let (name, domain) = made.email.split_once('@').expect("address");
    let (code, word) = name.split_once('.').expect("code and word");
    assert_eq!(domain, app.env.mail_domain);
    assert_eq!(code.len(), 4, "{name}");
    assert!(code.bytes().any(|c| c.is_ascii_digit()), "{name}");
    assert!(
        word.bytes().all(|c| c.is_ascii_lowercase()) && (3..=6).contains(&word.len()),
        "{name}"
    );
    assert_eq!(made.encrypted_details, Some(details));
    assert!(made.enabled && made.expires_at.is_some());

    // The answer to a first try may be lost, so the same id never makes a second address.
    let again = create(&mut owner.user, request).await;
    assert_eq!(again.email, made.email);
    assert_eq!(listed(&mut owner.user).await, [again]);
    assert_eq!(aliases(&app, &owner).await, [local(&made)]);

    let subject = unique_subject("Masked");
    other.send(&made.email, &subject).await;
    owner.wait_for_inbox(&subject).await;

    let stranger = &mut other.user;
    let taken = stranger.post(PATH, json!({"id": id})).await;
    assert_eq!(taken.status.as_u16(), 409);
    assert!(!taken.text().contains(&made.email), "{}", taken.text());
    missing(
        &stranger
            .put(&format!("{PATH}/{id}"), json!({"enabled": false}))
            .await,
    );
    missing(&stranger.delete(&format!("{PATH}/{id}")).await);
    assert_eq!(listed(stranger).await, []);
    assert_eq!(aliases(&app, &owner).await, [local(&made)]);
}

#[tokio::test]
async fn switching_expiring_and_deleting_masked_addresses_leaves_every_other_alias_alone() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let domain = app
        .stalwart_admin(
            &REGISTRY,
            json!([["x:Account/get", {"ids": [owner.account_id()], "properties": ["domainId"]}, "d"]]),
        )
        .await;
    let operators = format!("team{}", hex(4));
    let set = app
        .stalwart_admin(
            &REGISTRY,
            json!([["x:Account/set", {"update": {owner.account_id(): {"aliases": {"0": {
                "enable": true, "name": operators, "domainId": method(&domain, "d")["list"][0]["domainId"], "description": null
            }}}}}, "s"]]),
        )
        .await;
    assert!(method(&set, "s")["updated"].is_object(), "{set}");
    let sorted = |mut names: Vec<String>| {
        names.sort();
        names
    };

    let user = &mut owner.user;
    let first = create(user, json!({"id": hex(16)})).await;
    let second = create(user, json!({"id": hex(16), "expiresInDays": 1})).await;
    assert_eq!(
        aliases(&app, &owner).await,
        sorted(vec![operators.clone(), local(&first), local(&second)])
    );

    let details = sealed();
    let off = change(
        &mut owner.user,
        &first.id,
        json!({"enabled": false, "encryptedDetails": details}),
    )
    .await;
    assert_eq!(
        (off.enabled, off.encrypted_details),
        (false, Some(details.clone()))
    );
    assert_eq!(
        aliases(&app, &owner).await,
        sorted(vec![operators.clone(), local(&second)])
    );
    let on = change(&mut owner.user, &first.id, json!({"enabled": true})).await;
    assert_eq!((on.enabled, on.encrypted_details), (true, Some(details)));

    sqlx::query(
        "UPDATE mail_masked_address SET expires_at = now() - interval '1 minute' WHERE id = $1",
    )
    .bind(&second.id)
    .execute(&app.db)
    .await
    .expect("expire");
    checked_before(&app, &owner.user.id, "2 minutes").await;
    app.settle_masked_addresses().await;
    assert_eq!(
        aliases(&app, &owner).await,
        sorted(vec![operators.clone(), local(&first)])
    );
    change(&mut owner.user, &second.id, json!({"enabled": false})).await;
    change(&mut owner.user, &second.id, json!({"enabled": true})).await;
    assert_eq!(
        aliases(&app, &owner).await,
        sorted(vec![operators.clone(), local(&first)]),
        "an expired address stays off"
    );

    let gone = format!("{PATH}/{}", first.id);
    ok(owner.user.delete(&gone).await.expect_status(200));
    missing(&owner.user.delete(&gone).await);
    missing(&owner.user.put(&gone, json!({"enabled": true})).await);
    assert_eq!(aliases(&app, &owner).await, [operators]);
    assert_eq!(listed(&mut owner.user).await.len(), 1);
    assert_eq!(count(&app.db, ROWS, &owner.user.id).await, 1);
    assert_eq!(
        count(&app.db, NAMES, &first.email).await,
        1,
        "nobody is given a used address again"
    );
}

/// Between the API and Stalwart: every call arrives, but the answer to an account change gets lost.
async fn losing_answers(app: &TestApp) -> String {
    let target = app.env.stalwart_url.clone();
    let client = reqwest::Client::new();
    let pass = move |method: Method, uri: Uri, mut headers: HeaderMap, body: Bytes| async move {
        headers.remove("host");
        let lost = String::from_utf8_lossy(&body).contains("x:Account/set");
        let answer = client
            .request(method, format!("{}{uri}", target.trim_end_matches('/')))
            .headers(headers)
            .body(body)
            .send()
            .await
            .expect("Stalwart");
        if lost {
            return (StatusCode::BAD_GATEWAY, Bytes::new());
        }
        (answer.status(), answer.bytes().await.expect("answer"))
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("port");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move { axum::serve(listener, axum::Router::new().fallback(pass)).await });
    url
}

/// Age the last comparison, as if `age` had passed since.
async fn checked_before(app: &TestApp, user_id: &str, age: &str) {
    sqlx::query("UPDATE mail_directory_entry SET masked_checked_at = now() - $2::interval WHERE user_id = $1")
        .bind(user_id)
        .bind(age)
        .execute(&app.db)
        .await
        .expect("age the comparison");
}

#[tokio::test]
async fn a_masked_address_change_counts_only_once_the_mail_server_answered() {
    let app = TestApp::spawn_with_config(|_| {}).await;
    let mut owner = mailbox(&app).await;
    let made = create(&mut owner.user, json!({"id": hex(16)})).await;
    let away = "http://127.0.0.1:1".to_owned();
    let lossy = losing_answers(&app).await;
    let one = format!("{PATH}/{}", made.id);
    for (url, arrives) in [(away, false), (lossy, true)] {
        let replica = app.replica(|config| config.stalwart_base_url = url).await;
        let mut user = owner.user.agent.at(&replica.base_url);
        // Whatever reached the mail server, the user was told it failed: the list stays and the next pass makes it true.
        for change in ["create", "off", "delete"] {
            let refused = ok(match change {
                "create" => user.post(PATH, json!({"id": hex(16)})).await,
                "off" => user.put(&one, json!({"enabled": false})).await,
                _ => user.delete(&one).await,
            });
            assert!(refused.status.is_server_error(), "{}", refused.text());
            assert_eq!(listed(&mut owner.user).await, std::slice::from_ref(&made));
            let held = aliases(&app, &owner).await;
            assert_eq!(held != [local(&made)], arrives, "{change}: {held:?}");
            app.settle_masked_addresses().await;
            assert_eq!(aliases(&app, &owner).await, [local(&made)], "{change}");
        }
        // Off again after an answer was lost asks the mail server, although off is what is stored.
        change(&mut owner.user, &made.id, json!({"enabled": false})).await;
        let on = ok(user.put(&one, json!({"enabled": true})).await);
        assert!(on.status.is_server_error(), "{}", on.text());
        change(&mut owner.user, &made.id, json!({"enabled": false})).await;
        assert_eq!(aliases(&app, &owner).await, Vec::<String>::new());
        change(&mut owner.user, &made.id, json!({"enabled": true})).await;
    }
}

#[tokio::test]
async fn an_alias_nobody_stored_goes_even_from_a_mailbox_without_masked_addresses() {
    let app = TestApp::spawn_with_config(|_| {}).await;
    let mut owner = mailbox(&app).await;
    let user_id = owner.user.id.clone();
    let lossy = losing_answers(&app).await;
    let replica = app.replica(|config| config.stalwart_base_url = lossy).await;
    let request = json!({"id": hex(16), "expiresInDays": 7});
    let mut user = owner.user.agent.at(&replica.base_url);
    let lost = ok(user.post(PATH, request.clone()).await);
    assert!(lost.status.is_server_error(), "{}", lost.text());
    assert_eq!(aliases(&app, &owner).await.len(), 1);
    assert_eq!(count(&app.db, ROWS, &user_id).await, 0);

    // As when the write arrives after a comparison that found nothing wrong.
    checked_before(&app, &user_id, "10 minutes").await;
    app.settle_masked_addresses().await;
    assert_eq!(aliases(&app, &owner).await.len(), 1, "not due yet");
    checked_before(&app, &user_id, "61 minutes").await;
    app.settle_masked_addresses().await;
    assert_eq!(aliases(&app, &owner).await, Vec::<String>::new());

    // Sending the form again makes one address, and a third time only changes its text and expiry.
    let made = create(&mut owner.user, request).await;
    let details = sealed();
    let again = create(
        &mut owner.user,
        json!({"id": made.id, "encryptedDetails": details}),
    )
    .await;
    assert_eq!(
        (again.email.as_str(), again.expires_at),
        (made.email.as_str(), None)
    );
    assert_eq!(again.encrypted_details, Some(details));
    assert_eq!(aliases(&app, &owner).await, [local(&made)]);
}

#[tokio::test]
async fn an_account_being_deleted_gets_no_masked_address() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let made = create(&mut owner.user, json!({"id": hex(16)})).await;
    let mut lock = sqlx::PgConnection::connect(&app.database_url)
        .await
        .expect("connection");
    sqlx::query("SELECT pg_advisory_lock(hashtextextended($1, 110013))")
        .bind(&owner.user.id)
        .execute(&mut lock)
        .await
        .expect("lock");
    let mut waiting = owner.user.agent.at(&app.base_url);
    let one = format!("{PATH}/{}", made.id);
    let waits = tokio::spawn(async move { waiting.put(&one, json!({"enabled": false})).await });
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    sqlx::query("INSERT INTO account_deletion (user_id, created_at) VALUES ($1, now())")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("deletion");
    drop(lock);
    let refused = ok(waits.await.expect("request"));
    assert_eq!(refused.status.as_u16(), 409, "{}", refused.text());
}

#[tokio::test]
async fn an_account_has_at_most_a_hundred_masked_addresses() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    sqlx::query(
        "INSERT INTO mail_masked_address (id, user_id, email, enabled, created_at, updated_at) \
         SELECT md5($1 || n), $1, 'k7qd.' || md5($1 || n) || '@solace.test', true, now(), now() FROM generate_series(1, 100) n",
    )
    .bind(&owner.user.id)
    .execute(&app.db)
    .await
    .expect("fill");
    let full = owner.user.post(PATH, json!({"id": hex(16)})).await;
    assert_eq!(full.status.as_u16(), 409, "{}", full.text());
    assert_eq!(
        ok(full.value())["code"],
        json!("MASKED_ADDRESS_LIMIT"),
        "clients name the limit only for this code"
    );
    let one = listed(&mut owner.user).await[0].id.clone();
    ok(owner
        .user
        .delete(&format!("{PATH}/{one}"))
        .await
        .expect_status(200));
    create(&mut owner.user, json!({"id": hex(16)})).await;
    assert_eq!(aliases(&app, &owner).await.len(), 100);
}
