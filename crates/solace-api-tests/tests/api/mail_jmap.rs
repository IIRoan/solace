//! The JMAP proxy under `/api/mail/jmap/*`: Bearer-only relay to Stalwart, session-minted tokens, path allowlist and rate limit.

use reqwest::Method;
use serde_json::{Value, json};
use solace_api_tests::client::ApiResponse;

use crate::helpers::{TestApp, TestUser, ok};
use crate::mail_support::{
    JMAP_MAIL, Mailbox, access_token, mailbox, method, set_bridge_password, unique_subject,
};

const PROXY_ROUTES: [&str; 4] = [
    "/api/mail/jmap/.well-known/jmap",
    "/api/mail/jmap/jmap",
    "/api/mail/jmap/jmap/",
    "/api/mail/jmap/jmap/session",
];

#[tokio::test]
async fn migrated_app_sessions_need_current_keys_even_with_a_cached_mail_bearer() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let token = access_token(&mut owner.user).await.access_token;
    let authorization = format!("Bearer {token}");
    let versions: [(&[(&str, &str)], u16); 3] = [
        (&[], 409),
        (
            &[
                ("x-solace-encryption-version", "2"),
                ("x-solace-account-key-version", "1"),
            ],
            409,
        ),
        (
            &[
                ("x-solace-encryption-version", "2"),
                ("x-solace-account-key-version", "2"),
            ],
            200,
        ),
    ];
    for (version_headers, expected) in versions {
        let token_response = ok(owner
            .user
            .agent
            .send(
                Method::GET,
                "/api/mail/oauth/access-token",
                None,
                version_headers,
            )
            .await);
        ok(token_response.expect_status(expected));
        let mut headers = version_headers.to_vec();
        headers.push(("authorization", authorization.as_str()));
        let reply = ok(owner
            .user
            .agent
            .send(
                Method::POST,
                "/api/mail/jmap/jmap",
                Some(json!({
                    "using": ["urn:ietf:params:jmap:core"],
                    "methodCalls": [["Core/echo", {"synthetic": true}, "echo"]],
                })),
                &headers,
            )
            .await);
        let reply = ok(reply.expect_status(expected));
        if expected == 200 {
            assert_eq!(ok(reply.value())["methodResponses"][0][0], "Core/echo");
        }
    }
}

async fn send(
    user: &mut TestUser,
    method: Method,
    path: &str,
    body: Option<Value>,
    headers: &[(&str, &str)],
) -> ApiResponse {
    let mut current = vec![
        ("x-solace-encryption-version", "2"),
        ("x-solace-account-key-version", "2"),
    ];
    current.extend_from_slice(headers);
    ok(user.agent.send(method, path, body, &current).await)
}

/// The `auth_source` and `retry` the proxy reports in `Server-Timing`.
fn auth_source(response: &ApiResponse) -> (String, String) {
    let timing = response
        .headers
        .get("server-timing")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let desc = |name: &str| {
        timing
            .split(", ")
            .find_map(|part| part.strip_prefix(&format!("{name};desc=\"")))
            .map(|rest| rest.trim_end_matches('"').to_owned())
            .unwrap_or_default()
    };
    (desc("auth_source"), desc("retry"))
}

fn proxy_error(response: &ApiResponse, status: u16, error: &str, message: &str) {
    let body = ok(response.value());
    assert_eq!(response.status.as_u16(), status, "{body}");
    assert_eq!(
        (
            body["error"].as_str(),
            body["message"].as_str(),
            body["statusCode"].as_u64()
        ),
        (Some(error), Some(message), Some(u64::from(status))),
        "{body}"
    );
    assert!(
        body["timestamp"].is_string() && body.get("requestId").is_none(),
        "{body}"
    );
}

