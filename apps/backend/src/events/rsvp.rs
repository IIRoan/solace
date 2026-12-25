//! An attendee's answer to an invitation copy: the reply to the organizer, and the hidden tombstone a decline leaves.

use sea_orm::TransactionTrait;
use solace_api_types::events::{RsvpDeleted, RsvpRequest, RsvpResult, RsvpStatus};

use super::{queries, view};
use crate::auth::guard::RouteUser;
use crate::calendars::queries as calendars;
use crate::error::AppError;
use crate::http::zod::js_trim;
use crate::instant;
use crate::integrations::ics::export;
use crate::invitations::rsvp_reply::{self, Reply};
use crate::invitations::{
    resolve_accepted_invitation_target_calendar, resolve_invitation_staging_calendar,
};
use crate::state::AppState;

/// Organizers match replies by UID, so a sealed event still gets a readable subject.
const ENCRYPTED_EVENT_REPLY_TITLE: &str = "Invitation";

/// `POST /api/events/{id}/rsvp`, whose schema already admits only the three answers.
pub async fn answer(
    state: &AppState,
    user: &RouteUser,
    event_id: &str,
    request: &RsvpRequest,
) -> Result<RsvpResult, AppError> {
    respond(state, user, event_id, request.status).await
}

/// `respondToInvitation`: sets the caller's attendee status, moves the copy, and replies to the organizer.
pub async fn respond(
    state: &AppState,
    user: &RouteUser,
    event_id: &str,
    status: RsvpStatus,
) -> Result<RsvpResult, AppError> {
    let user_email = js_trim(&user.email).to_lowercase();
    // One transaction that holds the account, so an answer from another device is never mixed into this one.
    let transaction = state.db.begin().await?;
    calendars::lock_owner(&transaction, &user.id).await?;
    queries::lock(&transaction, &user.id, event_id).await?;
    let event = queries::find(&transaction, &user.id, event_id)
        .await?
        .filter(|event| event.subscription_id.is_none())
        .ok_or(AppError::EventNotFound)?;
    let participants =
        queries::participants_with_users(&transaction, std::slice::from_ref(&event.id)).await?;
    let attendee = participants
        .iter()
        .map(|(row, _)| row)
        .find(|row| {
            row.role != "organizer"
                && (row.user_id.as_deref() == Some(user.id.as_str())
                    || (!user_email.is_empty() && js_trim(&row.email).to_lowercase() == user_email))
        })
        .cloned()
        .ok_or_else(|| {
            AppError::field(
                "This event does not have an attendee invitation for your account.",
                "eventId",
            )
        })?;
    if status != RsvpStatus::Declined {
        // Clients seed their own calendars now, so an account can have none to accept into.
        let settings = crate::settings::queries::find(&transaction, &user.id).await?;
        let target = resolve_accepted_invitation_target_calendar(
            &transaction,
            &user.id,
            None,
            settings.as_ref(),
        )
        .await?
            .ok_or_else(|| {
                AppError::validation(
                    "No writable calendar is available. Create a calendar before accepting invitations.",
                )
            })?;
        if event.calendar_id != target.id {
            queries::move_to_calendar(
                &transaction,
                &user.id,
                vec![event.id.clone()],
                &target.id,
                instant::now(),
            )
            .await?;
        }
    }
    queries::set_participant_status(&transaction, attendee.clone(), status.as_str()).await?;
    let kept = if status == RsvpStatus::Declined {
        queries::delete_reminders(&transaction, vec![event.id.clone()]).await?;
        queries::delete_notification_logs(&transaction, None, vec![event.id.clone()]).await?;
        let staging = resolve_invitation_staging_calendar(&transaction, &user.id).await?;
        queries::stage_declined(&transaction, &event.id, &staging.id, instant::now()).await?;
        None
    } else {
        let kept = queries::find(&transaction, &user.id, event_id).await?;
        let kept = kept.ok_or(AppError::EventNotFound)?;
        // Read here, because its calendar can be gone by the time the mail is out.
        Some(view::one(&transaction, &kept).await?)
    };
    transaction.commit().await?;
    // The organizer hears of an answer only once it is stored.
    let uid = export::uid(&event.id, event.external_id.as_deref());
    let organizer = participants
        .iter()
        .map(|(row, _)| row)
        .find(|row| row.role == "organizer");
    if let Some(organizer) = organizer.filter(|o| !o.email.is_empty() && !user_email.is_empty()) {
        rsvp_reply::send(
            state,
            &Reply {
                organizer_email: &organizer.email,
                attendee_email: &user_email,
                attendee_display_name: attendee.display_name.as_deref(),
                title: if event.title.is_empty() {
                    ENCRYPTED_EVENT_REPLY_TITLE
                } else {
                    &event.title
                },
                uid: &uid,
                start: event.start,
                end: event.end,
                all_day: event.all_day,
                timezone: Some(&event.timezone),
                status,
            },
        )
        .await;
    }
    Ok(match kept {
        Some(event) => RsvpResult::Event(Box::new(event)),
        None => RsvpResult::Deleted(RsvpDeleted { deleted: true }),
    })
}

/// `purgeInvitationEventRecord`: a declined copy the attendee deleted leaves no row behind.
pub async fn purge(state: &AppState, user: &RouteUser, event_id: &str) -> Result<(), AppError> {
    queries::delete_reminders(&state.db, vec![event_id.to_owned()]).await?;
    queries::delete_notification_logs(&state.db, Some(&user.id), vec![event_id.to_owned()]).await?;
    queries::delete(&state.db, &user.id, vec![event_id.to_owned()]).await?;
    Ok(())
}
