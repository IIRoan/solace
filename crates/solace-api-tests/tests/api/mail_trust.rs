//! Account-owned ciphertext, strict required-nullable CAS, and retention with the account.

use crate::helpers::{TestApp, count, expect_unauthorized, expect_unknown_field, ok};
use serde_json::json;
use solace_api_types::mail::{MailTrust, MailTrustRecord};

const PATH: &str = "/api/mail/trust";
const RECORD: &str = "/api/mail/trust/record";

#[tokio::test]
async fn mail_trust_anonymous_guard_runs_before_validation() {
    let app = TestApp::spawn().await;
    let mut anonymous = app.anonymous();
    expect_unauthorized(&ok(anonymous.get(PATH).await));
    expect_unauthorized(&ok(anonymous.post(RECORD, json!({})).await));
    expect_unauthorized(&ok(anonymous.put(PATH, json!({})).await));
}

#[tokio::test]
async fn mail_trust_is_isolated_and_preserves_ciphertext_exactly() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let empty: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(empty.encrypted_trust, None);
    let ciphertext = "SYNTHETIC-only opaque ciphertext\r\nwith exact whitespace ";
    let stored: MailTrust = ok(owner
        .put(
            PATH,
            json!({"records":[],"encryptedTrust":ciphertext,"expectedEncryptedTrust":null}),
        )
        .await
        .dto());
    assert_eq!(stored.encrypted_trust.as_deref(), Some(ciphertext));
    let other_empty: MailTrust = ok(other.get(PATH).await.dto());
    assert_eq!(other_empty.encrypted_trust, None);
    expect_unknown_field(&other.put(PATH,json!({"records":[],"encryptedTrust":"SYNTHETIC-forgery","expectedEncryptedTrust":null,"userId":owner.id})).await,"userId");
    let unchanged: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(unchanged, stored);
    let database: String =
        sqlx::query_scalar("SELECT encrypted_trust FROM user_mail_trust WHERE user_id=$1")
            .bind(&owner.id)
            .fetch_one(&app.db)
            .await
            .expect("owned ciphertext");
    assert_eq!(database, ciphertext);
    let auth_column: i64 = sqlx::query_scalar("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='user' AND column_name='encrypted_mail_trust'")
        .fetch_one(&app.db).await.expect("auth-row schema");
    assert_eq!(
        auth_column, 0,
        "trust ciphertext must not inflate auth-row reads"
    );
}

#[tokio::test]
async fn mail_trust_requires_nullable_expectation_and_bounded_strict_inputs() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    for body in [
        json!({"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":null}),
        json!({"records":[{"recordId":"bad"}],"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":null}),
        json!({"records":[{"recordId":"a".repeat(32),"email":"test@example.com"}],"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":null}),
        json!({"records":[],"encryptedTrust":"SYNTHETIC"}),
        json!({"records":[],"encryptedTrust":null,"expectedEncryptedTrust":null}),
        json!({"records":[],"encryptedTrust":"","expectedEncryptedTrust":null}),
        json!({"records":[],"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":0}),
        json!({"records":[],"encryptedTrust":"x".repeat(1_400_001),"expectedEncryptedTrust":null}),
        json!({"records":[],"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":"x".repeat(1_400_001)}),
    ] {
        assert_eq!(owner.put(PATH, body).await.status.as_u16(), 400);
    }
    for field in ["email", "fingerprint", "userId"] {
        let mut body =
            json!({"records":[],"encryptedTrust":"SYNTHETIC","expectedEncryptedTrust":null});
        body[field] = json!("SYNTHETIC");
        expect_unknown_field(&owner.put(PATH, body).await, field);
    }
    let at_limit = "x".repeat(1_400_000);
    let stored: MailTrust = ok(owner
        .put(
            PATH,
            json!({"records":[],"encryptedTrust":at_limit,"expectedEncryptedTrust":null}),
        )
        .await
        .dto());
    assert_eq!(stored.encrypted_trust.as_deref(), Some(at_limit.as_str()));
    ok(owner
        .put(
            PATH,
            json!({"records":[],"encryptedTrust":"y".repeat(1_400_000),"expectedEncryptedTrust":at_limit}),
        )
        .await
        .expect_status(200));
    sqlx::query("UPDATE user_mail_trust SET encrypted_trust='' WHERE user_id=$1")
        .bind(&owner.id)
        .execute(&app.db)
        .await
        .expect("synthetic corrupt ciphertext");
    let empty: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(empty.encrypted_trust.as_deref(), Some(""));
    ok(owner
        .put(
            PATH,
            json!({"records":[],"encryptedTrust":"SYNTHETIC-recovered","expectedEncryptedTrust":""}),
        )
        .await
        .expect_status(200));

    assert!(
        serde_json::from_value::<solace_api_types::mail::PutMailTrustRequest>(
            json!({"records":[],"encryptedTrust":"SYNTHETIC"})
        )
        .is_err()
    );
}

