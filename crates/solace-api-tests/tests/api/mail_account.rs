//! `/api/mail/account*`, `/api/mail/config`, `/api/mail/keys/:email` and `/api/mail/oauth/access-token`: provisioning, vault backups, the key directory and mail tokens.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pgp::composed::{
    ArmorOptions, Deserializable, KeyType, Message, SecretKeyParamsBuilder, SignedPublicKey,
    SignedSecretKey,
};
use pgp::packet::{
    KeyFlags, SecretKey, Signature, SignatureConfig, SignatureType, Subpacket, SubpacketData,
    UserId,
};
use pgp::ser::Serialize;
use pgp::types::{
    Duration, KeyDetails, KeyVersion, PacketHeaderVersion, Password, SigningKey, Tag, Timestamp,
};
use reqwest::Method;
use serde_json::{Value, json};
use solace_api_tests::client::ApiResponse;
use solace_api_tests::seed::{current_mail_key, fake_envelope};
use solace_api_tests::webauthn::SoftPasskey;
use solace_api_types::mail::{
    MailAccessToken, MailAccountStatus, MailBootstrapRequest, MailConfig, MailDirectoryKey,
    MailKeyRotationRequest, MailSignup, MailVaultBackup, MailVaultBackupRequest,
    MailVaultKdfParams,
};

use crate::helpers::{
    TestApp, TestUser, count, expect_field_error, expect_invalid, expect_unauthorized,
    expect_unknown_field, hex, json_body, ok,
};
use crate::mail_support::{
    JMAP_MAIL, Mailbox, access_token, bootstrap, bootstrap_request, bridge_secret, kdf_params,
    mailbox, method, owned_bootstrap_request, pgp_key, provision, row_json, set_bridge_password,
    stalwart_account, unique_subject,
};

const ENTRY_COUNT: &str = "SELECT count(*) FROM mail_directory_entry WHERE user_id = $1";

#[tokio::test]
async fn anonymous_callers_are_refused() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    expect_unauthorized(&ok(anon.get("/api/mail/account").await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/mail/account/bootstrap",
            json_body(&bootstrap_request(0)),
        )
        .await));
    expect_unauthorized(&ok(anon.get("/api/mail/account/vault-backup").await));
    let update = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "dmF1bHQ=".into(),
        kdf: "argon2id".into(),
        kdf_params: kdf_params(),
        wrapped_secret: None,
        wrap_algorithm: None,
        expected_encrypted_vault_b64: None,
    };
    expect_unauthorized(&ok(anon
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await));
    expect_unauthorized(&ok(anon.get("/api/mail/oauth/access-token").await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/mail/account/key-rotation",
            json_body(&rotation_request("anonymous@solace.test", 0, "dmF1bHQ=")),
        )
        .await));

    // The guard answers before a malformed body is validated.
    expect_unauthorized(&ok(anon
        .put("/api/mail/account/vault-backup", json!({}))
        .await));
}

#[tokio::test]
async fn an_invited_account_is_approved_but_not_provisioned() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;

    let status: MailAccountStatus = ok(user
        .get("/api/mail/account")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        status,
        MailAccountStatus {
            email: user.email.clone(),
            display_name: Some(user.name.clone()),
            provisioned: false,
            mailbox_approved: true,
            fingerprint: None,
        }
    );

    ok(user
        .get("/api/mail/account/vault-backup")
        .await
        .expect_error(
            404,
            "Not Found",
            "No encrypted vault backup was found for this mailbox.",
        ));
    let update = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "dmF1bHQ=".into(),
        kdf: "argon2id".into(),
        kdf_params: kdf_params(),
        wrapped_secret: None,
        wrap_algorithm: None,
        expected_encrypted_vault_b64: None,
    };
    ok(user
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await
        .expect_error(
            404,
            "Not Found",
            "No encrypted vault backup was stored for that mailbox.",
        ));
    let token = ok(user.get("/api/mail/oauth/access-token").await.expect_error(
        400,
        "mail_token_error",
        "This Solace account does not have a provisioned mailbox yet.",
    ));
    assert!(token.get("requestId").is_none(), "{token}");
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

#[tokio::test]
async fn bootstrap_provisions_an_encrypted_mailbox_linked_to_the_user() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut request = owned_bootstrap_request(&bootstrap_request(0), &user.email);
    let fingerprint = request.fingerprint.clone();
    // Clients may send the fingerprint grouped and lowercased.
    request.fingerprint = fingerprint
        .to_lowercase()
        .as_bytes()
        .chunks(4)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join(" ");

    let signup = provision(&app, &mut user, &request).await;
    let account_id = signup.stalwart_account_id.0.clone();
    assert_eq!(signup.email, user.email);
    assert_eq!(signup.display_name.as_deref(), Some(user.name.as_str()));
    assert_eq!(
        signup.fingerprint, fingerprint,
        "normalized to the key's own"
    );
    assert!(signup.encryption_at_rest_enabled);
    assert!(!account_id.is_empty() && !signup.stalwart_public_key_id.is_empty());

    let (local_part, domain) = user.email.split_once('@').expect("email");
    let entry = row_json(
        &app.db,
        "SELECT to_jsonb(e) - 'id' - 'created_at' - 'updated_at' FROM mail_directory_entry e WHERE user_id = $1",
        &user.id,
    )
    .await;
    assert_eq!(
        entry,
        json!({
            "email": user.email,
            "local_part": local_part,
            "domain": domain,
            "display_name": user.name,
            "stalwart_account_id": account_id,
            "stalwart_domain_id": entry["stalwart_domain_id"],
            "stalwart_public_key_id": signup.stalwart_public_key_id,
            "public_key_armored": request.public_key_armored.trim(),
            "public_key_fingerprint": fingerprint,
            "key_algorithm": "openpgp-mldsa65-ed25519-mlkem768-x25519",
            "source": "internal",
            "trust": "verified",
            "key_created_at": "2026-11-30T12:00:00",
            "user_id": user.id,
        })
    );
    assert!(entry["stalwart_domain_id"].is_string());
    let vault = row_json(
        &app.db,
        "SELECT to_jsonb(v) - 'id' - 'directory_entry_id' - 'created_at' - 'updated_at' FROM mail_vault_backup v \
         JOIN mail_directory_entry e ON e.id = v.directory_entry_id WHERE e.user_id = $1",
        &user.id,
    )
    .await;
    assert_eq!(
        vault,
        json!({
            "vault_version": 3,
            "encrypted_vault_b64": request.encrypted_vault_b64,
            "kdf": "argon2id",
            "kdf_salt_b64": request.kdf_params.salt_b64,
            "kdf_memory_kib": 65_536,
            "kdf_iterations": 3,
            "kdf_parallelism": 1,
            "wrapped_secret": request.wrapped_secret,
            "wrap_algorithm": "e2ee-account-key-v2",
        })
    );

    let remote = stalwart_account(&app, &account_id)
        .await
        .expect("Stalwart account");
    assert_eq!(remote["name"], json!(local_part));
    assert_eq!(remote["emailAddress"], json!(user.email));
    assert_eq!(
        remote["encryptionAtRest"],
        json!({"@type": "Enabled", "headerProtection":"none", "publicKey": signup.stalwart_public_key_id, "encryptOnAppend": false, "allowSpamTraining": false}),
        "delivered mail is encrypted to the user's key"
    );

    let status: MailAccountStatus = ok(user.get("/api/mail/account").await.dto());
    assert!(status.provisioned && status.mailbox_approved);

    let key: MailDirectoryKey = ok(app
        .anonymous()
        .get(&format!("/api/mail/keys/{}", user.email.to_uppercase()))
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(
        key,
        MailDirectoryKey {
            email: user.email.clone(),
            public_key_armored: request.public_key_armored.trim().to_owned(),
            fingerprint: fingerprint.clone(),
            source: "internal".into(),
            trust: "verified".into(),
        }
    );

    let another_request = owned_bootstrap_request(&bootstrap_request(1), &user.email);
    let again = ok(user
        .post("/api/mail/account/bootstrap", json_body(&another_request))
        .await
        .expect_error(
            400,
            "Validation Error",
            "A mailbox has already been provisioned for this account.",
        ));
    assert_eq!(again["details"], json!({"field": "email"}));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 1);
}

#[tokio::test]
async fn provisioning_keeps_owner_markers_out_of_sending_identities() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account_id = owner.account_id().to_owned();
    let reply = owner
        .jmap(json!([["Identity/get", {"accountId": account_id}, "i"]]))
        .await;
    let identities = super::mail_support::method(&reply, "i")["list"]
        .as_array()
        .expect("sending identities");
    let identity = identities
        .iter()
        .find(|identity| identity["email"] == json!(owner.user.email))
        .expect("primary identity");
    assert_eq!(identity["name"], json!(owner.user.name));
    assert!(identities.iter().all(|identity| {
        !identity["name"]
            .as_str()
            .unwrap_or_default()
            .contains(&owner.user.id)
    }));
}

#[tokio::test]
async fn sender_identity_names_are_safe_without_rejecting_existing_profile_names() {
    let app = TestApp::spawn().await;
    for (name, expected) in [
        (
            "  Alice\r\nExample\u{7f}\tFrom: name  ".to_owned(),
            Some("Alice Example From: name".to_owned()),
        ),
        ("a".repeat(300), Some("a".repeat(254))),
        ("🚀".repeat(100), Some("🚀".repeat(63))),
        ("\r\n\u{7f}\t".to_owned(), None),
    ] {
        let mut user = app.user().await;
        ok(user
            .post("/api/auth/update-user", json!({"name":name}))
            .await
            .expect_status(200));
        let signup = provision(&app, &mut user, &bootstrap_request(0)).await;
        let account_id = signup.stalwart_account_id.0.clone();
        let mut owner = super::mail_support::Mailbox { user, signup };
        let reply = owner
            .jmap(json!([["Identity/get", {"accountId":account_id}, "i"]]))
            .await;
        let identity = super::mail_support::method(&reply, "i")["list"]
            .as_array()
            .expect("identities")
            .iter()
            .find(|identity| identity["email"] == json!(owner.user.email))
            .expect("primary identity");
        assert_eq!(
            identity["name"],
            json!(expected.unwrap_or(owner.user.email.clone()))
        );
    }
}

#[tokio::test]
async fn principal_metadata_does_not_expose_another_mailboxs_owner_marker() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let other = mailbox(&app).await;
    let account_id = owner.account_id().to_owned();
    let calls = json!([
        ["Principal/get", {"accountId":account_id,"ids":null}, "own"],
        ["Principal/get", {"accountId":account_id,"ids":[other.account_id()]}, "foreign"],
        ["Principal/query", {"accountId":account_id}, "query"]
    ]);
    let using = [
        "urn:ietf:params:jmap:core",
        "urn:ietf:params:jmap:principals",
    ];
    for direct in [true, false] {
        let envelope: Value = if direct {
            let mut request = reqwest::Client::new()
                .post(format!("{}/jmap/", app.env.stalwart_url))
                .basic_auth(
                    &owner.user.email,
                    Some(bridge_secret(
                        &app.env.mail_bridge_hmac_key,
                        &owner.user.id,
                        &owner.user.email,
                    )),
                );
            if let Some(key) = &app.env.stalwart_gate_key {
                request = request.header("X-Solace-Gate", key);
            }
            request
                .json(&json!({"using":using,"methodCalls":calls}))
                .send()
                .await
                .expect("direct principal request")
                .json()
                .await
                .expect("principal envelope")
        } else {
            ok(owner
                .user
                .post(
                    "/api/mail/jmap/jmap/",
                    json!({"using":using,"methodCalls":calls}),
                )
                .await
                .expect_status(200)
                .and_then(|reply| reply.value()))
        };
        let own = super::mail_support::method(&envelope, "own");
        assert_eq!(own["list"].as_array().expect("own principal").len(), 1);
        let foreign = super::mail_support::method(&envelope, "foreign");
        assert_eq!(foreign["list"], json!([]));
        assert_eq!(foreign["notFound"], json!([other.account_id()]));
        assert_eq!(
            super::mail_support::method(&envelope, "query")["type"],
            "forbidden"
        );
    }
    let global = app
        .stalwart_admin(
            &solace_api_tests::stalwart::REGISTRY,
            json!([["x:Sharing/get",{"ids":["singleton"]},"s"]]),
        )
        .await;
    assert_eq!(
        super::mail_support::method(&global, "s")["list"][0]["allowDirectoryQueries"],
        false
    );
}

