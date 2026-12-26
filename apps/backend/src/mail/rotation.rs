//! Mail key rotation: the vault holding the new key is stored before Stalwart or the directory switch to it, so a failed step resumes from that vault.

use std::io::Read;

use pgp::composed::{Deserializable, SignedPublicKey};
use pgp::crypto::hash::HashAlgorithm;
use pgp::packet::{PublicKey, Signature, SignatureConfig, SignatureType, SignatureVersion, UserId};
use pgp::ser::Serialize;
use pgp::types::{
    ExpirationDuration, KeyDetails, KeyVersion, SignedUser, Tag, Timestamp, VerifyingKey,
};
use solace_api_types::SuccessMessage;
use solace_api_types::mail::{MailAccountId, MailKeyRotationRequest, MailSignup};

use super::queries::{self, RotatedKey};
use super::{bridge, service};
use crate::auth::guard::RouteUser;
use crate::crypto_policy::{ED25519, ML_DSA_65_ED25519, ML_KEM_768_X25519};
use crate::error::AppError;
use crate::http::zod::js_trim;
use crate::integrations::stalwart::admin::Admin;
use crate::state::AppState;

/// The directory's `key_algorithm` for a key that encrypts only with ML-KEM-768+X25519.
pub const POST_QUANTUM_KEY_ALGORITHM: &str = "openpgp-mlkem768-x25519";
pub const POST_QUANTUM_SIGNED_KEY_ALGORITHM: &str = "openpgp-mldsa65-ed25519-mlkem768-x25519";
/// The vault secret of a rotated vault is sealed under the version 2 account key.
const ROTATION_WRAP_ALGORITHM: &str = "e2ee-account-key-v2";

pub fn post_quantum_key_version(armored: &str) -> u32 {
    let Some(key) = read_key(armored) else {
        return 0;
    };
    if !matches!(
        key.public_subkeys.as_slice(),
        [subkey] if u8::from(subkey.key.algorithm()) == ML_KEM_768_X25519
    ) {
        return 0;
    }
    match (
        key.primary_key.version(),
        u8::from(key.primary_key.algorithm()),
    ) {
        (KeyVersion::V4, ED25519) => 2,
        (KeyVersion::V6, ML_DSA_65_ED25519) => 3,
        _ => 0,
    }
}

/// Whether `armored` is a key clients may send to: no authenticated self-revocation, a live self-certified user ID naming `email`, and one live, bound, unrevoked subkey.
pub fn is_usable_mail_key(armored: &str, email: &str) -> bool {
    let now = Timestamp::now().as_secs();
    read_key(armored)
        .is_some_and(|key| live_primary(&key, Some(email), now) && bound_subkey(&key, now))
}

/// The rotation proof: the live `current` directory primary certified, in a signature still in force, a user ID naming `email` that `next` certifies itself, and neither revoked it.
pub fn certifies_rotation(next_armored: &str, current_armored: &str, email: &str) -> bool {
    let (Some(next), Some(current)) = (read_key(next_armored), read_key(current_armored)) else {
        return false;
    };
    let now = Timestamp::now().as_secs();
    live_primary(&current, None, now)
        && next.details.users.iter().any(|user| {
            let by_current = |signature: &Signature| {
                if signature.version() == SignatureVersion::V4
                    && next.primary_key.version() == KeyVersion::V6
                {
                    return v4_certifies(
                        signature,
                        &next.primary_key,
                        &current.primary_key,
                        &user.id,
                    );
                }
                signature
                    .verify_third_party_certification(
                        &next.primary_key,
                        &current.primary_key,
                        Tag::UserId,
                        &user.id,
                    )
                    .is_ok()
            };
            names(user, email)
                && self_certified(&next, user, now)
                && user.signatures.iter().any(|signature| {
                    is_certification(signature) && in_force(signature, now) && by_current(signature)
                })
                && !user.signatures.iter().any(|signature| {
                    signature.typ() == Some(SignatureType::CertRevocation) && by_current(signature)
                })
        })
}

