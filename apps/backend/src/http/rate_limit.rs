//! `enforceRateLimit` from `lib/rate-limit.ts`: fixed windows shared by every API process through the `rate_limit` table, keyed by an HMAC of store and key.

use std::time::Duration;

use crate::auth::rate_limit::{Rule, consume, hashed_key};
use crate::error::AppError;
use crate::state::AppState;

#[derive(Clone, Copy)]
pub struct Limit {
    pub requests: u32,
    pub window: Duration,
}

impl Limit {
    pub const fn per_minute(requests: u32) -> Self {
        Self {
            requests,
            window: Duration::from_secs(60),
        }
    }
}

/// For routes that ask an open session for its password again: every guess takes one of the hashing slots sign-ins share.
pub const CREDENTIAL_PROOF_LIMIT: Limit = Limit::per_minute(5);

/// Counts one request; over the limit it is `RateLimitError` with the seconds until the window resets.
pub async fn enforce(
    state: &AppState,
    store: &str,
    key: &str,
    limit: Limit,
) -> Result<(), AppError> {
    let rule = Rule {
        window: i64::try_from(limit.window.as_secs()).unwrap_or(i64::MAX),
        max: i64::from(limit.requests),
    };
    let key = hashed_key(&state.config.auth_secret, store, key);
    match consume(&state.db, &key, rule, false).await? {
        None => Ok(()),
        Some(retry_after) => Err(AppError::RateLimited {
            message: format!("Rate limit exceeded. Try again in {retry_after} seconds."),
            retry_after: u64::try_from(retry_after).unwrap_or(1),
        }),
    }
}

#[cfg(test)]
mod tests {
    use sea_orm::ConnectionTrait;

    use super::*;
    use crate::config::Config;
    use crate::db::scratch::ScratchDatabase;

    #[tokio::test]
    async fn processes_share_one_window_per_key() {
        let database = ScratchDatabase::create().await;
        let process = || AppState::new(Config::for_tests(&[]), database.db.clone()).unwrap();
        let (first, second) = (process(), process());
        let limit = Limit::per_minute(2);
        assert!(enforce(&first, "test-store", "a", limit).await.is_ok());
        assert!(enforce(&second, "test-store", "a", limit).await.is_ok());
        match enforce(&first, "test-store", "a", limit).await {
            Err(AppError::RateLimited {
                retry_after,
                message,
            }) => {
                assert!((59..=60).contains(&retry_after), "{retry_after}");
                assert!(message.starts_with("Rate limit exceeded. Try again in "));
            }
            other => panic!("expected a rate limit, got {other:?}"),
        }
        assert!(enforce(&second, "test-store", "b", limit).await.is_ok());
        assert!(enforce(&second, "other-store", "a", limit).await.is_ok());
    }

    #[tokio::test]
    async fn steady_traffic_under_the_limit_is_never_refused() {
        let database = ScratchDatabase::create().await;
        let state = AppState::new(Config::for_tests(&[]), database.db.clone()).unwrap();
        let limit = Limit::per_minute(2);
        // One request every 31 seconds: a window counted from the latest request would refuse the third.
        for _ in 0..4 {
            assert!(enforce(&state, "test-store", "steady", limit).await.is_ok());
            database
                .db
                .execute_unprepared(
                    r#"UPDATE "rate_limit" SET "last_request" = "last_request" - 31000"#,
                )
                .await
                .unwrap();
        }
    }
}