#[tokio::test]
async fn bootstrap_requires_a_vault_secret_sealed_to_the_account_key() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut missing = json_body(&bootstrap_request(0));
    missing
        .as_object_mut()
        .expect("body")
        .remove("wrappedSecret");
    let mut null = json_body(&bootstrap_request(0));
    null["wrappedSecret"] = Value::Null;
    for (body, message) in [
        (missing, "Required"),
        (null, "Expected string, received null"),
    ] {
        let response = user.post("/api/mail/account/bootstrap", body).await;
        expect_invalid(&response, message, "wrappedSecret");
    }
    let mut blank = bootstrap_request(0);
    blank.wrapped_secret = "   ".into();
    let error = ok(user
        .post("/api/mail/account/bootstrap", json_body(&blank))
        .await
        .expect_error(
            400,
            "Validation Error",
            "A vault secret sealed to your account key is required.",
        ));
    assert_eq!(error["details"], json!({"field": "wrappedSecret"}));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}
#[tokio::test]
async fn unapproved_accounts_cannot_bootstrap() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    sqlx::query("UPDATE \"user\" SET mailbox_approved_at = NULL WHERE id = $1")
        .bind(&user.id)
        .execute(&app.db)
        .await
        .expect("revoke approval");

    let status: MailAccountStatus = ok(user.get("/api/mail/account").await.dto());
    assert!(!status.mailbox_approved && !status.provisioned);

    let mut request = bootstrap_request(0);
    request.wrapped_secret = "   ".into();
    let error = ok(user
        .post("/api/mail/account/bootstrap", json_body(&request))
        .await
        .expect_error(
            403,
            "Forbidden",
            "This account is not approved for a mailbox yet.",
        ));
    assert!(error["requestId"].is_string(), "approval is checked first");
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

#[tokio::test]
async fn bootstrap_rejects_invalid_bodies_with_the_zod_message() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let base = json_body(&bootstrap_request(0));
    let with = |patch: Value| {
        let mut body = base.clone();
        for (key, value) in patch.as_object().expect("patch").clone() {
            if key == "kdfParams" {
                for (inner, value) in value.as_object().expect("kdf patch").clone() {
                    body["kdfParams"][inner] = value;
                }
            } else {
                body[key] = value;
            }
        }
        body
    };
    let mut missing = base.clone();
    missing
        .as_object_mut()
        .expect("body")
        .remove("publicKeyArmored");
    let cases = [
        (missing, "Required", "publicKeyArmored"),
        (
            with(json!({"fingerprint": "ABCDEF"})),
            "String must contain at least 16 character(s)",
            "fingerprint",
        ),
        (
            with(json!({"vaultVersion": 11})),
            "Number must be less than or equal to 3",
            "vaultVersion",
        ),
        (
            with(json!({"vaultVersion": 1.5})),
            "Expected integer, received float",
            "vaultVersion",
        ),
        (
            with(json!({"encryptedVaultB64": ""})),
            "String must contain at least 1 character(s)",
            "encryptedVaultB64",
        ),
        (
            with(json!({"kdfParams": {"memoryKiB": 4096}})),
            "Number must be greater than or equal to 8192",
            "kdfParams.memoryKiB",
        ),
        (
            with(json!({"kdfParams": {"iterations": 5}})),
            "Number must be less than or equal to 4",
            "kdfParams.iterations",
        ),
        (
            with(json!({"kdfParams": {"parallelism": 0}})),
            "Number must be greater than or equal to 1",
            "kdfParams.parallelism",
        ),
        (
            with(json!({"kdfParams": {"pepper": "x"}})),
            "Unrecognized key(s) in object: 'pepper'",
            "kdfParams",
        ),
        (
            with(json!({"wrappedSecret": ""})),
            "String must contain at least 1 character(s)",
            "wrappedSecret",
        ),
        (
            with(json!({"wrapAlgorithm": 7})),
            "Expected string, received number",
            "wrapAlgorithm",
        ),
        (
            with(json!({"algorithm": "x".repeat(33)})),
            "String must contain at most 32 character(s)",
            "algorithm",
        ),
    ];
    for (body, message, path) in cases {
        let error = user
            .post("/api/mail/account/bootstrap", body)
            .await
            .expect_error(400, "Validation Error", message)
            .unwrap_or_else(|e| panic!("{path}: {e}"));
        assert_eq!(
            error["details"]["issues"][0]["path"],
            json!(path),
            "{error}"
        );
    }
    for forged in ["userId", "email", "displayName"] {
        let response = user
            .post(
                "/api/mail/account/bootstrap",
                with(json!({forged: "someone-else@solace.test"})),
            )
            .await;
        expect_unknown_field(&response, forged);
    }
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

#[tokio::test]
async fn bootstrap_service_rules_reject_unusable_keys_and_vaults() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    upgrade_account_key(&app, &user.id).await;
    let other_key = owned_bootstrap_request(&bootstrap_request(1), &user.email).public_key_armored;
    type Change = fn(&mut MailBootstrapRequest, &str);
    let cases: [(Change, &str, &str); 8] = [
        (
            |r, _| r.kdf = "scrypt".into(),
            "Mail vault backups must use Argon2id.",
            "kdf",
        ),
        (
            |r, _| r.algorithm = "rsa".into(),
            "Only OpenPGP mailbox keys are supported by this demo.",
            "algorithm",
        ),
        (
            |r, _| r.created_at = "last tuesday".into(),
            "Key creation time must be a valid ISO date.",
            "createdAt",
        ),
        (
            |r, _| r.public_key_armored = "   ".into(),
            "Mailbox setup requires the current post-quantum signing and encryption profile.",
            "publicKeyArmored",
        ),
        (
            |r, _| r.encrypted_vault_b64 = "  ".into(),
            "An encrypted vault backup is required.",
            "encryptedVaultB64",
        ),
        (
            |r, _| r.kdf_params.salt_b64 = " ".into(),
            "Vault salt is required.",
            "kdfParams.saltB64",
        ),
        (
            |r, _| r.public_key_armored = "not an OpenPGP key".into(),
            "Mailbox setup requires the current post-quantum signing and encryption profile.",
            "publicKeyArmored",
        ),
        (
            |r, other| r.public_key_armored = other.to_owned(),
            "The submitted public-key fingerprint does not match the uploaded key.",
            "fingerprint",
        ),
    ];
    for (change, message, field) in cases {
        let mut request = owned_bootstrap_request(&bootstrap_request(0), &user.email);
        change(&mut request, &other_key);
        let error = user
            .post("/api/mail/account/bootstrap", json_body(&request))
            .await
            .expect_error(400, "Validation Error", message)
            .unwrap_or_else(|e| panic!("{field}: {e}"));
        assert_eq!(error["details"], json!({"field": field}), "{message}");
    }
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

#[tokio::test]
async fn an_active_mailbox_without_a_vault_refuses_key_replacement() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    sqlx::query("DELETE FROM mail_vault_backup WHERE directory_entry_id = (SELECT id FROM mail_directory_entry WHERE user_id = $1)")
        .bind(&owner.user.id).execute(&app.db).await.expect("drop vault");
    let before = stalwart_account(&app, owner.account_id())
        .await
        .expect("account");
    ok(bootstrap(&mut owner.user, &bootstrap_request(2))
        .await
        .expect_error(409, "Conflict", "This mailbox needs operator recovery before its vault can be replaced. Contact support."));
    let after = stalwart_account(&app, owner.account_id())
        .await
        .expect("account preserved");
    assert_eq!(before["encryptionAtRest"], after["encryptionAtRest"]);
    let fingerprint: String = sqlx::query_scalar(
        "SELECT public_key_fingerprint FROM mail_directory_entry WHERE user_id = $1",
    )
    .bind(&owner.user.id)
    .fetch_one(&app.db)
    .await
    .expect("entry");
    assert_eq!(
        fingerprint, owner.signup.fingerprint,
        "missing vault cannot authorize key rotation"
    );
}

#[tokio::test]
async fn repairing_an_entry_without_an_account_id_stores_the_new_account() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let (local_part, domain) = user.email.split_once('@').expect("email");
    // A run that failed before the repair leaves its empty id behind, which the unique index would refuse.
    sqlx::query("DELETE FROM mail_directory_entry WHERE stalwart_account_id = ''")
        .execute(&app.db)
        .await
        .expect("clear empty ids");
    sqlx::query(
        "INSERT INTO mail_directory_entry (id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, \
         public_key_armored, public_key_fingerprint, created_at, updated_at, user_id) \
         VALUES ($1, $2, $3, $4, '', '', 'old-key', 'OLD', now(), now(), $5)",
    )
    .bind(format!("entry-{}", hex(8)))
    .bind(&user.email)
    .bind(local_part)
    .bind(domain)
    .bind(&user.id)
    .execute(&app.db)
    .await
    .expect("entry without an account");

    let signup: MailSignup = ok(bootstrap(&mut user, &bootstrap_request(3))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let account_id = signup.stalwart_account_id.0;
    assert!(
        stalwart_account(&app, &account_id).await.is_some(),
        "the repair created a Stalwart account"
    );
    let stored: String = sqlx::query_scalar(
        "SELECT stalwart_account_id FROM mail_directory_entry WHERE user_id = $1",
    )
    .bind(&user.id)
    .fetch_one(&app.db)
    .await
    .expect("entry");
    assert_eq!(stored, account_id);
}

#[tokio::test]
async fn vault_backups_round_trip_and_keep_the_seal_unless_replaced() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let stored: MailVaultBackup = ok(owner
        .user
        .get("/api/mail/account/vault-backup")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(stored.email, owner.user.email);
    assert_eq!(stored.vault_version, 3);
    let seal = stored.wrapped_secret.clone();

    let mut update = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "  bmV3IHZhdWx0  ".into(),
        kdf: " ARGON2ID ".into(),
        kdf_params: kdf_params(),
        wrapped_secret: None,
        wrap_algorithm: None,
        expected_encrypted_vault_b64: Some(stored.encrypted_vault_b64.clone()),
    };
    update.kdf_params.salt_b64 = format!(" {} ", update.kdf_params.salt_b64);
    let updated: MailVaultBackup = ok(owner
        .user
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        updated,
        MailVaultBackup {
            email: owner.user.email.clone(),
            vault_version: 3,
            encrypted_vault_b64: "bmV3IHZhdWx0".into(),
            kdf: "argon2id".into(),
            kdf_params: MailVaultKdfParams {
                salt_b64: update.kdf_params.salt_b64.trim().to_owned(),
                ..update.kdf_params.clone()
            },
            wrapped_secret: seal.clone(),
            wrap_algorithm: Some("e2ee-account-key-v2".into()),
        },
        "an omitted seal is kept"
    );
    update.expected_encrypted_vault_b64 = Some(updated.encrypted_vault_b64.clone());

    let mut nulled = json_body(&update);
    nulled["wrappedSecret"] = Value::Null;
    expect_invalid(
        &owner
            .user
            .put("/api/mail/account/vault-backup", nulled)
            .await,
        "Expected string, received null",
        "wrappedSecret",
    );
    update.wrapped_secret = Some("   ".into());
    update.wrap_algorithm = Some(None);
    let kept: MailVaultBackup = ok(owner
        .user
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await
        .dto());
    assert_eq!(
        (kept.wrapped_secret.as_str(), kept.wrap_algorithm.as_deref()),
        (seal.as_str(), Some("e2ee-account-key-v2")),
        "a blank seal or null algorithm never unseals a vault"
    );

    let new_seal = fake_envelope();
    update.wrapped_secret = Some(new_seal.clone());
    update.wrap_algorithm = Some(Some("e2ee-account-key-v2".into()));
    let resealed: MailVaultBackup = ok(owner
        .user
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await
        .dto());
    assert_eq!(resealed.wrapped_secret, new_seal);
    let row: (i32, String, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT v.vault_version, v.kdf, v.wrapped_secret, v.wrap_algorithm FROM mail_vault_backup v \
         JOIN mail_directory_entry e ON e.id = v.directory_entry_id WHERE e.user_id = $1",
    )
    .bind(&owner.user.id)
    .fetch_one(&app.db)
    .await
    .expect("vault row");
    assert_eq!(
        row,
        (
            3,
            "argon2id".into(),
            Some(new_seal),
            Some("e2ee-account-key-v2".into())
        )
    );

    let mut bad = json_body(&update);
    bad["kdf"] = json!("pbkdf2");
    let error = ok(owner
        .user
        .put("/api/mail/account/vault-backup", bad)
        .await
        .expect_error(
            400,
            "Validation Error",
            "Mail vault backups must use Argon2id.",
        ));
    assert_eq!(error["details"], json!({"field": "kdf"}));
    let mut forged = json_body(&update);
    forged["userId"] = json!("someone-else");
    expect_unknown_field(
        &owner
            .user
            .put("/api/mail/account/vault-backup", forged)
            .await,
        "userId",
    );
    let mut forged = json_body(&update);
    forged["email"] = json!("someone-else@solace.test");
    expect_unknown_field(
        &owner
            .user
            .put("/api/mail/account/vault-backup", forged)
            .await,
        "email",
    );
}

