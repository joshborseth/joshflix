//! Joshflix: a native Rust TV app. Slint draws the UI, Media3 ExoPlayer plays
//! video on Android TVs (libmpv on desktop, and as the TV's fallback), Comet
//! finds Real-Debrid sources and Cinemeta supplies titles and artwork.

slint::include_modules!();

#[cfg(target_os = "android")]
mod android_platform;
#[cfg(target_os = "android")]
mod vsync;
mod app;
#[cfg(target_os = "android")]
mod audio_fx;
#[cfg(target_os = "android")]
mod exo;
mod exo_tracks;
mod format;
mod keyboard;
mod logsink;
mod perf;
pub mod platform;
mod screen_colors;
mod video;
#[cfg(target_os = "android")]
mod video_surface;

use std::rc::Rc;

use joshflix_core::cinemeta::Cinemeta;
use joshflix_core::http::Http;
use joshflix_core::images::ImageLoader;
use joshflix_core::pairing::Relay;
use joshflix_core::store::Store;
use joshflix_core::subtitles::OpenSubtitles;
use joshflix_core::update::Updater;
use slint::ComponentHandle;

use crate::app::{Controller, Services, with_controller};
use crate::platform::Platform;
use crate::video::VideoHost;

/// The private relay (pairing, updates, TV logs). Set at build time with
/// `JOSHFLIX_SERVER_URL` (`cargo xtask apk` requires it for release builds),
/// or at runtime on desktop with the same env var. Without either, the app
/// looks for a relay on the same machine.
pub const DEFAULT_SERVER: &str = match option_env!("JOSHFLIX_SERVER_URL") {
    Some(url) => url,
    None => "http://127.0.0.1:8788",
};

/// The web server's sync endpoint (`joshflix-web` on the home LAN) and its
/// token, set at build time from `.local/relay.env` by `cargo xtask apk`, or
/// at runtime with the same env vars. Without both, nothing syncs.
const DEFAULT_SYNC_URL: Option<&str> = option_env!("JOSHFLIX_SYNC_URL");
const DEFAULT_SYNC_TOKEN: Option<&str> = option_env!("JOSHFLIX_SYNC_TOKEN");

fn sync_client(http: &Http) -> Option<joshflix_core::sync::SyncClient> {
    let pick = |var: &str, built: Option<&str>| {
        std::env::var(var).ok().or_else(|| built.map(str::to_owned)).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty())
    };
    let url = pick("JOSHFLIX_SYNC_URL", DEFAULT_SYNC_URL)?;
    let token = pick("JOSHFLIX_SYNC_TOKEN", DEFAULT_SYNC_TOKEN)?;
    tracing::info!("sync with {url}");
    Some(joshflix_core::sync::SyncClient::new(http.clone(), url, token))
}

/// Development overrides from `<data dir>/dev.env` (`JOSHFLIX_*=value` lines).
/// The file lives in app-private storage, so on Android only adb root or
/// run-as can create it. Must run before any other thread starts.
fn load_dev_env(dir: &std::path::Path) {
    let Ok(text) = std::fs::read_to_string(dir.join("dev.env")) else { return };
    for line in text.lines() {
        if let Some((key, value)) = line.split_once('=') {
            let key = key.trim();
            if key.starts_with("JOSHFLIX_") {
                tracing::info!("dev override: {key}");
                // SAFETY: called at startup before the runtime or player threads exist.
                unsafe { std::env::set_var(key, value.trim()) };
            }
        }
    }
}

