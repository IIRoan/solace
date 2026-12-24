//! Synthetic test data created through a running backend, so auth rows are exactly what that backend writes.

use std::path::Path;
use std::sync::LazyLock;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use pgp::composed::{
    ArmorOptions, EncryptionCaps, KeyType, SecretKeyParamsBuilder, SignedSecretKey,
    SubkeyParamsBuilder,
};
use pgp::crypto::{aead::AeadAlgorithm, hash::HashAlgorithm, sym::SymmetricKeyAlgorithm};
use pgp::packet::UserId;
use pgp::types::{KeyDetails, KeyVersion, PacketHeaderVersion, Password, Timestamp};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Connection, PgConnection};

use crate::client::{Agent, ClientKind};
use crate::webauthn::SoftPasskey;
use crate::{Error, Result};

/// Browser seed flows use the same session for claiming an invite and signing up.
pub async fn claim_and_sign_up(
    agent: &mut Agent,
    token: &str,
    email: &str,
    key: &str,
    name: &str,
) -> Result<crate::client::ApiResponse> {
    agent
        .post(
            "/api/account/invite/claim",
            json!({"token": token, "chosenEmail": email}),
        )
        .await?
        .expect_status(200)?;
    agent
        .post(
            "/api/auth/sign-up/email",
            json!({"email": email, "password": key, "name": name}),
        )
        .await?
        .expect_status(200)
}

const SEED_USERS: [(&str, &str); 3] = [
    ("alice", "Alice Test"),
    ("bob", "Bob Test"),
    ("carol", "Carol Test"),
];
const ROOT_USER_ID: &str = "seedroot000000000000000000";

/// What a later run needs to act as the seeded users: credentials, cookies, passkeys and ids.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedManifest {
    pub api_base_url: String,
    pub origin: String,
    pub users: Vec<SeededUser>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeededUser {
    pub id: String,
    pub email: String,
    pub name: String,
    /// The password a person types; the API only ever receives its `auth_key`.
    pub password: String,
    /// Session cookies issued by the seeding backend, one per sign-in.
    pub session_cookies: Vec<(String, String)>,
    pub passkey: Option<SoftPasskey>,
    pub calendar_ids: Vec<String>,
    pub event_ids: Vec<String>,
    pub has_mailbox: bool,
}

pub struct SeedConfig<'a> {
    pub api_base_url: &'a str,
    pub origin: &'a str,
    pub database_url: &'a str,
    pub mail_domain: &'a str,
    pub fixtures_dir: &'a Path,
}

