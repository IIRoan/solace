//! `/api/lists`: the per-account grant, sealed ideas scoped to their owner or shared list, shared lists and their invites, link previews that refuse private hosts, title and place search and where-to-watch lookups.

use serde_json::{Value, json};
use solace_api_tests::seed::fake_envelope;
use solace_api_types::SuccessMessage;
use solace_api_types::lists::{
    ListItem, ListItemList, ListShare, ListShareInvite, ListShareInviteCreated, ListShareMember,
    ListsAccess,
};
use sqlx::PgPool;

use crate::helpers::{
    TestApp, TestUser, count, expect_field_error, expect_invalid, expect_unauthorized,
    expect_unknown_field, hex, ok,
};

const NOT_ENABLED: &str = "Lists are not enabled for this account";
const NOT_FOUND: &str = "Idea not found";
const SHARE_NOT_FOUND: &str = "Shared list not found";
const SHARE_ENDED: &str = "This shared list has ended";
const INVITE_GONE: &str = "This invite has expired or was already used";

fn watch_request() -> Value {
    json!({"imdbId": "tt0000001", "title": "Example Quest", "year": 2023, "country": "NL"})
}

async fn grant(db: &PgPool, user: &TestUser) {
    sqlx::query("INSERT INTO list_access (user_id, granted_at) VALUES ($1, now())")
        .bind(&user.id)
        .execute(db)
        .await
        .expect("grant lists");
}

fn sealed(id: &str) -> Value {
    json!({"id": id, "encryptedContent": fake_envelope(), "encryptionKeyVersion": 1})
}

