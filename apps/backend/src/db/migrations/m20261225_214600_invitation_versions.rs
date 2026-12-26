use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // SEQUENCE and DTSTAMP of the mail an invitation copy was last changed by, unknown for the copies that exist.
        manager
            .get_connection()
            .execute_unprepared(
                "ALTER TABLE calendar_event ADD COLUMN invitation_sequence BIGINT, ADD COLUMN invitation_stamp TIMESTAMP(3)",
            )
            .await?;
        Ok(())
    }
}