pub async fn seed(config: &SeedConfig<'_>) -> Result<SeedManifest> {
    let mut db = PgConnection::connect(config.database_url).await?;
    let invite_tokens = insert_root_and_invites(&mut db).await?;

    let mut users = Vec::new();
    for (index, ((handle, name), token)) in SEED_USERS.iter().zip(invite_tokens).enumerate() {
        let email = format!("{handle}@{}", config.mail_domain);
        let password = format!("solace-test-{handle}-password");
        let key = auth_key(&password, &email);
        let mut agent = Agent::new(config.api_base_url, config.origin, ClientKind::Browser)?;

        let signed_up = claim_and_sign_up(&mut agent, &token, &email, &key, name)
            .await?
            .value()?;
        let id = signed_up["user"]["id"]
            .as_str()
            .ok_or_else(|| Error::Unexpected(format!("sign-up returned no user id: {signed_up}")))?
            .to_owned();

        let mut user = SeededUser {
            id,
            email: email.clone(),
            name: (*name).to_owned(),
            password: password.clone(),
            session_cookies: session_cookies(&agent),
            passkey: None,
            calendar_ids: Vec::new(),
            event_ids: Vec::new(),
            has_mailbox: false,
        };

        // A second session from a separate sign-in, as a second device would have.
        let mut second = Agent::new(config.api_base_url, config.origin, ClientKind::Browser)?;
        second
            .post(
                "/api/auth/sign-in/email",
                json!({"email": email, "password": key}),
            )
            .await?
            .expect_status(200)?;
        user.session_cookies.extend(session_cookies(&second));

        if index < 2 {
            user.passkey = Some(register_passkey(&mut agent, config.origin, index == 1).await?);
        }
        seed_e2ee(&mut agent, &key).await?;
        seed_calendar_data(&mut agent, &mut user).await?;
        seed_settings_and_push(&mut agent, index).await?;
        if index == 0 {
            let image = STANDARD.encode(std::fs::read(config.fixtures_dir.join("avatar.png"))?);
            agent
                .put("/api/profiles/me/avatar", json!({"image": image}))
                .await?
                .expect_status(200)?;
        }
        if index < 2 {
            bootstrap_mailbox(&mut agent, &email, index).await?;
            user.has_mailbox = true;
        }
        users.push(user);
    }

    // Alice signs in with her passkey (which also passes step-up), invites someone outside Solace and invites Bob to an event.
    let mut agent = Agent::new(config.api_base_url, config.origin, ClientKind::Browser)?;
    let passkey = users[0]
        .passkey
        .as_mut()
        .ok_or_else(|| Error::Unexpected("alice has no passkey".into()))?;
    passkey_sign_in(&mut agent, passkey, config.origin).await?;
    users[0].session_cookies.extend(session_cookies(&agent));
    let alice = &users[0];
    agent
        .post("/api/invites", json!({"email": "dave@example.com"}))
        .await?
        .expect_status(200)?;
    let calendar_id = alice.calendar_ids.first().cloned().unwrap_or_default();
    agent
        .post(
            "/api/events",
            json!({
                "id": hex(16),
                "start": "2026-11-02T09:00:00.000Z",
                "end": "2026-11-02T10:00:00.000Z",
                "calendarId": calendar_id,
                "timezone": "Europe/Amsterdam",
                "encryptedContent": fake_envelope(),
                "attributesEncrypted": true,
                "encryptionKeyVersion": 2,
                "participants": [{"email": users[1].email, "role": "attendee"}],
                "invitationContent": {"invitees": [users[1].email], "title": "Planning sync"},
            }),
        )
        .await?
        .expect_status(200)?;

    Ok(SeedManifest {
        api_base_url: config.api_base_url.to_owned(),
        origin: config.origin.to_owned(),
        users,
    })
}

/// Sign-up is invite-gated, so a credential-less root user sends the first invites directly in the database.
async fn insert_root_and_invites(db: &mut PgConnection) -> Result<Vec<String>> {
    sqlx::query(
        "INSERT INTO \"user\" (id, name, email, email_verified, created_at, updated_at) \
         VALUES ($1, 'Seed Root', 'root@example.com', true, now(), now()) ON CONFLICT DO NOTHING",
    )
    .bind(ROOT_USER_ID)
    .execute(&mut *db)
    .await?;
    let mut tokens = Vec::new();
    for (handle, _) in SEED_USERS {
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
        insert_invite(
            &mut *db,
            &format!("seedinvite{handle}{}", hex(8)),
            &token,
            ROOT_USER_ID,
            &format!("{handle}@example.com"),
        )
        .await?;
        tokens.push(token);
    }
    Ok(tokens)
}

/// A pending invite with this token from `inviter`, written straight to the database.
pub async fn insert_invite<'e>(
    db: impl sqlx::PgExecutor<'e>,
    id: &str,
    token: &str,
    inviter: &str,
    email: &str,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO invite (id, token, invited_by_id, email, status, expires_at, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, 'pending', now() + interval '7 days', now(), now())",
    )
    .bind(id)
    .bind(token)
    .bind(inviter)
    .bind(email)
    .execute(db)
    .await?;
    Ok(())
}

