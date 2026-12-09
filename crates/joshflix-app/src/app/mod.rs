//! The controller: owns all app state and focus, reacts to keys and async
//! results, and pushes view state into the Slint globals.
//!
//! It lives in a thread-local on the UI thread. Background work runs on a
//! tokio runtime and reports back with [`Controller::spawn`], which hops to
//! the UI thread through `slint::invoke_from_event_loop`.

mod actions;
mod browse;
mod detail;
mod dialog;
mod grids;
mod images;
mod pairing;
mod player;
mod search;
mod settings;
mod sources;
mod start;
mod sync;

use std::cell::RefCell;
use std::future::Future;
use std::rc::Rc;
use std::time::Duration;

use joshflix_core::cinemeta::{CatalogQuery, Cinemeta, MetaPreview};
use joshflix_core::http::Http;
use joshflix_core::images::ImageLoader;
use joshflix_core::pairing::Relay;
use joshflix_core::release::DisplayCaps;
use joshflix_core::store::{Settings, Store};
use joshflix_core::subtitles::OpenSubtitles;
use joshflix_core::update::Updater;
use joshflix_core::{MediaKind, VideoRef};
use slint::{ComponentHandle, Global, ModelRc, SharedString, VecModel};

use crate::platform::Platform;
use crate::video::VideoHost;
use crate::{
    AppState, AppWindow, Icons, NavItem, Poster, RailState, Screen,
};

pub use browse::BrowseCtl;
pub use images::{ImageCache, ImageKind, ImageSlot};
pub use settings::VERSION_NAME;

/// Shared services, cheap to clone into background tasks.
#[derive(Clone)]
pub struct Services {
    pub http: Http,
    pub cinemeta: Cinemeta,
    /// The relay's catalogs (trending, acclaimed, rom-coms, Christmas movies, streaming services).
    pub lists: Cinemeta,
    pub subtitles: OpenSubtitles,
    pub store: Store,
    pub images: ImageLoader,
    pub relay: Relay,
    pub updater: Updater,
    /// Shares progress, My List and searches with the web server.
    pub sync: Option<joshflix_core::sync::SyncClient>,
}

impl Services {
    /// The client that serves `query`: the relay for its own catalogs, Cinemeta otherwise.
    pub fn catalogs_for(&self, query: &CatalogQuery) -> Cinemeta {
        if query.catalog.is_relay() { self.lists.clone() } else { self.cinemeta.clone() }
    }
}

/// Remote keys after mapping in `app.slint`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Key {
    Left,
    Right,
    Up,
    Down,
    Ok,
    /// OK released (OK itself waits for this on cards: held, it opens the action sheet).
    OkUp,
    Back,
    Backspace,
    Menu,
    PageUp,
    PageDown,
    Char(char),
    // Remote media keys (Android only; they bypass Slint).
    PlayPause,
    Play,
    Pause,
    Stop,
    FastForward,
    Rewind,
    Next,
    Previous,
    Captions,
    AudioTrack,
    Search,
}

impl Key {
    /// Parse the strings `app.slint` sends. Returns (key, is_repeat).
    pub fn parse(raw: &str) -> Option<(Self, bool)> {
        let (base, repeat) = match raw.strip_suffix('+') {
            Some(base) if base == "left" || base == "right" || base == "ok" => (base, true),
            _ => (raw, false),
        };
        let key = match base {
            "left" => Self::Left,
            "right" => Self::Right,
            "up" => Self::Up,
            "down" => Self::Down,
            "ok" => Self::Ok,
            "okup" => Self::OkUp,
            "back" => Self::Back,
            "backspace" => Self::Backspace,
            "menu" => Self::Menu,
            "pageup" => Self::PageUp,
            "pagedown" => Self::PageDown,
            "playpause" => Self::PlayPause,
            "play" => Self::Play,
            "pause" => Self::Pause,
            "stop" => Self::Stop,
            "fastforward" => Self::FastForward,
            "rewind" => Self::Rewind,
            "next" => Self::Next,
            "previous" => Self::Previous,
            "captions" => Self::Captions,
            "audiotrack" => Self::AudioTrack,
            "search" => Self::Search,
            other => {
                let c = other.strip_prefix("char:")?.chars().next()?;
                if c.is_control() || ('\u{f700}'..='\u{f8ff}').contains(&c) {
                    return None;
                }
                Self::Char(c)
            }
        };
        Some((key, repeat))
    }
}

