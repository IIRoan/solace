//! Title search for adding ideas, one site per request: IMDb and MyAnimeList for watch ideas, Steam and IGDB for games, BoardGameGeek for board games; the query is neither stored nor logged.

use std::time::Duration;

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::StatusCode;
use reqwest::header::HeaderMap;
use serde_json::Value;
use solace_api_types::lists::{ListKind, ListSearchResult, ListSearchSource};
use tokio::task::JoinSet;
use tokio::time::{Instant, timeout_at};

use super::bgg::{self, Bgg};
use super::igdb::{self, Igdb};
use super::preview::{TITLE_MAX, clean, non_empty, thumbnail};
use super::watch::{IMDB_ID, IMDB_SEARCH, MAL_SEARCH, json, mal_url};
use crate::error::AppError;
use crate::integrations::safe_fetch::SafeFetch;

const STEAM_SEARCH: &str = "https://store.steampowered.com/api/storesearch/";
const PER_SOURCE: usize = 4;
const GAMES_MAX: usize = 6;
const IMDB_TYPES: [(&str, &str); 5] = [
    ("tvSeries", "TV series"),
    ("tvMiniSeries", "Mini-series"),
    ("movie", "Film"),
    ("tvMovie", "TV film"),
    ("tvSpecial", "TV special"),
];

/// Shorter than the clients' ten seconds, after which they read Solace as unreachable.
const SEARCH_TIMEOUT: Duration = Duration::from_secs(8);

/// A result and the poster still to shrink for it.
type Found = (ListSearchResult, Option<String>);

/// Searches one site, so each answers on its own; a site that fails returns nothing, except BoardGameGeek, whose refusal is an error so no device keeps it as an answer.
pub async fn search(
    fetch: &SafeFetch,
    igdb: Option<&Igdb>,
    bgg: Option<&Bgg>,
    query: &str,
    source: ListSearchSource,
) -> Result<Vec<ListSearchResult>, AppError> {
    let deadline = Instant::now() + SEARCH_TIMEOUT;
    let keyword: String = query.trim().chars().take(100).collect();
    let encoded = utf8_percent_encode(&keyword, NON_ALPHANUMERIC).to_string();
    let get =
        |url: String| async move { json(fetch, &url, "application/json", HeaderMap::new()).await };
    let found = match source {
        ListSearchSource::Imdb => get(format!("{IMDB_SEARCH}{encoded}.json"))
            .await
            .map(|body| imdb_found(&body)),
        ListSearchSource::Myanimelist => {
            get(format!("{MAL_SEARCH}?type=anime&v=1&keyword={encoded}"))
                .await
                .map(|body| mal_found(&body))
        }
        ListSearchSource::Steam => get(format!("{STEAM_SEARCH}?term={encoded}&l=english&cc=US"))
            .await
            .map(|body| steam_found(&body)),
        ListSearchSource::Igdb => match igdb {
            Some(igdb) => Some(igdb_found(&igdb.search(fetch, &keyword).await, &keyword)),
            None => None,
        },
        ListSearchSource::Bgg => match bgg {
            Some(bgg) => {
                let games = timeout_at(deadline, bgg.search(fetch, &keyword)).await;
                let games = games.ok().flatten().ok_or_else(|| {
                    // Not a 503, which clients read as Solace itself being unreachable.
                    AppError::Upstream {
                        status: StatusCode::FAILED_DEPENDENCY,
                        message: "BoardGameGeek is not available right now.".into(),
                    }
                })?;
                Some(games.into_iter().map(bgg::search_result).collect())
            }
            None => None,
        },
    };
    Ok(with_thumbnails(fetch, found.unwrap_or_default(), deadline).await)
}

/// A poster that is not there by `deadline` is left out, so it never costs the titles.
async fn with_thumbnails(
    fetch: &SafeFetch,
    found: Vec<Found>,
    deadline: Instant,
) -> Vec<ListSearchResult> {
    let mut posters = JoinSet::new();
    for (index, (_, poster)) in found.iter().enumerate() {
        if let Some(url) = poster.clone() {
            let fetch = fetch.clone();
            posters.spawn(async move {
                let image = timeout_at(deadline, thumbnail(&fetch, &url)).await;
                (index, image.ok().flatten())
            });
        }
    }
    let mut results: Vec<ListSearchResult> = found.into_iter().map(|(result, _)| result).collect();
    while let Some(joined) = posters.join_next().await {
        if let Ok((index, image)) = joined
            && let Some(result) = results.get_mut(index)
        {
            result.image = image;
        }
    }
    results
}

