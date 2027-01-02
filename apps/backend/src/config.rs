//! Typed configuration from the environment, parsed once at boot.

use p256::pkcs8::DecodePrivateKey;
use thiserror::Error;

use crate::integrations::stalwart::mailer::MailerConfig;

const DEFAULT_MOBILE_AUTH_CALLBACK_URL: &str = "solace://api/auth";
const AUTH_SECRET_MIN_LENGTH: usize = 32;
const DEV_AUTH_SECRET: &str = "default-dev-secret-change-in-production";

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error(
        "BETTER_AUTH_SECRET must be set to at least {AUTH_SECRET_MIN_LENGTH} characters in production."
    )]
    WeakAuthSecret,
    #[error("{0} must be set.")]
    Missing(&'static str),
    #[error("{0} is not a valid value.")]
    Invalid(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SameSite {
    Lax,
    Strict,
    None,
}

impl SameSite {
    /// Better Auth writes the attribute capitalized; the step-up cookie writes it as configured.
    pub fn better_auth(self) -> &'static str {
        match self {
            Self::Lax => "Lax",
            Self::Strict => "Strict",
            Self::None => "None",
        }
    }

    pub fn lowercase(self) -> &'static str {
        match self {
            Self::Lax => "lax",
            Self::Strict => "strict",
            Self::None => "none",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub port: u16,
    pub backend_url: String,
    pub frontend_url: String,
    /// `NEXT_PUBLIC_APP_URL`, trusted beside the frontend.
    pub app_url: Option<String>,
    pub is_production: bool,
    pub cookie_same_site: SameSite,
    /// `AUTH_COOKIE_PREFIX`: a test environment on a production subdomain renames its cookies so they never overwrite or clear production's.
    pub auth_cookie_prefix: Option<String>,
    pub mobile_auth_callback_url: String,
    pub trusted_origins: Vec<String>,
    pub passkey_origin: String,
    pub auth_secret: String,
    pub database_url: String,
    pub database_pool_size: u32,
    pub stalwart_base_url: String,
    pub stalwart_default_domain: String,
    /// Scoped to Stalwart's registry (`solace-provisioner`); it must never read mailbox data.
    pub stalwart_provision_token: String,
    /// `noreplyEmail`: the address app mail comes from, known even without mailer credentials.
    pub noreply_email: String,
    /// The noreply identity app mail is sent as; mail is disabled without its credentials.
    pub mailer: Option<MailerConfig>,
    /// Verifies Stalwart's signed webhooks; the webhook answers 503 without it.
    pub stalwart_webhook_secret: Option<String>,
    /// The key Stalwart's private gateway requires (`.zeabur/solace-mail/gateway/`, `apps/stalwart/backend-gate.cfg` in tests).
    pub stalwart_gate_key: Option<String>,
    pub stalwart_admin_user_ids: Vec<String>,
    pub stalwart_admin_gate_key: Option<String>,
    /// The mail gateway's `/admin/` entry, where the API sends an operator with a one-time hand-off.
    pub stalwart_admin_url: Option<String>,
    /// `main.ts` polled every linked mailbox only outside Vercel, so production never did; it stays off unless set, since it widens server-side invite ingestion.
    pub mail_receipt_polling: bool,
    /// Background mail metadata reporting and staged-mailbox cleanup belong to production API replicas.
    pub mail_maintenance_enabled: bool,
    /// Base64 HMAC key for the per-user Stalwart bridge passwords; mail tokens fail without it.
    pub mail_bridge_hmac_key: Option<String>,
    /// Twitch app credentials for IGDB; Lists finds games only on Steam without them.
    pub igdb: Option<IgdbConfig>,
    /// The application token BoardGameGeek issued for its XML API; Lists finds no board games without it.
    pub bgg_api_token: Option<String>,
    /// A Maps ID key from the Apple Developer account; Lists places are typed by hand without it.
    pub apple_maps: Option<AppleMapsConfig>,
}

#[derive(Debug, Clone)]
pub struct IgdbConfig {
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone)]
pub struct AppleMapsConfig {
    pub team_id: String,
    pub key_id: String,
    /// The `.p8` key as PKCS#8 PEM, checked when the config is read.
    pub private_key: String,
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads variables through `lookup`, so tests build a config without touching the process environment.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let var = |name: &str| lookup(name).filter(|value| !value.is_empty());
        let is_production = var("NODE_ENV").as_deref() == Some("production");
        let backend_url = var("BACKEND_URL").ok_or(ConfigError::Missing("BACKEND_URL"))?;
        let frontend_url = var("FRONTEND_URL")
            .or_else(|| var("NEXT_PUBLIC_APP_URL"))
            .ok_or(ConfigError::Missing("FRONTEND_URL"))?;
        let app_url = var("NEXT_PUBLIC_APP_URL");
        let port = match var("PORT") {
            Some(port) => port.parse().map_err(|_| ConfigError::Invalid("PORT"))?,
            None => 4001,
        };
        let cookie_same_site = match var("AUTH_COOKIE_SAME_SITE").as_deref() {
            Some("strict") => SameSite::Strict,
            Some("none") => SameSite::None,
            _ => SameSite::Lax,
        };
        let noreply_email = noreply_email(&var)?;
        let stalwart_base_url =
            var("STALWART_BASE_URL").ok_or(ConfigError::Missing("STALWART_BASE_URL"))?;
        let passkey_origin = var("PASSKEY_ORIGIN")
            .or_else(|| app_url.clone())
            .unwrap_or_else(|| frontend_url.clone());
        Ok(Self {
            port,
            frontend_url,
            app_url,
            is_production,
            cookie_same_site,
            auth_cookie_prefix: var("AUTH_COOKIE_PREFIX").map(|prefix| prefix.trim().to_owned()),
            mobile_auth_callback_url: var("MOBILE_AUTH_CALLBACK_URL")
                .or_else(|| var("NEXT_PUBLIC_MOBILE_AUTH_CALLBACK_URL"))
                .unwrap_or_else(|| DEFAULT_MOBILE_AUTH_CALLBACK_URL.into()),
            trusted_origins: csv(var("TRUSTED_ORIGINS").as_deref()),
            passkey_origin,
            auth_secret: auth_secret(var("BETTER_AUTH_SECRET"), is_production)?,
            database_url: var("DATABASE_URL").ok_or(ConfigError::Missing("DATABASE_URL"))?,
            database_pool_size: match var("DATABASE_POOL_SIZE") {
                Some(size) => size
                    .parse()
                    .ok()
                    .filter(|size| *size > 0)
                    .ok_or(ConfigError::Invalid("DATABASE_POOL_SIZE"))?,
                None => crate::db::DEFAULT_POOL_SIZE,
            },
            stalwart_default_domain: var("STALWART_DEFAULT_DOMAIN")
                .ok_or(ConfigError::Missing("STALWART_DEFAULT_DOMAIN"))?,
            stalwart_provision_token: trimmed(&var, "STALWART_PROVISION_TOKEN").unwrap_or_default(),
            mailer: mailer(&var, &stalwart_base_url, &noreply_email),
            stalwart_base_url,
            noreply_email,
            stalwart_webhook_secret: trimmed(&var, "STALWART_WEBHOOK_SECRET"),
            stalwart_gate_key: trimmed(&var, "STALWART_GATE_KEY"),
            stalwart_admin_user_ids: csv(var("STALWART_ADMIN_USER_IDS").as_deref()),
            stalwart_admin_gate_key: trimmed(&var, "STALWART_ADMIN_GATE_KEY"),
            stalwart_admin_url: stalwart_admin_url(&var)?,
            mail_receipt_polling: matches!(
                var("MAIL_RECEIPT_POLLING").as_deref(),
                Some("1" | "true")
            ),
            mail_maintenance_enabled: match var("MAIL_MAINTENANCE_ENABLED").as_deref() {
                Some("1" | "true") => true,
                Some("0" | "false") => false,
                None => is_production,
                Some(_) => return Err(ConfigError::Invalid("MAIL_MAINTENANCE_ENABLED")),
            },
            mail_bridge_hmac_key: trimmed(&var, "MAIL_BRIDGE_HMAC_KEY"),
            igdb: igdb(&var),
            bgg_api_token: trimmed(&var, "BGG_API_TOKEN"),
            apple_maps: apple_maps(&var)?,
            backend_url,
        })
    }
}

