//! BoardGameGeek: board games for search and pasted links, read only through its XML API with the app's token; neither the query nor the link is stored or logged.

use std::cmp::Reverse;
use std::collections::HashSet;
use std::sync::LazyLock;
use std::time::Duration;

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use regex_lite::Regex;
use reqwest::header::{ACCEPT, AUTHORIZATION, HeaderMap, HeaderValue, USER_AGENT};
use reqwest::{Method, StatusCode};
use resvg::usvg::roxmltree::{Document, Node};
use sha2::{Digest, Sha256};
use solace_api_types::lists::{ListKind, ListLinkPreview, ListLinkSource, ListSearchResult};
use tokio::sync::Mutex;
use tokio::time::Instant;

use super::preview::{
    DESCRIPTION_MAX, FETCH_TIMEOUT, TITLE_MAX, clean, decode_entities, non_empty, pattern,
};
use super::search::plain;
use crate::integrations::safe_fetch::{SafeFetch, SafeRequest};
use crate::riftbound::cache::TtlCache;

const API_URL: &str = "https://boardgamegeek.com/xmlapi2";
const SITE: &str = "BoardGameGeek";
/// The most games one `thing` request answers for.
const LOOKUP_MAX: usize = 20;
/// A search names no popularity, so up to this many of the closest names are looked up, until a list is full, and ranked by how often they were rated.
const POOL: usize = 3 * LOOKUP_MAX;
const RESULTS_MAX: usize = 6;
/// A short word matches thousands of games, and twenty games' details carry every edition's name.
const XML_BYTES: usize = 4 << 20;
/// Every account shares one token, so this process starts requests one after another, at least this far apart.
const REQUEST_GAP: Duration = Duration::from_secs(1);
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const CACHE_BYTES: usize = 2 << 20;
/// More than a game's title, description and links take.
const GAME_BYTES: usize = 2048;

static GAME: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^/boardgame(?:expansion)?/([0-9]{1,9})(?:/|$)"));

/// The app's BoardGameGeek token, sent with every request.
pub struct Bgg {
    authorization: HeaderValue,
    api_url: String,
    /// When the last request started; held while one runs, so only one ever does.
    turn: Mutex<Option<Instant>>,
    /// Answers in memory only: a search's games under a digest of its text, one game under its id.
    searches: TtlCache<Vec<Game>>,
    games: TtlCache<Game>,
}

/// What the API says about a game.
#[derive(Debug, Clone, PartialEq)]
pub struct Game {
    id: u32,
    expansion: bool,
    title: String,
    description: Option<String>,
    year: Option<i32>,
    players: Option<String>,
    minutes: Option<i32>,
    score: Option<f64>,
    ratings: i32,
    thumbnail: Option<String>,
    image: Option<String>,
}

impl Bgg {
    /// `None` for a token no header can carry.
    pub fn new(token: &str) -> Option<Self> {
        Self::at(token, API_URL)
    }

    fn at(token: &str, api_url: &str) -> Option<Self> {
        let mut authorization = HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
        authorization.set_sensitive(true);
        Some(Self {
            authorization,
            api_url: api_url.into(),
            turn: Mutex::new(None),
            searches: TtlCache::new(CACHE_TTL, CACHE_BYTES),
            games: TtlCache::new(CACHE_TTL, CACHE_BYTES),
        })
    }

