//! What a pasted link says about itself: read through `SafeFetch`, with its image re-encoded here; neither the link nor the page is stored or logged.

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::LazyLock;
use std::time::Duration;

use base64::Engine;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, Limits};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use regex_lite::Regex;
use reqwest::Method;
use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE, HeaderMap, HeaderName, HeaderValue, USER_AGENT};
use serde_json::Value;
use solace_api_types::lists::{ListKind, ListLinkPreview, ListLinkSource, ListRelatedLink};
use url::Url;

use super::bgg::{self, Bgg};
use super::igdb::{self, Igdb};
use super::watch;
use crate::error::AppError;
use crate::integrations::safe_fetch::{
    BROWSER_USER_AGENT, SafeFetch, SafeFetchError, SafeRequest, SafeResponse,
};

pub(super) const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_REDIRECTS: usize = 5;
const PAGE_BYTES: usize = 4 << 20;
const IMAGE_BYTES: usize = 10 << 20;
const IMAGE_MAX_SIDE: u32 = 8000;
/// Sharp on a high-density screen at the largest size an idea's picture is shown.
const IMAGE_WIDTH: u32 = 720;
const IMAGE_HEIGHT: u32 = 1080;
const THUMBNAIL_WIDTH: u32 = 96;
const THUMBNAIL_HEIGHT: u32 = 144;
/// A picture this long as a `data:` URL still fits in a sealed idea beside its notes.
const IMAGE_BUDGET: usize = 280_000;
/// Each step is tried in turn until the picture fits the budget: a share of the size and a WebP quality.
const IMAGE_STEPS: [(u32, f32); 3] = [(4, 78.0), (3, 72.0), (2, 65.0)];
pub(super) const TITLE_MAX: usize = 300;
pub(super) const DESCRIPTION_MAX: usize = 600;
const INGREDIENT_MAX: usize = 200;
const INGREDIENTS_MAX: usize = 40;
const STEP_MAX: usize = 1000;
const STEPS_MAX: usize = 40;
const IMDB_GRAPHQL: &str = "https://caching.graphql.imdb.com/";

static IMDB_TITLE: LazyLock<Regex> = LazyLock::new(|| pattern(r"/title/(tt[0-9]{5,10})"));
static META_TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)<meta\s[^>]*>"));
static ATTRIBUTE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')"#));
static TITLE_TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?is)<title[^>]*>(.*?)</title>"));
static JSON_LD: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?is)<script[^>]*type\s*=\s*["']application/ld\+json["'][^>]*>(.*?)</script>"#)
});
static MAL_SCORE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"itemprop="ratingValue"[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*<"#));
static MAL_EPISODES: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?s)<span class="dark_text">Episodes:</span>\s*([0-9]+)"#));
static MAL_TYPE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?s)<span class="dark_text">Type:</span>\s*(?:<a[^>]*>)?\s*([A-Za-z ]+?)\s*<"#)
});
static MAL_AIRED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r#"(?s)<span class="dark_text">(?:Aired|Published):</span>[^<]*?([0-9]{4})"#)
});
static MAL_ENGLISH: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?s)<span class="dark_text">English:</span>\s*([^<]+?)\s*<"#));
static ISO_DURATION: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^P(?:([0-9]+)D)?(?:T(?:([0-9]+)H)?(?:([0-9]+)M)?(?:[0-9.]+S)?)?$"));
static ENTITY: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);"));
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"<[^>]*>"));

#[allow(clippy::panic)]
pub(super) fn pattern(source: &str) -> Regex {
    Regex::new(source).unwrap_or_else(|error| panic!("list preview pattern: {error}"))
}

fn unreadable() -> AppError {
    AppError::field("That page could not be read.", "url")
}

fn fetch_error(error: SafeFetchError) -> AppError {
    let message = match error {
        SafeFetchError::InvalidUrl | SafeFetchError::UnsupportedScheme => {
            "Paste a web link that starts with http or https."
        }
        SafeFetchError::PrivateNetworkHost => "Links to private networks are not allowed.",
        SafeFetchError::Timeout => "That page took too long to answer.",
        SafeFetchError::ResponseTooLarge => "That page is too large to read.",
        SafeFetchError::TooManyRedirects
        | SafeFetchError::RedirectWithoutLocation
        | SafeFetchError::RequestFailed => "That page could not be read.",
    };
    tracing::debug!(reason = %error, "List link preview fetch failed");
    AppError::field(message, "url")
}

