//! Shared lists: one key per list, sealed separately with each member's account key; an invite carries it sealed with a secret only its link holds.

use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DbErr, EntityTrait, IntoActiveModel,
    PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, Set, TransactionTrait,
};
use solace_api_types::SuccessMessage;
use solace_api_types::lists::{
    CreateListShareInviteRequest, CreateListShareRequest, JoinListShareRequest, ListShare,
    ListShareInvite, ListShareInviteCreated, ListShareMember, UpdateListShareSettingsRequest,
};

use super::service::require_access;
use crate::auth::guard::RouteUser;
use crate::db::entities::{list_share, list_share_invite, list_share_member, user};
use crate::error::AppError;
use crate::http::rate_limit::{self, Limit};
use crate::instant;
use crate::state::AppState;

const MAX_MEMBERS: u64 = 2;

pub(super) type Member = list_share_member::Model;
const INVITE_LIFETIME_SECONDS: i64 = 7 * 24 * 60 * 60;

pub(super) fn not_found() -> AppError {
    AppError::NotFound("Shared list not found".into())
}

pub(super) fn ended() -> AppError {
    AppError::Conflict("This shared list has ended".into())
}

fn invite_not_found() -> AppError {
    AppError::NotFound("This invite has expired or was already used".into())
}

pub(super) async fn membership<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<Option<list_share_member::Model>, DbErr> {
    list_share_member::Entity::find_by_id(user_id.to_owned())
        .one(db)
        .await
}

/// Item writes take the list's row shared and membership changes take it exclusively, so nothing is written after a list ends.
pub(super) async fn lock<C: ConnectionTrait>(
    db: &C,
    share_id: &str,
    exclusive: bool,
) -> Result<Option<list_share::Model>, DbErr> {
    let find = list_share::Entity::find_by_id(share_id.to_owned());
    if exclusive {
        find.lock_exclusive().one(db).await
    } else {
        find.lock_shared().one(db).await
    }
}

async fn member_count<C: ConnectionTrait>(db: &C, share_id: &str) -> Result<u64, DbErr> {
    list_share_member::Entity::find()
        .filter(list_share_member::Column::ShareId.eq(share_id))
        .count(db)
        .await
}

/// The list as `caller` sees it, with their own sealed copy of its key.
pub(super) async fn view<C: ConnectionTrait>(
    db: &C,
    caller: &list_share_member::Model,
) -> Result<ListShare, AppError> {
    let share = list_share::Entity::find_by_id(caller.share_id.clone())
        .one(db)
        .await?
        .ok_or_else(not_found)?;
    let members = list_share_member::Entity::find()
        .filter(list_share_member::Column::ShareId.eq(&share.id))
        .order_by_asc(list_share_member::Column::CreatedAt)
        .order_by_asc(list_share_member::Column::UserId)
        .find_also_related(user::Entity)
        .all(db)
        .await?;
    let open_invite = list_share_invite::Entity::find()
        .filter(list_share_invite::Column::ShareId.eq(&share.id))
        .filter(list_share_invite::Column::ExpiresAt.gt(instant::now()))
        .one(db)
        .await?;
    Ok(ListShare {
        id: share.id,
        encrypted_key: caller.encrypted_key.clone(),
        encryption_key_version: caller.encryption_key_version,
        ended: share.ended_at.is_some(),
        members: members
            .into_iter()
            .filter_map(|(member, account)| {
                account.map(|account| ListShareMember {
                    name: account.name,
                    email: account.email,
                    you: member.user_id == caller.user_id,
                })
            })
            .collect(),
        encrypted_settings: share.encrypted_settings,
        open_invite_id: open_invite.map(|invite| invite.id),
    })
}

pub async fn create(
    state: &AppState,
    user: &RouteUser,
    request: CreateListShareRequest,
) -> Result<ListShare, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    if membership(&transaction, &user.id).await?.is_some() {
        return Err(AppError::Conflict(
            "Stop sharing your lists before starting a new shared list".into(),
        ));
    }
    let share = list_share::ActiveModel {
        id: Set(request.id),
        encrypted_settings: Set(request.encrypted_settings),
        ..Default::default()
    }
    .insert(&transaction)
    .await?;
    let caller = list_share_member::ActiveModel {
        user_id: Set(user.id.clone()),
        share_id: Set(share.id),
        encrypted_key: Set(request.encrypted_key),
        encryption_key_version: Set(request.encryption_key_version),
        ..Default::default()
    }
    .insert(&transaction)
    .await?;
    let share = view(&transaction, &caller).await?;
    transaction.commit().await?;
    Ok(share)
}

