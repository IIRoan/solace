//! Which stored rows still need a historical wrapper or format reader, as totals only.

use std::collections::BTreeMap;

use sea_orm::{
    AccessMode, ConnectionTrait, DatabaseConnection, EntityTrait, IsolationLevel, QueryOrder,
    QuerySelect, Statement, TransactionTrait,
};
use serde_json::{Value, json};
use solace_api_types::e2ee::HistoricalReaderCount;

use super::{inventory_counts, sources, targets};
use crate::{db::entities::user, error::AppError};

const DEVICES: &str = "user_encryption_device WHERE user_id = $1";
const ENVELOPES: &str = "user_encryption_password WHERE user_id = $1";
const KITS: &str = "user_recovery_kit WHERE user_id = $1";
pub(super) const VAULTS: &str = "mail_vault_backup v JOIN mail_directory_entry d ON d.id = v.directory_entry_id WHERE (d.user_id = $1 OR ($1 IS NULL AND d.user_id IS NULL))";
const EVENTS: &str = "calendar_event WHERE user_id = $1 AND subscription_id IS NULL AND encryption_state = 'encrypted' AND encrypted_content <> ''";

/// Saved JSON may hold any value, so everything but the bound version counts.
pub(super) const UNBOUND_TRASH_EVENT: &str =
    "e -> 'encryption_key_version' IS DISTINCT FROM '2'::jsonb";

/// Trashed events with their own sealed content, and saved values too damaged to tell what they held.
pub(super) fn sealed_trash_events() -> String {
    format!(
        "event_trash t CROSS JOIN LATERAL jsonb_array_elements({}) e WHERE t.user_id = $1 AND (jsonb_typeof(e) <> 'object' OR (e ->> 'subscription_id' IS NULL AND coalesce(e ->> 'encryption_state', 'encrypted') = 'encrypted' AND (NOT jsonb_exists(e, 'encrypted_content') OR e ->> 'encrypted_content' <> '')))",
        targets::trash_array("events")
    )
}

/// Each reader beside the rows it could be asked to open and the condition only it can satisfy.
fn queries() -> [(&'static str, String, &'static str); 10] {
    [
        (
            "passwordEnvelopeRootOne",
            ENVELOPES.into(),
            "key_version < 2",
        ),
        (
            "passwordEnvelopePbkdf2",
            ENVELOPES.into(),
            "kdf_algorithm <> 'Argon2id'",
        ),
        ("recoveryKitRootOne", KITS.into(), "key_version < 2"),
        (
            "recoveryKitOldVerifier",
            KITS.into(),
            "auth_key_hash NOT LIKE 'rk2:scrypt:%'",
        ),
        (
            "deviceRsaCopy",
            DEVICES.into(),
            "wrap_algorithm <> 'AES-GCM-256-LOCAL-v2'",
        ),
        ("mailVaultOne", VAULTS.into(), "v.vault_version < 2"),
        ("mailVaultTwo", VAULTS.into(), "v.vault_version = 2"),
        (
            "mailVaultLowCostKdf",
            VAULTS.into(),
            "v.kdf_memory_kib < 65536 OR v.kdf_iterations < 3",
        ),
        (
            "unboundLiveEvent",
            EVENTS.into(),
            "encryption_key_version < 2",
        ),
        (
            "unboundTrashEvent",
            sealed_trash_events(),
            UNBOUND_TRASH_EVENT,
        ),
    ]
}

pub(super) async fn counts<C: ConnectionTrait>(
    db: &C,
    owner: Option<&str>,
) -> Result<Vec<HistoricalReaderCount>, AppError> {
    let sql = queries()
        .iter()
        .enumerate()
        .map(|(position, (reader, rows, dependent))| {
            format!("SELECT {position} AS ordinal, '{reader}' AS reader, count(*) AS total, count(*) FILTER (WHERE {dependent}) AS dependents FROM {rows}")
        })
        .collect::<Vec<_>>()
        .join(" UNION ALL ");
    db.query_all_raw(Statement::from_sql_and_values(
        db.get_database_backend(),
        format!("{sql} ORDER BY ordinal"),
        [owner.into()],
    ))
    .await?
    .into_iter()
    .map(|row| {
        Ok(HistoricalReaderCount {
            reader: row.try_get("", "reader")?,
            total: row.try_get("", "total")?,
            dependents: row.try_get("", "dependents")?,
        })
    })
    .collect()
}

/// `solace-server key-dependencies`: every account's counts summed in one snapshot, with no id or ciphertext in the result.
pub async fn totals(db: &DatabaseConnection) -> Result<Value, AppError> {
    let snapshot = db
        .begin_with_config(
            Some(IsolationLevel::RepeatableRead),
            Some(AccessMode::ReadOnly),
        )
        .await?;
    let accounts: Vec<String> = user::Entity::find()
        .select_only()
        .column(user::Column::Id)
        .order_by_asc(user::Column::Id)
        .into_tuple()
        .all(&snapshot)
        .await?;
    // These totals decide what may be removed, so every value is read to its end.
    let judge = targets::written_generation;
    let sources = sources(judge);
    let mut content: BTreeMap<String, [i64; 3]> = BTreeMap::new();
    let mut readers: BTreeMap<String, [i64; 2]> = BTreeMap::new();
    // A mailbox can be linked to no account, so those vaults are counted after every account's.
    let owners = accounts.iter().map(|id| Some(id.as_str())).chain([None]);
    for owner in owners {
        for count in inventory_counts(&snapshot, owner, &sources, judge).await? {
            let sum = content.entry(count.kind).or_default();
            sum[0] += count.total;
            sum[1] += count.generation_one;
            sum[2] += count.unclassified;
        }
        for count in self::counts(&snapshot, owner).await? {
            let sum = readers.entry(count.reader).or_default();
            sum[0] += count.total;
            sum[1] += count.dependents;
        }
    }
    snapshot.commit().await?;
    Ok(json!({
        "accounts": accounts.len(),
        "content": content.into_iter().map(|(kind, [total, generation_one, unclassified])| {
            (kind, json!({ "total": total, "generationOne": generation_one, "unclassified": unclassified }))
        }).collect::<serde_json::Map<_, _>>(),
        "readers": readers.into_iter().map(|(reader, [total, dependents])| {
            (reader, json!({ "total": total, "dependents": dependents }))
        }).collect::<serde_json::Map<_, _>>(),
    }))
}
