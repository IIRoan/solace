//! Sealed ideas, the caller's own and their shared list's, behind the per-account Lists grant.

use std::collections::HashMap;

use axum::http::StatusCode;
use sea_orm::sea_query::Expr;
use sea_orm::{
    AccessMode, ActiveModelTrait, ColumnTrait, Condition, ConnectionTrait, EntityTrait,
    IsolationLevel, QueryFilter, QueryOrder, QuerySelect, Set, TransactionTrait,
};
use solace_api_types::SuccessMessage;
use solace_api_types::lists::{
    CreateListItemRequest, ListItem, ListItemList, ListItemSyncRequest, ListLinkPreview,
    ListMapColorScheme, ListPlaceMap, ListPlaceMapRequest, ListPlaceSearchResults,
    ListSearchResults, ListSearchSource, ListWhereToWatch, ListWhereToWatchRequest, ListsAccess,
    UpdateListItemRequest,
};
use time::PrimitiveDateTime;

use super::{preview, search as title_search, share, watch};
use crate::auth::guard::RouteUser;
use crate::db::entities::{list_access, list_item};
use crate::error::AppError;
use crate::http::rate_limit::{self, Limit};
use crate::instant;
use crate::state::AppState;

fn dto(model: list_item::Model) -> ListItem {
    ListItem {
        id: model.id.into(),
        encrypted_content: model.encrypted_content,
        encryption_key_version: model.encryption_key_version,
        share_id: model.share_id,
        created_at: instant::iso(model.created_at),
        updated_at: instant::iso(model.updated_at),
    }
}

fn not_found() -> AppError {
    AppError::NotFound("Idea not found".into())
}

/// `solace-server grant-lists`: turns Lists on for one account; a second grant keeps the first.
pub async fn grant_access<C: ConnectionTrait>(db: &C, user_id: &str) -> Result<(), sea_orm::DbErr> {
    list_access::Entity::insert(list_access::ActiveModel {
        user_id: Set(user_id.to_owned()),
        granted_at: Set(instant::now()),
    })
    .on_conflict(
        sea_orm::sea_query::OnConflict::column(list_access::Column::UserId)
            .do_nothing()
            .to_owned(),
    )
    .exec_without_returning(db)
    .await
    .map(|_| ())
}

async fn enabled(state: &AppState, user: &RouteUser) -> Result<bool, AppError> {
    Ok(list_access::Entity::find_by_id(user.id.clone())
        .one(&state.db)
        .await?
        .is_some())
}

pub(super) async fn require_access(state: &AppState, user: &RouteUser) -> Result<(), AppError> {
    if enabled(state, user).await? {
        Ok(())
    } else {
        Err(AppError::Forbidden(
            "Lists are not enabled for this account".into(),
        ))
    }
}

pub async fn access(state: &AppState, user: &RouteUser) -> Result<ListsAccess, AppError> {
    Ok(ListsAccess {
        enabled: enabled(state, user).await?,
    })
}

/// The caller's own ideas, or theirs and their shared list's.
fn visible(user: &RouteUser, member: Option<&share::Member>) -> Condition {
    let own = Condition::any().add(list_item::Column::UserId.eq(&user.id));
    match member {
        Some(member) => own.add(list_item::Column::ShareId.eq(&member.share_id)),
        None => own,
    }
}

/// Ciphertext one answer holds; a board of pictures can be many times this.
const SYNC_BUDGET_BYTES: usize = 16 * 1024 * 1024;