/// RFC 9580 §5.2.4 frames the signed key by the signature's version, which rPGP frames by the key's, so it cannot check the v4 certification an old mailbox key gives its v6 successor.
fn v4_certifies(
    signature: &Signature,
    signee: &PublicKey,
    signer: &PublicKey,
    id: &UserId,
) -> bool {
    let verified = || -> Option<()> {
        let config = signature.config()?;
        let issuers = signature.issuer_key_id();
        let fingerprints = signature.issuer_fingerprint();
        let issued = (issuers.is_empty() && fingerprints.is_empty())
            || issuers.iter().any(|&id| *id == signer.legacy_key_id())
            || fingerprints.iter().any(|&fp| *fp == signer.fingerprint());
        if signer.version() != KeyVersion::V4 || !issued {
            return None;
        }
        // rPGP's own checks of the hashed area, such as unknown critical subpackets.
        config
            .hash_signature_data(&mut config.hash_alg.new_hasher().ok()?)
            .ok()?;
        let digest = config
            .hash_alg
            .digest(&v4_certification_data(config, signee, id)?)
            .ok()?;
        if signature.signed_hash_value()?.as_slice() != digest.get(..2)? {
            return None;
        }
        signer
            .verify(config.hash_alg, &digest, signature.signature()?)
            .ok()
    };
    verified().is_some()
}

/// What a version 4 certification of `id` on `signee` signs: the key as `0x99` and a 2-octet length, the user ID, then the hashed area and trailer.
fn v4_certification_data(
    config: &SignatureConfig,
    signee: &PublicKey,
    id: &UserId,
) -> Option<Vec<u8>> {
    let mut data = vec![0x99];
    data.extend(u16::try_from(signee.write_len()).ok()?.to_be_bytes());
    signee.to_writer(&mut data).ok()?;
    data.push(0xB4);
    data.extend(u32::try_from(id.write_len()).ok()?.to_be_bytes());
    id.to_writer(&mut data).ok()?;
    let mut subpackets = Vec::new();
    for subpacket in config.hashed_subpackets() {
        subpacket.to_writer(&mut subpackets).ok()?;
    }
    let start = data.len();
    data.extend([
        u8::from(config.version()),
        u8::from(config.typ),
        u8::from(config.pub_alg),
        u8::from(config.hash_alg),
    ]);
    data.extend(u16::try_from(subpackets.len()).ok()?.to_be_bytes());
    data.extend(subpackets);
    let trailer = config.trailer(data.len() - start).ok()?;
    data.extend(trailer);
    Some(data)
}

fn read_key(armored: &str) -> Option<SignedPublicKey> {
    let armored = armored.trim();
    if !armored.starts_with("-----BEGIN PGP PUBLIC KEY BLOCK-----")
        || !armored.ends_with("-----END PGP PUBLIC KEY BLOCK-----")
        || armored.matches("-----BEGIN ").count() != 1
        || armored
            .matches("-----END PGP PUBLIC KEY BLOCK-----")
            .count()
            != 1
    {
        return None;
    }
    let mut bytes = Vec::new();
    pgp::armor::Dearmor::new(armored.as_bytes())
        .read_to_end(&mut bytes)
        .ok()?;
    let key = SignedPublicKey::from_bytes(bytes.as_slice()).ok()?;
    let user_signature = |signature: &Signature| {
        is_certification(signature) || signature.typ() == Some(SignatureType::CertRevocation)
    };
    if key
        .details
        .direct_signatures
        .iter()
        .any(|signature| signature.typ() != Some(SignatureType::Key))
        || !key
            .details
            .users
            .iter()
            .all(|user| user.signatures.iter().all(user_signature))
        || !key
            .details
            .user_attributes
            .iter()
            .all(|user| user.signatures.iter().all(user_signature))
        || !key.public_subkeys.iter().all(|subkey| {
            subkey.signatures.iter().all(|signature| {
                matches!(
                    signature.typ(),
                    Some(SignatureType::SubkeyBinding | SignatureType::SubkeyRevocation)
                )
            })
        })
    {
        return None;
    }
    // Reject dropped or reordered packets before another parser or Stalwart can interpret them differently.
    (key.to_bytes().ok()? == bytes).then_some(key)
}

pub(super) fn key_created_at(armored: &str) -> Option<time::PrimitiveDateTime> {
    let key = read_key(armored)?;
    crate::instant::from_unix_millis(i64::from(key.primary_key.created_at().as_secs()) * 1000)
}

