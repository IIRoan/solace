//! IGDB, Twitch's game database: games beyond Steam for search and pasted links, and the IGDB entry of a Steam game; neither the query nor the link is stored or logged.

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use regex_lite::Regex;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};
use serde_json::Value;
use solace_api_types::lists::{
    ListKind, ListLinkPreview, ListLinkSource, ListRelatedLink, ListSearchResult,
};
use tokio::sync::Mutex;

use super::preview::{DESCRIPTION_MAX, FETCH_TIMEOUT, TITLE_MAX, clean, non_empty, pattern};
use super::watch::JSON_BYTES;
use crate::config::IgdbConfig;
use crate::integrations::safe_fetch::{SafeFetch, SafeRequest, SafeResponse};

const TOKEN_URL: &str = "https://id.twitch.tv/oauth2/token";
const API_URL: &str = "https://api.igdb.com/v4";
const IMAGE_URL: &str = "https://images.igdb.com/igdb/image/upload";
/// Renewed this long before Twitch's expiry, so no request carries a token that lapses on the way.
const TOKEN_MARGIN: Duration = Duration::from_secs(600);
const GAME_FIELDS: &str = "name,url,summary,first_release_date,total_rating,total_rating_count,cover.image_id,platforms.abbreviation,external_games.external_game_source,external_games.uid,websites.type,websites.url";
/// Main games, remakes, remasters, expanded games and ports; never DLC, bundles or mods.
const GAME_TYPES: &str = "(0,8,9,10,11)";
/// `external_game_sources` id of Steam.
const STEAM_SOURCE: i64 = 1;
/// IGDB's own ranking buries popular games, so this many matches are ranked here by how often they were rated.
const SEARCH_POOL: usize = 50;
const MEDIA_TYPE_MAX: usize = 40;
/// Store pages by IGDB `website_types` id, in the order an idea's platform is picked from.
const STORES: [(i64, &str); 9] = [
    (13, "Steam"),
    (24, "Nintendo eShop"),
    (23, "PlayStation Store"),
    (22, "Xbox"),
    (17, "GOG"),
    (16, "Epic Games Store"),
    (15, "itch.io"),
    (10, "App Store"),
    (12, "Google Play"),
];

static SLUG: LazyLock<Regex> = LazyLock::new(|| pattern(r"^/games/([a-z0-9-]{1,200})/?$"));
static STEAM_APP: LazyLock<Regex> = LazyLock::new(|| pattern(r"^/app/([0-9]{1,10})(?:/|$)"));

/// The app's Twitch credentials and the app token they bought, shared by every request.
pub struct Igdb {
    client_id: String,
    client_secret: String,
    token_url: String,
    api_url: String,
    /// The token and when to renew it.
    token: Mutex<Option<(String, Instant)>>,
}

impl Igdb {
    pub fn new(config: &IgdbConfig) -> Self {
        Self::at(config, TOKEN_URL, API_URL)
    }

    fn at(config: &IgdbConfig, token_url: &str, api_url: &str) -> Self {
        Self {
            client_id: config.client_id.clone(),
            client_secret: config.client_secret.clone(),
            token_url: token_url.into(),
            api_url: api_url.into(),
            token: Mutex::new(None),
        }
    }

    /// The cached app token, or a new one from Twitch's client-credentials grant; one request buys it while the rest wait.
    async fn token(&self, fetch: &SafeFetch) -> Option<String> {
        let mut cached = self.token.lock().await;
        if let Some((token, renew_at)) = cached.as_ref()
            && Instant::now() < *renew_at
        {
            return Some(token.clone());
        }
        let form = format!(
            "client_id={}&client_secret={}&grant_type=client_credentials",
            utf8_percent_encode(&self.client_id, NON_ALPHANUMERIC),
            utf8_percent_encode(&self.client_secret, NON_ALPHANUMERIC),
        );
        let response = post(
            fetch,
            &self.token_url,
            "application/x-www-form-urlencoded",
            HeaderMap::new(),
            form,
        )
        .await?;
        let body = success(response)?;
        let value = body.get("access_token")?.as_str()?.to_owned();
        let lifetime = Duration::from_secs(body.get("expires_in")?.as_u64()?);
        let expires = Instant::now().checked_add(lifetime.saturating_sub(TOKEN_MARGIN))?;
        *cached = Some((value.clone(), expires));
        Some(value)
    }

