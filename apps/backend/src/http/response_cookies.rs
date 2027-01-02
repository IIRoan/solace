//! Set-Cookie values collected while a request runs (session renewal, clears) and appended to whatever response it ends with.

use std::sync::{Arc, Mutex};

use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::Next;
use axum::response::Response;

use crate::auth::cookies::CookieSettings;
use crate::state::AppState;

#[derive(Clone, Default)]
pub struct ResponseCookies(Arc<Mutex<Vec<String>>>);

impl ResponseCookies {
    pub fn extend(&self, cookies: impl IntoIterator<Item = String>) {
        if let Ok(mut collected) = self.0.lock() {
            collected.extend(cookies);
        }
    }

    fn take(&self) -> Vec<String> {
        self.0
            .lock()
            .map(|mut c| std::mem::take(&mut *c))
            .unwrap_or_default()
    }
}

pub async fn middleware(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Response {
    let cookies = ResponseCookies::default();
    request.extensions_mut().insert(cookies.clone());
    // An Expo jar keys cookies by name and never had a root-domain copy, so a clear could only cost it the session.
    let is_expo = request
        .headers()
        .get("expo-origin")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| !value.trim().is_empty());
    let mut response = next.run(request).await;
    for cookie in cookies.take() {
        if let Ok(value) = HeaderValue::from_str(&cookie) {
            response.headers_mut().append(header::SET_COOKIE, value);
        }
    }
    if !is_expo {
        clear_former_copies(&state.cookies, response.headers_mut());
    }
    response
}

/// Puts each clear before the cookie it belongs to, so a jar that ignores domains still ends with the new value.
fn clear_former_copies(settings: &CookieSettings, headers: &mut HeaderMap) {
    let header::Entry::Occupied(entry) = headers.entry(header::SET_COOKIE) else {
        return;
    };
    let (_, set) = entry.remove_entry_mult();
    let set: Vec<HeaderValue> = set.collect();
    for cookie in set {
        let cleared = cookie
            .to_str()
            .ok()
            .and_then(|cookie| settings.former_copy_cleared(cookie))
            .and_then(|cleared| HeaderValue::from_str(&cleared).ok());
        if let Some(cleared) = cleared {
            headers.append(header::SET_COOKIE, cleared);
        }
        headers.append(header::SET_COOKIE, cookie);
    }
}