/// Stops sharing for both members: nothing more can be written, and open invites go.
pub async fn end(state: &AppState, user: &RouteUser) -> Result<SuccessMessage, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    let caller = membership(&transaction, &user.id)
        .await?
        .ok_or_else(not_found)?;
    let share = lock(&transaction, &caller.share_id, true)
        .await?
        .ok_or_else(not_found)?;
    end_share(&transaction, share).await?;
    transaction.commit().await?;
    Ok(SuccessMessage {
        success: true,
        message: "Sharing ended".into(),
    })
}

async fn end_share<C: ConnectionTrait>(db: &C, share: list_share::Model) -> Result<(), DbErr> {
    list_share_invite::Entity::delete_many()
        .filter(list_share_invite::Column::ShareId.eq(&share.id))
        .exec(db)
        .await?;
    if share.ended_at.is_none() {
        let mut row = share.into_active_model();
        row.ended_at = Set(Some(instant::now()));
        row.update(db).await?;
    }
    Ok(())
}

/// Compare-and-replace, so one member's change never silently overwrites the other's.
pub async fn update_settings(
    state: &AppState,
    user: &RouteUser,
    request: UpdateListShareSettingsRequest,
) -> Result<(), AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    let caller = membership(&transaction, &user.id)
        .await?
        .ok_or_else(not_found)?;
    let share = lock(&transaction, &caller.share_id, true)
        .await?
        .ok_or_else(not_found)?;
    if share.ended_at.is_some() {
        return Err(ended());
    }
    if share.encrypted_settings != request.expected_encrypted_settings {
        return Err(AppError::Conflict(
            "The shared list's sections changed; reload and try again".into(),
        ));
    }
    let mut row = share.into_active_model();
    row.encrypted_settings = Set(Some(request.encrypted_settings));
    row.update(&transaction).await?;
    transaction.commit().await?;
    Ok(())
}

/// Leaves an ended list once its ideas are copied; the last member to leave takes the list and its ideas with them.
pub async fn leave(state: &AppState, user: &RouteUser) -> Result<SuccessMessage, AppError> {
    require_access(state, user).await?;
    let transaction = state.db.begin().await?;
    let caller = membership(&transaction, &user.id)
        .await?
        .ok_or_else(not_found)?;
    let share = lock(&transaction, &caller.share_id, true)
        .await?
        .ok_or_else(not_found)?;
    if share.ended_at.is_none() {
        return Err(AppError::Conflict(
            "Stop sharing before leaving this shared list".into(),
        ));
    }
    remove_member(&transaction, &caller).await?;
    transaction.commit().await?;
    Ok(SuccessMessage {
        success: true,
        message: "Left the shared list".into(),
    })
}

async fn remove_member<C: ConnectionTrait>(
    db: &C,
    member: &list_share_member::Model,
) -> Result<(), DbErr> {
    list_share_member::Entity::delete_by_id(member.user_id.clone())
        .exec(db)
        .await?;
    if member_count(db, &member.share_id).await? == 0 {
        list_share::Entity::delete_by_id(member.share_id.clone())
            .exec(db)
            .await?;
    }
    Ok(())
}

/// Account deletion: the list ends for the other member, who keeps its ideas; a list nobody is left in goes too.
pub async fn forget_member<C: ConnectionTrait>(db: &C, user_id: &str) -> Result<(), DbErr> {
    let Some(member) = membership(db, user_id).await? else {
        return Ok(());
    };
    if let Some(share) = lock(db, &member.share_id, true).await? {
        end_share(db, share).await?;
    }
    remove_member(db, &member).await
}