    /// `None` when BoardGameGeek gave no answer, which it does when asked too often.
    async fn get(&self, fetch: &SafeFetch, path: &str) -> Option<String> {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, self.authorization.clone());
        headers.insert(
            ACCEPT,
            HeaderValue::from_static("application/xml, text/xml"),
        );
        headers.insert(USER_AGENT, HeaderValue::from_static("Solace"));
        let request = SafeRequest {
            method: Method::GET,
            headers,
            timeout: FETCH_TIMEOUT,
            max_bytes: XML_BYTES,
            // The token must never follow a redirect to another host.
            max_redirects: 0,
            body: None,
        };
        let url = format!("{}/{path}", self.api_url);
        let mut last = self.turn.lock().await;
        if let Some(last) = *last {
            tokio::time::sleep_until(last + REQUEST_GAP).await;
        }
        *last = Some(Instant::now());
        let response = fetch.fetch(&url, &request).await.ok()?;
        // 202 only says the answer is still being made.
        if response.status != StatusCode::OK {
            tracing::debug!(
                status = response.status.as_u16(),
                "BoardGameGeek request refused"
            );
            return None;
        }
        String::from_utf8(response.body).ok()
    }

    async fn games(&self, fetch: &SafeFetch, ids: &[u32]) -> Option<Vec<Game>> {
        let mut games = Vec::new();
        let mut missing = Vec::new();
        for id in ids.iter().map(u32::to_string) {
            match self.games.get(&id) {
                Some(game) => games.push(game),
                None => missing.push(id),
            }
        }
        if !missing.is_empty() {
            let path = format!("thing?stats=1&id={}", missing.join(","));
            for game in read_games(&self.get(fetch, &path).await?)? {
                self.games
                    .insert(game.id.to_string(), GAME_BYTES, game.clone());
                games.push(game);
            }
        }
        Some(games)
    }

    async fn names(&self, fetch: &SafeFetch, kind: &str, keyword: &str) -> Option<Vec<Name>> {
        let term = utf8_percent_encode(keyword, NON_ALPHANUMERIC);
        let path = format!("search?type={kind}&query={term}");
        read_names(&self.get(fetch, &path).await?)
    }

    /// Games matching `keyword`: exact names first, then titles holding it before games only another edition's name matched, each the most rated first; `None` when BoardGameGeek did not answer.
    pub async fn search(&self, fetch: &SafeFetch, keyword: &str) -> Option<Vec<Game>> {
        let key = search_key(keyword);
        if let Some(games) = self.searches.get(&key) {
            return Some(games);
        }
        let games = self.look_up(fetch, keyword).await?;
        let weight = key.len() + GAME_BYTES * games.len();
        self.searches.insert(key, weight, games.clone());
        Some(games)
    }

    async fn look_up(&self, fetch: &SafeFetch, keyword: &str) -> Option<Vec<Game>> {
        let wanted = plain(keyword);
        // The search lists expansions as games too, and only their own search tells them apart.
        let names = self.names(fetch, "boardgame", keyword).await?;
        let expansions = self.names(fetch, "boardgameexpansion", keyword).await?;
        let matches = closest(names, &expansions, &wanted);
        let ids: Vec<u32> = matches.iter().map(|(id, _)| *id).collect();
        let mut games: Vec<Game> = Vec::new();
        for batch in ids.chunks(LOOKUP_MAX) {
            games.extend(self.games(fetch, batch).await?);
            games.retain(|game| !game.expansion);
            if games.len() >= RESULTS_MAX {
                break;
            }
        }
        games.sort_by_key(|game| {
            let exact = matches.contains(&(game.id, true));
            let titled = plain(&game.title).contains(&wanted);
            (!exact, !titled, Reverse(game.ratings))
        });
        games.truncate(RESULTS_MAX);
        Some(games)
    }

    /// The game or expansion a boardgamegeek.com link names.
    pub async fn game(&self, fetch: &SafeFetch, id: u32) -> Option<Game> {
        let games = self.games(fetch, &[id]).await?;
        games.into_iter().find(|game| game.id == id)
    }
}

/// One of the names a search matched.
struct Name {
    id: u32,
    /// The game's own title rather than another edition's.
    primary: bool,
    plain: String,
}

/// People also type ideas of their own into the search, so memory holds no readable copy of it.
fn search_key(keyword: &str) -> String {
    hex::encode(Sha256::digest(keyword.to_lowercase()))
}

/// `None` for an answer that is no list, such as an error page.
fn read_items<T>(xml: &str, read: impl Fn(Node<'_, '_>) -> Option<T>) -> Option<Vec<T>> {
    let document = Document::parse(xml).ok()?;
    let root = document.root_element();
    root.has_tag_name("items").then(|| {
        root.children()
            .filter(|node| node.has_tag_name("item"))
            .filter_map(read)
            .collect()
    })
}

fn read_names(xml: &str) -> Option<Vec<Name>> {
    read_items(xml, |item| {
        let name = child(item, "name")?;
        Some(Name {
            id: item.attribute("id")?.parse().ok()?,
            primary: name.attribute("type") == Some("primary"),
            plain: plain(name.attribute("value")?),
        })
    })
}

