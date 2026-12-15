//! Settings from the process environment, over the shared dev `.env` files that local runs pick up.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use solace_server::integrations::stalwart::mailer::MailerConfig;

const DEFAULT_PORT: u16 = 4002;

#[derive(Clone)]
pub struct Settings {
    values: HashMap<String, String>,
    /// The `.env` files merged in, for the startup log.
    pub loaded_files: Vec<PathBuf>,
}

impl Settings {
    /// The process environment, plus values the discovered `.env` files add without overriding it.
    pub fn load() -> Self {
        let loaded_files = discover_env_files(&std::env::current_dir().unwrap_or_default());
        let mut values = read_env_files(&loaded_files);
        values.extend(std::env::vars().filter(|(_, value)| !value.is_empty()));
        Self {
            values,
            loaded_files,
        }
    }

    #[cfg(test)]
    pub fn from_pairs(pairs: &[(&str, &str)]) -> Self {
        Self {
            values: pairs
                .iter()
                .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
                .collect(),
            loaded_files: Vec::new(),
        }
    }

    /// The trimmed value of `name`, if set and not blank.
    pub fn get(&self, name: &str) -> Option<String> {
        self.values
            .get(name)
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    }

    pub fn is_production(&self) -> bool {
        self.get("NODE_ENV").as_deref() == Some("production")
    }

    /// `PORT`, 4002 when unset; an unusable value is an error, as it was when the Go worker failed to listen.
    pub fn port(&self) -> Result<u16, String> {
        match self.get("PORT") {
            None => Ok(DEFAULT_PORT),
            Some(port) => port
                .parse()
                .map_err(|_| format!("PORT {port:?} is not a port")),
        }
    }

    /// `EMAIL_FROM` (or its older names) as a bare address, read as the API reads it.
    pub fn sender_address(&self) -> Option<String> {
        let raw = self
            .get("EMAIL_FROM")
            .or_else(|| self.get("EMAIL_FROM_ADDRESS"))
            .or_else(|| self.get("FROM_EMAIL"))?;
        solace_server::config::sender_address(&raw)
    }

    /// The noreply mailer, or `None` while its Stalwart URL, credentials or sender are missing.
    pub fn mailer(&self) -> Option<MailerConfig> {
        let password = self
            .values
            .get("STALWART_JMAP_PASSWORD")
            .filter(|value| !value.is_empty())?;
        Some(MailerConfig {
            base_url: self
                .get("STALWART_JMAP_URL")
                .or_else(|| self.get("STALWART_BASE_URL"))?,
            username: self.get("STALWART_JMAP_USERNAME")?,
            password: password.clone(),
            from: self.sender_address()?,
            from_name: self
                .get("EMAIL_FROM_NAME")
                .unwrap_or_else(|| "Solace".into()),
        })
    }

    /// APNs key id, team id and PEM key, or the names of what is missing.
    pub fn apns(&self) -> Result<(String, String, String), Vec<&'static str>> {
        let key_file = self.get("APNS_AUTH_KEY_FILE");
        let pem = match self.get("APNS_AUTH_KEY") {
            Some(pem) => Some(pem),
            None => key_file
                .as_ref()
                .and_then(|path| std::fs::read_to_string(path).ok()),
        }
        .and_then(|raw| normalize_pem(&raw));
        let key_id = self.get("APNS_KEY_ID");
        let team_id = self.get("APNS_TEAM_ID");
        match (key_id, team_id, pem) {
            (Some(key_id), Some(team_id), Some(pem)) => Ok((key_id, team_id, pem)),
            (key_id, team_id, pem) => Err([
                key_id.is_none().then_some("APNS_KEY_ID"),
                team_id.is_none().then_some("APNS_TEAM_ID"),
                pem.is_none().then_some(if key_file.is_some() {
                    "APNS_AUTH_KEY_FILE"
                } else {
                    "APNS_AUTH_KEY"
                }),
            ]
            .into_iter()
            .flatten()
            .collect()),
        }
    }

    /// The web app's origin (`FRONTEND_URL`, else `NEXT_PUBLIC_APP_URL`); the worker refuses to start without it.
    pub fn frontend_base(&self) -> Option<String> {
        self.get("FRONTEND_URL")
            .or_else(|| self.get("NEXT_PUBLIC_APP_URL"))
    }

    /// `path` on the web app, with `query`.
    pub fn frontend_url(&self, path: &str, query: &[(&str, &str)]) -> String {
        let base = self.frontend_base().unwrap_or_default();
        let base = base.trim_end_matches('/');
        let Ok(mut url) = url::Url::parse(base) else {
            return format!("{base}{path}");
        };
        let joined = format!("{}{path}", url.path().trim_end_matches('/'));
        url.set_path(&joined);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        url.to_string()
    }
}

/// An APNs `.p8` key as PEM; a bare base64 body gets its PKCS#8 armor.
fn normalize_pem(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        None
    } else if raw.contains("BEGIN") {
        Some(raw.to_owned())
    } else {
        Some(format!(
            "-----BEGIN PRIVATE KEY-----\n{raw}\n-----END PRIVATE KEY-----"
        ))
    }
}

