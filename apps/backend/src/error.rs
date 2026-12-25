//! `AppError`, rendered as the `lib/errors.ts` envelope with the request id, logged and reported like the TypeScript handler.

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use solace_api_types::{ErrorCode, ErrorDetails, ErrorResponse};
use thiserror::Error;

use crate::http::request_context;
use crate::instant;
use crate::telemetry;

const GENERIC_SERVER_ERROR: &str = "An unexpected error occurred. If this keeps happening, contact support and include the request id.";

#[derive(Debug, Error)]
pub enum AppError {
    /// The auth guard's 401: no request id, not logged.
    #[error("Unauthorized access")]
    Unauthenticated,
    /// The auth guard's 403 for an account with a passkey this session has not used.
    #[error("Passkey verification required.")]
    StepUpRequired,
    /// A schema rejection (`details.issues`) or a service check (`details.field`, or none).
    #[error("{message}")]
    Validation {
        message: String,
        details: Option<ErrorDetails>,
    },
    /// Two reminders of one event with the same type and time.
    #[error("Duplicate notification configurations are not allowed")]
    DuplicateReminders,
    #[error("Invalid request format")]
    Parse,
    #[error("{0}")]
    NotFound(String),
    /// An event that is gone or belongs to someone else, which clients answer by dropping their copy.
    #[error("Event not found or access denied")]
    EventNotFound,
    /// The caller's account is already deleted, on which clients clear its keys.
    #[error("User account not found")]
    AccountNotFound,
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Conflict(String),
    #[error("This account has the most masked addresses it can have.")]
    MaskedAddressLimit,
    #[error("{message}")]
    RateLimited { message: String, retry_after: u64 },
    #[error("{message}")]
    Upstream { status: StatusCode, message: String },
    /// The database is unreachable or switching primaries; clients retry and tell the user.
    #[error("Solace is briefly unavailable. Try again in a moment.")]
    Unavailable,
    /// Anything unexpected; the client only sees the generic 500.
    #[error("{0}")]
    Internal(String),
    /// A failure inside work the server finishes by itself: the client hears that, the log the cause.
    #[error("{source}")]
    Unfinished {
        message: &'static str,
        source: Box<AppError>,
    },
}

impl AppError {
    pub fn validation(message: impl Into<String>) -> Self {
        Self::Validation {
            message: message.into(),
            details: None,
        }
    }

    pub fn field(message: impl Into<String>, field: &str) -> Self {
        Self::Validation {
            message: message.into(),
            details: Some(ErrorDetails {
                field: Some(field.to_owned()),
                issues: None,
            }),
        }
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        Self::Internal(error.to_string())
    }

    /// What the envelope tells clients to branch on, and what the failure is logged as.
    pub fn code(&self) -> ErrorCode {
        match self {
            Self::Validation { .. } => ErrorCode::Validation,
            Self::DuplicateReminders => ErrorCode::DuplicateReminders,
            Self::Unauthenticated => ErrorCode::Unauthorized,
            Self::StepUpRequired => ErrorCode::PasskeyStepUpRequired,
            Self::Parse => ErrorCode::Parse,
            Self::NotFound(_) => ErrorCode::NotFound,
            Self::EventNotFound => ErrorCode::EventNotFound,
            Self::AccountNotFound => ErrorCode::AccountNotFound,
            Self::Forbidden(_) => ErrorCode::Forbidden,
            Self::Conflict(_) => ErrorCode::Conflict,
            Self::MaskedAddressLimit => ErrorCode::MaskedAddressLimit,
            Self::RateLimited { .. } => ErrorCode::RateLimited,
            Self::Upstream { .. } => ErrorCode::UpstreamService,
            Self::Unavailable => ErrorCode::ServiceUnavailable,
            Self::Internal(_) => ErrorCode::Internal,
            Self::Unfinished { source, .. } => source.code(),
        }
    }

    fn status_and_label(&self) -> (StatusCode, &'static str) {
        match self {
            Self::Validation { .. } | Self::DuplicateReminders => {
                (StatusCode::BAD_REQUEST, "Validation Error")
            }
            Self::Unauthenticated => (StatusCode::UNAUTHORIZED, "Unauthorized"),
            Self::StepUpRequired => (StatusCode::FORBIDDEN, "Forbidden"),
            Self::Parse => (StatusCode::BAD_REQUEST, "Parse Error"),
            Self::NotFound(_) | Self::EventNotFound | Self::AccountNotFound => {
                (StatusCode::NOT_FOUND, "Not Found")
            }
            Self::Forbidden(_) => (StatusCode::FORBIDDEN, "Forbidden"),
            Self::Conflict(_) | Self::MaskedAddressLimit => (StatusCode::CONFLICT, "Conflict"),
            Self::RateLimited { .. } => (StatusCode::TOO_MANY_REQUESTS, "Too Many Requests"),
            Self::Upstream { status, .. } => (*status, "Upstream Service Error"),
            Self::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "Service Unavailable"),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error"),
            Self::Unfinished { source, .. } => source.status_and_label(),
        }
    }

    fn retry_after(&self) -> Option<u64> {
        match self {
            Self::RateLimited { retry_after, .. } => Some(*retry_after),
            Self::Unavailable => Some(UNAVAILABLE_RETRY_AFTER),
            Self::Unfinished { source, .. } => source.retry_after(),
            _ => None,
        }
    }

    /// The message the envelope shows, which hides internal errors.
    pub fn client_message(&self) -> String {
        match self {
            Self::Internal(_) => GENERIC_SERVER_ERROR.into(),
            Self::Unfinished { message, .. } => (*message).into(),
            other => other.to_string(),
        }
    }

    fn details(&self) -> Option<ErrorDetails> {
        match self {
            Self::Validation { details, .. } => details.clone(),
            _ => None,
        }
    }
}

