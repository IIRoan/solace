use sea_orm_migration::prelude::*;

/// Keeps every row: a repeat gets an id no passkey answers to and a name that says so, and its owner adds it again.
const UNIQUE: &str = r#"
LOCK TABLE passkey IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE repeats integer;
BEGIN
  WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY "credentialID" ORDER BY "createdAt" NULLS LAST, id) AS place FROM passkey
  )
  UPDATE passkey SET
    "credentialID" = rtrim(translate(encode(sha256(convert_to(passkey.id, 'UTF8')), 'base64'), '+/', '-_'), '='),
    name = left(coalesce(name, 'Passkey'), 60) || ' (stopped working, add it again)'
  FROM ranked WHERE ranked.id = passkey.id AND ranked.place > 1;
  GET DIAGNOSTICS repeats = ROW_COUNT;
  IF repeats > 0 THEN
    RAISE WARNING 'passkeys sharing a credential id: %', repeats;
  END IF;
END $$;
CREATE UNIQUE INDEX "passkey_credentialID_key" ON passkey ("credentialID");
"#;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager.get_connection().execute_unprepared(UNIQUE).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::ConnectionTrait;

    #[tokio::test]
    async fn a_repeated_credential_keeps_its_oldest_passkey_and_every_row() {
        let scratch = crate::db::scratch::ScratchDatabase::empty().await;
        crate::db::migrations::migrate(&scratch.db).await.unwrap();
        scratch
            .db
            .execute_unprepared(
                r#"
DROP INDEX "passkey_credentialID_key";
INSERT INTO "user" (id, name, email, updated_at) VALUES
  ('one', 'Test', 'one@solace.test', now()), ('two', 'Test', 'two@solace.test', now());
INSERT INTO passkey (id, name, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp", "createdAt") VALUES
  ('later', 'Laptop', 'key', 'two', 'shared', 0, 'singleDevice', false, '2026-02-01'),
  ('first', 'Phone', 'key', 'one', 'shared', 0, 'singleDevice', false, '2026-01-01'),
  ('undated', NULL, 'key', 'one', 'shared', 0, 'singleDevice', false, NULL),
  ('alone', 'Tablet', 'key', 'one', 'own', 0, 'singleDevice', false, '2026-03-01');
"#,
            )
            .await
            .unwrap();

        Migration
            .up(&SchemaManager::new(&scratch.db))
            .await
            .unwrap();

        let rows = scratch
            .db
            .query_all_raw(sea_orm::Statement::from_string(
                sea_orm::DbBackend::Postgres,
                r#"SELECT id, name, "credentialID" AS credential FROM passkey ORDER BY id"#,
            ))
            .await
            .unwrap();
        let rows: Vec<(String, String, String)> = rows
            .iter()
            .map(|row| {
                let text = |column| row.try_get("", column).unwrap();
                (text("id"), text("name"), text("credential"))
            })
            .collect();
        let named: Vec<_> = rows
            .iter()
            .map(|(id, name, _)| (id.as_str(), name.as_str()))
            .collect();
        assert_eq!(
            named,
            [
                ("alone", "Tablet"),
                ("first", "Phone"),
                ("later", "Laptop (stopped working, add it again)"),
                ("undated", "Passkey (stopped working, add it again)"),
            ]
        );
        assert_eq!((rows[0].2.as_str(), rows[1].2.as_str()), ("own", "shared"));
        assert!(rows[2..].iter().all(|(_, _, id)| id.len() == 43));
        assert_ne!(rows[2].2, rows[3].2);
    }
}