async fn get(
    fetch: &SafeFetch,
    url: &str,
    accept: &'static str,
    max_bytes: usize,
    extra: &[(&'static str, &'static str)],
) -> Result<SafeResponse, AppError> {
    let mut headers = HeaderMap::new();
    for (name, value) in extra {
        headers.insert(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
    get_with(fetch, url, accept, max_bytes, headers).await
}

/// A GET through `SafeFetch` with the browser headers pages expect, beside the caller's own.
pub(super) async fn get_with(
    fetch: &SafeFetch,
    url: &str,
    accept: &'static str,
    max_bytes: usize,
    mut headers: HeaderMap,
) -> Result<SafeResponse, AppError> {
    headers.insert(USER_AGENT, HeaderValue::from_static(BROWSER_USER_AGENT));
    headers.insert(ACCEPT, HeaderValue::from_static(accept));
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("en-US,en;q=0.9"));
    let request = SafeRequest {
        method: Method::GET,
        headers,
        timeout: FETCH_TIMEOUT,
        max_bytes,
        max_redirects: MAX_REDIRECTS,
        body: None,
    };
    let response = fetch.fetch(url, &request).await.map_err(fetch_error)?;
    if !response.status.is_success() {
        return Err(unreadable());
    }
    Ok(response)
}

/// Reads the link and its image; a missing or broken image only leaves `image` empty.
pub async fn preview(
    fetch: &SafeFetch,
    igdb: Option<&Igdb>,
    bgg: Option<&Bgg>,
    raw_url: &str,
) -> Result<ListLinkPreview, AppError> {
    let url = Url::parse(raw_url.trim()).map_err(|_| fetch_error(SafeFetchError::InvalidUrl))?;
    let read = async {
        if let Some(id) = imdb_title(&url) {
            return imdb(fetch, &id).await;
        }
        if let Some(slug) = igdb::slug(&url) {
            // igdb.com pages challenge servers, so a game is read only through the API.
            let game = match igdb {
                Some(igdb) => igdb.game(fetch, &slug).await,
                None => None,
            };
            return game
                .as_ref()
                .and_then(igdb::link_preview)
                .ok_or_else(unreadable);
        }
        if let Some(id) = bgg::game_id(&url) {
            // boardgamegeek.com refuses page requests from servers, so a game is read only through the API.
            let game = match bgg {
                Some(bgg) => bgg.game(fetch, id).await,
                None => None,
            };
            return game.map(bgg::link_preview).ok_or_else(unreadable);
        }
        let page = get(
            fetch,
            url.as_str(),
            "text/html,application/xhtml+xml",
            PAGE_BYTES,
            &[],
        )
        .await?;
        Ok(read_page(&url, &String::from_utf8_lossy(&page.body)))
    };
    let steam = async {
        match (igdb, igdb::steam_app(&url)) {
            (Some(igdb), Some(app_id)) => igdb.steam_game(fetch, &app_id).await,
            _ => None,
        }
    };
    let (read, steam) = tokio::join!(read, steam);
    let (mut preview, mut image_url) = read?;
    if let Some(game) = steam {
        if let Some(url) = igdb::igdb_url(&game) {
            preview.related.push(ListRelatedLink {
                label: "IGDB".into(),
                url,
            });
        }
        preview.year = preview.year.or(igdb::year(&game));
        // Steam's page offers a small wide banner; the cover is portrait and sharp.
        image_url = igdb::cover(&game, "t_1080p").or(image_url);
    }
    let picture = async {
        match image_url {
            Some(image_url) => image(fetch, &image_url).await,
            None => None,
        }
    };
    let (mut picture, ()) = tokio::join!(picture, watch::link_related(fetch, &mut preview));
    // MyAnimeList's pictures are at most 425 pixels wide; IMDb's poster of the same anime is sharp.
    if let (ListLinkSource::Myanimelist, Some(id)) = (preview.source, preview.imdb_id.as_deref()) {
        picture = imdb_poster(fetch, id).await.or(picture);
    }
    preview.image = picture;
    Ok(preview)
}

async fn imdb_poster(fetch: &SafeFetch, id: &str) -> Option<String> {
    let (_, poster) = imdb(fetch, id).await.ok()?;
    image(fetch, &poster?).await
}

fn host(url: &Url) -> String {
    url.host_str()
        .unwrap_or_default()
        .trim_start_matches("www.")
        .to_ascii_lowercase()
}

fn imdb_title(url: &Url) -> Option<String> {
    let host = host(url);
    if host != "imdb.com" && !host.ends_with(".imdb.com") {
        return None;
    }
    IMDB_TITLE
        .captures(url.path())
        .and_then(|captures| captures.get(1))
        .map(|id| id.as_str().to_owned())
}

/// IMDb answers page requests from servers with a challenge, so titles come from the GraphQL endpoint its own pages use.
async fn imdb(fetch: &SafeFetch, id: &str) -> Result<(ListLinkPreview, Option<String>), AppError> {
    let query = format!(
        "{{ title(id: \"{id}\") {{ titleText {{ text }} releaseYear {{ year }} titleType {{ text }} ratingsSummary {{ aggregateRating }} primaryImage {{ url }} runtime {{ seconds }} episodes {{ episodes(first: 1) {{ total }} }} plot {{ plotText {{ plainText }} }} genres {{ genres {{ text }} }} countriesOfOrigin {{ countries {{ id }} }} }} }}"
    );
    let url = format!(
        "{IMDB_GRAPHQL}?query={}",
        utf8_percent_encode(&query, NON_ALPHANUMERIC)
    );
    let response = get(
        fetch,
        &url,
        "application/json",
        PAGE_BYTES,
        &[("x-imdb-client-name", "imdb-web-next-localized")],
    )
    .await?;
    let body: Value = serde_json::from_slice(&response.body).map_err(|_| unreadable())?;
    let title = body.pointer("/data/title").ok_or_else(unreadable)?;
    let name = clean(text_at(title, "/titleText/text"), TITLE_MAX);
    if name.is_empty() {
        return Err(unreadable());
    }
    let image_url = text_at(title, "/primaryImage/url")
        .map(|poster| poster.replace("._V1_.", &format!("._V1_QL90_UX{IMAGE_WIDTH}_.")));
    Ok((
        ListLinkPreview {
            url: format!("https://www.imdb.com/title/{id}/"),
            source: ListLinkSource::Imdb,
            kind: Some(ListKind::Watch),
            title: name,
            description: non_empty(clean(
                text_at(title, "/plot/plotText/plainText"),
                DESCRIPTION_MAX,
            )),
            site_name: Some("IMDb".into()),
            score: title
                .pointer("/ratingsSummary/aggregateRating")
                .and_then(Value::as_f64),
            year: int_at(title, "/releaseYear/year"),
            media_type: non_empty(clean(text_at(title, "/titleType/text"), 40)),
            episodes: int_at(title, "/episodes/episodes/total").filter(|total| *total > 0),
            runtime_minutes: int_at(title, "/runtime/seconds").map(|seconds| seconds / 60),
            ingredients: Vec::new(),
            servings: None,
            image: None,
            imdb_id: Some(id.to_owned()),
            english_title: None,
            anime: is_anime(title),
            related: Vec::new(),
            steps: Vec::new(),
        },
        image_url,
    ))
}

/// IMDb has no anime flag; Japanese animation is what MyAnimeList lists.
fn is_anime(title: &Value) -> bool {
    let listed = |pointer: &str, key: &str, wanted: &str| {
        title
            .pointer(pointer)
            .and_then(Value::as_array)
            .is_some_and(|entries| {
                entries
                    .iter()
                    .any(|entry| text_at(entry, key) == Some(wanted))
            })
    };
    listed("/genres/genres", "/text", "Animation")
        && listed("/countriesOfOrigin/countries", "/id", "JP")
}

fn text_at<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value.pointer(pointer).and_then(Value::as_str)
}