/// IGDB's games, exact titles first; a game Steam sells is its Steam row, which the device merges with Steam's own.
fn igdb_found(games: &[Value], keyword: &str) -> Vec<Found> {
    let mut found: Vec<Found> = Vec::new();
    for game in games {
        let Some((row, cover)) = igdb::search_result(game) else {
            continue;
        };
        let row = match igdb::steam_id(game) {
            Some(app_id) => ListSearchResult {
                url: igdb::steam_url(&app_id),
                site: "Steam".into(),
                ..row
            },
            None => row,
        };
        if !found.iter().any(|(listed, _)| listed.url == row.url) {
            found.push((row, cover));
        }
    }
    let wanted = plain(keyword);
    found.sort_by_key(|(game, _)| plain(&game.title) != wanted);
    found.truncate(GAMES_MAX);
    found
}

/// A title without case or punctuation.
pub(super) fn plain(title: &str) -> String {
    title
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn year(value: Option<&Value>) -> Option<i32> {
    value
        .and_then(Value::as_i64)
        .and_then(|year| i32::try_from(year).ok())
        .filter(|year| (1870..=3000).contains(year))
}

fn result(kind: ListKind, title: String, url: String, site: &str) -> ListSearchResult {
    ListSearchResult {
        kind,
        title,
        url,
        site: site.into(),
        media_type: None,
        year: None,
        score: None,
        image: None,
    }
}

fn imdb_found(body: &Value) -> Vec<Found> {
    let Some(items) = body.get("d").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let id = text(item, "id").filter(|id| IMDB_ID.is_match(id))?;
            let qid = text(item, "qid")?;
            let media_type = IMDB_TYPES.iter().find(|(known, _)| *known == qid)?.1;
            let title = non_empty(clean(text(item, "l"), TITLE_MAX))?;
            let poster = item
                .pointer("/i/imageUrl")
                .and_then(Value::as_str)
                .map(|url| url.replace("._V1_.", "._V1_QL75_UX96_."));
            let url = format!("https://www.imdb.com/title/{id}/");
            Some((
                ListSearchResult {
                    media_type: Some(media_type.into()),
                    year: year(item.get("y")),
                    ..result(ListKind::Watch, title, url, "IMDb")
                },
                poster,
            ))
        })
        .take(PER_SOURCE)
        .collect()
}

fn mal_found(body: &Value) -> Vec<Found> {
    let Some(items) = body
        .pointer("/categories/0/items")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_i64)?;
            let title = non_empty(clean(text(item, "name"), TITLE_MAX))?;
            let payload = item.get("payload");
            let media_type = match payload.and_then(|payload| text(payload, "media_type")) {
                Some("Movie") => "Anime film",
                _ => "Anime",
            };
            let score = payload
                .and_then(|payload| text(payload, "score"))
                .and_then(|score| score.parse::<f64>().ok())
                .filter(|score| (0.0..=10.0).contains(score));
            Some((
                ListSearchResult {
                    media_type: Some(media_type.into()),
                    year: year(payload.and_then(|payload| payload.get("start_year"))),
                    score,
                    ..result(
                        ListKind::Watch,
                        title,
                        mal_url(&id.to_string()),
                        "MyAnimeList",
                    )
                },
                text(item, "image_url").map(str::to_owned),
            ))
        })
        .take(PER_SOURCE)
        .collect()
}