#[tokio::test]
async fn proxy_calls_without_mailbox_credentials_are_refused() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    let mut no_mailbox = app.user().await;
    for path in PROXY_ROUTES {
        for method in [Method::GET, Method::POST] {
            let response = ok(anon.send(method.clone(), path, None, &[]).await);
            proxy_error(
                &response,
                401,
                "Unauthorized",
                "Mailbox authorization is required.",
            );
        }
        // A session without a provisioned mailbox cannot mint a mail token either.
        let response = send(&mut no_mailbox, Method::GET, path, None, &[]).await;
        proxy_error(
            &response,
            401,
            "Unauthorized",
            "Mailbox authorization is required.",
        );
    }
}

#[tokio::test]
async fn only_bearer_credentials_are_relayed() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    for authorization in [
        "Basic YWRtaW46c29sYWNlLXRlc3QtYWRtaW4tbG9jYWw=",
        "Token abc",
        "bearer-less",
    ] {
        let response = ok(anon
            .send(
                Method::GET,
                "/api/mail/jmap/jmap/session",
                None,
                &[("authorization", authorization)],
            )
            .await);
        proxy_error(
            &response,
            400,
            "Bad request",
            "Mailbox authorization must use a Bearer token.",
        );
    }
}

#[tokio::test]
async fn paths_outside_the_jmap_allowlist_never_reach_stalwart() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    for path in [
        "/api/mail/jmap/jmap/%2e%2e%2f%2e%2e%2fapi/store/setting",
        "/api/mail/jmap/jmap/..%2fapi%2fprincipal",
        "/api/mail/jmap/jmap/api/principal",
        "/api/mail/jmap/jmap/sessions",
        "/api/mail/jmap/jmap/uploads/x",
        "/api/mail/jmap/jmap/upload%5c..%5cadmin",
    ] {
        let response = ok(anon
            .send(
                Method::GET,
                path,
                None,
                &[("authorization", "Bearer not-a-real-token")],
            )
            .await);
        proxy_error(&response, 400, "Bad request", "Proxy path is not allowed.");
    }
}