    /// One Apicalypse query.
    async fn query(&self, fetch: &SafeFetch, endpoint: &str, query: String) -> Option<Value> {
        let token = self.token(fetch).await?;
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("client-id"),
            HeaderValue::from_str(&self.client_id).ok()?,
        );
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).ok()?,
        );
        let url = format!("{}/{endpoint}", self.api_url);
        let response = post(fetch, &url, "text/plain", headers, query).await?;
        if response.status == StatusCode::UNAUTHORIZED {
            // Twitch can revoke a token before it expires; the next request buys a fresh one.
            *self.token.lock().await = None;
        }
        success(response)
    }

    /// Games whose name matches `keyword`, the most rated first.
    pub async fn search(&self, fetch: &SafeFetch, keyword: &str) -> Vec<Value> {
        let term = quoted(keyword);
        if term.chars().count() < 2 {
            return Vec::new();
        }
        let query = format!(
            "search \"{term}\"; fields {GAME_FIELDS}; where game_type = {GAME_TYPES} & version_parent = null; limit {SEARCH_POOL};"
        );
        let Some(Value::Array(mut games)) = self.query(fetch, "games", query).await else {
            return Vec::new();
        };
        games.sort_by_key(|game| {
            std::cmp::Reverse(game.get("total_rating_count").and_then(Value::as_i64))
        });
        games
    }

    /// The game an igdb.com link names, read through the API because the site's pages challenge servers.
    pub async fn game(&self, fetch: &SafeFetch, slug: &str) -> Option<Value> {
        if !slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        {
            return None;
        }
        let query = format!("fields {GAME_FIELDS}; where slug = \"{slug}\"; limit 1;");
        self.query(fetch, "games", query).await?.get(0).cloned()
    }

    /// The IGDB entry of a Steam app, with its page, release date and cover.
    pub async fn steam_game(&self, fetch: &SafeFetch, app_id: &str) -> Option<Value> {
        if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let query = format!(
            "fields game.url,game.first_release_date,game.cover.image_id; where external_game_source = {STEAM_SOURCE} & uid = \"{app_id}\"; limit 1;"
        );
        let body = self.query(fetch, "external_games", query).await?;
        body.get(0)?.get("game").cloned()
    }
}

/// POSTs `body` with no redirects.
async fn post(
    fetch: &SafeFetch,
    url: &str,
    content_type: &'static str,
    mut headers: HeaderMap,
    body: String,
) -> Option<SafeResponse> {
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    let request = SafeRequest {
        method: Method::POST,
        headers,
        timeout: FETCH_TIMEOUT,
        max_bytes: JSON_BYTES,
        max_redirects: 0,
        body: Some(body.into_bytes()),
    };
    fetch.fetch(url, &request).await.ok()
}

fn success(response: SafeResponse) -> Option<Value> {
    if !response.status.is_success() {
        tracing::debug!(status = response.status.as_u16(), "IGDB request refused");
        return None;
    }
    serde_json::from_slice(&response.body).ok()
}

/// The search words without what could end Apicalypse's quoted string.
fn quoted(keyword: &str) -> String {
    clean(Some(&keyword.replace(['"', '\\'], " ")), usize::MAX)
}

/// The slug of an igdb.com game page.
pub fn slug(url: &url::Url) -> Option<String> {
    let host = url.host_str()?.trim_start_matches("www.");
    if host != "igdb.com" {
        return None;
    }
    SLUG.captures(url.path())
        .and_then(|captures| captures.get(1))
        .map(|slug| slug.as_str().to_owned())
}

/// The app id of a Steam store page.
pub fn steam_app(url: &url::Url) -> Option<String> {
    if url.host_str()? != "store.steampowered.com" {
        return None;
    }
    STEAM_APP
        .captures(url.path())
        .and_then(|captures| captures.get(1))
        .map(|id| id.as_str().to_owned())
}