/// Build everything and run the UI until the window closes.
pub fn run(platform: Rc<dyn Platform>) -> Result<(), String> {
    load_dev_env(&platform.data_dir());
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .thread_name("joshflix-io")
        // Artwork decodes run here; on a TV's few slow cores they must not
        // take time from the UI thread while it animates.
        .on_thread_start(platform::lower_thread_priority)
        .enable_all()
        .build()
        .map_err(|e| format!("runtime: {e}"))?;

    let ui = AppWindow::new().map_err(|e| format!("window: {e}"))?;
    let http = Http::new().map_err(|e| e.to_string())?;
    let store = Store::open(&platform.data_dir().join("joshflix.redb")).map_err(|e| format!("storage: {e}"))?;
    let server = std::env::var("JOSHFLIX_SERVER_URL").unwrap_or_else(|_| DEFAULT_SERVER.to_owned());
    // TVs usually have no adb: their logs go to the relay.
    if cfg!(target_os = "android") {
        logsink::spawn_uploader(runtime.handle(), http.clone(), &server, &platform.device_label());
    }
    // The house lights can follow the colors on screen (through the relay).
    #[cfg(target_os = "android")]
    screen_colors::spawn(&server, video_surface::sample_screen);
    let services = Services {
        cinemeta: Cinemeta::new(http.clone()).with_cache_dir(platform.cache_dir().join("catalogs")),
        lists: Cinemeta::relay(http.clone(), server.clone()).with_cache_dir(platform.cache_dir().join("relay-catalogs")),
        subtitles: OpenSubtitles::new(http.clone()),
        images: ImageLoader::new(http.clone(), platform.cache_dir().join("artwork")),
        relay: Relay::new(http.clone(), server.clone()),
        updater: Updater::new(http.clone(), server),
        sync: sync_client(&http),
        store,
        http,
    };

    let video = VideoHost::new();
    let settings = services.store.settings().unwrap_or_default();
    // mpv: Automatic means compatibility (MediaCodec copy-back): it's what
    // mpv-android uses by default, and zero-copy through AImageReader stalled
    // on the only Android device it was tried on. "Hardware" in Settings opts
    // into zero-copy.
    let compat = settings.video_compat_mode.unwrap_or(true);
    video.set_compat_setting(compat);
    // ExoPlayer plays on a TV unless Settings ask for mpv; mpv starts only
    // when a file needs it.
    let exo = video::exo_available();
    video.set_exo_ok(exo);
    tracing::info!("video player: {}", if !exo { "mpv (ExoPlayer unavailable)" } else if settings.use_mpv { "mpv (Settings)" } else { "ExoPlayer" });
    let exo_started = exo
        && !settings.use_mpv
        && match video.use_engine(video::Engine::Exo, platform.audio_session()) {
            Ok(()) => true,
            Err(e) => {
                tracing::error!("ExoPlayer: {e}; using mpv");
                video.set_exo_ok(false);
                false
            }
        };
    if !exo_started {
        video.set_player(VideoHost::create_player(compat, platform.audio_session()), compat);
    }
    video.attach(&ui);

    AppState::get(&ui).on_key(|key| {
        let mut handled = false;
        with_controller(|c| handled = c.on_key(&key));
        #[cfg(target_os = "android")]
        android_platform::report_key_handled(handled);
        handled
    });

    app::install(Controller::new(ui.clone_strong(), services, runtime.handle().clone(), platform, video));
    with_controller(Controller::start);
    let result = ui.run().map_err(|e| format!("event loop: {e}"));
    // Nothing plays once the UI is gone (the process can outlive it).
    screen_colors::set_now_playing(false, None);
    app::uninstall();
    runtime.shutdown_timeout(std::time::Duration::from_secs(1));
    result
}

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
fn android_main(app: android_activity::AndroidApp) {
    // logcat, plus the buffer that `logsink` uploads to the relay.
    let logcat = android_logger::AndroidLogger::new(
        android_logger::Config::default()
            .with_max_level(log::LevelFilter::Info)
            .with_tag("joshflix"),
    );
    if log::set_logger(Box::leak(Box::new(logsink::TeeLogger { logcat }))).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
    std::panic::set_hook(Box::new(|info| log::error!("panic: {info}")));
    let tv = android_platform::TvPlatform::new(
        app.clone(),
        Box::new(|key| {
            let mut handled = false;
            with_controller(|c| handled = c.on_key(key));
            handled
        }),
        Box::new(|visible| with_controller(|c| c.on_app_visibility(visible))),
    );
    match tv.map(|tv| slint::platform::set_platform(Box::new(tv))) {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            log::error!("set_platform: {e}");
            return;
        }
        Err(e) => {
            log::error!("platform: {e}");
            return;
        }
    }
    video_surface::init(app.vm_as_ptr(), app.activity_as_ptr());
    let platform = Rc::new(platform::android::Android::new(app));
    joshflix_player::android::set_java_vm(platform.vm_ptr());
    if let Err(e) = run(platform) {
        log::error!("joshflix: {e}");
    }
}
