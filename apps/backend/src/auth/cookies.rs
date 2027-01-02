//! Better Auth's cookies byte for byte: names, `token.HMAC` signing, attributes, and the step-up cookie from `passkey-step-up.ts`.

use axum::http::{HeaderMap, header};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use hmac::{KeyInit, Mac};
use serde::{Deserialize, Serialize};

use crate::config::{Config, SameSite};

type HmacSha256 = hmac::Hmac<sha2::Sha256>;

pub const SESSION_LIFETIME_SECONDS: i64 = 14 * 24 * 60 * 60;
pub const SESSION_UPDATE_AGE_SECONDS: i64 = 24 * 60 * 60;
pub const STEP_UP_COOKIE: &str = "solace-passkey-step-up";
/// The mail host's own cookie for the Stalwart UI's outer gate; it opens nothing else.
pub const MAIL_ADMIN_COOKIE: &str = "__Host-solace-mail-admin";
const MAIL_ADMIN_SECONDS: i64 = 60 * 60;
/// Keeps every other value signed with this key from passing as an admin grant.
const MAIL_ADMIN_PURPOSE: &str = "mail-admin:";

/// The cookie settings `lib/auth.ts` gives Better Auth and `passkey-step-up.ts` uses.
#[derive(Debug, Clone)]
pub struct CookieSettings {
    secret: String,
    prefix: String,
    step_up_name: String,
    secure: bool,
    same_site: SameSite,
    /// The root domain production cookies were scoped to before they became host-only.
    former_domain: Option<String>,
    is_production: bool,
}

impl CookieSettings {
    pub fn new(config: &Config) -> Self {
        let former_domain = url::Url::parse(&config.backend_url)
            .ok()
            .filter(|_| config.is_production)
            .and_then(|url| {
                let host = url.host_str()?;
                registrable_domain(host).filter(|root| root != host)
            });
        Self {
            secret: config.auth_secret.clone(),
            prefix: match (config.is_production, config.auth_cookie_prefix.as_deref()) {
                (true, base) => format!("__Secure-{}", base.unwrap_or("better-auth")),
                (false, base) => base.unwrap_or("better-auth").to_owned(),
            },
            step_up_name: config.auth_cookie_prefix.as_ref().map_or_else(
                || STEP_UP_COOKIE.to_owned(),
                |base| format!("{base}-passkey-step-up"),
            ),
            secure: config.is_production || config.cookie_same_site == SameSite::None,
            same_site: config.cookie_same_site,
            former_domain,
            is_production: config.is_production,
        }
    }

    pub fn name(&self, suffix: &str) -> String {
        format!("{}.{suffix}", self.prefix)
    }

    pub fn step_up_name(&self) -> &str {
        &self.step_up_name
    }

    pub fn session_token(&self) -> String {
        self.name("session_token")
    }

    /// A signed Better Auth cookie: `name=encodeURIComponent(value.signature)` and the shared attributes.
    pub fn signed(&self, name: &str, value: &str, max_age: Option<i64>) -> String {
        self.better_auth_cookie(name, &self.signed_value(value), max_age)
    }

    fn signed_value(&self, value: &str) -> String {
        let signature = STANDARD.encode(self.hmac(value.as_bytes()));
        encode_uri_component(&format!("{value}.{signature}"))
    }

    /// Better Auth's deletion: the same attributes with an empty value and `Max-Age=0`.
    pub fn expired(&self, name: &str) -> String {
        self.better_auth_cookie(name, "", Some(0))
    }

    /// No `Domain`, so browsers send the cookie to the API host alone and never to another subdomain.
    fn better_auth_cookie(&self, name: &str, value: &str, max_age: Option<i64>) -> String {
        let mut cookie = format!("{name}={value}");
        if let Some(max_age) = max_age {
            cookie.push_str(&format!("; Max-Age={max_age}"));
        }
        cookie.push_str("; Path=/; HttpOnly");
        if self.secure {
            cookie.push_str("; Secure");
        }
        cookie.push_str(&format!("; SameSite={}", self.same_site.better_auth()));
        cookie
    }

