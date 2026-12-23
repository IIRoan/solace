//! Lists, mail key history, key wrappers and the operator's totals across accounts.

use solace_api_tests::seed::fake_b64url;
use solace_api_types::e2ee::RetainedContent;

use super::*;

/// What surrounds the ciphertext in a written envelope.
const ENVELOPE: usize = 75;

/// The envelope exactly as every client writes it, with `size` ciphertext characters.
fn written(version: u8, size: usize) -> String {
    let seed = fake_b64url(48);
    let ciphertext: String = seed.chars().cycle().take(size).collect();
    format!(
        r#"{{"version":{version},"algorithm":"AES-GCM","iv":"{}","ciphertext":"{ciphertext}"}}"#,
        &seed[..16]
    )
}

fn resealed(row: &RetainedContent) -> Value {
    let mut request = body(row);
    request["encryptedContent"] =
        serde_json::from_str(&written(2, row.encrypted_content.len() - ENVELOPE))
            .expect("envelope");
    request
}

async fn idea(app: &TestApp, owner: &TestUser, id: &str, content: &str) {
    sqlx::query("INSERT INTO list_item (id, user_id, encrypted_content, encryption_key_version, created_at, updated_at) VALUES ($1, $2, $3, 1, now(), now())")
        .bind(id)
        .bind(&owner.id)
        .bind(content)
        .execute(&app.db)
        .await
        .expect("synthetic idea");
}

fn count_of(report: &RetainedContentInventory, kind: &str) -> (i64, i64, i64) {
    let count = report
        .counts
        .iter()
        .find(|count| count.kind == kind)
        .expect("counted kind");
    (count.total, count.generation_one, count.unclassified)
}

async fn put(user: &mut TestUser, request: Value, status: u16) {
    ok(user
        .agent
        .send(Method::PUT, PATH, Some(request), &HEADERS)
        .await
        .and_then(|response| response.expect_status(status)));
}

#[tokio::test]
async fn own_ideas_and_the_list_key_reseal_while_shared_ideas_stay_with_their_list() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    let share = hex(16);
    sqlx::query("INSERT INTO list_share (id, created_at, updated_at) VALUES ($1, now(), now())")
        .bind(&share)
        .execute(&app.db)
        .await
        .expect("synthetic shared list");
    sqlx::query("INSERT INTO list_share_member (user_id, share_id, encrypted_key, encryption_key_version, created_at, updated_at) VALUES ($1, $2, $3, 1, now(), now())")
        .bind(&owner.id)
        .bind(&share)
        .bind(written(1, 96))
        .execute(&app.db)
        .await
        .expect("sealed list key");
    let own = hex(16);
    idea(&app, &owner, &own, &written(1, 96)).await;
    let shared = hex(16);
    idea(&app, &owner, &shared, &written(1, 96)).await;
    sqlx::query("UPDATE list_item SET share_id = $2, user_id = NULL WHERE id = $1")
        .bind(&shared)
        .bind(&share)
        .execute(&app.db)
        .await
        .expect("shared idea");
    idea(&app, &owner, &hex(16), &written(2, 96)).await;
    idea(&app, &owner, &hex(16), "not an envelope").await;
    migrate(&app, &owner).await;
    migrate(&app, &other).await;

    let report = inventory(&mut owner).await;
    assert_eq!(count_of(&report, "listItems"), (3, 1, 1));
    assert_eq!(count_of(&report, "listShareKeys"), (1, 1, 0));
    let kinds: Vec<_> = report
        .batch
        .iter()
        .map(|row| (row.kind, row.id.as_str()))
        .collect();
    assert_eq!(
        kinds,
        [
            (RetainedContentKind::ListItem, own.as_str()),
            (RetainedContentKind::ListShareKey, share.as_str())
        ]
    );
    let metadata = "SELECT jsonb_build_array((SELECT to_jsonb(i) - 'encrypted_content' FROM list_item i WHERE id = $1), (SELECT to_jsonb(m) - 'encrypted_key' FROM list_share_member m WHERE user_id = $2))";
    let before: Value = sqlx::query_scalar(metadata)
        .bind(&own)
        .bind(&owner.id)
        .fetch_one(&app.db)
        .await
        .expect("metadata");
    for row in &report.batch {
        put(&mut other, resealed(row), 409).await;
        put(&mut owner, resealed(row), 200).await;
        put(&mut owner, resealed(row), 409).await;
    }
    let after: Value = sqlx::query_scalar(metadata)
        .bind(&own)
        .bind(&owner.id)
        .fetch_one(&app.db)
        .await
        .expect("metadata");
    assert_eq!(
        before, after,
        "an edit elsewhere still matches the idea's updatedAt"
    );
    let report = inventory(&mut owner).await;
    assert!(report.batch.is_empty());
    assert_eq!(count_of(&report, "listItems"), (3, 0, 1));
    assert_eq!(count_of(&report, "listShareKeys"), (1, 0, 0));
}

