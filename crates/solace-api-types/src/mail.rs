//! `/api/mail/*` and the Stalwart webhook: mailbox provisioning, vault backups, the key directory, mail tokens and sync.

use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::common::Timestamp;

crate::id_types!(
    /// A Stalwart account id, which is also the JMAP `accountId`.
    MailAccountId,
);

crate::text_enums!(
    MailKeySource { Internal = "internal" }
    MailKeyTrust { Verified = "verified" }
    MailChangedEventKind { MailChanged = "mail.changed" }
);

/// `GET /api/mail/account`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailAccountStatus {
    pub email: String,
    #[schema(required = true)]
    pub display_name: Option<String>,
    pub provisioned: bool,
    pub mailbox_approved: bool,
    /// The directory key's fingerprint, which a client compares with its vault to finish an interrupted key rotation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

/// Argon2id parameters of the encrypted private-key vault.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailVaultKdfParams {
    pub salt_b64: String,
    #[serde(rename = "memoryKiB")]
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

/// `POST /api/mail/account/bootstrap`; the mailbox address is the session user's email.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailBootstrapRequest {
    pub public_key_armored: String,
    pub fingerprint: String,
    pub algorithm: String,
    pub created_at: String,
    #[schema(minimum = 3, maximum = 3)]
    pub vault_version: u32,
    pub encrypted_vault_b64: String,
    pub kdf: String,
    pub kdf_params: MailVaultKdfParams,
    pub wrapped_secret: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    #[schema(value_type = Option<String>)]
    pub wrap_algorithm: Option<Option<String>>,
}

/// The provisioned mailbox returned by bootstrap.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailSignup {
    pub email: String,
    #[schema(required = true)]
    pub display_name: Option<String>,
    pub stalwart_account_id: MailAccountId,
    pub stalwart_public_key_id: String,
    pub fingerprint: String,
    pub encryption_at_rest_enabled: bool,
}

/// `PUT /api/mail/account/vault-backup`; an omitted or null seal keeps the stored one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailVaultBackupRequest {
    #[schema(minimum = 3, maximum = 3)]
    pub vault_version: u32,
    pub encrypted_vault_b64: String,
    pub kdf: String,
    pub kdf_params: MailVaultKdfParams,
    /// Absent keeps the stored seal; a vault is never left unsealed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub wrapped_secret: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "serde_with::rust::double_option"
    )]
    #[schema(value_type = Option<String>)]
    pub wrap_algorithm: Option<Option<String>>,
    /// The stored vault this write replaces; required once the stored vault is version 2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub expected_encrypted_vault_b64: Option<String>,
}

/// `POST /api/mail/account/key-rotation`: the replacement key and the vault that already holds it with the earlier keys.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailKeyRotationRequest {
    pub public_key_armored: String,
    pub fingerprint: String,
    pub created_at: String,
    #[schema(minimum = 3, maximum = 3)]
    pub vault_version: u32,
    pub encrypted_vault_b64: String,
    pub kdf: String,
    pub kdf_params: MailVaultKdfParams,
    pub wrapped_secret: String,
    pub wrap_algorithm: String,
    /// The stored vault this rotation replaces; a retry may send the vault it already stored.
    pub expected_encrypted_vault_b64: String,
}

/// `GET /api/mail/account/vault-backup` and the answer of its `PUT`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailVaultBackup {
    pub email: String,
    pub vault_version: u32,
    pub encrypted_vault_b64: String,
    pub kdf: String,
    pub kdf_params: MailVaultKdfParams,
    pub wrapped_secret: String,
    #[schema(required = true)]
    pub wrap_algorithm: Option<String>,
}

/// `GET /api/mail/config`, public.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailConfig {
    pub default_domain: String,
    pub discovery_base_url: String,
    pub signup_enabled: bool,
    pub oauth: MailOAuthConfig,
    /// Null when Stalwart's limits could not be read.
    #[schema(required = true)]
    pub server_limits: Option<MailServerLimits>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailOAuthConfig {
    pub mail_token_endpoint: String,
}

/// Stalwart's Email and Jmap singleton limits; a field is absent when Stalwart did not report it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailServerLimits {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_blob_upload_bytes: Option<u64>,
    #[schema(required = true)]
    pub max_attachment_size_bytes: Option<u64>,
    #[schema(required = true)]
    pub max_message_size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_mailbox_depth: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_mailbox_name_length: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_mailboxes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_identities: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_folders: Option<Vec<MailDefaultFolder>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub get_max_results: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query_max_results: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_method_calls: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_concurrent_uploads: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_request_size_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload_ttl_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailDefaultFolder {
    pub role: String,
    pub name: String,
    pub create: bool,
    pub subscribe: bool,
}

/// `GET /api/mail/keys/:email`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailDirectoryKey {
    pub email: String,
    pub public_key_armored: String,
    pub fingerprint: String,
    pub source: MailKeySource,
    pub trust: MailKeyTrust,
}

