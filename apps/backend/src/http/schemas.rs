//! Request-schema pieces shared across routes, one per schema in `route-schemas.ts`, `_schemas.ts` and `_zod.ts`.

use std::sync::LazyLock;

use regex_lite::Regex;
use serde_json::Value;
use solace_api_types::calendars::DeleteCalendarAction;
use solace_api_types::events::{
    BulkEventAction, InvitationImportStatus, ParticipantRole, ParticipantStatus, RsvpStatus,
};
use solace_api_types::recurring::{RecurrenceFrequency, RecurrenceScope};
use solace_api_types::settings::{CalendarView, Theme, TimeFormat};

use super::zod::{self, RefineCtx, Schema};
use crate::addresses::is_reserved_system_email;
use crate::entity_metadata::{CALENDAR_COLORS, is_valid_calendar_color};

pub fn calendar_color_schema() -> Schema {
    let message = format!(
        "Color must be one of: {} or a valid hex color (e.g., #FF0000)",
        CALENDAR_COLORS.join(", ")
    );
    zod::string().refine(
        |value| value.as_str().is_some_and(is_valid_calendar_color),
        &message,
        &[],
    )
}

pub fn calendar_delete_action_schema() -> Schema {
    zod::enumeration(DeleteCalendarAction::VALUES)
}

/// A calendar, category or feed name, sealed or not: a 100-character name seals to about 250 characters, and this fits about 2,900.
pub fn entity_name_schema() -> Schema {
    zod::string().max(4_096)
}

