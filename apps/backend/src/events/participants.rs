//! Event participants (`lib/event-participants.ts`, `EventParticipantService`): the organizer from the owner, deduped invitees, and their rows.

use std::collections::{HashMap, HashSet};

use solace_api_types::events::{
    EventParticipant, ParticipantInput, ParticipantRole, ParticipantStatus,
};

use super::queries;
use crate::addresses::is_reserved_system_email;
use crate::auth::guard::RouteUser;
use crate::db::entities::{event_participant, user};
use crate::http::zod::js_trim;
use crate::instant;
use crate::integrations::ics::export::compare_base;
use crate::integrations::ics::{normalize_email, trimmed_text};
use crate::profiles::service::participant_image;

/// The values a participant row or input is resolved to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub email: String,
    pub display_name: String,
    pub user_id: Option<String>,
    pub role: ParticipantRole,
    pub status: ParticipantStatus,
}

/// An input after `resolveParticipantInputs`: deduped by address, the owner as organizer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input {
    pub email: String,
    pub display_name: Option<String>,
    pub role: ParticipantRole,
    pub status: ParticipantStatus,
}

pub struct Owner {
    pub email: String,
    pub name: String,
}

/// A stored role; anything but the organizer is an attendee.
pub fn stored_role(role: &str) -> ParticipantRole {
    ParticipantRole::parse(role).unwrap_or(ParticipantRole::Attendee)
}

/// Without an answer of their own, an organizer has accepted and an attendee is pending.
fn status_or_default(
    status: Option<ParticipantStatus>,
    role: ParticipantRole,
) -> ParticipantStatus {
    status.unwrap_or(match role {
        ParticipantRole::Organizer => ParticipantStatus::Accepted,
        ParticipantRole::Attendee => ParticipantStatus::Pending,
    })
}

/// `mergeParticipantInput`: a repeated address keeps the strongest role and the latest status.
fn merge(existing: Option<Input>, next: Input) -> Input {
    let Some(existing) = existing else {
        return next;
    };
    let (role, status) = if [existing.role, next.role].contains(&ParticipantRole::Organizer) {
        (ParticipantRole::Organizer, ParticipantStatus::Accepted)
    } else {
        (ParticipantRole::Attendee, next.status)
    };
    Input {
        display_name: trimmed_text(next.display_name.as_deref())
            .or_else(|| trimmed_text(existing.display_name.as_deref())),
        email: next.email,
        role,
        status,
    }
}

/// `resolveParticipantInputs`: the owner first as accepted organizer, then each address once.
pub fn resolve_inputs(owner: Option<&Owner>, participants: &[ParticipantInput]) -> Vec<Input> {
    let owner_email = owner.map(|owner| normalize_email(&owner.email));
    let mut order: Vec<String> = Vec::new();
    let mut deduped: HashMap<String, Input> = HashMap::new();
    if let (Some(owner), Some(email)) = (owner, owner_email.as_ref().filter(|e| !e.is_empty())) {
        order.push(email.clone());
        deduped.insert(
            email.clone(),
            Input {
                email: email.clone(),
                display_name: Some(
                    trimmed_text(Some(&owner.name)).unwrap_or_else(|| email.clone()),
                ),
                role: ParticipantRole::Organizer,
                status: ParticipantStatus::Accepted,
            },
        );
    }
    for participant in participants {
        let email = normalize_email(&participant.email);
        if email.is_empty() || is_reserved_system_email(&email, None) {
            continue;
        }
        let role = if owner_email
            .as_deref()
            .is_some_and(|owner| !owner.is_empty() && owner == email)
        {
            ParticipantRole::Organizer
        } else {
            participant.role.unwrap_or(ParticipantRole::Attendee)
        };
        let next = Input {
            email: email.clone(),
            display_name: trimmed_text(participant.display_name.as_deref()),
            role,
            status: status_or_default(participant.status, role),
        };
        if !deduped.contains_key(&email) {
            order.push(email.clone());
        }
        let merged = merge(deduped.remove(&email), next);
        deduped.insert(email, merged);
    }
    order
        .into_iter()
        .filter_map(|email| deduped.remove(&email))
        .collect()
}

/// `mapEventParticipant`.
pub fn dto(row: &event_participant::Model, user: Option<&user::Model>) -> EventParticipant {
    let email = Some(normalize_email(&row.email))
        .filter(|email| !email.is_empty())
        .unwrap_or_else(|| {
            user.map(|user| normalize_email(&user.email))
                .unwrap_or_default()
        });
    let role = stored_role(&row.role);
    let display_name = row
        .display_name
        .clone()
        .or_else(|| user.map(|user| js_trim(&user.name).to_owned()))
        .unwrap_or_else(|| email.clone());
    EventParticipant {
        id: row.id.clone().into(),
        event_id: row.event_id.clone().into(),
        user_id: row.user_id.clone().map(Into::into),
        image: participant_image(user.and_then(|user| user.image.as_deref())),
        display_name,
        role,
        status: status_or_default(ParticipantStatus::parse(&row.status), role),
        email,
        created_at: instant::iso(row.created_at),
        updated_at: instant::iso(row.updated_at),
    }
}