/// Alice's passkey is a single-device key with a counter; Bob's is a synced one like iCloud Keychain's.
async fn register_passkey(agent: &mut Agent, origin: &str, synced: bool) -> Result<SoftPasskey> {
    let rp_id = url::Url::parse(origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "localhost".into());
    let mut passkey = if synced {
        SoftPasskey::new_synced(&rp_id)?
    } else {
        SoftPasskey::new(&rp_id)?
    };
    let options = agent
        .get("/api/auth/passkey/generate-register-options")
        .await?
        .expect_status(200)?
        .value()?;
    let response = passkey.register(&options, origin)?;
    agent
        .post(
            "/api/auth/passkey/verify-registration",
            json!({"response": response, "name": "Seed passkey"}),
        )
        .await?
        .expect_status(200)?;
    Ok(passkey)
}

pub async fn passkey_sign_in(
    agent: &mut Agent,
    passkey: &mut SoftPasskey,
    origin: &str,
) -> Result<Value> {
    let options = agent
        .get("/api/auth/passkey/generate-authenticate-options")
        .await?
        .expect_status(200)?
        .value()?;
    let response = passkey.authenticate(&options, origin)?;
    agent
        .post(
            "/api/auth/passkey/verify-authentication",
            json!({"response": response}),
        )
        .await?
        .expect_status(200)?
        .value()
}

async fn seed_e2ee(agent: &mut Agent, auth_key: &str) -> Result<()> {
    agent
        .put(
            "/api/e2ee/password",
            json!({
                "kdfAlgorithm": "Argon2id",
                "kdfSalt": fake_blob(16),
                "kdfIterations": 3,
                "kdfMemoryKiB": 65536,
                "kdfParallelism": 1,
                "wrappedAccountKey": fake_blob(60),
                "wrappedSearchKey": fake_blob(60),
                "wrapAlgorithm": "AES-GCM-256",
                "keyVersion": 2,
                "enrollmentAuthKey": auth_key,
            }),
        )
        .await?
        .expect_status(200)?;
    agent
        .put(
            "/api/e2ee/device",
            json!({
                "deviceId": format!("seed-device-{}", hex(6)),
                "publicKey": "local-device-key-v2",
                "publicKeyAlgorithm": "AES-GCM-256-LOCAL-v2",
                "wrapAlgorithm": "AES-GCM-256-LOCAL-v2",
                "keyVersion": 2,
            }),
        )
        .await?
        .expect_status(200)?;
    Ok(())
}

