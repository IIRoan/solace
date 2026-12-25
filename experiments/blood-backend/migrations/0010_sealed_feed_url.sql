-- A feed URL sealed on the device; sealed rows keep only a sealed:<id> placeholder in url.
ALTER TABLE calendar_subscription ADD COLUMN encrypted_url text;
