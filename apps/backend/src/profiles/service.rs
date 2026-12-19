//! Profile lookup and the `solace-profiles.ts` rules: which emails are looked up and which pictures are shown.

use std::collections::HashMap;

use solace_api_types::profiles::{ProfileLookupResponse, SolaceProfile};

use super::queries;
use crate::addresses;
use crate::error::AppError;
use crate::integrations::ics::normalize_email;
use crate::state::AppState;

/// `SOLACE_PROFILE_LOOKUP_MAX_EMAILS`.
pub const LOOKUP_MAX_EMAILS: usize = 50;
const UPLOADED_AVATAR_PATH_PREFIX: &str = "/api/profiles/avatars/";

/// `normalizeSolaceProfileLookupEmails`: normalized, deduplicated addresses, at most 50.
fn lookup_emails(emails: &[String]) -> Vec<String> {
    let mut result: Vec<String> = Vec::new();
    for email in emails.iter().map(|email| normalize_email(email)) {
        if email.is_empty() || !email.contains('@') || result.contains(&email) {
            continue;
        }
        result.push(email);
        if result.len() >= LOOKUP_MAX_EMAILS {
            break;
        }
    }
    result
}

/// An opaque id, so no email ends up in the URL.
pub fn uploaded_avatar_path(avatar_id: &str) -> String {
    format!("{UPLOADED_AVATAR_PATH_PREFIX}{avatar_id}")
}

/// Only pictures uploaded to Solace are shown; nothing points at another host.
pub fn participant_image(image: Option<&str>) -> Option<String> {
    image
        .filter(|path| path.starts_with(UPLOADED_AVATAR_PATH_PREFIX))
        .map(str::to_owned)
}

/// `ProfileService.lookup`: the accounts and mailbox aliases with a picture among the addresses, in the order asked.
pub async fn lookup(
    state: &AppState,
    emails: &[String],
) -> Result<ProfileLookupResponse, AppError> {
    let emails: Vec<String> = lookup_emails(emails)
        .into_iter()
        .filter(|email| !addresses::is_reserved_system_email(email, None))
        .collect();
    if emails.is_empty() {
        return Ok(ProfileLookupResponse {
            profiles: Vec::new(),
        });
    }
    let avatars: HashMap<String, String> = queries::avatar_owners(&state.db, emails.clone())
        .await?
        .into_iter()
        .map(|owner| (owner.email, owner.avatar_id))
        .collect();
    let profiles = emails
        .into_iter()
        .filter_map(|email| {
            let image = uploaded_avatar_path(avatars.get(&email)?);
            Some(SolaceProfile { email, image })
        })
        .collect();
    Ok(ProfileLookupResponse { profiles })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lookup_emails_are_normalized_deduplicated_and_capped() {
        let emails: Vec<String> = [
            " A@Example.com ",
            "a@example.com",
            "MAILTO:b@example.com",
            "x",
            "",
        ]
        .map(str::to_owned)
        .into();
        assert_eq!(lookup_emails(&emails), ["a@example.com", "b@example.com"]);
        let many: Vec<String> = (0..60).map(|i| format!("u{i}@example.com")).collect();
        assert_eq!(lookup_emails(&many).len(), 50);
    }

    #[test]
    fn participant_pictures_are_uploads_only() {
        assert_eq!(
            participant_image(Some("/api/profiles/avatars/abc")).as_deref(),
            Some("/api/profiles/avatars/abc")
        );
        assert_eq!(
            participant_image(Some("https://cdn.example.com/a.png")),
            None
        );
        assert_eq!(participant_image(None), None);
    }
}