#[tokio::test]
async fn a_vault_backup_without_any_seal_is_never_written() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    // A mailbox whose vault row is gone has no stored seal to keep.
    sqlx::query(
        "DELETE FROM mail_vault_backup v USING mail_directory_entry e \
         WHERE e.id = v.directory_entry_id AND e.user_id = $1",
    )
    .bind(&owner.user.id)
    .execute(&app.db)
    .await
    .expect("drop vault");
    let vaults = "SELECT count(*) FROM mail_vault_backup v JOIN mail_directory_entry e ON e.id = v.directory_entry_id WHERE e.user_id = $1";
    let mut update = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "dmF1bHQ=".into(),
        kdf: "argon2id".into(),
        kdf_params: kdf_params(),
        wrapped_secret: None,
        wrap_algorithm: None,
        expected_encrypted_vault_b64: None,
    };
    for seal in [None, Some("   ".to_owned())] {
        update.wrapped_secret = seal;
        let error = ok(owner
            .user
            .put("/api/mail/account/vault-backup", json_body(&update))
            .await
            .expect_error(
                400,
                "Validation Error",
                "A vault secret sealed to your account key is required.",
            ));
        assert_eq!(error["details"], json!({"field": "wrappedSecret"}));
    }
    assert_eq!(count(&app.db, vaults, &owner.user.id).await, 0);

    let seal = fake_envelope();
    update.wrapped_secret = Some(seal.clone());
    update.wrap_algorithm = Some(Some("e2ee-account-key-v2".into()));
    let stored: MailVaultBackup = ok(owner
        .user
        .put("/api/mail/account/vault-backup", json_body(&update))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(stored.wrapped_secret, seal);
    assert_eq!(count(&app.db, vaults, &owner.user.id).await, 1);
}

#[tokio::test]
async fn mailboxes_resolve_by_owner_and_never_attach_to_another_account() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let mut other = app.user().await;
    upgrade_account_key(&app, &other.id).await;

    let other_status: MailAccountStatus = ok(other.get("/api/mail/account").await.dto());
    assert!(
        !other_status.provisioned,
        "another user's mailbox is not theirs"
    );
    ok(other
        .get("/api/mail/account/vault-backup")
        .await
        .expect_status(404));

    // An unlinked directory entry carrying the user's address is attached on the next read.
    sqlx::query("UPDATE mail_directory_entry SET user_id = NULL WHERE user_id = $1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("unlink");
    let status: MailAccountStatus = ok(owner.user.get("/api/mail/account").await.dto());
    assert!(status.provisioned);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM mail_directory_entry WHERE stalwart_account_id = $1 AND user_id IS NOT NULL",
            owner.account_id()
        )
        .await,
        1
    );
    assert_eq!(count(&app.db, ENTRY_COUNT, &owner.user.id).await, 1);

    // The owner's entry now claims the other user's address.
    let (local_part, _) = other.email.split_once('@').expect("email");
    sqlx::query("UPDATE mail_directory_entry SET email = $2, local_part = $3 WHERE user_id = $1")
        .bind(&owner.user.id)
        .bind(&other.email)
        .bind(local_part)
        .execute(&app.db)
        .await
        .expect("rename entry");
    let linked_elsewhere = "That mailbox is already linked to another Solace account.";
    for response in [
        other.get("/api/mail/account").await,
        other.get("/api/mail/account/vault-backup").await,
        other
            .post(
                "/api/mail/account/bootstrap",
                json_body(&owned_bootstrap_request(
                    &bootstrap_request(3),
                    &other.email,
                )),
            )
            .await,
    ] {
        let error = ok(response.expect_error(400, "Validation Error", linked_elsewhere));
        assert_eq!(error["details"], json!({"field": "email"}));
    }
    ok(other
        .get("/api/mail/oauth/access-token")
        .await
        .expect_error(400, "mail_token_error", linked_elsewhere));
    assert_eq!(count(&app.db, ENTRY_COUNT, &other.id).await, 0);

    let status: MailAccountStatus = ok(owner.user.get("/api/mail/account").await.dto());
    assert_eq!(
        (status.email.as_str(), status.provisioned),
        (other.email.as_str(), true),
        "the owner still resolves the entry by user id"
    );
    let key: MailDirectoryKey = ok(app
        .anonymous()
        .get(&format!("/api/mail/keys/{}", owner.user.email))
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(
        key.email, other.email,
        "a login address without an entry falls back to its user's linked entry"
    );

    // The renamed entry no longer matches its bridge password; receipt polling would retry that failed login every 10 s.
    sqlx::query("DELETE FROM mail_directory_entry WHERE user_id = $1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("drop the renamed entry");
}

#[tokio::test]
async fn concurrent_backends_register_their_callbacks_and_mint_mail_tokens() {
    let mut backends = Vec::new();
    let mut users = Vec::new();
    for index in 0..8 {
        let backend_url = format!("https://backend-{}.solace.test", hex(8));
        let app = TestApp::spawn_with_config(|config| config.backend_url = backend_url).await;
        let mut user = app.user().await;
        let signup: MailSignup = ok(bootstrap(&mut user, &bootstrap_request(index))
            .await
            .expect_status(200)
            .and_then(|response| response.dto()));
        set_bridge_password(&app, &signup.stalwart_account_id.0, &user.id, &user.email).await;
        users.push(user);
        backends.push(app);
    }
    let mut mints = tokio::task::JoinSet::new();
    for mut user in users {
        mints.spawn(async move { user.get("/api/mail/oauth/access-token").await });
    }
    for response in mints.join_all().await {
        let token: MailAccessToken = ok(response
            .expect_status(200)
            .and_then(|response| response.dto()));
        assert!(!token.access_token.is_empty());
    }
}

#[tokio::test]
async fn provisioning_bursts_apply_backpressure_and_retry_before_first_token_mints() {
    let app = TestApp::spawn().await;
    let mut users = Vec::new();
    for _ in 0..48 {
        let user = app.user().await;
        upgrade_account_key(&app, &user.id).await;
        users.push(user);
    }
    let mut bootstraps = tokio::task::JoinSet::new();
    for (index, mut user) in users.into_iter().enumerate() {
        bootstraps.spawn(async move {
            let request = json_body(&owned_bootstrap_request(
                &bootstrap_request(index),
                &user.email,
            ));
            let response = user
                .post("/api/mail/account/bootstrap", request.clone())
                .await;
            (request, user, response)
        });
    }
    let mut completed = Vec::new();
    let mut deferred = Vec::new();
    for (request, user, response) in bootstraps.join_all().await {
        if response.status == reqwest::StatusCode::SERVICE_UNAVAILABLE {
            ok(response.expect_error(
                503,
                "Upstream Service Error",
                "Mailbox preparation is busy. Try again shortly.",
            ));
            assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
            deferred.push((request, user));
        } else {
            completed.push((user, ok(response.expect_status(200))));
        }
    }
    assert!(!completed.is_empty(), "the burst must make progress");
    for (request, mut user) in deferred {
        let response = ok(user
            .post("/api/mail/account/bootstrap", request)
            .await
            .expect_status(200));
        completed.push((user, response));
    }
    let mut provisioned = Vec::new();
    for (user, response) in completed {
        let signup: MailSignup = ok(response.dto());
        assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 1);
        set_bridge_password(&app, &signup.stalwart_account_id.0, &user.id, &user.email).await;
        provisioned.push(user);
    }
    assert_eq!(provisioned.len(), 48);
    let mut mints = tokio::task::JoinSet::new();
    for mut user in provisioned {
        mints.spawn(async move { user.get("/api/mail/oauth/access-token").await });
    }
    for response in mints.join_all().await {
        let token: MailAccessToken = ok(response.expect_status(200).and_then(|r| r.dto()));
        assert!(!token.access_token.is_empty());
    }
}

#[tokio::test]
async fn mail_tokens_are_stalwart_bearers_for_the_users_own_mailbox() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    // No preset bridge password: the first mint logs in, is refused, sets the derived password and retries.
    let signup: MailSignup = ok(bootstrap(&mut user, &bootstrap_request(3))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let account_id = signup.stalwart_account_id.0;
    let mut other = app.user().await;
    let other_signup: MailSignup = ok(bootstrap(&mut other, &bootstrap_request(4))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));

    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs();
    let token: MailAccessToken = access_token(&mut user).await;
    assert!(!token.access_token.is_empty());
    assert!(token.expires_in > 60, "{token:?}");
    assert!(
        token.expires_at + 5 >= before + token.expires_in
            && token.expires_at <= before + token.expires_in + 300,
        "{token:?}"
    );
    let again = access_token(&mut user).await;
    assert_eq!(again, token, "a valid token is reused, not reminted");

    // An https test Stalwart sits behind the backend gate, which these direct reads must pass too.
    let stalwart_session = || {
        let request = reqwest::Client::new().get(format!("{}/jmap/session", app.env.stalwart_url));
        match &app.env.stalwart_gate_key {
            Some(key) => request.header("X-Solace-Gate", key),
            None => request,
        }
    };
    let session: Value = stalwart_session()
        .bearer_auth(&token.access_token)
        .send()
        .await
        .expect("Stalwart session")
        .json()
        .await
        .expect("session JSON");
    assert_eq!(session["username"], json!(user.email));
    assert!(
        session["capabilities"]
            .get("urn:ietf:params:jmap:mail")
            .is_some(),
        "the owner OAuth bearer can access mail"
    );
    assert_eq!(
        session["accounts"]
            .as_object()
            .map(|a| a.keys().cloned().collect::<Vec<_>>()),
        Some(vec![account_id.clone()]),
        "the bearer opens only this mailbox"
    );

    let mut request = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .bearer_auth(&token.access_token);
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    let bootstrap: Value = request
        .try_clone()
        .expect("clone bootstrap request")
        .json(&json!({
            "using": ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission", "urn:stalwart:jmap"],
            "methodCalls": [
                ["x:AccountSettings/get", {"accountId": account_id, "ids": ["singleton"]}, "settings"],
                ["Mailbox/get", {"accountId": account_id}, "mailboxes"],
                ["Identity/get", {"accountId": account_id}, "identities"],
                ["x:Account/query", {}, "administration"],
                ["x:AccountSettings/get", {"accountId": other_signup.stalwart_account_id.0, "ids": ["singleton"]}, "foreignSettings"],
                ["x:AccountSettings/set", {"accountId": other_signup.stalwart_account_id.0, "update": {"singleton": {"locale": "en"}}}, "foreignUpdate"]
            ]
        }))
        .send()
        .await
        .expect("app mailbox bootstrap")
        .json()
        .await
        .expect("bootstrap JSON");
    let response = |id: &str| {
        bootstrap["methodResponses"]
            .as_array()
            .expect("method responses")
            .iter()
            .find(|row| row[2] == json!(id))
            .expect("matching method response")
    };
    for (id, method) in [
        ("settings", "x:AccountSettings/get"),
        ("mailboxes", "Mailbox/get"),
        ("identities", "Identity/get"),
    ] {
        assert_eq!(response(id)[0], json!(method), "{bootstrap}");
    }
    assert_eq!(
        response("settings")[1]["list"][0]["encryptionAtRest"]["@type"],
        "Enabled"
    );
    for (id, error) in [
        ("administration", "forbidden"),
        ("foreignSettings", "accountNotFound"),
        ("foreignUpdate", "accountNotFound"),
    ] {
        assert_eq!(response(id)[0], "error", "{bootstrap}");
        assert_eq!(response(id)[1]["type"], error, "{bootstrap}");
    }

    let mut encryption = response("settings")[1]["list"][0]["encryptionAtRest"].clone();
    encryption["encryptOnAppend"] = json!(false);
    let updated: Value = request
        .json(&json!({
            "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
            "methodCalls": [["x:AccountSettings/set", {
                "accountId": account_id,
                "update": {"singleton": {"encryptionAtRest": encryption}}
            }, "updateSettings"]]
        }))
        .send()
        .await
        .expect("owner encryption settings update")
        .json()
        .await
        .expect("settings update JSON");
    assert_eq!(updated["methodResponses"][0][0], "x:AccountSettings/set");
    assert!(
        updated["methodResponses"][0][1]["updated"]
            .get("singleton")
            .is_some(),
        "{updated}"
    );

    // The bridge password is the HMAC derivation the next backend must reproduce exactly.
    let secret = bridge_secret(&app.env.mail_bridge_hmac_key, &user.id, &user.email);
    let basic: Value = stalwart_session()
        .basic_auth(&user.email, Some(&secret))
        .send()
        .await
        .expect("Stalwart session")
        .json()
        .await
        .expect("session JSON");
    assert_eq!(basic["username"], json!(user.email), "{basic}");
}

/// The guard's step-up 403, which the access-token route answers.
fn expect_step_up_required(response: &solace_api_tests::client::ApiResponse) {
    let error = ok(response.expect_error(403, "Forbidden", "Passkey verification required."));
    assert_eq!(
        error["details"],
        json!({"code": "PASSKEY_STEP_UP_REQUIRED"})
    );
    assert!(error.get("requestId").is_none(), "{error}");
}