/// How long "Press Back again to exit" waits for the second Back.
const EXIT_WINDOW: Duration = Duration::from_millis(2500);

/// Top-level sections reachable from the rail, in rail order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Section {
    Search,
    Home,
    Movies,
    Shows,
    Discover,
    MyList,
    Settings,
}

pub const SECTIONS: [Section; 7] = [
    Section::Search,
    Section::Home,
    Section::Movies,
    Section::Shows,
    Section::Discover,
    Section::MyList,
    Section::Settings,
];

impl Section {
    fn index(self) -> usize {
        SECTIONS.iter().position(|s| *s == self).unwrap_or(1)
    }
}

/// What a card opens.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenTarget {
    pub kind: MediaKind,
    pub id: String,
    pub preview: Option<MetaPreview>,
    /// Land on the Resume button (Continue Watching).
    pub focus_resume: bool,
}

thread_local! {
    static CONTROLLER: RefCell<Option<Controller>> = const { RefCell::new(None) };
}

/// Run `f` with the controller (no-op before init or during re-entrant use).
pub fn with_controller(f: impl FnOnce(&mut Controller)) {
    CONTROLLER.with(|cell| {
        if let Ok(mut slot) = cell.try_borrow_mut()
            && let Some(controller) = slot.as_mut()
        {
            f(controller);
        }
    });
}

pub fn install(controller: Controller) {
    CONTROLLER.with(|cell| *cell.borrow_mut() = Some(controller));
}

pub fn uninstall() {
    CONTROLLER.with(|cell| {
        if let Ok(mut slot) = cell.try_borrow_mut()
            && let Some(mut controller) = slot.take()
        {
            controller.shutdown();
        }
    });
}

pub struct Controller {
    pub ui: AppWindow,
    pub svc: Services,
    pub rt: tokio::runtime::Handle,
    pub platform: Rc<dyn Platform>,
    pub video: Rc<VideoHost>,
    pub settings: Settings,
    pub caps: DisplayCaps,
    pub images: ImageCache,

    pub screen: Screen,
    pub section: Section,
    pub rail_focus: bool,
    pub rail_index: usize,
    /// Screens to return to with Back (detail → player stack).
    pub back_stack: Vec<Screen>,

    pub browse: Vec<BrowseCtl>,
    pub search: search::SearchCtl,
    pub discover: grids::DiscoverCtl,
    pub mylist: grids::MyListCtl,
    pub settings_ctl: settings::SettingsCtl,
    pub detail: Option<detail::DetailCtl>,
    pub sources: sources::SourcesCtl,
    pub start: start::StartCtl,
    pub player: Option<player::PlayerCtl>,
    pub pairing: pairing::PairingCtl,
    pub onboarding_step: i32,
    pub dialog: Option<dialog::DialogCtl>,

    /// Compatibility mode was entered automatically; save it once frames show.
    pub pending_compat_save: bool,
    /// ExoPlayer couldn't play this stream URL: mpv plays it (and its reopens).
    pub mpv_for: Option<String>,
    /// Bumped to invalidate in-flight next-episode lookups.
    pub autoplay_generation: u64,
    /// The app is in the background (Android paused it).
    pub backgrounded: bool,
    /// OK went down on a card: `Some(true)` once held long enough for the action sheet.
    ok_pending: Option<bool>,
    /// Back on Home's rail asked to exit: a second Back soon after leaves.
    exit_armed_at: Option<std::time::Instant>,
    menu_target: Option<actions::MenuTarget>,
    /// Sends settings to the thread that writes them (see `save_settings`).
    settings_writer: Option<std::sync::mpsc::Sender<Settings>>,
    /// Sends progress and My List writes to their thread (see `store_write`).
    store_writer: Option<std::sync::mpsc::Sender<StoreJob>>,
    /// The player's track menu rows.
    track_menu_model: Rc<VecModel<crate::TrackItem>>,
    toast_timer: slint::Timer,
    tick_timer: slint::Timer,
    pub update_available: Option<joshflix_core::update::AvailableUpdate>,
    sync: sync::SyncCtl,
}