/// One open invite per list: a new one replaces the last, and it lasts a week.
pub async fn invite(
    state: &AppState,
    user: &RouteUser,
    request: CreateListShareInviteRequest,
) -> Result<ListShareInviteCreated, AppError> {
    require_access(state, user).await?;
    rate_limit::enforce(state, "list-share-invite", &user.id, Limit::per_minute(10)).await?;
    let transaction = state.db.begin().await?;
    let caller = membership(&transaction, &user.id)
        .await?
        .ok_or_else(not_found)?;
    let share = lock(&transaction, &caller.share_id, true)
        .await?
        .ok_or_else(not_found)?;
    if share.ended_at.is_some() {
        return Err(ended());
    }
    if member_count(&transaction, &share.id).await? >= MAX_MEMBERS {
        return Err(full());
    }
    list_share_invite::Entity::delete_many()
        .filter(list_share_invite::Column::ShareId.eq(&share.id))
        .exec(&transaction)
        .await?;
    let invite = list_share_invite::ActiveModel {
        id: Set(request.id),
        share_id: Set(share.id),
        inviter_id: Set(user.id.clone()),
        sealed_key: Set(request.sealed_key),
        expires_at: Set(instant::now() + instant::seconds(INVITE_LIFETIME_SECONDS)),
        ..Default::default()
    }
    .insert(&transaction)
    .await?;
    transaction.commit().await?;
    Ok(ListShareInviteCreated {
        id: invite.id,
        expires_at: instant::iso(invite.expires_at),
    })
}

fn full() -> AppError {
    AppError::Conflict("This shared list already has two members".into())
}

async fn open_invite<C: ConnectionTrait>(
    db: &C,
    id: &str,
    for_update: bool,
) -> Result<list_share_invite::Model, AppError> {
    let find = list_share_invite::Entity::find_by_id(id.to_owned())
        .filter(list_share_invite::Column::ExpiresAt.gt(instant::now()));
    let found = if for_update {
        find.lock_exclusive().one(db).await?
    } else {
        find.one(db).await?
    };
    found.ok_or_else(invite_not_found)
}

pub async fn read_invite(
    state: &AppState,
    user: &RouteUser,
    id: &str,
) -> Result<ListShareInvite, AppError> {
    require_access(state, user).await?;
    rate_limit::enforce(
        state,
        "list-share-invite-open",
        &user.id,
        Limit::per_minute(30),
    )
    .await?;
    let invite = open_invite(&state.db, id, false).await?;
    let inviter = user::Entity::find_by_id(invite.inviter_id.clone())
        .one(&state.db)
        .await?
        .ok_or_else(invite_not_found)?;
    Ok(ListShareInvite {
        id: invite.id,
        share_id: invite.share_id,
        sealed_key: invite.sealed_key,
        inviter_name: inviter.name,
        inviter_email: inviter.email,
        expires_at: instant::iso(invite.expires_at),
    })
}

/// Joins with the list key the caller sealed with their own account key; an invite is used once.
pub async fn accept(
    state: &AppState,
    user: &RouteUser,
    id: &str,
    request: JoinListShareRequest,
) -> Result<ListShare, AppError> {
    require_access(state, user).await?;
    rate_limit::enforce(
        state,
        "list-share-invite-open",
        &user.id,
        Limit::per_minute(30),
    )
    .await?;
    let transaction = state.db.begin().await?;
    let observed = open_invite(&transaction, id, false).await?;
    let share = lock(&transaction, &observed.share_id, true)
        .await?
        .ok_or_else(invite_not_found)?;
    let invite = open_invite(&transaction, id, true).await?;
    if membership(&transaction, &user.id).await?.is_some() {
        return Err(AppError::Conflict(
            "Stop sharing your lists before joining another shared list".into(),
        ));
    }
    if share.ended_at.is_some() {
        return Err(ended());
    }
    if member_count(&transaction, &share.id).await? >= MAX_MEMBERS {
        return Err(full());
    }
    let caller = list_share_member::ActiveModel {
        user_id: Set(user.id.clone()),
        share_id: Set(share.id),
        encrypted_key: Set(request.encrypted_key),
        encryption_key_version: Set(request.encryption_key_version),
        ..Default::default()
    }
    .insert(&transaction)
    .await?;
    list_share_invite::Entity::delete_by_id(invite.id)
        .exec(&transaction)
        .await?;
    let share = view(&transaction, &caller).await?;
    transaction.commit().await?;
    Ok(share)
}
