//! Password hashes: `ak1:` + scrypt over the auth key clients derive (`hexSalt:hexKey`, N=16384 r=16 p=1, 64-byte key over the NFKC input), two hashes at a time.

use std::sync::LazyLock;

use rand::RngExt;
use tokio::sync::Semaphore;
use unicode_normalization::UnicodeNormalization;

/// Each hash takes 32 MiB, so at most two run at once (the memory budget assumes this).
static HASHING: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(2));

/// `deriveAuthKey` in `@workspace/e2ee` writes this prefix and 32 base64url bytes.
const AUTH_KEY_PREFIX: &str = "solace-ak1:";
const AUTH_KEY_CHARS: usize = 43;
const STORED_AUTH_KEY_PREFIX: &str = "ak1:";

#[derive(Debug, thiserror::Error)]
#[error("password hashing failed")]
pub struct HashError;

/// Whether a password field holds a derived auth key, the only credential the API takes.
pub fn is_auth_key(value: &str) -> bool {
    has_key_format(value, AUTH_KEY_PREFIX)
}

pub(crate) fn has_key_format(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|key| {
        key.len() == AUTH_KEY_CHARS
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    })
}

/// Hashes an auth key for storage.
pub async fn hash(key: &str) -> Result<String, HashError> {
    let key = key.to_owned();
    run(move || hash_salted(&key).map(|hash| format!("{STORED_AUTH_KEY_PREFIX}{hash}")))
        .await?
        .ok_or(HashError)
}

/// Constant-time check of an auth key; a hash stored before auth keys costs the same and never matches.
pub async fn verify(stored: &str, key: &str) -> Result<bool, HashError> {
    let (hash, current) = match stored.strip_prefix(STORED_AUTH_KEY_PREFIX) {
        Some(hash) => (hash.to_owned(), true),
        None => {
            tracing::warn!("Refused a password hash stored before auth keys");
            (stored.to_owned(), false)
        }
    };
    let key = key.to_owned();
    run(move || matches(&hash, &key) && current).await
}

/// Hashes a recovery proof directly, using the same salt, scrypt cost and resource bound as sign-in credentials.
pub async fn hash_secret(secret: &str) -> Result<String, HashError> {
    let secret = secret.to_owned();
    run(move || hash_salted(&secret)).await?.ok_or(HashError)
}

/// A missing verifier still performs scrypt, so recovery does not reveal whether the account has a kit.
pub async fn verify_secret(stored: Option<&str>, presented: &str) -> Result<bool, HashError> {
    let exists = stored.is_some();
    let stored = stored.map_or_else(
        || format!("{}:{}", "0".repeat(32), "0".repeat(128)),
        str::to_owned,
    );
    let presented = presented.to_owned();
    run(move || matches(&stored, &presented) && exists).await
}

fn hash_salted(key: &str) -> Option<String> {
    let salt = hex::encode(rand::rng().random::<[u8; 16]>());
    derive(key, &salt).map(|derived| format!("{salt}:{}", hex::encode(derived)))
}

fn matches(stored: &str, input: &str) -> bool {
    let Some((salt, key)) = stored.split_once(':') else {
        return false;
    };
    derive(input, salt).is_some_and(|derived| {
        bool::from(subtle::ConstantTimeEq::ct_eq(
            hex::encode(derived).as_bytes(),
            key.as_bytes(),
        ))
    })
}

/// The hex salt string itself is the scrypt salt, as `@better-auth/utils` uses it.
fn derive(input: &str, salt: &str) -> Option<[u8; 64]> {
    let normalized: String = input.nfkc().collect();
    let params = scrypt::Params::new(14, 16, 1).ok()?;
    let mut key = [0u8; 64];
    scrypt::scrypt(normalized.as_bytes(), salt.as_bytes(), &params, &mut key).ok()?;
    Some(key)
}

async fn run<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, HashError> {
    run_bounded(&HASHING, work).await
}

