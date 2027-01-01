//! WebAuthn ceremonies on webauthn-rs-core, answering what simplewebauthn answers; errors are fixed text and never echo the submitted response.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use webauthn_rs_core::WebauthnCore;
use webauthn_rs_core::error::WebauthnError;
use webauthn_rs_core::proto::{
    AttestationFormat, AttestationMetadata, AuthenticationState, COSEAlgorithm, COSEKey, Credential, ParsedAttestation, ParsedAttestationData,
    PublicKeyCredential, RegisterPublicKeyCredential, RegisteredExtensions, RegistrationState, UserVerificationPolicy,
};

use crate::Outcome;

/// Offered and verified alike: webauthn-rs-core 0.6 cannot verify EdDSA, and a P-521 signature never verifies.
const ALGORITHMS: [COSEAlgorithm; 2] = [COSEAlgorithm::ES256, COSEAlgorithm::RS256];
const TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ceremony {
    origin: String,
    rp_id: String,
    challenge: String,
    response: Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assertion {
    ceremony: Ceremony,
    credential_id: String,
    public_key: String,
    counter: i32,
    backed_up: bool,
}

/// What the passkey row keeps.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Registered {
    credential_id: String,
    public_key: String,
    counter: u32,
    device_type: &'static str,
    backed_up: bool,
    aaguid: String,
    transports: String,
}

/// The new counter, or null when a well-formed signature does not verify.
#[derive(Serialize)]
struct Verified {
    counter: Option<u32>,
}

fn input<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, String> {
    serde_json::from_slice(bytes).map_err(|_| "malformed input".into())
}

fn answer(value: &impl Serialize) -> Outcome {
    serde_json::to_vec(value).map_err(|_| "unserializable answer".into())
}

fn webauthn(ceremony: &Ceremony) -> Result<WebauthnCore, String> {
    let url = url::Url::parse(&ceremony.origin).map_err(|e| e.to_string())?;
    Ok(WebauthnCore::new_unsafe_experts_only("Solace", &ceremony.rp_id, vec![url], TIMEOUT, None, None))
}

/// `verifyRegistrationResponse` without required user verification.
pub fn register(bytes: &[u8]) -> Outcome {
    let ceremony: Ceremony = input(bytes)?;
    let response = &ceremony.response;
    check_credential(response)?;
    let transports = transports(response)?;
    let credential: RegisterPublicKeyCredential =
        serde_json::from_value(signed_part(response)).map_err(|_| "the credential is not a registration response")?;
    let state: RegistrationState = serde_json::from_value(json!({
        "policy": "preferred",
        "exclude_credentials": [],
        "challenge": ceremony.challenge,
        "credential_algorithms": ALGORITHMS,
        "require_resident_key": false,
        "authenticator_attachment": null,
        "extensions": {},
        "allow_synchronised_authenticators": true,
    }))
    .map_err(|e| e.to_string())?;
    let verified = webauthn(&ceremony)?.register_credential(&credential, &state, None).map_err(|e| e.to_string())?;
    let (aaguid, public_key) = attested_key(credential.response.attestation_object.as_slice())?;
    answer(&Registered {
        credential_id: URL_SAFE_NO_PAD.encode(verified.cred_id.as_slice()),
        public_key: STANDARD.encode(public_key),
        counter: verified.counter,
        device_type: if verified.backup_eligible { "multiDevice" } else { "singleDevice" },
        backed_up: verified.backup_state,
        aaguid,
        transports,
    })
}

/// `verifyAuthenticationResponse` against the stored COSE key.
pub fn authenticate(bytes: &[u8]) -> Outcome {
    let Assertion { ceremony, credential_id, public_key, counter, backed_up } = input(bytes)?;
    check_credential(&ceremony.response)?;
    let assertion: PublicKeyCredential =
        serde_json::from_value(signed_part(&ceremony.response)).map_err(|_| "the credential is not an authentication response")?;
    let flags = assertion.response.authenticator_data.as_slice().get(32).copied().ok_or("authenticatorData is too short")?;
    let key = STANDARD.decode(public_key).map_err(|e| e.to_string())?;
    let key: serde_cbor_2::Value = serde_cbor_2::from_slice(&key).map_err(|e| e.to_string())?;
    let stored = Credential {
        cred_id: URL_SAFE_NO_PAD.decode(credential_id).map_err(|e| e.to_string())?,
        cred: COSEKey::try_from(&key).map_err(|e| e.to_string())?,
        counter: u32::try_from(counter).unwrap_or(0),
        transports: None,
        user_verified: false,
        // simplewebauthn keeps no backup eligibility, so the assertion's own flag is taken as registered.
        backup_eligible: flags & 0x08 != 0,
        backup_state: backed_up,
        registration_policy: UserVerificationPolicy::Preferred,
        extensions: RegisteredExtensions::none(),
        attestation: ParsedAttestation { data: ParsedAttestationData::None, metadata: AttestationMetadata::None },
        attestation_format: AttestationFormat::None,
    };
    let state: AuthenticationState = serde_json::from_value(json!({
        "credentials": [stored],
        "policy": "preferred",
        "challenge": ceremony.challenge,
        "appid": null,
        "allow_backup_eligible_upgrade": true,
    }))
    .map_err(|e| e.to_string())?;
    match webauthn(&ceremony)?.authenticate_credential(&assertion, &state) {
        Ok(result) => answer(&Verified { counter: Some(result.counter()) }),
        Err(WebauthnError::AuthenticationFailure) => answer(&Verified { counter: None }),
        // webauthn-rs's Display texts are fixed; its Debug carries parsed client data.
        Err(error) => Err(error.to_string()),
    }
}