async fn create(user: &mut TestUser) -> ListItem {
    ok(user
        .post("/api/lists/items", sealed(&hex(16)))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn board(user: &mut TestUser) -> ListItemList {
    sync(user, json!([])).await
}

async fn sync(user: &mut TestUser, known: Value) -> ListItemList {
    ok(user
        .post("/api/lists/sync", json!({"known": known}))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn items(user: &mut TestUser) -> Vec<ListItem> {
    board(user).await.items
}

fn sealed_in(id: &str, share_id: &str) -> Value {
    json!({"id": id, "encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "shareId": share_id})
}

async fn create_shared(user: &mut TestUser, share_id: &str) -> ListItem {
    ok(user
        .post("/api/lists/items", sealed_in(&hex(16), share_id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

fn sealed_key() -> Value {
    json!({"encryptedKey": fake_envelope(), "encryptionKeyVersion": 1})
}

async fn start_sharing(user: &mut TestUser) -> ListShare {
    let mut body = sealed_key();
    body["id"] = json!(hex(16));
    ok(user
        .post("/api/lists/share", body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

async fn invite(user: &mut TestUser) -> String {
    let created: ListShareInviteCreated = ok(user
        .post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    created.id
}

async fn join(user: &mut TestUser, invite_id: &str) -> ListShare {
    ok(user
        .post(
            &format!("/api/lists/invites/{invite_id}/accept"),
            sealed_key(),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()))
}

/// Two granted accounts sharing a list the first one started.
async fn shared_pair(app: &TestApp) -> (TestUser, TestUser, String) {
    let mut owner = app.user().await;
    let mut partner = app.user().await;
    grant(&app.db, &owner).await;
    grant(&app.db, &partner).await;
    let share = start_sharing(&mut owner).await;
    let invite_id = invite(&mut owner).await;
    join(&mut partner, &invite_id).await;
    (owner, partner, share.id)
}

fn member(user: &TestUser, you: bool) -> ListShareMember {
    ListShareMember {
        name: user.name.clone(),
        email: user.email.clone(),
        you,
    }
}

#[tokio::test]
async fn anonymous_callers_are_refused() {
    let app = TestApp::spawn().await;
    let mut anon = app.anonymous();
    expect_unauthorized(&ok(anon.get("/api/lists/access").await));
    expect_unauthorized(&ok(anon
        .post("/api/lists/sync", json!({"known": []}))
        .await));
    expect_unauthorized(&ok(anon.post("/api/lists/items", sealed(&hex(16))).await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/lists/link-preview",
            json!({"url": "https://example.com/"}),
        )
        .await));
    expect_unauthorized(&ok(anon
        .post("/api/lists/where-to-watch", watch_request())
        .await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/lists/search",
            json!({"query": "example", "source": "imdb"}),
        )
        .await));
    expect_unauthorized(&ok(anon
        .post("/api/lists/places", json!({"query": "example park"}))
        .await));
    expect_unauthorized(&ok(anon
        .post(
            "/api/lists/places/map",
            json!({"latitude": 52.0, "longitude": 4.0, "colorScheme": "dark"}),
        )
        .await));
    expect_unauthorized(&ok(anon.post("/api/lists/share", sealed_key()).await));
    expect_unauthorized(&ok(anon.delete("/api/lists/share").await));
    expect_unauthorized(&ok(anon.post("/api/lists/share/end", json!({})).await));
    expect_unauthorized(&ok(anon
        .get(&format!("/api/lists/invites/{}", hex(16)))
        .await));
    expect_unauthorized(&ok(anon
        .post(
            &format!("/api/lists/invites/{}/accept", hex(16)),
            sealed_key(),
        )
        .await));
}

#[tokio::test]
async fn accounts_without_the_grant_see_it_disabled_and_are_refused() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let access: ListsAccess = ok(user
        .get("/api/lists/access")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(access, ListsAccess { enabled: false });
    let refused = [
        user.post("/api/lists/sync", json!({"known": []})).await,
        user.post("/api/lists/items", sealed(&hex(16))).await,
        user.put(
            &format!("/api/lists/items/{}", hex(16)),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "expectedUpdatedAt": "2026-12-01T00:00:00.000Z"}),
        )
        .await,
        user.delete(&format!("/api/lists/items/{}", hex(16))).await,
        user.post(
            "/api/lists/link-preview",
            json!({"url": "https://example.com/"}),
        )
        .await,
        user.post("/api/lists/where-to-watch", watch_request())
            .await,
        user.post(
            "/api/lists/search",
            json!({"query": "example", "source": "imdb"}),
        )
        .await,
        user.post("/api/lists/places", json!({"query": "example park"}))
            .await,
        user.post(
            "/api/lists/places/map",
            json!({"latitude": 52.0, "longitude": 4.0, "colorScheme": "dark"}),
        )
        .await,
        user.post("/api/lists/share", {
            let mut body = sealed_key();
            body["id"] = json!(hex(16));
            body
        })
        .await,
        user.delete("/api/lists/share").await,
        user.post("/api/lists/share/end", json!({})).await,
        user.post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await,
        user.get(&format!("/api/lists/invites/{}", hex(16))).await,
        user.post(
            &format!("/api/lists/invites/{}/accept", hex(16)),
            sealed_key(),
        )
        .await,
    ];
    for response in &refused {
        ok(response.expect_error(403, "Forbidden", NOT_ENABLED));
    }
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_item WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );

    grant(&app.db, &user).await;
    let access: ListsAccess = ok(user
        .get("/api/lists/access")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(access, ListsAccess { enabled: true });
}

#[tokio::test]
async fn the_grant_command_turns_lists_on_once() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let db = solace_server::db::connect(&app.database_url, 1)
        .await
        .expect("command pool");
    solace_server::lists::service::grant_access(&db, &user.id)
        .await
        .expect("grant lists");
    let granted_at: String =
        sqlx::query_scalar("SELECT granted_at::text FROM list_access WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .expect("grant row");
    solace_server::lists::service::grant_access(&db, &user.id)
        .await
        .expect("grant lists again");
    let kept: String =
        sqlx::query_scalar("SELECT granted_at::text FROM list_access WHERE user_id = $1")
            .bind(&user.id)
            .fetch_one(&app.db)
            .await
            .expect("grant row");
    assert_eq!(kept, granted_at, "a second grant keeps the first");
    let access: ListsAccess = ok(user
        .get("/api/lists/access")
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(access, ListsAccess { enabled: true });
    create(&mut user).await;
}

#[tokio::test]
async fn ideas_are_stored_sealed_under_the_id_the_client_proposed() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    let id = hex(16);
    let request = sealed(&id);

    let created: ListItem = ok(user
        .post("/api/lists/items", request.clone())
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));

    assert_eq!(created.id.0, id);
    assert_eq!(
        json!(created.encrypted_content),
        request["encryptedContent"]
    );
    assert_eq!(created.encryption_key_version, 1);
    assert_eq!(created.created_at, created.updated_at);
    let row: (String, String, i32) = sqlx::query_as(
        "SELECT user_id, encrypted_content, encryption_key_version FROM list_item WHERE id = $1",
    )
    .bind(&id)
    .fetch_one(&app.db)
    .await
    .expect("stored idea");
    assert_eq!(row, (user.id.clone(), created.encrypted_content.clone(), 1));
    ok(user
        .post("/api/lists/items", sealed(&id))
        .await
        .expect_error(409, "Conflict", "Resource already exists"));
}

#[tokio::test]
async fn owners_list_update_and_delete_only_their_own_ideas() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut other = app.user().await;
    grant(&app.db, &owner).await;
    grant(&app.db, &other).await;
    let first = create(&mut owner).await;
    let second = create(&mut owner).await;
    let foreign = create(&mut other).await;

    assert_eq!(items(&mut owner).await, [first.clone(), second.clone()]);
    assert_eq!(items(&mut other).await, std::slice::from_ref(&foreign));

    let replacement = fake_envelope();
    let body = json!({"encryptedContent": replacement, "encryptionKeyVersion": 2, "expectedUpdatedAt": first.updated_at.0});
    ok(other
        .put(&format!("/api/lists/items/{}", first.id), body.clone())
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
    ok(other
        .delete(&format!("/api/lists/items/{}", first.id))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));

    let updated: ListItem = ok(owner
        .put(&format!("/api/lists/items/{}", first.id), body)
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        (
            updated.id.clone(),
            updated.encrypted_content.as_str(),
            updated.encryption_key_version
        ),
        (first.id.clone(), replacement.as_str(), 2)
    );
    assert_eq!(updated.created_at, first.created_at);

    let deleted: SuccessMessage = ok(owner
        .delete(&format!("/api/lists/items/{}", second.id))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert!(deleted.success);
    assert_eq!(items(&mut owner).await, [updated]);
    assert_eq!(items(&mut other).await, [foreign]);
    ok(owner
        .delete(&format!("/api/lists/items/{}", second.id))
        .await
        .expect_error(404, "Not Found", NOT_FOUND));
}

fn held(item: &ListItem) -> Value {
    json!({"id": item.id.0, "updatedAt": item.updated_at.0})
}

#[tokio::test]
async fn sync_sends_only_ideas_the_device_lacks_at_their_current_version() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let mut other = app.user().await;
    grant(&app.db, &user).await;
    grant(&app.db, &other).await;
    let first = create(&mut user).await;
    let second = create(&mut user).await;
    let third = create(&mut user).await;
    let foreign = create(&mut other).await;

    let unchanged = sync(
        &mut user,
        json!([held(&first), held(&second), held(&third), held(&foreign)]),
    )
    .await;
    assert_eq!(
        unchanged.ids.unwrap(),
        [first.id.clone(), second.id.clone(), third.id.clone()]
    );
    assert!(unchanged.items.is_empty());

    let mut body = json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 2});
    let mut edited = second.clone();
    for _ in 0..2 {
        body["expectedUpdatedAt"] = json!(edited.updated_at.0);
        let next: ListItem = ok(user
            .put(&format!("/api/lists/items/{}", second.id), body.clone())
            .await
            .expect_status(200)
            .and_then(|r| r.dto()));
        assert!(next.updated_at.0 > edited.updated_at.0, "{next:?}");
        edited = next;
    }
    ok(user
        .delete(&format!("/api/lists/items/{}", third.id))
        .await
        .expect_status(200));
    let changed = sync(
        &mut user,
        json!([held(&first), held(&second), held(&third)]),
    )
    .await;
    assert_eq!(changed.ids.unwrap(), [first.id.clone(), second.id.clone()]);
    assert_eq!(changed.items, [edited.clone()]);
    assert_eq!(
        sync(&mut user, json!([held(&second)])).await.items,
        [first.clone(), edited]
    );

    expect_unknown_field(
        &user
            .post(
                "/api/lists/sync",
                json!({"known": [{"id": first.id.0, "updatedAt": first.updated_at.0, "userId": other.id}]}),
            )
            .await,
        "userId",
    );
    expect_invalid(
        &user
            .post(
                "/api/lists/sync",
                json!({"known": [{"id": first.id.0, "updatedAt": "yesterday"}]}),
            )
            .await,
        "Invalid datetime",
        "known.0.updatedAt",
    );
    let flood: Vec<Value> = (0..10_001).map(|_| held(&first)).collect();
    expect_invalid(
        &user.post("/api/lists/sync", json!({"known": flood})).await,
        "Array must contain at most 10000 element(s)",
        "known",
    );
}

#[tokio::test]
async fn a_board_over_the_budget_arrives_in_parts_that_hold_every_idea_once() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    sqlx::query(
        "INSERT INTO list_item (id, user_id, encrypted_content, encryption_key_version, created_at, updated_at)
         SELECT md5($1 || n), $1, repeat('x', 512 * 1024), 1, now() + n * interval '1 second', now() FROM generate_series(1, 40) n",
    )
    .bind(&user.id)
    .execute(&app.db)
    .await
    .expect("insert ideas");

    let part = board(&mut user).await;
    assert_eq!((part.ids, part.items.len()), (None, 32));
    let rest = sync(&mut user, part.items.iter().map(held).collect()).await;
    let sent: Vec<_> = part
        .items
        .iter()
        .chain(&rest.items)
        .map(|item| item.id.clone())
        .collect();
    assert_eq!(rest.items.len(), 8);
    assert_eq!(rest.ids, Some(sent));
}

#[tokio::test]
async fn malformed_ideas_are_rejected_before_storage() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    let id = hex(16);
    for (body, path) in [
        (
            json!({"id": "not-hex", "encryptedContent": "ct", "encryptionKeyVersion": 1}),
            "id",
        ),
        (
            json!({"id": id.to_uppercase(), "encryptedContent": "ct", "encryptionKeyVersion": 1}),
            "id",
        ),
        (
            json!({"id": id, "encryptedContent": "", "encryptionKeyVersion": 1}),
            "encryptedContent",
        ),
        (
            json!({"id": id, "encryptedContent": "ct", "encryptionKeyVersion": 0}),
            "encryptionKeyVersion",
        ),
        (
            json!({"id": id, "encryptedContent": "ct"}),
            "encryptionKeyVersion",
        ),
    ] {
        let response = user.post("/api/lists/items", body).await;
        assert_eq!(response.status.as_u16(), 400, "{}", response.text());
        let issues: Value = ok(response.value());
        assert_eq!(
            issues["details"]["issues"][0]["path"],
            json!(path),
            "{issues}"
        );
    }
    let mut foreign_share = sealed(&id);
    foreign_share["shareId"] = json!("not-a-share");
    let response = user.post("/api/lists/items", foreign_share).await;
    assert_eq!(response.status.as_u16(), 400, "{}", response.text());
    assert_eq!(
        ok(response.value())["details"]["issues"][0]["path"],
        json!("shareId")
    );
    let mut forged = sealed(&id);
    forged["userId"] = json!("someone-else");
    expect_unknown_field(&user.post("/api/lists/items", forged).await, "userId");
    expect_invalid(
        &user
            .post("/api/lists/link-preview", json!({"url": ""}))
            .await,
        "String must contain at least 1 character(s)",
        "url",
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_item WHERE user_id = $1",
            &user.id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn link_previews_refuse_private_hosts_and_non_web_links() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    for url in [
        "http://169.254.169.254/latest/meta-data/",
        "http://127.1/",
        "http://[::ffff:10.0.0.1]/",
    ] {
        let response = user
            .post("/api/lists/link-preview", json!({"url": url}))
            .await;
        expect_field_error(
            &response,
            "Links to private networks are not allowed.",
            "url",
        );
    }
    for url in ["ftp://files.example.com/list", "not a link"] {
        let response = user
            .post("/api/lists/link-preview", json!({"url": url}))
            .await;
        expect_field_error(
            &response,
            "Paste a web link that starts with http or https.",
            "url",
        );
    }
}

#[tokio::test]
async fn igdb_and_boardgamegeek_links_are_read_only_through_their_apis() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    for url in [
        "https://www.igdb.com/games/solace-test-missing-game",
        "https://boardgamegeek.com/boardgame/999999999/solace-test-missing-game",
    ] {
        let response = user
            .post("/api/lists/link-preview", json!({"url": url}))
            .await;
        expect_field_error(&response, "That page could not be read.", "url");
    }
}

#[tokio::test]
async fn a_board_game_search_that_finds_nothing_answers_an_empty_list() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let search = json!({"query": "solace test missing board game", "source": "bgg"});
    let refused = user.post("/api/lists/search", search.clone()).await;
    assert_eq!(refused.status.as_u16(), 403, "{}", refused.text());
    grant(&app.db, &user).await;
    let response = user.post("/api/lists/search", search).await;
    assert_eq!(response.status.as_u16(), 200, "{}", response.text());
    assert_eq!(ok(response.value()), json!({"results": []}));
}

#[tokio::test]
async fn where_to_watch_validates_the_title_and_country_before_any_lookup() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    for (field, value, path) in [
        ("country", json!("nl"), "country"),
        ("country", json!("NLD"), "country"),
        ("imdbId", json!("nm0000001"), "imdbId"),
        ("title", json!(""), "title"),
        ("year", json!(2023.5), "year"),
    ] {
        let mut body = watch_request();
        body[field] = value;
        let response = user.post("/api/lists/where-to-watch", body).await;
        assert_eq!(response.status.as_u16(), 400, "{}", response.text());
        let issues: Value = ok(response.value());
        assert_eq!(
            issues["details"]["issues"][0]["path"],
            json!(path),
            "{issues}"
        );
    }
    let mut forged = watch_request();
    forged["userId"] = json!("someone-else");
    expect_unknown_field(
        &user.post("/api/lists/where-to-watch", forged).await,
        "userId",
    );
}

#[tokio::test]
async fn title_search_needs_two_to_a_hundred_characters_and_a_known_site() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    for (query, message) in [
        (json!(" a "), "String must contain at least 2 character(s)"),
        (
            json!("x".repeat(101)),
            "String must contain at most 100 character(s)",
        ),
    ] {
        expect_invalid(
            &user
                .post(
                    "/api/lists/search",
                    json!({"query": query, "source": "steam"}),
                )
                .await,
            message,
            "query",
        );
    }
    expect_invalid(
        &user
            .post(
                "/api/lists/search",
                json!({"query": "example", "source": "example.com"}),
            )
            .await,
        "Invalid enum value. Expected 'imdb' | 'myanimelist' | 'steam' | 'igdb' | 'bgg', received 'example.com'",
        "source",
    );
    expect_unknown_field(
        &user
            .post(
                "/api/lists/search",
                json!({"query": "example", "source": "igdb", "userId": "someone-else"}),
            )
            .await,
        "userId",
    );
}

#[tokio::test]
async fn place_search_takes_two_to_a_hundred_characters_and_says_when_apple_maps_is_off() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    for (query, message) in [
        (json!(" a "), "String must contain at least 2 character(s)"),
        (
            json!("x".repeat(101)),
            "String must contain at most 100 character(s)",
        ),
    ] {
        expect_invalid(
            &user
                .post("/api/lists/places", json!({"query": query}))
                .await,
            message,
            "query",
        );
    }
    expect_unknown_field(
        &user
            .post(
                "/api/lists/places",
                json!({"query": "example park", "userId": "someone-else"}),
            )
            .await,
        "userId",
    );
    // The suite runs without a Maps ID key, so the search is off and says so instead of finding nothing.
    ok(user
        .post("/api/lists/places", json!({"query": "example park"}))
        .await
        .expect_error(
            503,
            "Upstream Service Error",
            "Place search is not available right now.",
        ));
}

