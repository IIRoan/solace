//! Cross-references for watch ideas: Wikidata and the two sites' searches pair IMDb titles with anime entries, and JustWatch says where a title streams; nothing is stored or logged.

use std::sync::LazyLock;

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use regex_lite::Regex;
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderValue, USER_AGENT};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use solace_api_types::lists::{
    ListLinkPreview, ListLinkSource, ListRelatedLink, ListStreamingService, ListWhereToWatchRequest,
};

use super::preview::{FETCH_TIMEOUT, get_with, pattern};
use crate::error::AppError;
use crate::integrations::safe_fetch::{BROWSER_USER_AGENT, SafeFetch, SafeRequest};

const WIKIDATA_SPARQL: &str = "https://query.wikidata.org/sparql";
pub(super) const MAL_SEARCH: &str = "https://myanimelist.net/search/prefix.json";
pub(super) const IMDB_SEARCH: &str = "https://v3.sg.media-imdb.com/suggestion/x/";
const JUSTWATCH_GRAPHQL: &str = "https://apis.justwatch.com/graphql";
const JUSTWATCH_QUERY: &str = "query WhereToWatch($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) { popularTitles(country: $country, first: $first, filter: $filter) { edges { node { content(country: $country, language: $language) { originalReleaseYear externalIds { imdbId } } offers(country: $country, platform: WEB) { monetizationType package { technicalName } } } } } }";
pub(super) const JSON_BYTES: usize = 1 << 20;

pub static IMDB_ID: LazyLock<Regex> = LazyLock::new(|| pattern(r"^tt[0-9]{5,10}$"));
pub static COUNTRY: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[A-Z]{2}$"));
static MAL_ID: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[0-9]{1,9}$"));
static MAL_ANIME_PATH: LazyLock<Regex> = LazyLock::new(|| pattern(r"^/anime/([0-9]{1,9})(?:/|$)"));

pub(super) async fn json(
    fetch: &SafeFetch,
    url: &str,
    accept: &'static str,
    headers: HeaderMap,
) -> Option<Value> {
    let response = get_with(fetch, url, accept, JSON_BYTES, headers)
        .await
        .ok()?;
    serde_json::from_slice(&response.body).ok()
}

pub(super) fn mal_url(id: &str) -> String {
    format!("https://myanimelist.net/anime/{id}")
}

