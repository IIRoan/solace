//! Ciphertext-only correspondent history; owner-row locking also serializes the first write.

use std::collections::{HashMap, HashSet};

use axum::{Json, extract::State};
use sea_orm::{
    ConnectionTrait, DatabaseBackend, EntityTrait, QuerySelect, Statement, TransactionTrait,
};
use solace_api_types::mail::{
    GetMailTrustRecordRequest, MailTrust, MailTrustRecord, MailTrustRecordWrite,
    PutMailTrustRequest,
};
use utoipa_axum::{router::OpenApiRouter, routes};

use crate::{
    auth::guard::RouteUser,
    db::entities::user,
    error::AppError,
    http::{extract::ValidJson, schemas::client_entity_id_schema, zod},
    request_schema,
    state::AppState,
};

// The request limit alone cannot bound immutable records retained across many saves.
const MAX_RECORD_BYTES_PER_ACCOUNT: usize = 16 * 1024 * 1024;

request_schema!(PutMailTrustRequest => zod::object([
    ("encryptedTrust", zod::string().min(1).max(1_400_000)),
    ("expectedEncryptedTrust", zod::string().max(1_400_000).nullable()),
    ("records", zod::array(zod::object([
        ("recordId", client_entity_id_schema()),
        ("encryptedRecord", zod::string().min(1).max(1_400_000).optional()),
    ]).strict()).max(512)),
]).strict());

request_schema!(GetMailTrustRecordRequest => zod::object([
    ("recordId", client_entity_id_schema()),
]).strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(get, put))
        .routes(routes!(get_record))
}

#[utoipa::path(get, path = "/api/mail/trust", tag = "Mail", operation_id = "getMailTrust", responses((status = 200, body = MailTrust)))]
#[tracing::instrument(skip_all)]
pub async fn get(
    user: RouteUser,
    State(state): State<AppState>,
) -> Result<Json<MailTrust>, AppError> {
    Ok(Json(service::get(&state, &user).await?))
}

#[utoipa::path(post, path = "/api/mail/trust/record", tag = "Mail", operation_id = "getMailTrustRecord", request_body = GetMailTrustRecordRequest, responses((status = 200, body = MailTrustRecord), (status = 404)))]
#[tracing::instrument(skip_all)]
pub async fn get_record(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<GetMailTrustRecordRequest>,
) -> Result<Json<MailTrustRecord>, AppError> {
    Ok(Json(service::get_record(&state, &user, body).await?))
}

#[utoipa::path(put, path = "/api/mail/trust", tag = "Mail", operation_id = "putMailTrust", request_body = PutMailTrustRequest, responses((status = 200, body = MailTrust), (status = 409)))]
#[tracing::instrument(skip_all)]
pub async fn put(
    user: RouteUser,
    State(state): State<AppState>,
    ValidJson(body): ValidJson<PutMailTrustRequest>,
) -> Result<Json<MailTrust>, AppError> {
    Ok(Json(service::put(&state, &user, body).await?))
}

mod service {
    use super::*;
    pub async fn get(state: &AppState, owner: &RouteUser) -> Result<MailTrust, AppError> {
        let encrypted_trust = queries::find(&state.db, &owner.id).await?;
        Ok(MailTrust { encrypted_trust })
    }
    pub async fn get_record(
        state: &AppState,
        owner: &RouteUser,
        request: GetMailTrustRecordRequest,
    ) -> Result<MailTrustRecord, AppError> {
        let encrypted_record = queries::record(&state.db, &owner.id, &request.record_id).await?;
        Ok(MailTrustRecord { encrypted_record })
    }