/// The ids worth looking up, and whether one of the game's names is exactly `wanted`: exact names, then titles, those starting with it and shorter ones first.
fn closest(names: Vec<Name>, expansions: &[Name], wanted: &str) -> Vec<(u32, bool)> {
    let expansions: HashSet<u32> = expansions.iter().map(|name| name.id).collect();
    let mut found: Vec<_> = names
        .into_iter()
        .filter(|name| !expansions.contains(&name.id))
        .map(|name| {
            let starts = name.plain.starts_with(wanted);
            let closeness = (!name.primary, !starts, name.plain.len());
            (name.plain != wanted, closeness, name.id)
        })
        .collect();
    found.sort_unstable();
    let mut listed = HashSet::new();
    found.retain(|(_, _, id)| listed.insert(*id));
    found
        .into_iter()
        .take(POOL)
        .map(|(other, _, id)| (id, !other))
        .collect()
}

fn child<'a, 'input>(item: Node<'a, 'input>, tag: &str) -> Option<Node<'a, 'input>> {
    item.children().find(|node| node.has_tag_name(tag))
}

fn value<'a>(item: Node<'a, '_>, tag: &str) -> Option<&'a str> {
    child(item, tag)?.attribute("value")
}

/// The API writes 0 for what it does not know.
fn number(item: Node<'_, '_>, tag: &str) -> Option<i32> {
    let number = value(item, tag)?.parse().ok()?;
    (number > 0).then_some(number)
}

fn link(item: Node<'_, '_>, tag: &str) -> Option<String> {
    let url = child(item, tag)?.text()?.trim();
    url.starts_with("https://").then(|| url.to_owned())
}

fn read_games(xml: &str) -> Option<Vec<Game>> {
    read_items(xml, read_game)
}

fn read_game(item: Node<'_, '_>) -> Option<Game> {
    let expansion = match item.attribute("type")? {
        "boardgame" => false,
        "boardgameexpansion" => true,
        _ => return None,
    };
    let primary = item
        .children()
        .find(|node| node.has_tag_name("name") && node.attribute("type") == Some("primary"))?;
    let ratings = item.descendants().find(|node| node.has_tag_name("ratings"));
    let average = ratings
        .and_then(|ratings| value(ratings, "average"))
        .and_then(|average| average.parse::<f64>().ok())
        .filter(|average| *average > 0.0 && *average <= 10.0);
    Some(Game {
        id: item.attribute("id")?.parse().ok()?,
        expansion,
        title: non_empty(clean(primary.attribute("value"), TITLE_MAX))?,
        // Escaped twice: once as XML, once as the HTML its pages show.
        description: child(item, "description")
            .and_then(|node| node.text())
            .and_then(opening),
        year: number(item, "yearpublished").filter(|year| *year <= 3000),
        players: players(item),
        minutes: number(item, "playingtime"),
        score: average.map(|average| (average * 10.0).round() / 10.0),
        ratings: ratings
            .and_then(|ratings| number(ratings, "usersrated"))
            .unwrap_or_default(),
        thumbnail: link(item, "thumbnail"),
        image: link(item, "image"),
    })
}

/// The start of a description, which mostly runs longer than an idea's note, up to its last whole sentence.
fn opening(description: &str) -> Option<String> {
    let full = clean(Some(&decode_entities(description)), usize::MAX);
    let mut start = clean(Some(&full), DESCRIPTION_MAX);
    if start.len() < full.len()
        && let Some(end) = start.rfind(". ")
    {
        start.truncate(end + 1);
    }
    non_empty(start)
}

/// "1–4 players, age 10+", or what of it is known.
fn players(item: Node<'_, '_>) -> Option<String> {
    let players = match (number(item, "minplayers"), number(item, "maxplayers")) {
        (Some(min), Some(max)) if min < max => Some(format!("{min}–{max} players")),
        (Some(1), _) | (None, Some(1)) => Some("1 player".into()),
        (Some(count), _) | (None, Some(count)) => Some(format!("{count} players")),
        (None, None) => None,
    };
    let age = number(item, "minage").map(|age| format!("age {age}+"));
    let known: Vec<String> = players.into_iter().chain(age).collect();
    non_empty(clean(Some(&known.join(", ")), 40))
}

/// The id of a boardgamegeek.com game or expansion page.
pub fn game_id(url: &url::Url) -> Option<u32> {
    if url.host_str()?.trim_start_matches("www.") != "boardgamegeek.com" {
        return None;
    }
    GAME.captures(url.path())?.get(1)?.as_str().parse().ok()
}

fn game_url(game: &Game) -> String {
    let page = if game.expansion {
        "boardgameexpansion"
    } else {
        "boardgame"
    };
    format!("https://boardgamegeek.com/{page}/{}", game.id)
}