    fn hmac(&self, data: &[u8]) -> Vec<u8> {
        let mut mac = <HmacSha256 as KeyInit>::new_from_slice(self.secret.as_bytes())
            .unwrap_or_else(|_| unreachable!("HMAC accepts keys of any length"));
        mac.update(data);
        mac.finalize().into_bytes().to_vec()
    }

    /// `getSignedCookie`: `value.signature` with a 44-character standard base64 signature.
    pub fn verify_signed(&self, signed: &str) -> Option<String> {
        let dot = signed.rfind('.')?;
        let (value, signature) = (&signed[..dot], &signed[dot + 1..]);
        if value.is_empty() || signature.len() != 44 || !signature.ends_with('=') {
            return None;
        }
        let signature = STANDARD.decode(signature).ok()?;
        let mut mac = <HmacSha256 as KeyInit>::new_from_slice(self.secret.as_bytes()).ok()?;
        mac.update(value.as_bytes());
        mac.verify_slice(&signature).ok()?;
        Some(value.to_owned())
    }

    /// The step-up cookie binding a passkey verification to one user and session for two weeks.
    pub fn step_up(&self, user_id: &str, session_id: &str, now_seconds: i64) -> String {
        let payload = StepUpPayload {
            u: user_id.to_owned(),
            s: session_id.to_owned(),
            e: now_seconds + SESSION_LIFETIME_SECONDS,
        };
        let encoded = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap_or_default());
        let value = format!(
            "{encoded}.{}",
            URL_SAFE_NO_PAD.encode(self.hmac(encoded.as_bytes()))
        );
        self.step_up_cookie(&encode_uri_component(&value), SESSION_LIFETIME_SECONDS)
    }

    pub fn step_up_cleared(&self) -> String {
        self.step_up_cookie("", 0)
    }

    fn step_up_cookie(&self, value: &str, max_age: i64) -> String {
        let mut cookie = format!(
            "{}={value}; Path=/; Max-Age={max_age}; SameSite={}; HttpOnly",
            self.step_up_name,
            self.same_site.lowercase()
        );
        if self.is_production {
            cookie.push_str("; Secure");
        }
        cookie
    }

    /// Expires the root-domain copy an older sign-in left of the session or step-up cookie in `set_cookie`.
    pub fn former_copy_cleared(&self, set_cookie: &str) -> Option<String> {
        let domain = self.former_domain.as_deref()?;
        let (name, _) = set_cookie.split_once('=')?;
        let ours = name == self.step_up_name
            || name
                .strip_prefix(&self.prefix)
                .is_some_and(|rest| rest.starts_with('.'));
        ours.then(|| format!("{name}=; Max-Age=0; Domain={domain}; Path=/; HttpOnly; Secure"))
    }

    /// The cookie the mail gateway stores on its own host once a hand-off was used.
    pub fn mail_admin(&self, grant: &str, now_seconds: i64) -> String {
        let expires = now_seconds + MAIL_ADMIN_SECONDS;
        let value = self.signed_value(&format!("{MAIL_ADMIN_PURPOSE}{grant}:{expires}"));
        format!(
            "{MAIL_ADMIN_COOKIE}={value}; Max-Age={MAIL_ADMIN_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax"
        )
    }

    /// The grant in a genuine, unexpired admin cookie.
    pub fn verified_mail_admin(&self, raw: &str, now_seconds: i64) -> Option<String> {
        let value = self.verify_signed(raw)?;
        let (grant, expires) = value.strip_prefix(MAIL_ADMIN_PURPOSE)?.rsplit_once(':')?;
        (expires.parse::<i64>().ok()? > now_seconds).then(|| grant.to_owned())
    }

    /// The step-up payload when the cookie is genuine, unexpired, and bound to this user and session.
    pub fn verified_step_up(
        &self,
        raw: &str,
        user_id: &str,
        session_id: &str,
        now_seconds: i64,
    ) -> Option<StepUpPayload> {
        let separator = raw.rfind('.').filter(|i| *i > 0)?;
        let (encoded, signature) = (&raw[..separator], &raw[separator + 1..]);
        let expected = URL_SAFE_NO_PAD.encode(self.hmac(encoded.as_bytes()));
        if !bool::from(subtle::ConstantTimeEq::ct_eq(
            signature.as_bytes(),
            expected.as_bytes(),
        )) {
            return None;
        }
        let payload: StepUpPayload =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()?;
        (payload.e > now_seconds && payload.u == user_id && payload.s == session_id)
            .then_some(payload)
    }
}