async fn seed_calendar_data(agent: &mut Agent, user: &mut SeededUser) -> Result<()> {
    let created = agent
        .post(
            "/api/calendars",
            json!({
                "color": "#4f46e5",
                "encryptedName": fake_envelope(),
                "blindIndexTokens": [fake_token()],
                "encryptionKeyVersion": 1,
            }),
        )
        .await?
        .expect_status(200)?
        .value()?;
    let calendar_id = id_of(&created)?;
    user.calendar_ids.push(calendar_id.clone());
    agent
        .post(
            "/api/categories",
            json!({"color": "#16a34a", "encryptedName": fake_envelope(), "blindIndexTokens": [fake_token()], "encryptionKeyVersion": 1}),
        )
        .await?
        .expect_status(200)?;

    let events = [
        json!({"start": "2026-11-03T08:00:00.000Z", "end": "2026-11-03T09:00:00.000Z", "reminder": 15}),
        json!({"start": "2026-11-04T00:00:00.000Z", "end": "2026-11-05T00:00:00.000Z", "allDay": true}),
        json!({"start": "2026-11-05T12:00:00.000Z", "end": "2026-11-05T12:30:00.000Z", "recurrence": r#"{"frequency":"weekly","interval":1,"count":6}"#}),
    ];
    for mut event in events {
        if let Some(fields) = event.as_object_mut() {
            fields.insert("id".into(), json!(hex(16)));
            fields.insert("calendarId".into(), json!(calendar_id));
            fields.insert("timezone".into(), json!("Europe/Amsterdam"));
            fields.insert("encryptedContent".into(), json!(fake_envelope()));
            fields.insert("attributesEncrypted".into(), json!(true));
            fields.insert("encryptionKeyVersion".into(), json!(2));
        }
        let created = agent
            .post("/api/events", event)
            .await?
            .expect_status(200)?
            .value()?;
        user.event_ids.push(id_of(&created)?);
    }

    let reminder_event = user.event_ids.first().cloned().unwrap_or_default();
    agent
        .put(
            &format!("/api/notifications/event/{reminder_event}"),
            json!({
                "notifications": [
                    {"notificationType": "email", "minutesBefore": 30, "isEnabled": true, "encryptedLead": format!("v1.{}.{}", fake_b64url(12), fake_b64url(40))},
                    {"notificationType": "browser", "minutesBefore": 10, "isEnabled": true, "encryptedLead": format!("v1.{}.{}", fake_b64url(12), fake_b64url(40))},
                ],
                "encryptedDisplayTitle": format!("v1.{}.{}", fake_b64url(12), fake_b64url(40)),
            }),
        )
        .await?
        .expect_status(200)?;
    Ok(())
}

async fn seed_settings_and_push(agent: &mut Agent, index: usize) -> Result<()> {
    agent
        .put(
            "/api/settings",
            json!({"timezone": "Europe/Amsterdam", "encryptedPreferences": fake_envelope()}),
        )
        .await?
        .expect_status(200)?;
    let bundle = if index == 0 {
        "onl.solace.calendar"
    } else {
        "onl.solace.mail"
    };
    agent
        .put(
            "/api/push/devices",
            json!({"token": hex(32), "platform": "ios", "bundleId": bundle, "environment": "sandbox"}),
        )
        .await?
        .expect_status(200)?;
    Ok(())
}

/// Fresh test-only keys cached in memory for this process; private keys never come from Git.
pub fn current_mail_key(index: usize) -> Result<&'static SignedSecretKey> {
    static KEYS: LazyLock<Result<Vec<SignedSecretKey>, &'static str>> = LazyLock::new(|| {
        (0..4)
            .map(|_| {
                // Stable fixture dates preserve timestamp assertions while every key is freshly random.
                let created_at = Timestamp::from_secs(1_796_040_000);
                let subkey = SubkeyParamsBuilder::default()
                    .version(KeyVersion::V6)
                    .created_at(created_at)
                    .key_type(KeyType::MlKem768X25519)
                    .can_encrypt(EncryptionCaps::All)
                    .build()
                    .map_err(|_| "invalid synthetic mail subkey parameters")?;
                SecretKeyParamsBuilder::default()
                    .version(KeyVersion::V6)
                    .created_at(created_at)
                    .key_type(KeyType::MlDsa65Ed25519)
                    .can_certify(true)
                    .can_sign(true)
                    .primary_user_id("Synthetic Fixture <fixture@solace.test>".into())
                    .feature_seipd_v1(false)
                    .feature_seipd_v2(true)
                    .preferred_symmetric_algorithms(vec![SymmetricKeyAlgorithm::AES256].into())
                    .preferred_hash_algorithms(vec![HashAlgorithm::Sha512].into())
                    .preferred_aead_algorithms(
                        vec![(SymmetricKeyAlgorithm::AES256, AeadAlgorithm::Ocb)].into(),
                    )
                    .subkey(subkey)
                    .build()
                    .map_err(|_| "invalid synthetic mail key parameters")?
                    .generate(&mut rand::rng())
                    .map_err(|_| "synthetic mail key generation failed")
            })
            .collect()
    });
    KEYS.as_ref()
        .map(|keys| &keys[index % keys.len()])
        .map_err(|message| Error::Unexpected((*message).into()))
}

