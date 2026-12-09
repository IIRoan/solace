//! Sender logos: guarded, strict domain-only input, and null for a domain without a verified mark.

use crate::helpers::{TestApp, expect_unauthorized, expect_unknown_field, ok};
use serde_json::json;
use solace_api_types::mail::MailSenderLogo;

const PATH: &str = "/api/mail/sender-logo";

#[tokio::test]
async fn sender_logo_anonymous_guard_runs_before_validation() {
    let app = TestApp::spawn().await;
    let mut anonymous = app.anonymous();
    expect_unauthorized(&ok(anonymous.post(PATH, json!({})).await));
}

#[tokio::test]
async fn sender_logo_takes_only_a_lowercase_domain() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    for domain in [
        json!(""),
        json!("localhost"),
        json!("Shop.Example"),
        json!("https://shop.example"),
        json!("ana@shop.example"),
        json!("shop.example/logo"),
        json!("127.0.0.1"),
        json!(format!("{}.example", "a".repeat(250))),
        json!(null),
    ] {
        assert_eq!(
            user.post(PATH, json!({ "domain": domain }))
                .await
                .status
                .as_u16(),
            400
        );
    }
    expect_unknown_field(
        &user
            .post(
                PATH,
                json!({"domain": "shop.example", "email": "ana@shop.example"}),
            )
            .await,
        "email",
    );
}

#[tokio::test]
async fn sender_logo_is_null_without_a_verified_mark() {
    let app = TestApp::spawn().await;
    let mut user = app.user().await;
    let logo: MailSenderLogo = ok(user
        .post(PATH, json!({"domain": "sender.invalid"}))
        .await
        .dto());
    assert_eq!(logo.logo, None);
}