fn int_at(value: &Value, pointer: &str) -> Option<i32> {
    value
        .pointer(pointer)
        .and_then(Value::as_i64)
        .and_then(|number| i32::try_from(number).ok())
}

/// The page's metadata, and the image to show for it.
fn read_page(url: &Url, html: &str) -> (ListLinkPreview, Option<String>) {
    let meta = meta_tags(html);
    let first = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| meta.get(*key))
            .map(String::as_str)
    };
    let documents = json_ld(html);
    let recipe = documents
        .iter()
        .find_map(|document| find_typed(document, &["Recipe"]));
    let host = host(url);
    let is_myanimelist = host == "myanimelist.net";
    let title = recipe
        .and_then(|recipe| recipe.get("name").and_then(Value::as_str))
        .or_else(|| first(&["og:title", "twitter:title"]))
        .map(str::to_owned)
        .or_else(|| {
            TITLE_TAG
                .captures(html)
                .and_then(|captures| captures.get(1))
                .map(|title| decode_entities(title.as_str()))
        })
        .map(|title| clean(Some(&title), TITLE_MAX))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| host.clone());
    let og_type = first(&["og:type"]).unwrap_or_default().to_ascii_lowercase();
    let kind = if is_myanimelist {
        url.path().starts_with("/anime/").then_some(ListKind::Watch)
    } else {
        infer_kind(&host, &og_type, recipe.is_some(), &documents)
    };
    let image_url = recipe
        .and_then(|recipe| recipe.get("image").and_then(image_of))
        .or_else(|| {
            first(&[
                "og:image:secure_url",
                "og:image",
                "twitter:image",
                "twitter:image:src",
            ])
            .map(str::to_owned)
        })
        .and_then(|image| url.join(&image).ok())
        .map(String::from);
    let ingredients: Vec<String> = recipe
        .and_then(|recipe| recipe.get("recipeIngredient"))
        .and_then(Value::as_array)
        .map(|lines| {
            lines
                .iter()
                .filter_map(Value::as_str)
                .map(|line| clean(Some(&decode_entities(line)), INGREDIENT_MAX))
                .filter(|line| !line.is_empty())
                .take(INGREDIENTS_MAX)
                .collect()
        })
        .unwrap_or_default();
    let mut preview = ListLinkPreview {
        url: url.to_string(),
        source: if is_myanimelist {
            ListLinkSource::Myanimelist
        } else {
            ListLinkSource::Web
        },
        kind,
        title,
        description: non_empty(clean(
            first(&["og:description", "description", "twitter:description"]),
            DESCRIPTION_MAX,
        )),
        site_name: non_empty(clean(first(&["og:site_name"]), 80))
            .or_else(|| non_empty(host.clone())),
        score: None,
        year: None,
        media_type: None,
        episodes: None,
        runtime_minutes: recipe
            .and_then(|recipe| {
                ["totalTime", "cookTime", "prepTime"]
                    .iter()
                    .find_map(|key| recipe.get(*key).and_then(Value::as_str))
            })
            .and_then(iso_minutes),
        ingredients,
        servings: recipe
            .and_then(|recipe| recipe.get("recipeYield"))
            .and_then(servings),
        image: None,
        imdb_id: None,
        english_title: None,
        anime: false,
        related: Vec::new(),
        steps: recipe
            .and_then(|recipe| recipe.get("recipeInstructions"))
            .map(|instructions| {
                let mut steps = Vec::new();
                recipe_steps(instructions, &mut steps);
                steps
            })
            .unwrap_or_default(),
    };
    if is_myanimelist {
        let capture = |pattern: &Regex| {
            pattern
                .captures(html)
                .and_then(|captures| captures.get(1))
                .map(|value| value.as_str().trim().to_owned())
        };
        preview.score = capture(&MAL_SCORE).and_then(|score| score.parse().ok());
        preview.episodes = capture(&MAL_EPISODES).and_then(|episodes| episodes.parse().ok());
        preview.media_type = capture(&MAL_TYPE).filter(|kind| !kind.is_empty() && kind.len() <= 40);
        preview.year = capture(&MAL_AIRED).and_then(|year| year.parse().ok());
        preview.english_title = capture(&MAL_ENGLISH)
            .map(|english| clean(Some(&decode_entities(&english)), TITLE_MAX))
            .filter(|english| !english.is_empty() && *english != preview.title);
        preview.site_name = Some("MyAnimeList".into());
    }
    (preview, image_url)
}

