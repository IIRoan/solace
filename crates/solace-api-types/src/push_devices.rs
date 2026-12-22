//! `/api/push`: APNs device registration and the test push; tokens never leave the server.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::common::{PushDeviceId, Timestamp};

crate::text_enums!(
    PushPlatform { Ios = "ios", Android = "android" }
    PushEnvironment { Sandbox = "sandbox", Production = "production" }
);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterPushDeviceRequest {
    pub token: String,
    pub platform: PushPlatform,
    pub bundle_id: String,
    /// Only the first registration's value is kept.
    pub environment: PushEnvironment,
}

/// Without a token every device of the user is removed.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnregisterPushDeviceRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushDeviceRegistration {
    pub success: bool,
    pub device_id: PushDeviceId,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushDeviceUnregistration {
    pub success: bool,
    pub deleted_count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushDeviceList {
    pub devices: Vec<PushDevice>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushDevice {
    pub id: PushDeviceId,
    pub platform: PushPlatform,
    pub bundle_id: String,
    pub environment: PushEnvironment,
    pub is_enabled: bool,
    pub last_seen_at: Timestamp,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PushTestResult {
    pub success: bool,
    /// Id of the queued `notification_job` row.
    pub job_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NotificationPreviewAuthorizationRequest {
    pub token: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPreviewAuthorization {
    pub token: String,
    pub expires_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MailNotificationPreviewRequest {
    pub notification_job_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MailNotificationPreview {
    #[schema(required = true)]
    pub sender: Option<String>,
    #[schema(required = true)]
    pub subject: Option<String>,
    #[schema(required = true)]
    pub preview: Option<String>,
}