fn label(participant: &EventParticipant) -> &str {
    [
        &participant.display_name,
        &participant.email,
        &participant.id.0,
    ]
    .into_iter()
    .map(|value| js_trim(value))
    .find(|value| !value.is_empty())
    .unwrap_or_default()
}

/// `sortEventParticipants`: organizers first, then by name as the browser collates it.
pub fn sort(mut participants: Vec<EventParticipant>) -> Vec<EventParticipant> {
    let rank = |p: &EventParticipant| u8::from(p.role != ParticipantRole::Organizer);
    participants.sort_by(|left, right| {
        rank(left)
            .cmp(&rank(right))
            .then_with(|| compare_base(label(left), label(right)))
    });
    participants
}

/// `mapAndSortParticipants`: reserved system addresses never show.
pub fn map_and_sort(
    rows: &[(event_participant::Model, Option<user::Model>)],
) -> Vec<EventParticipant> {
    sort(
        rows.iter()
            .map(|(row, user)| dto(row, user.as_ref()))
            .filter(|participant| !is_reserved_system_email(&participant.email, None))
            .collect(),
    )
}

/// The outcome of `syncParticipants`: the rows now on the event, and who still needs an invitation.
pub struct Synced {
    pub participants: Vec<EventParticipant>,
    pub resolved: Vec<Resolved>,
    pub new_invitees: Vec<Resolved>,
    pub owner: Option<Owner>,
}

/// `EventParticipantService.syncParticipants` without the mail: rows are created, updated and removed to match; without an owner no organizer row is added.
pub async fn sync<C: sea_orm::ConnectionTrait>(
    db: &C,
    event_id: &str,
    participants: &[ParticipantInput],
    owner: Option<&RouteUser>,
) -> Result<Synced, sea_orm::DbErr> {
    let owner = owner.and_then(|owner| {
        let email = normalize_email(&owner.email);
        (!js_trim(&owner.email).is_empty()).then(|| Owner {
            name: trimmed_text(Some(&owner.name))
                .unwrap_or_else(|| js_trim(&owner.email).to_owned()),
            email,
        })
    });
    let inputs: Vec<Input> = resolve_inputs(owner.as_ref(), participants)
        .into_iter()
        .filter(|input| !is_reserved_system_email(&input.email, None))
        .collect();
    let resolved = resolve(db, inputs).await?;
    let existing = queries::participants_with_users(db, &[event_id.to_owned()]).await?;
    let key = |(row, user): &(event_participant::Model, Option<user::Model>)| {
        Some(normalize_email(&row.email))
            .filter(|email| !email.is_empty())
            .unwrap_or_else(|| {
                user.as_ref()
                    .map(|u| normalize_email(&u.email))
                    .unwrap_or_default()
            })
    };
    let reserved: Vec<String> = existing
        .iter()
        .filter(|entry| {
            let email = key(entry);
            !email.is_empty() && is_reserved_system_email(&email, None)
        })
        .map(|(row, _)| row.id.clone())
        .collect();
    if !reserved.is_empty() {
        queries::delete_participants(db, reserved.clone()).await?;
    }
    let mut existing_by_email = HashMap::new();
    // The upsert matches the stored address exactly, which a legacy row's normalized key need not equal.
    let mut stored: HashMap<&str, &event_participant::Model> = HashMap::new();
    for entry in existing
        .iter()
        .filter(|(row, _)| !reserved.contains(&row.id))
    {
        stored.insert(entry.0.email.as_str(), &entry.0);
        let email = key(entry);
        if !email.is_empty() {
            existing_by_email.insert(email, &entry.0);
        }
    }
    let next: HashSet<&str> = resolved.iter().map(|r| r.email.as_str()).collect();
    let removed: Vec<String> = existing_by_email
        .keys()
        .filter(|email| !next.contains(email.as_str()) || is_reserved_system_email(email, None))
        .cloned()
        .collect();
    if !removed.is_empty() {
        queries::delete_participants_by_email(db, event_id, removed).await?;
    }
    for participant in &resolved {
        let unchanged = existing_by_email
            .get(&participant.email)
            .is_some_and(|row| {
                row.user_id == participant.user_id
                    && row.display_name.as_deref() == Some(participant.display_name.as_str())
                    && row.role == participant.role.as_str()
                    && row.status == participant.status.as_str()
            });
        if !unchanged {
            let row = stored.get(participant.email.as_str()).copied().cloned();
            queries::upsert_participant(db, event_id, participant, row).await?;
        }
    }
    let new_invitees = resolved
        .iter()
        .filter(|p| {
            p.role != ParticipantRole::Organizer && !existing_by_email.contains_key(&p.email)
        })
        .filter(|p| !is_reserved_system_email(&p.email, None))
        .cloned()
        .collect();
    let rows = queries::participants_with_users(db, &[event_id.to_owned()]).await?;
    Ok(Synced {
        participants: rows
            .iter()
            .map(|(row, user)| dto(row, user.as_ref()))
            .filter(|p| !is_reserved_system_email(&p.email, None))
            .collect(),
        resolved,
        new_invitees,
        owner,
    })
}