#[tokio::test]
async fn place_maps_take_a_point_on_earth_and_a_scheme_and_say_when_apple_maps_is_off() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let map = |latitude: f64, longitude: f64, scheme: &str| json!({"latitude": latitude, "longitude": longitude, "colorScheme": scheme});
    grant(&app.db, &user).await;
    for (body, message, field) in [
        (
            map(90.5, 4.0, "dark"),
            "Number must be less than or equal to 90",
            "latitude",
        ),
        (
            map(52.0, -180.5, "dark"),
            "Number must be greater than or equal to -180",
            "longitude",
        ),
        (
            map(52.0, 4.0, "sepia"),
            "Invalid enum value. Expected 'light' | 'dark', received 'sepia'",
            "colorScheme",
        ),
    ] {
        expect_invalid(
            &user.post("/api/lists/places/map", body).await,
            message,
            field,
        );
    }
    let mut extra = map(52.0, 4.0, "light");
    extra["userId"] = json!("someone-else");
    expect_unknown_field(&user.post("/api/lists/places/map", extra).await, "userId");
    // The suite runs without a Maps ID key, so the map is off and says so.
    ok(user
        .post("/api/lists/places/map", map(52.0, 4.0, "light"))
        .await
        .expect_error(
            503,
            "Upstream Service Error",
            "The map is not available right now.",
        ));
}