/// The first value of `var` a SPARQL query returns; the ids in queries are checked by pattern first, so nothing can be injected.
async fn wikidata(fetch: &SafeFetch, query: &str, var: &str) -> Option<String> {
    let url = format!(
        "{WIKIDATA_SPARQL}?format=json&query={}",
        utf8_percent_encode(query, NON_ALPHANUMERIC)
    );
    let body = json(
        fetch,
        &url,
        "application/sparql-results+json",
        HeaderMap::new(),
    )
    .await?;
    body.pointer(&format!("/results/bindings/0/{var}/value"))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// MyAnimeList's search box, trusted only for an entry that started airing in the title's year.
async fn mal_search(fetch: &SafeFetch, title: &str, year: Option<i32>) -> Option<String> {
    let year = year?;
    let keyword: String = title.chars().take(100).collect();
    if keyword.chars().count() < 3 {
        return None;
    }
    let url = format!(
        "{MAL_SEARCH}?type=anime&v=1&keyword={}",
        utf8_percent_encode(&keyword, NON_ALPHANUMERIC)
    );
    let body = json(fetch, &url, "application/json", HeaderMap::new()).await?;
    mal_search_pick(&body, year)
}

fn mal_search_pick(body: &Value, year: i32) -> Option<String> {
    body.pointer("/categories/0/items")?
        .as_array()?
        .iter()
        .find(|item| {
            item.pointer("/payload/start_year").and_then(Value::as_i64) == Some(i64::from(year))
        })
        .and_then(|item| item.get("id").and_then(Value::as_i64))
        .map(|id| mal_url(&id.to_string()))
}

/// The MyAnimeList entry of an anime known by its IMDb id: Wikidata's mapping first, else a search by title and year.
async fn mal_for_imdb(
    fetch: &SafeFetch,
    imdb_id: &str,
    title: &str,
    year: Option<i32>,
) -> Option<String> {
    if !IMDB_ID.is_match(imdb_id) {
        return None;
    }
    let query = format!(
        r#"SELECT ?mal WHERE {{ ?item wdt:P345 "{imdb_id}" . ?item wdt:P4086 ?mal }} LIMIT 1"#
    );
    match wikidata(fetch, &query, "mal").await {
        Some(id) if MAL_ID.is_match(&id) => Some(mal_url(&id)),
        _ => mal_search(fetch, title, year).await,
    }
}

/// IMDb's search box, trusted only for a film or series released in the anime's year.
async fn imdb_search(fetch: &SafeFetch, title: &str, year: Option<i32>) -> Option<String> {
    let year = year?;
    let keyword: String = title.chars().take(100).collect();
    if keyword.chars().count() < 3 {
        return None;
    }
    let url = format!(
        "{IMDB_SEARCH}{}.json",
        utf8_percent_encode(&keyword, NON_ALPHANUMERIC)
    );
    let body = json(fetch, &url, "application/json", HeaderMap::new()).await?;
    imdb_search_pick(&body, year)
}

fn imdb_search_pick(body: &Value, year: i32) -> Option<String> {
    body.get("d")?
        .as_array()?
        .iter()
        .find(|item| {
            item.get("y").and_then(Value::as_i64) == Some(i64::from(year))
                && matches!(
                    item.get("qid").and_then(Value::as_str),
                    Some("tvSeries" | "tvMiniSeries" | "movie" | "tvMovie" | "tvSpecial")
                )
        })
        .and_then(|item| item.get("id").and_then(Value::as_str))
        .filter(|id| IMDB_ID.is_match(id))
        .map(str::to_owned)
}

/// The IMDb id of an anime known by its MyAnimeList id: Wikidata's mapping first, else a search by title and year.
async fn imdb_for_mal(
    fetch: &SafeFetch,
    mal_id: &str,
    title: &str,
    year: Option<i32>,
) -> Option<String> {
    if !MAL_ID.is_match(mal_id) {
        return None;
    }
    let query = format!(
        r#"SELECT ?imdb WHERE {{ ?item wdt:P4086 "{mal_id}" . ?item wdt:P345 ?imdb }} LIMIT 1"#
    );
    match wikidata(fetch, &query, "imdb").await {
        Some(id) if IMDB_ID.is_match(&id) => Some(id),
        _ => imdb_search(fetch, title, year).await,
    }
}

/// Pairs an anime from IMDb with its MyAnimeList entry, and one from MyAnimeList with its IMDb id; a failed lookup only leaves them unpaired.
pub async fn link_related(fetch: &SafeFetch, preview: &mut ListLinkPreview) {
    match preview.source {
        ListLinkSource::Imdb if preview.anime => {
            let Some(imdb_id) = preview.imdb_id.clone() else {
                return;
            };
            if let Some(url) = mal_for_imdb(fetch, &imdb_id, &preview.title, preview.year).await {
                preview.related.push(ListRelatedLink {
                    label: "MyAnimeList".into(),
                    url,
                });
            }
        }
        ListLinkSource::Myanimelist => {
            let mal_id = url::Url::parse(&preview.url).ok().and_then(|url| {
                MAL_ANIME_PATH
                    .captures(url.path())
                    .and_then(|captures| captures.get(1))
                    .map(|id| id.as_str().to_owned())
            });
            let Some(mal_id) = mal_id else {
                return;
            };
            preview.anime = true;
            let title = preview.english_title.as_deref().unwrap_or(&preview.title);
            if let Some(imdb_id) = imdb_for_mal(fetch, &mal_id, title, preview.year).await {
                preview.related.push(ListRelatedLink {
                    label: "IMDb".into(),
                    url: format!("https://www.imdb.com/title/{imdb_id}/"),
                });
                preview.imdb_id = Some(imdb_id);
            }
        }
        _ => {}
    }
}

fn unavailable() -> AppError {
    AppError::Upstream {
        status: StatusCode::BAD_GATEWAY,
        message: "Where it streams could not be checked. Try again later.".into(),
    }
}

/// JustWatch's search for the title in `country`; its GraphQL takes only POST.
async fn justwatch_search(fetch: &SafeFetch, request: &ListWhereToWatchRequest) -> Option<Value> {
    let body = json!({
        "query": JUSTWATCH_QUERY,
        "variables": {
            "country": request.country,
            "language": "en",
            "first": 5,
            "filter": { "searchQuery": request.title },
        },
    });
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_USER_AGENT));
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    let safe = SafeRequest {
        method: Method::POST,
        headers,
        timeout: FETCH_TIMEOUT,
        max_bytes: JSON_BYTES,
        max_redirects: 0,
        body: Some(serde_json::to_vec(&body).ok()?),
    };
    let response = fetch.fetch(JUSTWATCH_GRAPHQL, &safe).await.ok()?;
    if !response.status.is_success() {
        return None;
    }
    serde_json::from_slice(&response.body).ok()
}

