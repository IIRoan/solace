//! `/api/lists`: the caller's sealed ideas, the list they share, title and place search, previews of pasted links and where a title streams.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use solace_api_types::SuccessMessage;
use solace_api_types::lists::{
    CreateListItemRequest, CreateListShareInviteRequest, CreateListShareRequest,
    JoinListShareRequest, ListItem, ListItemList, ListItemSyncRequest, ListLinkPreview,
    ListLinkPreviewRequest, ListMapColorScheme, ListPlaceMap, ListPlaceMapRequest,
    ListPlaceSearchRequest, ListPlaceSearchResults, ListSearchRequest, ListSearchResults,
    ListSearchSource, ListShare, ListShareInvite, ListShareInviteCreated, ListWhereToWatch,
    ListWhereToWatchRequest, ListsAccess, UpdateListItemRequest, UpdateListShareSettingsRequest,
};
use utoipa_axum::router::OpenApiRouter;
use utoipa_axum::routes;

use super::watch::{COUNTRY, IMDB_ID};
use super::{service, share};
use crate::auth::guard::RouteUser;
use crate::error::AppError;
use crate::http::extract::ValidJson;
use crate::http::schemas::client_entity_id_schema;
use crate::http::zod;
use crate::request_schema;
use crate::state::AppState;

/// A sealed idea carries its picture as a small WebP, so it can reach a few hundred kilobytes.
const MAX_ENCRYPTED_CONTENT: usize = 512 * 1024;

/// A sealed 32-byte list key is a couple of hundred characters.
const MAX_SEALED_KEY: usize = 2048;

/// Far more ideas than any board holds, so a sync request stays small.
const MAX_KNOWN_ITEMS: usize = 10_000;

fn key_version() -> zod::Schema {
    zod::number().int().gte(1.0).max(zod::I32_MAX)
}

