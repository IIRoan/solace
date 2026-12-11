//! Apple Maps place search and maps for Lists through the Maps Server API and Web Snapshots with the app's own key, ranked near the account's time zone; neither the query, the places found nor their maps are stored or logged.

use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::pkcs8::DecodePrivateKey;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::header::{ACCEPT, AUTHORIZATION, HeaderMap, HeaderValue};
use reqwest::{Method, StatusCode};
use serde_json::{Value, json};
use solace_api_types::lists::ListPlaceResult;
use tokio::sync::Mutex;

use super::preview::{FETCH_TIMEOUT, clean, non_empty, shrink};
use super::watch::JSON_BYTES;
use crate::config::AppleMapsConfig;
use crate::integrations::safe_fetch::{SafeFetch, SafeRequest, SafeResponse};

const API_URL: &str = "https://maps-api.apple.com";
const SNAPSHOT_URL: &str = "https://snapshot.apple-mapkit.com";
/// The signed token only buys an access token, so it lives just long enough to be sent.
const AUTH_TOKEN_SECONDS: i64 = 600;
/// Renewed this long before Apple's expiry, so no search carries a token that lapses on the way.
const TOKEN_MARGIN: Duration = Duration::from_secs(120);
const NAME_MAX: usize = 200;
const ADDRESS_MAX: usize = 200;
const LOCALITY_MAX: usize = 100;
const CATEGORY_MAX: usize = 40;
const RESULTS_MAX: usize = 10;
/// The mean radius of the Earth in kilometres, for distances along its surface.
const EARTH_KM: f64 = 6371.0088;
/// The 5:3 map both clients show beside the results, in points at twice their density.
const MAP_SIZE: (u32, u32) = (480, 288);
const MAP_SCALE: u32 = 2;
/// A few streets around the place, enough to tell where it is.
const MAP_ZOOM: u32 = 15;
const MAP_BYTES: usize = 4 << 20;
const MAP_BUDGET: usize = 240_000;
/// Apple places one place a few metres apart in its two answers; about 150 m.
const SAME_PLACE_DEGREES: f64 = 0.0015;
/// tzdb's public-domain table of each country's zones and their principal city.
const ZONES: &str = include_str!("places/zone.tab");

/// The Maps ID key and the access token it bought, shared by every request.
pub struct AppleMaps {
    team_id: String,
    key_id: String,
    key: SigningKey,
    api_url: String,
    snapshot_url: String,
    /// The token and when to renew it.
    token: Mutex<Option<(String, Instant)>>,
}

impl AppleMaps {
    /// `None` only for a key the config would already have refused.
    pub fn new(config: &AppleMapsConfig) -> Option<Self> {
        Self::at(config, API_URL, SNAPSHOT_URL)
    }

    fn at(config: &AppleMapsConfig, api_url: &str, snapshot_url: &str) -> Option<Self> {
        Some(Self {
            team_id: config.team_id.clone(),
            key_id: config.key_id.clone(),
            key: SigningKey::from_pkcs8_pem(&config.private_key).ok()?,
            api_url: api_url.into(),
            snapshot_url: snapshot_url.into(),
            token: Mutex::new(None),
        })
    }

    /// The ES256 maps auth token Apple trades for an access token.
    fn auth_token(&self) -> String {
        let now = jiff::Timestamp::now().as_second();
        let header = URL_SAFE_NO_PAD
            .encode(json!({"alg": "ES256", "kid": self.key_id, "typ": "JWT"}).to_string());
        let claims = URL_SAFE_NO_PAD.encode(
            json!({"iss": self.team_id, "iat": now, "exp": now + AUTH_TOKEN_SECONDS, "scope": "server_api"})
                .to_string(),
        );
        let input = format!("{header}.{claims}");
        let signature: Signature = self.key.sign(input.as_bytes());
        format!("{input}.{}", URL_SAFE_NO_PAD.encode(signature.to_bytes()))
    }

    /// The cached access token, or a new one; one request buys it while the rest wait.
    async fn access_token(&self, fetch: &SafeFetch) -> Option<String> {
        let mut cached = self.token.lock().await;
        if let Some((token, renew_at)) = cached.as_ref()
            && Instant::now() < *renew_at
        {
            return Some(token.clone());
        }
        let url = format!("{}/v1/token", self.api_url);
        let body = success(get(fetch, &url, &self.auth_token()).await?)?;
        let token = body.get("accessToken")?.as_str()?.to_owned();
        let lifetime = Duration::from_secs(body.get("expiresInSeconds")?.as_u64()?);
        let renew_at = Instant::now().checked_add(lifetime.saturating_sub(TOKEN_MARGIN))?;
        *cached = Some((token.clone(), renew_at));
        Some(token)
    }