/// A synthetic current-profile certificate self-certified for a disposable test account.
pub fn current_mail_public_key(index: usize, email: &str) -> Result<(String, String)> {
    let secret = current_mail_key(index)?;
    let mut public = secret.to_public_key();
    let id = UserId::from_str(PacketHeaderVersion::New, email)
        .map_err(|_| Error::Unexpected("invalid synthetic mail address".into()))?;
    public.details.users.push(
        id.sign(
            &mut rand::rng(),
            &secret.primary_key,
            &public.primary_key,
            &Password::empty(),
        )
        .map_err(|_| Error::Unexpected("synthetic mail certification failed".into()))?,
    );
    let armor = public
        .to_armored_string(ArmorOptions::default())
        .map_err(|_| Error::Unexpected("synthetic mail armor failed".into()))?;
    Ok((
        armor,
        public.primary_key.fingerprint().to_string().to_uppercase(),
    ))
}

async fn bootstrap_mailbox(agent: &mut Agent, email: &str, key: usize) -> Result<()> {
    let (armored, fingerprint) = current_mail_public_key(key, email)?;
    agent
        .post(
            "/api/mail/account/bootstrap",
            json!({
                "publicKeyArmored": armored,
                "fingerprint": fingerprint,
                "algorithm": "openpgp",
                "createdAt": "2026-11-30T12:00:00.000Z",
                "vaultVersion": 3,
                "encryptedVaultB64": fake_blob(800),
                "kdf": "argon2id",
                "kdfParams": {"saltB64": fake_blob(16), "memoryKiB": 65536, "iterations": 3, "parallelism": 1},
                "wrappedSecret": fake_envelope(),
                "wrapAlgorithm": "e2ee-account-key-v2",
            }),
        )
        .await?
        .expect_status(200)?;
    Ok(())
}

fn session_cookies(agent: &Agent) -> Vec<(String, String)> {
    agent
        .cookies()
        .iter()
        .filter(|(name, _)| name.ends_with("session_token"))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect()
}

fn id_of(value: &Value) -> Result<String> {
    value["id"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| Error::Unexpected(format!("response has no id: {value}")))
}

/// An AES-GCM envelope of random bytes: shaped like real client ciphertext, decrypts to nothing.
pub fn fake_envelope() -> String {
    json!({
        "version": 1,
        "algorithm": "AES-GCM",
        "iv": STANDARD.encode(rand::random::<[u8; 12]>()),
        "ciphertext": fake_blob(96),
    })
    .to_string()
}

pub fn fake_token() -> String {
    fake_b64url(32)
}

fn fake_blob(len: usize) -> String {
    STANDARD.encode(random_bytes(len))
}

pub fn fake_b64url(len: usize) -> String {
    URL_SAFE_NO_PAD.encode(random_bytes(len))
}

fn random_bytes(len: usize) -> Vec<u8> {
    (0..len).map(|_| rand::random()).collect()
}

/// `len` random bytes as lowercase hex.
pub fn hex(len: usize) -> String {
    (0..len)
        .map(|_| format!("{:02x}", rand::random::<u8>()))
        .collect()
}

/// The key clients send instead of an ASCII password, as `deriveAuthKey` in `@workspace/e2ee` derives it.
pub fn auth_key(password: &str, email: &str) -> String {
    let salt = format!("solace-auth-key-v1:{}", email.trim().to_lowercase());
    let key = pbkdf2::pbkdf2_hmac_array::<sha2::Sha256, 32>(
        password.as_bytes(),
        salt.as_bytes(),
        600_000,
    );
    format!("solace-ak1:{}", URL_SAFE_NO_PAD.encode(key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_the_same_auth_key_as_the_clients() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../apps/backend/tests/fixtures/passwords.json"
        );
        let vectors: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let vector = &vectors["authKey"];
        let field = |name: &str| vector[name].as_str().unwrap();
        assert_eq!(auth_key(field("password"), field("email")), field("key"));
    }
}
