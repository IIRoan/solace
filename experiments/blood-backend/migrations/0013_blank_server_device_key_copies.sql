UPDATE "user_encryption_device" AS device
  SET "wrapped_account_key" = '', "wrapped_search_key" = ''
WHERE (device."wrapped_account_key" <> '' OR device."wrapped_search_key" <> '')
  AND EXISTS (SELECT 1 FROM "user_encryption_password" AS envelope WHERE envelope."user_id" = device."user_id");