    /// Places for `query` from Apple's autocomplete and full search, ranked near `near` and measured from it; `None` when Apple answers neither.
    pub async fn search(
        &self,
        fetch: &SafeFetch,
        query: &str,
        near: Option<&City>,
    ) -> Option<Vec<ListPlaceResult>> {
        let token = self.access_token(fetch).await?;
        let mut params = format!("q={}", utf8_percent_encode(query, NON_ALPHANUMERIC));
        if let Some(City {
            at: (latitude, longitude),
            ..
        }) = near
        {
            params.push_str(&format!("&searchLocation={latitude:.4},{longitude:.4}"));
        }
        let (suggested, found) = tokio::join!(
            self.ask(fetch, &token, "searchAutocomplete", &params),
            self.ask(fetch, &token, "search", &params),
        );
        let answers: Vec<Value> = [suggested, found].into_iter().flatten().collect();
        (!answers.is_empty()).then(|| places(&answers, near.map(|city| city.at)))
    }

    /// Apple's map around `at` re-encoded as WebP with the place at its centre; `None` when Apple refuses.
    pub async fn map(&self, fetch: &SafeFetch, at: (f64, f64), dark: bool) -> Option<String> {
        let (latitude, longitude) = at;
        let ((width, height), scheme) = (MAP_SIZE, if dark { "dark" } else { "light" });
        let path = format!(
            "/api/v1/snapshot?center={latitude:.5},{longitude:.5}&z={MAP_ZOOM}&size={width}x{height}&scale={MAP_SCALE}&t=mutedStandard&colorScheme={scheme}&poi=1&teamId={}&keyId={}",
            self.team_id, self.key_id
        );
        // Apple checks an ES256 signature of the path and query, which only this key can make.
        let signature: Signature = self.key.sign(path.as_bytes());
        let url = format!(
            "{}{path}&signature={}",
            self.snapshot_url,
            URL_SAFE_NO_PAD.encode(signature.to_bytes())
        );
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("image/png"));
        let request = SafeRequest {
            method: Method::GET,
            headers,
            timeout: FETCH_TIMEOUT,
            max_bytes: MAP_BYTES,
            max_redirects: 0,
            body: None,
        };
        let response = fetch.fetch(&url, &request).await.ok()?;
        if !response.status.is_success() {
            tracing::debug!(
                status = response.status.as_u16(),
                "Apple Maps snapshot refused"
            );
            return None;
        }
        let (pixels_wide, pixels_high) = (width * MAP_SCALE, height * MAP_SCALE);
        tokio::task::spawn_blocking(move || {
            shrink(&response.body, pixels_wide, pixels_high, MAP_BUDGET)
        })
        .await
        .ok()
        .flatten()
    }

    async fn ask(&self, fetch: &SafeFetch, token: &str, path: &str, params: &str) -> Option<Value> {
        let response = get(
            fetch,
            &format!("{}/v1/{path}?{params}", self.api_url),
            token,
        )
        .await?;
        if response.status == StatusCode::UNAUTHORIZED {
            // Apple can end a token early; the next search buys a fresh one.
            *self.token.lock().await = None;
        }
        success(response)
    }
}

/// A time zone's principal city and where it is.
#[derive(Debug, Clone, PartialEq)]
pub struct City {
    pub name: String,
    pub at: (f64, f64),
}

/// The principal city of an IANA zone, such as Amsterdam for `Europe/Amsterdam`; `None` for zones without one, such as `UTC`.
pub fn zone_city(zone: &str) -> Option<City> {
    ZONES
        .lines()
        .filter(|line| !line.starts_with('#'))
        .find_map(|line| {
            let mut columns = line.split('\t').skip(1);
            let coordinates = columns.next()?;
            let name = columns.next()?;
            if !name.eq_ignore_ascii_case(zone) {
                return None;
            }
            Some(City {
                name: name.rsplit('/').next()?.replace('_', " "),
                at: iso6709(coordinates)?,
            })
        })
}

/// ISO 6709 `±DDMM[SS]±DDDMM[SS]`, as zone.tab writes coordinates, in decimal degrees.
fn iso6709(text: &str) -> Option<(f64, f64)> {
    let split = text.get(1..)?.find(['+', '-'])? + 1;
    Some((
        degrees(text.get(..split)?, 2)?,
        degrees(text.get(split..)?, 3)?,
    ))
}