/// A search row for a game, and the cover still to shrink for it.
pub fn search_result(game: Game) -> (ListSearchResult, Option<String>) {
    let row = ListSearchResult {
        kind: ListKind::Play,
        url: game_url(&game),
        title: game.title,
        site: SITE.into(),
        media_type: Some("Board game".into()),
        year: game.year,
        score: game.score,
        image: None,
    };
    (row, game.thumbnail)
}

/// What a pasted boardgamegeek.com link becomes, and the cover to show for it.
pub fn link_preview(game: Game) -> (ListLinkPreview, Option<String>) {
    let preview = ListLinkPreview {
        url: game_url(&game),
        source: ListLinkSource::Bgg,
        kind: Some(ListKind::Play),
        title: game.title,
        description: game.description,
        site_name: Some(SITE.into()),
        score: game.score,
        year: game.year,
        media_type: game.players.or_else(|| Some("Board game".into())),
        episodes: None,
        runtime_minutes: game.minutes,
        ingredients: Vec::new(),
        servings: None,
        image: None,
        imdb_id: None,
        english_title: None,
        anime: false,
        related: Vec::new(),
        steps: Vec::new(),
    };
    (preview, game.image.or(game.thumbnail))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::Router;
    use axum::extract::RawQuery;
    use axum::http::{HeaderMap as Headers, StatusCode};
    use axum::response::{IntoResponse, Redirect};
    use axum::routing::get as route;

    use super::*;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    fn thing(id: u32, kind: &str, title: &str, ratings: u32) -> String {
        format!(
            r#"<item type="{kind}" id="{id}">
                <thumbnail>https://images.example.com/{id}-small.jpg</thumbnail>
                <image>https://images.example.com/{id}.jpg</image>
                <name type="alternate" sortindex="1" value="Voorbeeldspel"/>
                <name type="primary" sortindex="1" value="{title}"/>
                <description>Build a habitat.&amp;#10;&amp;#10;Score &amp;quot;wildlife&amp;quot; &amp;amp; more.</description>
                <yearpublished value="2021"/><minplayers value="1"/><maxplayers value="4"/>
                <playingtime value="45"/><minplaytime value="30"/><minage value="10"/>
                <statistics page="1"><ratings>
                    <usersrated value="{ratings}"/><average value="7.94523"/><averageweight value="1.8"/>
                    <ranks><rank type="subtype" value="60" bayesaverage="7.7"/></ranks>
                </ratings></statistics>
            </item>"#
        )
    }

    fn items(items: &[String]) -> String {
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?><items termsofuse="https://boardgamegeek.com/xmlapi/termsofuse">{}</items>"#,
            items.concat()
        )
    }

    fn found(id: u32, title: &str) -> String {
        format!(
            r#"<item type="boardgame" id="{id}"><name type="primary" value="{title}"/><yearpublished value="2021"/></item>"#
        )
    }

    #[test]
    fn a_game_page_becomes_a_play_idea_with_its_players_time_and_score() {
        let mut games =
            read_games(&items(&[thing(7, "boardgame", "Example Habitat", 900)])).unwrap();
        let (preview, cover) = link_preview(games.remove(0));
        assert_eq!(preview.url, "https://boardgamegeek.com/boardgame/7");
        assert_eq!(
            (preview.source, preview.kind),
            (ListLinkSource::Bgg, Some(ListKind::Play))
        );
        assert_eq!(preview.title, "Example Habitat");
        assert_eq!(
            preview.description.as_deref(),
            Some("Build a habitat. Score \"wildlife\" & more.")
        );
        assert_eq!(
            (preview.year, preview.score, preview.runtime_minutes),
            (Some(2021), Some(7.9), Some(45))
        );
        assert_eq!(preview.media_type.as_deref(), Some("1–4 players, age 10+"));
        assert_eq!(cover.as_deref(), Some("https://images.example.com/7.jpg"));
    }

    #[test]
    fn a_game_the_api_knows_little_about_shows_nothing_made_up() {
        let bare = r#"<item type="boardgame" id="8"><name type="primary" value="Example Bare"/>
            <image>http://images.example.com/insecure.jpg</image><description/>
            <yearpublished value="0"/><minplayers value="0"/><maxplayers value="0"/><playingtime value="0"/><minage value="0"/>
            <statistics page="1"><ratings><usersrated value="0"/><average value="0"/></ratings></statistics></item>"#;
        let mut games = read_games(&items(&[bare.into()])).unwrap();
        let (preview, cover) = link_preview(games.remove(0));
        assert_eq!(
            (preview.year, preview.score, preview.runtime_minutes),
            (None, None, None)
        );
        assert_eq!((preview.description, cover), (None, None));
        assert_eq!(preview.media_type.as_deref(), Some("Board game"));
    }

    #[test]
    fn a_long_description_ends_on_a_whole_sentence() {
        let long = format!("Place a tile. Score é. {}", "and draw ".repeat(100));
        assert_eq!(opening(&long).as_deref(), Some("Place a tile. Score é."));
        assert_eq!(
            opening("Place a tile. Then").as_deref(),
            Some("Place a tile. Then")
        );
        assert_eq!(opening(&"é".repeat(900)), Some("é".repeat(DESCRIPTION_MAX)));
    }

    #[test]
    fn player_counts_read_naturally() {
        let line = |min: u32, max: u32, age: u32| {
            let xml = format!(
                r#"<item><minplayers value="{min}"/><maxplayers value="{max}"/><minage value="{age}"/></item>"#
            );
            players(Document::parse(&xml).unwrap().root_element())
        };
        assert_eq!(line(2, 2, 0).as_deref(), Some("2 players"));
        assert_eq!(line(1, 1, 12).as_deref(), Some("1 player, age 12+"));
        assert_eq!(line(3, 0, 0).as_deref(), Some("3 players"));
        assert_eq!(line(0, 0, 8).as_deref(), Some("age 8+"));
        assert_eq!(line(0, 0, 0), None);
    }

    #[test]
    fn hostile_or_broken_xml_is_no_game() {
        let bomb = r#"<!DOCTYPE items [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><items><item type="boardgame" id="1"><name type="primary" value="&b;"/></item></items>"#;
        for xml in [bomb, "<items><item", "", "<html>Just a moment</html>"] {
            assert_eq!(read_games(xml), None);
            assert!(read_names(xml).is_none());
        }
        assert_eq!(read_games(r#"<items total="0"/>"#), Some(Vec::new()));
    }

    #[test]
    fn only_game_pages_are_read_through_the_api() {
        let id = |raw: &str| game_id(&url::Url::parse(raw).unwrap());
        assert_eq!(
            id("https://boardgamegeek.com/boardgame/295947/cascadia"),
            Some(295_947)
        );
        assert_eq!(
            id("https://www.boardgamegeek.com/boardgameexpansion/12"),
            Some(12)
        );
        assert_eq!(id("https://boardgamegeek.com/boardgame/12abc"), None);
        assert_eq!(id("https://boardgamegeek.com/boardgamedesigner/12"), None);
        assert_eq!(id("https://boardgamegeek.example.com/boardgame/12"), None);
    }

    #[test]
    fn the_closest_names_are_looked_up_once_each_without_expansions() {
        let names = |rows: &[String]| read_names(&items(rows)).unwrap();
        let mut rows: Vec<String> = (100..200)
            .map(|id| found(id, &format!("The Long Example Saga {id}")))
            .collect();
        rows.push(found(5, "Example").replace("primary", "alternate"));
        rows.push(found(4, "Example Deluxe").replace("primary", "alternate"));
        rows.push(found(3, "Example: Second Edition"));
        rows.push(found(2, "EXAMPLE!"));
        rows.push(found(2, "Example Anniversary"));
        rows.push(found(1, "Example: More Rooms"));
        let expansions = names(&[found(1, "Example: More Rooms")]);
        let ids = closest(names(&rows), &expansions, "example");
        assert_eq!(ids.len(), POOL);
        assert_eq!(ids[..4], [(2, true), (5, true), (3, false), (100, false)]);
        assert!(!ids.iter().any(|(id, _)| *id == 1));
    }

    #[tokio::test]
    async fn search_ranks_titles_by_ratings_and_leaves_expansions_out() {
        let app = Router::new()
            .route(
                "/xmlapi2/search",
                route(|headers: Headers, RawQuery(query): RawQuery| async move {
                    let bearer = headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok());
                    if bearer != Some("Bearer example-token") {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    match query.as_deref() {
                        Some("type=boardgame&query=example%20%26%20co") => items(&[
                            found(1, "Example &amp; Co: Dice"),
                            found(2, "Example &amp; Co: Cards"),
                            found(3, "Example &amp; Co: More Rooms"),
                            found(4, "Example &amp; Co"),
                            found(5, "Chequers: Example &amp; Co").replace("primary", "alternate"),
                            found(6, "Example &amp; Co: Promo"),
                        ])
                        .into_response(),
                        Some("type=boardgameexpansion&query=example%20%26%20co") => {
                            items(&[found(3, "Example &amp; Co: More Rooms")]).into_response()
                        }
                        _ => StatusCode::BAD_REQUEST.into_response(),
                    }
                }),
            )
            .route(
                "/xmlapi2/thing",
                route(|RawQuery(query): RawQuery| async move {
                    if query.as_deref() != Some("stats=1&id=4,1,2,6,5") {
                        return StatusCode::BAD_REQUEST.into_response();
                    }
                    items(&[
                        thing(1, "boardgame", "Example &amp; Co: Dice", 50),
                        thing(2, "boardgame", "Example &amp; Co: Cards", 5000),
                        thing(4, "boardgame", "Example &amp; Co", 10),
                        thing(5, "boardgame", "Chequers", 90000),
                        thing(6, "boardgameexpansion", "Example &amp; Co: Promo", 9000),
                    ])
                    .into_response()
                }),
            );
        let base = format!("http://bgg.test:{}/xmlapi2", serve(app).await);
        let bgg = Bgg::at("example-token", &base).unwrap();
        let fetch = safe_fetch(public_lookup());

        let started = Instant::now();
        let games = bgg.search(&fetch, "example & co").await.unwrap();
        assert!(
            started.elapsed() >= REQUEST_GAP * 2,
            "one request at a time"
        );
        let ids: Vec<u32> = games.iter().map(|game| game.id).collect();
        assert_eq!(ids, [4, 2, 1, 5]);
        assert_eq!(bgg.searches.get("example & co"), None, "no readable text");
        assert!(bgg.searches.get(&search_key("Example & Co")).is_some());
        let (row, cover) = search_result(games.into_iter().next().unwrap());
        assert_eq!(
            (row.site.as_str(), row.title.as_str(), row.url.as_str()),
            (
                "BoardGameGeek",
                "Example & Co",
                "https://boardgamegeek.com/boardgame/4"
            )
        );
        assert_eq!(row.media_type.as_deref(), Some("Board game"));
        assert_eq!(
            cover.as_deref(),
            Some("https://images.example.com/4-small.jpg")
        );

        let refused = Bgg::at("old-token", &base).unwrap();
        assert_eq!(refused.search(&fetch, "example & co").await, None);
        assert!(Bgg::new("broken\ntoken").is_none());
    }

    #[tokio::test]
    async fn answers_are_reused_and_a_refusal_is_no_empty_answer() {
        let asked = Arc::new(AtomicUsize::new(0));
        let counted = asked.clone();
        let app = Router::new().route(
            "/xmlapi2/thing",
            route(move |RawQuery(query): RawQuery| async move {
                counted.fetch_add(1, Ordering::SeqCst);
                if query.as_deref() == Some("stats=1&id=7") {
                    items(&[thing(7, "boardgame", "Example Habitat", 900)]).into_response()
                } else {
                    StatusCode::ACCEPTED.into_response()
                }
            }),
        );
        let base = format!("http://bgg.test:{}/xmlapi2", serve(app).await);
        let bgg = Bgg::at("example-token", &base).unwrap();
        let fetch = safe_fetch(public_lookup());
        for _ in 0..2 {
            assert_eq!(bgg.game(&fetch, 7).await.unwrap().title, "Example Habitat");
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert_eq!(bgg.games(&fetch, &[7, 8]).await, None);
        bgg.searches.insert(search_key("example"), 1, Vec::new());
        assert_eq!(bgg.search(&fetch, "Example").await, Some(Vec::new()));
        assert_eq!(asked.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn the_token_never_follows_a_redirect() {
        let app = Router::new()
            .route(
                "/xmlapi2/thing",
                route(|| async { Redirect::temporary("/elsewhere") }),
            )
            .route(
                "/elsewhere",
                route(|| async { items(&[thing(9, "boardgame", "Example", 1)]) }),
            );
        let base = format!("http://bgg.test:{}/xmlapi2", serve(app).await);
        let bgg = Bgg::at("example-token", &base).unwrap();
        assert_eq!(bgg.game(&safe_fetch(public_lookup()), 9).await, None);
    }
}