impl From<sea_orm::DbErr> for AppError {
    fn from(error: sea_orm::DbErr) -> Self {
        // The TypeScript handler turned Prisma's unique violations into this 409.
        match error.sql_err() {
            Some(sea_orm::SqlErr::UniqueConstraintViolation(_)) => {
                return Self::Conflict("Resource already exists".into());
            }
            // The calendar or category a write names went after its check. Not a 409, which clients read as an earlier try that was stored.
            Some(sea_orm::SqlErr::ForeignKeyConstraintViolation(_)) => {
                tracing::warn!(error = %telemetry::redact_pii(&error.to_string()), "A write named a row that is gone");
                return Self::validation(
                    "Something this belongs to was just deleted. Reload and try again.",
                );
            }
            _ => {}
        }
        if database_unavailable(&error) {
            tracing::warn!(error = %telemetry::redact_pii(&error.to_string()), "Database unavailable");
            return Self::Unavailable;
        }
        Self::internal(error)
    }
}

/// Seconds a client waits before retrying a 503; a primary switchover takes about a minute.
const UNAVAILABLE_RETRY_AFTER: u64 = 5;

/// Lost connections, an exhausted pool, and a server shutting down, starting up or demoted to a read-only standby.
pub fn database_unavailable(error: &sea_orm::DbErr) -> bool {
    use sea_orm::sqlx::Error;
    use sea_orm::{DbErr, RuntimeErr};
    match error {
        DbErr::ConnectionAcquire(_) | DbErr::Conn(_) => true,
        DbErr::Exec(RuntimeErr::SqlxError(error)) | DbErr::Query(RuntimeErr::SqlxError(error)) => {
            match error.as_ref() {
                Error::Io(_)
                | Error::Tls(_)
                | Error::PoolTimedOut
                | Error::PoolClosed
                | Error::WorkerCrashed => true,
                Error::Database(error) => error.code().is_some_and(|code| {
                    code.starts_with("08")
                        || matches!(code.as_ref(), "57P01" | "57P02" | "57P03" | "25006")
                }),
                _ => false,
            }
        }
        _ => false,
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, label) = self.status_and_label();
        if matches!(self, Self::Unauthenticated | Self::StepUpRequired) {
            return plain_error(status, label, self.code(), &self.to_string());
        }
        let context = request_context::current();
        let request_id = context.as_ref().map(|c| c.id.clone()).unwrap_or_default();
        log_failure(&self, status, context.as_ref());
        let body = ErrorResponse {
            error: label.into(),
            code: self.code(),
            message: self.client_message(),
            status_code: status.as_u16(),
            details: self.details(),
            request_id: Some(request_id.clone()),
            timestamp: instant::iso(instant::now()),
        };
        let mut response = (status, Json(body)).into_response();
        if let Ok(value) = HeaderValue::from_str(&request_id) {
            response.headers_mut().insert("x-request-id", value);
        }
        if let Some(retry_after) = self.retry_after() {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(retry_after));
        }
        response
    }
}

fn log_failure(
    error: &AppError,
    status: StatusCode,
    context: Option<&request_context::RequestContext>,
) {
    let (request_id, method, url) = context
        .map(|c| (c.id.as_str(), c.method.as_str(), c.sanitized_url()))
        .unwrap_or_default();
    let message = telemetry::redact_pii(&error.to_string());
    if status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS {
        tracing::error!(
            request_id,
            code = error.code().as_str(),
            method,
            url,
            message,
            "Request failed"
        );
    } else {
        tracing::warn!(
            request_id,
            code = error.code().as_str(),
            method,
            url,
            message,
            "Request failed"
        );
    }
}

