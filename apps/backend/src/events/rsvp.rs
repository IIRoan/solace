//! An attendee's answer to an invitation copy: the reply to the organizer, and the hidden tombstone a decline leaves.

use sea_orm::{ConnectionTrait, TransactionTrait};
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
use crate::recurring::queries::delete_series;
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
    respond(state, user, event_id, request.status, true).await
}

/// `respondToInvitation`: sets the caller's attendee status, moves the copy, and replies to the organizer; a declined copy goes unless `keeps_declined`.
pub async fn respond(
    state: &AppState,
    user: &RouteUser,
    event_id: &str,
    status: RsvpStatus,
    keeps_declined: bool,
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
    queries::answer_occurrences(
        &transaction,
        &user.id,
        &user_email,
        &event.id,
        (&attendee.status, status.as_str()),
    )
    .await?;
    let kept = if status == RsvpStatus::Declined {
        hide_declined(&transaction, &user.id, &event.id).await?;
        if !keeps_declined {
            delete_series(&transaction, &user.id, &event.id).await?;
        }
        None
    } else {
        let kept = queries::find(&transaction, &user.id, event_id).await?;
        let kept = kept.ok_or(AppError::EventNotFound)?;
        // Read here, because its calendar can be gone by the time the mail is out.
        Some(view::one(&transaction, &kept).await?)
    };
    transaction.commit().await?;
    // The organizer hears of an answer only once it is stored.
    let external_id = export::uid(&event.id, event.external_id.as_deref());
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
                external_id: &external_id,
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

/// Moves a declined copy and the occurrences it holds to the hidden staging calendar, without their text or reminders.
pub async fn hide_declined<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    user_id: &str,
    event_id: &str,
) -> Result<(), sea_orm::DbErr> {
    let staging = resolve_invitation_staging_calendar(db, user_id).await?;
    let family = queries::family(db, user_id, event_id).await?;
    queries::delete_reminders(db, family.clone()).await?;
    queries::delete_notification_logs(db, None, family.clone()).await?;
    queries::stage_declined(db, family, &staging.id, instant::now()).await
}
