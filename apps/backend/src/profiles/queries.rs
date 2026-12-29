//! Profile pictures: the owner lookup by email, the account's columns and the stored variants.

use sea_orm::sea_query::UnionType;
use sea_orm::{
    ColumnTrait, ConnectionTrait, EntityTrait, FromQueryResult, QueryFilter, QuerySelect,
    QueryTrait, Set,
};

use super::service::uploaded_avatar_path;
use super::variants::Variant;
use crate::db::entities::{mail_directory_entry, profile_picture, user};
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

/// One variant of a picture; only current pictures have rows.
pub async fn variant<C: ConnectionTrait>(
    db: &C,
    avatar_id: &str,
    size: u32,
) -> Result<Option<Vec<u8>>, sea_orm::DbErr> {
    Ok(
        profile_picture::Entity::find_by_id((avatar_id.to_owned(), size as i32))
            .one(db)
            .await?
            .map(|variant| variant.webp),
    )
}

/// Points the account at `avatar_id`, or at no picture. This comes first in a change, since it locks the account.
pub async fn point_at<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    avatar_id: Option<&str>,
) -> Result<(), sea_orm::DbErr> {
    let updated = user::Entity::update_many()
        .col_expr(user::Column::AvatarId, avatar_id.map(str::to_owned).into())
        .col_expr(
            user::Column::Image,
            avatar_id.map(uploaded_avatar_path).into(),
        )
        .col_expr(user::Column::UpdatedAt, instant::now().into())
        .filter(user::Column::Id.eq(user_id))
        .exec(db)
        .await?;
    if updated.rows_affected == 0 {
        return Err(sea_orm::DbErr::RecordNotFound("user".into()));
    }
    Ok(())
}

pub async fn delete_variants<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
) -> Result<(), sea_orm::DbErr> {
    profile_picture::Entity::delete_many()
        .filter(profile_picture::Column::UserId.eq(user_id))
        .exec(db)
        .await
        .map(|_| ())
}

pub async fn insert_variants<C: ConnectionTrait>(
    db: &C,
    user_id: &str,
    avatar_id: &str,
    variants: Vec<Variant>,
) -> Result<(), sea_orm::DbErr> {
    profile_picture::Entity::insert_many(variants.into_iter().map(|variant| {
        profile_picture::ActiveModel {
            avatar_id: Set(avatar_id.to_owned()),
            size: Set(variant.size as i32),
            user_id: Set(user_id.to_owned()),
            webp: Set(variant.bytes),
        }
    }))
    .exec_without_returning(db)
    .await
    .map(|_| ())
}
