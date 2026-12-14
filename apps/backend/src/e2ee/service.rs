//! Key envelopes are stored as the client sent them (trimmed, defaults filled in); the server never unwraps them.

use solace_api_types::SuccessMessage;
use solace_api_types::e2ee::{
    E2eeAlgorithms, E2eeBootstrap, EncryptionCalendar, EncryptionCategory, EncryptionDevice,
    EncryptionEvent, EncryptionMigrationStatus, PasswordEnvelope, PasswordEnvelopeRequest,
    RegisterDeviceRequest, ResetSnapshot,
};

pub use super::queries::PasswordKeys;
use sea_orm::{
    ColumnTrait, Condition, ConnectionTrait, EntityTrait, QueryFilter, QueryOrder, QuerySelect,
    TransactionTrait,
};

use super::queries::{self, DeviceKeys, EventRow};
use crate::auth::guard::RouteUser;
use crate::db::entities::{
    calendar, event_category, mail_directory_entry, mail_vault_backup, user_encryption_device,
    user_encryption_password,
};
use crate::error::AppError;
use crate::http::zod::js_trim;
use crate::instant;
use crate::state::AppState;

const DEFAULT_PUBLIC_KEY_ALGORITHM: &str = "RSA-OAEP-256";
const DEFAULT_WRAP_ALGORITHM: &str = "RSA-OAEP-256";
const PBKDF2_ALGORITHM: &str = "PBKDF2-SHA-256";
const ARGON2ID_ALGORITHM: &str = "Argon2id";
const DEFAULT_PASSWORD_WRAP_ALGORITHM: &str = "AES-GCM-256";
pub const KEY_RECOVERY_REQUIRED: &str =
    "Recover your existing encryption keys before setting up this device.";
/// Describes legacy clients that omit `kdfIterations`.
const DEFAULT_PASSWORD_KDF_ITERATIONS: i32 = 310_000;
/// Mirrors `unwrapPasswordEnvelope` in `packages/e2ee/src/e2ee-module.ts`, which refuses anything else.
const ARGON2ID_PASSES: std::ops::RangeInclusive<i32> =
    crate::crypto_policy::PASSWORD_PASSES_MIN..=crate::crypto_policy::PASSWORD_PASSES_MAX;

pub async fn migration_status(
    state: &AppState,
    user: &RouteUser,
) -> Result<EncryptionMigrationStatus, AppError> {
    let account_key_version = account_key_version(&state.db, &user.id).await?;
    let directory = mail_directory_entry::Entity::find()
        .select_only()
        .column(mail_directory_entry::Column::Id)
        .column(mail_directory_entry::Column::KeyAlgorithm)
        .filter(
            Condition::any()
                .add(mail_directory_entry::Column::UserId.eq(&user.id))
                .add(
                    Condition::all()
                        .add(mail_directory_entry::Column::UserId.is_null())
                        .add(
                            mail_directory_entry::Column::Email
                                .eq(user.email.trim().to_lowercase()),
                        ),
                ),
        )
        .order_by_asc(mail_directory_entry::Column::UserId)
        .into_tuple::<(String, String)>()
        .one(&state.db)
        .await?;
    let mail_required = directory.is_some();
    let mail_key_version = if let Some((directory_id, key_algorithm)) = directory {
        let vault = mail_vault_backup::Entity::find()
            .select_only()
            .column(mail_vault_backup::Column::VaultVersion)
            .column(mail_vault_backup::Column::WrapAlgorithm)
            .filter(mail_vault_backup::Column::DirectoryEntryId.eq(directory_id))
            .into_tuple::<(i32, Option<String>)>()
            .one(&state.db)
            .await?;
        let key_version = match key_algorithm.as_str() {
            "openpgp-mldsa65-ed25519-mlkem768-x25519" => 3,
            "openpgp-mlkem768-x25519" => 2,
            _ => 1,
        };
        if key_version >= 2
            && vault.is_some_and(|(version, wrapping)| {
                version >= key_version && wrapping.as_deref() == Some("e2ee-account-key-v2")
            })
        {
            key_version
        } else {
            1
        }
    } else {
        0
    };
    Ok(EncryptionMigrationStatus {
        account_key_version,
        mail_key_version,
        mail_required,
        migrated: account_key_version >= 2 && (!mail_required || mail_key_version >= 3),
    })
}