    pub async fn put(
        state: &AppState,
        owner: &RouteUser,
        request: PutMailTrustRequest,
    ) -> Result<MailTrust, AppError> {
        let transaction = state.db.begin().await?;
        queries::lock_owner(&transaction, &owner.id).await?;
        let current = queries::find(&transaction, &owner.id).await?;
        if current != request.expected_encrypted_trust
            || current.as_ref() == Some(&request.encrypted_trust)
        {
            return Err(AppError::Conflict(
                "Your saved encryption-key history changed on another device. Review it again."
                    .into(),
            ));
        }
        let existing = queries::record_sizes(&transaction, &owner.id).await?;
        let mut ids = HashSet::new();
        let mut bytes = 0;
        for entry in &request.records {
            if !ids.insert(&entry.record_id) {
                return Err(AppError::validation("Duplicate mail key record."));
            }
            // Each id is immutable. Replacing a key always allocates a fresh id bound into its ciphertext.
            bytes += match (existing.get(&entry.record_id), &entry.encrypted_record) {
                (Some(size), None) => *size as usize,
                (None, Some(record)) => record.len(),
                _ => {
                    return Err(AppError::Conflict(
                        "Mail key records changed. Refresh and try again.".into(),
                    ));
                }
            };
        }
        if bytes > MAX_RECORD_BYTES_PER_ACCOUNT {
            return Err(AppError::validation(
                "Saved mail keys exceed the storage limit.",
            ));
        }
        queries::write(&transaction, &owner.id, request.encrypted_trust.clone()).await?;
        queries::sync_records(&transaction, &owner.id, &request.records).await?;
        transaction.commit().await?;
        Ok(MailTrust {
            encrypted_trust: Some(request.encrypted_trust),
        })
    }
}

mod queries {
    use super::*;
    pub async fn lock_owner<C: ConnectionTrait>(db: &C, owner_id: &str) -> Result<(), AppError> {
        user::Entity::find_by_id(owner_id.to_owned())
            .select_only()
            .column(user::Column::Id)
            .lock_exclusive()
            .into_tuple::<String>()
            .one(db)
            .await?
            .ok_or_else(|| AppError::NotFound("Account not found.".into()))?;
        Ok(())
    }
    pub async fn find<C: ConnectionTrait>(
        db: &C,
        owner_id: &str,
    ) -> Result<Option<String>, AppError> {
        let row = db
            .query_one_raw(Statement::from_sql_and_values(
                DatabaseBackend::Postgres,
                "SELECT encrypted_trust FROM user_mail_trust WHERE user_id=$1",
                [owner_id.into()],
            ))
            .await?;
        row.map(|row| row.try_get("", "encrypted_trust"))
            .transpose()
            .map_err(Into::into)
    }
    pub async fn record<C: ConnectionTrait>(
        db: &C,
        owner_id: &str,
        id: &str,
    ) -> Result<String, AppError> {
        let row = db.query_one_raw(Statement::from_sql_and_values(DatabaseBackend::Postgres,
            "SELECT encrypted_record FROM user_mail_trust_record WHERE user_id=$1 AND record_id=$2",
            [owner_id.into(), id.into()])).await?
            .ok_or_else(|| AppError::NotFound("Mail key record not found.".into()))?;
        Ok(row.try_get("", "encrypted_record")?)
    }
    pub async fn record_sizes<C: ConnectionTrait>(
        db: &C,
        owner_id: &str,
    ) -> Result<HashMap<String, i32>, AppError> {
        let rows = db
            .query_all_raw(Statement::from_sql_and_values(
                DatabaseBackend::Postgres,
                "SELECT record_id, octet_length(encrypted_record) AS bytes FROM user_mail_trust_record WHERE user_id=$1",
                [owner_id.into()],
            ))
            .await?;
        rows.iter()
            .map(|row| Ok((row.try_get("", "record_id")?, row.try_get("", "bytes")?)))
            .collect()
    }
    pub async fn sync_records<C: ConnectionTrait>(
        db: &C,
        owner_id: &str,
        records: &[MailTrustRecordWrite],
    ) -> Result<(), AppError> {
        db.execute_raw(Statement::from_sql_and_values(DatabaseBackend::Postgres,
            r#"WITH wanted AS (
                SELECT * FROM jsonb_to_recordset($2::jsonb) AS r("recordId" text, "encryptedRecord" text)
            ), removed AS (
                DELETE FROM user_mail_trust_record WHERE user_id=$1 AND record_id NOT IN (SELECT "recordId" FROM wanted)
            )
            INSERT INTO user_mail_trust_record (user_id, record_id, encrypted_record)
            SELECT $1, "recordId", "encryptedRecord" FROM wanted WHERE "encryptedRecord" IS NOT NULL"#,
            [owner_id.into(), serde_json::json!(records).into()])).await?;
        Ok(())
    }
    pub async fn write<C: ConnectionTrait>(
        db: &C,
        owner_id: &str,
        ciphertext: String,
    ) -> Result<(), AppError> {
        db.execute_raw(Statement::from_sql_and_values(DatabaseBackend::Postgres,
            "INSERT INTO user_mail_trust (user_id, encrypted_trust) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET encrypted_trust=EXCLUDED.encrypted_trust",
            [owner_id.into(), ciphertext.into()])).await?;
        Ok(())
    }
}