pub fn steam_url(app_id: &str) -> String {
    format!("https://store.steampowered.com/app/{app_id}/")
}

/// A cover in IGDB's size `size`, such as `t_cover_small_2x` for a search row or `t_1080p` for an idea.
pub fn cover(game: &Value, size: &str) -> Option<String> {
    let id = game.pointer("/cover/image_id")?.as_str()?;
    id.chars()
        .all(|c| c.is_ascii_alphanumeric())
        .then(|| format!("{IMAGE_URL}/{size}/{id}.jpg"))
}

/// The game's Steam app id, when it is on Steam.
pub fn steam_id(game: &Value) -> Option<String> {
    game.get("external_games")?
        .as_array()?
        .iter()
        .find(|external| {
            external.get("external_game_source").and_then(Value::as_i64) == Some(STEAM_SOURCE)
        })
        .and_then(|external| external.get("uid")?.as_str())
        .filter(|uid| !uid.is_empty() && uid.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_owned)
}

pub fn year(game: &Value) -> Option<i32> {
    let seconds = game.get("first_release_date")?.as_i64()?;
    let date = time::OffsetDateTime::from_unix_timestamp(seconds).ok()?;
    Some(date.year()).filter(|year| (1950..=3000).contains(year))
}

/// IGDB rates out of 100; ideas show scores out of 10.
fn score(game: &Value) -> Option<f64> {
    let rating = game.get("total_rating")?.as_f64()?;
    (0.0..=100.0)
        .contains(&rating)
        .then(|| rating.round() / 10.0)
}

/// "Switch, PS5, PC", as many platforms as fit.
fn platforms(game: &Value) -> Option<String> {
    let mut joined = String::new();
    for platform in game.get("platforms")?.as_array()? {
        let Some(name) = platform.get("abbreviation").and_then(Value::as_str) else {
            continue;
        };
        let next = if joined.is_empty() {
            name.to_owned()
        } else {
            format!("{joined}, {name}")
        };
        if next.chars().count() > MEDIA_TYPE_MAX {
            break;
        }
        joined = next;
    }
    non_empty(clean(Some(&joined), MEDIA_TYPE_MAX))
}

fn https(url: &str) -> Option<&str> {
    url::Url::parse(url)
        .ok()
        .filter(|parsed| parsed.scheme() == "https")
        .map(|_| url)
}

/// The game's store pages, Steam first; the Steam app counts when IGDB lists no Steam website.
fn stores(game: &Value) -> Vec<ListRelatedLink> {
    let websites: Vec<(i64, &str)> = game
        .get("websites")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|site| {
            let kind = site.get("type")?.as_i64()?;
            Some((kind, https(site.get("url")?.as_str()?)?))
        })
        .collect();
    let mut links = Vec::new();
    for (kind, label) in STORES {
        let website = websites
            .iter()
            .find(|(site, _)| *site == kind)
            .map(|(_, url)| (*url).to_owned());
        let url = if label == "Steam" {
            website.or_else(|| steam_id(game).map(|id| steam_url(&id)))
        } else {
            website
        };
        if let Some(url) = url {
            links.push(ListRelatedLink {
                label: label.into(),
                url,
            });
        }
    }
    links
}

/// The game's igdb.com page.
pub fn igdb_url(game: &Value) -> Option<String> {
    let raw = game.get("url")?.as_str()?;
    let url = url::Url::parse(raw).ok()?;
    (url.scheme() == "https" && slug(&url).is_some()).then(|| raw.to_owned())
}

/// A search row for a game, and the cover still to shrink for it.
pub fn search_result(game: &Value) -> Option<(ListSearchResult, Option<String>)> {
    let title = non_empty(clean(game.get("name")?.as_str(), TITLE_MAX))?;
    Some((
        ListSearchResult {
            kind: ListKind::Play,
            title,
            url: igdb_url(game)?,
            site: "IGDB".into(),
            media_type: platforms(game).or_else(|| Some("Game".into())),
            year: year(game),
            score: score(game),
            image: None,
        },
        cover(game, "t_cover_small_2x"),
    ))
}