#[tokio::test]
async fn an_idea_moved_into_a_shared_list_is_never_replaced_by_a_late_reseal() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let id = hex(16);
    let content = written(1, 96);
    idea(&app, &owner, &id, &content).await;
    migrate(&app, &owner).await;
    let row = inventory(&mut owner).await.batch.remove(0);
    let share = hex(16);
    sqlx::query("INSERT INTO list_share (id, created_at, updated_at) VALUES ($1, now(), now())")
        .bind(&share)
        .execute(&app.db)
        .await
        .expect("synthetic shared list");
    sqlx::query("UPDATE list_item SET share_id = $2, user_id = NULL WHERE id = $1")
        .bind(&id)
        .bind(&share)
        .execute(&app.db)
        .await
        .expect("moved idea");
    put(&mut owner, resealed(&row), 409).await;
    let stored: String =
        sqlx::query_scalar("SELECT encrypted_content FROM list_item WHERE id = $1")
            .bind(&id)
            .fetch_one(&app.db)
            .await
            .expect("stored idea");
    assert_eq!(stored, content);
}

#[tokio::test]
async fn ideas_with_pictures_page_by_size_up_to_their_own_limit() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut ids: Vec<String> = (0..4).map(|_| hex(16)).collect();
    ids.sort();
    // The first idea is exactly as large as Lists accepts.
    for (id, size) in ids
        .iter()
        .zip([524_288 - ENVELOPE, 300_000, 200_000, 300_000])
    {
        idea(&app, &owner, id, &written(1, size)).await;
    }
    // A damaged one over the limit sorts first and must not end the list there.
    idea(&app, &owner, &"0".repeat(32), &written(1, 524_288)).await;
    migrate(&app, &owner).await;
    let mut seen = Vec::new();
    let mut path = PATH.to_owned();
    let mut pages = 0;
    loop {
        let report: RetainedContentInventory = ok(owner
            .agent
            .send(Method::GET, &path, None, &HEADERS)
            .await
            .and_then(|response| response.expect_status(200))
            .and_then(|response| response.dto()));
        pages += 1;
        assert!(
            report
                .batch
                .iter()
                .map(|row| row.encrypted_content.len())
                .sum::<usize>()
                <= 524_288
        );
        for row in &report.batch {
            seen.push(row.id.clone());
            put(&mut owner, resealed(row), 200).await;
        }
        let Some(cursor) = report.next_cursor else {
            break;
        };
        path = format!("{PATH}?afterKind=listItem&afterId={}", cursor.id);
    }
    assert_eq!((seen, pages), (ids, 3));
    let report = inventory(&mut owner).await;
    assert_eq!(count_of(&report, "listItems"), (5, 1, 0));
    let mut small = resealed(&RetainedContent {
        kind: RetainedContentKind::CalendarName,
        id: hex(12),
        encrypted_content: written(1, 70_000),
        encryption_key_version: 1,
        event_id: None,
    });
    small["expectedEncryptedContent"] = json!(written(1, 96));
    put(&mut owner, small, 400).await;
}

#[tokio::test]
async fn mail_history_and_every_wrapper_are_counted_without_offering_their_ciphertext() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    sqlx::query("INSERT INTO user_mail_trust (user_id, encrypted_trust) VALUES ($1, $2)")
        .bind(&owner.id)
        .bind(format!("mt1.{}", written(1, 96)))
        .execute(&app.db)
        .await
        .expect("key history");
    for (record, content) in [
        (hex(16), written(1, 96)),
        (hex(16), written(2, 96)),
        (hex(16), "mt2.later".into()),
    ] {
        sqlx::query("INSERT INTO user_mail_trust_record (user_id, record_id, encrypted_record) VALUES ($1, $2, $3)")
            .bind(&owner.id)
            .bind(record)
            .bind(content)
            .execute(&app.db)
            .await
            .expect("key record");
    }
    migrate(&app, &owner).await;
    sqlx::query(
        "UPDATE user_encryption_password SET kdf_algorithm = 'PBKDF2-SHA-256' WHERE user_id = $1",
    )
    .bind(&owner.id)
    .execute(&app.db)
    .await
    .expect("older envelope");
    sqlx::query("INSERT INTO user_recovery_kit (user_id, auth_key_hash, wrapped_account_key, wrapped_search_key, key_version, created_at) VALUES ($1, 'rk2:older', 'wrapped', 'wrapped', 2, now())")
        .bind(&owner.id)
        .execute(&app.db)
        .await
        .expect("older kit");
    let report = inventory(&mut owner).await;
    assert_eq!(count_of(&report, "mailTrustDirectory"), (1, 1, 0));
    assert_eq!(count_of(&report, "mailTrustRecords"), (3, 1, 1));
    assert_eq!(count_of(&report, "mailVaultSecret"), (0, 0, 0));
    assert!(report.batch.is_empty());
    let readers: Vec<_> = report
        .readers
        .iter()
        .map(|count| (count.reader.as_str(), count.total, count.dependents))
        .collect();
    assert_eq!(
        readers,
        [
            ("passwordEnvelopeRootOne", 1, 0),
            ("passwordEnvelopePbkdf2", 1, 1),
            ("recoveryKitRootOne", 1, 0),
            ("recoveryKitOldVerifier", 1, 1),
            ("deviceRsaCopy", 0, 0),
            ("mailVaultOne", 0, 0),
            ("mailVaultTwo", 0, 0),
            ("mailVaultLowCostKdf", 0, 0),
            ("unboundLiveEvent", 0, 0),
            ("unboundTrashEvent", 0, 0),
        ]
    );
}

