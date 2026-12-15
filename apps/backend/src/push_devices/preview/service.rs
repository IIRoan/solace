use axum::http::{HeaderMap, StatusCode};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter};
use serde_json::{Value, json};
use solace_api_types::push_devices::{
    MailNotificationPreview, MailNotificationPreviewRequest, NotificationPreviewAuthorization,
    NotificationPreviewAuthorizationRequest,
};

use super::authorization::{self, PreviewReader};
use crate::{
    auth::guard::RouteUser,
    db::entities::{mail_directory_entry, notification_job, push_device},
    error::AppError,
    http::rate_limit::{self, Limit},
    instant,
    integrations::stalwart::jmap,
    state::AppState,
};

const PREVIEW_AGE_SECONDS: i64 = 24 * 60 * 60;

pub async fn authorize(
    state: &AppState,
    user: &RouteUser,
    headers: &HeaderMap,
    input: NotificationPreviewAuthorizationRequest,
) -> Result<NotificationPreviewAuthorization, AppError> {
    rate_limit::enforce(
        state,
        "notification-preview-grant",
        &user.id,
        Limit::per_minute(30),
    )
    .await?;
    let hash = super::super::token_hash(&input.token);
    let device = push_device::Entity::find()
        .filter(push_device::Column::UserId.eq(&user.id))
        .filter(push_device::Column::TokenHash.eq(hash))
        .filter(push_device::Column::IsEnabled.eq(true))
        .filter(push_device::Column::Platform.eq("ios"))
        .filter(push_device::Column::BundleId.is_in(super::super::MAIL_BUNDLE_IDS))
        .one(&state.db)
        .await?
        .ok_or_else(missing)?;
    let (token, expires_at) = authorization::issue(state, &user.id, &device.id, headers).await?;
    Ok(NotificationPreviewAuthorization { token, expires_at })
}

fn missing() -> AppError {
    AppError::NotFound("Notification preview is unavailable.".into())
}

fn unavailable() -> AppError {
    AppError::Upstream {
        status: StatusCode::BAD_GATEWAY,
        message: "Notification preview is unavailable.".into(),
    }
}

fn display_text(value: Option<&Value>, max: usize) -> Option<String> {
    let text: String = value?
        .as_str()?
        .chars()
        .filter(|c| c.is_whitespace() || !c.is_control())
        .scan(true, |space, character| {
            let whitespace = character.is_whitespace();
            let next = if whitespace {
                (!*space).then_some(' ')
            } else {
                Some(character)
            };
            *space = whitespace;
            Some(next)
        })
        .flatten()
        .take(max)
        .collect();
    let text = text.trim_end();
    (!text.is_empty()).then(|| text.to_owned())
}

