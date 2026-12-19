//! The avatar columns of `user`: the owner lookup by email, the row lock every avatar change takes, and its writes.

use sea_orm::sea_query::UnionType;
use sea_orm::{
    ColumnTrait, ConnectionTrait, EntityTrait, FromQueryResult, PaginatorTrait, QueryFilter,
    QuerySelect, QueryTrait,
};

use crate::db::entities::{mail_directory_entry, user};
use crate::instant;

#[derive(Debug, FromQueryResult)]
pub struct AvatarOwner {
    pub email: String,
    pub avatar_id: String,
}

/// The uploaded pictures of users whose own address or mailbox alias is one of `emails`, each under the address that matched.
pub async fn avatar_owners<C: ConnectionTrait>(
    db: &C,
    emails: Vec<String>,
) -> Result<Vec<AvatarOwner>, sea_orm::DbErr> {
    let aliases = mail_directory_entry::Entity::find()
        .select_only()
        .column(mail_directory_entry::Column::Email)
        .column(user::Column::AvatarId)
        .inner_join(user::Entity)
        .filter(mail_directory_entry::Column::Email.is_in(emails.clone()))
        .filter(user::Column::AvatarId.is_not_null())
        .into_query();
    let mut owners = user::Entity::find()
        .select_only()
        .column(user::Column::Email)
        .column(user::Column::AvatarId)
        .filter(user::Column::Email.is_in(emails))
        .filter(user::Column::AvatarId.is_not_null())
        .into_query();
    owners.union(UnionType::All, aliases);
    AvatarOwner::find_by_statement(db.get_database_backend().build(&owners))
        .all(db)
        .await
}

/// Only ids still attached to an account resolve, so replaced pictures stop serving even if an object lingers.
pub async fn avatar_attached<C: ConnectionTrait>(
    db: &C,
    avatar_id: &str,
) -> Result<bool, sea_orm::DbErr> {
    Ok(user::Entity::find()
        .filter(user::Column::AvatarId.eq(avatar_id))
        .count(db)
        .await?
        > 0)
}

/// `lockAvatarUser`: every avatar change, including its bucket writes and cleanup, holds this row lock.
pub async fn lock<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<user::Model, sea_orm::DbErr> {
    user::Entity::update_many()
        .col_expr(user::Column::UpdatedAt, instant::now().into())
        .filter(user::Column::Id.eq(user_id))
        .exec_with_returning(db)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| sea_orm::DbErr::RecordNotFound("user".into()))
}

pub async fn set_pending<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    pending: Option<&str>,
) -> Result<(), sea_orm::DbErr> {
    user::Entity::update_many()
        .col_expr(
            user::Column::PendingAvatarId,
            pending.map(str::to_owned).into(),
        )
        .col_expr(user::Column::UpdatedAt, instant::now().into())
        .filter(user::Column::Id.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}

/// Switches to the stored upload and remembers the previous id for cleanup.
pub async fn attach_upload<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    avatar_id: &str,
    image: &str,
    retired: Option<String>,
) -> Result<(), sea_orm::DbErr> {
    user::Entity::update_many()
        .col_expr(user::Column::AvatarId, Some(avatar_id.to_owned()).into())
        .col_expr(user::Column::Image, Some(image.to_owned()).into())
        .col_expr(user::Column::PendingAvatarId, retired.into())
        .col_expr(user::Column::UpdatedAt, instant::now().into())
        .filter(user::Column::Id.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}

/// Detaches the uploaded picture and queues `retired` for deletion.
pub async fn detach<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    retired: Option<String>,
) -> Result<(), sea_orm::DbErr> {
    user::Entity::update_many()
        .col_expr(user::Column::Image, Option::<String>::None.into())
        .col_expr(user::Column::AvatarId, Option::<String>::None.into())
        .col_expr(user::Column::PendingAvatarId, retired.into())
        .col_expr(user::Column::UpdatedAt, instant::now().into())
        .filter(user::Column::Id.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}