/// Pictures make a board megabytes, so only ideas the device lacks at their current version are read and sent sealed, as many as the budget holds.
pub async fn sync(
    state: &AppState,
    user: &RouteUser,
    body: ListItemSyncRequest,
) -> Result<ListItemList, AppError> {
    require_access(state, user).await?;
    let transaction = state
        .db
        .begin_with_config(
            Some(IsolationLevel::RepeatableRead),
            Some(AccessMode::ReadOnly),
        )
        .await?;
    let member = share::membership(&transaction, &user.id).await?;
    let known: HashMap<String, String> = body
        .known
        .into_iter()
        .map(|version| (version.id, version.updated_at))
        .collect();
    let versions: Vec<(String, PrimitiveDateTime, i32)> = list_item::Entity::find()
        .select_only()
        .column(list_item::Column::Id)
        .column(list_item::Column::UpdatedAt)
        .expr(Expr::cust("octet_length(encrypted_content)"))
        .filter(visible(user, member.as_ref()))
        .order_by_asc(list_item::Column::CreatedAt)
        .order_by_asc(list_item::Column::Id)
        .into_tuple()
        .all(&transaction)
        .await?;
    let mut bytes = 0;
    let mut changed: Vec<&String> = Vec::new();
    let mut complete = true;
    for (id, updated_at, size) in &versions {
        if known.get(id) == Some(&instant::iso(*updated_at).0) {
            continue;
        }
        bytes += usize::try_from(*size).unwrap_or_default();
        // The first idea always goes, so every answer brings the device further.
        if bytes > SYNC_BUDGET_BYTES && !changed.is_empty() {
            complete = false;
            break;
        }
        changed.push(id);
    }
    let items = if changed.is_empty() {
        Vec::new()
    } else {
        list_item::Entity::find()
            .filter(visible(user, member.as_ref()))
            .filter(list_item::Column::Id.is_in(changed))
            .order_by_asc(list_item::Column::CreatedAt)
            .order_by_asc(list_item::Column::Id)
            .all(&transaction)
            .await?
    };
    let share = match &member {
        Some(member) => Some(share::view(&transaction, member).await?),
        None => None,
    };
    transaction.commit().await?;
    Ok(ListItemList {
        ids: complete.then(|| versions.into_iter().map(|(id, ..)| id.into()).collect()),
        items: items.into_iter().map(dto).collect(),
        share,
    })
}

/// Where a write may put an idea: null keeps it the caller's own, or the caller's shared list while it lasts.
async fn destination<C: ConnectionTrait>(
    db: &C,
    user: &RouteUser,
    share_id: Option<String>,
) -> Result<Option<String>, AppError> {
    let Some(share_id) = share_id else {
        return Ok(None);
    };
    let member = share::membership(db, &user.id).await?;
    if member.is_none_or(|member| member.share_id != share_id) {
        return Err(share::not_found());
    }
    writable(db, &share_id).await?;
    Ok(Some(share_id))
}

async fn writable<C: ConnectionTrait>(db: &C, share_id: &str) -> Result<(), AppError> {
    let share = share::lock(db, share_id, false)
        .await?
        .ok_or_else(share::not_found)?;
    if share.ended_at.is_some() {
        return Err(share::ended());
    }
    Ok(())
}

/// The version of an idea the caller may change, read without its ciphertext; one in an ended list stays as it is until the members leave.
async fn editable<C: ConnectionTrait>(
    db: &C,
    user: &RouteUser,
    id: &str,
) -> Result<(PrimitiveDateTime, Option<String>), AppError> {
    let member = share::membership(db, &user.id).await?;
    let (updated_at, share_id): (PrimitiveDateTime, Option<String>) =
        list_item::Entity::find_by_id(id.to_owned())
            .select_only()
            .column(list_item::Column::UpdatedAt)
            .column(list_item::Column::ShareId)
            .filter(visible(user, member.as_ref()))
            .into_tuple()
            .one(db)
            .await?
            .ok_or_else(not_found)?;
    if let Some(share_id) = &share_id {
        writable(db, share_id).await?;
    }
    Ok((
        updated_at,
        share_id.filter(|id| member.is_some_and(|m| m.share_id == *id)),
    ))
}

/// A shared idea belongs to the list, so it outlives the member who wrote it.
fn owner(user: &RouteUser, share_id: &Option<String>) -> Option<String> {
    share_id.is_none().then(|| user.id.clone())
}

/// A taken id answers 409 through the unique-violation mapping.
pub async fn create(
    state: &AppState,
    user: &RouteUser,
    request: CreateListItemRequest,
) -> Result<ListItem, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    let share_id = destination(&transaction, user, request.share_id).await?;
    let row = list_item::ActiveModel {
        id: Set(request.id),
        user_id: Set(owner(user, &share_id)),
        share_id: Set(share_id),
        encrypted_content: Set(request.encrypted_content),
        encryption_key_version: Set(request.encryption_key_version),
        ..Default::default()
    };
    let item = row.insert(&transaction).await?;
    transaction.commit().await?;
    Ok(dto(item))
}

pub async fn update(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: UpdateListItemRequest,
) -> Result<ListItem, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    let changed = || AppError::Conflict("This idea changed; reload and try again".into());
    let (expected, locked_share) = editable(&transaction, user, id).await?;
    if instant::iso(expected).0 != request.expected_updated_at {
        return Err(changed());
    }
    // Membership changes require an exclusive lock on the same share.
    let share_id = if request.share_id == locked_share {
        locked_share
    } else {
        destination(&transaction, user, request.share_id).await?
    };
    let row = list_item::ActiveModel {
        // Sync compares versions by `updated_at`, so a second write in the same millisecond must still move it.
        updated_at: Set(instant::now().max(expected + time::Duration::milliseconds(1))),
        user_id: Set(owner(user, &share_id)),
        share_id: Set(share_id),
        encrypted_content: Set(request.encrypted_content),
        encryption_key_version: Set(request.encryption_key_version),
        ..Default::default()
    };
    let item = list_item::Entity::update_many()
        .set(row)
        .filter(list_item::Column::Id.eq(id))
        .filter(list_item::Column::UpdatedAt.eq(expected))
        .exec_with_returning(&transaction)
        .await?
        .pop()
        .ok_or_else(changed)?;
    transaction.commit().await?;
    Ok(dto(item))
}