/// No authenticated key revocation or expired direct-key signature, and a live self-certified user ID (naming `email`, when given).
fn live_primary(key: &SignedPublicKey, email: Option<&str>, now: u32) -> bool {
    let created = key.primary_key.created_at().as_secs();
    let verified = |signature: &&Signature| signature.verify_key(&key.primary_key).is_ok();
    created <= now
        && !key
            .details
            .revocation_signatures
            .iter()
            .filter(verified)
            .any(|signature| signature.typ() == Some(SignatureType::KeyRevocation))
        && key
            .details
            .direct_signatures
            .iter()
            .filter(verified)
            .all(|signature| {
                in_force(signature, now) && within(created, signature.key_expiration_time(), now)
            })
        && key.details.users.iter().any(|user| {
            email.is_none_or(|email| names(user, email)) && self_certified(key, user, now)
        })
}

/// An in-force self-certification that keeps the primary alive, and no self-revocation of the user ID.
fn self_certified(key: &SignedPublicKey, user: &SignedUser, now: u32) -> bool {
    let created = key.primary_key.created_at().as_secs();
    let verified = |signature: &Signature| {
        signature
            .verify_certification(&key.primary_key, Tag::UserId, &user.id)
            .is_ok()
    };
    let certifications = || {
        user.signatures
            .iter()
            .filter(|signature| is_certification(signature) && verified(signature))
    };
    certifications()
        .max_by_key(|signature| signature.created().map(Timestamp::as_secs))
        .is_some_and(|signature| {
            in_force(signature, now) && within(created, signature.key_expiration_time(), now)
        })
        && !user.signatures.iter().any(|signature| {
            signature.typ() == Some(SignatureType::CertRevocation) && verified(signature)
        })
}

/// Exactly one subkey, never revoked, whose authenticated bindings all allow encryption, are in force and keep it alive.
fn bound_subkey(key: &SignedPublicKey, now: u32) -> bool {
    let [subkey] = key.public_subkeys.as_slice() else {
        return false;
    };
    let created = subkey.key.created_at().as_secs();
    let verified = |signature: &&Signature| {
        signature
            .verify_subkey_binding(&key.primary_key, &subkey.key)
            .is_ok()
    };
    let of = |typ: SignatureType| {
        subkey
            .signatures
            .iter()
            .filter(move |signature| signature.typ() == Some(typ))
            .filter(verified)
    };
    let flags = |signature: &Signature| {
        let flags = signature.key_flags();
        flags.encrypt_comms() || flags.encrypt_storage()
    };
    // OpenPGP.js uses the newest binding, so every authenticated one must allow encryption and still hold.
    created <= now
        && of(SignatureType::SubkeyRevocation).next().is_none()
        && of(SignatureType::SubkeyBinding).next().is_some()
        && of(SignatureType::SubkeyBinding).all(|signature| {
            flags(signature)
                && in_force(signature, now)
                && within(created, signature.key_expiration_time(), now)
        })
}

/// A signature created by `now` and not past its own expiry.
fn in_force(signature: &Signature, now: u32) -> bool {
    matches!(
        signature.hash_alg(),
        Some(
            HashAlgorithm::Sha256
                | HashAlgorithm::Sha384
                | HashAlgorithm::Sha512
                | HashAlgorithm::Sha3_256
                | HashAlgorithm::Sha3_512
        )
    ) && signature
        .created()
        .map(Timestamp::as_secs)
        .is_some_and(|created| {
            created <= now && within(created, signature.signature_expiration_time(), now)
        })
}

/// Whether `start` plus `lifetime` is still ahead of `now`; no lifetime, or zero, never expires.
fn within(start: u32, lifetime: Option<ExpirationDuration>, now: u32) -> bool {
    lifetime
        .and_then(ExpirationDuration::as_secs)
        .is_none_or(|seconds| u64::from(start) + u64::from(seconds) > u64::from(now))
}

fn is_certification(signature: &Signature) -> bool {
    signature.is_certification() && signature.typ() != Some(SignatureType::CertRevocation)
}

fn names(user: &SignedUser, email: &str) -> bool {
    user.id
        .as_str()
        .and_then(user_id_address)
        .is_some_and(|address| address == js_trim(email).to_lowercase())
}