#[tokio::test]
async fn two_accounts_share_one_list_and_keep_their_own_ideas_private() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut partner = app.user().await;
    let mut outsider = app.user().await;
    for user in [&owner, &partner, &outsider] {
        grant(&app.db, user).await;
    }
    let mine = create(&mut owner).await;
    let theirs = create(&mut partner).await;

    let mut start = sealed_key();
    let share_id = hex(16);
    let sections = fake_envelope();
    start["id"] = json!(share_id);
    start["encryptedSettings"] = json!(sections);
    let started: ListShare = ok(owner
        .post("/api/lists/share", start.clone())
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        started,
        ListShare {
            id: share_id.clone(),
            encrypted_key: start["encryptedKey"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            encryption_key_version: 1,
            ended: false,
            members: vec![member(&owner, true)],
            encrypted_settings: Some(sections.clone()),
            open_invite_id: None,
        }
    );
    start["id"] = json!(hex(16));
    ok(owner.post("/api/lists/share", start).await.expect_error(
        409,
        "Conflict",
        "Stop sharing your lists before starting a new shared list",
    ));

    let sealed_invite = fake_envelope();
    let invite_id = hex(16);
    let created: ListShareInviteCreated = ok(owner
        .post(
            "/api/lists/share/invites",
            json!({"id": invite_id, "sealedKey": sealed_invite}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(created.id, invite_id);
    let opened: ListShareInvite = ok(partner
        .get(&format!("/api/lists/invites/{invite_id}"))
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        opened,
        ListShareInvite {
            id: invite_id.clone(),
            share_id: share_id.clone(),
            sealed_key: sealed_invite,
            inviter_name: owner.name.clone(),
            inviter_email: owner.email.clone(),
            expires_at: created.expires_at,
        }
    );

    let partner_key = sealed_key();
    let joined: ListShare = ok(partner
        .post(
            &format!("/api/lists/invites/{invite_id}/accept"),
            partner_key.clone(),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        joined,
        ListShare {
            id: share_id.clone(),
            encrypted_key: partner_key["encryptedKey"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
            encryption_key_version: 1,
            ended: false,
            members: vec![member(&owner, false), member(&partner, true)],
            encrypted_settings: Some(sections.clone()),
            open_invite_id: None,
        }
    );
    ok(partner
        .post(
            &format!("/api/lists/invites/{invite_id}/accept"),
            sealed_key(),
        )
        .await
        .expect_error(404, "Not Found", INVITE_GONE));
    ok(owner
        .post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await
        .expect_error(409, "Conflict", "This shared list already has two members"));

    let together = create_shared(&mut owner, &share_id).await;
    assert_eq!(together.share_id.as_deref(), Some(share_id.as_str()));
    let moved: ListItem = ok(partner
        .put(
            &format!("/api/lists/items/{}", theirs.id),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "shareId": share_id, "expectedUpdatedAt": theirs.updated_at.0}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    let owners: (Option<String>, Option<String>) =
        sqlx::query_as("SELECT user_id, share_id FROM list_item WHERE id = $1")
            .bind(&theirs.id.0)
            .fetch_one(&app.db)
            .await
            .expect("moved idea");
    assert_eq!(owners, (None, Some(share_id.clone())));

    let owner_board = board(&mut owner).await;
    assert_eq!(
        owner_board.items,
        [mine.clone(), moved.clone(), together.clone()]
    );
    assert_eq!(
        owner_board.share,
        Some(ListShare {
            members: vec![member(&owner, true), member(&partner, false)],
            ..started
        })
    );
    assert_eq!(items(&mut partner).await, [moved.clone(), together.clone()]);
    let edited: ListItem = ok(partner
        .put(
            &format!("/api/lists/items/{}", together.id),
            json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "shareId": share_id, "expectedUpdatedAt": together.updated_at.0}),
        )
        .await
        .expect_status(200)
        .and_then(|r| r.dto()));
    assert_eq!(
        items(&mut owner).await,
        [mine, moved.clone(), edited.clone()]
    );

    let outsider_board = board(&mut outsider).await;
    assert!(outsider_board.items.is_empty() && outsider_board.share.is_none());
    ok(outsider
        .post("/api/lists/items", sealed_in(&hex(16), &share_id))
        .await
        .expect_error(404, "Not Found", SHARE_NOT_FOUND));
    for response in [
        outsider
            .put(
                &format!("/api/lists/items/{}", edited.id),
                json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "expectedUpdatedAt": "2026-12-01T00:00:00.000Z"}),
            )
            .await,
        outsider
            .delete(&format!("/api/lists/items/{}", moved.id))
            .await,
    ] {
        ok(response.expect_error(404, "Not Found", NOT_FOUND));
    }
    ok(outsider
        .post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await
        .expect_error(404, "Not Found", SHARE_NOT_FOUND));
}

#[tokio::test]
async fn an_ended_list_takes_no_writes_and_goes_when_its_last_member_leaves() {
    let app = TestApp::spawn().await;
    let (mut owner, mut partner, share_id) = shared_pair(&app).await;
    let idea = create_shared(&mut partner, &share_id).await;

    ok(partner.delete("/api/lists/share").await.expect_error(
        409,
        "Conflict",
        "Stop sharing before leaving this shared list",
    ));
    ok(owner
        .post("/api/lists/share/end", json!({}))
        .await
        .expect_status(200));
    ok(owner
        .post("/api/lists/share/end", json!({}))
        .await
        .expect_status(200));
    assert!(
        board(&mut partner)
            .await
            .share
            .is_some_and(|share| share.ended)
    );

    let rewrite = json!({"encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "shareId": share_id, "expectedUpdatedAt": idea.updated_at.0});
    for response in [
        partner
            .post("/api/lists/items", sealed_in(&hex(16), &share_id))
            .await,
        partner
            .put(&format!("/api/lists/items/{}", idea.id), rewrite)
            .await,
        partner
            .delete(&format!("/api/lists/items/{}", idea.id))
            .await,
        owner
            .post(
                "/api/lists/share/invites",
                json!({"id": hex(16), "sealedKey": fake_envelope()}),
            )
            .await,
    ] {
        ok(response.expect_error(409, "Conflict", SHARE_ENDED));
    }
    let copy = create(&mut owner).await;
    ok(owner.delete("/api/lists/share").await.expect_status(200));
    assert_eq!(
        board(&mut owner).await,
        ListItemList {
            ids: Some(vec![copy.id.clone()]),
            items: vec![copy],
            share: None,
        }
    );
    let remaining = board(&mut partner).await;
    assert_eq!(remaining.items, [idea]);
    assert_eq!(
        remaining.share.map(|share| (share.ended, share.members)),
        Some((true, vec![member(&partner, true)]))
    );

    ok(partner.delete("/api/lists/share").await.expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_share WHERE id = $1",
            &share_id
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_item WHERE share_id = $1",
            &share_id
        )
        .await,
        0
    );
    ok(partner
        .delete("/api/lists/share")
        .await
        .expect_error(404, "Not Found", SHARE_NOT_FOUND));
    start_sharing(&mut owner).await;
}

#[tokio::test]
async fn shared_sections_are_replaced_only_over_the_version_a_member_read() {
    let app = TestApp::spawn().await;
    let (mut owner, mut partner, _) = shared_pair(&app).await;
    let mut outsider = app.user().await;
    grant(&app.db, &outsider).await;
    let first = fake_envelope();
    let second = fake_envelope();

    ok(owner
        .put(
            "/api/lists/share/settings",
            json!({"encryptedSettings": first, "expectedEncryptedSettings": null}),
        )
        .await
        .expect_status(204));
    let seen = board(&mut partner)
        .await
        .share
        .map(|share| share.encrypted_settings);
    assert_eq!(seen, Some(Some(first.clone())));

    for stale in [json!(null), json!(fake_envelope())] {
        ok(partner
            .put(
                "/api/lists/share/settings",
                json!({"encryptedSettings": second, "expectedEncryptedSettings": stale}),
            )
            .await
            .expect_error(
                409,
                "Conflict",
                "The shared list's sections changed; reload and try again",
            ));
    }
    ok(partner
        .put(
            "/api/lists/share/settings",
            json!({"encryptedSettings": second, "expectedEncryptedSettings": first}),
        )
        .await
        .expect_status(204));
    let seen = board(&mut owner)
        .await
        .share
        .map(|share| share.encrypted_settings);
    assert_eq!(seen, Some(Some(second.clone())));

    expect_invalid(
        &owner
            .put(
                "/api/lists/share/settings",
                json!({"encryptedSettings": ""}),
            )
            .await,
        "String must contain at least 1 character(s)",
        "encryptedSettings",
    );
    expect_unknown_field(
        &owner
            .put(
                "/api/lists/share/settings",
                json!({"encryptedSettings": fake_envelope(), "shareId": hex(16)}),
            )
            .await,
        "shareId",
    );
    ok(outsider
        .put(
            "/api/lists/share/settings",
            json!({"encryptedSettings": fake_envelope()}),
        )
        .await
        .expect_error(404, "Not Found", SHARE_NOT_FOUND));

    ok(owner
        .post("/api/lists/share/end", json!({}))
        .await
        .expect_status(200));
    ok(partner
        .put(
            "/api/lists/share/settings",
            json!({"encryptedSettings": fake_envelope(), "expectedEncryptedSettings": second}),
        )
        .await
        .expect_error(409, "Conflict", SHARE_ENDED));
}

#[tokio::test]
async fn invites_are_single_use_replace_each_other_and_expire() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut partner = app.user().await;
    let mut sharer = app.user().await;
    for user in [&owner, &partner, &sharer] {
        grant(&app.db, user).await;
    }
    ok(owner
        .post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await
        .expect_error(404, "Not Found", SHARE_NOT_FOUND));
    start_sharing(&mut owner).await;
    let replaced = invite(&mut owner).await;
    let current = invite(&mut owner).await;
    let open = |board: ListItemList| board.share.and_then(|share| share.open_invite_id);
    assert_eq!(open(board(&mut owner).await), Some(current.clone()));
    for response in [
        partner.get(&format!("/api/lists/invites/{replaced}")).await,
        partner
            .post(
                &format!("/api/lists/invites/{replaced}/accept"),
                sealed_key(),
            )
            .await,
    ] {
        ok(response.expect_error(404, "Not Found", INVITE_GONE));
    }

    start_sharing(&mut sharer).await;
    ok(sharer
        .post(
            &format!("/api/lists/invites/{current}/accept"),
            sealed_key(),
        )
        .await
        .expect_error(
            409,
            "Conflict",
            "Stop sharing your lists before joining another shared list",
        ));
    ok(owner
        .post(
            &format!("/api/lists/invites/{current}/accept"),
            sealed_key(),
        )
        .await
        .expect_error(
            409,
            "Conflict",
            "Stop sharing your lists before joining another shared list",
        ));

    sqlx::query(
        "UPDATE list_share_invite SET expires_at = now() - interval '1 minute' WHERE id = $1",
    )
    .bind(&current)
    .execute(&app.db)
    .await
    .expect("expire invite");
    assert_eq!(open(board(&mut owner).await), None);
    for response in [
        partner.get(&format!("/api/lists/invites/{current}")).await,
        partner
            .post(
                &format!("/api/lists/invites/{current}/accept"),
                sealed_key(),
            )
            .await,
    ] {
        ok(response.expect_error(404, "Not Found", INVITE_GONE));
    }
    assert!(board(&mut partner).await.share.is_none());
}

#[tokio::test]
async fn a_deleted_member_leaves_the_list_and_its_ideas_with_the_other() {
    let app = TestApp::spawn().await;
    let (mut owner, mut partner, share_id) = shared_pair(&app).await;
    let idea = create_shared(&mut partner, &share_id).await;
    create(&mut partner).await;

    ok(partner.delete_account().await.expect_status(200));

    let remaining = board(&mut owner).await;
    assert_eq!(remaining.items, [idea]);
    assert_eq!(
        remaining.share.map(|share| (share.ended, share.members)),
        Some((true, vec![member(&owner, true)]))
    );
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_item WHERE user_id = $1",
            &partner.id
        )
        .await,
        0
    );
    ok(owner.delete("/api/lists/share").await.expect_status(200));
    assert_eq!(
        count(
            &app.db,
            "SELECT count(*) FROM list_share WHERE id = $1",
            &share_id
        )
        .await,
        0
    );
}

