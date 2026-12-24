//! Types every domain uses: instants, the error envelope and opaque ids.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use utoipa::openapi::schema::{Object, ObjectBuilder, Type};

fn literal_bool(value: bool) -> Object {
    ObjectBuilder::new()
        .schema_type(Type::Boolean)
        .enum_values(Some([value]))
        .build()
}

/// Schema of a `bool` the API always sends as `true`, so TypeScript can narrow on it.
pub(crate) fn always_true() -> Object {
    literal_bool(true)
}

/// Schema of a `bool` the API always sends as `false`, so TypeScript can narrow on it.
pub(crate) fn always_false() -> Object {
    literal_bool(false)
}

/// A UTC instant as JavaScript's `toISOString()` writes it: three fractional digits and `Z`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, ToSchema)]
#[serde(transparent)]
#[schema(value_type = String, format = DateTime)]
pub struct Timestamp(pub String);

crate::text_enums!(
    /// Whether a row's readable columns hold placeholders for ciphertext.
    EncryptionState { Plaintext = "plaintext", Encrypted = "encrypted" }
    /// What went wrong, for clients to branch on; `message` is only for people.
    ErrorCode {
        /// The request does not fit its schema (`details.issues`) or a rule (`details.field`, or only the message).
        Validation = "VALIDATION",
        Parse = "PARSE",
        Unauthorized = "UNAUTHORIZED",
        PasskeyStepUpRequired = "PASSKEY_STEP_UP_REQUIRED",
        Forbidden = "FORBIDDEN",
        NotFound = "NOT_FOUND",
        EventNotFound = "EVENT_NOT_FOUND",
        AccountNotFound = "ACCOUNT_NOT_FOUND",
        DuplicateReminders = "DUPLICATE_REMINDERS",
        Conflict = "CONFLICT",
        MaskedAddressLimit = "MASKED_ADDRESS_LIMIT",
        RateLimited = "RATE_LIMITED",
        UpstreamService = "UPSTREAM_SERVICE",
        ServiceUnavailable = "SERVICE_UNAVAILABLE",
        Internal = "INTERNAL",
    }
    OperationWarningCode { EmailDeliveryFailed = "email_delivery_failed", ReminderScheduleFailed = "reminder_schedule_failed" }
);

/// A rejected request value: its dotted path and what is wrong with it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ErrorIssue {
    pub path: String,
    pub message: String,
}

/// Where a `VALIDATION` error lies: every schema issue, or the one field a service check refused.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ErrorDetails {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub issues: Option<Vec<ErrorIssue>>,
}

/// The envelope of every API error; `requestId` is absent on the auth guard's 401/403.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ErrorResponse {
    pub error: String,
    pub code: ErrorCode,
    pub message: String,
    pub status_code: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub details: Option<ErrorDetails>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub request_id: Option<String>,
    pub timestamp: Timestamp,
}

/// `{ success, message }`, the answer of most deletes and resets.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SuccessMessage {
    pub success: bool,
    pub message: String,
}

/// A non-fatal problem attached to a successful mutation, such as an invite mail that could not be delivered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct OperationWarning {
    pub code: OperationWarningCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub target: Option<String>,
}

/// Declares enums stored and sent as the same text; request validators read `VALUES`, so each list exists once.
#[macro_export]
macro_rules! text_enums {
    ($($(#[$meta:meta])* $name:ident { $($(#[$variant_meta:meta])* $variant:ident = $text:tt),+ $(,)? })+) => {$(
        // `tt`, because utoipa ignores a rename that arrives as a grouped `literal` and documents the variant name.
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize, utoipa::ToSchema)]
        pub enum $name {
            $($(#[$variant_meta])* #[serde(rename = $text)] $variant,)+
        }

        impl $name {
            pub const VALUES: &'static [&'static str] = &[$($text),+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $text,)+
                }
            }

            /// `None` for text no build has written, so a stored value needs a stated fallback.
            pub fn parse(text: &str) -> Option<Self> {
                match text {
                    $($text => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.as_str().to_owned()
            }
        }
    )+};
}

/// Declares opaque string ids that TypeScript still sees as `string`.
#[macro_export]
macro_rules! id_types {
    ($($(#[$meta:meta])* $name:ident),+ $(,)?) => {$(
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, serde::Serialize, serde::Deserialize, utoipa::ToSchema)]
        #[serde(transparent)]
        #[schema(value_type = String)]
        pub struct $name(pub String);

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(&self.0)
            }
        }

        impl From<String> for $name {
            fn from(value: String) -> Self {
                Self(value)
            }
        }
    )+};
}

id_types!(
    UserId,
    CalendarId,
    CategoryId,
    EventId,
    ListItemId,
    InviteId,
    SessionId,
    PasskeyId,
    SubscriptionId,
    PushDeviceId,
    NotificationId,
);

#[cfg(test)]
mod tests {
    use utoipa::PartialSchema;

    use super::{ErrorCode, OperationWarningCode};

    #[test]
    fn text_enums_document_the_text_they_send() {
        for (schema, values) in [
            (ErrorCode::schema(), ErrorCode::VALUES),
            (OperationWarningCode::schema(), OperationWarningCode::VALUES),
        ] {
            let schema = serde_json::to_value(schema).expect("a schema");
            assert_eq!(schema["enum"], serde_json::json!(values));
        }
        assert_eq!(
            serde_json::to_value(ErrorCode::EventNotFound).expect("a code"),
            ErrorCode::EventNotFound.as_str()
        );
    }
}
