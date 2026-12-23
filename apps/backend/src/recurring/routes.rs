//! `/api/recurring`: rule validation, common patterns, and scoped series edits and deletes.

use axum::Json;
use axum::extract::{Path, State};
use solace_api_types::events::Event;
use solace_api_types::recurring::{
    DeleteRecurringQuery, EditRecurringRequest, RecurrencePatterns, RecurrenceValidation,
    RecurringDeleted, ValidateRecurrenceRequest,
};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::service;
use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::{ValidJson, ValidQuery};
use crate::http::schemas::{
    calendar_color_schema, client_entity_id_schema, event_content_encryption_fields,
    event_invitation_content_schema, event_participants_schema, recurrence_rule_schema,
    recurrence_scope_schema, refine_invitation_content_body, timezone_schema,
};
use crate::http::zod;
use crate::request_schema;
use crate::state::AppState;

request_schema!(ValidateRecurrenceRequest => zod::object([("rule", recurrence_rule_schema())]).strict());

request_schema!(EditRecurringRequest => zod::object([
    ("editScope", recurrence_scope_schema()),
    ("occurrenceDate", zod::string().optional()),
    ("newEventId", client_entity_id_schema().optional()),
    ("movedOccurrence", zod::object([
        ("eventId", zod::string()),
        ("start", zod::string()),
        ("end", zod::string()),
    ]).strict().optional()),
    ("updates", zod::object([
        ("start", zod::string().optional()),
        ("end", zod::string().optional()),
        ("allDay", zod::boolean().optional()),
        ("color", calendar_color_schema().optional()),
        ("reminder", zod::number().optional()),
        ("recurrence", zod::string().optional()),
        ("calendarId", zod::string().optional()),
        ("categoryId", zod::string().optional()),
        ("timezone", timezone_schema().optional()),
        ("participants", event_participants_schema()),
        ("invitationContent", event_invitation_content_schema().optional()),
    ])
    .extend(event_content_encryption_fields())
    .strict()
    .super_refine(refine_invitation_content_body)),
])
.strict());

request_schema!(DeleteRecurringQuery => zod::object([
    ("deleteScope", recurrence_scope_schema()),
    ("occurrenceDate", zod::string().optional()),
])
.strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(validate))
        .routes(routes!(edit, delete))
        .routes(routes!(patterns))
}

/// Validates a rule object or rule text and describes it.
#[utoipa::path(post, path = "/api/recurring/validate", operation_id = "validateRecurrenceRule", tag = "Recurring", request_body = ValidateRecurrenceRequest, responses((status = 200, body = RecurrenceValidation)))]
#[tracing::instrument(skip_all)]
pub async fn validate(
    _: RouteUser,
    ValidJson(body): ValidJson<ValidateRecurrenceRequest>,
) -> Result<Json<RecurrenceValidation>, AppError> {
    Ok(Json(service::validate(&body.rule)))
}

/// Edits one occurrence (detached), this and future occurrences (a split), or the whole series.
#[utoipa::path(put, path = "/api/recurring/event/{id}", operation_id = "editRecurringEvent", tag = "Recurring", params(("id" = String, Path)), request_body = EditRecurringRequest, responses((status = 200, body = Event)))]
#[tracing::instrument(skip_all)]
pub async fn edit(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidJson(body): ValidJson<EditRecurringRequest>,
) -> Result<Json<Event>, AppError> {
    Ok(Json(service::edit(&state, &user, &id, &body).await?))
}

/// Deletes one occurrence (an exception), this and future occurrences (ends the rule), or the series with its children.
#[utoipa::path(delete, path = "/api/recurring/event/{id}", operation_id = "deleteRecurringEvent", tag = "Recurring", params(("id" = String, Path), DeleteRecurringQuery), responses((status = 200, body = RecurringDeleted)))]
#[tracing::instrument(skip_all)]
pub async fn delete(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidQuery(query): ValidQuery<DeleteRecurringQuery>,
) -> Result<Json<RecurringDeleted>, AppError> {
    Ok(Json(service::delete(&state, &user, &id, &query).await?))
}

/// The six fixed patterns the editors offer.
#[utoipa::path(get, path = "/api/recurring/patterns", operation_id = "listRecurrencePatterns", tag = "Recurring", responses((status = 200, body = RecurrencePatterns)))]
#[tracing::instrument(skip_all)]
pub async fn patterns(_: RouteUser) -> Result<Json<RecurrencePatterns>, AppError> {
    Ok(Json(service::patterns()))
}