/// A plain answer without the envelope's request id, as the auth guard and a few routes send it.
pub fn plain_error(status: StatusCode, label: &str, code: ErrorCode, message: &str) -> Response {
    let body = ErrorResponse {
        error: label.into(),
        code,
        message: message.into(),
        status_code: status.as_u16(),
        details: None,
        request_id: None,
        timestamp: instant::iso(instant::now()),
    };
    (status, Json(body)).into_response()
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    async fn render(error: AppError) -> (StatusCode, Option<String>, Option<String>, Value) {
        let response = request_context::scoped("req-1", async { error.into_response() }).await;
        let status = response.status();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        let (request_id, retry_after) = (header("x-request-id"), header("retry-after"));
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (
            status,
            request_id,
            retry_after,
            serde_json::from_slice(&bytes).unwrap(),
        )
    }

    #[tokio::test]
    async fn unexpected_errors_are_a_generic_500_with_the_request_id() {
        let (status, header, _, body) = render(AppError::internal("password=hunter2 at db")).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(header.as_deref(), Some("req-1"));
        assert_eq!(body["error"], json!("Internal Server Error"));
        assert_eq!(body["code"], json!("INTERNAL"));
        assert_eq!(body["message"], json!(GENERIC_SERVER_ERROR));
        assert_eq!(body["requestId"], json!("req-1"));
        assert!(body["timestamp"].as_str().is_some_and(|t| t.ends_with('Z')));
        assert!(!body.to_string().contains("hunter2"));
    }

    #[tokio::test]
    async fn database_failures_are_generic_500s() {
        let error = sea_orm::DbErr::Custom("relation \"user\" does not exist".into());
        let (status, _, _, body) = render(AppError::from(error)).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["message"], json!(GENERIC_SERVER_ERROR));
        assert!(!body.to_string().contains("relation"));
    }

    #[tokio::test]
    async fn lost_database_connections_are_retryable_503s() {
        use sea_orm::{ConnAcquireErr, DbErr, RuntimeErr, sqlx};
        let reset = DbErr::Query(RuntimeErr::SqlxError(std::sync::Arc::new(sqlx::Error::Io(
            std::io::Error::other("connection reset"),
        ))));
        for error in [DbErr::ConnectionAcquire(ConnAcquireErr::Timeout), reset] {
            let (status, _, retry_after, body) = render(AppError::from(error)).await;
            assert_eq!((status.as_u16(), retry_after.as_deref()), (503, Some("5")));
            assert_eq!(body["error"], json!("Service Unavailable"));
            assert_eq!(body["code"], json!("SERVICE_UNAVAILABLE"));
            assert!(!body.to_string().contains("reset"));
        }
    }

    #[tokio::test]
    async fn domain_errors_map_to_their_envelopes() {
        let cases = [
            (
                AppError::field("Bad input", "name"),
                400,
                "Validation Error",
                "Bad input",
                "VALIDATION",
            ),
            (
                AppError::NotFound("Missing thing".into()),
                404,
                "Not Found",
                "Missing thing",
                "NOT_FOUND",
            ),
            (
                AppError::Forbidden("Access forbidden".into()),
                403,
                "Forbidden",
                "Access forbidden",
                "FORBIDDEN",
            ),
            (
                AppError::Conflict("Resource already exists".into()),
                409,
                "Conflict",
                "Resource already exists",
                "CONFLICT",
            ),
            (
                AppError::Parse,
                400,
                "Parse Error",
                "Invalid request format",
                "PARSE",
            ),
            (
                AppError::EventNotFound,
                404,
                "Not Found",
                "Event not found or access denied",
                "EVENT_NOT_FOUND",
            ),
            (
                AppError::AccountNotFound,
                404,
                "Not Found",
                "User account not found",
                "ACCOUNT_NOT_FOUND",
            ),
            (
                AppError::DuplicateReminders,
                400,
                "Validation Error",
                "Duplicate notification configurations are not allowed",
                "DUPLICATE_REMINDERS",
            ),
            (
                AppError::MaskedAddressLimit,
                409,
                "Conflict",
                "This account has the most masked addresses it can have.",
                "MASKED_ADDRESS_LIMIT",
            ),
        ];
        for (error, status, label, message, code) in cases {
            let (actual, header, _, body) = render(error).await;
            assert_eq!(actual.as_u16(), status, "{body}");
            assert_eq!(
                (&body["error"], &body["message"], &body["code"]),
                (&json!(label), &json!(message), &json!(code))
            );
            assert_eq!(body["statusCode"], json!(status));
            assert_eq!(header.as_deref(), Some("req-1"));
        }
        let (_, _, _, body) = render(AppError::field("Bad input", "name")).await;
        assert_eq!(body["details"], json!({"field": "name"}));
        let (status, header, _, body) = render(AppError::Unauthenticated).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(body["code"], json!("UNAUTHORIZED"));
        assert!(
            header.is_none() && body.get("requestId").is_none(),
            "the guard's 401 has no request id"
        );
        let (status, _, _, body) = render(AppError::StepUpRequired).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["code"], json!("PASSKEY_STEP_UP_REQUIRED"));
        assert!(body.get("details").is_none(), "{body}");
        let (status, _, retry_after, _) = render(AppError::RateLimited {
            message: "Slow down".into(),
            retry_after: 30,
        })
        .await;
        assert_eq!((status.as_u16(), retry_after.as_deref()), (429, Some("30")));
    }

    #[tokio::test]
    async fn validation_errors_without_issues_have_no_details() {
        let (_, _, _, body) = render(AppError::validation("Bad input")).await;
        assert_eq!(body["error"], json!("Validation Error"));
        assert!(body.get("details").is_none(), "{body}");
    }
}