/// The variable without surrounding whitespace, `None` when that leaves nothing.
fn trimmed(var: &impl Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    var(name)
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn noreply_email(var: &impl Fn(&str) -> Option<String>) -> Result<String, ConfigError> {
    let raw = trimmed(var, "EMAIL_FROM")
        .or_else(|| var("AUTH_EMAIL_FROM").or_else(|| var("AUTH_RESET_EMAIL_FROM")))
        .ok_or(ConfigError::Missing("EMAIL_FROM"))?;
    sender_address(&raw).ok_or(ConfigError::Invalid("EMAIL_FROM"))
}

/// `email-client.ts`: Stalwart JMAP credentials and the noreply address and name.
fn mailer(
    var: &impl Fn(&str) -> Option<String>,
    stalwart_base_url: &str,
    from: &str,
) -> Option<MailerConfig> {
    let username = trimmed(var, "STALWART_JMAP_USERNAME")?;
    let password = var("STALWART_JMAP_PASSWORD")?;
    let base_url = var("STALWART_JMAP_URL")
        .unwrap_or_else(|| stalwart_base_url.to_owned())
        .trim_end_matches('/')
        .to_owned();
    Some(MailerConfig {
        base_url,
        username,
        password,
        from: from.to_owned(),
        from_name: trimmed(var, "EMAIL_FROM_NAME").unwrap_or_else(|| "Solace".into()),
    })
}

/// An `/admin` page over HTTPS, or over HTTP on this machine, without credentials, a query or a fragment.
fn stalwart_admin_url(
    var: &impl Fn(&str) -> Option<String>,
) -> Result<Option<String>, ConfigError> {
    let Some(raw) = trimmed(var, "STALWART_ADMIN_URL") else {
        return Ok(None);
    };
    url::Url::parse(&raw)
        .ok()
        .filter(|url| {
            let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
            (url.scheme() == "https" || (local && url.scheme() == "http"))
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && matches!(url.path(), "/admin" | "/admin/")
        })
        .map(|url| Some(url.into()))
        .ok_or(ConfigError::Invalid("STALWART_ADMIN_URL"))
}

fn igdb(var: &impl Fn(&str) -> Option<String>) -> Option<IgdbConfig> {
    Some(IgdbConfig {
        client_id: trimmed(var, "IGDB_CLIENT_ID")?,
        client_secret: trimmed(var, "IGDB_CLIENT_SECRET")?,
    })
}

/// Off until all three are set; a key that does not read stops the API from starting.
fn apple_maps(
    var: &impl Fn(&str) -> Option<String>,
) -> Result<Option<AppleMapsConfig>, ConfigError> {
    let (Some(team_id), Some(key_id), Some(raw)) = (
        trimmed(var, "APPLE_MAPS_TEAM_ID"),
        trimmed(var, "APPLE_MAPS_KEY_ID"),
        trimmed(var, "APPLE_MAPS_PRIVATE_KEY"),
    ) else {
        return Ok(None);
    };
    // Secret stores often keep the key on one line, with its line breaks written as `\n`.
    let private_key = raw.replace("\\n", "\n");
    p256::ecdsa::SigningKey::from_pkcs8_pem(&private_key)
        .map_err(|_| ConfigError::Invalid("APPLE_MAPS_PRIVATE_KEY"))?;
    Ok(Some(AppleMapsConfig {
        team_id,
        key_id,
        private_key,
    }))
}

/// A sender's bare address, shared with the notifications worker: `Name <address>`, `address (comment)` or an address; `None` without an `@`.
pub fn sender_address(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let address = match (raw.rfind('<'), raw.rfind('>')) {
        (Some(open), Some(close)) if open < close => raw[open + 1..close].trim().to_owned(),
        _ => raw
            .split_whitespace()
            .find(|part| part.contains('@'))?
            .to_owned(),
    };
    address.contains('@').then_some(address)
}

/// A padded secret is kept as is: changing it would sign out every session.
fn auth_secret(secret: Option<String>, deployed: bool) -> Result<String, ConfigError> {
    let secret = secret.unwrap_or_default();
    if secret.trim().len() >= AUTH_SECRET_MIN_LENGTH {
        return Ok(secret);
    }
    if deployed {
        return Err(ConfigError::WeakAuthSecret);
    }
    Ok(if secret.trim().is_empty() {
        DEV_AUTH_SECRET.into()
    } else {
        secret
    })
}

fn csv(value: Option<&str>) -> Vec<String> {
    value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
impl Config {
    /// A development config for unit tests: a test auth secret and database URL unless `vars` sets its own.
    pub fn for_tests(vars: &[(&str, &str)]) -> Self {
        Self::from_lookup(|name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
                .or_else(|| match name {
                    "BETTER_AUTH_SECRET" => Some("solace-test-auth-secret-0123456789abcdef".into()),
                    _ => Self::test_value(name),
                })
        })
        .unwrap()
    }

    /// The required variables a unit test leaves unset, all on reserved test hosts.
    pub fn test_value(name: &str) -> Option<String> {
        Some(
            match name {
                "DATABASE_URL" => "postgres://localhost/solace_test",
                "BACKEND_URL" => "http://localhost:4001",
                "FRONTEND_URL" => "http://localhost:4000",
                "STALWART_BASE_URL" => "http://stalwart.invalid",
                "STALWART_DEFAULT_DOMAIN" => "solace.test",
                "EMAIL_FROM" => "noreply@solace.test",
                _ => return None,
            }
            .into(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let vars: Vec<(String, String)> = vars
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        Config::from_lookup(move |name| {
            vars.iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
                .or_else(|| Config::test_value(name))
        })
    }

    const DB: (&str, &str) = ("DATABASE_URL", "postgres://localhost/solace_test");

    #[test]
    fn the_admin_entry_is_an_admin_page_without_secrets_in_its_url() {
        let entry = |url: &str| {
            config(&[DB, ("STALWART_ADMIN_URL", url)]).map(|config| config.stalwart_admin_url)
        };
        assert_eq!(entry(""), Ok(None));
        for url in [
            "https://mail.solace.test/admin/",
            "http://127.0.0.1:58082/admin/",
            "http://[::1]:58082/admin/",
        ] {
            assert_eq!(entry(url), Ok(Some(url.to_owned())));
        }
        for url in [
            "invalid",
            "http://mail.solace.test/admin/",
            "https://operator:secret@mail.solace.test/admin/",
            "https://mail.solace.test/admin/?token=secret",
            "https://mail.solace.test/admin/#token",
            "https://mail.solace.test/",
        ] {
            assert_eq!(
                entry(url),
                Err(ConfigError::Invalid("STALWART_ADMIN_URL")),
                "{url}"
            );
        }
    }

    #[test]
    fn provisioning_requires_its_explicit_credential_and_never_falls_back_to_admin() {
        let admin_only = config(&[DB, ("STALWART_ADMIN_TOKEN", "synthetic-admin")]).unwrap();
        assert!(admin_only.stalwart_provision_token.is_empty());
        let explicit = config(&[
            DB,
            ("STALWART_ADMIN_TOKEN", "synthetic-admin"),
            ("STALWART_PROVISION_TOKEN", " synthetic-provisioner "),
        ])
        .unwrap();
        assert_eq!(explicit.stalwart_provision_token, "synthetic-provisioner");
    }

    #[test]
    fn the_noreply_address_drops_a_display_name() {
        let named = config(&[DB, ("EMAIL_FROM", "Solace <noreply@solace.onl>")]).unwrap();
        assert_eq!(named.noreply_email, "noreply@solace.onl");
        let bare = config(&[DB, ("EMAIL_FROM", " noreply@solace.onl (Solace)")]).unwrap();
        assert_eq!(bare.noreply_email, "noreply@solace.onl");
        assert_eq!(
            config(&[DB, ("EMAIL_FROM", "Solace")]).err(),
            Some(ConfigError::Invalid("EMAIL_FROM"))
        );
    }

    #[test]
    fn deployment_values_have_no_defaults() {
        for name in [
            "BACKEND_URL",
            "FRONTEND_URL",
            "STALWART_BASE_URL",
            "STALWART_DEFAULT_DOMAIN",
            "EMAIL_FROM",
        ] {
            let missing = Config::from_lookup(|wanted| {
                (wanted != name)
                    .then(|| Config::test_value(wanted))
                    .flatten()
            });
            assert_eq!(missing.err(), Some(ConfigError::Missing(name)));
        }
    }

    #[test]
    fn a_missing_or_short_auth_secret_fails_when_deployed() {
        let production = ("NODE_ENV", "production");
        assert_eq!(
            config(&[production, DB]).err(),
            Some(ConfigError::WeakAuthSecret)
        );
        assert_eq!(
            config(&[production, DB, ("BETTER_AUTH_SECRET", "short")]).err(),
            Some(ConfigError::WeakAuthSecret)
        );
        let strong = "s".repeat(32);
        let padded = format!(" {strong} ");
        assert_eq!(
            config(&[production, DB, ("BETTER_AUTH_SECRET", &padded)])
                .map(|c| c.auth_secret)
                .ok(),
            Some(padded)
        );
    }

    #[test]
    fn only_local_runs_fall_back_to_a_development_auth_secret() {
        assert_eq!(
            config(&[DB]).map(|c| c.auth_secret).ok().as_deref(),
            Some(DEV_AUTH_SECRET)
        );
        assert_eq!(
            config(&[DB, ("BETTER_AUTH_SECRET", "local")])
                .map(|c| c.auth_secret)
                .ok()
                .as_deref(),
            Some("local")
        );
    }

    #[test]
    fn urls_fall_back_like_the_typescript_backend() {
        let config = Config::from_lookup(|name| match name {
            "FRONTEND_URL" => None,
            "NEXT_PUBLIC_APP_URL" => Some("https://app.example".into()),
            _ => Config::test_value(name),
        })
        .unwrap();
        assert_eq!(config.frontend_url, "https://app.example");
        assert_eq!(config.passkey_origin, "https://app.example");
        assert!(!config.is_production);
        assert_eq!(config.cookie_same_site, SameSite::Lax);
    }

    #[test]
    fn mail_maintenance_defaults_to_production_and_requires_a_valid_override() {
        let production = [
            DB,
            ("NODE_ENV", "production"),
            (
                "BETTER_AUTH_SECRET",
                "maintenance-unit-authentication-secret",
            ),
        ];
        assert!(!config(&[DB]).unwrap().mail_maintenance_enabled);
        assert!(config(&production).unwrap().mail_maintenance_enabled);
        assert!(
            config(&[DB, ("MAIL_MAINTENANCE_ENABLED", "true")])
                .unwrap()
                .mail_maintenance_enabled
        );
        let mut disabled = production.to_vec();
        disabled.push(("MAIL_MAINTENANCE_ENABLED", "false"));
        assert!(!config(&disabled).unwrap().mail_maintenance_enabled);
        assert!(matches!(
            config(&[DB, ("MAIL_MAINTENANCE_ENABLED", "typo")]),
            Err(ConfigError::Invalid("MAIL_MAINTENANCE_ENABLED"))
        ));
    }

    #[test]
    fn apple_maps_needs_all_three_values_and_a_key_that_reads() {
        use p256::pkcs8::{EncodePrivateKey, LineEnding};
        let pem = p256::ecdsa::SigningKey::from_slice(&[7; 32])
            .unwrap()
            .to_pkcs8_pem(LineEnding::LF)
            .unwrap();
        let one_line = pem.trim().replace('\n', "\\n");
        let team = ("APPLE_MAPS_TEAM_ID", "TEAM123456");
        let key_id = ("APPLE_MAPS_KEY_ID", "KEY1234567");
        assert!(config(&[DB, team, key_id]).unwrap().apple_maps.is_none());
        let maps = config(&[
            DB,
            team,
            key_id,
            ("APPLE_MAPS_PRIVATE_KEY", one_line.as_str()),
        ])
        .unwrap()
        .apple_maps
        .unwrap();
        assert_eq!(maps.private_key, pem.trim());
        assert!(matches!(
            config(&[DB, team, key_id, ("APPLE_MAPS_PRIVATE_KEY", "not a key")]),
            Err(ConfigError::Invalid("APPLE_MAPS_PRIVATE_KEY"))
        ));
    }
}
