//! `/api/recurring`: rule validation, common patterns, and scoped series edits and deletes.

use axum::Json;
use axum::extract::{Path, State};
use serde_json::Value;
use solace_api_types::events::Event;
use solace_api_types::recurring::{
    DeleteRecurringQuery, EditRecurringRequest, RecurrencePatterns, RecurrenceScope,
    RecurrenceValidation, RecurringDeleted, ValidateRecurrenceRequest,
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
use crate::http::zod::{self, RefineCtx};
use crate::request_schema;
use crate::state::AppState;

request_schema!(ValidateRecurrenceRequest => zod::object([("rule", recurrence_rule_schema())]).strict());

/// Only an edit of the whole series can take one of its occurrences along or be an Undo of such an edit, and only a split can replace one.
fn refine_edit_scope(body: &Value, ctx: &mut RefineCtx<'_>) {
    let all = (
        RecurrenceScope::All,
        "Only an edit of all occurrences takes this.",
    );
    let split = (
        RecurrenceScope::ThisAndFuture,
        "Only an edit of this and future occurrences takes this.",
    );
    for (field, (scope, message)) in [
        ("movedOccurrence", all),
        ("expectedUpdatedAt", all),
        ("detachedEventId", split),
    ] {
        if body.get(field).is_some() && body["editScope"] != scope.as_str() {
            ctx.add_issue(message, &[field]);
        }
    }
}

/// A whole series takes its rows along by itself; the row of one occurrence is removed only by an Undo, which names its version.
fn refine_detached_event(query: &Value, ctx: &mut RefineCtx<'_>) {
    let has = |field: &str| query.get(field).is_some();
    let is = |scope: RecurrenceScope| query["deleteScope"] == scope.as_str();
    if has("detachedEventId") && is(RecurrenceScope::All) {
        ctx.add_issue(
            "Only a delete of one or future occurrences takes this.",
            &["detachedEventId"],
        );
    }
    let undoes = has("detachedEventId") && is(RecurrenceScope::ThisOnly);
    if undoes != has("expectedUpdatedAt") {
        ctx.add_issue(
            "The version belongs with the detached event of one occurrence.",
            &["expectedUpdatedAt"],
        );
    }
}

request_schema!(EditRecurringRequest => zod::object([
    ("editScope", recurrence_scope_schema()),
    ("occurrenceDate", zod::string().optional()),
    ("newEventId", client_entity_id_schema().optional()),
    ("movedOccurrence", zod::object([
        ("eventId", zod::string()),
        ("start", zod::string().datetime()),
        ("end", zod::string().datetime()),
    ]).strict().optional()),
    ("detachedEventId", zod::string().optional()),
    ("expectedUpdatedAt", zod::string().datetime().optional()),
    ("updates", zod::object([
        ("start", zod::string().optional()),
        ("end", zod::string().optional()),
        ("allDay", zod::boolean().optional()),
        ("color", calendar_color_schema().optional()),
        ("reminder", zod::number().int().gte(0.0).lte(43200.0).optional()),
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
.strict()
.super_refine(refine_edit_scope));

request_schema!(DeleteRecurringQuery => zod::object([
    ("deleteScope", recurrence_scope_schema()),
    ("occurrenceDate", zod::string().optional()),
    ("detachedEventId", zod::string().optional()),
    ("expectedUpdatedAt", zod::string().datetime().optional()),
])
.strict()
.super_refine(refine_detached_event));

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

/// Deletes one occurrence (an exception, or the row an edit gave it, which returns it to the series), this and future occurrences (ends the rule), or the series with its children.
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
