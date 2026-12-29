use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // WebP does not compress further, so its bytes are stored as they are.
        manager
            .get_connection()
            .execute_unprepared(
                r#"
CREATE TABLE profile_picture (avatar_id TEXT NOT NULL, size INTEGER NOT NULL, user_id TEXT NOT NULL REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, webp BYTEA NOT NULL, PRIMARY KEY (avatar_id, size));
CREATE INDEX profile_picture_user_id_idx ON profile_picture (user_id);
ALTER TABLE profile_picture ALTER COLUMN webp SET STORAGE EXTERNAL;
"#,
            )
            .await?;
        Ok(())
    }
}
