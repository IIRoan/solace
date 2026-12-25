-- The reminder lead sealed on the device for the iPhone extension.
ALTER TABLE event_notification ADD COLUMN encrypted_lead text;
-- Nothing shows encryption device labels any more.
UPDATE user_encryption_device SET device_label = NULL WHERE device_label IS NOT NULL;
