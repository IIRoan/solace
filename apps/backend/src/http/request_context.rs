//! The request id (`x-request-id` when sane, else a UUID) and the method and URI, available to error rendering.

use axum::extract::Request;
use axum::http::{Method, Uri};
use axum::middleware::Next;
use axum::response::Response;

const MAX_REQUEST_ID_LENGTH: usize = 128;

#[derive(Clone)]
pub struct RequestContext {
    pub id: String,
    pub method: Method,
    uri: Uri,
}

impl RequestContext {
    pub fn sanitized_url(&self) -> String {
        crate::telemetry::sanitize_request_url(&self.uri.to_string())
    }
}

tokio::task_local! {
    static CONTEXT: RequestContext;
}

pub fn current() -> Option<RequestContext> {
    CONTEXT.try_with(Clone::clone).ok()
}

pub async fn middleware(request: Request, next: Next) -> Response {
    let id = request
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.len() <= MAX_REQUEST_ID_LENGTH)
        .map_or_else(|| uuid::Uuid::new_v4().to_string(), str::to_owned);
    let context = RequestContext {
        id,
        method: request.method().clone(),
        uri: request.uri().clone(),
    };
    CONTEXT.scope(context, next.run(request)).await
}

/// Runs `future` as if it served a request with this id, for tests of error rendering.
#[cfg(test)]
pub async fn scoped<F: std::future::Future>(id: &str, future: F) -> F::Output {
    let context = RequestContext {
        id: id.to_owned(),
        method: Method::GET,
        uri: Uri::from_static("/api/test"),
    };
    CONTEXT.scope(context, future).await
}