#[tokio::test]
async fn the_session_or_a_bearer_opens_the_callers_own_mailbox() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let token = access_token(&mut owner.user).await.access_token;
    let bearer = format!("Bearer {token}");

    let minted = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/.well-known/jmap",
        None,
        &[],
    )
    .await;
    assert_eq!(minted.status.as_u16(), 200, "{}", minted.text());
    assert_eq!(auth_source(&minted), ("session".into(), "0".into()));
    let session = ok(minted.value());
    assert_eq!(session["username"], json!(owner.user.email));
    assert_eq!(
        session["primaryAccounts"]["urn:ietf:params:jmap:mail"],
        json!(owner.account_id())
    );
    assert!(
        minted
            .headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with("application/json")),
        "Stalwart's content type is passed through"
    );

    // A client bearer is relayed as is, with or without a session cookie.
    let mut anon = app.anonymous();
    let relayed = ok(anon
        .send(
            Method::GET,
            "/api/mail/jmap/jmap/session",
            None,
            &[("authorization", &bearer)],
        )
        .await);
    assert_eq!(relayed.status.as_u16(), 200);
    assert_eq!(auth_source(&relayed), ("client-bearer".into(), "0".into()));
    assert_eq!(ok(relayed.value())["username"], json!(owner.user.email));
    let both = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/jmap/session",
        None,
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(auth_source(&both), ("client-bearer".into(), "0".into()));

    // A stale bearer next to a session falls back to a session-minted token.
    let fallback = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/jmap/session",
        None,
        &[("authorization", "Bearer stale-token")],
    )
    .await;
    assert_eq!(fallback.status.as_u16(), 200, "{}", fallback.text());
    assert_eq!(auth_source(&fallback), ("session".into(), "1".into()));

    // Without a session the upstream refusal comes back unchanged.
    let refused = ok(anon
        .send(
            Method::GET,
            "/api/mail/jmap/jmap/session",
            None,
            &[("authorization", "Bearer stale-token")],
        )
        .await);
    assert_eq!(refused.status.as_u16(), 401);
    assert_eq!(auth_source(&refused), ("client-bearer".into(), "1".into()));
    let problem = ok(refused.value());
    assert_eq!(problem["status"], json!(401), "{problem}");

    let calls = ok(owner
        .user
        .post(
            "/api/mail/jmap/jmap",
            json!({"using": JMAP_MAIL, "methodCalls": [["Mailbox/get", {"accountId": owner.account_id(), "properties": ["role"]}, "m"]]}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    let mut roles: Vec<_> = method(&calls, "m")["list"]
        .as_array()
        .expect("mailboxes")
        .iter()
        .filter_map(|m| m["role"].as_str().map(str::to_owned))
        .collect();
    roles.sort();
    assert_eq!(roles, ["drafts", "inbox", "junk", "sent", "trash"]);
}

#[tokio::test]
async fn a_revoked_client_bearer_cannot_keep_the_same_revoked_token_cached() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account_id = owner.account_id().to_owned();
    let token = access_token(&mut owner.user).await.access_token;
    let bearer = format!("Bearer {token}");
    set_bridge_password(&app, owner.account_id(), &owner.user.id, &owner.user.email).await;

    let recovered = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/jmap/session",
        None,
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(recovered.status.as_u16(), 200, "{}", recovered.text());
    assert_eq!(auth_source(&recovered), ("session".into(), "1".into()));
    assert_eq!(ok(recovered.value())["username"], json!(owner.user.email));

    // A device keeps sending it until it runs out, and the mail server is not asked again.
    let again = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/jmap/session",
        None,
        &[("authorization", &bearer)],
    )
    .await;
    assert_eq!(again.status.as_u16(), 200, "{}", again.text());
    assert_eq!(auth_source(&again), ("session".into(), "0".into()));

    let fresh = access_token(&mut owner.user).await.access_token;
    assert_ne!(
        fresh, token,
        "the token endpoint must stop returning the revoked bearer"
    );
    let fresh_bearer = format!("Bearer {fresh}");
    let relayed = send(
        &mut owner.user,
        Method::POST,
        "/api/mail/jmap/jmap",
        Some(json!({"using": JMAP_MAIL, "methodCalls": [["Mailbox/get", {"accountId": account_id, "properties": ["role"]}, "m"]]})),
        &[("authorization", &fresh_bearer)],
    )
    .await;
    assert_eq!(relayed.status.as_u16(), 200, "{}", relayed.text());
    assert_eq!(auth_source(&relayed), ("client-bearer".into(), "0".into()));
    assert!(method(&ok(relayed.value()), "m")["list"].is_array());

    let unrelated = send(
        &mut owner.user,
        Method::GET,
        "/api/mail/jmap/jmap/session",
        None,
        &[("authorization", "Bearer unrelated-stale-token")],
    )
    .await;
    assert_eq!(unrelated.status.as_u16(), 200);
    assert_eq!(access_token(&mut owner.user).await.access_token, fresh);
}