fn degrees(part: &str, width: usize) -> Option<f64> {
    let sign = match part.get(..1)? {
        "+" => 1.0,
        "-" => -1.0,
        _ => return None,
    };
    let digits = part.get(1..)?;
    let number = |from: usize, to: usize| digits.get(from..to)?.parse::<f64>().ok();
    let seconds = match digits.len() - width {
        2 => 0.0,
        4 => number(width + 2, width + 4)?,
        _ => return None,
    };
    Some(sign * (number(0, width)? + number(width, width + 2)? / 60.0 + seconds / 3600.0))
}

async fn get(fetch: &SafeFetch, url: &str, bearer: &str) -> Option<SafeResponse> {
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {bearer}")).ok()?,
    );
    let request = SafeRequest {
        method: Method::GET,
        headers,
        timeout: FETCH_TIMEOUT,
        max_bytes: JSON_BYTES,
        max_redirects: 0,
        body: None,
    };
    fetch.fetch(url, &request).await.ok()
}

fn success(response: SafeResponse) -> Option<Value> {
    if !response.status.is_success() {
        tracing::debug!(
            status = response.status.as_u16(),
            "Apple Maps request refused"
        );
        return None;
    }
    serde_json::from_slice(&response.body).ok()
}

/// The places in Apple's answers in their order, suggestions first, each place once with what either answer knows of it, measured from `near`; query suggestions such as "Search Nearby" have no location.
fn places(answers: &[Value], near: Option<(f64, f64)>) -> Vec<ListPlaceResult> {
    let mut found: Vec<ListPlaceResult> = Vec::new();
    let results = answers
        .iter()
        .filter_map(|answer| answer.get("results")?.as_array())
        .flatten();
    for place in results.filter_map(place) {
        if let Some(seen) = found.iter_mut().find(|seen| same_place(seen, &place)) {
            // Only the full search names a category, and a suggestion may lack its town.
            seen.locality = seen.locality.take().or(place.locality);
            seen.category = seen.category.take().or(place.category);
        } else if found.len() < RESULTS_MAX {
            found.push(place);
        }
    }
    if let Some(from) = near {
        for place in &mut found {
            let km = kilometres(from, (place.latitude, place.longitude));
            place.distance_km = Some((km * 10.0).round() / 10.0);
        }
    }
    found
}

/// A suggestion carries `displayLines` (name, then address) and `location`; a search result `name`, `formattedAddressLines` and `coordinate`.
fn place(result: &Value) -> Option<ListPlaceResult> {
    let (name, address) = match result.get("displayLines").and_then(Value::as_array) {
        Some(lines) => (
            lines.first()?.as_str(),
            lines.get(1).and_then(Value::as_str).map(str::to_owned),
        ),
        None => (
            result.get("name")?.as_str(),
            result
                .get("formattedAddressLines")
                .and_then(Value::as_array)
                .map(|lines| {
                    lines
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                }),
        ),
    };
    let location = result
        .get("location")
        .or_else(|| result.get("coordinate"))?;
    let locality = result.pointer("/structuredAddress/locality");
    let category = result.get("poiCategory").and_then(Value::as_str);
    Some(ListPlaceResult {
        name: non_empty(clean(name, NAME_MAX))?,
        address: address.and_then(|line| non_empty(clean(Some(&line), ADDRESS_MAX))),
        locality: non_empty(clean(locality.and_then(Value::as_str), LOCALITY_MAX)),
        category: non_empty(clean(category.map(category_label).as_deref(), CATEGORY_MAX)),
        distance_km: None,
        latitude: coordinate(location, ["latitude", "lat"], 90.0)?,
        longitude: coordinate(location, ["longitude", "lng"], 180.0)?,
    })
}