/// The address a user ID names: the whole ID or one terminal `<address>`, as clients' `userIdAddress` reads it.
fn user_id_address(id: &str) -> Option<String> {
    let id = js_trim(id);
    let address = match id.strip_suffix('>') {
        Some(rest) => {
            let (name, address) = rest.split_once('<')?;
            if name.contains('>') {
                return None;
            }
            address
        }
        None => id,
    };
    let (local, domain) = address.split_once('@')?;
    let part = |part: &str| {
        !part.is_empty()
            && !part.contains(|c: char| c.is_whitespace() || matches!(c, '@' | '<' | '>'))
    };
    (part(local) && part(domain)).then(|| address.to_lowercase())
}

/// Replaces the mailbox key; the account key must already be version 2 so the new vault secret is never sealed under the old one.
pub async fn rotate_key(
    state: &AppState,
    user: &RouteUser,
    request: MailKeyRotationRequest,
) -> Result<MailSignup, AppError> {
    let _lock = queries::acquire_provisioning_lock(state, &user.id).await?;
    if crate::e2ee::service::account_key_version(&state.db, &user.id).await? < 2 {
        return Err(AppError::Conflict(
            "Upgrade your account encryption key before your mail key.".into(),
        ));
    }
    if js_trim(&request.wrap_algorithm) != ROTATION_WRAP_ALGORITHM {
        return Err(AppError::field(
            "The vault secret must be sealed to your upgraded account key.",
            "wrapAlgorithm",
        ));
    }
    let Some(wrapped_secret) = service::optional_text(Some(&request.wrapped_secret)) else {
        return Err(AppError::field(
            "A vault secret sealed to your account key is required.",
            "wrappedSecret",
        ));
    };
    let public_key_armored = js_trim(&request.public_key_armored).to_owned();
    let fingerprint = service::verified_key_fingerprint(
        &public_key_armored,
        &service::normalize_fingerprint(&request.fingerprint),
    )?;
    if post_quantum_key_version(&public_key_armored) != 3 {
        return Err(AppError::field(
            "The new mailbox key must use ML-DSA-65+Ed25519 signatures and ML-KEM-768+X25519 encryption.",
            "publicKeyArmored",
        ));
    }
    let key_version = post_quantum_key_version(&public_key_armored);
    if request.vault_version != key_version {
        return Err(AppError::field(
            "The mailbox key and vault generations must match.",
            "vaultVersion",
        ));
    }
    let email = service::normalize_email_or_throw(&user.email)?;
    let created_at = key_created_at(&public_key_armored)
        .ok_or_else(|| AppError::field("The mailbox key is invalid.", "publicKeyArmored"))?;
    let encrypted_vault_b64 = js_trim(&request.encrypted_vault_b64).to_owned();
    let vault = service::stored_vault(
        request.vault_version,
        encrypted_vault_b64.clone(),
        &request.kdf,
        &request.kdf_params,
        wrapped_secret,
        Some(ROTATION_WRAP_ALGORITHM.to_owned()),
    )?;
    let missing =
        || AppError::NotFound("No encrypted vault backup was found for this mailbox.".into());
    let mailbox = service::find_or_attach(state, &user.id, &email)
        .await?
        .ok_or_else(missing)?;
    let current = queries::vault(&state.db, &mailbox.id)
        .await?
        .ok_or_else(missing)?;
    if i64::from(request.vault_version) < i64::from(current.vault_version) {
        return Err(AppError::Conflict(
            "Mail encryption cannot downgrade its key generation.".into(),
        ));
    }
    if current.encrypted_vault_b64 != js_trim(&request.expected_encrypted_vault_b64)
        && current.encrypted_vault_b64 != encrypted_vault_b64
    {
        return Err(service::vault_changed());
    }
    // A retry resumes with the committed directory key, never a re-armored copy, and that exact key is what must still be usable.
    let resume = mailbox
        .public_key_fingerprint
        .eq_ignore_ascii_case(&fingerprint);
    let (public_key_armored, created_at) = if resume {
        (
            mailbox.public_key_armored.clone(),
            mailbox.key_created_at.unwrap_or(created_at),
        )
    } else {
        (public_key_armored, created_at)
    };
    if post_quantum_key_version(&public_key_armored) != 3 {
        return Err(AppError::field(
            "The new mailbox key must use ML-DSA-65+Ed25519 signatures and ML-KEM-768+X25519 encryption.",
            "publicKeyArmored",
        ));
    }
    if !is_usable_mail_key(&public_key_armored, &mailbox.email) {
        return Err(AppError::field(
            "The new mailbox key must be current, unrevoked, bound to its encryption subkey and name your address.",
            "publicKeyArmored",
        ));
    }
    // Only the holder of the current key can replace it.
    if !resume
        && !certifies_rotation(
            &public_key_armored,
            &mailbox.public_key_armored,
            &mailbox.email,
        )
    {
        return Err(AppError::field(
            "The new mailbox key must be certified by the key it replaces. Update Solace and try again.",
            "publicKeyArmored",
        ));
    }
    if mailbox.stalwart_account_id.trim().is_empty() {
        return Err(AppError::Conflict(
            "Mailbox setup is incomplete. Try again.".into(),
        ));
    }
    queries::upsert_vault(&state.db, &mailbox.id, vault).await?;

    let admin = Admin::new(state);
    let token = owner_access_token(
        state,
        &admin,
        &user.id,
        &mailbox.email,
        &mailbox.stalwart_account_id,
    )
    .await?;
    let owner = admin.with_owner_token(&token);
    let account_id = &mailbox.stalwart_account_id;
    let key_id = owner
        .ensure_public_key(
            account_id,
            &public_key_armored,
            Some("Solace mailbox OpenPGP key"),
        )
        .await
        .map_err(service::upstream)?;
    owner
        .enable_encryption_at_rest(account_id, &key_id)
        .await
        .map_err(service::upstream)?;
    queries::rotate_entry_key(
        &state.db,
        &mailbox.id,
        RotatedKey {
            stalwart_public_key_id: &key_id,
            public_key_armored: &public_key_armored,
            fingerprint: &fingerprint,
            key_algorithm: if key_version >= 3 {
                POST_QUANTUM_SIGNED_KEY_ALGORITHM
            } else {
                POST_QUANTUM_KEY_ALGORITHM
            },
            key_created_at: created_at,
        },
    )
    .await?;
    if owner
        .destroy_other_public_keys(account_id, &key_id)
        .await
        .is_err()
    {
        tracing::warn!("Replaced mailbox keys stayed registered after rotation");
    }
    tracing::info!("Rotated mailbox key");
    Ok(MailSignup {
        email: mailbox.email,
        display_name: mailbox.display_name,
        stalwart_account_id: MailAccountId(mailbox.stalwart_account_id),
        stalwart_public_key_id: key_id,
        fingerprint,
        encryption_at_rest_enabled: true,
    })
}