const GAME_HOSTS: [&str; 9] = [
    "store.steampowered.com",
    "steamcommunity.com",
    "nintendo.com",
    "playstation.com",
    "store.playstation.com",
    "xbox.com",
    "itch.io",
    "gog.com",
    "store.epicgames.com",
];
const PLACE_HOSTS: [&str; 6] = [
    "maps.apple.com",
    "maps.google.com",
    "openstreetmap.org",
    "tripadvisor.com",
    "yelp.com",
    "eventbrite.com",
];
const PLACE_TYPES: [&str; 8] = [
    "Event",
    "Restaurant",
    "FoodEstablishment",
    "LocalBusiness",
    "TouristAttraction",
    "Museum",
    "Park",
    "Place",
];

fn infer_kind(
    host: &str,
    og_type: &str,
    has_recipe: bool,
    documents: &[Value],
) -> Option<ListKind> {
    let matches_host = |hosts: &[&str]| {
        hosts
            .iter()
            .any(|known| host == *known || host.ends_with(&format!(".{known}")))
    };
    let typed = |types: &[&str]| {
        documents
            .iter()
            .any(|document| find_typed(document, types).is_some())
    };
    if has_recipe {
        Some(ListKind::Cook)
    } else if og_type.starts_with("video.") || typed(&["Movie", "TVSeries", "TVSeason"]) {
        Some(ListKind::Watch)
    } else if matches_host(&GAME_HOSTS) || og_type == "game" || typed(&["VideoGame"]) {
        Some(ListKind::Play)
    } else if matches_host(&PLACE_HOSTS)
        || (host.starts_with("google.") && og_type.contains("map"))
        || typed(&PLACE_TYPES)
    {
        Some(ListKind::Date)
    } else {
        None
    }
}