pub async fn preview(
    state: &AppState,
    reader: &PreviewReader,
    input: MailNotificationPreviewRequest,
) -> Result<MailNotificationPreview, AppError> {
    let job = notification_job::Entity::find_by_id(&input.notification_job_id)
        .filter(notification_job::Column::UserId.eq(&reader.user_id))
        .filter(notification_job::Column::Kind.eq("new_mail"))
        .filter(notification_job::Column::Channel.eq("push"))
        .filter(notification_job::Column::Attempts.gt(0))
        .filter(notification_job::Column::Status.is_in(["pending", "sent"]))
        .filter(
            notification_job::Column::CreatedAt
                .gte(instant::now() - instant::seconds(PREVIEW_AGE_SECONDS)),
        )
        .one(&state.db)
        .await?
        .ok_or_else(missing)?;
    let email_id = job
        .payload
        .get("emailId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or_else(missing)?;
    let account_id = job
        .payload
        .get("accountId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or_else(missing)?;
    let mailbox = mail_directory_entry::Entity::find()
        .filter(mail_directory_entry::Column::UserId.eq(&reader.user_id))
        .filter(mail_directory_entry::Column::StalwartAccountId.eq(account_id))
        .one(&state.db)
        .await?
        .ok_or_else(missing)?;
    let envelope = jmap::call(state, &reader.user_id, &mailbox.email,
        &["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"],
        json!([["Email/get", {"accountId": account_id, "ids": [email_id], "properties": ["id", "from", "subject", "preview"]}, "notification-preview"]]),
    ).await.map_err(|_| unavailable())?;
    if !authorization::still_current(state, reader).await? {
        return Err(AppError::Unauthenticated);
    }
    if mail_directory_entry::Entity::find_by_id(&mailbox.id)
        .filter(mail_directory_entry::Column::UserId.eq(&reader.user_id))
        .filter(mail_directory_entry::Column::StalwartAccountId.eq(account_id))
        .one(&state.db)
        .await?
        .is_none()
    {
        return Err(missing());
    }
    preview_fields(&envelope, account_id, email_id)
}

fn preview_fields(
    envelope: &Value,
    account_id: &str,
    email_id: &str,
) -> Result<MailNotificationPreview, AppError> {
    let result = envelope
        .get("methodResponses")
        .and_then(Value::as_array)
        .and_then(|responses| {
            responses.iter().find(|response| {
                response[0] == "Email/get" && response[2] == "notification-preview"
            })
        })
        .and_then(|response| response.get(1))
        .ok_or_else(unavailable)?;
    if result["accountId"] != account_id {
        return Err(unavailable());
    }
    let list = result
        .get("list")
        .and_then(Value::as_array)
        .ok_or_else(unavailable)?;
    let [email] = list.as_slice() else {
        return Err(missing());
    };
    if email["id"] != email_id {
        return Err(unavailable());
    }
    let from = email
        .get("from")
        .and_then(Value::as_array)
        .and_then(|from| from.first());
    Ok(MailNotificationPreview {
        sender: display_text(from.and_then(|from| from.get("name")), 256)
            .or_else(|| display_text(from.and_then(|from| from.get("email")), 256)),
        subject: display_text(email.get("subject"), 1024),
        preview: display_text(email.get("preview"), 256),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(account: &str, email: &str) -> Value {
        json!({"methodResponses":[["Email/get",{"accountId":account,"list":[{"id":email,"from":[{"name":"Synthetic sender"}],"subject":"Synthetic subject"}]},"notification-preview"]]})
    }

    #[test]
    fn a_preview_never_uses_another_account_message_or_method_response() {
        let valid = result("account", "message");
        assert_eq!(
            preview_fields(&valid, "account", "message")
                .unwrap()
                .subject
                .as_deref(),
            Some("Synthetic subject")
        );
        assert!(preview_fields(&valid, "another", "message").is_err());
        assert!(preview_fields(&valid, "account", "another").is_err());
        let mut wrong_call = valid.clone();
        wrong_call["methodResponses"][0][2] = json!("another-call");
        assert!(preview_fields(&wrong_call, "account", "message").is_err());
        let mut multiple = valid;
        let email = multiple["methodResponses"][0][1]["list"][0].clone();
        multiple["methodResponses"][0][1]["list"]
            .as_array_mut()
            .unwrap()
            .push(email);
        assert!(preview_fields(&multiple, "account", "message").is_err());
        assert!(preview_fields(&json!({}), "account", "message").is_err());
    }

    #[test]
    fn preview_fields_are_bounded_display_text_without_controls() {
        let mut response = result("account", "message");
        let email = &mut response["methodResponses"][0][1]["list"][0];
        email["from"][0]["name"] = json!("a".repeat(300));
        email["subject"] = json!("b".repeat(2000));
        email["preview"] = json!("c".repeat(500));
        let preview = preview_fields(&response, "account", "message").unwrap();
        assert_eq!(preview.sender.unwrap().len(), 256);
        assert_eq!(preview.subject.unwrap().len(), 1024);
        assert_eq!(preview.preview.unwrap().len(), 256);
        assert_eq!(
            display_text(Some(&json!("  Hello\n\r\tworld  ")), 256).as_deref(),
            Some("Hello world")
        );
        assert!(display_text(Some(&json!(false)), 256).is_none());
    }
}