#[tokio::test]
async fn mail_flows_between_users_and_tokens_stay_in_their_own_account() {
    let app = TestApp::spawn().await;
    let mut sender = mailbox(&app).await;
    let mut recipient = mailbox(&app).await;
    let subject = unique_subject("Proxy delivery");

    let sent = sender.send(&recipient.user.email, &subject).await;
    let delivered = recipient.wait_for_inbox(&subject).await;
    let reply = recipient
        .jmap(json!([["Email/get", {"accountId": recipient.account_id(), "ids": [delivered], "properties": ["subject", "from", "blobId"]}, "g"]]))
        .await;
    let email = &method(&reply, "g")["list"][0];
    assert_eq!(email["subject"], json!(subject));
    assert_eq!(email["from"][0]["email"], json!(sender.user.email));

    // The sender's own token cannot read or write the recipient's account.
    let foreign = sender
        .jmap(json!([
            ["Email/get", {"accountId": recipient.account_id(), "ids": [delivered]}, "g"],
            ["Email/set", {"accountId": recipient.account_id(), "destroy": [delivered]}, "d"],
        ]))
        .await;
    for call in ["g", "d"] {
        assert_eq!(foreign["methodResponses"].as_array().map(Vec::len), Some(2));
        let response = foreign["methodResponses"]
            .as_array()
            .and_then(|r| r.iter().find(|r| r[2] == json!(call)))
            .expect("response");
        assert_eq!(response[0], json!("error"), "{foreign}");
        assert_eq!(response[1]["type"], json!("accountNotFound"), "{foreign}");
    }
    let still_there = recipient
        .jmap(json!([["Email/get", {"accountId": recipient.account_id(), "ids": [delivered], "properties": ["id"]}, "g"]]))
        .await;
    assert_eq!(method(&still_there, "g")["list"][0]["id"], json!(delivered));

    let blob = email["blobId"].as_str().expect("blob id").to_owned();
    let download = |account: &str| {
        format!("/api/mail/jmap/jmap/download/{account}/{blob}/message.eml?accept=message/rfc822")
    };
    let path = download(recipient.account_id());
    let raw = send(&mut recipient.user, Method::GET, &path, None, &[]).await;
    assert_eq!(raw.status.as_u16(), 200);
    assert_eq!(
        raw.headers
            .get("content-type")
            .and_then(|v| v.to_str().ok()),
        Some("message/rfc822"),
        "the accept query string reaches Stalwart"
    );
    assert!(
        raw.headers.get("cache-control").is_some(),
        "Stalwart's cache header is passed through"
    );
    let stolen = send(&mut sender.user, Method::GET, &path, None, &[]).await;
    assert_ne!(
        stolen.status.as_u16(),
        200,
        "another account's blob is not served"
    );
    assert!(!sent.is_empty());
}