/// Turns off Stalwart's encrypt-on-append under the rotation lock, so a stale read can never write back a key a rotation replaced.
pub async fn disable_append_encryption(
    state: &AppState,
    user: &RouteUser,
) -> Result<SuccessMessage, AppError> {
    let _lock = queries::acquire_provisioning_lock(state, &user.id).await?;
    let email = service::normalize_email_or_throw(&user.email)?;
    let mailbox = service::find_or_attach(state, &user.id, &email)
        .await?
        .ok_or_else(|| AppError::NotFound("No mailbox is linked to this account.".into()))?;
    let admin = Admin::new(state);
    let token = owner_access_token(
        state,
        &admin,
        &user.id,
        &mailbox.email,
        &mailbox.stalwart_account_id,
    )
    .await?;
    admin
        .with_owner_token(&token)
        .disable_append_encryption(&mailbox.stalwart_account_id)
        .await
        .map_err(service::upstream)?;
    Ok(SuccessMessage {
        success: true,
        message: "Encrypt-on-append is off.".into(),
    })
}

/// A Stalwart bearer for the caller's own mailbox, minted with its bridge secret.
async fn owner_access_token(
    state: &AppState,
    admin: &Admin<'_>,
    user_id: &str,
    email: &str,
    account_id: &str,
) -> Result<String, AppError> {
    let secret = bridge::secret(state.config.mail_bridge_hmac_key.as_deref(), user_id, email)
        .map_err(AppError::internal)?;
    let token = match service::owner_token(state, admin, email, &secret).await {
        Err(crate::integrations::stalwart::admin::AdminError::LoginRejected) => {
            service::ensure_bridge_password(state, admin, account_id, &secret)
                .await
                .map_err(service::upstream)?;
            service::owner_token(state, admin, email, &secret)
                .await
                .map_err(service::upstream)?
        }
        result => result.map_err(service::upstream)?,
    };
    Ok(token.access_token)
}