#[tokio::test]
async fn list_updates_compare_the_opened_version() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    let share = start_sharing(&mut user).await;
    let opened = create_shared(&mut user, &share.id).await;
    let path = format!("/api/lists/items/{}", opened.id);
    let request = json!({"shareId": share.id, "encryptedContent": fake_envelope(), "encryptionKeyVersion": 1, "expectedUpdatedAt": opened.updated_at.0});
    let saved: ListItem = ok(user.put(&path, request.clone()).await.dto());
    assert_eq!(saved.share_id, opened.share_id);
    assert_eq!(saved.encrypted_content, request["encryptedContent"]);
    assert_ne!(saved.updated_at, opened.updated_at);
    ok(user.put(&path, request).await.expect_status(409));
    let board: ListItemList = ok(user
        .post("/api/lists/sync", json!({"known": []}))
        .await
        .dto());
    assert_eq!(board.items, [saved]);
}

#[tokio::test]
async fn an_ended_sync_contains_the_complete_final_board() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    grant(&app.db, &user).await;
    let share = start_sharing(&mut user).await;
    let first = create_shared(&mut user, &share.id).await;
    let mut reader = user.agent.clone();
    let (observed, final_item) = tokio::join!(
        reader.post("/api/lists/sync", json!({"known": []})),
        async {
            let last = create_shared(&mut user, &share.id).await;
            ok(user
                .post("/api/lists/share/end", json!({}))
                .await
                .expect_status(200));
            last
        }
    );
    let observed: ListItemList = ok(observed.and_then(|r| r.dto()));
    if observed.share.unwrap().ended {
        assert_eq!(
            observed.ids.unwrap(),
            [first.id.clone(), final_item.id.clone()]
        );
    }
    let frozen: ListItemList = ok(user
        .post("/api/lists/sync", json!({"known": []}))
        .await
        .dto());
    assert!(frozen.share.unwrap().ended);
    assert_eq!(frozen.items, [first, final_item]);
}

#[tokio::test]
async fn invite_replacement_and_acceptance_finish_without_deadlock() {
    let app = TestApp::spawn().await;
    let mut owner = app.user().await;
    let mut joiner = app.user().await;
    grant(&app.db, &owner).await;
    grant(&app.db, &joiner).await;
    start_sharing(&mut owner).await;
    let invite: ListShareInviteCreated = ok(owner
        .post(
            "/api/lists/share/invites",
            json!({"id": hex(16), "sealedKey": fake_envelope()}),
        )
        .await
        .dto());
    let (replace, accept) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let accept_path = format!("/api/lists/invites/{}/accept", invite.id);
        tokio::join!(
            owner.post(
                "/api/lists/share/invites",
                json!({"id": hex(16), "sealedKey": fake_envelope()})
            ),
            joiner.post(
                &accept_path,
                json!({"encryptedKey": fake_envelope(), "encryptionKeyVersion": 1})
            )
        )
    })
    .await
    .unwrap();
    assert!(matches!(replace.status.as_u16(), 200 | 409));
    assert!(matches!(accept.status.as_u16(), 200 | 404));
}