/// The encrypted name and its search tokens.
pub fn encrypted_name_fields() -> [(&'static str, Schema); 3] {
    [
        ("encryptedName", entity_name_schema().optional()),
        ("blindIndexTokens", zod::array(zod::string()).optional()),
        (
            "encryptionKeyVersion",
            zod::number().int().gte(1.0).max(zod::I32_MAX).optional(),
        ),
    ]
}

pub fn rsvp_status_schema() -> Schema {
    zod::enumeration(RsvpStatus::VALUES)
}

pub fn bulk_event_action_schema() -> Schema {
    zod::enumeration(BulkEventAction::VALUES)
}

/// `eventInvitationContentSchema`: the transient plaintext for invitation mail.
pub fn event_invitation_content_schema() -> Schema {
    zod::object([
        (
            "invitees",
            zod::array(zod::string().min(3).max(320).regex(&PARTICIPANT_EMAIL))
                .min(1)
                .max(MAX_EVENT_PARTICIPANTS),
        ),
        ("title", zod::string().min(1).max(255)),
        ("description", zod::string().max(1000).optional()),
        ("location", zod::string().max(255).optional()),
    ])
    .strict()
}

/// `reminderFieldSchema`: minutes 0 to 43200, or `null`.
pub fn reminder_field_schema() -> Schema {
    zod::union(vec![
        zod::number().int().gte(0.0).lte(43_200.0),
        zod::null(),
    ])
}

/// Sealed event content: the native editor's fields seal to under 9 KiB, and this fits a 12,000-character description in any script, like the other 64 KiB sealed blobs.
pub fn event_content_schema() -> Schema {
    zod::string().max(65_536)
}

/// `eventContentEncryptionFieldsSchema.shape`.
pub fn event_content_encryption_fields() -> [(&'static str, Schema); 4] {
    [
        ("encryptedContent", event_content_schema().optional()),
        ("blindIndexTokens", zod::array(zod::string()).optional()),
        (
            "encryptionKeyVersion",
            zod::number().int().gte(1.0).max(zod::I32_MAX).optional(),
        ),
        ("attributesEncrypted", zod::boolean().optional()),
    ]
}

/// The transient invitation copy only travels with new ciphertext and participants to mail it to.
pub fn refine_invitation_content_body(body: &Value, ctx: &mut RefineCtx<'_>) {
    let has_ciphertext =
        zod::non_blank(body.get("encryptedContent").and_then(Value::as_str)).is_some();
    let has_participants = body
        .get("participants")
        .and_then(Value::as_array)
        .is_some_and(|participants| !participants.is_empty());
    if body.get("invitationContent").is_some() && (!has_ciphertext || !has_participants) {
        ctx.add_issue(
            "Invitation content is only accepted with encrypted content and participants.",
            &["invitationContent"],
        );
    }
}

/// What `Intl.DateTimeFormat(undefined, { timeZone })` accepts in Bun: IANA names in any case, or a UTC offset.
pub fn is_valid_timezone(value: &str) -> bool {
    crate::instant::time_zone(value).is_some()
}

/// `timezoneSchema`.
pub fn timezone_schema() -> Schema {
    zod::string().refine(
        |value| value.as_str().is_some_and(is_valid_timezone),
        "Invalid timezone identifier",
        &[],
    )
}

/// A rule object, or the JSON text of one.
pub fn recurrence_rule_schema() -> Schema {
    zod::union(vec![zod::string(), recurrence_rule_object_schema()])
}

pub fn recurrence_scope_schema() -> Schema {
    zod::enumeration(RecurrenceScope::VALUES)
}

pub fn invitation_import_status_schema() -> Schema {
    zod::enumeration(InvitationImportStatus::VALUES)
}

/// `themeSchema`.
pub fn theme_schema() -> Schema {
    zod::enumeration(Theme::VALUES)
}

pub fn default_view_schema() -> Schema {
    zod::enumeration(CalendarView::VALUES)
}

pub fn time_format_schema() -> Schema {
    zod::enumeration(TimeFormat::VALUES)
}

/// `recurrenceFrequencySchema`.
pub fn recurrence_frequency_schema() -> Schema {
    zod::enumeration(RecurrenceFrequency::VALUES)
}

/// `recurrenceRuleObjectSchema`.
pub fn recurrence_rule_object_schema() -> Schema {
    let int_array = |min: usize, max: usize| zod::array(zod::number().int().min(min).max(max));
    zod::object([
        ("frequency", recurrence_frequency_schema()),
        ("interval", zod::number().int().min(1).max(999)),
        (
            "count",
            zod::number().int().min(1).max(zod::I32_MAX).optional(),
        ),
        ("until", zod::string().optional()),
        ("timezone", timezone_schema().optional()),
        ("byWeekDay", int_array(0, 6).optional()),
        ("byMonthDay", int_array(1, 31).optional()),
        ("byMonth", int_array(1, 12).optional()),
        ("weekStart", zod::number().int().min(0).max(6).optional()),
    ])
    .strict()
}

/// `eventParticipantRoleSchema`.
pub fn event_participant_role_schema() -> Schema {
    zod::enumeration(ParticipantRole::VALUES)
}

/// `eventParticipantStatusSchema`.
pub fn event_participant_status_schema() -> Schema {
    zod::enumeration(ParticipantStatus::VALUES)
}

static PARTICIPANT_EMAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$")
        .unwrap_or_else(|error| panic!("participant email pattern: {error}"))
});

/// `eventParticipantInputSchema`.
pub fn event_participant_input_schema() -> Schema {
    zod::object([
        (
            "email",
            zod::string()
                .min(3)
                .max(320)
                .regex(&PARTICIPANT_EMAIL)
                .refine(
                    |value| {
                        !value
                            .as_str()
                            .is_some_and(|email| is_reserved_system_email(email, None))
                    },
                    "Cannot invite system or administrative email addresses",
                    &[],
                ),
        ),
        ("displayName", zod::string().max(120).optional()),
        ("role", event_participant_role_schema().optional()),
        ("status", event_participant_status_schema().optional()),
    ])
    .strict()
}

/// An event's participants: each is a row, a copy in every listed instance and possibly an invitation mail.
pub const MAX_EVENT_PARTICIPANTS: usize = 200;

pub fn event_participants_schema() -> Schema {
    zod::array(event_participant_input_schema())
        .max(MAX_EVENT_PARTICIPANTS)
        .optional()
}