pub async fn delete(
    state: &AppState,
    user: &RouteUser,
    id: &str,
) -> Result<SuccessMessage, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    editable(&transaction, user, id).await?;
    list_item::Entity::delete_by_id(id)
        .exec(&transaction)
        .await?;
    transaction.commit().await?;
    Ok(SuccessMessage {
        success: true,
        message: "Idea deleted".into(),
    })
}

pub async fn preview(
    state: &AppState,
    user: &RouteUser,
    url: &str,
) -> Result<ListLinkPreview, AppError> {
    require_access(state, user).await?;
    rate_limit::enforce(state, "list-link-preview", &user.id, Limit::per_minute(30)).await?;
    preview::preview(
        &state.safe_fetch,
        state.igdb.as_deref(),
        state.bgg.as_deref(),
        url,
    )
    .await
}

pub async fn search(
    state: &AppState,
    user: &RouteUser,
    query: &str,
    source: ListSearchSource,
) -> Result<ListSearchResults, AppError> {
    require_access(state, user).await?;
    // Five sites per search, so the same 90 searches a minute as when one request asked them all.
    rate_limit::enforce(state, "list-search", &user.id, Limit::per_minute(450)).await?;
    let results = title_search::search(
        &state.safe_fetch,
        state.igdb.as_deref(),
        state.bgg.as_deref(),
        query,
        source,
    )
    .await?;
    Ok(ListSearchResults { results })
}

pub async fn places(
    state: &AppState,
    user: &RouteUser,
    query: &str,
) -> Result<ListPlaceSearchResults, AppError> {
    require_access(state, user).await?;
    // Every pause in typing makes two Apple calls, and Apple allows the whole team 25,000 a day.
    rate_limit::enforce(state, "list-places", &user.id, Limit::per_minute(60)).await?;
    let found = match state.apple_maps.as_deref() {
        Some(maps) => {
            // The server's own address would rank places near the data centre, so the account's zone stands in for where the user is.
            let settings = crate::settings::queries::find(&state.db, &user.id).await?;
            let zone = instant::resolve_timezone(settings.as_ref().map(|s| s.timezone.as_str()));
            let near = super::places::zone_city(&zone);
            maps.search(&state.safe_fetch, query, near.as_ref())
                .await
                .map(|results| ListPlaceSearchResults {
                    results,
                    near: near.map(|city| city.name),
                })
        }
        None => None,
    };
    found.ok_or_else(|| AppError::Upstream {
        status: StatusCode::SERVICE_UNAVAILABLE,
        message: "Place search is not available right now.".into(),
    })
}

pub async fn place_map(
    state: &AppState,
    user: &RouteUser,
    request: ListPlaceMapRequest,
) -> Result<ListPlaceMap, AppError> {
    require_access(state, user).await?;
    // Clients ask only once the highlighted place settles, and Apple counts every map against the team's daily allowance.
    rate_limit::enforce(state, "list-place-map", &user.id, Limit::per_minute(60)).await?;
    let at = (request.latitude, request.longitude);
    let dark = request.color_scheme == ListMapColorScheme::Dark;
    let image = match state.apple_maps.as_deref() {
        Some(maps) => maps.map(&state.safe_fetch, at, dark).await,
        None => None,
    };
    image
        .map(|image| ListPlaceMap { image })
        .ok_or_else(|| AppError::Upstream {
            status: StatusCode::SERVICE_UNAVAILABLE,
            message: "The map is not available right now.".into(),
        })
}

pub async fn where_to_watch(
    state: &AppState,
    user: &RouteUser,
    request: ListWhereToWatchRequest,
) -> Result<ListWhereToWatch, AppError> {
    require_access(state, user).await?;
    rate_limit::enforce(
        state,
        "list-where-to-watch",
        &user.id,
        Limit::per_minute(60),
    )
    .await?;
    let services = watch::where_to_watch(&state.safe_fetch, &request).await?;
    Ok(ListWhereToWatch { services })
}