fn sealed_fields() -> [(&'static str, zod::Schema); 3] {
    [
        (
            "encryptedContent",
            zod::string().min(1).max(MAX_ENCRYPTED_CONTENT),
        ),
        ("encryptionKeyVersion", key_version()),
        ("shareId", client_entity_id_schema().nullish()),
    ]
}

fn sealed_key_fields() -> [(&'static str, zod::Schema); 2] {
    [
        ("encryptedKey", zod::string().min(1).max(MAX_SEALED_KEY)),
        ("encryptionKeyVersion", key_version()),
    ]
}

request_schema!(CreateListItemRequest => zod::object([("id", client_entity_id_schema())])
    .extend(sealed_fields())
    .strict());

request_schema!(UpdateListItemRequest => zod::object(sealed_fields()).extend([
    ("expectedUpdatedAt", zod::string().datetime()),
]).strict());

request_schema!(ListItemSyncRequest => zod::object([
    ("known", zod::array(zod::object([
        ("id", zod::string().min(1).max(64)),
        ("updatedAt", zod::string().datetime()),
    ])
    .strict())
    .max(MAX_KNOWN_ITEMS)),
])
.strict());

request_schema!(CreateListShareRequest => zod::object([
    ("id", client_entity_id_schema()),
    ("encryptedSettings", zod::string().min(1).max(MAX_ENCRYPTED_CONTENT).nullish()),
])
.extend(sealed_key_fields())
.strict());

request_schema!(CreateListShareInviteRequest => zod::object([
    ("id", client_entity_id_schema()),
    ("sealedKey", zod::string().min(1).max(MAX_SEALED_KEY)),
])
.strict());

request_schema!(JoinListShareRequest => zod::object(sealed_key_fields()).strict());

request_schema!(UpdateListShareSettingsRequest => zod::object([
    ("encryptedSettings", zod::string().min(1).max(MAX_ENCRYPTED_CONTENT)),
    ("expectedEncryptedSettings", zod::string().max(MAX_ENCRYPTED_CONTENT).nullish()),
])
.strict());

request_schema!(ListLinkPreviewRequest => zod::object([
    ("url", zod::string().min(1).max(2048)),
])
.strict());

request_schema!(ListSearchRequest => zod::object([
    ("query", zod::string().trim().min(2).max(100)),
    ("source", zod::enumeration(ListSearchSource::VALUES)),
])
.strict());

request_schema!(ListPlaceSearchRequest => zod::object([
    ("query", zod::string().trim().min(2).max(100)),
])
.strict());

request_schema!(ListPlaceMapRequest => zod::object([
    ("latitude", zod::number().gte(-90.0).lte(90.0)),
    ("longitude", zod::number().gte(-180.0).lte(180.0)),
    ("colorScheme", zod::enumeration(ListMapColorScheme::VALUES)),
])
.strict());

request_schema!(ListWhereToWatchRequest => zod::object([
    ("imdbId", zod::string().regex(&IMDB_ID).optional()),
    ("title", zod::string().min(1).max(300)),
    ("year", zod::number().int().gte(1870.0).lte(3000.0).optional()),
    ("country", zod::string().regex(&COUNTRY)),
])
.strict());

pub fn routes() -> OpenApiRouter<AppState> {
    OpenApiRouter::new()
        .routes(routes!(access))
        .routes(routes!(sync))
        .routes(routes!(create))
        .routes(routes!(update, delete))
        .routes(routes!(create_share, leave_share))
        .routes(routes!(end_share))
        .routes(routes!(update_share_settings))
        .routes(routes!(create_invite))
        .routes(routes!(read_invite))
        .routes(routes!(accept_invite))
        .routes(routes!(preview))
        .routes(routes!(search))
        .routes(routes!(places))
        .routes(routes!(place_map))
        .routes(routes!(where_to_watch))
}

/// Whether the caller may use Lists; answered for every account so clients can hide the entry points.
#[utoipa::path(get, path = "/api/lists/access", operation_id = "getListsAccess", tag = "Lists", responses((status = 200, body = ListsAccess)))]
#[tracing::instrument(skip_all)]
pub async fn access(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<ListsAccess>, AppError> {
    Ok(Json(service::access(&state, &user).await?))
}

/// The caller's board: every idea by id, sealed only where the device does not already hold it at its current version.
#[utoipa::path(post, path = "/api/lists/sync", operation_id = "syncListItems", tag = "Lists", request_body = ListItemSyncRequest, responses((status = 200, body = ListItemList)))]
#[tracing::instrument(skip_all)]
pub async fn sync(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListItemSyncRequest>,
) -> Result<Json<ListItemList>, AppError> {
    Ok(Json(service::sync(&state, &user, body).await?))
}

#[utoipa::path(post, path = "/api/lists/items", operation_id = "createListItem", tag = "Lists", request_body = CreateListItemRequest, responses((status = 200, body = ListItem)))]
#[tracing::instrument(skip_all)]
pub async fn create(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<CreateListItemRequest>,
) -> Result<Json<ListItem>, AppError> {
    Ok(Json(service::create(&state, &user, body).await?))
}

#[utoipa::path(put, path = "/api/lists/items/{id}", operation_id = "updateListItem", tag = "Lists", params(("id" = String, Path)), request_body = UpdateListItemRequest, responses((status = 200, body = ListItem)))]
#[tracing::instrument(skip_all)]
pub async fn update(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidJson(body): ValidJson<UpdateListItemRequest>,
) -> Result<Json<ListItem>, AppError> {
    Ok(Json(service::update(&state, &user, &id, body).await?))
}

#[utoipa::path(delete, path = "/api/lists/items/{id}", operation_id = "deleteListItem", tag = "Lists", params(("id" = String, Path)), responses((status = 200, body = SuccessMessage)))]
#[tracing::instrument(skip_all)]
pub async fn delete(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
) -> Result<Json<SuccessMessage>, AppError> {
    Ok(Json(service::delete(&state, &user, &id).await?))
}

/// Starts a shared list holding the caller's sealed copy of its key; an account shares one list at a time.
#[utoipa::path(post, path = "/api/lists/share", operation_id = "createListShare", tag = "Lists", request_body = CreateListShareRequest, responses((status = 200, body = ListShare)))]
#[tracing::instrument(skip_all)]
pub async fn create_share(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<CreateListShareRequest>,
) -> Result<Json<ListShare>, AppError> {
    Ok(Json(share::create(&state, &user, body).await?))
}

/// Leaves an ended shared list; the last member to leave deletes it with its ideas.
#[utoipa::path(delete, path = "/api/lists/share", operation_id = "leaveListShare", tag = "Lists", responses((status = 200, body = SuccessMessage)))]
#[tracing::instrument(skip_all)]
pub async fn leave_share(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<SuccessMessage>, AppError> {
    Ok(Json(share::leave(&state, &user).await?))
}

/// Stops sharing for both members; the list then takes no more writes.
#[utoipa::path(post, path = "/api/lists/share/end", operation_id = "endListShare", tag = "Lists", responses((status = 200, body = SuccessMessage)))]
#[tracing::instrument(skip_all)]
pub async fn end_share(
    State(state): State<AppState>,
    user: RouteUser,
) -> Result<Json<SuccessMessage>, AppError> {
    Ok(Json(share::end(&state, &user).await?))
}

/// Replaces the list's sealed sections, only over the version the caller changed.
#[utoipa::path(put, path = "/api/lists/share/settings", operation_id = "updateListShareSettings", tag = "Lists", request_body = UpdateListShareSettingsRequest, responses((status = 204)))]
#[tracing::instrument(skip_all)]
pub async fn update_share_settings(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<UpdateListShareSettingsRequest>,
) -> Result<StatusCode, AppError> {
    share::update_settings(&state, &user, body).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Stores the list key sealed with a secret that stays in the invite link; replaces the list's earlier invite.
#[utoipa::path(post, path = "/api/lists/share/invites", operation_id = "createListShareInvite", tag = "Lists", request_body = CreateListShareInviteRequest, responses((status = 200, body = ListShareInviteCreated)))]
#[tracing::instrument(skip_all)]
pub async fn create_invite(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<CreateListShareInviteRequest>,
) -> Result<Json<ListShareInviteCreated>, AppError> {
    Ok(Json(share::invite(&state, &user, body).await?))
}

#[utoipa::path(get, path = "/api/lists/invites/{id}", operation_id = "getListShareInvite", tag = "Lists", params(("id" = String, Path)), responses((status = 200, body = ListShareInvite)))]
#[tracing::instrument(skip_all)]
pub async fn read_invite(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
) -> Result<Json<ListShareInvite>, AppError> {
    Ok(Json(share::read_invite(&state, &user, &id).await?))
}

#[utoipa::path(post, path = "/api/lists/invites/{id}/accept", operation_id = "acceptListShareInvite", tag = "Lists", params(("id" = String, Path)), request_body = JoinListShareRequest, responses((status = 200, body = ListShare)))]
#[tracing::instrument(skip_all)]
pub async fn accept_invite(
    State(state): State<AppState>,
    user: RouteUser,
    Path(id): Path<String>,
    ValidJson(body): ValidJson<JoinListShareRequest>,
) -> Result<Json<ListShare>, AppError> {
    Ok(Json(share::accept(&state, &user, &id, body).await?))
}

/// Reads a pasted link for its title, score, ingredients and picture; the link is neither stored nor logged.
#[utoipa::path(post, path = "/api/lists/link-preview", operation_id = "previewListLink", tag = "Lists", request_body = ListLinkPreviewRequest, responses((status = 200, body = ListLinkPreview)))]
#[tracing::instrument(skip_all)]
pub async fn preview(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListLinkPreviewRequest>,
) -> Result<Json<ListLinkPreview>, AppError> {
    Ok(Json(service::preview(&state, &user, &body.url).await?))
}

/// Titles matching a typed search from one site (films, series and anime from IMDb or MyAnimeList, games from Steam or IGDB, board games from BoardGameGeek); nothing is stored or logged.
#[utoipa::path(post, path = "/api/lists/search", operation_id = "searchListTitles", tag = "Lists", request_body = ListSearchRequest, responses((status = 200, body = ListSearchResults)))]
#[tracing::instrument(skip_all)]
pub async fn search(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListSearchRequest>,
) -> Result<Json<ListSearchResults>, AppError> {
    Ok(Json(
        service::search(&state, &user, &body.query, body.source).await?,
    ))
}

/// Places Apple Maps suggests for a typed place, for an idea's places and a date's where; nothing is stored or logged.
#[utoipa::path(post, path = "/api/lists/places", operation_id = "searchListPlaces", tag = "Lists", request_body = ListPlaceSearchRequest, responses((status = 200, body = ListPlaceSearchResults)))]
#[tracing::instrument(skip_all)]
pub async fn places(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListPlaceSearchRequest>,
) -> Result<Json<ListPlaceSearchResults>, AppError> {
    Ok(Json(service::places(&state, &user, &body.query).await?))
}

/// Apple's map around a place the search found, shown beside the results; nothing is stored or logged.
#[utoipa::path(post, path = "/api/lists/places/map", operation_id = "getListPlaceMap", tag = "Lists", request_body = ListPlaceMapRequest, responses((status = 200, body = ListPlaceMap)))]
#[tracing::instrument(skip_all)]
pub async fn place_map(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListPlaceMapRequest>,
) -> Result<Json<ListPlaceMap>, AppError> {
    Ok(Json(service::place_map(&state, &user, body).await?))
}

/// Which of Netflix, Prime Video and Crunchyroll stream a title in the caller's country (JustWatch); nothing is stored or logged.
#[utoipa::path(post, path = "/api/lists/where-to-watch", operation_id = "listWhereToWatch", tag = "Lists", request_body = ListWhereToWatchRequest, responses((status = 200, body = ListWhereToWatch)))]
#[tracing::instrument(skip_all)]
pub async fn where_to_watch(
    State(state): State<AppState>,
    user: RouteUser,
    ValidJson(body): ValidJson<ListWhereToWatchRequest>,
) -> Result<Json<ListWhereToWatch>, AppError> {
    Ok(Json(service::where_to_watch(&state, &user, body).await?))
}