/// The files' values in order; a later file only fills keys an earlier one left blank.
fn read_env_files(files: &[PathBuf]) -> HashMap<String, String> {
    let mut values: HashMap<String, String> = HashMap::new();
    for file in files {
        let Ok(entries) = dotenvy::from_path_iter(file) else {
            continue;
        };
        // The backend's PORT is its own; the worker keeps its default.
        let skip_port = is_shared_backend_env(file);
        for (key, value) in entries.flatten() {
            let blank = values.get(&key).is_none_or(|known| known.trim().is_empty());
            if blank && !(skip_port && key == "PORT") {
                values.insert(key, value);
            }
        }
    }
    values
}

fn is_shared_backend_env(path: &Path) -> bool {
    path.file_name().is_some_and(|name| name == ".env")
        && path
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|name| name == "backend")
}

/// `.env` here and in each parent, plus a `backend/.env` beside them (the API's, from `apps/`).
fn discover_env_files(start: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = Vec::new();
    for dir in start.ancestors().take(8) {
        for candidate in [dir.join(".env"), dir.join("backend/.env")] {
            if candidate.is_file() && !files.contains(&candidate) {
                files.push(candidate);
            }
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_files_are_found_up_the_tree_local_first() {
        let root = std::env::temp_dir().join(format!("solace-notif-env-{}", rand::random::<u64>()));
        let worker = root.join("apps/notifications");
        let backend = root.join("apps/backend");
        std::fs::create_dir_all(&worker).unwrap();
        std::fs::create_dir_all(&backend).unwrap();
        std::fs::write(backend.join(".env"), "DATABASE_URL=backend\nPORT=4001\n").unwrap();
        assert_eq!(discover_env_files(&worker), vec![backend.join(".env")]);
        std::fs::write(
            worker.join(".env"),
            "DATABASE_URL=local\nSTALWART_JMAP_PASSWORD=\"\"\n",
        )
        .unwrap();
        std::fs::write(
            backend.join(".env"),
            "DATABASE_URL=backend\nPORT=4001\nSTALWART_JMAP_PASSWORD=secret\n",
        )
        .unwrap();
        let files = discover_env_files(&worker);
        assert_eq!(files, vec![worker.join(".env"), backend.join(".env")]);
        let values = read_env_files(&files);
        assert_eq!(values["DATABASE_URL"], "local");
        assert_eq!(values["STALWART_JMAP_PASSWORD"], "secret");
        assert!(!values.contains_key("PORT"));
        assert!(is_shared_backend_env(&backend.join(".env")));
        assert!(!is_shared_backend_env(&worker.join(".env")));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sender_address_drops_the_display_name() {
        let settings = |value| Settings::from_pairs(&[("EMAIL_FROM", value)]);
        assert_eq!(
            settings("Solace <noreply@solace.onl>")
                .sender_address()
                .as_deref(),
            Some("noreply@solace.onl")
        );
        assert_eq!(
            settings(" noreply@solace.onl ").sender_address().as_deref(),
            Some("noreply@solace.onl")
        );
        assert_eq!(settings("not an address").sender_address(), None);
        assert_eq!(
            settings("noreply@solace.onl (Solace)")
                .sender_address()
                .as_deref(),
            Some("noreply@solace.onl")
        );
        assert_eq!(
            Settings::from_pairs(&[("FROM_EMAIL", "a@b.test")])
                .sender_address()
                .as_deref(),
            Some("a@b.test")
        );
    }

    #[test]
    fn the_mailer_needs_stalwart_credentials_and_a_sender() {
        let full = [
            ("STALWART_BASE_URL", "http://stalwart.invalid"),
            ("STALWART_JMAP_USERNAME", "noreply"),
            ("STALWART_JMAP_PASSWORD", "secret"),
            ("EMAIL_FROM", "noreply@solace.onl"),
        ];
        let mailer = Settings::from_pairs(&full).mailer().unwrap();
        assert_eq!(mailer.base_url, "http://stalwart.invalid");
        assert_eq!(mailer.from_name, "Solace");
        for missing in 0..full.len() {
            let partial: Vec<_> = full
                .iter()
                .enumerate()
                .filter(|(index, _)| *index != missing)
                .map(|(_, pair)| *pair)
                .collect();
            assert!(Settings::from_pairs(&partial).mailer().is_none());
        }
    }

    #[test]
    fn apns_names_what_is_missing_and_armors_bare_keys() {
        assert_eq!(
            Settings::from_pairs(&[]).apns().unwrap_err(),
            vec!["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_AUTH_KEY"]
        );
        let (_, _, pem) = Settings::from_pairs(&[
            ("APNS_KEY_ID", "K"),
            ("APNS_TEAM_ID", "T"),
            ("APNS_AUTH_KEY", "QUJD"),
        ])
        .apns()
        .unwrap();
        assert_eq!(
            pem,
            "-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----"
        );
    }

    #[test]
    fn frontend_urls_join_paths_and_queries() {
        let settings = Settings::from_pairs(&[("FRONTEND_URL", "https://solace.onl/")]);
        assert_eq!(
            settings.frontend_url("/calendar", &[("eventId", "e 1")]),
            "https://solace.onl/calendar?eventId=e+1"
        );
        assert_eq!(
            settings.frontend_url("/settings", &[]),
            "https://solace.onl/settings"
        );
        assert_eq!(Settings::from_pairs(&[]).frontend_base(), None);
    }

    #[test]
    fn port_defaults_to_4002() {
        assert_eq!(Settings::from_pairs(&[]).port(), Ok(4002));
        assert_eq!(Settings::from_pairs(&[("PORT", "8080")]).port(), Ok(8080));
        assert!(Settings::from_pairs(&[("PORT", "eighty")]).port().is_err());
    }
}