#[derive(Serialize, Deserialize)]
pub struct StepUpPayload {
    pub u: String,
    pub s: String,
    pub e: i64,
}

/// The last two labels (`api.solace.onl` → `solace.onl`), or none for `localhost` and bare hosts.
fn registrable_domain(host: &str) -> Option<String> {
    if host == "localhost" {
        return None;
    }
    let labels: Vec<&str> = host.split('.').collect();
    (labels.len() >= 2).then(|| labels[labels.len() - 2..].join("."))
}

/// better-call's `parseCookies`: the first occurrence wins, quotes are stripped, values percent-decoded when valid.
pub fn parse_cookies(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut cookies: Vec<(String, String)> = Vec::new();
    for raw in headers.get_all(header::COOKIE) {
        let Ok(raw) = raw.to_str() else { continue };
        for part in raw.split(';') {
            let Some((name, value)) = part.split_once('=') else {
                continue;
            };
            let name = name.trim();
            if name.is_empty() || cookies.iter().any(|(existing, _)| existing == name) {
                continue;
            }
            let mut value = value.trim();
            if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
                value = &value[1..value.len() - 1];
            }
            let decoded = percent_encoding::percent_decode_str(value)
                .decode_utf8()
                .map_or_else(|_| value.to_owned(), |v| v.into_owned());
            cookies.push((name.to_owned(), decoded));
        }
    }
    cookies
}

pub fn cookie<'a>(cookies: &'a [(String, String)], name: &str) -> Option<&'a str> {
    cookies
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.as_str())
}

