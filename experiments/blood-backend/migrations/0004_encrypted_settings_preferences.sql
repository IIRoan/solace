-- App-only preferences sealed on the device.
ALTER TABLE user_settings ADD COLUMN encrypted_preferences text;