/// The search result with the idea's IMDb id, else the first from its year, else the first.
fn justwatch_pick<'a>(body: &'a Value, request: &ListWhereToWatchRequest) -> Option<&'a Value> {
    let edges = body.pointer("/data/popularTitles/edges")?.as_array()?;
    let nodes = || edges.iter().filter_map(|edge| edge.get("node"));
    let by_id = request.imdb_id.as_deref().and_then(|id| {
        nodes().find(|node| {
            node.pointer("/content/externalIds/imdbId")
                .and_then(Value::as_str)
                == Some(id)
        })
    });
    by_id.or_else(|| {
        nodes().find(|node| {
            request.year.is_none_or(|wanted| {
                node.pointer("/content/originalReleaseYear")
                    .and_then(Value::as_i64)
                    == Some(i64::from(wanted))
            })
        })
    })
}

/// The checked services among a title's offers, counting subscription, free and with-ads offers only.
fn services_in(node: &Value) -> Vec<ListStreamingService> {
    let mut services: Vec<ListStreamingService> = node
        .get("offers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|offer| {
            matches!(
                offer.get("monetizationType").and_then(Value::as_str),
                Some("FLATRATE" | "FREE" | "ADS")
            )
        })
        .filter_map(|offer| {
            offer
                .pointer("/package/technicalName")
                .and_then(Value::as_str)
        })
        .filter_map(service_named)
        .collect();
    services.sort();
    services.dedup();
    services
}

/// JustWatch's package names; Amazon channels such as `amazoncrunchyroll` are other subscriptions.
fn service_named(name: &str) -> Option<ListStreamingService> {
    if name.starts_with("netflix") {
        Some(ListStreamingService::Netflix)
    } else if name.starts_with("amazonprimevideo") {
        Some(ListStreamingService::PrimeVideo)
    } else if name == "crunchyroll" {
        Some(ListStreamingService::Crunchyroll)
    } else {
        None
    }
}