#[tokio::test]
async fn operator_totals_cover_every_account_and_name_none() {
    // These totals read the whole database, so no other test may share it.
    let app = TestApp::spawn_with_config(|_| {}).await;
    let mut first = app.user().await;
    let second = app.user().await;
    create_calendar(&mut first, "blue").await;
    let (one, two) = (hex(16), hex(16));
    idea(&app, &first, &one, &written(1, 96)).await;
    idea(&app, &second, &two, &written(2, 96)).await;
    // Both name the current key at their start, but one names another key at its end and the other lost its end.
    let whole = written(2, 96);
    let ending = whole.replace(r#""}"#, r#"","version":1}"#);
    idea(&app, &second, &hex(16), &ending).await;
    idea(&app, &second, &hex(16), &whole[..whole.len() - 8]).await;
    migrate(&app, &first).await;
    // A mailbox linked to no account can still hold a vault only the oldest readers open.
    let mailbox = hex(12);
    let mislabelled = hex(12);
    for (mailbox, vault_version, label) in [
        (&mailbox, 1, "e2ee-account-key-v1"),
        (&mislabelled, 3, "e2ee-account-key-v2"),
    ] {
        sqlx::query("INSERT INTO mail_directory_entry (id, email, local_part, domain, stalwart_account_id, stalwart_domain_id, public_key_armored, public_key_fingerprint, created_at, updated_at) VALUES ($1, $1 || '@solace.test', $1, 'solace.test', $1, 'domain', 'synthetic key', 'SYNTHETIC', now(), now())")
        .bind(mailbox)
        .execute(&app.db)
        .await
        .expect("mailbox without an account");
        sqlx::query("INSERT INTO mail_vault_backup (id, directory_entry_id, vault_version, encrypted_vault_b64, kdf, kdf_salt_b64, kdf_memory_kib, kdf_iterations, kdf_parallelism, wrapped_secret, wrap_algorithm, created_at, updated_at) VALUES ($1, $1, $2, 'synthetic', 'argon2id', 'synthetic', 65536, 3, 1, $3, $4, now(), now())")
        .bind(mailbox)
        .bind(vault_version)
        .bind(written(1, 96))
        .bind(label)
        .execute(&app.db)
        .await
        .expect("its vault");
    }
    let db = solace_server::db::connect(&app.database_url, 1)
        .await
        .expect("database");
    let totals = solace_server::e2ee::retained::totals(&db)
        .await
        .expect("totals");
    let accounts: i64 = sqlx::query_scalar(r#"SELECT count(*) FROM "user""#)
        .fetch_one(&app.db)
        .await
        .expect("accounts");
    assert_eq!(totals["accounts"], json!(accounts));
    assert_eq!(
        totals["content"]["listItems"],
        json!({"total": 4, "generationOne": 1, "unclassified": 2})
    );
    assert_eq!(totals["content"]["calendarName"]["generationOne"], json!(1));
    assert_eq!(
        totals["readers"]["passwordEnvelopeRootOne"],
        json!({"total": 1, "dependents": 0})
    );
    assert_eq!(
        totals["readers"]["mailVaultOne"],
        json!({"total": 2, "dependents": 1})
    );
    // The second secret needs the earlier key although its label names the current one.
    assert_eq!(
        totals["content"]["mailVaultSecret"],
        json!({"total": 2, "generationOne": 1, "unclassified": 1})
    );
    let printed = totals.to_string();
    for private in [
        &first.id,
        &second.id,
        &one,
        &two,
        &first.email,
        &mailbox,
        &mislabelled,
    ] {
        assert!(!printed.contains(private.as_str()));
    }
}