/// The proxy refuses a session that still needs step-up, like the access-token route, but still relays bearer tokens.
#[tokio::test]
async fn passkey_step_up_gates_the_mail_token_and_the_proxy_session() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let mut passkey = register_passkey(&app, &mut owner.user).await;

    let mut without_step_up = signed_in(&app, &owner.user).await;
    expect_step_up_required(&without_step_up.get("/api/mail/oauth/access-token").await);
    ok(without_step_up
        .get("/api/mail/account")
        .await
        .expect_status(403));

    expect_step_up_required(&without_step_up.get("/api/mail/jmap/.well-known/jmap").await);
    expect_step_up_required(&ok(without_step_up
        .agent
        .send(
            reqwest::Method::GET,
            "/api/mail/jmap/jmap/session",
            None,
            &[("authorization", "Bearer stale-token")],
        )
        .await));

    let mut stepped_up = app.anonymous();
    ok(solace_api_tests::seed::passkey_sign_in(&mut stepped_up, &mut passkey, &app.origin).await);
    let token: MailAccessToken = ok(stepped_up
        .get("/api/mail/oauth/access-token")
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert!(!token.access_token.is_empty());
    ok(stepped_up
        .get("/api/mail/jmap/.well-known/jmap")
        .await
        .and_then(|r| r.expect_status(200)));

    let relayed = ok(without_step_up
        .agent
        .send(
            reqwest::Method::GET,
            "/api/mail/jmap/jmap/session",
            None,
            &[("authorization", &format!("Bearer {}", token.access_token))],
        )
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.value()));
    assert_eq!(relayed["username"], json!(owner.user.email));
}

#[tokio::test]
async fn mail_config_is_public() {
    let app = TestApp::spawn().await;
    let config: MailConfig = ok(app
        .anonymous()
        .get("/api/mail/config")
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(config.default_domain, app.env.mail_domain);
    assert_eq!(
        config.discovery_base_url,
        format!("{}/api/mail/jmap", app.public_api_url)
    );
    assert!(config.signup_enabled);
    assert_eq!(
        config.oauth.mail_token_endpoint,
        format!("{}/api/mail/oauth/access-token", app.public_api_url)
    );
    let limits = config.server_limits.expect("Stalwart limits");
    assert!(limits.max_blob_upload_bytes.unwrap_or_default() > 0);
    let roles: Vec<_> = limits
        .default_folders
        .unwrap_or_default()
        .into_iter()
        .map(|folder| folder.role)
        .collect();
    for role in ["inbox", "drafts", "sent", "trash"] {
        assert!(roles.iter().any(|r| r == role), "{role} in {roles:?}");
    }
}

#[tokio::test]
async fn unknown_addresses_have_no_directory_key() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let missing = "No internal public key was found for that email.";
    for path in [
        format!(
            "/api/mail/keys/nobody-{}@{}",
            crate::helpers::hex(4),
            app.env.mail_domain
        ),
        "/api/mail/keys/not-an-address".to_owned(),
        format!("/api/mail/keys/{}", user.email),
    ] {
        ok(app
            .anonymous()
            .get(&path)
            .await
            .and_then(|r| r.expect_error(404, "Not Found", missing)));
        ok(user
            .get(&path)
            .await
            .expect_error(404, "Not Found", missing));
    }
    ok(user
        .get("/api/mail/keys/someone@example.com")
        .await
        .expect_error(404, "Not Found", missing));
}

#[tokio::test]
async fn signed_in_callers_cannot_disclose_an_uncommitted_stalwart_key() {
    let app = TestApp::spawn().await;
    let owner = mailbox(&app).await;
    let mut sender = app.user().await;
    sqlx::query("DELETE FROM mail_directory_entry WHERE user_id = $1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("drop entry");
    let path = format!("/api/mail/keys/{}", owner.user.email);
    let missing = "No internal public key was found for that email.";
    ok(app
        .anonymous()
        .get(&path)
        .await
        .and_then(|r| r.expect_error(404, "Not Found", missing)));
    ok(sender
        .get(&path)
        .await
        .expect_error(404, "Not Found", missing));
}

#[tokio::test]
async fn deleting_the_account_removes_the_mailbox_from_stalwart() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account_id = owner.account_id().to_owned();
    assert!(stalwart_account(&app, &account_id).await.is_some());

    ok(owner.user.delete("/api/account").await.expect_status(200));

    assert_eq!(count(&app.db, ENTRY_COUNT, &owner.user.id).await, 0);
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM mail_directory_entry WHERE stalwart_account_id = $1",
            &account_id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM mail_jmap_sync_state WHERE stalwart_account_id = $1",
            &account_id
        )
        .await,
        0
    );
    assert!(
        stalwart_account(&app, &account_id).await.is_none(),
        "the Stalwart account is destroyed"
    );

    let mut without_mailbox = app.user().await;
    ok(without_mailbox
        .delete("/api/account")
        .await
        .expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM \"user\" WHERE id = $1",
            &without_mailbox.id
        )
        .await,
        0,
        "an account without a mailbox deletes too"
    );
}

async fn register_passkey(app: &TestApp, user: &mut TestUser) -> SoftPasskey {
    let rp_id = url::Url::parse(&app.origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "localhost".into());
    let mut passkey = ok(SoftPasskey::new(&rp_id));
    let options = ok(user
        .get("/api/auth/passkey/generate-register-options")
        .await
        .expect_status(200)
        .and_then(|r| r.value()));
    let response = ok(passkey.register(&options, &app.origin));
    ok(user
        .post(
            "/api/auth/passkey/verify-registration",
            json!({"response": response, "name": "Suite passkey"}),
        )
        .await
        .expect_status(200));
    passkey
}

async fn signed_in(app: &TestApp, user: &TestUser) -> TestUser {
    let mut agent = app.anonymous();
    ok(agent
        .post(
            "/api/auth/sign-in/email",
            json!({"email": user.email, "password": user.password}),
        )
        .await
        .and_then(|r| r.expect_status(200)));
    TestUser {
        db: app.db.clone(),
        agent,
        id: user.id.clone(),
        email: user.email.clone(),
        password: user.password.clone(),
        name: user.name.clone(),
    }
}

#[tokio::test]
async fn the_provisioner_without_impersonation_cannot_read_an_owner_mailbox() {
    let app = TestApp::spawn().await;
    let owner = mailbox(&app).await;
    let token = solace_api_tests::stalwart::provision_key(&app.env)
        .await
        .expect("provisioner key");
    let mut request = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .bearer_auth(token);
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    let response: Value = request.json(&json!({
        "using":["urn:ietf:params:jmap:core","urn:ietf:params:jmap:mail","urn:stalwart:jmap"],
        "methodCalls":[
            ["Email/get",{"accountId":owner.account_id(),"ids":[]},"mail"],
            ["x:PublicKey/get",{"accountId":owner.account_id()},"keys"],
            ["x:AccountSettings/get",{"accountId":owner.account_id(),"ids":["singleton"]},"settings"]
        ]
    })).send().await.expect("provisioner request").json().await.expect("JMAP");
    for row in response["methodResponses"].as_array().expect("responses") {
        assert_eq!(row[0], "error", "{response}");
        assert_eq!(row[1]["type"], "accountNotFound", "{response}");
    }
}

#[tokio::test]
async fn an_expired_public_key_never_activates_or_enters_the_directory() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut request = bootstrap_request(0);
    request.public_key_armored = include_str!("../../fixtures/pgp/expired.asc").into();
    request.fingerprint = "46C86D9A8658BF1FDBD6856967F2FF641D5DCB7D".into();
    ok(bootstrap(&mut user, &request).await.expect_status(400));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
    let accounts = app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/query",{"filter":{"name":user.email.split_once('@').expect("email").0}},"q"]])).await;
    assert_eq!(
        accounts["methodResponses"][0][1]["ids"],
        json!([]),
        "failed new account is cleaned up"
    );
}

async fn staged_account(app: &TestApp, user: &TestUser, marker: &str) -> String {
    let domain = app
        .stalwart_admin(
            &solace_api_tests::stalwart::REGISTRY,
            json!([["x:Domain/query",{"filter":{"name":app.env.mail_domain}},"q"]]),
        )
        .await;
    let domain_id = domain["methodResponses"][0][1]["ids"][0].clone();
    let created=app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/set",{"create":{"a":{
        "@type":"User","name":user.email.split_once('@').expect("email").0,"domainId":domain_id,"description":marker,
        "roles":{"@type":"User"},"permissions":{"@type":"Merge","enabledPermissions":{},"disabledPermissions":{"emailReceive":true}},
        "credentials":{"0":{"@type":"Password","secret":"solace-test-staged-original"}}
    }}},"s"]])).await;
    created["methodResponses"][0][1]["created"]["a"]["id"]
        .as_str()
        .expect("staged account")
        .to_owned()
}

#[tokio::test]
async fn staged_accounts_without_a_directory_are_deleted_with_their_owner() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let account_id = staged_account(
        &app,
        &user,
        &solace_server::integrations::stalwart::admin::managed_marker(&user.id),
    )
    .await;
    ok(user.delete("/api/account").await.expect_status(200));
    assert!(stalwart_account(&app, &account_id).await.is_none());
}

#[tokio::test]
async fn unknown_remote_accounts_are_not_adopted_or_mutated() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let account_id = staged_account(&app, &user, "Unattributed mailbox").await;
    ok(bootstrap(&mut user, &bootstrap_request(0))
        .await
        .expect_status(503));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
    let mut request = reqwest::Client::new()
        .get(format!("{}/jmap/session", app.env.stalwart_url))
        .basic_auth(&user.email, Some("solace-test-staged-original"));
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    assert!(
        request
            .send()
            .await
            .expect("original credential")
            .status()
            .is_success()
    );
    ok(user.delete("/api/account").await.expect_status(200));
    assert!(
        stalwart_account(&app, &account_id).await.is_some(),
        "unattributed remote account is preserved"
    );
    app.stalwart_admin(
        &solace_api_tests::stalwart::REGISTRY,
        json!([["x:Account/set",{"destroy":[account_id]},"d"]]),
    )
    .await;
}

#[tokio::test]
async fn committed_stages_activate_atomically_but_operator_quarantine_is_preserved() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/set",{"update":{owner.account_id():{"description":solace_server::integrations::stalwart::admin::managed_marker(&owner.user.id),"permissions":{"@type":"Merge","enabledPermissions":{},"disabledPermissions":{"emailReceive":true}}}}},"s"]])).await;
    ok(bootstrap(&mut owner.user, &bootstrap_request(2))
        .await
        .expect_status(400));
    let read=app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/get",{"ids":[owner.account_id()],"properties":["id","description","permissions","encryptionAtRest"]},"g"]])).await;
    let account = &read["methodResponses"][0][1]["list"][0];
    assert_ne!(
        account["permissions"]["disabledPermissions"]["emailReceive"],
        json!(true)
    );
    assert_eq!(
        account["encryptionAtRest"]["publicKey"],
        json!(owner.signup.stalwart_public_key_id)
    );
    assert_eq!(count(&app.db, ENTRY_COUNT, &owner.user.id).await, 1);
    assert_eq!(
        account["description"],
        json!(format!("Solace activated mailbox v1:{}", owner.user.id))
    );
    app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY, json!([["x:Account/set",{"update":{owner.account_id():{"permissions":{"@type":"Merge","enabledPermissions":{},"disabledPermissions":{"emailReceive":true}}}}},"quarantine"]])).await;
    ok(owner
        .user
        .get("/api/mail/oauth/access-token")
        .await
        .expect_status(200));
    ok(bootstrap(&mut owner.user, &bootstrap_request(2))
        .await
        .expect_status(400));
    let quarantined = stalwart_account(&app, owner.account_id())
        .await
        .expect("account survives");
    assert_eq!(
        quarantined["permissions"]["disabledPermissions"]["emailReceive"],
        json!(true)
    );
}

