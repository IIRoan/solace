//! `/api/calendars`: the owner's calendars.

use axum::Json;
use axum::extract::{Path, State};
use solace_api_types::calendars::{
    Calendar, CalendarDeleteResult, CalendarList, CreateCalendarRequest, DeleteCalendarQuery,
    SeedDefaultCalendarsRequest, UpdateCalendarRequest,
};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::service;
use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::{ValidJson, ValidQuery};
use crate::http::schemas::{
    calendar_color_schema, calendar_delete_action_schema, encrypted_name_fields, entity_name_schema,
};
use crate::http::zod;
use crate::request_schema;
use crate::state::AppState;

request_schema!(CreateCalendarRequest => zod::object([
    ("color", calendar_color_schema()),
    ("isDefault", zod::boolean().optional()),
])
.extend(encrypted_name_fields())
.extend([("encryptedName", entity_name_schema())])
.strict());

request_schema!(SeedDefaultCalendarsRequest => zod::object([(
    "calendars",
    zod::array(CreateCalendarRequest::schema().clone()).min(1).max(3),
)])
.strict());

request_schema!(UpdateCalendarRequest => zod::object([
    ("color", calendar_color_schema().optional()),
    ("isVisible", zod::boolean().optional()),
    ("isDefault", zod::boolean().optional()),
])
.extend(encrypted_name_fields())
.strict());

request_schema!(DeleteCalendarQuery => zod::object([
    ("action", calendar_delete_action_schema().optional()),
    ("targetCalendarId", zod::string().optional()),
])
.strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(list, create))
        .routes(routes!(seed_defaults))
        .routes(routes!(update, delete))
}

/// The caller's calendars, default first, then by name.
#[utoipa::path(get, path = "/api/calendars", operation_id = "listCalendars", tag = "Calendars", responses((status = 200, body = CalendarList)))]
#[tracing::instrument(skip_all)]
pub async fn list(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<CalendarList>, AppError> {
    Ok(Json(service::list(&state, &user).await?))
}

#[utoipa::path(post, path = "/api/calendars", operation_id = "createCalendar", tag = "Calendars", request_body = CreateCalendarRequest, responses((status = 200, body = Calendar)))]
#[tracing::instrument(skip_all)]
pub async fn create(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<CreateCalendarRequest>,
) -> Result<Json<Calendar>, AppError> {
    Ok(Json(service::create(&state, &user, body).await?))
}

/// Stores the client-encrypted starting calendars when the caller owns none yet; answers the caller's calendars either way.
#[utoipa::path(post, path = "/api/calendars/defaults", operation_id = "seedDefaultCalendars", tag = "Calendars", request_body = SeedDefaultCalendarsRequest, responses((status = 200, body = CalendarList)))]
#[tracing::instrument(skip_all)]
pub async fn seed_defaults(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<SeedDefaultCalendarsRequest>,
) -> Result<Json<CalendarList>, AppError> {
    Ok(Json(service::seed_defaults(&state, &user, body).await?))
}

#[utoipa::path(put, path = "/api/calendars/{id}", operation_id = "updateCalendar", tag = "Calendars", params(("id" = String, Path)), request_body = UpdateCalendarRequest, responses((status = 200, body = Calendar)))]
#[tracing::instrument(skip_all)]
pub async fn update(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidJson(body): ValidJson<UpdateCalendarRequest>,
) -> Result<Json<Calendar>, AppError> {
    Ok(Json(service::update(&state, &user, &id, body).await?))
}

/// Deletes an owned calendar, deleting its events (default) or moving them to another calendar.
#[utoipa::path(delete, path = "/api/calendars/{id}", operation_id = "deleteCalendar", tag = "Calendars", params(("id" = String, Path), ("action" = Option<String>, Query), ("targetCalendarId" = Option<String>, Query)), responses((status = 200, body = CalendarDeleteResult)))]
#[tracing::instrument(skip_all)]
pub async fn delete(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidQuery(query): ValidQuery<DeleteCalendarQuery>,
) -> Result<Json<CalendarDeleteResult>, AppError> {
    Ok(Json(service::delete(&state, &user, &id, query).await?))
}
