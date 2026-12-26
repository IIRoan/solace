//! `/api/lists`: shared ideas (dates, things to watch, play and cook), sealed on the device.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::common::{ListItemId, Timestamp};

/// Whether this account may use Lists; clients hide every entry point without it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListsAccess {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListItem {
    pub id: ListItemId,
    /// Everything about the idea, sealed with the account key, or with the shared list's key when `share_id` is set; bound to `id` either way.
    pub encrypted_content: String,
    pub encryption_key_version: i32,
    /// The shared list holding the idea; null for the account's own ideas.
    #[schema(required = true)]
    pub share_id: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListItemList {
    /// Every idea the caller sees, in board order; ideas missing here are gone. Null while more ideas are left than one answer holds: ask again, naming those in `items` too.
    #[schema(required = true)]
    pub ids: Option<Vec<ListItemId>>,
    /// Only the ideas the request did not already hold at their current `updated_at`.
    pub items: Vec<ListItem>,
    /// The shared list this account belongs to; null when it shares none.
    #[schema(required = true)]
    pub share: Option<ListShare>,
}

/// An idea a device already holds opened, at the `updated_at` it was read with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListItemVersion {
    pub id: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListItemSyncRequest {
    /// Ideas the device already opened; they come back sealed only once they have changed.
    pub known: Vec<ListItemVersion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateListItemRequest {
    /// The row id the client proposes, which the ciphertext is bound to.
    pub id: String,
    pub encrypted_content: String,
    pub encryption_key_version: i32,
    /// The caller's shared list, whose key sealed the idea; null or absent keeps it the caller's own.
    #[serde(default)]
    pub share_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateListItemRequest {
    pub expected_updated_at: String,
    pub encrypted_content: String,
    pub encryption_key_version: i32,
    /// Where the idea belongs from now on, as for a new idea.
    #[serde(default)]
    pub share_id: Option<String>,
}

/// A list two accounts share: one key, sealed separately with each member's own account key.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListShare {
    pub id: String,
    /// The list key sealed with the caller's account key and bound to the list's id.
    pub encrypted_key: String,
    pub encryption_key_version: i32,
    /// Set once a member stopped sharing: nothing more can be written, and each member copies the ideas and leaves.
    pub ended: bool,
    /// Members in the order they joined.
    pub members: Vec<ListShareMember>,
    /// The list's sections, sealed with the list key and bound to its id; null until a member saves them.
    #[schema(required = true)]
    pub encrypted_settings: Option<String>,
    /// The invite still waiting to be used, so the inviter's devices can show its link again; null when none is open.
    #[schema(required = true)]
    pub open_invite_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateListShareSettingsRequest {
    pub encrypted_settings: String,
    /// The sealed sections the change was made over; null when there were none. A mismatch answers 409.
    #[serde(default)]
    pub expected_encrypted_settings: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListShareMember {
    pub name: String,
    pub email: String,
    /// True for the caller.
    pub you: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateListShareRequest {
    /// The id the client proposes, which the sealed key is bound to.
    pub id: String,
    pub encrypted_key: String,
    pub encryption_key_version: i32,
    /// The creator's sections, sealed with the new list key; absent keeps the defaults.
    #[serde(default)]
    pub encrypted_settings: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateListShareInviteRequest {
    /// The id the client proposes, which the sealed key is bound to.
    pub id: String,
    /// The list key sealed with a secret that only travels in the invite link's fragment.
    pub sealed_key: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListShareInviteCreated {
    pub id: String,
    pub expires_at: Timestamp,
}

/// What the holder of an invite link sees before joining.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListShareInvite {
    pub id: String,
    pub share_id: String,
    pub sealed_key: String,
    pub inviter_name: String,
    pub inviter_email: String,
    pub expires_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JoinListShareRequest {
    /// The list key, sealed with the joining account's own key.
    pub encrypted_key: String,
    pub encryption_key_version: i32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListLinkPreviewRequest {
    pub url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ListLinkSource {
    Myanimelist,
    Imdb,
    Igdb,
    Bgg,
    Web,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ListKind {
    Date,
    Watch,
    Play,
    Cook,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListSearchRequest {
    pub query: String,
    pub source: ListSearchSource,
}

crate::text_enums!(
    /// The site one search asks, so each site's titles show as soon as it answers.
    ListSearchSource {
        Imdb = "imdb",
        Myanimelist = "myanimelist",
        Steam = "steam",
        Igdb = "igdb",
        Bgg = "bgg",
    }

    /// The map style matching the app's appearance.
    ListMapColorScheme {
        Light = "light",
        Dark = "dark",
    }
);

/// A title the search found; adding it reads `url` like a pasted link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListSearchResult {
    pub kind: ListKind,
    pub title: String,
    pub url: String,
    /// Where it was found: IMDb, MyAnimeList, Steam, IGDB or BoardGameGeek.
    pub site: String,
    #[schema(required = true)]
    pub media_type: Option<String>,
    #[schema(required = true)]
    pub year: Option<i32>,
    #[schema(required = true)]
    pub score: Option<f64>,
    /// A small WebP `data:` URL, so viewers never contact image hosts.
    #[schema(required = true)]
    pub image: Option<String>,
}

/// Titles matching a typed search; neither the query nor the results are stored or logged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListSearchResults {
    pub results: Vec<ListSearchResult>,
}

/// A page about the same title, such as an anime's MyAnimeList entry found for its IMDb link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListRelatedLink {
    pub label: String,
    pub url: String,
}

/// What a pasted link says about itself; nothing of it is stored or logged on the server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListLinkPreview {
    /// The page the link ended at.
    pub url: String,
    pub source: ListLinkSource,
    /// The kind of idea the page looks like, when it says.
    #[schema(required = true)]
    pub kind: Option<ListKind>,
    pub title: String,
    #[schema(required = true)]
    pub description: Option<String>,
    #[schema(required = true)]
    pub site_name: Option<String>,
    /// The page's own rating, such as 8.6 out of 10.
    #[schema(required = true)]
    pub score: Option<f64>,
    #[schema(required = true)]
    pub year: Option<i32>,
    /// Such as "TV series" or "Movie".
    #[schema(required = true)]
    pub media_type: Option<String>,
    #[schema(required = true)]
    pub episodes: Option<i32>,
    #[schema(required = true)]
    pub runtime_minutes: Option<i32>,
    /// A recipe's ingredient lines.
    pub ingredients: Vec<String>,
    #[schema(required = true)]
    pub servings: Option<String>,
    /// The page's image re-encoded as a small WebP `data:` URL, so viewers never contact the image host.
    #[schema(required = true)]
    pub image: Option<String>,
    /// The title's IMDb id, which `where-to-watch` looks up.
    #[schema(required = true)]
    pub imdb_id: Option<String>,
    /// The English title, when the page's own title is romanised Japanese, such as on MyAnimeList.
    #[schema(required = true)]
    pub english_title: Option<String>,
    /// True for anime, which opens the anime site from Lists settings when no service carries it.
    pub anime: bool,
    /// Pages about the same title, such as the MyAnimeList entry of an anime pasted from IMDb.
    pub related: Vec<ListRelatedLink>,
    /// A recipe's steps.
    pub steps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListPlaceSearchRequest {
    pub query: String,
}

/// A place Apple Maps suggests for what is typed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListPlaceResult {
    pub name: String,
    /// Its address on one line, such as "Nara Park, Nara, Japan".
    #[schema(required = true)]
    pub address: Option<String>,
    /// The town or city it is in, such as "Nara".
    #[schema(required = true)]
    pub locality: Option<String>,
    /// Apple's kind of place, such as "Museum" or "Movie theater".
    #[schema(required = true)]
    pub category: Option<String>,
    /// Kilometres from the search's `near` city, to a tenth.
    #[schema(required = true)]
    pub distance_km: Option<f64>,
    pub latitude: f64,
    pub longitude: f64,
}

/// Places matching a typed search; neither the query nor the places are stored or logged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListPlaceSearchResults {
    pub results: Vec<ListPlaceResult>,
    /// The principal city of the account's time zone, which places were ranked near and are measured from, such as "Amsterdam".
    #[schema(required = true)]
    pub near: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListPlaceMapRequest {
    pub latitude: f64,
    pub longitude: f64,
    pub color_scheme: ListMapColorScheme,
}

/// Apple's map around a place; neither the place nor the map is stored or logged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListPlaceMap {
    /// A 5:3 WebP `data:` URL with the place at its centre, so devices never contact Apple.
    pub image: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListWhereToWatchRequest {
    /// Picks the title among the search results when known; otherwise the year does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub imdb_id: Option<String>,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(nullable = false)]
    pub year: Option<i32>,
    /// ISO 3166-1 alpha-2, such as `NL`.
    pub country: String,
}

/// The streaming services Lists checks, in the order clients offer them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum ListStreamingService {
    Netflix,
    PrimeVideo,
    Crunchyroll,
}

/// Where a title streams in one country; nothing of the request is stored or logged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListWhereToWatch {
    /// The checked services that include it in their subscription there; empty when none do.
    pub services: Vec<ListStreamingService>,
}