impl Controller {
    pub fn new(
        ui: AppWindow,
        svc: Services,
        rt: tokio::runtime::Handle,
        platform: Rc<dyn Platform>,
        video: Rc<VideoHost>,
    ) -> Self {
        let settings = svc.store.settings().unwrap_or_default();
        register_secrets(&settings);
        let caps = platform.display_caps();
        let images = ImageCache::new(svc.images.clone(), rt.clone(), ui.window().scale_factor());
        Self {
            ui,
            rt,
            platform,
            video,
            caps,
            images,
            screen: Screen::Onboarding,
            section: Section::Home,
            rail_focus: false,
            rail_index: Section::Home.index(),
            back_stack: Vec::new(),
            browse: vec![
                BrowseCtl::new(Section::Home),
                BrowseCtl::new(Section::Movies),
                BrowseCtl::new(Section::Shows),
            ],
            search: search::SearchCtl::new(),
            discover: grids::DiscoverCtl::new(),
            mylist: grids::MyListCtl::new(),
            settings_ctl: settings::SettingsCtl::new(),
            detail: None,
            sources: sources::SourcesCtl::default(),
            start: start::StartCtl::default(),
            player: None,
            pairing: pairing::PairingCtl::new(),
            onboarding_step: 0,
            dialog: None,
            pending_compat_save: false,
            mpv_for: None,
            autoplay_generation: 0,
            backgrounded: false,
            ok_pending: None,
            exit_armed_at: None,
            menu_target: None,
            track_menu_model: Rc::new(VecModel::default()),
            settings_writer: None,
            store_writer: None,
            toast_timer: slint::Timer::default(),
            tick_timer: slint::Timer::default(),
            update_available: None,
            sync: sync::SyncCtl::default(),
            settings,
            svc,
        }
    }

    /// First paint: onboarding or Home.
    pub fn start(&mut self) {
        let icons = Icons::get(&self.ui);
        let nav: Vec<NavItem> = [
            ("Search", icons.get_search()),
            ("Home", icons.get_home()),
            ("Movies", icons.get_film()),
            ("Shows", icons.get_tv()),
            ("Discover", icons.get_compass()),
            ("My List", icons.get_bookmark()),
            ("Settings", icons.get_settings()),
        ]
        .into_iter()
        .map(|(label, icon)| NavItem { label: label.into(), icon })
        .collect();
        RailState::get(&self.ui).set_items(ModelRc::new(VecModel::from(nav)));

        self.images.set_scale(self.ui.window().scale_factor());
        // A 250 ms heartbeat drives the player overlay, countdowns and timers.
        self.tick_timer.start(slint::TimerMode::Repeated, Duration::from_millis(250), || {
            with_controller(Controller::tick);
        });

        // Development: JOSHFLIX_RD_KEY skips onboarding with a given key.
        if let Ok(key) = std::env::var("JOSHFLIX_RD_KEY")
            && !self.settings.has_rd_key()
        {
            self.save_settings(|s| {
                s.rd_api_key = Some(key);
                s.onboarding_done = true;
            });
        }
        if self.settings.onboarding_done && self.settings.has_rd_key() {
            self.go_section(Section::Home);
            // The action sheet has no button: say how to reach it, for the first few launches.
            if self.settings.hold_tips_shown < 3 {
                slint::Timer::single_shot(Duration::from_secs(4), || {
                    with_controller(|c| {
                        // Counted only when it actually showed.
                        if c.dialog.is_none() && c.screen == Screen::Browse {
                            c.save_settings(|s| s.hold_tips_shown += 1);
                            c.toast("Tip: hold OK on a title for more options");
                        }
                    });
                });
            }
            self.refresh_account_silently();
            self.check_for_update(false);
            self.sync_soon();
        } else {
            self.show_onboarding();
        }
        self.images.prune_later();
    }