#[tokio::test]
async fn mail_trust_counts_retained_records_but_releases_replaced_bytes() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    ok(owner
        .put(
            PATH,
            json!({"encryptedTrust":"first","expectedEncryptedTrust":null,"records":[]}),
        )
        .await
        .expect_status(200));
    sqlx::query(
        "INSERT INTO user_mail_trust_record (user_id,record_id,encrypted_record)
         SELECT $1, lpad(i::text,32,'0'), repeat('x',1048576) FROM generate_series(1,16) i",
    )
    .bind(&owner.id)
    .execute(&app.db)
    .await
    .expect("seed 16 MiB of synthetic records");
    let mut records: Vec<_> = (1..=16)
        .map(|id| json!({"recordId":format!("{id:032}")}))
        .collect();
    records.push(json!({"recordId":"a".repeat(32),"encryptedRecord":"one more"}));
    let update = |entries: &[serde_json::Value]| json!({"encryptedTrust":"next","expectedEncryptedTrust":"first","records":entries});
    ok(owner.put(PATH, update(&records)).await.expect_status(400));
    // The failed save kept the original directory. Replacing an old record frees its space.
    ok(owner
        .put(PATH, update(&records[1..]))
        .await
        .expect_status(200));
}

#[tokio::test]
async fn mail_trust_first_write_race_and_stale_updates_have_one_winner() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut first = owner.agent.clone();
    let mut second = owner.agent.clone();
    let (left, right) = tokio::join!(
        first.put(
            PATH,
            json!({"records":[],"encryptedTrust":"SYNTHETIC-left","expectedEncryptedTrust":null})
        ),
        second.put(
            PATH,
            json!({"records":[],"encryptedTrust":"SYNTHETIC-right","expectedEncryptedTrust":null})
        )
    );
    let left = ok(left);
    let right = ok(right);
    let mut statuses = [left.status.as_u16(), right.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    let winner: MailTrust = ok(owner.get(PATH).await.dto());
    assert!(matches!(
        winner.encrypted_trust.as_deref(),
        Some("SYNTHETIC-left" | "SYNTHETIC-right")
    ));
    assert_eq!(
        owner
            .put(
                PATH,
                json!({"records":[],"encryptedTrust":"SYNTHETIC-stale","expectedEncryptedTrust":null})
            )
            .await
            .status
            .as_u16(),
        409
    );
    let unchanged: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(unchanged, winner);
    let reset: MailTrust=ok(owner.put(PATH,json!({"records":[],"encryptedTrust":"SYNTHETIC-sealed-empty-state","expectedEncryptedTrust":winner.encrypted_trust})).await.dto());
    assert_eq!(
        reset.encrypted_trust.as_deref(),
        Some("SYNTHETIC-sealed-empty-state")
    );
}

