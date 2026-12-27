//! `/api/recurring`: rule validation, and scoped edits and deletes of recurring series.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use utoipa::{IntoParams, ToSchema};

use crate::common::{CalendarId, EventId};
use crate::events::{InvitationContent, ParticipantInput, TrashedEventId};

crate::text_enums!(
    RecurrenceFrequency { Daily = "daily", Weekly = "weekly", Monthly = "monthly", Yearly = "yearly" }
    RecurrenceScope { ThisOnly = "this_only", ThisAndFuture = "this_and_future", All = "all" }
    RecurringDeleteAction { DeleteOccurrence = "delete_occurrence", DeleteFuture = "delete_future", DeleteAll = "delete_all", RestoreOccurrence = "restore_occurrence" }
);

/// The JSON object stored (as text) in `calendar_event.recurrence`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecurrenceRule {
    pub frequency: RecurrenceFrequency,
    pub interval: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub count: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub until: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub timezone: Option<String>,
    /// 0 is Sunday.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub by_week_day: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub by_month_day: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub by_month: Option<Vec<i32>>,
    /// The day a week starts on when a weekly rule skips weeks: 0 is Sunday, and absent means Monday.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub week_start: Option<i32>,
}

/// A rule object, or the JSON text of one as events store it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum RecurrenceRuleInput {
    Json(String),
    Rule(RecurrenceRule),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ValidateRecurrenceRequest {
    pub rule: RecurrenceRuleInput,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceValidation {
    pub valid: bool,
    pub errors: Vec<String>,
    #[schema(required = true)]
    pub description: Option<String>,
    /// The parsed rule as the input held it, extra keys included and an unreadable `until` as null; absent when it could not be parsed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Object, nullable = false)]
    pub rule: Option<serde_json::Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecurrencePatterns {
    pub patterns: BTreeMap<String, RecurrencePattern>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecurrencePattern {
    pub rule: RecurrenceRule,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditRecurringRequest {
    pub edit_scope: RecurrenceScope,
    /// The occurrence instant; required for `this_only` and `this_and_future`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub occurrence_date: Option<String>,
    /// The row id a `this_only` or `this_and_future` child takes, which its new content is bound to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub new_event_id: Option<EventId>,
    /// The occurrence an `all` edit was made on when it has a row of its own; it moves in the same step as the series.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub moved_occurrence: Option<MovedOccurrence>,
    /// With `this_and_future`: the row an earlier edit gave the occurrence of `occurrenceDate`; the new half takes its place.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub detached_event_id: Option<EventId>,
    /// With `all`: the series' `updatedAt` as the edit this one takes back left it; a series changed since is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub expected_updated_at: Option<String>,
    pub updates: RecurringUpdates,
}

/// The new times of an occurrence that was changed on its own before; `updates` holds the series' own times.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MovedOccurrence {
    pub event_id: EventId,
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecurringUpdates {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub start: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub end: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub all_day: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub reminder: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub recurrence: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub calendar_id: Option<CalendarId>,
    /// An empty id clears the category.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub category_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub timezone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub participants: Option<Vec<ParticipantInput>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub invitation_content: Option<InvitationContent>,
    /// Colour and category travel inside `encryptedContent`, so the stored plaintext copies are cleared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub attributes_encrypted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub encrypted_content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub blind_index_tokens: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub encryption_key_version: Option<i32>,
}

/// Query of `DELETE /api/recurring/event/:id`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema, IntoParams)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[into_params(parameter_in = Query)]
pub struct DeleteRecurringQuery {
    pub delete_scope: RecurrenceScope,
    /// The occurrence instant; required for `this_only` and `this_and_future`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub occurrence_date: Option<String>,
    /// The row an edit gave the occurrence. With `this_only` it is deleted with its exception so that the series shows the occurrence again, with `this_and_future` along with the others.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detached_event_id: Option<String>,
    /// With `this_only`: that row's `updatedAt` as the edit left it; one changed since is refused.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecurringDeleted {
    pub success: bool,
    pub message: String,
    pub deleted_event_id: EventId,
    pub action: RecurringDeleteAction,
    /// Set when `delete_all` moved the series to the trash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub trash_id: Option<TrashedEventId>,
}