/// What a pasted igdb.com link becomes, and the cover to show for it.
pub fn link_preview(game: &Value) -> Option<(ListLinkPreview, Option<String>)> {
    let title = non_empty(clean(game.get("name")?.as_str(), TITLE_MAX))?;
    Some((
        ListLinkPreview {
            url: igdb_url(game)?,
            source: ListLinkSource::Igdb,
            kind: Some(ListKind::Play),
            title,
            description: non_empty(clean(
                game.get("summary").and_then(Value::as_str),
                DESCRIPTION_MAX,
            )),
            site_name: Some("IGDB".into()),
            score: score(game),
            year: year(game),
            media_type: platforms(game),
            episodes: None,
            runtime_minutes: None,
            ingredients: Vec::new(),
            servings: None,
            image: None,
            imdb_id: None,
            english_title: None,
            anime: false,
            related: stores(game),
            steps: Vec::new(),
        },
        cover(game, "t_1080p"),
    ))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::Router;
    use axum::http::HeaderMap as Headers;
    use axum::response::IntoResponse;
    use axum::routing::post as route;
    use serde_json::json;

    use super::*;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    fn example_game() -> Value {
        json!({
            "name": "Example Legend: Tears",
            "url": "https://www.igdb.com/games/example-legend-tears",
            "summary": "An adventure\nacross the sky.",
            "first_release_date": 1_683_849_600,
            "total_rating": 94.077,
            "cover": { "image_id": "co0abc" },
            "platforms": [{ "abbreviation": "Switch" }, { "abbreviation": "Switch 2" }],
            "websites": [
                { "type": 6, "url": "https://www.twitch.tv/directory/game/example" },
                { "type": 24, "url": "https://www.nintendo.com/store/products/example-legend-tears-switch/" },
                { "type": 23, "url": "http://store.playstation.com/insecure" },
            ],
            "external_games": [{ "external_game_source": 3, "uid": "73813" }],
        })
    }

    #[test]
    fn a_game_page_becomes_a_play_idea_with_its_stores_and_a_sharp_cover() {
        let (preview, cover) = link_preview(&example_game()).unwrap();
        assert_eq!(preview.source, ListLinkSource::Igdb);
        assert_eq!(preview.kind, Some(ListKind::Play));
        assert_eq!(preview.title, "Example Legend: Tears");
        assert_eq!(
            preview.description.as_deref(),
            Some("An adventure across the sky.")
        );
        assert_eq!(
            (preview.year, preview.score, preview.media_type.as_deref()),
            (Some(2023), Some(9.4), Some("Switch, Switch 2"))
        );
        assert_eq!(
            preview.related,
            [ListRelatedLink {
                label: "Nintendo eShop".into(),
                url: "https://www.nintendo.com/store/products/example-legend-tears-switch/".into(),
            }]
        );
        assert_eq!(
            cover.as_deref(),
            Some("https://images.igdb.com/igdb/image/upload/t_1080p/co0abc.jpg")
        );
    }

    #[test]
    fn a_steam_game_links_its_steam_page_first_even_without_a_steam_website() {
        let mut game = example_game();
        game["external_games"] = json!([{ "external_game_source": 1, "uid": "1145360" }]);
        let urls: Vec<String> = stores(&game).into_iter().map(|link| link.url).collect();
        assert_eq!(
            urls,
            [
                "https://store.steampowered.com/app/1145360/",
                "https://www.nintendo.com/store/products/example-legend-tears-switch/",
            ]
        );
        assert_eq!(steam_id(&game).as_deref(), Some("1145360"));
        game["external_games"] = json!([{ "external_game_source": 1, "uid": "1145360\"" }]);
        assert_eq!(steam_id(&game), None);
    }

    #[test]
    fn search_rows_name_the_platforms_that_fit_and_fall_back_to_game() {
        let mut game = example_game();
        game["platforms"] = json!([
            { "abbreviation": "PC" }, { "abbreviation": "PS5" }, { "abbreviation": "XSX" },
            { "abbreviation": "Switch" }, { "abbreviation": "PS4" }, { "abbreviation": "XONE" },
            { "abbreviation": "Mac" }, { "abbreviation": "Linux" }, { "abbreviation": "iOS" },
        ]);
        let (row, cover) = search_result(&game).unwrap();
        assert_eq!(row.site, "IGDB");
        let media_type = row.media_type.unwrap();
        assert!(media_type.starts_with("PC, PS5") && media_type.chars().count() <= 40);
        assert!(!media_type.ends_with(','));
        assert!(cover.unwrap().contains("/t_cover_small_2x/"));
        game.as_object_mut().unwrap().remove("platforms");
        assert_eq!(
            search_result(&game).unwrap().0.media_type.as_deref(),
            Some("Game")
        );
        game["url"] = json!("https://www.example.com/games/example");
        assert!(search_result(&game).is_none());
    }

    #[test]
    fn links_and_search_words_cannot_reach_into_a_query() {
        let link = |raw: &str| slug(&url::Url::parse(raw).unwrap());
        assert_eq!(
            link("https://www.igdb.com/games/hades--1").as_deref(),
            Some("hades--1")
        );
        assert_eq!(link("https://www.igdb.com/games/Hades\"x"), None);
        assert_eq!(link("https://www.igdb.com/companies/example"), None);
        assert_eq!(link("https://igdb.example.com/games/example"), None);
        assert_eq!(quoted("the \"quoted\\\" game\n"), "the quoted game");
        let steam = |raw: &str| steam_app(&url::Url::parse(raw).unwrap());
        assert_eq!(
            steam("https://store.steampowered.com/app/1145360/Hades/").as_deref(),
            Some("1145360")
        );
        assert_eq!(steam("https://steamcommunity.com/app/1145360/"), None);
    }

    #[tokio::test]
    async fn one_token_serves_every_query_until_it_is_refused() {
        let tokens = Arc::new(AtomicUsize::new(0));
        let issued = tokens.clone();
        let app = Router::new()
            .route(
                "/token",
                route(move || {
                    let issued = issued.clone();
                    async move {
                        let number = issued.fetch_add(1, Ordering::SeqCst) + 1;
                        axum::Json(json!({ "access_token": format!("token-{number}"), "expires_in": 5_000_000 }))
                    }
                }),
            )
            .route(
                "/v4/games",
                route(|headers: Headers, body: String| async move {
                    let bearer = headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_owned();
                    if bearer == "Bearer token-1" && body.contains("refuse") {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    axum::Json(json!([{ "name": bearer, "client": headers.get("client-id").and_then(|v| v.to_str().ok()) }]))
                        .into_response()
                }),
            );
        let port = serve(app).await;
        let base = format!("http://igdb.test:{port}");
        let igdb = Igdb::at(
            &IgdbConfig {
                client_id: "example-client".into(),
                client_secret: "example-secret".into(),
            },
            &format!("{base}/token"),
            &format!("{base}/v4"),
        );
        let fetch = safe_fetch(public_lookup());

        let first = igdb
            .query(&fetch, "games", "fields name;".into())
            .await
            .unwrap();
        let again = igdb
            .query(&fetch, "games", "fields name;".into())
            .await
            .unwrap();
        assert_eq!(first[0]["name"], "Bearer token-1");
        assert_eq!(again[0]["client"], "example-client");
        assert_eq!(tokens.load(Ordering::SeqCst), 1);

        assert!(igdb.query(&fetch, "games", "refuse".into()).await.is_none());
        let renewed = igdb
            .query(&fetch, "games", "fields name;".into())
            .await
            .unwrap();
        assert_eq!(renewed[0]["name"], "Bearer token-2");
        assert_eq!(tokens.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_token_lifetime_past_any_clock_is_refused_instead_of_overflowing() {
        let app = Router::new().route(
            "/token",
            route(|| async {
                axum::Json(json!({ "access_token": "token", "expires_in": u64::MAX }))
            }),
        );
        let base = format!("http://igdb.test:{}", serve(app).await);
        let igdb = Igdb::at(
            &IgdbConfig {
                client_id: "example-client".into(),
                client_secret: "example-secret".into(),
            },
            &format!("{base}/token"),
            &format!("{base}/v4"),
        );

        assert!(igdb.token(&safe_fetch(public_lookup())).await.is_none());
    }
}
