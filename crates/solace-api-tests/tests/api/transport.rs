//! The API's own TLS clients offer the hybrid post-quantum key exchange without being asked for it.

use std::time::Duration;

use solace_server::config::Config;
use solace_server::integrations::client_hello::sends_hybrid_key_share;
use solace_server::integrations::safe_fetch::{SafeFetch, SafeRequest};
use solace_server::state::AppState;

#[tokio::test]
async fn the_database_is_offered_hybrid_key_exchange() {
    let open = |port| async move {
        let url = format!("postgres://solace_test@127.0.0.1:{port}/solace_test?sslmode=require");
        solace_server::db::connect(&url, 1).await
    };
    assert!(sends_hybrid_key_share(open).await);
}

#[tokio::test]
async fn web_servers_are_offered_hybrid_key_exchange() {
    let config = Config::from_lookup(|name| match name {
        "DATABASE_URL" => Some("postgres://localhost/solace_test_unused".into()),
        "BACKEND_URL" | "FRONTEND_URL" => Some("http://localhost".into()),
        "STALWART_BASE_URL" => Some("http://stalwart.invalid".into()),
        "STALWART_DEFAULT_DOMAIN" => Some("solace.test".into()),
        "EMAIL_FROM" => Some("noreply@solace.test".into()),
        _ => None,
    })
    .unwrap();
    let state = AppState::new(config, Default::default()).unwrap();
    for client in [&state.http, &state.http_no_redirect] {
        let request = |port| client.get(format!("https://127.0.0.1:{port}/")).send();
        assert!(sends_hybrid_key_share(request).await);
    }

    let safe_fetch = SafeFetch::local_test_server().unwrap();
    let get = SafeRequest {
        method: reqwest::Method::GET,
        headers: reqwest::header::HeaderMap::new(),
        timeout: Duration::from_secs(5),
        max_bytes: 1024,
        max_redirects: 0,
        body: None,
    };
    let request = |port| {
        let (safe_fetch, get) = (&safe_fetch, &get);
        async move {
            let url = format!("https://feeds.solace.test:{port}/");
            safe_fetch.fetch(&url, get).await
        }
    };
    assert!(sends_hybrid_key_share(request).await);
}