#[tokio::test]
async fn empty_uncommitted_stages_can_replace_abandoned_keys() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let marker = solace_server::integrations::stalwart::admin::managed_marker(&user.id);
    let account_id = staged_account(&app, &user, &marker).await;
    let original = bootstrap_request(0);
    let mut create = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .basic_auth(&user.email, Some("solace-test-staged-original"));
    if let Some(key) = &app.env.stalwart_gate_key {
        create = create.header("X-Solace-Gate", key);
    }
    let created:Value=create.json(&json!({"using":solace_api_tests::stalwart::REGISTRY,"methodCalls":[["x:PublicKey/set",{"accountId":account_id,"create":{"k":{"key":original.public_key_armored,"description":"Synthetic original"}}},"s"]]})).send().await.expect("owner key create").json().await.expect("created key");
    let key_id = created["methodResponses"][0][1]["created"]["k"]["id"]
        .as_str()
        .expect("key id");
    let mut enable = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .basic_auth(&user.email, Some("solace-test-staged-original"));
    if let Some(gate) = &app.env.stalwart_gate_key {
        enable = enable.header("X-Solace-Gate", gate);
    }
    let enabled: Value = enable.json(&json!({"using":solace_api_tests::stalwart::REGISTRY,"methodCalls":[["x:AccountSettings/set",{"accountId":account_id,"update":{"singleton":{"encryptionAtRest":{"@type":"Enabled","publicKey":key_id,"headerProtection":"none","encryptOnAppend":false,"allowSpamTraining":false}}}},"enabled"]]})).send().await.expect("enable abandoned key").json().await.expect("enabled response");
    assert!(
        enabled["methodResponses"][0][1]["updated"]
            .get("singleton")
            .is_some()
    );
    let replacement = bootstrap_request(1);
    let signup: MailSignup = ok(bootstrap(&mut user, &replacement)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_ne!(signup.stalwart_public_key_id, key_id);
    let secret = bridge_secret(&app.env.mail_bridge_hmac_key, &user.id, &user.email);
    let mut read = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .basic_auth(&user.email, Some(secret));
    if let Some(key) = &app.env.stalwart_gate_key {
        read = read.header("X-Solace-Gate", key);
    }
    let keys:Value=read.json(&json!({"using":solace_api_tests::stalwart::REGISTRY,"methodCalls":[["x:PublicKey/get",{"accountId":account_id,"ids":[key_id]},"g"]]})).send().await.expect("owner key read").json().await.expect("keys");
    assert_eq!(keys["methodResponses"][0][1]["list"], json!([]));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 1);
    assert_eq!(signup.fingerprint, replacement.fingerprint);
}

#[tokio::test]
async fn the_bare_management_role_cannot_grant_the_builtin_user_role() {
    let app = TestApp::spawn().await;
    let role_ids = app
        .stalwart_admin(
            &solace_api_tests::stalwart::REGISTRY,
            json!([["x:Role/query", {}, "q"]]),
        )
        .await;
    let roles = app
        .stalwart_admin(
            &solace_api_tests::stalwart::REGISTRY,
            json!([["x:Role/get",{"ids":role_ids["methodResponses"][0][1]["ids"]},"g"]]),
        )
        .await;
    let role_id = roles["methodResponses"][0][1]["list"]
        .as_array()
        .expect("roles")
        .iter()
        .find(|role| role["enabledPermissions"]["sysAccountCreate"] == json!(true))
        .expect("management role")["id"]
        .clone();
    let domain = app
        .stalwart_admin(
            &solace_api_tests::stalwart::REGISTRY,
            json!([["x:Domain/query",{"filter":{"name":app.env.mail_domain}},"q"]]),
        )
        .await;
    let domain_id = domain["methodResponses"][0][1]["ids"][0].clone();
    let name = format!("bare-provisioner-{}", hex(6));
    let created=app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/set",{"create":{"a":{
        "@type":"User","name":name,"domainId":domain_id,"roles":{"@type":"Custom","roleIds":{role_id.as_str().expect("role id"):true}},
        "credentials":{"0":{"@type":"Password","secret":"solace-test-bare-provisioner"}}
    }}},"s"]])).await;
    let account_id = created["methodResponses"][0][1]["created"]["a"]["id"]
        .as_str()
        .expect("bare principal");
    let mut request = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .basic_auth(
            format!("{name}@{}", app.env.mail_domain),
            Some("solace-test-bare-provisioner"),
        );
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    let response:Value=request.json(&json!({"using":solace_api_tests::stalwart::REGISTRY,"methodCalls":[["x:Account/set",{"create":{"a":{
        "@type":"User","name":format!("denied-{}",hex(6)),"domainId":domain_id,"roles":{"@type":"User"},
        "permissions":{"@type":"Merge","enabledPermissions":{},"disabledPermissions":{"emailReceive":true}}
    }}},"s"]]})).send().await.expect("bare principal create").json().await.expect("response");
    assert!(
        response["methodResponses"][0][1]["created"]["a"].is_null(),
        "{response}"
    );
    assert!(
        response["methodResponses"][0][1]["notCreated"]["a"].is_object(),
        "permission subset must refuse User grant: {response}"
    );
    app.stalwart_admin(
        &solace_api_tests::stalwart::REGISTRY,
        json!([["x:Account/set",{"destroy":[account_id]},"d"]]),
    )
    .await;
}

#[tokio::test]
async fn encryption_policy_drift_does_not_lock_the_owner_out_of_an_active_mailbox() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    app.stalwart_admin(&solace_api_tests::stalwart::REGISTRY,json!([["x:Account/set",{"update":{owner.account_id():{"encryptionAtRest":{"@type":"Disabled"}}}},"drift"]])).await;
    ok(owner
        .user
        .get("/api/mail/oauth/access-token")
        .await
        .expect_status(200));
    let current = stalwart_account(&app, owner.account_id())
        .await
        .expect("active account");
    assert_eq!(current["encryptionAtRest"]["@type"], json!("Disabled"));
}

#[tokio::test]
async fn deleting_an_owner_also_removes_activated_mailboxes_missing_from_the_directory() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let account = owner.account_id().to_owned();
    sqlx::query("DELETE FROM mail_directory_entry WHERE user_id = $1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("simulate lost row");
    ok(owner.user.delete("/api/account").await.expect_status(200));
    assert!(stalwart_account(&app, &account).await.is_none());
}

#[tokio::test]
async fn missing_explicit_provisioner_credentials_never_provision_a_mailbox() {
    let app = TestApp::spawn_with_config(|config| config.stalwart_provision_token.clear()).await;
    let mut user = app.user().await;
    ok(bootstrap(&mut user, &bootstrap_request(0))
        .await
        .expect_status(503));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

fn fixture_key(file: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/fixtures/pgp/{file}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .expect("fixture key")
}

fn rotation_secret(index: usize) -> SignedSecretKey {
    current_mail_key(index).expect("generated test key").clone()
}

fn rotation_public(index: usize) -> SignedPublicKey {
    rotation_secret(index).to_public_key()
}

fn rotation_fingerprint(index: usize) -> String {
    rotation_secret(index + 1)
        .primary_key
        .fingerprint()
        .to_string()
        .to_uppercase()
}

fn armored(key: &SignedPublicKey) -> String {
    key.to_armored_string(ArmorOptions::default())
        .expect("armored key")
}

const DAY: u32 = 86_400;

fn now() -> u32 {
    Timestamp::now().as_secs()
}

/// A v4 signature config by `signer`, created at `created` and expiring `lifetime` seconds later when given.
fn signature_config(
    signer: &SecretKey,
    typ: SignatureType,
    created: u32,
    lifetime: Option<u32>,
) -> SignatureConfig {
    let mut config =
        SignatureConfig::from_key(rand08::thread_rng(), signer, typ).expect("signature config");
    config.hashed_subpackets = vec![
        Subpacket::regular(SubpacketData::SignatureCreationTime(Timestamp::from_secs(
            created,
        )))
        .expect("creation time"),
        Subpacket::regular(SubpacketData::IssuerFingerprint(signer.fingerprint())).expect("issuer"),
    ];
    if let Some(lifetime) = lifetime {
        config.hashed_subpackets.push(
            Subpacket::regular(SubpacketData::SignatureExpirationTime(Duration::from_secs(
                lifetime,
            )))
            .expect("signature expiration"),
        );
    }
    config
}

/// Rotation key `index` with a self-certified user ID `uid`, as clients publish it before any certification.
struct Candidate {
    secret: SignedSecretKey,
    key: SignedPublicKey,
    id: UserId,
}

fn candidate(index: usize, uid: &str) -> Candidate {
    let secret = rotation_secret(index + 1);
    let mut key = secret.to_public_key();
    let id = UserId::from_str(PacketHeaderVersion::New, uid).expect("user ID");
    let user = id
        .sign(
            rand08::thread_rng(),
            &secret.primary_key,
            &key.primary_key,
            &Password::empty(),
        )
        .expect("self-certification");
    key.details.users.push(user);
    Candidate { secret, key, id }
}

fn signed_bootstrap_request(email: &str) -> MailBootstrapRequest {
    let mut request = bootstrap_request(0);
    let candidate = candidate(2, email);
    request.public_key_armored = candidate.armored();
    request.fingerprint = candidate
        .key
        .primary_key
        .fingerprint()
        .to_string()
        .to_uppercase();
    request.vault_version = 3;
    request.wrap_algorithm = Some(Some("e2ee-account-key-v2".into()));
    request
}

impl Candidate {
    /// Adds `signer`'s `typ` signature over the user ID, such as a certification or its revocation.
    fn certify(
        mut self,
        signer: &SignedSecretKey,
        typ: SignatureType,
        created: u32,
        lifetime: Option<u32>,
    ) -> Self {
        let signature = signature_config(&signer.primary_key, typ, created, lifetime)
            .sign_certification_third_party(
                &signer.primary_key,
                &Password::empty(),
                &self.key.primary_key,
                Tag::UserId,
                &self.id,
            )
            .expect("certification");
        if let Some(user) = self.key.details.users.last_mut() {
            user.signatures.push(signature);
        }
        self
    }

    /// Adds a version 4 certification by a classical `signer` framed as RFC 9580 §5.2.4 and openpgp.js frame it, which rPGP's own signer does not.
    fn certify_v4(mut self, signer: &SignedSecretKey) -> Self {
        let config = signature_config(&signer.primary_key, SignatureType::CertGeneric, now(), None);
        let mut data = vec![0x99];
        data.extend(
            u16::try_from(self.key.primary_key.write_len())
                .expect("key length")
                .to_be_bytes(),
        );
        self.key.primary_key.to_writer(&mut data).expect("key");
        data.push(0xB4);
        data.extend(
            u32::try_from(self.id.write_len())
                .expect("user ID length")
                .to_be_bytes(),
        );
        self.id.to_writer(&mut data).expect("user ID");
        let mut subpackets = Vec::new();
        for subpacket in config.hashed_subpackets() {
            subpacket.to_writer(&mut subpackets).expect("subpacket");
        }
        let start = data.len();
        data.extend([
            u8::from(config.version()),
            u8::from(config.typ),
            u8::from(config.pub_alg),
            u8::from(config.hash_alg),
        ]);
        data.extend(
            u16::try_from(subpackets.len())
                .expect("hashed area length")
                .to_be_bytes(),
        );
        data.extend(subpackets);
        data.extend(config.trailer(data.len() - start).expect("trailer"));
        let digest = config.hash_alg.digest(&data).expect("digest");
        let bytes = signer
            .primary_key
            .sign(&Password::empty(), config.hash_alg, &digest)
            .expect("signature");
        let signature =
            Signature::from_config(config, [digest[0], digest[1]], bytes).expect("certification");
        if let Some(user) = self.key.details.users.last_mut() {
            user.signatures.push(signature);
        }
        self
    }

    fn armored(&self) -> String {
        armored(&self.key)
    }
}

/// A classical version 4 Ed25519 mailbox key, as accounts made before post-quantum mail hold.
fn classical_key() -> SignedSecretKey {
    SecretKeyParamsBuilder::default()
        .version(KeyVersion::V4)
        .key_type(KeyType::Ed25519Legacy)
        .can_certify(true)
        .can_sign(true)
        .primary_user_id("Synthetic Fixture <fixture@solace.test>".into())
        .build()
        .expect("classical key parameters")
        .generate(rand08::thread_rng())
        .expect("classical key")
}

/// Key `index` for `email`, certified now by the origin key a `rotation_mailbox` starts with.
fn certified_key(index: usize, email: &str) -> String {
    candidate(index, &format!("Synthetic Owner <{email}>"))
        .certify(&rotation_secret(0), SignatureType::CertGeneric, now(), None)
        .armored()
}

/// A binding of the candidate's subkey by its primary, carrying `flags` when given.
fn binding(candidate: &Candidate, flags: Option<KeyFlags>) -> Signature {
    let mut config = signature_config(
        &candidate.secret.primary_key,
        SignatureType::SubkeyBinding,
        now(),
        None,
    );
    if let Some(flags) = flags {
        config
            .hashed_subpackets
            .push(Subpacket::regular(SubpacketData::KeyFlags(flags)).expect("key flags"));
    }
    config
        .sign_subkey_binding(
            &candidate.secret.primary_key,
            &candidate.key.primary_key,
            &Password::empty(),
            &candidate.key.public_subkeys[0].key,
        )
        .expect("subkey binding")
}

/// The key with an authenticated revocation of its primary by itself.
fn revoked_key(secret: &SignedSecretKey, mut key: SignedPublicKey) -> SignedPublicKey {
    let revocation = signature_config(
        &secret.primary_key,
        SignatureType::KeyRevocation,
        now(),
        None,
    )
    .sign_key(&secret.primary_key, &Password::empty(), &key.primary_key)
    .expect("key revocation");
    key.details.revocation_signatures.push(revocation);
    key
}

/// A mailbox bootstrapped with the synthetic origin key, whose secret certifies the rotations.
async fn rotation_mailbox(app: &TestApp) -> Mailbox {
    let mut user = app.user().await;
    let signup = provision(app, &mut user, &bootstrap_request(0)).await;
    Mailbox { user, signup }
}

/// Marks the user's account key as version 2, as the account-key migration leaves it.
async fn upgrade_account_key(app: &TestApp, user_id: &str) {
    sqlx::query(
        "INSERT INTO user_encryption_password (id, user_id, kdf_salt, wrapped_account_key, wrapped_search_key, key_version, updated_at) \
         VALUES ($1, $2, 'salt', 'wrapped', 'wrapped', 2, now()) ON CONFLICT (user_id) DO UPDATE SET key_version = 2",
    )
    .bind(hex(12))
    .bind(user_id)
    .execute(&app.db)
    .await
    .expect("version 2 account key");
}

/// A rotation to key `index`, certified for `email` by the origin key a `rotation_mailbox` starts with.
fn rotation_request(email: &str, index: usize, expected: &str) -> MailKeyRotationRequest {
    MailKeyRotationRequest {
        public_key_armored: certified_key(index, email),
        fingerprint: rotation_fingerprint(index),
        created_at: "2026-11-30T12:00:00.000Z".into(),
        vault_version: 3,
        encrypted_vault_b64: format!("cm90YXRlZA{}", hex(8)),
        kdf: "argon2id".into(),
        kdf_params: kdf_params(),
        wrapped_secret: fake_envelope(),
        wrap_algorithm: "e2ee-account-key-v2".into(),
        expected_encrypted_vault_b64: expected.into(),
    }
}

async fn stored_vault(owner: &mut TestUser) -> MailVaultBackup {
    ok(owner
        .get("/api/mail/account/vault-backup")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

/// What an app that reads version 2 account keys sends; migrated accounts refuse writes without it.
const CURRENT_CLIENT: [(&str, &str); 2] = [
    ("x-solace-encryption-version", "2"),
    ("x-solace-account-key-version", "2"),
];

#[tokio::test]
async fn mailbox_creation_rejects_replaced_crypto_profiles() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    upgrade_account_key(&app, &user.id).await;
    for version in [1, 2] {
        let mut request = signed_bootstrap_request(&user.email);
        request.vault_version = version;
        ok(user
            .agent
            .send(
                Method::POST,
                "/api/mail/account/bootstrap",
                Some(json_body(&request)),
                &CURRENT_CLIENT,
            )
            .await
            .and_then(|response| response.expect_status(400)));
    }
    let status = ok(user
        .agent
        .send(Method::GET, "/api/e2ee/migration", None, &CURRENT_CLIENT)
        .await
        .and_then(|response| response.value()));
    assert!(status.get("postQuantumWritersEnabled").is_none());
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
}

#[tokio::test]
async fn hybrid_signing_keys_activate_on_stalwart_and_cannot_downgrade_their_vault() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    upgrade_account_key(&app, &user.id).await;
    let request = signed_bootstrap_request(&user.email);
    let signup: MailSignup = ok(user
        .agent
        .send(
            Method::POST,
            "/api/mail/account/bootstrap",
            Some(json_body(&request)),
            &CURRENT_CLIENT,
        )
        .await
        .and_then(|response| response.expect_status(200))
        .and_then(|response| response.dto()));
    assert!(signup.encryption_at_rest_enabled);
    let before = stored_vault(&mut user).await;
    assert_eq!(before.vault_version, 3);
    let status = ok(user
        .agent
        .send(Method::GET, "/api/e2ee/migration", None, &CURRENT_CLIENT)
        .await
        .and_then(|response| response.value()));
    assert_eq!(status["mailKeyVersion"], 3);
    assert_eq!(status["migrated"], true);
    let counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64, i64)>(include_str!(
        "../../../../scripts/post-quantum-status.sql"
    ))
    .fetch_one(&app.db)
    .await
    .expect("aggregate migration report");
    assert_eq!((counts.1, counts.3, counts.5, counts.6), (1, 0, 1, 0));
    let downgraded = json!({
        "vaultVersion": 2, "encryptedVaultB64": "c3ludGhldGlj", "kdf": "argon2id", "kdfParams": kdf_params(),
        "wrappedSecret": request.wrapped_secret, "wrapAlgorithm": "e2ee-account-key-v2", "expectedEncryptedVaultB64": before.encrypted_vault_b64,
    });
    ok(user
        .agent
        .send(
            Method::PUT,
            "/api/mail/account/vault-backup",
            Some(downgraded),
            &CURRENT_CLIENT,
        )
        .await
        .and_then(|response| response.expect_status(400)));
    assert_eq!(stored_vault(&mut user).await, before);
    let remote = stalwart_account(&app, &signup.stalwart_account_id.0)
        .await
        .expect("Stalwart account");
    assert_eq!(
        remote["encryptionAtRest"]["publicKey"],
        signup.stalwart_public_key_id
    );
    set_bridge_password(&app, &signup.stalwart_account_id.0, &user.id, &user.email).await;
    ok(user
        .agent
        .send(
            Method::GET,
            "/api/mail/oauth/access-token",
            None,
            &CURRENT_CLIENT,
        )
        .await
        .and_then(|r| r.expect_status(200)));
    let raw = delivered_hybrid_mail(&app, &mut user, &signup.stalwart_account_id.0).await;
    assert_eq!(recipient_algorithms(&raw), [35]);
    let start = raw
        .find("-----BEGIN PGP MESSAGE-----")
        .expect("encrypted body");
    let (message, _) =
        Message::from_armor(std::io::Cursor::new(&raw[start..])).expect("Stalwart message");
    let secret = candidate(2, &user.email).secret;
    let mut opened = message
        .decrypt(&Password::empty(), &secret)
        .expect("decrypt hybrid delivery");
    while opened.is_compressed() {
        opened = opened.decompress().expect("decompress synthetic delivery");
    }
    let plaintext = opened.as_data_vec().expect("read authenticated plaintext");
    assert!(String::from_utf8_lossy(&plaintext).contains("Sent by the API suite."));
}