    pub fn shutdown(&mut self) {
        self.stop_playback(true);
        self.pairing.cancel();
        self.video.shutdown();
    }

    // ---- async bridge ----

    /// Run `future` on the runtime, then `done` on the UI thread with the controller.
    pub fn spawn<T: Send + 'static>(
        &self,
        future: impl Future<Output = T> + Send + 'static,
        done: impl FnOnce(&mut Controller, T) + Send + 'static,
    ) {
        self.rt.spawn(async move {
            let value = future.await;
            let _ = slint::invoke_from_event_loop(move || with_controller(|c| done(c, value)));
        });
    }

    pub fn rd_key(&self) -> Option<String> {
        self.settings.rd_api_key.clone().filter(|k| !k.trim().is_empty())
    }

    /// Change settings now; the database write (an fsync, tens of ms on TV
    /// flash) happens on a writer thread, in order. Only the controller
    /// writes settings, so the copy here is the truth.
    pub fn save_settings(&mut self, change: impl FnOnce(&mut Settings)) {
        let mut settings = self.settings.clone();
        change(&mut settings);
        if settings == self.settings {
            return;
        }
        register_secrets(&settings);
        if settings.recent_searches != self.settings.recent_searches {
            // Searches sync: they go through their own store call.
            let searches = settings.recent_searches.clone();
            self.store_write(move |store| store.set_recent_searches(searches), |_, result| {
                if let Err(e) = result {
                    tracing::warn!("save recent searches: {e}");
                }
            });
        }
        self.settings = settings.clone();
        let writer = self.settings_writer.get_or_insert_with(|| settings_writer(self.svc.store.clone()));
        if let Err(unsent) = writer.send(settings) {
            // No writer thread: write here, and try a new thread next time.
            self.settings_writer = None;
            if let Err(e) = self.svc.store.save_settings(&unsent.0) {
                self.toast(&format!("Couldn't save settings: {e}"));
            }
        }
    }

    /// Run a progress or My List write on the store's writer thread (fsyncs
    /// stay off the UI thread, and writes land in the order they were
    /// made), then `done` on the UI thread.
    pub fn store_write<T: Send + 'static>(
        &mut self,
        job: impl FnOnce(&Store) -> T + Send + 'static,
        done: impl FnOnce(&mut Controller, T) + Send + 'static,
    ) {
        let store = self.svc.store.clone();
        let task: StoreJob = Box::new(move || {
            let value = job(&store);
            let _ = slint::invoke_from_event_loop(move || {
                with_controller(|c| {
                    done(c, value);
                    c.sync_soon();
                })
            });
        });
        let writer = self.store_writer.get_or_insert_with(store_writer);
        if let Err(unsent) = writer.send(task) {
            self.store_writer = None;
            self.rt.spawn_blocking(unsent.0);
        }
    }

    // ---- toast ----

    pub fn toast(&mut self, message: &str) {
        let state = AppState::get(&self.ui);
        state.set_toast(message.into());
        state.set_toast_shown(true);
        let weak = self.ui.as_weak();
        self.toast_timer.start(slint::TimerMode::SingleShot, Duration::from_millis(3200), move || {
            if let Some(ui) = weak.upgrade() {
                AppState::get(&ui).set_toast_shown(false);
            }
        });
    }

    // ---- screens & navigation ----

    pub fn set_screen(&mut self, screen: Screen) {
        self.screen = screen;
        let state = AppState::get(&self.ui);
        state.set_screen(screen);
        state.set_video_visible(screen == Screen::Player && self.player.as_ref().is_some_and(|p| p.video_shown));
        state.set_video_behind(crate::video::surface_mode());
        // mpv holds its own surface (Android) only while the player is open.
        crate::video::want_video(screen == Screen::Player);
        self.video.set_visible(state.get_video_visible());
        self.ui.window().request_redraw();
    }

    fn set_rail(&mut self, focus: bool) {
        self.rail_focus = focus;
        let rail = RailState::get(&self.ui);
        rail.set_expanded(focus);
        rail.set_focused_index(self.rail_index as i32);
        rail.set_selected(self.section.index() as i32);
        AppState::get(&self.ui).set_content_active(!focus);
    }

    pub fn go_section(&mut self, section: Section) {
        if self.player.is_some() {
            self.stop_playback(true);
        }
        if self.pairing_open() {
            self.close_settings_pairing();
        }
        self.section = section;
        self.rail_index = section.index();
        self.back_stack.clear();
        self.detail = None;
        match section {
            Section::Home | Section::Movies | Section::Shows => {
                self.set_screen(Screen::Browse);
                self.show_browse(section);
            }
            Section::Search => {
                self.set_screen(Screen::Search);
                self.show_search();
            }
            Section::Discover => {
                self.set_screen(Screen::Discover);
                self.show_discover();
            }
            Section::MyList => {
                self.set_screen(Screen::Mylist);
                self.show_mylist();
            }
            Section::Settings => {
                self.set_screen(Screen::Settings);
                self.show_settings();
            }
        }
        self.set_rail(false);
    }

    /// Back from a pushed screen (detail/player).
    pub fn pop_screen(&mut self) {
        match self.back_stack.pop() {
            Some(Screen::Detail) => {
                self.set_screen(Screen::Detail);
                self.refresh_detail_after_playback();
            }
            Some(Screen::Player) => self.set_screen(Screen::Player),
            Some(other) => {
                self.set_screen(other);
                self.refresh_section();
            }
            None => self.go_section(self.section),
        }
    }

    /// Re-read Continue Watching and My List for the section on screen.
    pub(super) fn refresh_local_rows(&mut self) {
        match self.section {
            Section::Home | Section::Movies | Section::Shows => self.show_browse(self.section),
            Section::MyList => self.show_mylist(),
            _ => {}
        }
    }

    fn refresh_section(&mut self) {
        match self.section {
            Section::Home | Section::Movies | Section::Shows => self.show_browse(self.section),
            Section::MyList => self.show_mylist(),
            _ => {}
        }
        self.set_rail(false);
    }

    pub fn open(&mut self, target: OpenTarget) {
        if self.screen != Screen::Detail {
            self.back_stack.push(self.screen);
        }
        self.open_detail(target);
    }

    // ---- keys ----

    /// Every key from the UI. Returns false to let the platform handle it
    /// (Back on Home exits the app).
    pub fn on_key(&mut self, raw: &str) -> bool {
        let Some((key, repeat)) = Key::parse(raw) else { return false };
        if let Some(handled) = self.ok_hold_key(key, repeat) {
            return handled;
        }
        self.dispatch_key(key, repeat)
    }

    fn dispatch_key(&mut self, key: Key, repeat: bool) -> bool {
        if matches!(key, Key::OkUp) || (key == Key::Ok && repeat) {
            return true;
        }
        if self.dialog.is_some() {
            return self.dialog_key(key);
        }
        if self.sources.resolving.is_some() {
            return self.resolve_key(key);
        }
        if self.sources.open {
            return self.sources_key(key);
        }
        // The remote's Search button jumps to Search from anywhere but the player.
        if key == Key::Search && self.screen != Screen::Player && self.screen != Screen::Onboarding {
            self.go_section(Section::Search);
            return true;
        }
        match self.screen {
            Screen::Onboarding => self.onboarding_key(key),
            Screen::Player => self.player_key(key, repeat),
            Screen::Detail => self.detail_key(key),
            _ if self.rail_focus => self.rail_key(key),
            Screen::Browse => self.browse_key(key),
            Screen::Search => self.search_key(key),
            Screen::Discover => self.discover_key(key),
            Screen::Mylist => self.mylist_key(key),
            Screen::Settings => self.settings_key(key),
        }
    }

    /// Content moved left past its edge: give the rail focus.
    pub fn focus_rail(&mut self) -> bool {
        self.rail_index = self.section.index();
        self.set_rail(true);
        true
    }

    fn rail_key(&mut self, key: Key) -> bool {
        match key {
            Key::Up => {
                self.rail_index = self.rail_index.saturating_sub(1);
                self.set_rail(true);
            }
            Key::Down => {
                self.rail_index = (self.rail_index + 1).min(SECTIONS.len() - 1);
                self.set_rail(true);
            }
            Key::Right => {
                if SECTIONS[self.rail_index] != self.section {
                    self.go_section(SECTIONS[self.rail_index]);
                } else {
                    self.set_rail(false);
                }
            }
            Key::Ok => self.go_section(SECTIONS[self.rail_index]),
            Key::Back => {
                if self.section != Section::Home {
                    self.go_section(Section::Home);
                    self.focus_rail();
                } else if self.exit_armed_at.is_some_and(|t| t.elapsed() < EXIT_WINDOW) {
                    // Let Android close the app.
                    return false;
                } else {
                    self.exit_armed_at = Some(std::time::Instant::now());
                    self.toast("Press Back again to exit");
                }
            }
            _ => {}
        }
        true
    }

    /// The activity went to the background (or came back).
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn on_app_visibility(&mut self, visible: bool) {
        self.backgrounded = !visible;
        if visible {
            self.sync_soon();
        }
        if !visible {
            self.pause_for_background();
        } else if self.player.as_mut().is_some_and(|p| std::mem::take(&mut p.reconnect_on_return)) {
            self.reconnect("the stream dropped");
        } else if self.player.is_some() {
            self.platform.keep_screen_on(true);
        }
    }

    fn tick(&mut self) {
        let scale = self.ui.window().scale_factor();
        if (scale - self.images.scale()).abs() > 0.01 {
            self.images.set_scale(scale);
        }
        self.player_tick();
        self.resolve_tick();
        self.sync_tick();
    }
}


