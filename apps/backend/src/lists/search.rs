//! Title search for adding ideas: IMDb and MyAnimeList for watch ideas and Steam for games; the query is neither stored nor logged.

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::header::HeaderMap;
use serde_json::Value;
use solace_api_types::lists::{ListKind, ListSearchResult};
use tokio::task::JoinSet;

use super::preview::{TITLE_MAX, clean, non_empty, thumbnail};
use super::watch::{IMDB_ID, IMDB_SEARCH, MAL_SEARCH, json, mal_url};
use crate::integrations::safe_fetch::SafeFetch;

const STEAM_SEARCH: &str = "https://store.steampowered.com/api/storesearch/";
const PER_SOURCE: usize = 4;
const IMDB_TYPES: [(&str, &str); 5] = [
    ("tvSeries", "TV series"),
    ("tvMiniSeries", "Mini-series"),
    ("movie", "Film"),
    ("tvMovie", "TV film"),
    ("tvSpecial", "TV special"),
];

/// A result and the poster still to shrink for it.
type Found = (ListSearchResult, Option<String>);

/// Searches the three sites at once; a site that fails only leaves its results out.
pub async fn search(fetch: &SafeFetch, query: &str) -> Vec<ListSearchResult> {
    let keyword: String = query.trim().chars().take(100).collect();
    let encoded = utf8_percent_encode(&keyword, NON_ALPHANUMERIC).to_string();
    let imdb_url = format!("{IMDB_SEARCH}{encoded}.json");
    let mal_url = format!("{MAL_SEARCH}?type=anime&v=1&keyword={encoded}");
    let steam_url = format!("{STEAM_SEARCH}?term={encoded}&l=english&cc=US");
    let (imdb, mal, steam) = tokio::join!(
        json(fetch, &imdb_url, "application/json", HeaderMap::new()),
        json(fetch, &mal_url, "application/json", HeaderMap::new()),
        json(fetch, &steam_url, "application/json", HeaderMap::new()),
    );
    let mut found = merge_same_shows(
        imdb.as_ref().map(imdb_found).unwrap_or_default(),
        mal.as_ref().map(mal_found).unwrap_or_default(),
    );
    found.extend(steam.as_ref().map(steam_found).unwrap_or_default());
    with_thumbnails(fetch, found).await
}

async fn with_thumbnails(fetch: &SafeFetch, found: Vec<Found>) -> Vec<ListSearchResult> {
    let mut posters = JoinSet::new();
    for (index, (_, poster)) in found.iter().enumerate() {
        if let Some(url) = poster.clone() {
            let fetch = fetch.clone();
            posters.spawn(async move { (index, thumbnail(&fetch, &url).await) });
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

/// An anime IMDb and MyAnimeList both list becomes one MyAnimeList result in IMDb's place; adding it links IMDb again.
fn merge_same_shows(imdb: Vec<Found>, mal: Vec<Found>) -> Vec<Found> {
    let mut merged = imdb;
    let mut rest = Vec::new();
    for (anime, poster) in mal {
        let same = merged
            .iter_mut()
            .find(|(show, _)| show.site == "IMDb" && same_show(show, &anime));
        match same {
            Some(slot) => {
                let poster = poster.or_else(|| slot.1.take());
                *slot = (anime, poster);
            }
            None => rest.push((anime, poster)),
        }
    }
    merged.extend(rest);
    merged
}

/// Same title, ignoring case and punctuation, and the same known year.
fn same_show(a: &ListSearchResult, b: &ListSearchResult) -> bool {
    let plain = |title: &str| -> String {
        title
            .chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    };
    a.year.is_some() && a.year == b.year && plain(&a.title) == plain(&b.title)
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
    use serde_json::json;

    use super::*;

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
    fn an_anime_on_both_sites_is_one_myanimelist_result_in_imdbs_place() {
        let imdb = imdb_found(&json!({ "d": [
            { "id": "tt0000001", "l": "Example Quest!", "y": 2014, "qid": "tvSeries",
              "i": { "imageUrl": "https://m.media-amazon.com/images/M/poster._V1_.jpg" } },
            { "id": "tt0000002", "l": "Example Quest", "y": 1989, "qid": "movie" },
        ] }));
        let mal = mal_found(&json!({ "categories": [{ "items": [
            { "id": 7, "name": "Example quest!", "payload": { "start_year": 2014, "score": "7.49" } },
            { "id": 8, "name": "Example Quest Recap", "payload": { "start_year": 2014 } },
        ] }] }));
        let merged = merge_same_shows(imdb, mal);
        let sites: Vec<(&str, &str)> = merged
            .iter()
            .map(|(show, _)| (show.site.as_str(), show.title.as_str()))
            .collect();
        assert_eq!(
            sites,
            [
                ("MyAnimeList", "Example quest!"),
                ("IMDb", "Example Quest"),
                ("MyAnimeList", "Example Quest Recap"),
            ]
        );
        assert_eq!(merged[0].0.score, Some(7.49));
        assert!(
            merged[0]
                .1
                .as_deref()
                .is_some_and(|poster| poster.contains("media-amazon"))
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
