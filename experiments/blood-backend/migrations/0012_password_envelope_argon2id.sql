-- Argon2id envelopes keep their memory and lanes; PBKDF2 rows leave both NULL.
ALTER TABLE user_encryption_password ADD COLUMN kdf_memory_kib integer, ADD COLUMN kdf_parallelism integer;