/// `property`/`name` to `content` for every `<meta>` tag; the first of each wins.
fn meta_tags(html: &str) -> HashMap<String, String> {
    let mut tags = HashMap::new();
    for tag in META_TAG.find_iter(html) {
        let mut key = None;
        let mut content = None;
        for attribute in ATTRIBUTE.captures_iter(tag.as_str()) {
            let name = attribute.get(1).map(|m| m.as_str().to_ascii_lowercase());
            let value = attribute
                .get(2)
                .or_else(|| attribute.get(3))
                .map(|m| m.as_str());
            match (name.as_deref(), value) {
                (Some("property" | "name"), Some(value)) => key = Some(value.to_ascii_lowercase()),
                (Some("content"), Some(value)) => content = Some(decode_entities(value)),
                _ => {}
            }
        }
        if let (Some(key), Some(content)) = (key, content) {
            tags.entry(key).or_insert(content);
        }
    }
    tags
}

fn json_ld(html: &str) -> Vec<Value> {
    JSON_LD
        .captures_iter(html)
        .filter_map(|captures| captures.get(1))
        .filter_map(|body| serde_json::from_str(body.as_str().trim()).ok())
        .collect()
}

/// The first object in a JSON-LD document, `@graph` included, whose `@type` is one of `types`.
fn find_typed<'a>(value: &'a Value, types: &[&str]) -> Option<&'a Value> {
    match value {
        Value::Array(items) => items.iter().find_map(|item| find_typed(item, types)),
        Value::Object(object) => {
            let typed = match object.get("@type") {
                Some(Value::String(kind)) => types.contains(&kind.as_str()),
                Some(Value::Array(kinds)) => kinds
                    .iter()
                    .filter_map(Value::as_str)
                    .any(|kind| types.contains(&kind)),
                _ => false,
            };
            if typed {
                return Some(value);
            }
            object
                .get("@graph")
                .and_then(|graph| find_typed(graph, types))
        }
        _ => None,
    }
}

/// `recipeInstructions` as plain steps: text, `HowToStep`s, or `HowToSection`s of them.
fn recipe_steps(value: &Value, steps: &mut Vec<String>) {
    match value {
        Value::String(text) => {
            for line in text.split('\n') {
                if steps.len() < STEPS_MAX {
                    let step = clean(Some(&decode_entities(line)), STEP_MAX);
                    if !step.is_empty() {
                        steps.push(step);
                    }
                }
            }
        }
        Value::Array(items) => items.iter().for_each(|item| recipe_steps(item, steps)),
        Value::Object(object) => {
            if let Some(list) = object.get("itemListElement") {
                recipe_steps(list, steps);
            } else if let Some(text) = object.get("text").or_else(|| object.get("name")) {
                recipe_steps(text, steps);
            }
        }
        _ => {}
    }
}

fn image_of(value: &Value) -> Option<String> {
    match value {
        Value::String(url) => Some(url.clone()),
        Value::Array(items) => items.iter().find_map(image_of),
        Value::Object(object) => object.get("url").and_then(image_of),
        _ => None,
    }
}

fn servings(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => non_empty(clean(Some(text), 40)),
        Value::Number(number) => Some(number.to_string()),
        Value::Array(items) => items.iter().rev().find_map(servings),
        _ => None,
    }
}

/// `PT1H20M` as 80 minutes.
fn iso_minutes(duration: &str) -> Option<i32> {
    let captures = ISO_DURATION.captures(duration.trim())?;
    let part = |index: usize| {
        captures
            .get(index)
            .and_then(|value| value.as_str().parse::<i32>().ok())
            .unwrap_or(0)
    };
    let minutes = part(1) * 24 * 60 + part(2) * 60 + part(3);
    (minutes > 0).then_some(minutes)
}

