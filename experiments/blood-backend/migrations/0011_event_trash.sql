CREATE TABLE event_trash (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE ON UPDATE CASCADE,
    event_id text NOT NULL,
    calendar_id text NOT NULL,
    rows jsonb NOT NULL,
    trashed_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX event_trash_user_id_trashed_at_idx ON event_trash (user_id, trashed_at DESC);
CREATE INDEX event_trash_trashed_at_idx ON event_trash (trashed_at);