fn steam_found(body: &Value) -> Vec<Found> {
    let Some(items) = body.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_i64)?;
            let title = non_empty(clean(text(item, "name"), TITLE_MAX))
                .filter(|title| !title.ends_with(" Soundtrack"))?;
            let url = format!("https://store.steampowered.com/app/{id}/");
            Some((
                ListSearchResult {
                    media_type: Some("Game".into()),
                    ..result(ListKind::Play, title, url, "Steam")
                },
                text(item, "tiny_image").map(str::to_owned),
            ))
        })
        .take(PER_SOURCE)
        .collect()
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::routing::get;
    use serde_json::json;

    use super::*;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    #[tokio::test]
    async fn a_slow_poster_never_holds_up_the_titles() {
        let app = Router::new().route("/slow.png", get(std::future::pending::<()>));
        let poster = format!("http://posters.test:{}/slow.png", serve(app).await);
        let url = "https://example.com/game".into();
        let row = result(ListKind::Play, "Example Quest".into(), url, "Example");
        let started = Instant::now();
        let deadline = started + Duration::from_millis(100);
        let found = vec![(row, Some(poster))];
        let results = with_thumbnails(&safe_fetch(public_lookup()), found, deadline).await;
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(results[0].title, "Example Quest");
        assert_eq!(results[0].image, None);
    }

    #[test]
    fn imdb_keeps_films_and_series_with_their_type_year_and_a_small_poster() {
        let body = json!({ "d": [
            { "id": "tt0000001", "l": "Example Quest", "y": 2023, "qid": "tvSeries",
              "i": { "imageUrl": "https://m.media-amazon.com/images/M/poster._V1_.jpg" } },
            { "id": "tt0000002", "l": "Example Quest (Live)", "y": 2026, "qid": "musicVideo" },
            { "id": "nm0000003", "l": "Example Person", "qid": "movie" },
            { "id": "tt0000004", "l": "Example Film", "y": 1999, "qid": "movie" },
        ] });
        let found = imdb_found(&body);
        assert_eq!(found.len(), 2);
        let (first, poster) = &found[0];
        assert_eq!(first.url, "https://www.imdb.com/title/tt0000001/");
        assert_eq!(
            (
                first.kind,
                first.site.as_str(),
                first.media_type.as_deref(),
                first.year
            ),
            (ListKind::Watch, "IMDb", Some("TV series"), Some(2023))
        );
        assert_eq!(
            poster.as_deref(),
            Some("https://m.media-amazon.com/images/M/poster._V1_QL75_UX96_.jpg")
        );
        assert_eq!(found[1].0.media_type.as_deref(), Some("Film"));
    }

    #[test]
    fn myanimelist_reads_score_year_and_films() {
        let body = json!({ "categories": [{ "type": "anime", "items": [
            { "id": 52991, "name": "Example Quest", "image_url": "https://cdn.myanimelist.net/r/116x180/images/anime/1.jpg",
              "payload": { "media_type": "TV", "start_year": 2023, "score": "9.24" } },
            { "id": 199, "name": "Example Film", "payload": { "media_type": "Movie", "start_year": 2001, "score": "N/A" } },
        ] }] });
        let found = mal_found(&body);
        let (first, poster) = &found[0];
        assert_eq!(first.url, "https://myanimelist.net/anime/52991");
        assert_eq!(
            (first.media_type.as_deref(), first.year, first.score),
            (Some("Anime"), Some(2023), Some(9.24))
        );
        assert!(poster.is_some());
        assert_eq!(
            (found[1].0.media_type.as_deref(), found[1].0.score),
            (Some("Anime film"), None)
        );
    }

    #[test]
    fn igdb_puts_exact_titles_first_and_names_games_on_steam_by_their_steam_page() {
        let game = |name: &str, slug: &str, steam: Option<&str>| {
            json!({
                "name": name,
                "url": format!("https://www.igdb.com/games/{slug}"),
                "first_release_date": 1_600_000_000,
                "total_rating": 88.0,
                "cover": { "image_id": format!("co{slug}").replace('-', "") },
                "platforms": [{ "abbreviation": "PC" }, { "abbreviation": "Switch" }],
                "external_games": steam.map(|uid| json!([{ "external_game_source": 1, "uid": uid }])),
            })
        };
        let games = [
            game("Example Quest Deluxe", "example-quest-deluxe", None),
            game("Example Quest", "example-quest", Some("10")),
            game("Example Quest (Port)", "example-quest-port", Some("10")),
        ];
        let found = igdb_found(&games, "example quest");
        let rows: Vec<(&str, &str, &str)> = found
            .iter()
            .map(|(row, _)| (row.site.as_str(), row.title.as_str(), row.url.as_str()))
            .collect();
        assert_eq!(
            rows,
            [
                (
                    "Steam",
                    "Example Quest",
                    "https://store.steampowered.com/app/10/"
                ),
                (
                    "IGDB",
                    "Example Quest Deluxe",
                    "https://www.igdb.com/games/example-quest-deluxe"
                ),
            ]
        );
        let (quest, cover) = &found[0];
        assert_eq!(
            (quest.year, quest.score, quest.media_type.as_deref()),
            (Some(2020), Some(8.8), Some("PC, Switch"))
        );
        assert!(
            cover
                .as_deref()
                .is_some_and(|url| url.contains("images.igdb.com"))
        );
    }

    #[test]
    fn steam_results_are_games_capped_per_site() {
        let mut items: Vec<Value> = (1..=6)
            .map(|id| json!({ "id": id, "name": format!("Example Game {id}"), "tiny_image": "https://shared.example.com/capsule.jpg" }))
            .collect();
        items.insert(0, json!({ "id": 9, "name": "Example Game Soundtrack" }));
        let found = steam_found(&json!({ "items": items }));
        assert_eq!(found.len(), PER_SOURCE);
        assert_eq!(found[0].0.kind, ListKind::Play);
        assert_eq!(found[0].0.url, "https://store.steampowered.com/app/1/");
        assert!(steam_found(&json!({ "error": "nope" })).is_empty());
    }
}