#[tokio::test]
async fn hybrid_signing_rotation_preserves_the_mailbox_and_resumes_the_committed_key() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let next = candidate(2, &owner.signup.email).certify(
        &rotation_secret(0),
        SignatureType::CertGeneric,
        now(),
        None,
    );
    let mut request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    request.public_key_armored = next.armored();
    request.fingerprint = next
        .key
        .primary_key
        .fingerprint()
        .to_string()
        .to_uppercase();
    request.vault_version = 3;
    let rotated: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        rotated.stalwart_account_id,
        owner.signup.stalwart_account_id
    );
    assert_eq!(stored_vault(&mut owner.user).await.vault_version, 3);
    let resumed: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(resumed, rotated);
    let mut weaker = rotation_request(&owner.signup.email, 1, &request.encrypted_vault_b64);
    let legacy: Value =
        serde_json::from_str(&fixture_key("rotation-keys.json")).expect("old profile fixture");
    weaker.public_key_armored = legacy["next"][1]["publicKeyArmored"]
        .as_str()
        .unwrap()
        .into();
    weaker.fingerprint = legacy["next"][1]["fingerprint"].as_str().unwrap().into();
    ok(rotate(&mut owner.user, json_body(&weaker))
        .await
        .expect_status(400));
    assert_eq!(stored_vault(&mut owner.user).await.vault_version, 3);
}

#[tokio::test]
async fn a_new_post_quantum_mailbox_requires_the_upgraded_account_key() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut request = bootstrap_request(0);
    request.public_key_armored = candidate(0, &user.email).armored();
    request.fingerprint = rotation_fingerprint(0);
    request.vault_version = 3;
    request.wrap_algorithm = Some(Some("e2ee-account-key-v2".into()));
    ok(user
        .post("/api/mail/account/bootstrap", json_body(&request))
        .await
        .expect_status(409));
    assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);

    upgrade_account_key(&app, &user.id).await;
    for (field, invalid) in [
        (
            "fingerprint",
            json!("0000000000000000000000000000000000000000"),
        ),
        ("vaultVersion", json!(1)),
        ("wrapAlgorithm", json!("e2ee-account-key-v1")),
        (
            "publicKeyArmored",
            json!(candidate(0, "other@solace.test").armored()),
        ),
    ] {
        let mut body = json_body(&request);
        body[field] = invalid;
        ok(user
            .agent
            .send(
                Method::POST,
                "/api/mail/account/bootstrap",
                Some(body),
                &CURRENT_CLIENT,
            )
            .await
            .and_then(|response| response.expect_status(400)));
        assert_eq!(count(&app.db, ENTRY_COUNT, &user.id).await, 0);
    }
    let response = ok(user
        .agent
        .send(
            Method::POST,
            "/api/mail/account/bootstrap",
            Some(json_body(&request)),
            &CURRENT_CLIENT,
        )
        .await);
    let signup: MailSignup = ok(response
        .expect_status(200)
        .and_then(|response| response.dto()));
    assert_eq!(signup.fingerprint, request.fingerprint);
    assert_eq!(signup.email, user.email);
    assert!(signup.encryption_at_rest_enabled);
    let vault = stored_vault(&mut user).await;
    assert_eq!(vault.vault_version, 3);
    assert_eq!(vault.wrap_algorithm.as_deref(), Some("e2ee-account-key-v2"));
}

async fn rotate(user: &mut TestUser, body: Value) -> ApiResponse {
    ok(user
        .agent
        .send(
            Method::POST,
            "/api/mail/account/key-rotation",
            Some(body),
            &CURRENT_CLIENT,
        )
        .await)
}

#[tokio::test]
async fn migration_completion_is_scoped_and_only_follows_activated_keys() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    sqlx::query("UPDATE user_encryption_password SET key_version=1 WHERE user_id=$1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("UPDATE mail_directory_entry SET key_algorithm='openpgp' WHERE user_id=$1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    sqlx::query("UPDATE mail_vault_backup SET vault_version=1,wrap_algorithm='e2ee-account-key-v1' WHERE directory_entry_id IN (SELECT id FROM mail_directory_entry WHERE user_id=$1)").bind(&owner.user.id).execute(&app.db).await.unwrap();
    let mut other = app.user().await;
    let status = |account, mail, required, migrated| {
        json!({
            "accountKeyVersion": account, "mailKeyVersion": mail,
            "mailRequired": required, "migrated": migrated,
        })
    };
    async fn report(user: &mut TestUser) -> Value {
        let response = ok(user
            .agent
            .send(Method::GET, "/api/e2ee/migration", None, &CURRENT_CLIENT)
            .await);
        ok(response
            .expect_status(200)
            .and_then(|response| response.value()))
    }
    assert_eq!(report(&mut owner.user).await, status(1, 1, true, false));
    assert_eq!(report(&mut other).await, status(1, 0, false, false));
    upgrade_account_key(&app, &owner.user.id).await;
    assert_eq!(report(&mut owner.user).await, status(2, 1, true, false));
    let counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64, i64)>(include_str!(
        "../../../../scripts/post-quantum-status.sql"
    ))
    .fetch_one(&app.db)
    .await
    .unwrap();
    sqlx::query("UPDATE mail_directory_entry SET user_id=NULL WHERE user_id=$1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    assert_eq!(report(&mut owner.user).await, status(2, 1, true, false));
    assert_eq!(
        count(&app.db, ENTRY_COUNT, &owner.user.id).await,
        0,
        "status is read-only before Mail opens"
    );
    let unlinked_counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64, i64)>(include_str!(
        "../../../../scripts/post-quantum-status.sql"
    ))
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert_eq!(unlinked_counts, counts);
    let before = stored_vault(&mut owner.user).await;
    sqlx::query("UPDATE mail_vault_backup SET vault_version=2, wrap_algorithm='e2ee-account-key-v2' WHERE directory_entry_id IN (SELECT id FROM mail_directory_entry WHERE user_id=$1)")
        .bind(&owner.user.id).execute(&app.db).await.unwrap();
    assert_eq!(report(&mut owner.user).await, status(2, 1, true, false));
    ok(rotate(
        &mut owner.user,
        json_body(&rotation_request(
            &owner.signup.email,
            0,
            &before.encrypted_vault_b64,
        )),
    )
    .await
    .expect_status(200));
    assert_eq!(report(&mut owner.user).await, status(2, 3, true, true));
    assert_eq!(report(&mut other).await, status(1, 0, false, false));
    upgrade_account_key(&app, &other.id).await;
    assert_eq!(report(&mut other).await, status(2, 0, false, true));
}

