//! `/api/e2ee`: client-owned wrapping keys, the password envelope and raw records for re-encryption.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::common::{CalendarId, CategoryId, EventId, SubscriptionId, Timestamp, UserId};

/// What the caller's account still stores in an older form, which the client re-seals in the background after unlock.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionUpgrades {
    /// Sealed events whose colour or category still sits in a readable column.
    pub events_with_readable_attributes: Vec<EventId>,
    /// Events whose pending reminders lack a sealed title or lead.
    pub events_with_unsealed_reminders: Vec<EventId>,
    /// Sealed events whose content is not yet bound to their row id.
    pub events_with_unbound_content: Vec<EventId>,
    /// Sealed events still using a retired account key after the account migrated; independent of row binding.
    pub events_with_retired_account_key: Vec<EventId>,
    /// Trash entries whose events are not yet bound; a restore lists them above, and none may remain before the account is marked bound.
    pub trash_with_unbound_content: i64,
    /// Invitation copies the server still stores readable.
    pub readable_invitations: i64,
    /// Whether the app preferences are still stored readable.
    pub unsealed_settings: bool,
    /// Feeds whose name is still stored readable.
    pub subscriptions_with_readable_names: Vec<SubscriptionId>,
    /// Feeds whose URL is still stored readable.
    pub subscriptions_with_readable_urls: Vec<SubscriptionId>,
}

/// Migration progress derived from committed key generations and activated mailbox encryption.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionMigrationStatus {
    pub account_key_version: i32,
    pub mail_key_version: i32,
    pub mail_required: bool,
    pub migrated: bool,
}

/// Mutable account ciphertext supported by the historical-content compare-and-replace endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum RetainedContentKind {
    CalendarName,
    CategoryName,
    AppSettings,
    MailSettings,
    RecentContacts,
    SubscriptionUrl,
    TrashEvent,
    ReminderTitle,
    ReminderLead,
    TrashReminderTitle,
    TrashReminderLead,
}

/// Counts describe public envelope metadata, not proof that the ciphertext opens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RetainedContentCount {
    pub kind: String,
    pub total: i64,
    pub generation_one: i64,
    pub unclassified: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RetainedContent {
    pub kind: RetainedContentKind,
    pub id: String,
    pub encrypted_content: String,
    /// The stored AAD format, which resealing preserves independently of the payload key generation.
    pub encryption_key_version: i32,
    /// Original event identity for authenticated event/reminder AAD; never a new row identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub event_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetainedContentCursor {
    pub kind: RetainedContentKind,
    pub id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RetainedContentQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub after_kind: Option<RetainedContentKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub after_id: Option<String>,
}

/// A bounded resumable batch and owner-only aggregate inventory; unmeasured domains prevent retirement claims.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RetainedContentInventory {
    pub account_key_version: i32,
    pub counts: Vec<RetainedContentCount>,
    pub batch: Vec<RetainedContent>,
    /// More candidates follow the last returned row. This is pagination, never retirement proof.
    #[schema(required = true)]
    pub next_cursor: Option<RetainedContentCursor>,
    pub unmeasured: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub enum RetainedContentAlgorithm {
    #[serde(rename = "AES-GCM")]
    AesGcm,
}

/// Public ciphertext metadata, validated with the request; decrypted JSON remains opaque to the server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RetainedContentEnvelope {
    #[schema(minimum = 2, maximum = 2)]
    pub version: i32,
    pub algorithm: RetainedContentAlgorithm,
    pub iv: String,
    pub ciphertext: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResealRetainedContentRequest {
    pub kind: RetainedContentKind,
    pub id: String,
    pub expected_encrypted_content: String,
    pub encryption_key_version: i32,
    pub encrypted_content: RetainedContentReplacement,
}

