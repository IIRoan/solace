use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // Each member keeps the shared list's key sealed with their own account key; a shared idea belongs to the list, not to whoever wrote it.
        manager
            .get_connection()
            .execute_unprepared(
                r#"
CREATE TABLE list_share (id TEXT PRIMARY KEY, ended_at TIMESTAMP(3), created_at TIMESTAMP(3) NOT NULL, updated_at TIMESTAMP(3) NOT NULL);
CREATE TABLE list_share_member (user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, share_id TEXT NOT NULL REFERENCES list_share(id) ON UPDATE CASCADE ON DELETE CASCADE, encrypted_key TEXT NOT NULL, encryption_key_version INTEGER NOT NULL, created_at TIMESTAMP(3) NOT NULL, updated_at TIMESTAMP(3) NOT NULL);
CREATE INDEX list_share_member_share_id_idx ON list_share_member (share_id);
CREATE TABLE list_share_invite (id TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES list_share(id) ON UPDATE CASCADE ON DELETE CASCADE, inviter_id TEXT NOT NULL REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, sealed_key TEXT NOT NULL, expires_at TIMESTAMP(3) NOT NULL, created_at TIMESTAMP(3) NOT NULL);
CREATE INDEX list_share_invite_share_id_idx ON list_share_invite (share_id);
CREATE INDEX list_share_invite_inviter_id_idx ON list_share_invite (inviter_id);
ALTER TABLE list_item ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE list_item ADD COLUMN share_id TEXT REFERENCES list_share(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE list_item ADD CONSTRAINT list_item_owner_check CHECK ((user_id IS NULL) <> (share_id IS NULL));
CREATE INDEX list_item_share_id_idx ON list_item (share_id);
"#,
            )
            .await?;
        Ok(())
    }
}
