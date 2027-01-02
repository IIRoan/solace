//! Better Auth's session cookies and Solace's after-hook, which clears the step-up cookie.

use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};

use super::api::ApiError;
use super::cookies::{self, SESSION_LIFETIME_SECONDS};
use crate::state::AppState;

/// An endpoint's response and the cookies it sets, appended in order.
pub struct Reply {
    response: Response,
    cookies: Vec<String>,
}

impl Reply {
    pub fn new(response: Response, cookies: Vec<String>) -> Self {
        Self { response, cookies }
    }
}

impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        let mut response = self.response;
        append(&mut response, self.cookies);
        response
    }
}

/// better-call keeps the cookies set before an error, so session renewals go out with error replies too.
pub fn with_cookies(
    outcome: Result<impl IntoResponse, ApiError>,
    cookies: Vec<String>,
) -> Response {
    let response = outcome.map_or_else(IntoResponse::into_response, IntoResponse::into_response);
    Reply::new(response, cookies).into_response()
}

fn append(response: &mut Response, cookies: impl IntoIterator<Item = String>) {
    for cookie in cookies {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
}

/// `setSessionCookie`: the signed token for two weeks, or for the browser session with a `dont_remember` marker.
pub fn session_cookies(state: &AppState, token: &str, dont_remember: bool) -> Vec<String> {
    let settings = &state.cookies;
    let max_age = (!dont_remember).then_some(SESSION_LIFETIME_SECONDS);
    let mut set = vec![settings.signed(&settings.session_token(), token, max_age)];
    if dont_remember {
        set.push(settings.signed(&settings.name("dont_remember"), "true", None));
    }
    set
}

/// Whether the request carries a genuine `dont_remember` marker, which keeps re-issued cookies session-only.
pub fn dont_remember(state: &AppState, request: &HeaderMap) -> bool {
    let request_cookies = cookies::parse_cookies(request);
    cookies::cookie(&request_cookies, &state.cookies.name("dont_remember"))
        .and_then(|signed| state.cookies.verify_signed(signed))
        .is_some()
}

/// `deleteSessionCookie`: the token, the cookie cache and its chunks the request still carries, and `dont_remember`.
pub fn expired_session_cookies(state: &AppState, request: &HeaderMap) -> Vec<String> {
    let settings = &state.cookies;
    let data = settings.name("session_data");
    let mut set = vec![
        settings.expired(&settings.session_token()),
        settings.expired(&data),
    ];
    for (name, _) in cookies::parse_cookies(request) {
        if name.starts_with(&format!("{data}.")) {
            set.push(settings.expired(&name));
        }
    }
    set.push(settings.expired(&settings.name("dont_remember")));
    set
}

/// After sign-in, sign-up, sign-out and password changes, success or not: clear the step-up cookie.
pub fn after_sign_in_or_out(state: &AppState, mut response: Response) -> Response {
    append(&mut response, [state.cookies.step_up_cleared()]);
    response
}
