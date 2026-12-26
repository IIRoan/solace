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

use sea_orm::sqlx::{self, Connection, PgConnection, postgres::PgConnectOptions};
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

pub async fn connect(url: &str, pool_size: u32) -> Result<DatabaseConnection, DbErr> {
    let mut options = ConnectOptions::new(url);
    options
        .max_connections(pool_size)
        .min_connections(0)
        .acquire_timeout(Duration::from_secs(10))
        // sqlx would ping every connection before handing it out, a second round trip per query; only rested ones are checked below.
        .test_before_acquire(false)
        .idle_timeout(Duration::from_secs(300))
        .sqlx_logging(false)
        .map_sqlx_postgres_opts(|options| options.options(SESSION_OPTIONS))
        .map_sqlx_postgres_pool_opts(|pool| {
            pool.before_acquire(|connection, meta| {
                Box::pin(async move {
                    Ok(meta.idle_for < Duration::from_secs(1) || answers(connection).await?)
                })
            })
            .after_release(|connection, _| Box::pin(answers(connection)))
        });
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
    use std::time::{Duration, Instant};

    use sea_orm::{ConnectionTrait, DbBackend, Statement, sqlx};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::Notify;

    #[tokio::test]
    async fn postgres_notices_a_lost_client_within_a_minute() {
        let scratch = super::scratch::ScratchDatabase::create().await;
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

    #[tokio::test]
    async fn connections_to_a_lost_server_are_replaced() {
        let scratch = super::scratch::ScratchDatabase::create().await;
        let mut url = url::Url::parse(&scratch.url).unwrap();
        let server = format!("{}:{}", url.host_str().unwrap(), url.port().unwrap());
        let lost = Arc::new(Notify::new());
        let port = relay(server, lost.clone()).await;
        url.set_port(Some(port)).unwrap();
        let db = super::connect(url.as_str(), 2).await.unwrap();
        let slow = || db.execute_unprepared("SELECT pg_sleep(0.2)");
        tokio::try_join!(slow(), slow()).unwrap();
        tokio::time::sleep(Duration::from_millis(1_200)).await;
        lost.notify_waiters();
        let started = Instant::now();
        tokio::try_join!(slow(), slow()).unwrap();
        assert!(started.elapsed() < Duration::from_secs(8));
    }
}