pub(super) fn decode_entities(text: &str) -> String {
    let without_tags = TAG.replace_all(text, " ");
    ENTITY
        .replace_all(&without_tags, |captures: &regex_lite::Captures<'_>| {
            let entity = captures.get(1).map(|m| m.as_str()).unwrap_or_default();
            let code = if let Some(hex) = entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
            {
                u32::from_str_radix(hex, 16).ok()
            } else if let Some(decimal) = entity.strip_prefix('#') {
                decimal.parse().ok()
            } else {
                match entity {
                    "amp" => Some(0x26),
                    "lt" => Some(0x3c),
                    "gt" => Some(0x3e),
                    "quot" => Some(0x22),
                    "apos" => Some(0x27),
                    "nbsp" => Some(0xa0),
                    "ndash" => Some(0x2013),
                    "mdash" => Some(0x2014),
                    "hellip" => Some(0x2026),
                    "rsquo" => Some(0x2019),
                    "lsquo" => Some(0x2018),
                    "rdquo" => Some(0x201d),
                    "ldquo" => Some(0x201c),
                    "frac12" => Some(0xbd),
                    _ => None,
                }
            };
            code.and_then(char::from_u32)
                .map_or_else(|| captures[0].to_owned(), String::from)
        })
        .into_owned()
}