/// Apple's category identifier as words: `MovieTheater` is "Movie theater", `EVCharger` "EV charger".
fn category_label(identifier: &str) -> String {
    let letters: Vec<char> = identifier.chars().collect();
    let mut words: Vec<String> = Vec::new();
    for (index, letter) in letters.iter().enumerate() {
        let before = index.checked_sub(1).and_then(|at| letters.get(at));
        let after = letters.get(index + 1);
        let starts_word = letter.is_uppercase()
            && (before.is_some_and(|c| c.is_lowercase())
                || (before.is_some_and(|c| c.is_uppercase())
                    && after.is_some_and(|c| c.is_lowercase())));
        match words.last_mut() {
            Some(word) if !starts_word => word.push(*letter),
            _ => words.push(letter.to_string()),
        }
    }
    let acronym = |word: &str| word.chars().all(char::is_uppercase);
    words
        .iter()
        .enumerate()
        .map(|(index, word)| match index {
            0 => word.clone(),
            _ if acronym(word) => word.clone(),
            _ => word.to_lowercase(),
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The great-circle distance between two coordinates.
fn kilometres(from: (f64, f64), to: (f64, f64)) -> f64 {
    let (from_lat, to_lat) = (from.0.to_radians(), to.0.to_radians());
    let half_lat = (to_lat - from_lat) / 2.0;
    let half_lng = (to.1 - from.1).to_radians() / 2.0;
    let a = half_lat.sin().powi(2) + from_lat.cos() * to_lat.cos() * half_lng.sin().powi(2);
    2.0 * EARTH_KM * a.sqrt().min(1.0).asin()
}

fn same_place(a: &ListPlaceResult, b: &ListPlaceResult) -> bool {
    a.name.to_lowercase() == b.name.to_lowercase()
        && (a.latitude - b.latitude).abs() < SAME_PLACE_DEGREES
        && (a.longitude - b.longitude).abs() < SAME_PLACE_DEGREES
}

/// Apple's reference names the keys `latitude` and `longitude`, its examples `lat` and `lng`.
fn coordinate(location: &Value, keys: [&str; 2], limit: f64) -> Option<f64> {
    keys.iter()
        .find_map(|key| location.get(key)?.as_f64())
        .filter(|value| value.abs() <= limit)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use std::collections::HashMap;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::Router;
    use axum::extract::Query;
    use axum::http::HeaderMap as Headers;
    use axum::response::IntoResponse;
    use axum::routing::get as route;
    use p256::ecdsa::VerifyingKey;
    use p256::ecdsa::signature::Verifier;
    use p256::pkcs8::{EncodePrivateKey, LineEnding};

    use super::*;
    use crate::integrations::safe_fetch::tests::{public_lookup, safe_fetch, serve};

    fn signing_key() -> SigningKey {
        SigningKey::from_slice(&[7; 32]).unwrap()
    }

    fn config() -> AppleMapsConfig {
        AppleMapsConfig {
            team_id: "TEAM123456".into(),
            key_id: "KEY1234567".into(),
            private_key: signing_key()
                .to_pkcs8_pem(LineEnding::LF)
                .unwrap()
                .to_string(),
        }
    }

    fn bearer(headers: &Headers) -> String {
        headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .trim_start_matches("Bearer ")
            .to_owned()
    }

    /// The claims of a maps auth token whose signature holds under the test key, or `None`.
    fn verified_claims(token: &str) -> Option<Value> {
        let (input, signature) = token.rsplit_once('.')?;
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(signature).ok()?).ok()?;
        VerifyingKey::from(&signing_key())
            .verify(input.as_bytes(), &signature)
            .ok()?;
        let (header, claims) = input.split_once('.')?;
        let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header).ok()?).ok()?;
        (header == json!({"alg": "ES256", "kid": "KEY1234567", "typ": "JWT"})).then_some(())?;
        serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).ok()?).ok()
    }

    #[test]
    fn only_suggestions_with_a_name_and_a_place_on_earth_are_kept() {
        let mut results = vec![
            json!({"displayLines": ["Example Park", "1 Example Lane, Example City"], "location": {"latitude": 52.36, "longitude": 4.88}}),
            json!({"displayLines": ["Example Cafe"], "location": {"lat": -33.9, "lng": 151.2}}),
            json!({"displayLines": ["Search Nearby"]}),
            json!({"displayLines": ["Nowhere"], "location": {"latitude": 91.0, "longitude": 0.0}}),
            json!({"displayLines": [" \n "], "location": {"latitude": 1.0, "longitude": 1.0}}),
        ];
        results.extend((0..12).map(|n| json!({"displayLines": [format!("Stop {n}")], "location": {"latitude": 1.0, "longitude": 1.0}})));
        let found = places(&[json!({ "results": results })], None);
        assert_eq!(found.len(), RESULTS_MAX);
        assert_eq!(
            found[0],
            ListPlaceResult {
                name: "Example Park".into(),
                address: Some("1 Example Lane, Example City".into()),
                locality: None,
                category: None,
                distance_km: None,
                latitude: 52.36,
                longitude: 4.88,
            }
        );
        assert_eq!(
            (
                found[1].latitude,
                found[1].longitude,
                found[1].address.as_deref()
            ),
            (-33.9, 151.2, None)
        );
        assert_eq!(found[2].name, "Stop 0");
        assert!(places(&[json!({"error": "nope"})], None).is_empty());
    }

    #[test]
    fn full_search_results_follow_the_suggestions_and_a_place_both_list_shows_once_with_what_either_knows()
     {
        let suggested = json!({"results": [
            {"displayLines": ["Example Museum", "1 Example Lane, Example City"], "location": {"latitude": 52.0, "longitude": 4.0}, "structuredAddress": {"locality": "Example City"}},
            {"displayLines": ["Example Museum", "1 Example Lane, Example City"], "location": {"latitude": 52.0, "longitude": 4.0}},
        ]});
        let found = json!({"results": [
            {"name": "example museum", "formattedAddressLines": ["1 Example Lane", "Example City"], "coordinate": {"latitude": 52.0004, "longitude": 4.0004}, "poiCategory": "Museum", "structuredAddress": {"locality": "Elsewhere"}},
            {"name": "Example Museum", "formattedAddressLines": ["9 Far Road", "Other City"], "coordinate": {"latitude": 53.0, "longitude": 5.0}, "poiCategory": "MovieTheater"},
            {"name": "Example Station", "coordinate": {"latitude": 52.01, "longitude": 4.01}, "poiCategory": "EVCharger"},
            {"name": "Example Square", "formattedAddressLines": ["Example City"]},
        ]});
        let listed: Vec<_> = places(&[suggested, found], Some((52.0, 4.0)))
            .into_iter()
            .map(|place| {
                (
                    place.name,
                    place.address,
                    place.locality,
                    place.category,
                    place.distance_km,
                )
            })
            .collect();
        let text = |value: &str| Some(value.to_owned());
        assert_eq!(
            listed,
            [
                (
                    "Example Museum".into(),
                    text("1 Example Lane, Example City"),
                    text("Example City"),
                    text("Museum"),
                    Some(0.0)
                ),
                (
                    "Example Museum".into(),
                    text("9 Far Road, Other City"),
                    None,
                    text("Movie theater"),
                    Some(130.2)
                ),
                (
                    "Example Station".into(),
                    None,
                    None,
                    text("EV charger"),
                    Some(1.3)
                ),
            ]
        );
    }

    #[test]
    fn categories_read_as_words() {
        for (identifier, label) in [
            ("Museum", "Museum"),
            ("MovieTheater", "Movie theater"),
            ("NationalPark", "National park"),
            ("ATM", "ATM"),
            ("EVCharger", "EV charger"),
            ("RVPark", "RV park"),
        ] {
            assert_eq!(category_label(identifier), label);
        }
    }

    #[test]
    fn a_zone_stands_for_its_principal_city() {
        let near = |zone: &str| {
            zone_city(zone).map(
                |City {
                     name,
                     at: (lat, lng),
                 }| {
                    (name, (lat * 1e4).round() / 1e4, (lng * 1e4).round() / 1e4)
                },
            )
        };
        let city = |name: &str, lat: f64, lng: f64| Some((name.to_owned(), lat, lng));
        assert_eq!(near("Europe/Amsterdam"), city("Amsterdam", 52.3667, 4.9));
        assert_eq!(
            near("america/new_york"),
            city("New York", 40.7142, -74.0064)
        );
        assert_eq!(
            near("America/Sao_Paulo"),
            city("Sao Paulo", -23.5333, -46.6167)
        );
        assert_eq!(
            near("America/Argentina/Buenos_Aires"),
            city("Buenos Aires", -34.6, -58.45)
        );
        assert_eq!(near("UTC"), None);
        assert_eq!(near("Europe/Atlantis"), None);
        for line in ZONES.lines().filter(|line| !line.starts_with('#')) {
            let zone = line.split('\t').nth(2).unwrap();
            let (lat, lng) = zone_city(zone)
                .unwrap_or_else(|| panic!("{zone} has no city"))
                .at;
            assert!(lat.abs() <= 90.0 && lng.abs() <= 180.0, "{zone}");
        }
    }

    #[tokio::test]
    async fn one_signed_token_buys_the_access_token_every_search_uses_until_apple_refuses_it() {
        let issued = Arc::new(AtomicUsize::new(0));
        let tokens = issued.clone();
        let app = Router::new()
            .route(
                "/v1/token",
                route(move |headers: Headers| {
                    let tokens = tokens.clone();
                    async move {
                        let Some(claims) = verified_claims(&bearer(&headers)) else {
                            return StatusCode::UNAUTHORIZED.into_response();
                        };
                        let fresh = claims["exp"].as_i64().unwrap() > claims["iat"].as_i64().unwrap();
                        if claims["iss"] != "TEAM123456" || claims["scope"] != "server_api" || !fresh {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        let number = tokens.fetch_add(1, Ordering::SeqCst) + 1;
                        axum::Json(json!({"accessToken": format!("access-{number}"), "expiresInSeconds": 1800})).into_response()
                    }
                }),
            )
            .route(
                "/v1/searchAutocomplete",
                route(|headers: Headers, Query(query): Query<HashMap<String, String>>| async move {
                    let token = bearer(&headers);
                    let q = query.get("q").cloned().unwrap_or_default();
                    if token == "access-1" && q == "refuse" {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    axum::Json(json!({"results": [{"displayLines": [format!("{q} via {token}")], "location": {"latitude": 1.0, "longitude": 2.0}}]}))
                        .into_response()
                }),
            )
            .route(
                "/v1/search",
                route(|headers: Headers, Query(query): Query<HashMap<String, String>>| async move {
                    let q = query.get("q").cloned().unwrap_or_default();
                    if bearer(&headers) == "access-1" && q == "refuse" {
                        return StatusCode::UNAUTHORIZED.into_response();
                    }
                    let near = query.get("searchLocation").map_or("anywhere", String::as_str);
                    axum::Json(json!({"results": [{"name": format!("{q} near {near}"), "coordinate": {"latitude": 3.0, "longitude": 4.0}}]}))
                        .into_response()
                }),
            );
        let port = serve(app).await;
        let origin = format!("http://maps.test:{port}");
        let maps = AppleMaps::at(&config(), &origin, &origin).unwrap();
        let fetch = safe_fetch(public_lookup());
        let names = |found: Vec<ListPlaceResult>| {
            found
                .into_iter()
                .map(|place| place.name)
                .collect::<Vec<_>>()
        };

        let first = maps
            .search(&fetch, "café & bar", zone_city("Europe/Amsterdam").as_ref())
            .await
            .unwrap();
        assert_eq!(
            names(first),
            ["café & bar via access-1", "café & bar near 52.3667,4.9000"]
        );
        assert_eq!(
            names(maps.search(&fetch, "park", None).await.unwrap()),
            ["park via access-1", "park near anywhere"]
        );
        assert_eq!(issued.load(Ordering::SeqCst), 1);

        assert!(maps.search(&fetch, "refuse", None).await.is_none());
        assert_eq!(
            names(maps.search(&fetch, "park", None).await.unwrap())[0],
            "park via access-2"
        );
        assert_eq!(issued.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_map_is_asked_for_with_a_url_only_the_key_can_sign_and_comes_back_as_webp() {
        let app = Router::new().route(
            "/api/v1/snapshot",
            route(|uri: axum::http::Uri| async move {
                let query = uri.query().unwrap_or_default();
                let Some((signed, signature)) = query.rsplit_once("&signature=") else {
                    return StatusCode::UNAUTHORIZED.into_response();
                };
                let path = format!("/api/v1/snapshot?{signed}");
                let valid = URL_SAFE_NO_PAD
                    .decode(signature)
                    .ok()
                    .and_then(|bytes| Signature::from_slice(&bytes).ok())
                    .is_some_and(|signature| {
                        VerifyingKey::from(&signing_key())
                            .verify(path.as_bytes(), &signature)
                            .is_ok()
                    });
                let expected = "center=52.06010,4.49430&z=15&size=480x288&scale=2&t=mutedStandard&colorScheme=dark&poi=1&teamId=TEAM123456&keyId=KEY1234567";
                if !valid || signed != expected {
                    return StatusCode::UNAUTHORIZED.into_response();
                }
                let mut png = Vec::new();
                image::DynamicImage::new_rgb8(960, 576)
                    .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
                    .unwrap();
                ([(axum::http::header::CONTENT_TYPE, "image/png")], png).into_response()
            }),
        );
        let port = serve(app).await;
        let origin = format!("http://maps.test:{port}");
        let maps = AppleMaps::at(&config(), &origin, &origin).unwrap();
        let fetch = safe_fetch(public_lookup());

        let map = maps.map(&fetch, (52.0601, 4.4943), true).await.unwrap();
        assert!(map.starts_with("data:image/webp;base64,"));
        assert!(maps.map(&fetch, (52.0601, 4.4943), false).await.is_none());
    }
}
