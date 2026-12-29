//! Schema migrations, applied in order by the release step (`solace-server migrate`) and recorded in `seaql_migrations`; each runs in its own transaction.

mod m20260928_150000_prisma_baseline;
mod m20261028_120000_encrypted_only_content;
mod m20261029_120000_drop_unused_storage;
mod m20261030_120000_encrypted_settings_preferences;
mod m20261030_130000_sealed_reminder_lead;
mod m20261106_121932_clear_search_tokens;
mod m20261110_085151_discard_search_tokens;
mod m20261110_160000_encrypted_mail_trust;
mod m20261110_170000_mail_policy_monitor;
mod m20261114_190556_sealed_feed_url;
mod m20261114_190718_event_trash;
mod m20261115_113752_password_envelope_argon2id;
mod m20261115_113835_blank_server_device_key_copies;
mod m20261115_123334_user_recovery_kit;
mod m20261204_120000_retained_content_metadata;
mod m20261206_120000_lists;
mod m20261207_130227_list_shares;
mod m20261207_134208_list_share_settings;
mod m20261212_150000_audit_lifecycle;
mod m20261214_142622_mail_trust_records;
mod m20261224_160000_mail_masked_addresses;
mod m20261225_214500_zone_recurring_rules;
mod m20261225_214600_invitation_versions;
mod m20261225_214622_unique_passkey_credentials;
mod m20261227_021845_drop_calendar_sync_log;
mod m20261229_120000_profile_picture;

use std::collections::HashSet;

use sea_orm::{ConnectionTrait, DatabaseConnection, DbErr, EntityTrait, TransactionTrait};
use sea_orm_migration::{MigrationTrait, MigratorTrait, SchemaManager, seaql_migrations};

/// The advisory lock every migration runner takes, so the API and the worker starting together apply each migration once.
const MIGRATION_LOCK: i64 = 0x736f_6c61_6365;

pub struct Migrator;

#[sea_orm_migration::async_trait::async_trait]
impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20260928_150000_prisma_baseline::Migration),
            Box::new(m20261028_120000_encrypted_only_content::Migration),
            Box::new(m20261029_120000_drop_unused_storage::Migration),
            Box::new(m20261030_120000_encrypted_settings_preferences::Migration),
            Box::new(m20261030_130000_sealed_reminder_lead::Migration),
            Box::new(m20261110_160000_encrypted_mail_trust::Migration),
            Box::new(m20261110_170000_mail_policy_monitor::Migration),
            // These keep their original names because databases may have recorded them; they apply after the shipped mail migrations.
            Box::new(m20261106_121932_clear_search_tokens::Migration),
            Box::new(m20261110_085151_discard_search_tokens::Migration),
            Box::new(m20261114_190556_sealed_feed_url::Migration),
            Box::new(m20261114_190718_event_trash::Migration),
            Box::new(m20261115_113752_password_envelope_argon2id::Migration),
            Box::new(m20261115_113835_blank_server_device_key_copies::Migration),
            Box::new(m20261115_123334_user_recovery_kit::Migration),
            Box::new(m20261204_120000_retained_content_metadata::Migration),
            Box::new(m20261206_120000_lists::Migration),
            Box::new(m20261207_130227_list_shares::Migration),
            Box::new(m20261207_134208_list_share_settings::Migration),
            Box::new(m20261212_150000_audit_lifecycle::Migration),
            Box::new(m20261214_142622_mail_trust_records::Migration),
            Box::new(m20261224_160000_mail_masked_addresses::Migration),
            Box::new(m20261225_214500_zone_recurring_rules::Migration),
            Box::new(m20261225_214600_invitation_versions::Migration),
            Box::new(m20261225_214622_unique_passkey_credentials::Migration),
            Box::new(m20261227_021845_drop_calendar_sync_log::Migration),
            Box::new(m20261229_120000_profile_picture::Migration),
        ]
    }
}

/// Applies the pending migrations; a second runner waits for the first, then finds nothing left to do.
pub async fn migrate(db: &DatabaseConnection) -> Result<(), DbErr> {
    // A transaction-scoped lock ends with this transaction, so a failed or dropped run never leaves it held.
    let lock = db.begin().await?;
    lock.execute_unprepared(&format!("SELECT pg_advisory_xact_lock({MIGRATION_LOCK})"))
        .await?;
    let migrated = Migrator::up(db, None).await;
    lock.commit().await?;
    migrated
}