#[tokio::test]
async fn mail_trust_survives_old_settings_writers_and_is_deleted_with_the_account() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    ok(owner
        .put(
            PATH,
            json!({"records":[{"recordId":"a".repeat(32),"encryptedRecord":"SYNTHETIC-record"}],"encryptedTrust":"SYNTHETIC-history","expectedEncryptedTrust":null}),
        )
        .await
        .expect_status(200));
    ok(owner
        .put("/api/settings", json!({"theme":"dark"}))
        .await
        .expect_status(200));
    ok(owner.delete("/api/settings").await.expect_status(200));
    ok(owner
        .put(
            "/api/mail-settings",
            json!({"encryptedContent":"SYNTHETIC-old-client-settings"}),
        )
        .await
        .expect_status(200));
    let unchanged: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(
        unchanged.encrypted_trust.as_deref(),
        Some("SYNTHETIC-history")
    );
    ok(owner.delete("/api/account").await.expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_mail_trust_record WHERE user_id=$1",
            &owner.id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_mail_trust WHERE user_id=$1",
            &owner.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn mail_trust_splits_existing_history_and_saves_the_approved_signer_in_one_write() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let pin = "a".repeat(32);
    let signer = "b".repeat(32);
    // Older accounts have only an encrypted history, without any individual records.
    sqlx::query("INSERT INTO user_mail_trust (user_id, encrypted_trust) VALUES ($1, $2)")
        .bind(&owner.id)
        .bind("SYNTHETIC-previous-history")
        .execute(&app.db)
        .await
        .expect("seed existing history");
    let previous: MailTrust = ok(owner.get(PATH).await.dto());
    let save = json!({
        "expectedEncryptedTrust": previous.encrypted_trust,
        "encryptedTrust": "SYNTHETIC-index-with-signer",
        "records": [
            {"recordId": pin, "encryptedRecord": "SYNTHETIC-pin"},
            {"recordId": signer, "encryptedRecord": "SYNTHETIC-signer"}
        ]
    });
    let index: MailTrust = ok(owner.put(PATH, save).await.dto());
    assert_eq!(
        index.encrypted_trust.as_deref(),
        Some("SYNTHETIC-index-with-signer")
    );
    for (id, expected) in [(pin, "SYNTHETIC-pin"), (signer, "SYNTHETIC-signer")] {
        let record: MailTrustRecord = ok(owner.post(RECORD, json!({"recordId": id})).await.dto());
        assert_eq!(record.encrypted_record, expected);
    }
}

#[tokio::test]
async fn mail_trust_reads_only_the_requested_owner_record_and_changes_it_with_the_index() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let first = "a".repeat(32);
    let second = "b".repeat(32);
    let index = json!({"encryptedTrust":"SYNTHETIC-index","expectedEncryptedTrust":null,"records":[
        {"recordId":first,"encryptedRecord":"SYNTHETIC-one"},
        {"recordId":second,"encryptedRecord":"SYNTHETIC-two"}
    ]});
    ok(owner.put(PATH, index).await.expect_status(200));
    let only_index: MailTrust = ok(owner.get(PATH).await.dto());
    assert_eq!(
        only_index.encrypted_trust.as_deref(),
        Some("SYNTHETIC-index")
    );
    let fetch_one = json!({"recordId":first});
    let one: MailTrustRecord = ok(owner.post(RECORD, fetch_one.clone()).await.dto());
    assert_eq!(one.encrypted_record, "SYNTHETIC-one");
    ok(other
        .post(RECORD, fetch_one.clone())
        .await
        .expect_status(404));
    expect_unknown_field(
        &other
            .post(RECORD, json!({"recordId":first,"userId":owner.id}))
            .await,
        "userId",
    );
    ok(other.put(PATH,json!({"encryptedTrust":"SYNTHETIC-other","expectedEncryptedTrust":null,"records":[{"recordId":first}]})).await.expect_status(409));
    for (records, status) in [
        (json!([{"recordId":first},{"recordId":first}]), 400),
        (
            json!([{"recordId":first,"encryptedRecord":"SYNTHETIC-replacement"}]),
            409,
        ),
        (json!([{"recordId":"c".repeat(32)}]), 409),
    ] {
        ok(owner.put(PATH,json!({"encryptedTrust":"SYNTHETIC-invalid","expectedEncryptedTrust":"SYNTHETIC-index","records":records})).await.expect_status(status));
    }
    let rotate = json!({"encryptedTrust":"SYNTHETIC-new-index","expectedEncryptedTrust":"SYNTHETIC-index",
        "records":[{"recordId":second},{"recordId":"c".repeat(32),"encryptedRecord":"SYNTHETIC-three"}]});
    ok(owner.put(PATH, rotate.clone()).await.expect_status(200));
    ok(owner.put(PATH, rotate).await.expect_status(409));
    ok(owner.post(RECORD, fetch_one).await.expect_status(404));
    let two: MailTrustRecord = ok(owner.post(RECORD, json!({"recordId":second})).await.dto());
    assert_eq!(two.encrypted_record, "SYNTHETIC-two");
    ok(owner.put(PATH,json!({"encryptedTrust":"SYNTHETIC-reset","expectedEncryptedTrust":"SYNTHETIC-new-index","records":[]})).await.expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM user_mail_trust_record WHERE user_id=$1",
            &owner.id
        )
        .await,
        0
    );
}