async fn run_bounded<T: Send + 'static>(
    hashing: &'static Semaphore,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, HashError> {
    let permit = hashing.acquire().await.map_err(|_| HashError)?;
    tokio::task::spawn_blocking(move || {
        // A cancelled request must keep its slot until the blocking hash actually finishes.
        let _permit = permit;
        work()
    })
    .await
    .map_err(|_| HashError)
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use super::*;

    /// Fixed inputs shared with `@workspace/e2ee`'s auth-key test and the API suite.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vectors {
        auth_key: AuthKeyVector,
        legacy_hash: LegacyHashVector,
    }

    #[derive(serde::Deserialize)]
    struct AuthKeyVector {
        password: String,
        key: String,
    }

    /// Written by the TypeScript backend at sign-up, before clients derived auth keys.
    #[derive(serde::Deserialize)]
    struct LegacyHashVector {
        password: String,
        hash: String,
    }

    fn vectors() -> Vectors {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/passwords.json");
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn random_key() -> String {
        let bytes = rand::rng().random::<[u8; 32]>();
        format!(
            "{AUTH_KEY_PREFIX}{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
        )
    }

    #[tokio::test]
    async fn auth_key_hashes_accept_only_their_key() {
        let vector = vectors().auth_key;
        let stored = hash(&vector.key).await.unwrap();
        assert!(stored.starts_with(STORED_AUTH_KEY_PREFIX));
        assert!(verify(&stored, &vector.key).await.unwrap());
        assert!(!verify(&stored, &vector.password).await.unwrap());
        assert!(!verify(&stored, &random_key()).await.unwrap());
    }

    #[tokio::test]
    async fn hashes_stored_before_auth_keys_match_nothing() {
        let legacy = vectors().legacy_hash;
        assert!(!verify(&legacy.hash, &legacy.password).await.unwrap());
        assert!(!verify(&legacy.hash, &random_key()).await.unwrap());
        assert!(!verify("garbage", &random_key()).await.unwrap());
    }

    #[test]
    fn only_well_formed_keys_count_as_auth_keys() {
        let key = random_key();
        assert!(is_auth_key(&key));
        assert!(is_auth_key(&vectors().auth_key.key));
        assert!(!is_auth_key(&vectors().auth_key.password));
        assert!(!is_auth_key("solace-ak1:short"));
        assert!(!is_auth_key(&format!("{key}=")));
        assert!(!is_auth_key(&key.replace("solace-ak1:", "solace-ak2:")));
    }

    #[tokio::test]
    async fn secret_verifiers_use_fresh_salts_and_reject_wrong_or_missing_credentials() {
        let proof = format!("rk2:{}", "A".repeat(43));
        let first = hash_secret(&proof).await.unwrap();
        let second = hash_secret(&proof).await.unwrap();
        assert_ne!(first, second);
        assert!(verify_secret(Some(&first), &proof).await.unwrap());
        assert!(verify_secret(Some(&second), &proof).await.unwrap());
        assert!(!verify_secret(Some(&first), "wrong").await.unwrap());
        assert!(!verify_secret(None, &proof).await.unwrap());
        assert!(!verify_secret(Some("malformed"), &proof).await.unwrap());
    }

    #[tokio::test]
    async fn cancelling_a_request_keeps_its_slot_until_the_hash_finishes() {
        static SLOTS: Semaphore = Semaphore::const_new(1);
        let (started, wait_for_start) = tokio::sync::oneshot::channel();
        let (release, wait_for_release) = std::sync::mpsc::channel();
        let task = tokio::spawn(run_bounded(&SLOTS, move || {
            let _ = started.send(());
            wait_for_release.recv_timeout(std::time::Duration::from_secs(30))
        }));
        wait_for_start.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        let held = SLOTS.available_permits() == 0;
        release.send(()).unwrap();
        assert!(
            held,
            "cancelling the request must not release a running hash's slot"
        );
    }
}
