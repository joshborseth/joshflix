//! `joshflix-web`: reads its config from the environment and serves the web
//! app (loopback, for `tailscale serve`) and TV sync (LAN).

use std::net::SocketAddr;
use std::process::ExitCode;
use std::time::Duration;

use joshflix_web::{AppState, Config, sync_router, web_router};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stdout()))
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), String> {
    let config = Config::from_env()?;
    tracing::info!(
        web = %config.web_bind,
        sync = ?config.sync_bind,
        data_dir = %config.data_dir.display(),
        static_dir = %config.static_dir.display(),
        "starting joshflix-web"
    );
    if !config.static_dir.join("index.html").exists() {
        tracing::warn!("no index.html in {}: only the API will work", config.static_dir.display());
    }
    let state = AppState::new(config.clone())?;

    let sweeper = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            let sessions = sweeper.clone();
            let _ = tokio::task::spawn_blocking(move || sessions.inner.sessions.sweep()).await;
        }
    });

    let web = tokio::net::TcpListener::bind(config.web_bind).await.map_err(|e| format!("cannot bind {}: {e}", config.web_bind))?;
    let web_server = axum::serve(web, web_router(state.clone()).into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(shutdown_signal());

    match config.sync_bind {
        Some(bind) => {
            let sync = tokio::net::TcpListener::bind(bind).await.map_err(|e| format!("cannot bind {bind}: {e}"))?;
            let sync_server = axum::serve(sync, sync_router(state).into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(shutdown_signal());
            let (a, b) = tokio::join!(web_server, sync_server);
            a.map_err(|e| format!("web server: {e}"))?;
            b.map_err(|e| format!("sync server: {e}"))?;
        }
        None => {
            tracing::warn!("TV sync is off: set JOSHFLIX_SYNC_TOKEN to turn it on");
            web_server.await.map_err(|e| format!("web server: {e}"))?;
        }
    }
    tracing::info!("stopped");
    Ok(())
}

async fn shutdown_signal() {
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut term) => {
                term.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {},
        () = term => {},
    }
}
