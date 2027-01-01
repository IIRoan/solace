UPDATE "calendar_event" SET "blind_index_tokens" = NULL WHERE "blind_index_tokens" IS NOT NULL;
UPDATE "calendar" SET "blind_index_tokens" = NULL WHERE "blind_index_tokens" IS NOT NULL;
UPDATE "event_category" SET "blind_index_tokens" = NULL WHERE "blind_index_tokens" IS NOT NULL;