pub async fn where_to_watch(
    fetch: &SafeFetch,
    request: &ListWhereToWatchRequest,
) -> Result<Vec<ListStreamingService>, AppError> {
    let body = justwatch_search(fetch, request)
        .await
        .ok_or_else(unavailable)?;
    if body.get("data").is_none_or(Value::is_null) {
        return Err(unavailable());
    }
    Ok(justwatch_pick(&body, request)
        .map(services_in)
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn mal_search_trusts_only_an_entry_from_the_titles_year() {
        let body = json!({ "categories": [{ "type": "anime", "items": [
            { "id": 59978, "name": "Example Quest 2nd Season", "payload": { "start_year": 2026 } },
            { "id": 52991, "name": "Example Quest", "payload": { "start_year": 2023 } },
        ] }] });
        assert_eq!(
            mal_search_pick(&body, 2023).as_deref(),
            Some("https://myanimelist.net/anime/52991")
        );
        assert_eq!(mal_search_pick(&body, 2019), None);
    }

    #[test]
    fn imdb_search_trusts_only_a_film_or_series_from_the_animes_year() {
        let body = json!({ "d": [
            { "id": "tt0000003", "l": "Example Quest (Live)", "y": 2023, "qid": "musicVideo" },
            { "id": "tt0000001", "l": "Example Quest", "y": 2023, "qid": "tvSeries" },
            { "id": "nm0000002", "l": "Example Person", "y": 2023, "qid": "tvSeries" },
        ] });
        assert_eq!(imdb_search_pick(&body, 2023).as_deref(), Some("tt0000001"));
        assert_eq!(imdb_search_pick(&body, 2019), None);
        assert_eq!(
            imdb_search_pick(
                &json!({ "d": [{ "id": "nm0000002", "y": 2023, "qid": "movie" }] }),
                2023
            ),
            None
        );
    }

    #[tokio::test]
    async fn a_title_without_a_year_is_never_searched() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering};

        let lookups = Arc::new(AtomicUsize::new(0));
        let counted = lookups.clone();
        let fetch = crate::integrations::safe_fetch::tests::safe_fetch(Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Err(std::io::Error::other("no search expected")) })
        }));
        assert_eq!(mal_search(&fetch, "Example Quest", None).await, None);
        assert_eq!(imdb_search(&fetch, "Example Quest", None).await, None);
        assert_eq!(lookups.load(Ordering::SeqCst), 0);
        assert_eq!(mal_search(&fetch, "Example Quest", Some(2023)).await, None);
        assert_eq!(lookups.load(Ordering::SeqCst), 1, "a year does search");
    }

    fn request(imdb_id: Option<&str>, year: Option<i32>) -> ListWhereToWatchRequest {
        ListWhereToWatchRequest {
            imdb_id: imdb_id.map(str::to_owned),
            title: "Example Quest".into(),
            year,
            country: "NL".into(),
        }
    }

    fn picked(imdb_id: Option<&str>, year: Option<i32>) -> Option<String> {
        let body = json!({ "data": { "popularTitles": { "edges": [
            { "node": { "content": { "originalReleaseYear": 2001, "externalIds": { "imdbId": "tt0000002" } }, "offers": [] } },
            { "node": { "content": { "originalReleaseYear": 2023, "externalIds": { "imdbId": "tt0000003" } }, "offers": [] } },
            { "node": { "content": { "originalReleaseYear": 2023, "externalIds": { "imdbId": "tt0000001" } }, "offers": [] } },
        ] } } });
        justwatch_pick(&body, &request(imdb_id, year))
            .and_then(|node| node.pointer("/content/externalIds/imdbId"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    }

    #[test]
    fn justwatch_picks_by_imdb_id_then_year_then_first() {
        assert_eq!(
            picked(Some("tt0000001"), Some(2001)).as_deref(),
            Some("tt0000001")
        );
        assert_eq!(
            picked(Some("tt0000009"), Some(2023)).as_deref(),
            Some("tt0000003")
        );
        assert_eq!(picked(None, Some(2023)).as_deref(), Some("tt0000003"));
        assert_eq!(picked(None, None).as_deref(), Some("tt0000002"));
        assert_eq!(picked(None, Some(1999)), None);
        assert!(justwatch_pick(&json!({ "data": null }), &request(None, None)).is_none());
    }

    #[test]
    fn only_included_offers_from_the_three_services_count() {
        let offer = |kind: &str, name: &str| json!({ "monetizationType": kind, "package": { "technicalName": name } });
        let node = json!({ "offers": [
            offer("FLATRATE", "crunchyroll"),
            offer("FLATRATE", "amazoncrunchyroll"),
            offer("FLATRATE", "netflix"),
            offer("ADS", "netflixbasicwithads"),
            offer("FLATRATE", "videoland"),
            offer("RENT", "amazonprimevideo"),
            offer("BUY", "amazon"),
        ] });
        assert_eq!(
            services_in(&node),
            [
                ListStreamingService::Netflix,
                ListStreamingService::Crunchyroll
            ]
        );
        assert_eq!(
            services_in(&json!({ "offers": [offer("FREE", "amazonprimevideo")] })),
            [ListStreamingService::PrimeVideo]
        );
        assert!(services_in(&json!({})).is_empty());
    }

    #[test]
    fn ids_and_countries_are_checked_before_they_reach_a_query() {
        assert!(IMDB_ID.is_match("tt0000001"));
        assert!(!IMDB_ID.is_match(r#"tt1" } ?x ?y ?z { "#));
        assert!(MAL_ID.is_match("52991"));
        assert!(!MAL_ID.is_match("1 . ?a ?b ?c"));
        assert!(COUNTRY.is_match("NL"));
        assert!(!COUNTRY.is_match("nl"));
        assert_eq!(
            MAL_ANIME_PATH
                .captures("/anime/52991/Example_Quest")
                .and_then(|captures| captures.get(1))
                .map(|id| id.as_str()),
            Some("52991")
        );
    }
}
