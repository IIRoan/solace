CREATE TABLE user_mail_trust_record (
    user_id TEXT NOT NULL REFERENCES user_mail_trust(user_id) ON UPDATE CASCADE ON DELETE CASCADE,
    record_id TEXT NOT NULL,
    encrypted_record TEXT NOT NULL,
    PRIMARY KEY (user_id, record_id)
);
