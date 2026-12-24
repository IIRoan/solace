//! Boots one API process type (`serve`, `jobs`, `migrate`, `grant-lists`, `key-dependencies`); with no command it migrates, then serves and runs the jobs together for local development.

#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

use std::io::Write;

use anyhow::Context;
use solace_server::config::Config;
use solace_server::mail::realtime;
use solace_server::state::AppState;
use solace_server::subscriptions::scheduler;
use solace_server::{db, telemetry};
use tokio::task::JoinHandle;

const USAGE: &str =
    "usage: solace-server [serve | jobs | migrate | grant-lists <user id> | key-dependencies]";

fn main() -> anyhow::Result<()> {
    let command: Vec<String> = std::env::args().skip(1).collect();
    let config = Config::from_env()?;
    telemetry::init(config.is_production);
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(8)
        .enable_all()
        .build()?
        .block_on(run(config, command))
}

async fn run(config: Config, command: Vec<String>) -> anyhow::Result<()> {
    let db = db::connect(&config.database_url, config.database_pool_size)
        .await
        .context("connect to the database")?;
    match command
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        [] => {
            db::migrate(&db).await.context("apply the migrations")?;
            let state = AppState::new(config, db)?;
            let jobs = start_jobs(&state);
            serve(state, jobs).await
        }
        ["serve"] => {
            db::await_migrations(&db)
                .await
                .context("wait for the migrations")?;
            serve(AppState::new(config, db)?, Vec::new()).await
        }
        ["jobs"] => {
            db::await_migrations(&db)
                .await
                .context("wait for the migrations")?;
            let mut jobs = start_jobs(&AppState::new(config, db)?);
            tracing::info!("Jobs are running");
            // A job ends only by panicking; exiting then lets the platform restart the process.
            let job_ended = std::future::poll_fn(|cx| {
                if jobs
                    .iter_mut()
                    .any(|job| std::pin::Pin::new(job).poll(cx).is_ready())
                {
                    std::task::Poll::Ready(())
                } else {
                    std::task::Poll::Pending
                }
            });
            tokio::select! {
                () = shutdown_signal() => {}
                () = job_ended => anyhow::bail!("a background job stopped"),
            }
            jobs.iter().for_each(JoinHandle::abort);
            Ok(())
        }
        ["migrate"] => {
            db::migrate(&db).await.context("apply the migrations")?;
            tracing::info!("Migrations are applied");
            Ok(())
        }
        ["grant-lists", user_id] => {
            solace_server::lists::service::grant_access(&db, user_id)
                .await
                .context("grant Lists access")?;
            tracing::info!("Lists access is granted");
            Ok(())
        }
        ["key-dependencies"] => {
            let totals = solace_server::e2ee::retained::totals(&db)
                .await
                .context("count what still needs an older key or reader")?;
            writeln!(std::io::stdout(), "{totals:#}").context("print the totals")
        }
        _ => anyhow::bail!(USAGE),
    }
}

/// Background work that is not part of answering requests; each job is safe to run in several processes at once.
fn start_jobs(state: &AppState) -> Vec<JoinHandle<()>> {
    [
        state
            .config
            .calendar_sync
            .then(|| scheduler::start(state.clone())),
        solace_server::mail::maintenance::start(state.clone()),
        Some(solace_server::mail::masked::start(state.clone())),
        Some(solace_server::account::service::start_deletions(
            state.clone(),
        )),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Answers HTTP; receipt polling stays here because it feeds this process's own mail streams.
async fn serve(state: AppState, jobs: Vec<JoinHandle<()>>) -> anyhow::Result<()> {
    let port = state.config.port;
    // Dual-stack, so a private network whose DNS resolves to IPv6 only still reaches it.
    let listener = tokio::net::TcpListener::bind(("::", port)).await?;
    tracing::info!(port, "Server is running");
    let receipt_poll = state
        .config
        .mail_receipt_polling
        .then(|| realtime::start(state.clone()));
    let stopping = state.clone();
    let shutdown = async move {
        shutdown_signal().await;
        jobs.iter().chain(&receipt_poll).for_each(JoinHandle::abort);
        realtime::stop(&stopping);
    };
    solace_server::serve(listener, state, shutdown).await?;
    Ok(())
}

async fn shutdown_signal() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = interrupt => {}
        () = terminate => {}
    }
    tracing::info!("Shutting down");
}
