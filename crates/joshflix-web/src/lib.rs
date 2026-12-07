//! Joshflix in the browser.
//!
//! One process serves two listeners:
//!
//! - **The web app** ([`web_router`]) on loopback, published to the tailnet
//!   by `tailscale serve`: the built browser app (`web/dist`), the JSON API in
//!   `web/API.md` ([`api`]), and HLS playback ([`play`]). Browsers can't play
//!   most Real-Debrid files (MKV, HEVC, DTS), so ffmpeg turns each stream into
//!   HLS: video is copied when the browser decodes it, otherwise re-encoded to
//!   H.264; audio becomes stereo AAC.
//! - **Sync** ([`sync_router`]) on the home LAN, for the TV app: watch
//!   progress, My List and recent searches, newest change wins per record
//!   ([`joshflix_core::store`]). It needs the shared sync token.
//!
//! Everything the web app shows lives in one [`Store`], the same storage the
//! TV uses, so Continue Watching, "Mark as watched" and Up next behave alike.

pub mod api;
pub mod config;
pub mod error;
pub mod netguard;
pub mod play;
pub mod subtitles;
pub mod sync;
pub mod views;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Router;
use joshflix_core::cinemeta::{Cinemeta, MetaDetail};
use joshflix_core::comet::Comet;
use joshflix_core::http::Http;
use joshflix_core::realdebrid::RealDebrid;
use joshflix_core::sources::Source;
use joshflix_core::store::Store;
use joshflix_core::{MediaKind, VideoRef};

pub use config::Config;

/// How long title details stay cached in memory.
const META_TTL: Duration = Duration::from_secs(15 * 60);
/// How long a video's source list stays cached.
const SOURCES_TTL: Duration = Duration::from_secs(30 * 60);

type MetaCache = Mutex<std::collections::HashMap<(MediaKind, String), (Instant, Arc<MetaDetail>)>>;
type SourcesCache = Mutex<std::collections::HashMap<String, (Instant, Arc<Vec<Source>>)>>;

/// Shared server state. Cheap to clone.
#[derive(Clone)]
pub struct AppState {
    pub inner: Arc<Inner>,
}

pub struct Inner {
    pub config: Config,
    pub http: Http,
    pub store: Store,
    pub cinemeta: Cinemeta,
    /// The relay's browse rows, when `JOSHFLIX_RELAY_URL` is set.
    pub lists: Option<Cinemeta>,
    pub sessions: play::Sessions,
    metas: MetaCache,
    sources: SourcesCache,
}

impl AppState {
    pub fn new(config: Config) -> Result<Self, String> {
        let http = Http::new().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&config.data_dir).map_err(|e| format!("cannot create {}: {e}", config.data_dir.display()))?;
        let store = Store::open(&config.data_dir.join("joshflix.redb")).map_err(|e| format!("cannot open the database: {e}"))?;
        let cinemeta = Cinemeta::new(http.clone()).with_cache_dir(config.data_dir.join("cache/catalogs"));
        let lists = config
            .relay_url
            .as_ref()
            .map(|url| Cinemeta::relay(http.clone(), url.clone()).with_cache_dir(config.data_dir.join("cache/relay-catalogs")));
        let sessions = play::Sessions::new(config.data_dir.join("hls"));
        Ok(Self {
            inner: Arc::new(Inner {
                config,
                http,
                store,
                cinemeta,
                lists,
                sessions,
                metas: Mutex::default(),
                sources: Mutex::default(),
            }),
        })
    }

    pub fn store(&self) -> &Store {
        &self.inner.store
    }

    pub fn config(&self) -> &Config {
        &self.inner.config
    }

    /// The configured Real-Debrid key, if any.
    pub fn rd_key(&self) -> Option<String> {
        self.inner.store.settings().ok()?.rd_api_key.filter(|k| !k.trim().is_empty())
    }

    pub fn comet(&self) -> Option<Comet> {
        let key = self.rd_key()?;
        Some(match &self.inner.config.comet_url {
            Some(base) => Comet::with_base(self.inner.http.clone(), base, &key),
            None => Comet::new(self.inner.http.clone(), &key),
        })
    }

    pub fn real_debrid(&self) -> Option<RealDebrid> {
        let key = self.rd_key()?;
        Some(match &self.inner.config.rd_api_base {
            Some(base) => RealDebrid::with_base(self.inner.http.clone(), base, key),
            None => RealDebrid::new(self.inner.http.clone(), key),
        })
    }

    /// Title details, cached for a while.
    pub async fn meta(&self, kind: MediaKind, id: &str) -> joshflix_core::Result<Arc<MetaDetail>> {
        let key = (kind, id.to_owned());
        if let Some((at, meta)) = self.inner.metas.lock().expect("meta cache").get(&key)
            && at.elapsed() < META_TTL
        {
            return Ok(meta.clone());
        }
        let meta = Arc::new(self.inner.cinemeta.meta(kind, id).await?);
        let mut cache = self.inner.metas.lock().expect("meta cache");
        cache.retain(|_, (at, _)| at.elapsed() < META_TTL);
        cache.insert(key, (Instant::now(), meta.clone()));
        Ok(meta)
    }

    /// Every source Comet lists for a video, cached for a while. `notices`
    /// are Comet's messages when it returned none.
    pub async fn sources(&self, video: &VideoRef) -> joshflix_core::Result<(Arc<Vec<Source>>, Vec<String>)> {
        let key = video.video_id();
        if let Some((at, sources)) = self.inner.sources.lock().expect("sources cache").get(&key)
            && at.elapsed() < SOURCES_TTL
        {
            return Ok((sources.clone(), Vec::new()));
        }
        let comet = self.comet().ok_or_else(|| joshflix_core::CoreError::Invalid("Add your Real-Debrid key first.".into()))?;
        let result = comet.streams(video).await?;
        let sources = Arc::new(result.sources);
        if !sources.is_empty() {
            let mut cache = self.inner.sources.lock().expect("sources cache");
            cache.retain(|_, (at, _)| at.elapsed() < SOURCES_TTL);
            cache.insert(key, (Instant::now(), sources.clone()));
        }
        Ok((sources, result.notices))
    }

    /// Forget cached sources (the key changed).
    pub fn clear_sources(&self) {
        self.inner.sources.lock().expect("sources cache").clear();
    }
}

/// The web app: API, HLS and the browser app's files.
pub fn web_router(state: AppState) -> Router {
    let static_dir = state.config().static_dir.clone();
    let index = static_dir.join("index.html");
    let files = tower_http::services::ServeDir::new(&static_dir)
        .precompressed_gzip()
        .fallback(tower_http::services::ServeFile::new(index));
    Router::new()
        .merge(api::router())
        .merge(play::router())
        .merge(subtitles::router())
        .fallback_service(files)
        .layer(axum::middleware::from_fn_with_state(state.clone(), netguard::tailnet_only))
        .with_state(state)
}

/// The LAN listener: sync for the TV, and a health check.
pub fn sync_router(state: AppState) -> Router {
    Router::new()
        .merge(sync::router())
        .route("/healthz", axum::routing::get(|| async { "ok" }))
        .layer(axum::middleware::from_fn(netguard::private_only))
        .with_state(state)
}
