//! The one database pool, its migrations, the generated entities, and the id and timestamp defaults Prisma used to set.

mod behavior;
pub mod entities;
// `async_trait` rejects a named `SchemaManager` lifetime in a migration's `up`.
#[allow(elided_lifetimes_in_paths)]
mod migrations;
#[cfg(any(test, feature = "test-support"))]
pub mod scratch;

pub use behavior::cuid;
pub use migrations::{Migrator, await_migrations, migrate};

use std::time::Duration;

use sea_orm::sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use sea_orm::sqlx::{self, Connection, PgConnection};
use sea_orm::{ConnectOptions, Database, DatabaseConnection, DbErr};

/// Small on purpose: memory per connection is part of the budget. `DATABASE_POOL_SIZE` overrides it.
pub const DEFAULT_POOL_SIZE: u32 = 10;

/// Makes Postgres notice a client that vanished after a minute instead of two hours, and so release its locks.
pub const SESSION_OPTIONS: [(&str, &str); 3] = [
    ("tcp_keepalives_idle", "30"),
    ("tcp_keepalives_interval", "10"),
    ("tcp_keepalives_count", "3"),
];

/// Whether the server still answers; without a limit a connection to a lost host would hold its place in the pool for minutes.
async fn answers(connection: &mut PgConnection) -> Result<bool, sqlx::Error> {
    tokio::time::timeout(Duration::from_secs(2), connection.ping())
        .await
        .map_err(|_| sqlx::Error::PoolTimedOut)??;
    Ok(true)
}

/// Replaces a pool's connections to a server that went silent; only a rested one costs a query an extra round trip.
pub fn replace_lost_connections(pool: PgPoolOptions) -> PgPoolOptions {
    // sqlx's own check before use covers every connection and has no time limit.
    pool.test_before_acquire(false)
        .before_acquire(|connection, meta| {
            Box::pin(async move {
                Ok(meta.idle_for < Duration::from_secs(1) || answers(connection).await?)
            })
        })
        // sqlx pings on release too, but without a time limit.
        .after_release(|connection, _| Box::pin(answers(connection)))
}

pub async fn connect(url: &str, pool_size: u32) -> Result<DatabaseConnection, DbErr> {
    let mut options = ConnectOptions::new(url);
    options
        .max_connections(pool_size)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        .idle_timeout(Duration::from_secs(300))
        .sqlx_logging(false)
        .map_sqlx_postgres_opts(|options| options.options(SESSION_OPTIONS))
        .map_sqlx_postgres_pool_opts(replace_lost_connections);
    Database::connect(options).await
}

/// A connection outside the pool, for a lock held longer than one query.
pub async fn connect_alone(url: &str) -> Result<PgConnection, sqlx::Error> {
    let options: PgConnectOptions = url.parse()?;
    PgConnection::connect_with(&options.options(SESSION_OPTIONS)).await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use sea_orm::sqlx::{self, PgPool};
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::Notify;
    use tokio::time::{sleep, timeout};

    use super::scratch::ScratchDatabase;

    #[tokio::test]
    async fn postgres_notices_a_lost_client_within_a_minute() {
        let scratch = ScratchDatabase::create().await;
        let db = super::connect(&scratch.url, 1).await.unwrap();
        let mut alone = super::connect_alone(&scratch.url).await.unwrap();
        let mut seconds = Vec::new();
        for (name, _) in super::SESSION_OPTIONS {
            let show = Statement::from_string(DbBackend::Postgres, format!("SHOW {name}"));
            let row = db.query_one_raw(show).await.unwrap().unwrap();
            let value: String = row.try_get_by_index(0).unwrap();
            let held: String = sqlx::query_scalar("SELECT current_setting($1)")
                .bind(name)
                .fetch_one(&mut alone)
                .await
                .unwrap();
            assert_eq!(held, value);
            seconds.push(value.parse::<u32>().unwrap());
        }
        assert_eq!(seconds[0] + seconds[1] * seconds[2], 60);
    }

    /// Relays to the test Postgres until `lost`, after which open connections stay up without an answer, as when a host dies.
    async fn relay(server: String, lost: Arc<Notify>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let (mut client, _) = listener.accept().await.unwrap();
                let mut server = TcpStream::connect(&server).await.unwrap();
                let lost = lost.clone();
                tokio::spawn(async move {
                    tokio::select! {
                        _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
                        () = lost.notified() => std::future::pending().await,
                    }
                });
            }
        });
        port
    }

    /// A pool of two behind a relay that goes silent once notified.
    async fn relayed_pool() -> (ScratchDatabase, PgPool, Arc<Notify>) {
        let scratch = ScratchDatabase::create().await;
        let mut url = url::Url::parse(&scratch.url).unwrap();
        let server = format!("{}:{}", url.host_str().unwrap(), url.port().unwrap());
        let lost = Arc::new(Notify::new());
        let port = relay(server, lost.clone()).await;
        url.set_port(Some(port)).unwrap();
        let db = super::connect(url.as_str(), 2).await.unwrap();
        (scratch, db.get_postgres_connection_pool().clone(), lost)
    }

    async fn assert_answers(pool: &PgPool) {
        let ask = || sqlx::query("SELECT 1").execute(pool);
        timeout(Duration::from_secs(8), async {
            tokio::try_join!(ask(), ask())
        })
        .await
        .expect("the pool still waits for the lost server")
        .unwrap();
    }

    #[tokio::test]
    async fn idle_connections_to_a_lost_server_are_replaced() {
        let (_scratch, pool, lost) = relayed_pool().await;
        drop(tokio::try_join!(pool.acquire(), pool.acquire()).unwrap());
        while pool.num_idle() < 2 {
            sleep(Duration::from_millis(10)).await;
        }
        sleep(Duration::from_millis(1_100)).await;
        lost.notify_waiters();
        assert_answers(&pool).await;
    }

    #[tokio::test]
    async fn connections_whose_query_was_canceled_on_a_lost_server_are_replaced() {
        let (_scratch, pool, lost) = relayed_pool().await;
        let (mut one, mut two) = tokio::try_join!(pool.acquire(), pool.acquire()).unwrap();
        lost.notify_waiters();
        let unanswered = timeout(Duration::from_millis(100), async {
            tokio::join!(
                sqlx::query("SELECT 1").execute(&mut *one),
                sqlx::query("SELECT 1").execute(&mut *two)
            )
        });
        assert!(unanswered.await.is_err());
        drop((one, two));
        assert_answers(&pool).await;
    }
}
