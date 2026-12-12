use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager.get_connection().execute_unprepared(r#"
            CREATE TABLE account_deletion (
                user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
                created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            DELETE FROM notification_log l WHERE NOT EXISTS (SELECT 1 FROM "user" u WHERE u.id = l.user_id);
            ALTER TABLE notification_log ADD CONSTRAINT notification_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE;
            CREATE TABLE notification_push_delivery (
                job_id TEXT NOT NULL REFERENCES notification_job(id) ON DELETE CASCADE,
                token_hash TEXT NOT NULL,
                PRIMARY KEY (job_id, token_hash)
            );
        "#).await?;
        Ok(())
    }
}