type StoreJob = Box<dyn FnOnce() + Send>;

/// The thread that runs store writes one after another.
fn store_writer() -> std::sync::mpsc::Sender<StoreJob> {
    let (tx, rx) = std::sync::mpsc::channel::<StoreJob>();
    let spawned = std::thread::Builder::new().name("store-writer".into()).spawn(move || {
        while let Ok(job) = rx.recv() {
            job();
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("store writer: {e}");
    }
    tx
}

/// A thread that writes settings in the order they changed, skipping to the
/// newest when several queue up.
fn settings_writer(store: Store) -> std::sync::mpsc::Sender<Settings> {
    let (tx, rx) = std::sync::mpsc::channel::<Settings>();
    let spawned = std::thread::Builder::new().name("settings-writer".into()).spawn(move || {
        while let Ok(mut settings) = rx.recv() {
            while let Ok(newer) = rx.try_recv() {
                settings = newer;
            }
            if let Err(e) = store.save_settings(&settings) {
                tracing::warn!("save settings: {e}");
                let message = format!("Couldn't save settings: {e}");
                let _ = slint::invoke_from_event_loop(move || with_controller(|c| c.toast(&message)));
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("settings writer: {e}");
    }
    tx
}

/// Keep the Real-Debrid key, and the Comet config that embeds it, out of uploaded logs.
fn register_secrets(settings: &Settings) {
    if let Some(key) = settings.rd_api_key.as_deref().filter(|k| !k.trim().is_empty()) {
        crate::logsink::add_secret(key);
        crate::logsink::add_secret(&joshflix_core::comet::config_segment(key));
    }
}

/// A `Poster` without artwork.
pub fn poster(id: &str, kind: MediaKind, title: &str, subtitle: &str) -> Poster {
    Poster {
        id: id.into(),
        kind: kind.as_str().into(),
        title: title.into(),
        subtitle: subtitle.into(),
        image: slint::Image::default(),
        has_image: false,
        progress: 0.0,
        badge: SharedString::new(),
    }
}

pub fn shared(s: impl AsRef<str>) -> SharedString {
    SharedString::from(s.as_ref())
}


pub fn video_title(name: &str, video: &VideoRef, episode_title: Option<&str>) -> (String, String) {
    match (video.episode_label(), episode_title) {
        (Some(label), Some(title)) => (name.to_owned(), format!("{label} · {title}")),
        (Some(label), None) => (name.to_owned(), label),
        _ => (name.to_owned(), String::new()),
    }
}



