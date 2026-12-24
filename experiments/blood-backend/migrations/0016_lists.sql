CREATE TABLE list_access (user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, granted_at TIMESTAMP(3) NOT NULL);
CREATE TABLE list_item (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user"(id) ON UPDATE CASCADE ON DELETE CASCADE, encrypted_content TEXT NOT NULL, encryption_key_version INTEGER NOT NULL, created_at TIMESTAMP(3) NOT NULL, updated_at TIMESTAMP(3) NOT NULL);
CREATE INDEX list_item_user_id_idx ON list_item (user_id);