/// simplewebauthn's checks on the credential envelope before it verifies anything.
fn check_credential(response: &Value) -> Result<(), String> {
    let text = |name: &str| response.get(name).and_then(Value::as_str);
    let id = text("id").filter(|id| !id.is_empty()).ok_or("Missing credential ID")?;
    if text("rawId") != Some(id) {
        return Err("Credential ID was not base64url-encoded".into());
    }
    if text("type") != Some("public-key") {
        return Err("Unexpected credential type".into());
    }
    Ok(())
}

fn transports(response: &Value) -> Result<String, String> {
    match response["response"].get("transports") {
        None | Some(Value::Null) => Ok(String::new()),
        Some(Value::Array(items)) => {
            let names = items.iter().map(|item| item.as_str().map_or_else(|| item.to_string(), str::to_owned));
            Ok(names.collect::<Vec<_>>().join(","))
        }
        Some(_) => Err("transports is not an array".into()),
    }
}

/// The response without its unsigned parts (transports, client extension results), which simplewebauthn does not verify.
fn signed_part(response: &Value) -> Value {
    let mut response = response.clone();
    if let Some(object) = response.as_object_mut() {
        object.remove("clientExtensionResults");
        object.remove("extensions");
        if let Some(inner) = object.get_mut("response").and_then(Value::as_object_mut) {
            inner.remove("transports");
        }
    }
    response
}

/// The AAGUID and the CBOR COSE key from the attested credential data in `authData`.
fn attested_key(attestation_object: &[u8]) -> Result<(String, Vec<u8>), String> {
    use serde_cbor_2::Value as Cbor;
    let object: Cbor = serde_cbor_2::from_slice(attestation_object).map_err(|_| "the attestation object is not CBOR")?;
    let Cbor::Map(object) = object else {
        return Err("attestation object is not a map".into());
    };
    let Some(Cbor::Bytes(auth_data)) = object.get(&Cbor::Text("authData".into())) else {
        return Err("attestation object has no authData".into());
    };
    // The RP ID hash (32 bytes), flags (1) and counter (4) come before the AAGUID and the credential id length.
    let aaguid = auth_data.get(37..53).ok_or("authData has no AAGUID")?;
    let id_length = auth_data
        .get(53..55)
        .and_then(|bytes| <[u8; 2]>::try_from(bytes).ok())
        .map(|bytes| usize::from(u16::from_be_bytes(bytes)))
        .ok_or("authData has no credential id")?;
    let key = auth_data.get(55 + id_length..).ok_or("authData has no public key")?;
    let mut decoder = serde_cbor_2::Deserializer::from_slice(key);
    Cbor::deserialize(&mut decoder).map_err(|_| "the public key is not CBOR")?;
    let key = key[..decoder.byte_offset()].to_vec();
    let aaguid = uuid::Uuid::from_slice(aaguid).map_err(|e| e.to_string())?;
    Ok((aaguid.hyphenated().to_string(), key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_cose_key_and_aaguid_come_from_the_attested_credential_data() {
        use serde_cbor_2::Value as Cbor;
        let key = Cbor::Map([(Cbor::Integer(1), Cbor::Integer(2)), (Cbor::Integer(3), Cbor::Integer(-7))].into());
        let key = serde_cbor_2::to_vec(&key).unwrap();
        let mut auth_data = vec![0u8; 37];
        auth_data.extend((1..=16).collect::<Vec<u8>>());
        auth_data.extend(2u16.to_be_bytes());
        auth_data.extend([9, 9]);
        auth_data.extend(&key);
        auth_data.extend([0xa0]);
        let object = Cbor::Map([(Cbor::Text("authData".into()), Cbor::Bytes(auth_data))].into());
        let (aaguid, cose) = attested_key(&serde_cbor_2::to_vec(&object).unwrap()).unwrap();
        assert_eq!(aaguid, "01020304-0506-0708-090a-0b0c0d0e0f10");
        assert_eq!(cose, key, "trailing extension data is not part of the key");
    }

    #[test]
    fn verifier_errors_never_echo_the_submitted_response() {
        let marker = "submitted-content-marker";
        let response = json!({"id": "a", "rawId": "a", "type": "public-key", "response": marker});
        let ceremony = json!({"origin": "https://solace.onl", "rpId": "solace.onl", "challenge": "challenge", "response": response});
        let assertion = json!({"ceremony": ceremony, "credentialId": "a", "publicKey": "", "counter": 0, "backedUp": false});
        for refused in [register(ceremony.to_string().as_bytes()), authenticate(assertion.to_string().as_bytes())] {
            let error = refused.unwrap_err();
            assert!(!error.contains(marker), "{error}");
        }
    }

    #[test]
    fn credential_envelopes_are_checked_like_simplewebauthn() {
        assert!(check_credential(&json!({"id": "a", "rawId": "a", "type": "public-key"})).is_ok());
        assert!(check_credential(&json!({"id": "a", "rawId": "b", "type": "public-key"})).is_err());
        assert!(check_credential(&json!({"id": "", "rawId": "", "type": "public-key"})).is_err());
        assert!(check_credential(&json!({"id": "a", "rawId": "a", "type": "other"})).is_err());
    }
}
