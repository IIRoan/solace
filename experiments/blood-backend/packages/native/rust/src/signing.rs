//! ES256 signatures, which Blood's `std.crypto` and `jwt` package do not make.

use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::pkcs8::DecodePrivateKey;
use serde::Deserialize;

use crate::Outcome;

#[derive(Deserialize)]
struct Request<'a> {
    /// A PKCS#8 PEM.
    #[serde(borrow)]
    key: std::borrow::Cow<'a, str>,
    #[serde(borrow)]
    message: std::borrow::Cow<'a, str>,
}

/// The 64 raw bytes `r || s` a JWT carries, for a JSON `{ key, message }`.
pub fn es256(input: &[u8]) -> Outcome {
    let request: Request = serde_json::from_slice(input).map_err(|_| "invalid")?;
    let key = SigningKey::from_pkcs8_pem(&request.key).map_err(|_| "invalid key")?;
    let signature: Signature = key.sign(request.message.as_bytes());
    Ok(signature.to_bytes().to_vec())
}

#[cfg(test)]
mod tests {
    use p256::ecdsa::VerifyingKey;
    use p256::ecdsa::signature::Verifier;
    use p256::pkcs8::{EncodePrivateKey, LineEnding};

    use super::*;

    #[test]
    fn signatures_hold_under_the_key_and_an_unreadable_key_is_refused() {
        let key = SigningKey::from_slice(&[7; 32]).unwrap();
        let pem = key.to_pkcs8_pem(LineEnding::LF).unwrap();
        let input = |key: &str| serde_json::json!({ "key": key, "message": "header.claims" }).to_string();
        let signed = es256(input(&pem).as_bytes()).unwrap();
        let signature = Signature::from_slice(&signed).unwrap();
        assert!(VerifyingKey::from(&key).verify(b"header.claims", &signature).is_ok());
        assert_eq!(es256(input("not a key").as_bytes()), Err("invalid key".into()));
    }
}