/// Changes a sender list or the rules as the clients do: with the owner's own session and mail token only.
async fn set_filter(owner: &mut Mailbox, object: &str, mut change: Value) -> Value {
    change["accountId"] = json!(owner.account_id());
    let reply = ok(owner
        .user
        .post(
            "/api/mail/jmap/jmap/",
            json!({
                "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
                "methodCalls": [[format!("{object}/set"), change, "set"]],
            }),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    method(&reply, "set").clone()
}

#[tokio::test]
async fn an_owners_sender_lists_and_rules_sort_their_new_mail() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let mut friend = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let plus = owner.user.email.replacen('@', "+receipts@", 1);
    let created = owner
        .jmap(json!([["Mailbox/set", {"accountId": account, "create": {"f": {"name": "enc1.receipts"}}}, "f"]]))
        .await;
    let folder = method(&created, "f")["created"]["f"]["id"]
        .as_str()
        .expect("folder id")
        .to_owned();
    let recipient =
        |kind: &str| json!({"@type": kind, "operator": "is", "values": {plus.as_str(): true}});
    let rule = json!({
        "name": "Solace rule", "isEnabled": true, "position": 1,
        "conditions": {"matchAny": {"0": recipient("RecipientAddress"), "1": recipient("ToOrCc")}},
        "actions": {"moveTo": {folder.as_str(): true}, "stopProcessing": true},
    });
    let saved = set_filter(&mut owner, "x:MailRule", json!({"create": {"r": rule}})).await;
    assert!(saved["created"]["r"]["id"].is_string(), "{saved}");
    let blocked = json!({"create": {"b": {"address": friend.user.email}}});
    let saved = set_filter(&mut owner, "x:BlockedSender", blocked).await;
    let entry = saved["created"]["b"]["id"].clone();
    assert!(entry.is_string(), "{saved}");

    let subject = unique_subject("Blocked");
    friend.send(&plus, &subject).await;
    let junk = owner.mailbox_id("junk").await;
    owner.wait_for_mail(&junk, &subject).await;

    let removed = set_filter(&mut owner, "x:BlockedSender", json!({"destroy": [entry]})).await;
    assert_eq!(removed["destroyed"], json!([entry]), "{removed}");
    let subject = unique_subject("Receipt");
    friend.send(&plus, &subject).await;
    owner.wait_for_mail(&folder, &subject).await;
}

#[tokio::test]
async fn uploads_and_downloads_relay_binary_bodies_unchanged() {
    let app = TestApp::spawn().await;
    let mut owner: Mailbox = mailbox(&app).await;
    let token = access_token(&mut owner.user).await.access_token;
    let bytes: Vec<u8> = (0..=255u8).cycle().take(4096).collect();

    let upload = reqwest::Client::new()
        .post(format!(
            "{}/api/mail/jmap/jmap/upload/{}/",
            app.base_url,
            owner.account_id()
        ))
        .bearer_auth(&token)
        .header("content-type", "application/octet-stream")
        .header("x-forwarded-for", owner.user.agent.client_ip())
        .body(bytes.clone())
        .send()
        .await
        .expect("upload");
    assert_eq!(
        upload.status().as_u16(),
        200,
        "Stalwart's status is passed through"
    );
    let uploaded: Value = upload.json().await.expect("upload JSON");
    assert_eq!(uploaded["size"], json!(4096), "{uploaded}");
    assert_eq!(uploaded["accountId"], json!(owner.account_id()));
    let blob = uploaded["blobId"].as_str().expect("blob id");

    let download = reqwest::Client::new()
        .get(format!(
            "{}/api/mail/jmap/jmap/download/{}/{blob}/file.bin?accept=application/octet-stream",
            app.base_url,
            owner.account_id()
        ))
        .bearer_auth(&token)
        .header("x-forwarded-for", owner.user.agent.client_ip())
        .send()
        .await
        .expect("download");
    assert_eq!(download.status().as_u16(), 200);
    assert_eq!(download.headers()["accept-ranges"], "bytes");
    let tag = download.headers()["etag"].to_str().unwrap().to_owned();
    assert_eq!(download.bytes().await.expect("bytes").to_vec(), bytes);

    // Resume through the signed-in client using the upload receipt.
    let account = uploaded["accountId"].as_str().expect("upload account");
    let path = format!(
        "/api/mail/jmap/jmap/download/{account}/{blob}/file.bin?accept=application/octet-stream"
    );
    let part = send(
        &mut owner.user,
        Method::GET,
        &path,
        None,
        &[("range", "bytes=123-"), ("if-range", &tag)],
    )
    .await;
    assert_eq!(part.status, 206);
    assert_eq!(part.headers["etag"], tag);
    assert_eq!(part.headers["content-range"], "bytes 123-4095/4096");
    assert_eq!(part.body, &bytes[123..]);
    let changed = send(
        &mut owner.user,
        Method::GET,
        &path,
        None,
        &[("range", "bytes=123-"), ("if-range", r#""stale""#)],
    )
    .await;
    assert_eq!(changed.status, 200);
    assert_eq!(changed.body, bytes);
    let outside = send(
        &mut owner.user,
        Method::GET,
        &path,
        None,
        &[("range", "bytes=4096-")],
    )
    .await;
    assert_eq!(outside.status, 416);
    assert_eq!(outside.headers["content-range"], "bytes */4096");
}

#[tokio::test]
async fn an_upload_may_be_larger_than_other_requests() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let bytes: Vec<u8> = (0..=255u8).cycle().take(6_000_000).collect();
    let upload = session_upload(&app, &owner, &bytes, None, "application/octet-stream").await;
    let uploaded = ok(upload
        .expect_status(200)
        .and_then(|response| response.value()));
    assert_eq!(uploaded["size"], json!(bytes.len()), "{uploaded}");
    let refused = owner
        .user
        .post(
            "/api/mail/jmap/jmap/",
            json!({"padding": "x".repeat(bytes.len())}),
        )
        .await;
    assert_eq!(refused.status, 413);
}

#[tokio::test]
async fn subject_search_finds_literal_words_in_an_encrypted_draft() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let drafts = owner.mailbox_id("drafts").await;
    let subject = "calm morning river zivhltjjiztavuxvdhhhncfflylqx";
    let raw = include_str!(
        "../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/ecc-rfc3156-import.eml"
    )
    .replace("SYNTHETIC proper RFC3156 import", subject);
    let upload = session_upload(&app, &owner, raw.as_bytes(), None, "message/rfc822").await;
    let uploaded = ok(upload
        .expect_status(200)
        .and_then(|response| response.value()));
    let imported = owner
        .jmap(json!([["Email/import", {"accountId": account, "emails": {"draft": {
            "blobId": uploaded["blobId"], "mailboxIds": {drafts.clone(): true}, "keywords": {"$draft": true}
        }}}, "i"]]))
        .await;
    let identifier = method(&imported, "i")["created"]["draft"]["id"]
        .as_str()
        .expect("imported encrypted draft")
        .to_owned();

    let mut indexed = false;
    for _ in 0..100 {
        let reply = owner
            .jmap(json!([["Email/query", {"accountId": account,
                "filter": {"inMailbox": drafts, "subject": "zivhltjjiztavuxvdhhhncfflylqx"}}, "q"]]))
            .await;
        if method(&reply, "q")["ids"] == json!([identifier]) {
            indexed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    assert!(indexed, "the encrypted draft entered the search index");
    for field in ["subject", "text"] {
        for query in [
            "calm",
            "morning",
            "river",
            subject,
            "river*",
            "\"morning river\"",
        ] {
            let reply = owner
                .jmap(json!([["Email/query", {"accountId": account,
                    "filter": {"inMailbox": drafts, field: query}}, "q"]]))
                .await;
            assert_eq!(
                method(&reply, "q")["ids"],
                json!([identifier]),
                "{field}: {query}"
            );
        }
    }
    let removed = owner
        .jmap(json!([["Email/set", {"accountId": account, "destroy": [identifier]}, "d"]]))
        .await;
    assert_eq!(method(&removed, "d")["destroyed"], json!([identifier]));
}

/// Historical mail keeps its keys until this changes: no supported call swaps a message's ciphertext in place.
#[tokio::test]
async fn stalwart_cannot_replace_a_stored_messages_ciphertext_and_keep_its_identity() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    let folder = owner.mailbox_id("inbox").await;
    let raw = include_str!(
        "../../../../packages/calendar-core/test-fixtures/stalwart-1.1.0-mail/ecc-rfc3156-import.eml"
    );
    let first = ok(
        session_upload(&app, &owner, raw.as_bytes(), None, "message/rfc822")
            .await
            .value(),
    );
    // The same message with its ciphertext sealed anew, which is all a re-encryption would change.
    let replaced = raw.replacen("SAQdAQ410", "SAQdAR521", 1);
    assert_ne!(raw, replaced);
    let second = ok(
        session_upload(&app, &owner, replaced.as_bytes(), None, "message/rfc822")
            .await
            .value(),
    );
    let imported = owner
        .jmap(
            json!([["Email/import", {"accountId": account, "emails": {"old": {
            "blobId": first["blobId"], "mailboxIds": {folder.clone(): true},
            "keywords": {"$seen": true}, "receivedAt": "2026-01-02T03:04:05Z"
        }}}, "i"]]),
        )
        .await;
    let id = method(&imported, "i")["created"]["old"]["id"].clone();
    assert!(id.is_string(), "{imported}");
    let read = json!([["Email/get", {"accountId": account, "ids": [id],
        "properties": ["id", "threadId", "blobId", "size", "receivedAt", "mailboxIds", "keywords"]}, "g"]]);
    let before = method(&owner.jmap(read.clone()).await, "g")["list"][0].clone();

    for patch in [
        json!({"blobId": second["blobId"]}),
        json!({"bodyValues": {"1": {"value": "resealed"}}}),
        json!({"textBody": [{"partId": "1", "type": "text/plain"}], "bodyValues": {"1": {"value": "resealed"}}}),
        json!({"bodyStructure": {"type": "message/rfc822", "blobId": second["blobId"]}}),
        json!({"attachments": [{"blobId": second["blobId"], "type": "application/octet-stream"}]}),
        json!({"receivedAt": "2026-02-03T04:05:06Z"}),
    ] {
        let refused = owner
            .jmap(json!([["Email/set", {"accountId": account,
                "update": {id.as_str().expect("id"): patch}}, "s"]]))
            .await;
        assert_eq!(
            method(&refused, "s")["notUpdated"][id.as_str().expect("id")]["type"],
            json!("invalidProperties"),
            "{refused}"
        );
    }
    assert_eq!(
        method(&owner.jmap(read.clone()).await, "g")["list"][0],
        before
    );

    let flagged = owner
        .jmap(json!([["Email/set", {"accountId": account,
            "update": {id.as_str().expect("id"): {"keywords/$flagged": true}}}, "s"]]))
        .await;
    assert!(method(&flagged, "s")["updated"].is_object(), "{flagged}");
    let after = method(&owner.jmap(read).await, "g")["list"][0].clone();
    assert_eq!(
        (&after["blobId"], &after["receivedAt"]),
        (&before["blobId"], &before["receivedAt"])
    );

    // A second import is another message with its own id, never the first one with new content.
    let again = owner
        .jmap(
            json!([["Email/import", {"accountId": account, "emails": {"new": {
            "blobId": second["blobId"], "mailboxIds": {folder: true},
            "keywords": {"$seen": true}, "receivedAt": "2026-01-02T03:04:05Z"
        }}}, "i"]]),
        )
        .await;
    let copy = &method(&again, "i")["created"]["new"]["id"];
    assert!(copy.is_string() && *copy != id, "{again}");
}

/// A session upload through the proxy, with an optional client bearer next to the session cookie.
async fn session_upload(
    app: &TestApp,
    owner: &Mailbox,
    bytes: &[u8],
    bearer: Option<&str>,
    content_type: &str,
) -> ApiResponse {
    let cookie = owner
        .user
        .agent
        .cookies()
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    let mut request = reqwest::Client::new()
        .post(format!(
            "{}/api/mail/jmap/jmap/upload/{}/",
            app.base_url,
            owner.account_id()
        ))
        .header("cookie", cookie)
        .header("origin", &app.origin)
        .header("x-solace-encryption-version", "2")
        .header("x-solace-account-key-version", "2")
        .header("content-type", content_type)
        .header("x-forwarded-for", owner.user.agent.client_ip())
        .body(bytes.to_vec());
    if let Some(bearer) = bearer {
        request = request.header("authorization", bearer);
    }
    let response = request.send().await.expect("upload");
    ApiResponse {
        status: response.status(),
        headers: response.headers().clone(),
        body: response.bytes().await.expect("upload body").to_vec(),
    }
}

#[tokio::test]
async fn large_uploads_with_a_refused_token_retry_with_a_fresh_one() {
    let app = TestApp::spawn().await;
    let owner = mailbox(&app).await;
    // Past the 1 MiB the Rust proxy keeps for its 401 retry.
    let bytes: Vec<u8> = (0..=255u8).cycle().take(1536 * 1024).collect();

    // Setting the bridge password again revokes the bearer the backend cached while provisioning.
    set_bridge_password(&app, owner.account_id(), &owner.user.id, &owner.user.email).await;
    let cached = session_upload(&app, &owner, &bytes, None, "application/octet-stream").await;
    assert_eq!(cached.status.as_u16(), 200, "{}", cached.text());
    assert_eq!(auth_source(&cached), ("session".into(), "1".into()));
    assert_eq!(ok(cached.value())["size"], json!(bytes.len()));

    // A refused client bearer falls back to the session, as smaller bodies do.
    let stale = session_upload(
        &app,
        &owner,
        &bytes,
        Some("Bearer stale-token"),
        "application/octet-stream",
    )
    .await;
    assert_eq!(stale.status.as_u16(), 200, "{}", stale.text());
    assert_eq!(auth_source(&stale), ("session".into(), "1".into()));
}

#[tokio::test]
async fn the_proxy_is_rate_limited_per_client_address() {
    let app = TestApp::spawn().await;
    let anon = app.anonymous();
    let mut tasks = Vec::new();
    for _ in 0..12 {
        let mut agent = anon.clone();
        tasks.push(tokio::spawn(async move {
            let mut statuses = Vec::new();
            for _ in 0..100 {
                let response = agent
                    .get("/api/mail/jmap/jmap/session")
                    .await
                    .expect("request");
                statuses.push(response.status.as_u16());
            }
            statuses
        }));
    }
    let mut statuses = Vec::new();
    for task in tasks {
        statuses.extend(task.await.expect("task"));
    }
    assert_eq!(
        statuses.iter().filter(|s| **s == 401).count(),
        1200,
        "1200 requests per minute pass the limiter"
    );

    let mut same_address = anon.clone();
    let limited = ok(same_address.get("/api/mail/jmap/.well-known/jmap").await);
    let body = ok(limited.value());
    assert_eq!(limited.status.as_u16(), 429, "{body}");
    assert_eq!(body["error"], json!("Too many requests"));
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|m| m.starts_with("Rate limit exceeded. Try again in ")),
        "{body}"
    );
    let mut other_address = app.anonymous();
    let response = ok(other_address.get("/api/mail/jmap/jmap/session").await);
    assert_eq!(
        response.status.as_u16(),
        401,
        "the limit is per client address"
    );
}

