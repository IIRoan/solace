//! Email address rules from `packages/calendar-core/src/mail-addresses.ts`: normalizing, parsing `Name <email>`, and reserved system addresses.

use std::sync::LazyLock;

use regex_lite::Regex;

pub(crate) static LOCAL_PART: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$")
        .unwrap_or_else(|error| panic!("local part pattern: {error}"))
});

pub const RESERVED_SYSTEM_LOCAL_PARTS: [&str; 18] = [
    "admin",
    "administrator",
    "root",
    "postmaster",
    "hostmaster",
    "abuse",
    "noreply",
    "no-reply",
    "no_reply",
    "donotreply",
    "do-not-reply",
    "do_not_reply",
    "mailer-daemon",
    "mailerdaemon",
    "alert",
    "alerts",
    "system",
    "security",
];

pub fn normalize(value: &str) -> String {
    value.trim().to_lowercase()
}

/// The address of `Name <email>` or a bare address, normalized.
pub fn parse_recipient(value: &str) -> String {
    let trimmed = value.trim();
    if let Some(open) = trimmed.find('<')
        && trimmed.ends_with('>')
        && open > 0
        && !trimmed[..open].trim().is_empty()
    {
        return normalize(&trimmed[open + 1..trimmed.len() - 1]);
    }
    normalize(trimmed)
}

/// `^[^\s@]+@[^\s@]+\.[^\s@]+$` as given.
pub fn is_simple_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    let no_space_or_at =
        |part: &str| !part.is_empty() && !part.chars().any(|c| c.is_whitespace() || c == '@');
    // `[^\s@]+\.[^\s@]+` can split at any dot that has text on both sides.
    no_space_or_at(local)
        && no_space_or_at(domain)
        && domain
            .char_indices()
            .any(|(index, c)| c == '.' && index > 0 && index + 1 < domain.len())
}

/// Zod's `email()` pattern (identical in Zod 3.25 and 4), without the look-aheads regex-lite lacks.
pub fn is_zod_email(value: &str) -> bool {
    static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$")
            .unwrap_or_else(|error| panic!("email pattern: {error}"))
    });
    !value.starts_with('.') && !value.contains("..") && PATTERN.is_match(value)
}

/// Administrative, system and machine addresses that are never invited, provisioned or signed up.
pub fn is_reserved_system_email(value: &str, system_domain: Option<&str>) -> bool {
    let normalized = parse_recipient(value);
    let Some(at) = normalized.rfind('@').filter(|at| *at > 0) else {
        return false;
    };
    let (local, domain) = (&normalized[..at], &normalized[at + 1..]);
    let base = local
        .split('+')
        .next()
        .unwrap_or(local)
        .replace(['.', '_'], "-");
    let solace = domain == "solace.onl" || domain.ends_with(".solace.onl");
    if normalized == "admin@solace.onl" || (base == "admin" && solace) {
        return true;
    }
    let system = match system_domain
        .map(|d| d.trim().to_lowercase())
        .filter(|d| !d.is_empty())
    {
        Some(configured) => domain == configured || domain.ends_with(&format!(".{configured}")),
        None => solace,
    };
    if system
        && (RESERVED_SYSTEM_LOCAL_PARTS.contains(&base.as_str())
            || RESERVED_SYSTEM_LOCAL_PARTS.contains(&local))
    {
        return true;
    }
    [
        "admin",
        "postmaster",
        "mailer-daemon",
        "mailerdaemon",
        "noreply",
        "no-reply",
        "root",
    ]
    .contains(&base.as_str())
}

/// The local part of a masked address (`k7qd.maple`); every alias of this shape on the mail domain is Solace's to manage.
pub fn is_masked_local_part(local_part: &str) -> bool {
    static MASKED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([a-hjkmnp-z2-9]{4})\.[a-z0-9_]+$")
            .unwrap_or_else(|error| panic!("masked address pattern: {error}"))
    });
    // The digit keeps names such as mark.stone apart.
    MASKED
        .captures(local_part)
        .is_some_and(|found| found[1].bytes().any(|c| c.is_ascii_digit()))
}

/// Addresses nobody may choose at sign-up: system ones, and the shape of masked addresses.
pub fn is_reserved_at_sign_up(email: &str, system_domain: Option<&str>) -> bool {
    let normalized = normalize(email);
    let local_part = normalized.split(['@', '+']).next().unwrap_or_default();
    is_masked_local_part(local_part) || is_reserved_system_email(email, system_domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masked_addresses_cannot_be_chosen_at_sign_up() {
        for email in [
            "k7qd.maple@solace.onl",
            " K7QD.Maple@solace.onl",
            "k7qd.maple+x@solace.onl",
            "2345.a_1@solace.test",
            "admin@solace.onl",
        ] {
            assert!(is_reserved_at_sign_up(email, None), "{email}");
        }
        for email in [
            "mark.stone@solace.onl",
            "k7qd@solace.onl",
            "k7qde.maple@solace.onl",
            "k1qd.maple@solace.onl",
            "k7qd.maple.x@solace.onl",
            "avery@k7qd.maple",
        ] {
            assert!(!is_reserved_at_sign_up(email, None), "{email}");
        }
    }

    #[test]
    fn reserved_addresses_match_calendar_core() {
        assert!(is_reserved_system_email("admin@solace.onl", None));
        assert!(is_reserved_system_email("Admin+x@mail.solace.onl", None));
        assert!(is_reserved_system_email("postmaster@example.com", None));
        assert!(is_reserved_system_email(
            "security@solace.test",
            Some("solace.test")
        ));
        assert!(!is_reserved_system_email("security@example.com", None));
        assert!(!is_reserved_system_email("avery@solace.onl", None));
        assert!(is_reserved_system_email("Ops <no.reply@solace.onl>", None));
    }

    #[test]
    fn addresses_parse_and_validate_like_calendar_core() {
        assert_eq!(
            parse_recipient(" Avery <Avery@Example.com> "),
            "avery@example.com"
        );
        assert!(is_simple_email("a@b.co") && is_simple_email("a@b.c.d"));
        assert!(!is_simple_email("a@b") && !is_simple_email("a b@c.d") && !is_simple_email("@c.d"));
    }
}
