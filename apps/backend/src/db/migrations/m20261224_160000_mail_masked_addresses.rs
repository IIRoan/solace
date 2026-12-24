use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // A used name outlives its address and account, without naming either, so nobody else is ever given it.
        manager
            .get_connection()
            .execute_unprepared(
                r#"
CREATE TABLE mail_masked_address_name (email TEXT PRIMARY KEY);
CREATE TABLE mail_masked_address (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, email TEXT NOT NULL UNIQUE, encrypted_details TEXT, enabled BOOLEAN NOT NULL, expires_at TIMESTAMP(3), created_at TIMESTAMP(3) NOT NULL, updated_at TIMESTAMP(3) NOT NULL);
CREATE INDEX mail_masked_address_user_id_idx ON mail_masked_address (user_id);
ALTER TABLE mail_directory_entry ADD COLUMN masked_checked_at TIMESTAMP(3);
"#,
            )
            .await?;
        Ok(())
    }
}
