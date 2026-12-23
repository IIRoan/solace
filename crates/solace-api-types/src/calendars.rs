//! `/api/calendars`: calendars and delete actions.

use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::common::{CalendarId, EncryptionState, Timestamp, UserId};

crate::text_enums!(
    /// `subscribed` and `public_holiday` calendars mirror a feed and are read-only.
    CalendarKind { Owned = "owned", Subscribed = "subscribed", PublicHoliday = "public_holiday" }
    DeleteCalendarAction { DeleteEvents = "delete_events", MoveEvents = "move_events" }
);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: CalendarId,
    /// Empty when the name is encrypted.
    pub name: String,
    #[schema(required = true)]
    pub encrypted_name: Option<String>,
    /// A JSON array of blind-index tokens, stored as text.
    #[schema(required = true)]
    pub blind_index_tokens: Option<String>,
    pub encryption_state: EncryptionState,
    pub encryption_key_version: i32,
    pub color: String,
    pub kind: CalendarKind,
    pub is_public: bool,
    pub is_visible: bool,
    pub is_default: bool,
    pub is_sync_only: bool,
    #[schema(required = true)]
    pub stalwart_account_id: Option<String>,
    #[schema(required = true)]
    pub stalwart_calendar_id: Option<String>,
    #[schema(required = true)]
    pub stalwart_synced_at: Option<Timestamp>,
    pub user_id: UserId,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CalendarList {
    pub calendars: Vec<Calendar>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateCalendarRequest {
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub is_default: Option<bool>,
    pub encrypted_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub blind_index_tokens: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub encryption_key_version: Option<i32>,
}

/// `POST /api/calendars/defaults`: the client-encrypted starting calendars of an account that owns none yet.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SeedDefaultCalendarsRequest {
    pub calendars: Vec<CreateCalendarRequest>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateCalendarRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub is_visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub is_default: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub encrypted_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub blind_index_tokens: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub encryption_key_version: Option<i32>,
}

/// Query of `DELETE /api/calendars/:id`; `action` is `delete_events` (default) or `move_events`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct DeleteCalendarQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<DeleteCalendarAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_calendar_id: Option<CalendarId>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CalendarDeleteResult {
    pub success: bool,
    pub message: String,
    pub deleted_calendar_id: CalendarId,
    pub events_affected: i64,
    pub action: DeleteCalendarAction,
}
