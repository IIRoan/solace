//! One test binary for the whole API suite; one module per domain.
// Harness setup failures abort the test, which is what a panic is for here.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod account_deletion;
mod account_public;
mod auth_limits;
mod auth_passwords;
mod auth_sessions;
mod calendars;
mod categories;
mod e2e_security;
mod e2ee;
mod edges;
mod encrypted_blobs;
mod encryption_upgrades;
mod event_fixtures;
mod event_limits;
mod event_trash;
mod events;
mod events_import;
mod events_list;
mod invitations;
mod invites;
mod lists;
mod mail_account;
mod mail_admin;
mod mail_jmap;
mod mail_masked;
mod mail_policy_health;
mod mail_realtime;
mod mail_sender_logo;
mod mail_support;
mod mail_sync;
mod mail_trust;
mod notification_preview;
mod notifications;
mod passkeys;
mod profiles;
mod push_devices;
mod recovery_kit;
mod recurring;
mod retained_content;
mod riftbound;
mod search_token_retirement;
mod settings;
mod stalwart_webhook;
mod subscriptions;
mod transport;

// Shared by every domain module; no single module uses every helper.
#[allow(dead_code)]
mod helpers;