pub async fn bootstrap(state: &AppState, user: &RouteUser) -> Result<E2eeBootstrap, AppError> {
    let (devices, password_envelope, calendars) = tokio::try_join!(
        queries::devices(&state.db, &user.id),
        queries::password_envelope(&state.db, &user.id),
        queries::calendars(&state.db, &user.id, false),
    )?;
    let recovery_kit_required =
        password_envelope.is_none() && super::recovery::has_legacy_kit(&state.db, &user.id).await?;
    Ok(E2eeBootstrap {
        enabled: true,
        algorithms: E2eeAlgorithms {
            content: "AES-GCM-256".into(),
            blind_index: "HMAC-SHA-256".into(),
            wrapping: DEFAULT_WRAP_ALGORITHM.into(),
            password_wrapping: DEFAULT_PASSWORD_WRAP_ALGORITHM.into(),
        },
        devices: devices.into_iter().map(device_record).collect(),
        password_envelope: password_envelope.map(password_record),
        recovery_kit_required: recovery_kit_required.then_some(true),
        calendars: calendars.into_iter().map(calendar_record).collect(),
    })
}

pub async fn reset_snapshot(state: &AppState, user: &RouteUser) -> Result<ResetSnapshot, AppError> {
    let (calendars, categories, events) = tokio::try_join!(
        queries::calendars(&state.db, &user.id, true),
        queries::active_categories(&state.db, &user.id),
        queries::unsynced_events(&state.db, &user.id),
    )?;
    Ok(ResetSnapshot {
        calendars: calendars.into_iter().map(calendar_record).collect(),
        categories: categories.into_iter().map(category_record).collect(),
        events: events.into_iter().map(event_record).collect(),
    })
}