/// `GET /api/mail/oauth/access-token`: a Stalwart bearer; the wire keeps OAuth's snake_case.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct MailAccessToken {
    pub access_token: String,
    pub expires_in: u64,
    /// Epoch seconds.
    pub expires_at: u64,
}

/// `GET /api/mail/sync` query.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct MailSyncQuery {
    pub account_id: MailAccountId,
}

/// `GET /api/mail/sync`: JMAP deltas since the stored state, plus the invitation import they triggered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailSyncResult {
    pub account_id: MailAccountId,
    /// True when this call stored the first JMAP state for the mailbox.
    pub initialized: bool,
    pub changed_types: Vec<String>,
    pub email: MailSyncCollection,
    pub mailbox: MailSyncCollection,
    pub thread: MailSyncCollection,
    pub calendar_import: MailCalendarImportSummary,
}

/// One JMAP type's changes; `records` are Stalwart's objects passed through.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailSyncCollection {
    #[schema(required = true)]
    pub old_state: Option<String>,
    pub new_state: String,
    pub created: Vec<String>,
    pub updated: Vec<String>,
    pub destroyed: Vec<String>,
    pub records: Vec<serde_json::Value>,
}

/// What invitation auto-filing did with the ICS parts it found; also the answer of `POST /api/events/invitations/import-ics`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailCalendarImportSummary {
    pub messages_scanned: u32,
    pub ics_parts_found: u32,
    pub events_created: u32,
    pub events_updated: u32,
    pub events_deleted: u32,
    pub errors: Vec<String>,
}

/// The `mail.changed` server-sent event of `GET /api/realtime/mail`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailChangedEvent {
    #[serde(rename = "type")]
    pub kind: MailChangedEventKind,
    pub account_id: MailAccountId,
    pub changed_types: Vec<String>,
    pub received_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub sync: Option<MailSyncResult>,
}

/// `POST /api/internal/stalwart/webhook`; `enqueuedCount` counts events handed to the push outbox, duplicates included.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct StalwartWebhookResult {
    pub ok: bool,
    pub processed_count: u32,
    pub enqueued_count: u32,
    pub ignored_count: u32,
}

/// The webhook's refusals, which are not the API envelope.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct StalwartWebhookError {
    pub error: String,
    pub message: String,
}

/// The sealed directory of opaque correspondent record ids.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailTrust {
    #[schema(required = true, max_length = 1_400_000)]
    pub encrypted_trust: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PutMailTrustRequest {
    #[schema(min_length = 1, max_length = 1_400_000)]
    pub encrypted_trust: String,
    #[serde(deserialize_with = "Option::deserialize")]
    #[schema(required = true, max_length = 1_400_000)]
    pub expected_encrypted_trust: Option<String>,
    /// Retain the listed records, supplying ciphertext only for newly allocated ids.
    #[schema(max_items = 512)]
    pub records: Vec<MailTrustRecordWrite>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailTrustRecordWrite {
    #[schema(pattern = "^[0-9a-f]{32}$")]
    pub record_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, min_length = 1, max_length = 1_400_000)]
    pub encrypted_record: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GetMailTrustRecordRequest {
    #[schema(pattern = "^[0-9a-f]{32}$")]
    pub record_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailTrustRecord {
    #[schema(min_length = 1, max_length = 1_400_000)]
    pub encrypted_record: String,
}

/// An extra address of the caller's mailbox, whose label and note only their devices can read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailMaskedAddress {
    pub id: String,
    pub email: String,
    pub enabled: bool,
    #[schema(required = true)]
    pub encrypted_details: Option<String>,
    #[schema(required = true)]
    pub expires_at: Option<Timestamp>,
}

/// `GET /api/mail/masked-addresses`, newest first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailMaskedAddressList {
    pub addresses: Vec<MailMaskedAddress>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateMailMaskedAddressRequest {
    /// Proposed by the client, so repeating a request whose answer was lost makes no second address.
    #[schema(pattern = "^[0-9a-f]{32}$")]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(
        nullable = false,
        max_length = 4_096,
        pattern = r"^enc1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$"
    )]
    pub encrypted_details: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false, minimum = 1, maximum = 365)]
    pub expires_in_days: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateMailMaskedAddressRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(
        nullable = false,
        max_length = 4_096,
        pattern = r"^enc1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$"
    )]
    pub encrypted_details: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailSenderLogoRequest {
    /// A From domain whose DMARC pass the client checked; sent in the body so it never sits in a URL.
    #[schema(min_length = 4, max_length = 253)]
    pub domain: String,
}

/// The domain's verified BIMI logo as a small WebP `data:` URL, or null.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailSenderLogo {
    #[schema(required = true)]
    pub logo: Option<String>,
}
