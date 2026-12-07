use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // A shared list's sections, sealed on the device with the list key.
        manager
            .get_connection()
            .execute_unprepared("ALTER TABLE list_share ADD COLUMN encrypted_settings TEXT;")
            .await?;
        Ok(())
    }
}