/// `value?.trim() || fallback`.
fn trimmed_or(value: Option<&str>, fallback: &str) -> String {
    value
        .map(js_trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(fallback)
        .to_owned()
}

/// A blank trimmed value is a service error naming the field.
fn required(value: &str, message: &str, field: &str) -> Result<String, AppError> {
    let value = js_trim(value);
    if value.is_empty() {
        return Err(AppError::field(message, field));
    }
    Ok(value.to_owned())
}

/// A device's server copy of its wrapped keys: both or neither, and `""` in both when the device keeps them only on itself.
fn device_wrapped_keys(
    account: Option<&str>,
    search: Option<&str>,
) -> Result<(String, String), AppError> {
    match (account, search) {
        (None, None) => Ok((String::new(), String::new())),
        (account, search) => Ok((
            required(
                account.unwrap_or_default(),
                "Wrapped account key is required",
                "wrappedAccountKey",
            )?,
            required(
                search.unwrap_or_default(),
                "Wrapped search key is required",
                "wrappedSearchKey",
            )?,
        )),
    }
}

/// The account and search keys wrapped for a password or recovery key, and their key version.
pub(super) fn wrapped_keys(
    account: &str,
    search: &str,
    key_version: Option<i32>,
) -> Result<(String, String, i32), AppError> {
    let (account, search) = device_wrapped_keys(Some(account), Some(search))?;
    Ok((account, search, self::key_version(key_version)?))
}

fn key_version(key_version: Option<i32>) -> Result<i32, AppError> {
    let key_version = key_version.unwrap_or(1);
    if !(1..=2).contains(&key_version) {
        return Err(AppError::field("Key version must be 1 or 2", "keyVersion"));
    }
    Ok(key_version)
}

/// The envelope's KDF parameters, checked per algorithm; the request schema already bounds memory and lanes.
fn kdf_parameters(
    request: &PasswordEnvelopeRequest,
) -> Result<(String, i32, Option<i32>, Option<i32>), AppError> {
    let algorithm = trimmed_or(request.kdf_algorithm.as_deref(), PBKDF2_ALGORITHM);
    match algorithm.as_str() {
        PBKDF2_ALGORITHM => {
            let iterations = request
                .kdf_iterations
                .unwrap_or(DEFAULT_PASSWORD_KDF_ITERATIONS);
            if iterations < crate::crypto_policy::PASSWORD_PBKDF2_MIN {
                return Err(AppError::field(
                    "KDF iterations must be at least 100000",
                    "kdfIterations",
                ));
            }
            if request.kdf_memory_kib.is_some() {
                return Err(AppError::field(
                    "PBKDF2 takes no memory parameter",
                    "kdfMemoryKiB",
                ));
            }
            if request.kdf_parallelism.is_some() {
                return Err(AppError::field(
                    "PBKDF2 takes no parallelism parameter",
                    "kdfParallelism",
                ));
            }
            Ok((algorithm, iterations, None, None))
        }
        ARGON2ID_ALGORITHM => {
            let passes = request
                .kdf_iterations
                .filter(|passes| ARGON2ID_PASSES.contains(passes))
                .ok_or_else(|| {
                    AppError::field("Argon2id passes must be 3 to 10", "kdfIterations")
                })?;
            let memory = request
                .kdf_memory_kib
                .ok_or_else(|| AppError::field("Argon2id memory is required", "kdfMemoryKiB"))?;
            let parallelism = request.kdf_parallelism.ok_or_else(|| {
                AppError::field("Argon2id parallelism is required", "kdfParallelism")
            })?;
            Ok((algorithm, passes, Some(memory), Some(parallelism)))
        }
        _ => Err(AppError::field(
            "KDF algorithm must be PBKDF2-SHA-256 or Argon2id",
            "kdfAlgorithm",
        )),
    }
}

pub async fn register_device(
    state: &AppState,
    user: &RouteUser,
    request: RegisterDeviceRequest,
) -> Result<EncryptionDevice, AppError> {
    let device_id = required(&request.device_id, "Device ID is required", "deviceId")?;
    let public_key = required(&request.public_key, "Public key is required", "publicKey")?;
    let (wrapped_account_key, wrapped_search_key) = device_wrapped_keys(
        request.wrapped_account_key.as_deref(),
        request.wrapped_search_key.as_deref(),
    )?;
    let key_version = key_version(request.key_version)?;
    let keys = DeviceKeys {
        // Older clients still send a label such as "iPhone"; nothing shows it, so it is not kept.
        device_label: None,
        public_key,
        public_key_algorithm: trimmed_or(
            request.public_key_algorithm.as_deref(),
            DEFAULT_PUBLIC_KEY_ALGORITHM,
        ),
        wrapped_account_key,
        wrapped_search_key,
        wrap_algorithm: trimmed_or(request.wrap_algorithm.as_deref(), DEFAULT_WRAP_ALGORITHM),
        key_version,
    };
    let transaction = state.db.begin().await?;
    super::migration::lock_account(&transaction, &user.id).await?;
    if requires_key_recovery(&transaction, &user.id).await? {
        return Err(AppError::Conflict(KEY_RECOVERY_REQUIRED.into()));
    }
    if let Some(envelope) = queries::password_envelope(&transaction, &user.id).await? {
        if keys.key_version != envelope.key_version {
            return Err(AppError::Conflict(
                "Sign in again to update this device's encryption keys.".into(),
            ));
        }
        if envelope.key_version >= 2
            && (keys.wrap_algorithm != "AES-GCM-256-LOCAL-v2"
                || keys.public_key_algorithm != "AES-GCM-256-LOCAL-v2"
                || keys.public_key != "local-device-key-v2")
        {
            return Err(AppError::Conflict(
                "Update Solace to register this device's encryption keys.".into(),
            ));
        }
    }
    let device = queries::upsert_device(&transaction, &user.id, device_id, keys).await?;
    transaction.commit().await?;
    tracing::info!(device_row_id = %device.id, "E2EE device registered");
    Ok(device_record(device))
}

/// Signing out deletes the device's private key, so its wrapped keys are useless and go too.
pub async fn delete_device(
    state: &AppState,
    user: &RouteUser,
    device_id: &str,
) -> Result<SuccessMessage, AppError> {
    if queries::delete_device(&state.db, &user.id, device_id).await? == 0 {
        return Err(AppError::NotFound("Encryption device not found".into()));
    }
    tracing::info!("E2EE device removed");
    Ok(SuccessMessage {
        success: true,
        message: "Encryption device removed".into(),
    })
}

pub async fn store_password_envelope(
    state: &AppState,
    user: &RouteUser,
    request: PasswordEnvelopeRequest,
) -> Result<PasswordEnvelope, AppError> {
    if request
        .enrollment_auth_key
        .as_deref()
        .is_some_and(|proof| !crate::auth::password::is_auth_key(proof))
    {
        return Err(AppError::field(
            "Only a derived auth key is accepted",
            "enrollmentAuthKey",
        ));
    }
    let create_only = request.create_only.unwrap_or(false);
    let was_initial = !has_password_envelope(&state.db, &user.id).await?;
    let credential = if was_initial {
        crate::auth::store::credential_account(&state.db, &user.id)
            .await?
            .and_then(|account| account.password)
    } else {
        None
    };
    let supplied_proof = request.enrollment_auth_key.is_some();
    let verified = match (
        request.enrollment_auth_key.as_deref(),
        credential.as_deref(),
    ) {
        (Some(proof), Some(stored)) => crate::auth::password::verify(stored, proof)
            .await
            .map_err(AppError::internal)?,
        _ => false,
    };
    let expected = (
        request.expected_kdf_salt.clone(),
        request.expected_wrapped_account_key.clone(),
    );
    let keys = password_keys(request)?;
    let transaction = state.db.begin().await?;
    super::migration::lock_account(&transaction, &user.id).await?;
    if let Some(current) = queries::password_envelope(&transaction, &user.id).await? {
        if create_only || was_initial || supplied_proof {
            return Ok(password_record(current));
        }
        if expected.0.as_deref() != Some(current.kdf_salt.as_str())
            || expected.1.as_deref() != Some(current.wrapped_account_key.as_str())
        {
            return Err(AppError::Conflict(
                "The encryption envelope changed; sign in again.".into(),
            ));
        }
        if keys.key_version != current.key_version {
            return Err(AppError::Conflict(
                "Use the encryption migration before changing key generations.".into(),
            ));
        }
    } else {
        if requires_key_recovery(&transaction, &user.id).await? {
            return Err(AppError::Conflict(KEY_RECOVERY_REQUIRED.into()));
        }
        let current = crate::auth::store::credential_account(&transaction, &user.id)
            .await?
            .and_then(|account| account.password);
        if current != credential || ((keys.key_version >= 2 || supplied_proof) && !verified) {
            return Err(AppError::Conflict(
                "Sign in again before setting up encryption.".into(),
            ));
        }
    }
    let envelope = queries::upsert_password_envelope(&transaction, &user.id, keys).await?;
    transaction.commit().await?;
    tracing::info!(envelope_id = %envelope.id, "E2EE password envelope stored");
    Ok(password_record(envelope))
}

/// Whether the account's keys are wrapped with its password, which a password change must then rewrap.
pub async fn has_password_envelope<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<bool, sea_orm::DbErr> {
    Ok(queries::password_envelope(db, user_id).await?.is_some())
}

pub async fn requires_key_recovery<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<bool, sea_orm::DbErr> {
    Ok(!has_password_envelope(db, user_id).await?
        && super::recovery::has_legacy_kit(db, user_id).await?)
}

/// Stores `keys` on `db`, which a password change passes as the transaction that also writes the new hash.
pub async fn store_password_keys<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    keys: PasswordKeys,
) -> Result<(), sea_orm::DbErr> {
    super::migration::lock_account(db, user_id).await?;
    if let Some(current) = queries::password_envelope(db, user_id).await?
        && current.key_version != keys.key_version
    {
        return Err(sea_orm::DbErr::Custom(
            "Encryption key generation changed".into(),
        ));
    }
    let envelope = queries::upsert_password_envelope(db, user_id, keys).await?;
    tracing::info!(envelope_id = %envelope.id, "E2EE password envelope stored");
    Ok(())
}

