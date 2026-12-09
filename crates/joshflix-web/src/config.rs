//! Configuration from the environment (see `deploy/web/README.md`).

use std::net::SocketAddr;
use std::path::PathBuf;

/// Everything the server needs. Tests build it directly.
#[derive(Debug, Clone)]
pub struct Config {
    /// The web app's listen address. Loopback: `tailscale serve` publishes it.
    pub web_bind: SocketAddr,
    /// The TV sync listener, on the LAN. `None` turns sync off.
    pub sync_bind: Option<SocketAddr>,
    /// Bearer token the TV sends to sync. Sync is off without one.
    pub sync_token: Option<String>,
    /// Database, caches and HLS segments.
    pub data_dir: PathBuf,
    /// The built browser app (`web/dist`).
    pub static_dir: PathBuf,
    /// Tailscale logins allowed to use the web app (the `Tailscale-User-Login`
    /// header `tailscale serve` adds). Empty: anyone on the tailnet.
    pub allowed_logins: Vec<String>,
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
    /// Threads one ffmpeg re-encode may use.
    pub encode_threads: u32,
    pub comet_url: Option<String>,
    pub rd_api_base: Option<String>,
    /// The Joshflix relay, which builds the browse rows (trending, acclaimed,
    /// rom-coms, Christmas movies, streaming services). Without it those rows
    /// are left out.
    pub relay_url: Option<String>,
}

impl Config {
    pub fn new(data_dir: impl Into<PathBuf>, static_dir: impl Into<PathBuf>) -> Self {
        Self {
            web_bind: SocketAddr::from(([127, 0, 0, 1], 8790)),
            sync_bind: None,
            sync_token: None,
            data_dir: data_dir.into(),
            static_dir: static_dir.into(),
            allowed_logins: Vec::new(),
            ffmpeg: "ffmpeg".into(),
            ffprobe: "ffprobe".into(),
            encode_threads: 16,
            comet_url: None,
            rd_api_base: None,
            relay_url: None,
        }
    }

    pub fn from_env() -> Result<Self, String> {
        let var = |name: &str| std::env::var(name).ok().map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        let home = var("HOME").map(PathBuf::from).ok_or("HOME is not set")?;
        let data_dir = var("JOSHFLIX_WEB_DATA").map_or_else(|| home.join(".local/share/joshflix-web"), PathBuf::from);
        let static_dir = var("JOSHFLIX_WEB_STATIC").map_or_else(|| data_dir.join("dist"), PathBuf::from);
        let mut config = Self::new(data_dir, static_dir);
        if let Some(bind) = var("JOSHFLIX_WEB_BIND") {
            config.web_bind = bind.parse().map_err(|e| format!("JOSHFLIX_WEB_BIND {bind:?}: {e}"))?;
        }
        config.sync_token = var("JOSHFLIX_SYNC_TOKEN");
        if let Some(token) = &config.sync_token
            && token.len() < 24
        {
            return Err("JOSHFLIX_SYNC_TOKEN must be at least 24 characters".into());
        }
        config.sync_bind = match var("JOSHFLIX_WEB_SYNC_BIND") {
            Some(bind) if bind == "off" => None,
            Some(bind) => Some(bind.parse().map_err(|e| format!("JOSHFLIX_WEB_SYNC_BIND {bind:?}: {e}"))?),
            None => Some(SocketAddr::from(([0, 0, 0, 0], 8791))),
        };
        if config.sync_token.is_none() {
            config.sync_bind = None;
        }
        config.allowed_logins = var("JOSHFLIX_WEB_ALLOWED_LOGINS")
            .map(|v| v.split(',').map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect())
            .unwrap_or_default();
        if let Some(path) = var("JOSHFLIX_FFMPEG") {
            config.ffmpeg = path.into();
        }
        if let Some(path) = var("JOSHFLIX_FFPROBE") {
            config.ffprobe = path.into();
        }
        if let Some(threads) = var("JOSHFLIX_ENCODE_THREADS") {
            config.encode_threads = threads.parse().map_err(|e| format!("JOSHFLIX_ENCODE_THREADS: {e}"))?;
        }
        config.comet_url = var("JOSHFLIX_COMET_URL");
        config.rd_api_base = var("JOSHFLIX_RD_API_BASE");
        config.relay_url = var("JOSHFLIX_RELAY_URL").map(|url| url.trim_end_matches('/').to_owned());
        if let Some(url) = &config.relay_url
            && !(url.starts_with("http://") || url.starts_with("https://"))
        {
            return Err("JOSHFLIX_RELAY_URL must start with http:// or https://".into());
        }
        Ok(config)
    }
}