/// The public-key algorithm of every recipient packet in the first armored OpenPGP message of a raw mail.
fn recipient_algorithms(raw: &str) -> Vec<u8> {
    let raw = raw.replace('\r', "");
    let armored = raw
        .split("-----BEGIN PGP MESSAGE-----")
        .nth(1)
        .and_then(|rest| rest.split("-----END PGP MESSAGE-----").next())
        .expect("armored message");
    let body: String = armored
        .split("\n\n")
        .nth(1)
        .unwrap_or(armored)
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('='))
        .collect();
    let bytes = STANDARD.decode(body).expect("armor base64");
    let mut algorithms = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        let header = bytes[at];
        let (tag, length, start) = if header & 0x40 != 0 {
            let first = usize::from(bytes[at + 1]);
            match first {
                0..192 => (header & 0x3f, first, at + 2),
                192..224 => (
                    header & 0x3f,
                    ((first - 192) << 8) + usize::from(bytes[at + 2]) + 192,
                    at + 3,
                ),
                _ => break,
            }
        } else {
            let size = match header & 3 {
                0 => 1,
                1 => 2,
                2 => 4,
                _ => break,
            };
            let length = bytes[at + 1..at + 1 + size]
                .iter()
                .fold(0, |sum, byte| (sum << 8) | usize::from(*byte));
            ((header >> 2) & 0x0f, length, at + 1 + size)
        };
        if tag != 1 {
            break;
        }
        let packet = &bytes[start..start + length];
        algorithms.push(match packet[0] {
            3 => packet[9],
            _ => packet[2 + usize::from(packet[1])],
        });
        at = start + length;
    }
    algorithms
}

/// Exercise Stalwart delivery and download, rather than inferring encryption from account settings.
async fn delivered_hybrid_mail(app: &TestApp, owner: &mut TestUser, account: &str) -> String {
    let mut sender = mailbox(app).await;
    let subject = unique_subject("Hybrid delivery");
    sender.send(&owner.email, &subject).await;
    let mut delivered = Value::Null;
    for _ in 0..100 {
        let reply = ok(owner.agent.send(
            Method::POST,
            "/api/mail/jmap/jmap/",
            Some(json!({"using": JMAP_MAIL, "methodCalls": [
                ["Email/query", {"accountId": account, "filter": {"subject": subject}}, "q"],
                ["Email/get", {"accountId": account, "#ids": {"resultOf": "q", "name": "Email/query", "path": "/ids"}, "properties": ["blobId"]}, "g"],
            ]})),
            &CURRENT_CLIENT,
        ).await.and_then(|r| r.value()));
        delivered = method(&reply, "g")["list"][0].clone();
        if !delivered.is_null() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let blob = delivered["blobId"].as_str().expect("delivered blob");
    let raw = ok(owner
        .agent
        .send(
            Method::GET,
            &format!(
                "/api/mail/jmap/jmap/download/{account}/{blob}/message.eml?accept=message/rfc822"
            ),
            None,
            &CURRENT_CLIENT,
        )
        .await
        .and_then(|r| r.expect_status(200)));
    String::from_utf8(raw.body).expect("synthetic MIME")
}

#[tokio::test]
async fn key_rotation_needs_the_upgraded_account_key_and_a_post_quantum_key() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    sqlx::query("UPDATE user_encryption_password SET key_version=1 WHERE user_id=$1")
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .unwrap();
    let before = stored_vault(&mut owner.user).await;
    let request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    ok(owner
        .user
        .post("/api/mail/account/key-rotation", json_body(&request))
        .await
        .expect_error(
            409,
            "Conflict",
            "Upgrade your account encryption key before your mail key.",
        ));
    upgrade_account_key(&app, &owner.user.id).await;

    let (classical, classical_fingerprint) = pgp_key(0);
    let mixed = fixture_key("pq-mixed.asc");
    for (key, fingerprint) in [
        (classical, classical_fingerprint.as_str()),
        (mixed, "C54B082B376874BC9DBB2EE01F28376A7A81BDDE"),
    ] {
        let mut weaker = request.clone();
        weaker.public_key_armored = key;
        weaker.fingerprint = fingerprint.into();
        expect_field_error(
            &rotate(&mut owner.user, json_body(&weaker)).await,
            "The new mailbox key must use ML-DSA-65+Ed25519 signatures and ML-KEM-768+X25519 encryption.",
            "publicKeyArmored",
        );
    }
    let mut old_seal = request.clone();
    old_seal.wrap_algorithm = "e2ee-account-key-v1".into();
    expect_field_error(
        &rotate(&mut owner.user, json_body(&old_seal)).await,
        "The vault secret must be sealed to your upgraded account key.",
        "wrapAlgorithm",
    );
    let mut mislabeled = request.clone();
    mislabeled.fingerprint = rotation_fingerprint(1);
    expect_field_error(
        &rotate(&mut owner.user, json_body(&mislabeled)).await,
        "The submitted public-key fingerprint does not match the uploaded key.",
        "fingerprint",
    );
    let mut stale = request.clone();
    stale.expected_encrypted_vault_b64 = "c3RhbGU=".into();
    ok(rotate(&mut owner.user, json_body(&stale))
        .await
        .expect_error(
            409,
            "Conflict",
            "The mail vault changed on another device. Reload it and try again.",
        ));
    let mut legacy_version = json_body(&request);
    legacy_version["vaultVersion"] = json!(1);
    expect_invalid(
        &rotate(&mut owner.user, legacy_version).await,
        "Number must be greater than or equal to 3",
        "vaultVersion",
    );

    assert_eq!(
        stored_vault(&mut owner.user).await,
        before,
        "nothing was stored"
    );
    let status: MailAccountStatus = ok(owner.user.get("/api/mail/account").await.dto());
    assert_eq!(status.fingerprint, Some(owner.signup.fingerprint.clone()));
}

#[tokio::test]
async fn key_rotation_stores_the_vault_first_then_switches_the_mailbox_key() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    let fingerprint = rotation_fingerprint(0);

    let rotated: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(rotated.fingerprint, fingerprint);
    assert_eq!(
        rotated.stalwart_account_id,
        owner.signup.stalwart_account_id
    );
    assert_ne!(
        rotated.stalwart_public_key_id,
        owner.signup.stalwart_public_key_id
    );

    let vault = stored_vault(&mut owner.user).await;
    assert_eq!(
        (
            vault.vault_version,
            vault.encrypted_vault_b64.as_str(),
            vault.wrapped_secret.as_str(),
            vault.wrap_algorithm.as_deref()
        ),
        (
            3,
            request.encrypted_vault_b64.as_str(),
            request.wrapped_secret.as_str(),
            Some("e2ee-account-key-v2")
        )
    );
    let entry = row_json(
        &app.db,
        "SELECT jsonb_build_object('key', public_key_armored, 'fingerprint', public_key_fingerprint, 'algorithm', key_algorithm, \
         'keyId', stalwart_public_key_id, 'createdAt', extract(epoch from key_created_at)::bigint) FROM mail_directory_entry WHERE user_id = $1",
        &owner.user.id,
    )
    .await;
    assert_eq!(
        entry,
        json!({
            "key": request.public_key_armored.trim(),
            "fingerprint": fingerprint,
            "algorithm": "openpgp-mldsa65-ed25519-mlkem768-x25519",
            "keyId": rotated.stalwart_public_key_id,
            "createdAt": rotation_public(1).primary_key.created_at().as_secs(),
        })
    );
    let remote = stalwart_account(&app, owner.account_id())
        .await
        .expect("Stalwart account");
    assert_eq!(
        remote["encryptionAtRest"]["publicKey"],
        json!(rotated.stalwart_public_key_id),
        "delivered mail is encrypted to the new key"
    );
    let key: MailDirectoryKey = ok(app
        .anonymous()
        .get(&format!("/api/mail/keys/{}", owner.user.email))
        .await
        .and_then(|r| r.expect_status(200))
        .and_then(|r| r.dto()));
    assert_eq!(key.fingerprint, fingerprint);
    let status: MailAccountStatus = ok(owner.user.get("/api/mail/account").await.dto());
    assert_eq!(status.fingerprint, Some(fingerprint));

    let resumed: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(resumed, rotated, "a retry finishes the same rotation");

    let next = rotation_request(&owner.signup.email, 1, &before.encrypted_vault_b64);
    ok(rotate(&mut owner.user, json_body(&next))
        .await
        .expect_error(
            409,
            "Conflict",
            "The mail vault changed on another device. Reload it and try again.",
        ));
    assert_eq!(stored_vault(&mut owner.user).await, vault);

    let mut sender = mailbox(&app).await;
    let subject = unique_subject("Rotated delivery");
    sender.send(&owner.user.email, &subject).await;
    let account = owner.account_id().to_owned();
    let mut delivered = Value::Null;
    for _ in 0..100 {
        let reply = ok(owner
            .user
            .agent
            .send(
                Method::POST,
                "/api/mail/jmap/jmap/",
                Some(json!({"using": JMAP_MAIL, "methodCalls": [
                    ["Email/query", {"accountId": account, "filter": {"subject": subject}}, "q"],
                    ["Email/get", {"accountId": account, "#ids": {"resultOf": "q", "name": "Email/query", "path": "/ids"}, "properties": ["blobId"]}, "g"],
                ]})),
                &CURRENT_CLIENT,
            )
            .await
            .and_then(|r| r.value()));
        delivered = method(&reply, "g")["list"][0].clone();
        if !delivered.is_null() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let blob = delivered["blobId"].as_str().expect("delivered blob");
    let raw = ok(owner
        .user
        .agent
        .send(
            Method::GET,
            &format!(
                "/api/mail/jmap/jmap/download/{account}/{blob}/message.eml?accept=message/rfc822"
            ),
            None,
            &CURRENT_CLIENT,
        )
        .await
        .and_then(|r| r.expect_status(200)));
    assert_eq!(
        recipient_algorithms(&String::from_utf8_lossy(&raw.body)),
        [35],
        "Stalwart encrypts delivered mail to ML-KEM-768+X25519 alone"
    );
}

const UNUSABLE: &str = "The new mailbox key must be current, unrevoked, bound to its encryption subkey and name your address.";

const UNCERTIFIED: &str =
    "The new mailbox key must be certified by the key it replaces. Update Solace and try again.";

/// Each refused key leaves the vault, the directory and the mailbox's Stalwart key as they were.
async fn expect_refused_rotations(
    db: &sqlx::PgPool,
    owner: &mut Mailbox,
    before: &MailVaultBackup,
    keys: Vec<String>,
    message: &str,
) {
    let entry = "SELECT jsonb_build_object('key', public_key_armored, 'keyId', stalwart_public_key_id) \
                 FROM mail_directory_entry WHERE user_id = $1";
    let directory = row_json(db, entry, &owner.user.id).await;
    for key in keys {
        let mut request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
        request.public_key_armored = key;
        expect_field_error(
            &rotate(&mut owner.user, json_body(&request)).await,
            message,
            "publicKeyArmored",
        );
    }
    assert_eq!(
        &stored_vault(&mut owner.user).await,
        before,
        "no vault was stored"
    );
    assert_eq!(row_json(db, entry, &owner.user.id).await, directory);
}

#[tokio::test]
async fn key_rotation_needs_a_current_certification_by_the_live_key_it_replaces() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let uid = format!("Synthetic Owner <{}>", owner.signup.email);
    let origin = rotation_secret(0);
    let stranger = rotation_secret(2);
    let generic = SignatureType::CertGeneric;
    let keys = vec![
        candidate(0, &uid).armored(),
        candidate(0, &uid)
            .certify(&stranger, generic, now(), None)
            .armored(),
        candidate(0, &uid)
            .certify(&origin, generic, now(), None)
            .certify(&origin, SignatureType::CertRevocation, now(), None)
            .armored(),
        candidate(0, &uid)
            .certify(&origin, generic, now() - 2 * DAY, Some(DAY))
            .armored(),
        candidate(0, &uid)
            .certify(&origin, generic, now() + DAY, None)
            .armored(),
    ];
    expect_refused_rotations(&app.db, &mut owner, &before, keys, UNCERTIFIED).await;

    let certified = certified_key(0, &owner.signup.email);
    let revoked_origin = revoked_key(&origin, rotation_public(0));
    sqlx::query("UPDATE mail_directory_entry SET public_key_armored = $1 WHERE user_id = $2")
        .bind(armored(&revoked_origin))
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("revoked directory key");
    expect_refused_rotations(&app.db, &mut owner, &before, vec![certified], UNCERTIFIED).await;
    sqlx::query("UPDATE mail_directory_entry SET public_key_armored = $1 WHERE user_id = $2")
        .bind(armored(&rotation_public(0)))
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("restored directory key");

    let request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    let rotated: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(rotated.fingerprint, rotation_fingerprint(0));
}