#[cfg(test)]
mod tests {
    use super::{certifies_rotation, post_quantum_key_version, user_id_address};

    macro_rules! fixture {
        ($name:literal) => {
            include_str!(concat!(
                "../../../../crates/solace-api-tests/fixtures/pgp/",
                $name
            ))
        };
    }

    #[test]
    fn verifies_openpgpjs_hybrid_signatures_on_a_v6_certificate() {
        assert_eq!(post_quantum_key_version(fixture!("pq-signed.asc")), 3);
        assert!(super::is_usable_mail_key(
            fixture!("pq-signed.asc"),
            "pq-fixture@solace.test"
        ));
    }

    #[test]
    fn recognizes_superseded_hybrid_profiles_without_accepting_classical_alternatives() {
        assert_eq!(post_quantum_key_version(fixture!("pq1.asc")), 2);
        assert_eq!(post_quantum_key_version(fixture!("pq2.asc")), 2);
        assert_eq!(
            post_quantum_key_version(fixture!("pq-mixed.asc")),
            0,
            "a classical subkey beside ML-KEM"
        );
        assert_eq!(post_quantum_key_version(fixture!("test1.asc")), 0);
        assert_eq!(post_quantum_key_version("not a key"), 0);
    }

    #[test]
    fn an_uncertified_or_unreadable_replacement_is_no_rotation_proof() {
        let email = "rotation-next@solace.test";
        assert!(!certifies_rotation(
            fixture!("pq1.asc"),
            fixture!("test1.asc"),
            email
        ));
        assert!(!certifies_rotation(
            fixture!("pq1.asc"),
            fixture!("pq1.asc"),
            email
        ));
        assert!(!certifies_rotation(
            "not a key",
            fixture!("test1.asc"),
            email
        ));
        assert!(!certifies_rotation(fixture!("pq1.asc"), "not a key", email));
    }

    #[test]
    fn an_openpgpjs_v4_certification_of_its_v6_successor_proves_the_rotation() {
        let (origin, next) = (
            fixture!("openpgpjs-rotation-origin.asc"),
            fixture!("openpgpjs-rotation-next.asc"),
        );
        assert!(certifies_rotation(next, origin, "typo@solace.test"));
        assert!(!certifies_rotation(
            next,
            fixture!("test1.asc"),
            "typo@solace.test"
        ));
        assert!(!certifies_rotation(next, origin, "other@solace.test"));
    }

    #[test]
    fn a_v4_certification_binds_the_exact_key_and_user_id_it_signed() {
        let origin = super::read_key(fixture!("openpgpjs-rotation-origin.asc")).unwrap();
        let next = super::read_key(fixture!("openpgpjs-rotation-next.asc")).unwrap();
        let other = super::read_key(fixture!("pq-signed.asc")).unwrap();
        let user = &next.details.users[0];
        let by_origin = user
            .signatures
            .iter()
            .filter(|signature| {
                super::v4_certifies(signature, &next.primary_key, &origin.primary_key, &user.id)
            })
            .collect::<Vec<_>>();
        assert_eq!(by_origin.len(), 1);
        let signature = by_origin[0];
        assert!(!super::v4_certifies(
            signature,
            &other.primary_key,
            &origin.primary_key,
            &user.id
        ));
        assert!(!super::v4_certifies(
            signature,
            &next.primary_key,
            &origin.primary_key,
            &other.details.users[0].id
        ));
        assert!(!super::v4_certifies(
            signature,
            &next.primary_key,
            &other.primary_key,
            &user.id
        ));
    }

    #[test]
    fn a_user_id_names_only_one_whole_address() {
        for (id, address) in [
            ("Owner <Owner@Solace.test>", Some("owner@solace.test")),
            ("<owner@solace.test>", Some("owner@solace.test")),
            (" owner@solace.test ", Some("owner@solace.test")),
            ("Owner <owner@solace.test> trailing", None),
            ("<other@solace.test> <owner@solace.test>", None),
            ("Owner <owner@solace.test>>", None),
            ("Owner <owner@solace.test", None),
            ("Owner owner@solace.test", None),
            ("Owner <owner@@solace.test>", None),
        ] {
            assert_eq!(user_id_address(id).as_deref(), address, "{id}");
        }
    }
}