/// An envelope as stored, trimmed and with defaults filled in; a password change writes it in its own transaction.
pub fn password_keys(request: PasswordEnvelopeRequest) -> Result<PasswordKeys, AppError> {
    let (kdf_algorithm, kdf_iterations, kdf_memory_kib, kdf_parallelism) =
        kdf_parameters(&request)?;
    let kdf_salt = required(&request.kdf_salt, "KDF salt is required", "kdfSalt")?;
    let (wrapped_account_key, wrapped_search_key, key_version) = wrapped_keys(
        &request.wrapped_account_key,
        &request.wrapped_search_key,
        request.key_version,
    )?;
    Ok(PasswordKeys {
        kdf_algorithm,
        kdf_salt,
        kdf_iterations,
        kdf_memory_kib,
        kdf_parallelism,
        wrapped_account_key,
        wrapped_search_key,
        wrap_algorithm: trimmed_or(
            request.wrap_algorithm.as_deref(),
            DEFAULT_PASSWORD_WRAP_ALGORITHM,
        ),
        key_version,
    })
}

/// Blind-index tokens are stored as a JSON array; anything unreadable is an empty list.
fn blind_index_tokens(value: Option<&str>) -> Vec<String> {
    match value.map(serde_json::from_str::<serde_json::Value>) {
        Some(Ok(serde_json::Value::Array(entries))) => entries
            .into_iter()
            .filter_map(|entry| match entry {
                serde_json::Value::String(token) => Some(token),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn device_record(device: user_encryption_device::Model) -> EncryptionDevice {
    EncryptionDevice {
        id: device.id,
        user_id: device.user_id.into(),
        device_id: device.device_id,
        device_label: device.device_label,
        public_key: device.public_key,
        public_key_algorithm: device.public_key_algorithm,
        wrapped_account_key: device.wrapped_account_key,
        wrapped_search_key: device.wrapped_search_key,
        wrap_algorithm: device.wrap_algorithm,
        key_version: device.key_version,
        last_seen_at: instant::iso(device.last_seen_at),
        created_at: instant::iso(device.created_at),
        updated_at: instant::iso(device.updated_at),
    }
}

pub(super) fn password_record(envelope: user_encryption_password::Model) -> PasswordEnvelope {
    PasswordEnvelope {
        id: envelope.id,
        user_id: envelope.user_id.into(),
        kdf_algorithm: envelope.kdf_algorithm,
        kdf_salt: envelope.kdf_salt,
        kdf_iterations: envelope.kdf_iterations,
        kdf_memory_kib: envelope.kdf_memory_kib,
        kdf_parallelism: envelope.kdf_parallelism,
        wrapped_account_key: envelope.wrapped_account_key,
        wrapped_search_key: envelope.wrapped_search_key,
        wrap_algorithm: envelope.wrap_algorithm,
        key_version: envelope.key_version,
        created_at: instant::iso(envelope.created_at),
        updated_at: instant::iso(envelope.updated_at),
    }
}

fn calendar_record(calendar: calendar::Model) -> EncryptionCalendar {
    EncryptionCalendar {
        id: calendar.id.into(),
        name: calendar.name,
        blind_index_tokens: blind_index_tokens(calendar.blind_index_tokens.as_deref()),
        encrypted_name: calendar.encrypted_name,
        encryption_state: calendar.encryption_state,
        encryption_key_version: calendar.encryption_key_version,
        color: calendar.color,
        kind: calendar.kind,
        is_default: calendar.is_default,
        is_visible: calendar.is_visible,
        created_at: instant::iso(calendar.created_at),
        updated_at: instant::iso(calendar.updated_at),
    }
}

fn category_record(category: event_category::Model) -> EncryptionCategory {
    EncryptionCategory {
        id: category.id.into(),
        name: category.name,
        blind_index_tokens: blind_index_tokens(category.blind_index_tokens.as_deref()),
        encrypted_name: category.encrypted_name,
        encryption_state: category.encryption_state,
        encryption_key_version: category.encryption_key_version,
        color: category.color,
        is_active: category.is_active,
        created_at: instant::iso(category.created_at),
        updated_at: instant::iso(category.updated_at),
    }
}

fn event_record(event: EventRow) -> EncryptionEvent {
    EncryptionEvent {
        id: event.id.into(),
        title: event.title,
        description: event.description,
        blind_index_tokens: blind_index_tokens(event.blind_index_tokens.as_deref()),
        encrypted_content: event.encrypted_content,
        encryption_state: event.encryption_state,
        encryption_key_version: event.encryption_key_version,
        start: instant::iso(event.start),
        end: instant::iso(event.end),
        timezone: Some(event.timezone),
        all_day: event.all_day,
        location: event.location,
        color: event.color,
        calendar_id: event.calendar_id.into(),
        category_id: event.category_id.map(Into::into),
        reminder: event.reminder,
        recurrence: event.recurrence,
        parent_event_id: event.parent_event_id.map(Into::into),
        created_at: instant::iso(event.created_at),
        updated_at: instant::iso(event.updated_at),
    }
}

/// The password envelope identifies the account-key generation without exposing key material.
pub async fn account_key_version<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<i32, sea_orm::DbErr> {
    Ok(user_encryption_password::Entity::find()
        .select_only()
        .column(user_encryption_password::Column::KeyVersion)
        .filter(user_encryption_password::Column::UserId.eq(user_id))
        .into_tuple::<i32>()
        .one(db)
        .await?
        .unwrap_or(1))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::expect_used)]

    use super::*;

    #[test]
    fn unreadable_blind_index_tokens_are_empty() {
        assert_eq!(blind_index_tokens(None), Vec::<String>::new());
        assert_eq!(blind_index_tokens(Some("")), Vec::<String>::new());
        assert_eq!(blind_index_tokens(Some("not json")), Vec::<String>::new());
        assert_eq!(blind_index_tokens(Some("{\"a\":1}")), Vec::<String>::new());
        assert_eq!(blind_index_tokens(Some("[\"a\",1,null,\"b\"]")), ["a", "b"]);
    }

    fn envelope_request(
        algorithm: Option<&str>,
        iterations: Option<i32>,
        memory: Option<i32>,
        parallelism: Option<i32>,
    ) -> PasswordEnvelopeRequest {
        PasswordEnvelopeRequest {
            expected_kdf_salt: None,
            expected_wrapped_account_key: None,
            create_only: None,
            enrollment_auth_key: None,
            kdf_algorithm: algorithm.map(Into::into),
            kdf_salt: "salt".into(),
            kdf_iterations: iterations,
            kdf_memory_kib: memory,
            kdf_parallelism: parallelism,
            wrapped_account_key: "account".into(),
            wrapped_search_key: "search".into(),
            wrap_algorithm: None,
            key_version: None,
        }
    }

    fn field_of(result: Result<PasswordKeys, AppError>) -> String {
        match result {
            Err(error) => format!("{error:?}"),
            Ok(_) => "accepted".into(),
        }
    }

    #[test]
    fn password_keys_check_each_kdf() {
        let argon = password_keys(envelope_request(
            Some("Argon2id"),
            Some(3),
            Some(65_536),
            Some(4),
        ))
        .expect("Argon2id envelope");
        assert_eq!(
            (
                argon.kdf_iterations,
                argon.kdf_memory_kib,
                argon.kdf_parallelism
            ),
            (3, Some(65_536), Some(4))
        );
        let legacy =
            password_keys(envelope_request(None, None, None, None)).expect("legacy envelope");
        assert_eq!(
            (
                legacy.kdf_algorithm.as_str(),
                legacy.kdf_iterations,
                legacy.kdf_memory_kib
            ),
            ("PBKDF2-SHA-256", 310_000, None)
        );
        for (request, field) in [
            (
                envelope_request(Some("Argon2id"), Some(3), None, Some(4)),
                "kdfMemoryKiB",
            ),
            (
                envelope_request(Some("Argon2id"), Some(3), Some(65_536), None),
                "kdfParallelism",
            ),
            (
                envelope_request(Some("Argon2id"), Some(2), Some(65_536), Some(4)),
                "kdfIterations",
            ),
            (
                envelope_request(Some("Argon2id"), Some(11), Some(65_536), Some(4)),
                "kdfIterations",
            ),
            (
                envelope_request(None, Some(99_999), None, None),
                "kdfIterations",
            ),
            (
                envelope_request(None, Some(600_000), Some(65_536), None),
                "kdfMemoryKiB",
            ),
            (
                envelope_request(None, Some(600_000), None, Some(4)),
                "kdfParallelism",
            ),
            (
                envelope_request(Some("scrypt"), Some(600_000), None, None),
                "kdfAlgorithm",
            ),
        ] {
            let error = field_of(password_keys(request));
            assert!(error.contains(field), "{field}: {error}");
        }
    }

    #[test]
    fn device_keys_are_both_or_neither() {
        assert_eq!(
            device_wrapped_keys(None, None).expect("no copy"),
            (String::new(), String::new())
        );
        assert_eq!(
            device_wrapped_keys(Some(" a "), Some("b")).expect("copy"),
            ("a".to_owned(), "b".to_owned())
        );
        for (account, search, field) in [
            (Some("a"), None, "wrappedSearchKey"),
            (None, Some("b"), "wrappedAccountKey"),
        ] {
            let error = format!(
                "{:?}",
                device_wrapped_keys(account, search).expect_err("half a copy")
            );
            assert!(error.contains(field), "{field}: {error}");
        }
    }

    #[test]
    fn blank_optional_values_fall_back() {
        assert_eq!(trimmed_or(Some(" \u{feff} "), "x"), "x");
        assert_eq!(trimmed_or(None, "x"), "x");
        assert_eq!(trimmed_or(Some(" y\u{a0}"), "x"), "y");
    }
}