/// JavaScript's `encodeURIComponent`.
pub fn encode_uri_component(value: &str) -> String {
    const SET: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    percent_encoding::utf8_percent_encode(value, SET).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(production: bool) -> CookieSettings {
        let mut config = Config::for_tests(&[]);
        config.is_production = production;
        config.backend_url = if production {
            "https://api.solace.test".into()
        } else {
            "http://localhost:4101".into()
        };
        CookieSettings::new(&config)
    }

    #[test]
    fn a_cookie_prefix_renames_every_cookie_production_shares() {
        let default = settings(true);
        assert_eq!(
            default.session_token(),
            "__Secure-better-auth.session_token"
        );
        assert!(
            default
                .step_up_cleared()
                .starts_with("solace-passkey-step-up=;")
        );

        let mut config = Config::for_tests(&[("AUTH_COOKIE_PREFIX", "solace-test")]);
        config.is_production = true;
        config.backend_url = "https://api.solace.test".into();
        let renamed = CookieSettings::new(&config);
        assert_eq!(
            renamed.session_token(),
            "__Secure-solace-test.session_token"
        );
        let cleared = renamed.step_up_cleared();
        assert!(
            cleared.starts_with("solace-test-passkey-step-up=;"),
            "{cleared}"
        );
    }

    #[test]
    fn session_cookies_carry_better_auths_attributes() {
        let dev = settings(false);
        let cookie = dev.signed(
            "better-auth.session_token",
            "abc",
            Some(SESSION_LIFETIME_SECONDS),
        );
        assert!(cookie.starts_with("better-auth.session_token=abc."));
        assert!(
            cookie.ends_with("; Max-Age=1209600; Path=/; HttpOnly; SameSite=Lax"),
            "{cookie}"
        );
        let production = settings(true);
        assert_eq!(
            production.expired(&production.name("session_data")),
            "__Secure-better-auth.session_data=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax"
        );
        assert_eq!(
            production.step_up_cleared(),
            "solace-passkey-step-up=; Path=/; Max-Age=0; SameSite=lax; HttpOnly; Secure"
        );
        assert_eq!(
            dev.step_up_cleared(),
            "solace-passkey-step-up=; Path=/; Max-Age=0; SameSite=lax; HttpOnly"
        );
    }

    #[test]
    fn only_solace_cookies_in_production_clear_their_former_root_domain_copy() {
        let production = settings(true);
        let token = production.signed(&production.session_token(), "abc", None);
        assert_eq!(
            production.former_copy_cleared(&token).as_deref(),
            Some(
                "__Secure-better-auth.session_token=; Max-Age=0; Domain=solace.test; Path=/; HttpOnly; Secure"
            )
        );
        assert!(
            production
                .former_copy_cleared(&production.step_up_cleared())
                .is_some_and(|cleared| cleared.starts_with("solace-passkey-step-up=; Max-Age=0;"))
        );
        assert_eq!(production.former_copy_cleared("other=1; Path=/"), None);
        assert_eq!(
            production.former_copy_cleared(&production.mail_admin("s1:1", 0)),
            None
        );
        let dev = settings(false);
        assert_eq!(dev.former_copy_cleared(&dev.step_up_cleared()), None);
    }

    #[test]
    fn admin_grants_expire_and_accept_no_other_signed_value() {
        let settings = settings(true);
        let value = |cookie: String| {
            let encoded = cookie
                .split(';')
                .next()
                .and_then(|pair| pair.split_once('='))
                .map(|(_, value)| value.to_owned())
                .unwrap();
            percent_encoding::percent_decode_str(&encoded)
                .decode_utf8()
                .unwrap()
                .into_owned()
        };
        let cookie = settings.mail_admin("s1:1", 1_000);
        assert!(cookie.starts_with("__Host-solace-mail-admin="), "{cookie}");
        assert!(
            cookie.ends_with("; Max-Age=3600; Path=/; HttpOnly; Secure; SameSite=Lax"),
            "{cookie}"
        );
        let raw = value(cookie);
        assert_eq!(
            settings.verified_mail_admin(&raw, 1_000).as_deref(),
            Some("s1:1")
        );
        assert_eq!(settings.verified_mail_admin(&raw, 1_000 + 3_600), None);
        assert_eq!(
            settings.verified_mail_admin(&raw.replace("s1", "s2"), 1_000),
            None
        );
        let session = value(settings.signed(&settings.session_token(), "s1:1:9999", None));
        assert_eq!(settings.verified_mail_admin(&session, 1_000), None);
    }

    #[test]
    fn signed_values_round_trip_and_reject_tampering() {
        let settings = settings(false);
        let cookie = settings.signed("better-auth.session_token", "token123", None);
        let encoded = cookie
            .split(';')
            .next()
            .and_then(|c| c.split_once('='))
            .map(|(_, v)| v)
            .unwrap();
        let decoded = percent_encoding::percent_decode_str(encoded)
            .decode_utf8()
            .unwrap();
        assert_eq!(
            settings.verify_signed(&decoded).as_deref(),
            Some("token123")
        );
        assert_eq!(
            settings.verify_signed(&decoded.replace("token123", "token124")),
            None
        );
        assert_eq!(settings.verify_signed("garbage"), None);
    }

    #[test]
    fn step_up_cookies_bind_user_session_and_expiry() {
        let settings = settings(false);
        let cookie = settings.step_up("u1", "s1", 1_000);
        let value = cookie
            .split(';')
            .next()
            .and_then(|c| c.split_once('='))
            .map(|(_, v)| v)
            .unwrap();
        let raw = percent_encoding::percent_decode_str(value)
            .decode_utf8()
            .unwrap();
        assert!(settings.verified_step_up(&raw, "u1", "s1", 1_000).is_some());
        assert!(settings.verified_step_up(&raw, "u2", "s1", 1_000).is_none());
        assert!(settings.verified_step_up(&raw, "u1", "s2", 1_000).is_none());
        assert!(
            settings
                .verified_step_up(&raw, "u1", "s1", 1_000 + SESSION_LIFETIME_SECONDS)
                .is_none()
        );
        assert!(
            settings
                .verified_step_up(&format!("{raw}x"), "u1", "s1", 1_000)
                .is_none()
        );
    }

    #[test]
    fn cookie_headers_parse_like_better_call() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            "a=1; b=\"two\"; a=3; c=x%2By; d=%ZZ".parse().unwrap(),
        );
        let cookies = parse_cookies(&headers);
        assert_eq!(cookie(&cookies, "a"), Some("1"));
        assert_eq!(cookie(&cookies, "b"), Some("two"));
        assert_eq!(cookie(&cookies, "c"), Some("x+y"));
        assert_eq!(cookie(&cookies, "d"), Some("%ZZ"));
    }
}