/// Matches each address to a Solace user, by account first and then by mailbox directory.
async fn resolve<C: sea_orm::ConnectionTrait>(
    db: &C,
    inputs: Vec<Input>,
) -> Result<Vec<Resolved>, sea_orm::DbErr> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let emails: Vec<String> = inputs.iter().map(|input| input.email.clone()).collect();
    let (users, directory) = tokio::try_join!(
        queries::users_with_emails(db, emails.clone()),
        queries::directory_entries(db, emails),
    )?;
    let users: HashMap<String, user::Model> = users
        .into_iter()
        .map(|user| (normalize_email(&user.email), user))
        .collect();
    let directory: HashMap<String, Option<String>> = directory
        .into_iter()
        .map(|entry| (normalize_email(&entry.email), entry.user_id))
        .collect();
    Ok(inputs
        .into_iter()
        .map(|input| {
            let user = users.get(&input.email);
            let role = input.role;
            Resolved {
                display_name: trimmed_text(input.display_name.as_deref())
                    .or_else(|| user.and_then(|user| trimmed_text(Some(&user.name))))
                    .unwrap_or_else(|| input.email.clone()),
                user_id: user
                    .map(|user| user.id.clone())
                    .or_else(|| directory.get(&input.email).cloned().flatten()),
                status: match role {
                    ParticipantRole::Organizer => ParticipantStatus::Accepted,
                    ParticipantRole::Attendee => input.status,
                },
                role,
                email: input.email,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(
        email: &str,
        role: Option<ParticipantRole>,
        status: Option<ParticipantStatus>,
    ) -> ParticipantInput {
        ParticipantInput {
            email: email.into(),
            display_name: None,
            role,
            status,
        }
    }

    #[test]
    fn emails_lose_mailto_case_and_spaces() {
        assert_eq!(
            normalize_email("  MAILTO:Ann@Example.COM "),
            "ann@example.com"
        );
        assert_eq!(normalize_email(""), "");
    }

    #[test]
    fn the_owner_leads_as_organizer_and_addresses_merge() {
        let owner = Owner {
            email: "Owner@Solace.test".into(),
            name: "  ".into(),
        };
        let resolved = resolve_inputs(
            Some(&owner),
            &[
                input("ann@example.com", None, Some(ParticipantStatus::Tentative)),
                input(
                    "OWNER@solace.test",
                    Some(ParticipantRole::Attendee),
                    Some(ParticipantStatus::Declined),
                ),
                input("ann@example.com", Some(ParticipantRole::Organizer), None),
            ],
        );
        assert_eq!(resolved.len(), 2);
        assert_eq!(
            (
                resolved[0].email.as_str(),
                resolved[0].role,
                resolved[0].status
            ),
            (
                "owner@solace.test",
                ParticipantRole::Organizer,
                ParticipantStatus::Accepted
            )
        );
        assert_eq!(
            resolved[0].display_name.as_deref(),
            Some("owner@solace.test")
        );
        assert_eq!(
            (resolved[1].role, resolved[1].status),
            (ParticipantRole::Organizer, ParticipantStatus::Accepted)
        );
    }

    #[test]
    fn organizers_sort_first_then_names_ignore_case_and_accents() {
        let participant = |name: &str, role: ParticipantRole| EventParticipant {
            id: name.to_owned().into(),
            event_id: "e".to_owned().into(),
            user_id: None,
            email: format!("{name}@example.com"),
            display_name: name.into(),
            image: None,
            role,
            status: ParticipantStatus::Pending,
            created_at: instant::iso(instant::now()),
            updated_at: instant::iso(instant::now()),
        };
        let sorted = sort(vec![
            participant("émile", ParticipantRole::Attendee),
            participant("Zoe", ParticipantRole::Organizer),
            participant("bob", ParticipantRole::Attendee),
            participant("Ann", ParticipantRole::Attendee),
        ]);
        let names: Vec<&str> = sorted.iter().map(|p| p.display_name.as_str()).collect();
        assert_eq!(names, ["Zoe", "Ann", "bob", "émile"]);
    }
}