#[tokio::test]
async fn the_mail_server_reachability_probe_reports_ok() {
    let app = TestApp::spawn().await;
    let response = ok(app.anonymous().get("/api/health/mail-jmap").await);
    assert_eq!(response.status.as_u16(), 200, "{}", response.text());
    assert_eq!(ok(response.value()), json!({"status": "ok"}));
}

#[tokio::test]
async fn the_mail_health_route_uses_the_private_gate_without_the_public_edge() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let upstream = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = upstream.local_addr().unwrap();
    let base = format!("http://stalwart-gate.solace.internal:{}", address.port());
    let gate_key = "solace-test-private-gate";
    let upstream_task = tokio::spawn(async move {
        let (mut stream, _) = upstream.accept().await.unwrap();
        let mut request = Vec::new();
        while !request.windows(4).any(|window| window == b"\r\n\r\n") {
            let mut buffer = [0; 1024];
            let size = stream.read(&mut buffer).await.unwrap();
            assert!(size > 0 && request.len() < 8192);
            request.extend_from_slice(&buffer[..size]);
        }
        let request = String::from_utf8(request).unwrap().to_ascii_lowercase();
        let allowed = request.starts_with("get /jmap/session ")
            && request.contains(&format!("\r\nx-solace-gate: {gate_key}\r\n"));
        let status = if allowed { "200 OK" } else { "404 Not Found" };
        stream
            .write_all(
                format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}")
                    .as_bytes(),
            )
            .await
            .unwrap();
    });
    let config = solace_server::config::Config::from_lookup(|name| match name {
        "DATABASE_URL" => Some("postgresql://test:test@localhost/solace_test_unused".into()),
        "STALWART_BASE_URL" => Some(base.clone()),
        "STALWART_GATE_KEY" => Some(gate_key.into()),
        "BACKEND_URL" | "FRONTEND_URL" => Some("http://localhost".into()),
        "STALWART_DEFAULT_DOMAIN" => Some("solace.test".into()),
        "EMAIL_FROM" => Some("noreply@solace.test".into()),
        _ => None,
    })
    .unwrap();
    let mut state = solace_server::state::AppState::new(config, Default::default()).unwrap();
    state.http_no_redirect = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .resolve("stalwart-gate.solace.internal", address)
        .build()
        .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let api = listener.local_addr().unwrap();
    let server = tokio::spawn(solace_server::serve(
        listener,
        state,
        std::future::pending(),
    ));
    let response = reqwest::get(format!("http://{api}/api/health/mail-jmap"))
        .await
        .unwrap();
    let status = response.status();
    assert_eq!(
        response.headers()[reqwest::header::CACHE_CONTROL],
        "no-store"
    );
    let duration = response.headers()["server-timing"]
        .to_str()
        .unwrap()
        .strip_prefix("stalwart-jmap;dur=")
        .unwrap()
        .parse::<f64>()
        .unwrap();
    assert!(duration.is_finite() && duration >= 0.0, "{duration}");
    let body: Value = response.json().await.unwrap();
    server.abort();
    upstream_task.await.unwrap();
    assert_eq!(status.as_u16(), 200, "{body}");
    assert_eq!(body, json!({"status": "ok"}));
}