/// Waits until the release step has applied every migration this build knows; newer ones are fine, so a rolled-back build still starts.
pub async fn await_migrations(db: &DatabaseConnection) -> Result<(), DbErr> {
    let mut announced = false;
    loop {
        let applied: HashSet<String> =
            if SchemaManager::new(db).has_table("seaql_migrations").await? {
                seaql_migrations::Entity::find()
                    .all(db)
                    .await?
                    .into_iter()
                    .map(|row| row.version)
                    .collect()
            } else {
                HashSet::new()
            };
        let pending = Migrator::migrations()
            .iter()
            .filter(|migration| !applied.contains(migration.name()))
            .count();
        if pending == 0 {
            return Ok(());
        }
        if !announced {
            tracing::info!(pending, "Waiting for the release to apply migrations");
            announced = true;
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use sea_orm::{Database, Statement};

    use super::*;
    use crate::db::scratch::ScratchDatabase;

    /// Columns and indexes outside the two migration histories, which is everything the migrations change.
    async fn schema(db: &DatabaseConnection) -> Vec<String> {
        let rows = db
            .query_all_raw(Statement::from_string(
                sea_orm::DbBackend::Postgres,
                "SELECT concat_ws(' ', table_name, column_name, data_type, is_nullable, column_default) AS line
                   FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('_prisma_migrations', 'seaql_migrations')
                 UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename NOT IN ('_prisma_migrations', 'seaql_migrations')
                 ORDER BY 1",
            ))
            .await
            .unwrap();
        rows.iter()
            .map(|row| row.try_get("", "line").unwrap())
            .collect()
    }

    async fn prisma_history(db: &DatabaseConnection, last: &str) {
        db.execute_unprepared(&format!(
            r#"CREATE TABLE "_prisma_migrations" ("migration_name" text, "finished_at" timestamptz, "rolled_back_at" timestamptz);
               INSERT INTO "_prisma_migrations" VALUES ('{last}', now(), NULL);"#
        ))
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_database_prisma_migrated_ends_up_with_the_same_schema_as_a_new_one() {
        let new = ScratchDatabase::empty().await;
        migrate(&new.db).await.unwrap();
        let production = ScratchDatabase::empty().await;
        // Production's schema came from Prisma, which recorded every migration it applied.
        production
            .db
            .execute_unprepared(include_str!(
                "migrations/m20260928_150000_prisma_baseline.sql"
            ))
            .await
            .unwrap();
        prisma_history(&production.db, "20260928150000_add_pending_avatar_id").await;

        migrate(&production.db).await.unwrap();

        assert_eq!(schema(&production.db).await, schema(&new.db).await);
    }

    #[tokio::test]
    async fn a_database_prisma_left_short_of_the_baseline_is_refused() {
        let stale = ScratchDatabase::empty().await;
        prisma_history(&stale.db, "20260928140000_add_user_avatar_id").await;

        let error = migrate(&stale.db).await.unwrap_err();

        assert!(
            error.to_string().contains("Prisma never applied"),
            "{error}"
        );
        assert!(schema(&stale.db).await.is_empty());
    }

    #[tokio::test]
    async fn serving_processes_wait_until_the_release_step_migrates() {
        let scratch = ScratchDatabase::empty().await;
        let waiting = tokio::spawn({
            let db = scratch.db.clone();
            async move { await_migrations(&db).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(
            !waiting.is_finished(),
            "nothing serves before the schema is current"
        );
        migrate(&scratch.db).await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(10), waiting)
            .await
            .expect("it notices the release")
            .unwrap()
            .unwrap();
        // A newer release's migration, which this build does not know, must not stop it from starting.
        scratch
            .db
            .execute_unprepared(
                "INSERT INTO seaql_migrations (version, applied_at) VALUES ('m29991231_000000_from_a_newer_release', 0)",
            )
            .await
            .unwrap();
        await_migrations(&scratch.db).await.unwrap();
    }

    #[tokio::test]
    async fn two_runners_starting_together_apply_each_migration_once() {
        let scratch = ScratchDatabase::empty().await;
        let other = Database::connect(&scratch.url).await.unwrap();

        let (first, second) = tokio::join!(migrate(&scratch.db), migrate(&other));

        first.unwrap();
        second.unwrap();
        let applied = Migrator::get_applied_migrations(&scratch.db).await.unwrap();
        assert_eq!(applied.len(), Migrator::migrations().len());
        let _ = other.close().await;
    }

    /// The search-token retirements, which databases migrated by earlier releases have never applied.
    const RETIREMENTS: [&str; 2] = [
        "m20261106_121932_clear_search_tokens",
        "m20261110_085151_discard_search_tokens",
    ];

    async fn history(db: &DatabaseConnection) -> Vec<(String, i64)> {
        let mut rows: Vec<_> = Migrator::get_migration_models(db)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.version, row.applied_at))
            .collect();
        rows.sort();
        rows
    }

    async fn tokens(db: &DatabaseConnection, table: &str) -> Vec<Option<String>> {
        db.query_all_raw(Statement::from_string(
            sea_orm::DbBackend::Postgres,
            format!("SELECT blind_index_tokens FROM {table} ORDER BY id"),
        ))
        .await
        .unwrap()
        .iter()
        .map(|row| row.try_get("", "blind_index_tokens").unwrap())
        .collect()
    }

    #[tokio::test]
    async fn an_earlier_release_database_gains_the_token_retirements_and_keeps_its_history() {
        use sea_orm::{ActiveModelTrait, Set};
        use sea_orm_migration::{SchemaManager, seaql_migrations};

        let scratch = ScratchDatabase::empty().await;
        // Recreate that release's history by name: every other migration applied and recorded, each with its own timestamp.
        Migrator::install(&scratch.db).await.unwrap();
        let manager = SchemaManager::new(&scratch.db);
        for (index, migration) in Migrator::migrations().iter().enumerate() {
            if RETIREMENTS.contains(&migration.name()) {
                continue;
            }
            migration.up(&manager).await.unwrap();
            seaql_migrations::ActiveModel {
                version: Set(migration.name().to_owned()),
                applied_at: Set(1_000 + i64::try_from(index).unwrap()),
            }
            .insert(&scratch.db)
            .await
            .unwrap();
        }
        let before = history(&scratch.db).await;
        assert!(
            before
                .iter()
                .all(|(version, _)| !RETIREMENTS.contains(&version.as_str()))
        );
        for shipped in [
            "m20261110_160000_encrypted_mail_trust",
            "m20261110_170000_mail_policy_monitor",
        ] {
            assert!(
                before.iter().any(|(version, _)| version == shipped),
                "{shipped} missing from the earlier history"
            );
        }
        scratch
            .db
            .execute_unprepared(
                r#"
INSERT INTO "user" (id, name, email, updated_at) VALUES ('owner', 'Test', 'owner@solace.test', now());
INSERT INTO calendar (id, name, color, user_id, updated_at, blind_index_tokens)
VALUES ('calendar', '', 'blue', 'owner', now(), '["old"]');
INSERT INTO calendar_event (id, title, start, "end", calendar_id, user_id, updated_at, blind_index_tokens)
VALUES ('event', '', now(), now(), 'calendar', 'owner', now(), '["old"]');
INSERT INTO event_category (id, name, color, user_id, updated_at, blind_index_tokens)
VALUES ('category', '', 'blue', 'owner', now(), '["old"]');
"#,
            )
            .await
            .unwrap();

        migrate(&scratch.db).await.unwrap();

        let after = history(&scratch.db).await;
        assert_eq!(after.len(), Migrator::migrations().len());
        for entry in &before {
            assert!(after.contains(entry), "history lost or rewrote {entry:?}");
        }
        for name in RETIREMENTS {
            assert!(
                after.iter().any(|(version, _)| version == name),
                "{name} not recorded"
            );
        }
        // Read before any later write, so the trigger cannot stand in for the purge.
        for table in ["calendar", "calendar_event", "event_category"] {
            let values = tokens(&scratch.db, table).await;
            assert!(
                !values.is_empty() && values.iter().all(Option::is_none),
                "{table} kept tokens after the upgrade: {values:?}"
            );
        }
        // The trigger also discards any an older API instance writes afterwards.
        scratch
            .db
            .execute_unprepared(
                r#"
UPDATE calendar SET blind_index_tokens = '["late"]';
INSERT INTO calendar_event (id, title, start, "end", calendar_id, user_id, updated_at, blind_index_tokens)
VALUES ('later', '', now(), now(), 'calendar', 'owner', now(), '["late"]');
UPDATE event_category SET blind_index_tokens = '["late"]';
"#,
            )
            .await
            .unwrap();
        for table in ["calendar", "calendar_event", "event_category"] {
            let values = tokens(&scratch.db, table).await;
            assert!(
                !values.is_empty() && values.iter().all(Option::is_none),
                "{table}: {values:?}"
            );
        }

        migrate(&scratch.db).await.unwrap();
        assert_eq!(history(&scratch.db).await, after);
    }

    #[tokio::test]
    async fn server_device_key_copies_go_only_where_an_envelope_can_open_the_account() {
        let scratch = ScratchDatabase::empty().await;
        migrate(&scratch.db).await.unwrap();
        scratch
            .db
            .execute_unprepared(
                r#"
INSERT INTO "user" (id, name, email, updated_at) VALUES
  ('enveloped', 'Test', 'enveloped@solace.test', now()),
  ('device-only', 'Test', 'device-only@solace.test', now());
INSERT INTO user_encryption_password (id, user_id, kdf_salt, wrapped_account_key, wrapped_search_key, updated_at)
VALUES ('envelope', 'enveloped', 'salt', 'account', 'search', now());
INSERT INTO user_encryption_device (id, user_id, device_id, public_key, wrapped_account_key, wrapped_search_key, updated_at) VALUES
  ('a', 'enveloped', 'phone', 'public', 'account', 'search', now()),
  ('b', 'device-only', 'phone', 'public', 'account', 'search', now());
"#,
            )
            .await
            .unwrap();

        m20261115_113835_blank_server_device_key_copies::Migration
            .up(&sea_orm_migration::SchemaManager::new(&scratch.db))
            .await
            .unwrap();

        let rows = scratch
            .db
            .query_all_raw(Statement::from_string(
                sea_orm::DbBackend::Postgres,
                "SELECT user_id || ':' || wrapped_account_key || ':' || wrapped_search_key AS line FROM user_encryption_device ORDER BY id",
            ))
            .await
            .unwrap();
        let lines: Vec<String> = rows
            .iter()
            .map(|row| row.try_get("", "line").unwrap())
            .collect();
        assert_eq!(lines, ["enveloped::", "device-only:account:search"]);
    }
}