static CLIENT_ENTITY_ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[0-9a-f]{32}$").unwrap_or_else(|error| panic!("client id pattern: {error}"))
});

/// `CLIENT_ENTITY_ID_PATTERN`: a row id the client proposes, which cannot collide with cuids or occurrence ids.
pub fn client_entity_id_schema() -> Schema {
    zod::string().regex(&CLIENT_ENTITY_ID)
}

pub fn is_client_entity_id(id: &str) -> bool {
    CLIENT_ENTITY_ID.is_match(id)
}

/// `encryptedIcsImportEventSchema`: one client-encrypted event of an ICS file, a series override naming its series.
pub fn encrypted_ics_import_event_schema() -> Schema {
    let external_id = || zod::string().min(1).max(128);
    zod::object([
        ("id", client_entity_id_schema()),
        ("externalId", external_id()),
        ("seriesExternalId", external_id().optional()),
        ("occurrenceDate", zod::string().datetime().optional()),
        (
            "excludedDates",
            zod::array(zod::string().datetime())
                .max(1000)
                .default(Value::Array(Vec::new())),
        ),
        ("start", zod::string().datetime()),
        ("end", zod::string().datetime()),
        ("allDay", zod::boolean()),
        ("timezone", timezone_schema()),
        ("recurrence", zod::string().optional()),
        ("encryptedContent", event_content_schema().min(1)),
        ("blindIndexTokens", zod::array(zod::string()).optional()),
        (
            "encryptionKeyVersion",
            zod::number().int().min(1).max(zod::I32_MAX).optional(),
        ),
    ])
    .strict()
    .super_refine(|event, ctx| {
        let truthy = |key: &str| {
            event
                .get(key)
                .and_then(Value::as_str)
                .is_some_and(|text| !text.is_empty())
        };
        if truthy("seriesExternalId") != truthy("occurrenceDate") {
            ctx.add_issue("An override requires a series and occurrence date", &[]);
        }
        let instant = |key: &str| {
            event
                .get(key)
                .and_then(Value::as_str)
                .and_then(crate::instant::parse_js_date)
        };
        if let (Some(start), Some(end)) = (instant("start"), instant("end"))
            && end <= start
        {
            ctx.add_issue("End must follow start", &[]);
        }
        if let Some(rule) = event
            .get("recurrence")
            .and_then(Value::as_str)
            .filter(|rule| !rule.is_empty())
        {
            static RULE: LazyLock<Schema> = LazyLock::new(recurrence_rule_object_schema);
            let parsed = serde_json::from_str::<Value>(rule).ok();
            if parsed.is_none_or(|rule| RULE.parse(Some(&rule)).is_err()) {
                ctx.add_issue("Invalid recurrence rule", &[]);
            }
        }
    })
}

pub fn encrypted_ics_import_body_schema() -> Schema {
    zod::object([
        ("calendarId", zod::string().min(1)),
        ("skipExisting", zod::boolean().optional()),
        (
            "encryptedEvents",
            zod::array(encrypted_ics_import_event_schema())
                .min(1)
                .max(100),
        ),
    ])
    .strict()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_zones_validate_like_bun_intl() {
        for valid in [
            "Europe/Amsterdam",
            "europe/amsterdam",
            "UTC",
            "utc",
            "GMT",
            "EST",
            "US/Pacific",
            "Asia/Calcutta",
            "Etc/GMT+5",
            "+05:30",
            "+0530",
            "-08",
            "+23:59",
        ] {
            assert!(is_valid_timezone(valid), "{valid}");
        }
        for invalid in [
            "Mars/Base",
            "",
            " Europe/Amsterdam",
            "Z",
            "+24:00",
            "+05:30:00",
            "+5",
            "05:30",
            "Factory",
            "localtime",
            "posixrules",
            "Etc/Unknown",
        ] {
            assert!(!is_valid_timezone(invalid), "{invalid}");
        }
    }
}