/// One line of at most `max` characters, without control characters.
pub(super) fn clean(value: Option<&str>, max: usize) -> String {
    let text: String = value
        .unwrap_or_default()
        .chars()
        .map(|c| {
            if c.is_control() || c == '\u{a0}' {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .chars()
        .take(max)
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(super) fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

async fn image(fetch: &SafeFetch, url: &str) -> Option<String> {
    picture(fetch, url, IMAGE_WIDTH, IMAGE_HEIGHT).await
}

/// A search result's poster, small enough for a list row.
pub(super) async fn thumbnail(fetch: &SafeFetch, url: &str) -> Option<String> {
    picture(fetch, url, THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT).await
}

async fn picture(fetch: &SafeFetch, url: &str, width: u32, height: u32) -> Option<String> {
    let response = get(
        fetch,
        url,
        "image/avif,image/webp,image/png,image/jpeg,image/*",
        IMAGE_BYTES,
        &[],
    )
    .await
    .ok()?;
    tokio::task::spawn_blocking(move || shrink(&response.body, width, height, IMAGE_BUDGET))
        .await
        .ok()
        .flatten()
}

/// Decodes the image with size limits and re-encodes it within `width`×`height` as WebP, which also drops its metadata; a picture too detailed for `budget` is made smaller.
pub(super) fn shrink(source: &[u8], width: u32, height: u32, budget: usize) -> Option<String> {
    let mut reader = ImageReader::new(Cursor::new(source))
        .with_guessed_format()
        .ok()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(IMAGE_MAX_SIDE);
    limits.max_image_height = Some(IMAGE_MAX_SIDE);
    reader.limits(limits);
    let decoded = reader.decode().ok()?;
    IMAGE_STEPS.into_iter().find_map(|(quarters, quality)| {
        webp_url(
            &decoded,
            width * quarters / 4,
            height * quarters / 4,
            quality,
        )
        .filter(|url| url.len() <= budget)
    })
}

fn webp_url(decoded: &DynamicImage, width: u32, height: u32, quality: f32) -> Option<String> {
    let resized;
    let image = if decoded.width() > width || decoded.height() > height {
        resized = decoded.resize(width, height, FilterType::Lanczos3);
        &resized
    } else {
        decoded
    };
    let pixels = image.to_rgb8();
    let encoded = webp::Encoder::from_rgb(&pixels, pixels.width(), pixels.height())
        .encode_simple(false, quality)
        .ok()?;
    Some(format!(
        "data:image/webp;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&*encoded)
    ))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use axum::Router;
    use axum::http::header;
    use axum::response::IntoResponse;
    use axum::routing::get as route;

    use image::DynamicImage;

    use super::*;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    const RECIPE_PAGE: &str = r#"<!doctype html><html><head>
<title>Ignored title</title>
<meta property="og:title" content="Weeknight Curry &amp; Rice">
<meta content="Cozy Kitchen" property="og:site_name">
<meta name="description" content="A mild curry for two.">
<meta property="og:image" content="/images/curry.png">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","name":"Page"},{"@type":["Recipe"],"name":"Weeknight Curry","image":[{"@type":"ImageObject","url":"/images/curry.png"}],"recipeIngredient":["2 onions","3 carrots &frac12; peeled","1 block curry roux"],"recipeInstructions":[{"@type":"HowToSection","name":"Base","itemListElement":[{"@type":"HowToStep","text":"Fry the onions."},{"@type":"HowToStep","text":"Add the carrots &amp; water."}]},"Stir in the roux.\nServe hot."],"totalTime":"PT1H5M","recipeYield":["4","4 servings"]}]}</script>
</head><body></body></html>"#;

    const ANIME_PAGE: &str = r#"<html><head>
<meta property="og:title" content="Example Quest">
<meta property="og:type" content="video.tv_show">
<meta property="og:image" content="https://cdn.example.com/poster.jpg">
<meta property="og:description" content="A party&#039;s long journey.">
</head><body>
<div><span class="dark_text">English:</span> Example Quest: Beyond the End</div>
<div><span class="dark_text">Type:</span>
      <a href="https://myanimelist.net/topanime.php?type=tv">TV</a></div>
<div><span class="dark_text">Episodes:</span>
  28
  </div>
<div><span class="dark_text">Aired:</span>
  Sep 29, 2023 to Mar 22, 2024</div>
<span itemprop="ratingValue" class="score-label score-9">9.24</span>
</body></html>"#;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn a_recipe_reads_its_ingredients_time_servings_and_image() {
        let (preview, image) = read_page(&url("https://recipes.example.com/curry/"), RECIPE_PAGE);
        assert_eq!(preview.kind, Some(ListKind::Cook));
        assert_eq!(preview.title, "Weeknight Curry");
        assert_eq!(
            preview.ingredients,
            ["2 onions", "3 carrots ½ peeled", "1 block curry roux"]
        );
        assert_eq!(
            preview.steps,
            [
                "Fry the onions.",
                "Add the carrots & water.",
                "Stir in the roux.",
                "Serve hot."
            ]
        );
        assert_eq!(preview.runtime_minutes, Some(65));
        assert_eq!(preview.servings.as_deref(), Some("4 servings"));
        assert_eq!(preview.site_name.as_deref(), Some("Cozy Kitchen"));
        assert_eq!(
            preview.description.as_deref(),
            Some("A mild curry for two.")
        );
        assert_eq!(
            image.as_deref(),
            Some("https://recipes.example.com/images/curry.png")
        );
    }

    #[test]
    fn a_myanimelist_page_reads_score_episodes_type_and_year() {
        let (preview, image) = read_page(
            &url("https://myanimelist.net/anime/1/Example_Quest"),
            ANIME_PAGE,
        );
        assert_eq!(preview.source, ListLinkSource::Myanimelist);
        assert_eq!(preview.kind, Some(ListKind::Watch));
        assert_eq!(preview.title, "Example Quest");
        assert_eq!(preview.score, Some(9.24));
        assert_eq!(preview.episodes, Some(28));
        assert_eq!(preview.media_type.as_deref(), Some("TV"));
        assert_eq!(preview.year, Some(2023));
        assert_eq!(
            preview.english_title.as_deref(),
            Some("Example Quest: Beyond the End")
        );
        assert_eq!(
            preview.description.as_deref(),
            Some("A party's long journey.")
        );
        assert_eq!(image.as_deref(), Some("https://cdn.example.com/poster.jpg"));
    }

    #[test]
    fn kinds_come_from_the_page_or_its_host() {
        let page = |html: &str, link: &str| read_page(&url(link), html).0.kind;
        assert_eq!(
            page(
                "<title>Farm</title>",
                "https://store.steampowered.com/app/1/"
            ),
            Some(ListKind::Play)
        );
        assert_eq!(
            page(
                r#"<script type="application/ld+json">{"@type":"Restaurant","name":"Canal Café"}</script>"#,
                "https://food.example.com/"
            ),
            Some(ListKind::Date)
        );
        assert_eq!(
            page(
                r#"<meta property="og:type" content="video.movie">"#,
                "https://films.example.com/x"
            ),
            Some(ListKind::Watch)
        );
        assert_eq!(
            page("<title>Notes</title>", "https://notes.example.com/"),
            None
        );
    }

    #[test]
    fn a_page_without_metadata_falls_back_to_its_title_then_its_host() {
        let (titled, _) = read_page(
            &url("https://notes.example.com/a"),
            "<title>\n  Plain &amp; simple </title>",
        );
        assert_eq!(titled.title, "Plain & simple");
        let (bare, image) = read_page(&url("https://www.notes.example.com/a"), "<p>nothing</p>");
        assert_eq!(bare.title, "notes.example.com");
        assert_eq!(image, None);
    }

    #[test]
    fn imdb_links_are_recognised_by_their_title_id() {
        assert_eq!(
            imdb_title(&url("https://www.imdb.com/title/tt0000001/?ref_=x")).as_deref(),
            Some("tt0000001")
        );
        assert_eq!(
            imdb_title(&url("https://m.imdb.com/title/tt0000002/")).as_deref(),
            Some("tt0000002")
        );
        assert_eq!(
            imdb_title(&url("https://imdb.example.com/title/tt0000003/")),
            None
        );
        assert_eq!(
            imdb_title(&url("https://www.imdb.com/name/nm0000001/")),
            None
        );
    }

    #[test]
    fn imdb_titles_are_anime_when_they_are_japanese_animation() {
        let title = |genre: &str, country: &str| {
            serde_json::json!({
                "genres": { "genres": [{ "text": "Adventure" }, { "text": genre }] },
                "countriesOfOrigin": { "countries": [{ "id": country }] },
            })
        };
        assert!(is_anime(&title("Animation", "JP")));
        assert!(!is_anime(&title("Animation", "US")));
        assert!(!is_anime(&title("Drama", "JP")));
        assert!(!is_anime(&serde_json::json!({})));
    }

    #[test]
    fn iso_durations_become_minutes() {
        assert_eq!(iso_minutes("PT25M"), Some(25));
        assert_eq!(iso_minutes("PT1H20M"), Some(80));
        assert_eq!(iso_minutes("P1DT2H"), Some(1560));
        assert_eq!(iso_minutes("PT0S"), None);
        assert_eq!(iso_minutes("soon"), None);
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        DynamicImage::new_rgb8(width, height)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn size_of(data: &str) -> (u32, u32) {
        let encoded = data.strip_prefix("data:image/webp;base64,").unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        (decoded.width(), decoded.height())
    }

    #[test]
    fn images_shrink_to_a_sharp_webp_and_garbage_is_dropped() {
        let data = shrink(&png(1200, 1800), IMAGE_WIDTH, IMAGE_HEIGHT, IMAGE_BUDGET).unwrap();
        assert_eq!(size_of(&data), (720, 1080));
        let small = shrink(&png(64, 48), IMAGE_WIDTH, IMAGE_HEIGHT, IMAGE_BUDGET).unwrap();
        assert_eq!(size_of(&small), (64, 48));
        assert!(shrink(b"not an image", IMAGE_WIDTH, IMAGE_HEIGHT, IMAGE_BUDGET).is_none());
    }

    #[test]
    fn a_picture_too_detailed_for_the_budget_is_made_smaller() {
        let mut noisy = image::RgbImage::new(1200, 1800);
        for (x, y, pixel) in noisy.enumerate_pixels_mut() {
            let seed = x.wrapping_mul(2_654_435_761) ^ y.wrapping_mul(40_503);
            *pixel = image::Rgb([(seed >> 3) as u8, (seed >> 11) as u8, (seed >> 19) as u8]);
        }
        let mut bytes = Vec::new();
        DynamicImage::ImageRgb8(noisy)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        let full = webp_url(&decoded, IMAGE_WIDTH, IMAGE_HEIGHT, 78.0).unwrap();
        let fitted = shrink(&bytes, IMAGE_WIDTH, IMAGE_HEIGHT, full.len() - 1).unwrap();
        assert_eq!(size_of(&fitted), (540, 810));
        assert!(shrink(&bytes, IMAGE_WIDTH, IMAGE_HEIGHT, 100).is_none());
    }

    #[tokio::test]
    async fn a_link_is_read_through_safe_fetch_with_its_image() {
        let app = Router::new()
            .route(
                "/curry/",
                route(|| async {
                    ([(header::CONTENT_TYPE, "text/html")], RECIPE_PAGE).into_response()
                }),
            )
            .route(
                "/images/curry.png",
                route(|| async {
                    ([(header::CONTENT_TYPE, "image/png")], png(64, 48)).into_response()
                }),
            );
        let port = serve(app).await;
        let fetch = safe_fetch(public_lookup());

        let preview = preview(
            &fetch,
            None,
            None,
            &format!("http://recipes.test:{port}/curry/"),
        )
        .await
        .unwrap();

        assert_eq!(preview.title, "Weeknight Curry");
        assert!(
            preview
                .image
                .unwrap()
                .starts_with("data:image/webp;base64,")
        );
    }

    #[tokio::test]
    async fn private_and_unreadable_links_are_refused_with_a_field_error() {
        let fetch = SafeFetch::new().unwrap();
        for link in [
            "http://127.0.0.1/",
            "ftp://files.example.com/",
            "not a link",
        ] {
            let error = preview(&fetch, None, None, link).await.unwrap_err();
            assert!(
                matches!(error, AppError::Validation { .. }),
                "{link}: {error}"
            );
        }
    }
}
