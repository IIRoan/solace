use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // A replaced key is removed with its old id. Deleting the account cascades through user_mail_trust.
        manager.get_connection().execute_unprepared(
            "CREATE TABLE user_mail_trust_record (
                user_id TEXT NOT NULL REFERENCES user_mail_trust(user_id) ON UPDATE CASCADE ON DELETE CASCADE,
                record_id TEXT NOT NULL,
                encrypted_record TEXT NOT NULL,
                PRIMARY KEY (user_id, record_id)
            )"
        ).await?;
        Ok(())
    }
}