#[tokio::test]
async fn a_classical_mailbox_key_certifies_its_post_quantum_successor_as_openpgpjs_signs_it() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let uid = format!("Synthetic Owner <{}>", owner.signup.email);
    let (classical, stranger) = (classical_key(), classical_key());
    sqlx::query("UPDATE mail_directory_entry SET public_key_armored = $1 WHERE user_id = $2")
        .bind(armored(&classical.to_public_key()))
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("classical directory key");
    let keys = vec![candidate(0, &uid).certify_v4(&stranger).armored()];
    expect_refused_rotations(&app.db, &mut owner, &before, keys, UNCERTIFIED).await;

    let mut request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    request.public_key_armored = candidate(0, &uid).certify_v4(&classical).armored();
    let rotated: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(rotated.fingerprint, rotation_fingerprint(0));
}

#[tokio::test]
async fn key_rotation_refuses_keys_clients_could_not_use() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let email = owner.signup.email.clone();
    let origin = rotation_secret(0);
    let certified =
        |uid: &str| candidate(0, uid).certify(&origin, SignatureType::CertGeneric, now(), None);
    let owner_uid = format!("Synthetic Owner <{email}>");
    let mut unbound = certified(&owner_uid);
    unbound.key.public_subkeys[0].signatures.clear();
    let mut foreign = certified(&owner_uid);
    foreign.key.public_subkeys[0].signatures =
        rotation_public(2).public_subkeys[0].signatures.clone();
    let mut subkey_revoked = certified(&owner_uid);
    let revocation = signature_config(
        &subkey_revoked.secret.primary_key,
        SignatureType::SubkeyRevocation,
        now(),
        None,
    )
    .sign_subkey_binding(
        &subkey_revoked.secret.primary_key,
        &subkey_revoked.key.primary_key,
        &Password::empty(),
        &subkey_revoked.key.public_subkeys[0].key,
    )
    .expect("subkey revocation");
    subkey_revoked.key.public_subkeys[0]
        .signatures
        .push(revocation);
    let primary_revoked = certified(&owner_uid);
    let mut sign_only = certified(&owner_uid);
    let mut flags = KeyFlags::default();
    flags.set_sign(true);
    sign_only.key.public_subkeys[0].signatures = vec![binding(&sign_only, Some(flags.clone()))];
    let mut no_flags = certified(&owner_uid);
    no_flags.key.public_subkeys[0].signatures = vec![binding(&no_flags, None)];
    // A later binding that drops encryption must not be outvoted by the earlier one.
    let mut ambiguous = certified(&owner_uid);
    let restrictive = binding(&ambiguous, Some(flags));
    ambiguous.key.public_subkeys[0].signatures.push(restrictive);
    let keys = vec![
        certified("Synthetic Owner <someone-else@solace.test>").armored(),
        certified(&format!("Synthetic Owner <{email}> trailing")).armored(),
        certified(&format!("<someone-else@solace.test> <{email}>")).armored(),
        foreign.armored(),
        subkey_revoked.armored(),
        armored(&revoked_key(
            &primary_revoked.secret,
            primary_revoked.key.clone(),
        )),
        sign_only.armored(),
        no_flags.armored(),
        ambiguous.armored(),
    ];
    expect_refused_rotations(&app.db, &mut owner, &before, keys, UNUSABLE).await;
    // Without any binding the subkey is not part of the key at all, so nothing can encrypt.
    expect_refused_rotations(
        &app.db,
        &mut owner,
        &before,
        vec![unbound.armored()],
        "The new mailbox key must use ML-DSA-65+Ed25519 signatures and ML-KEM-768+X25519 encryption.",
    )
    .await;
}

#[tokio::test]
async fn a_rotation_retry_keeps_the_committed_certified_key() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
    let rotated: MailSignup = ok(rotate(&mut owner.user, json_body(&request))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let entry = "SELECT jsonb_build_object('key', public_key_armored, 'keyId', stalwart_public_key_id, 'createdAt', key_created_at) \
                 FROM mail_directory_entry WHERE user_id = $1";
    let committed = row_json(&app.db, entry, &owner.user.id).await;
    assert_eq!(committed["key"], json!(request.public_key_armored.trim()));

    // The same primary without the predecessor's certification, as someone holding only the session could send it.
    let mut stripped = request.clone();
    stripped.public_key_armored =
        candidate(0, &format!("Synthetic Owner <{}>", owner.signup.email)).armored();
    stripped.created_at = "2026-12-01T00:00:00.000Z".into();
    let resumed: MailSignup = ok(rotate(&mut owner.user, json_body(&stripped))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(resumed, rotated, "a retry finishes the same rotation");
    assert_eq!(row_json(&app.db, entry, &owner.user.id).await, committed);
    let remote = stalwart_account(&app, owner.account_id())
        .await
        .expect("Stalwart account");
    assert_eq!(
        remote["encryptionAtRest"]["publicKey"],
        json!(rotated.stalwart_public_key_id)
    );

    // Once the committed key is revoked, an earlier valid copy of the same primary cannot bring it back.
    let committed_key = SignedPublicKey::from_string(committed["key"].as_str().expect("key"))
        .expect("committed key")
        .0;
    sqlx::query("UPDATE mail_directory_entry SET public_key_armored = $1 WHERE user_id = $2")
        .bind(armored(&revoked_key(&rotation_secret(1), committed_key)))
        .bind(&owner.user.id)
        .execute(&app.db)
        .await
        .expect("revoked committed key");
    let vault = stored_vault(&mut owner.user).await;
    expect_refused_rotations(
        &app.db,
        &mut owner,
        &vault,
        vec![request.public_key_armored.clone()],
        UNUSABLE,
    )
    .await;
}

#[tokio::test]
async fn a_current_vault_is_only_replaced_by_a_client_that_read_it() {
    let app = TestApp::spawn().await;
    let mut owner = mailbox(&app).await;
    let before = stored_vault(&mut owner.user).await;
    let mut update = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "djI=".into(),
        kdf: "argon2id".into(),
        kdf_params: kdf_params(),
        wrapped_secret: None,
        wrap_algorithm: Some(Some("e2ee-account-key-v2".into())),
        expected_encrypted_vault_b64: Some("c3RhbGU=".into()),
    };
    let vault_put = "/api/mail/account/vault-backup";
    let changed = "The mail vault changed on another device. Reload it and try again.";
    ok(owner
        .user
        .put(vault_put, json_body(&update))
        .await
        .expect_error(409, "Conflict", changed));
    update.expected_encrypted_vault_b64 = Some(before.encrypted_vault_b64.clone());
    ok(owner
        .user
        .put(vault_put, json_body(&update))
        .await
        .expect_status(200));

    let unread = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "djE=".into(),
        expected_encrypted_vault_b64: None,
        ..update.clone()
    };
    ok(owner
        .user
        .put(vault_put, json_body(&unread))
        .await
        .expect_status(409));
    for (version, expected) in [(1, None), (2, None), (1, Some("djI="))] {
        let write = MailVaultBackupRequest {
            vault_version: version,
            expected_encrypted_vault_b64: expected.map(str::to_owned),
            ..unread.clone()
        };
        ok(owner
            .user
            .put(vault_put, json_body(&write))
            .await
            .expect_status(400));
    }
    let mut downgraded = update.clone();
    downgraded.expected_encrypted_vault_b64 = Some("djI=".into());
    downgraded.wrap_algorithm = Some(Some("e2ee-account-key-v1".into()));
    ok(owner
        .user
        .put(vault_put, json_body(&downgraded))
        .await
        .expect_status(400));
    let reader = MailVaultBackupRequest {
        vault_version: 3,
        encrypted_vault_b64: "djJi".into(),
        expected_encrypted_vault_b64: Some("djI=".into()),
        ..unread
    };
    let stored: MailVaultBackup = ok(owner
        .user
        .put(vault_put, json_body(&reader))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (stored.vault_version, stored.encrypted_vault_b64.as_str()),
        (3, "djJi")
    );
}

/// The owner's own registry calls straight to Stalwart, as an app or another mail client makes them.
async fn owner_registry(app: &TestApp, token: &str, method_calls: Value) -> Value {
    let mut request = reqwest::Client::new()
        .post(format!("{}/jmap/", app.env.stalwart_url))
        .bearer_auth(token);
    if let Some(key) = &app.env.stalwart_gate_key {
        request = request.header("X-Solace-Gate", key);
    }
    request
        .json(&json!({"using": solace_api_tests::stalwart::REGISTRY, "methodCalls": method_calls}))
        .send()
        .await
        .expect("owner registry request")
        .json()
        .await
        .expect("registry JSON")
}

const DISABLE_APPEND_ENCRYPTION: &str = "/api/mail/account/append-encryption/disable";

#[tokio::test]
async fn turning_off_encrypt_on_append_keeps_the_key_a_rotation_installed() {
    let app = TestApp::spawn().await;
    expect_unauthorized(&ok(app
        .anonymous()
        .post(DISABLE_APPEND_ENCRYPTION, json!({}))
        .await));
    let mut unlinked = app.user().await;
    ok(unlinked
        .post(DISABLE_APPEND_ENCRYPTION, json!({}))
        .await
        .expect_status(404));

    let mut owner = rotation_mailbox(&app).await;
    let account_id = owner.account_id().to_owned();
    let token = access_token(&mut owner.user).await.access_token;
    let get =
        json!([["x:AccountSettings/get", {"accountId": account_id, "ids": ["singleton"]}, "get"]]);
    let encryption = |reply: &Value| method(reply, "get")["list"][0]["encryptionAtRest"].clone();
    let turn_on = |settings: &Value| {
        let mut on = settings.clone();
        on["encryptOnAppend"] = json!(true);
        json!([["x:AccountSettings/set", {
            "accountId": account_id,
            "update": {"singleton": {"encryptionAtRest": on}}
        }, "set"]])
    };
    let current = encryption(&owner_registry(&app, &token, get.clone()).await);
    let turned_on = owner_registry(&app, &token, turn_on(&current)).await;
    assert!(
        method(&turned_on, "set")["updated"]
            .get("singleton")
            .is_some(),
        "{turned_on}"
    );
    // An app read these settings before the rotation and still holds them when it asks for the repair.
    let held = encryption(&owner_registry(&app, &token, get.clone()).await);
    assert_eq!(held["encryptOnAppend"], json!(true), "{held}");

    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let rotated: MailSignup = ok(rotate(
        &mut owner.user,
        json_body(&rotation_request(
            &owner.signup.email,
            0,
            &before.encrypted_vault_b64,
        )),
    )
    .await
    .expect_status(200)
    .and_then(|r| r.dto()));
    assert_ne!(held["publicKey"], json!(rotated.stalwart_public_key_id));
    let installed = encryption(&owner_registry(&app, &token, get.clone()).await);
    let re_enabled = owner_registry(&app, &token, turn_on(&installed)).await;
    assert!(
        method(&re_enabled, "set")["updated"]
            .get("singleton")
            .is_some(),
        "{re_enabled}"
    );

    for _ in 0..2 {
        ok(ok(owner
            .user
            .agent
            .send(
                Method::POST,
                DISABLE_APPEND_ENCRYPTION,
                Some(json!({})),
                &CURRENT_CLIENT,
            )
            .await)
        .expect_status(200));
        let after = encryption(&owner_registry(&app, &token, get.clone()).await);
        assert_eq!(after, installed, "{after}");
        assert_eq!(after["publicKey"], json!(rotated.stalwart_public_key_id));
        assert_eq!(after["encryptOnAppend"], json!(false));
    }
}

#[tokio::test]
async fn key_rotation_rejects_ambiguous_packets_without_changing_the_vault() {
    let app = TestApp::spawn().await;
    let mut owner = rotation_mailbox(&app).await;
    upgrade_account_key(&app, &owner.user.id).await;
    let before = stored_vault(&mut owner.user).await;
    let next = candidate(0, &owner.signup.email).certify(
        &rotation_secret(0),
        SignatureType::CertGeneric,
        now(),
        None,
    );
    let mut misplaced = revoked_key(&next.secret, next.key.clone());
    let revocation = misplaced
        .details
        .revocation_signatures
        .pop()
        .expect("revocation");
    misplaced.details.users[0]
        .signatures
        .push(revocation.clone());
    let mut misplaced_subkey = next.key.clone();
    misplaced_subkey.public_subkeys[0]
        .signatures
        .push(revocation);
    for key in [
        format!("{}{}", next.armored(), fixture_key("test1.asc")),
        armored(&misplaced),
        armored(&misplaced_subkey),
    ] {
        let mut request = rotation_request(&owner.signup.email, 0, &before.encrypted_vault_b64);
        request.public_key_armored = key;
        ok(rotate(&mut owner.user, json_body(&request))
            .await
            .expect_status(400));
        assert_eq!(stored_vault(&mut owner.user).await, before);
    }
}