/// Reminder wires have no public key generation; only an unlocked client can authenticate their root.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum RetainedContentReplacement {
    Envelope(RetainedContentEnvelope),
    Notification(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct E2eeBootstrap {
    /// Always true; shipped native binaries reject a bootstrap without it.
    pub enabled: bool,
    pub algorithms: E2eeAlgorithms,
    pub devices: Vec<EncryptionDevice>,
    #[schema(required = true)]
    pub password_envelope: Option<PasswordEnvelope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub recovery_kit_required: Option<bool>,
    pub calendars: Vec<EncryptionCalendar>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct E2eeAlgorithms {
    pub content: String,
    pub blind_index: String,
    pub wrapping: String,
    pub password_wrapping: String,
}

/// A device's public key and the account keys wrapped to it, stored as the client sent them (trimmed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionDevice {
    pub id: String,
    pub user_id: UserId,
    /// Client-chosen device identifier.
    pub device_id: String,
    #[schema(required = true)]
    pub device_label: Option<String>,
    pub public_key: String,
    pub public_key_algorithm: String,
    /// Empty when the device keeps its wrapped keys only on itself.
    pub wrapped_account_key: String,
    /// Empty when the device keeps its wrapped keys only on itself.
    pub wrapped_search_key: String,
    pub wrap_algorithm: String,
    pub key_version: i32,
    pub last_seen_at: Timestamp,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PasswordEnvelope {
    pub id: String,
    pub user_id: UserId,
    pub kdf_algorithm: String,
    pub kdf_salt: String,
    /// PBKDF2 iterations, or Argon2id passes.
    pub kdf_iterations: i32,
    /// Argon2id memory in KiB; null for PBKDF2.
    #[serde(rename = "kdfMemoryKiB")]
    #[schema(required = true)]
    pub kdf_memory_kib: Option<i32>,
    /// Argon2id lanes; null for PBKDF2.
    #[schema(required = true)]
    pub kdf_parallelism: Option<i32>,
    pub wrapped_account_key: String,
    pub wrapped_search_key: String,
    pub wrap_algorithm: String,
    pub key_version: i32,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionCalendar {
    pub id: CalendarId,
    pub name: String,
    #[schema(required = true)]
    pub encrypted_name: Option<String>,
    /// Parsed from the stored JSON; unreadable values become an empty list.
    pub blind_index_tokens: Vec<String>,
    pub encryption_state: String,
    pub encryption_key_version: i32,
    pub color: String,
    pub kind: String,
    pub is_default: bool,
    pub is_visible: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionCategory {
    pub id: CategoryId,
    pub name: String,
    #[schema(required = true)]
    pub encrypted_name: Option<String>,
    pub blind_index_tokens: Vec<String>,
    pub encryption_state: String,
    pub encryption_key_version: i32,
    pub color: String,
    pub is_active: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionEvent {
    pub id: EventId,
    pub title: String,
    #[schema(required = true)]
    pub description: Option<String>,
    #[schema(required = true)]
    pub encrypted_content: Option<String>,
    pub blind_index_tokens: Vec<String>,
    pub encryption_state: String,
    pub encryption_key_version: i32,
    pub start: Timestamp,
    pub end: Timestamp,
    #[schema(required = true)]
    pub timezone: Option<String>,
    pub all_day: bool,
    #[schema(required = true)]
    pub location: Option<String>,
    #[schema(required = true)]
    pub color: Option<String>,
    pub calendar_id: CalendarId,
    #[schema(required = true)]
    pub category_id: Option<CategoryId>,
    #[schema(required = true)]
    pub reminder: Option<i32>,
    #[schema(required = true)]
    pub recurrence: Option<String>,
    #[schema(required = true)]
    pub parent_event_id: Option<EventId>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

/// Raw owned calendars, active categories and unsynced events, so a client can re-wrap them on password reset.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResetSnapshot {
    pub calendars: Vec<EncryptionCalendar>,
    pub categories: Vec<EncryptionCategory>,
    pub events: Vec<EncryptionEvent>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterDeviceRequest {
    pub device_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub device_label: Option<String>,
    pub public_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub public_key_algorithm: Option<String>,
    /// Both or neither; current clients keep their wrapped keys only on the device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub wrapped_account_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub wrapped_search_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub wrap_algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub key_version: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasswordEnvelopeRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub expected_kdf_salt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub expected_wrapped_account_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub create_only: Option<bool>,
    /// The current derived ak1 auth key for initial enrollment or key migration; never persisted or returned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub enrollment_auth_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub kdf_algorithm: Option<String>,
    pub kdf_salt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub kdf_iterations: Option<i32>,
    /// Required for Argon2id, absent for PBKDF2.
    #[serde(
        default,
        rename = "kdfMemoryKiB",
        skip_serializing_if = "Option::is_none"
    )]
    #[schema(nullable = false)]
    pub kdf_memory_kib: Option<i32>,
    /// Required for Argon2id, absent for PBKDF2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub kdf_parallelism: Option<i32>,
    pub wrapped_account_key: String,
    pub wrapped_search_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub wrap_algorithm: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub key_version: Option<i32>,
}

/// Whether the caller has a recovery kit; the key itself is never stored or returned.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKitStatus {
    pub exists: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub requires_renewal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub created_at: Option<Timestamp>,
}

/// A new recovery kit: the account keys wrapped under the recovery key, and the key that proves it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryKitRequest {
    /// The auth key the client derived from the current password.
    pub current_password: String,
    /// `rk2:` and the base64url HKDF output of the recovery key.
    pub recovery_auth_key: String,
    pub wrapped_account_key: String,
    pub wrapped_search_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub key_version: Option<i32>,
}

/// An unlocked client replaces a legacy root only over the password envelope it actually opened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MigrateAccountKeysRequest {
    pub expected_kdf_salt: String,
    pub expected_wrapped_account_key: String,
    pub password_envelope: PasswordEnvelopeRequest,
}
