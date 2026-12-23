//! `/api/health`, `/api/health/mail-jmap` and `/api/test`.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::common::Timestamp;

crate::text_enums!(
    HealthState { Ok = "ok", Error = "error" }
);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct HealthStatus {
    pub status: HealthState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailHealthFailure {
    pub status: HealthState,
    pub upstream_status: u16,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct ConnectionTest {
    pub message: String,
    pub timestamp: Timestamp,
}
