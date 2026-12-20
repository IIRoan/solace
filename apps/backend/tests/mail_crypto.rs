//! Published rPGP interoperability, hybrid signatures and encrypted-message salt checks.

use pgp::composed::{Deserializable, MessageBuilder, SignedPublicKey};
use pgp::crypto::hash::HashAlgorithm;
use pgp::crypto::{Signer, ml_dsa65_ed25519, ml_dsa87_ed448};
use pgp::crypto::{
    aead::{AeadAlgorithm, ChunkSize},
    sym::SymmetricKeyAlgorithm,
};
use pgp::packet::{Packet, PacketParser, SymEncryptedProtectedDataConfig};
use pgp::types::{MlDsa65Ed25519PublicParams, MlDsa87Ed448PublicParams, SignatureBytes};

const DIGEST: &[u8] = &[42; 64];
const CERTIFICATE: &str =
    include_str!("../../../crates/solace-api-tests/fixtures/pgp/pq-signed.asc");

#[test]
fn independently_encrypted_messages_use_distinct_nonzero_salts() {
    let (certificate, _) = SignedPublicKey::from_string(CERTIFICATE).unwrap();
    let mut rng = rand::rng();
    let mut salts = Vec::new();
    for _ in 0..2 {
        let mut builder = MessageBuilder::from_bytes("", b"synthetic salt regression".as_slice())
            .seipd_v2(
                &mut rng,
                SymmetricKeyAlgorithm::AES256,
                AeadAlgorithm::Ocb,
                ChunkSize::try_from(6u8).unwrap(),
            );
        builder
            .encrypt_to_key(&mut rng, &certificate.public_subkeys[0].key)
            .unwrap();
        let bytes = builder.to_vec(&mut rng).unwrap();
        let salt = PacketParser::new(bytes.as_slice())
            .find_map(|packet| {
                if let Packet::SymEncryptedProtectedData(data) = packet.unwrap()
                    && let SymEncryptedProtectedDataConfig::V2 { salt, .. } = data.config()
                {
                    return Some(*salt);
                }
                None
            })
            .unwrap();
        assert_ne!(salt, [0; 32]);
        salts.push(salt);
    }
    assert_ne!(salts[0], salts[1]);
}

#[test]
fn hybrid_signatures_require_both_components() {
    let key = ml_dsa65_ed25519::SecretKey::try_from_bytes([7; 32], [11; 32]).unwrap();
    let public = MlDsa65Ed25519PublicParams::from(&key);
    let SignatureBytes::Native(signature) = key.sign(HashAlgorithm::Sha512, DIGEST).unwrap() else {
        panic!("a hybrid signature uses native encoding");
    };
    let verify = |signature: &[u8]| {
        ml_dsa65_ed25519::verify(
            &public.ed25519,
            &public.ml_dsa,
            HashAlgorithm::Sha512,
            DIGEST,
            signature,
        )
    };
    assert!(verify(&signature).is_ok());
    for offset in [0, 64] {
        let mut tampered = signature.to_vec();
        tampered[offset] ^= 1;
        assert!(verify(&tampered).is_err());
    }
    assert!(verify(&signature[..64]).is_err());
}

#[test]
fn ml_dsa87_signatures_require_both_components() {
    let key = ml_dsa87_ed448::SecretKey::try_from_bytes([7; 57], [11; 32]).unwrap();
    let public = MlDsa87Ed448PublicParams::from(&key);
    let SignatureBytes::Native(signature) = key.sign(HashAlgorithm::Sha512, DIGEST).unwrap() else {
        panic!("a hybrid signature uses native encoding");
    };
    let verify = |signature: &[u8]| {
        ml_dsa87_ed448::verify(
            &public.ed448,
            &public.ml_dsa,
            HashAlgorithm::Sha512,
            DIGEST,
            signature,
        )
    };
    assert!(verify(&signature).is_ok());
    for offset in [0, 114] {
        let mut tampered = signature.to_vec();
        tampered[offset] ^= 1;
        assert!(verify(&tampered).is_err());
    }
}

#[test]
fn ml_dsa_rejects_repeated_hint_indices() {
    let key = ml_dsa65_ed25519::SecretKey::try_from_bytes([7; 32], [11; 32]).unwrap();
    let public = MlDsa65Ed25519PublicParams::from(&key);
    let SignatureBytes::Native(signature) = key.sign(HashAlgorithm::Sha512, DIGEST).unwrap() else {
        panic!("a hybrid signature uses native encoding");
    };
    assert!(
        ml_dsa65_ed25519::verify(
            &public.ed25519,
            &public.ml_dsa,
            HashAlgorithm::Sha512,
            DIGEST,
            &repeat_hint(&signature, 55, 6),
        )
        .is_err(),
        "duplicate hint indices must be rejected"
    );
}

/// Adds a duplicate without changing the hint polynomial, while retaining every original hint and zero padding.
fn repeat_hint(signature: &[u8], slots: usize, polynomials: usize) -> Vec<u8> {
    let mut bytes = signature.to_vec();
    let counts = bytes.len() - polynomials;
    let hints = counts - slots;
    let used = usize::from(bytes[bytes.len() - 1]);
    assert!(
        used > 0 && used < slots,
        "the fixture must leave room for a duplicate"
    );
    let polynomial = bytes[counts..]
        .iter()
        .take_while(|&&count| count == 0)
        .count();
    let first = bytes[hints];
    bytes.copy_within(hints..hints + used, hints + 1);
    bytes[hints] = first;
    for count in &mut bytes[counts + polynomial..] {
        *count += 1;
    }
    bytes
}
