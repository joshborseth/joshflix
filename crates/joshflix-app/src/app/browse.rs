//! Home, Movies and Shows: a hero for the focused title over rows of posters.

use std::rc::Rc;
use std::time::Duration;

use joshflix_core::MediaKind;
use joshflix_core::cinemeta::{CatalogId, CatalogQuery, MetaPreview, metahub_size};
use joshflix_core::store::Progress;
use slint::{Global, Image, Model, ModelRc, VecModel};

use super::{Controller, ImageKind, ImageSlot, Key, OpenTarget, Section, poster, shared, with_controller};
use crate::format;
use crate::{BrowseState, Hero, Poster, Row};

/// How long focus must rest before the hero follows it. Swapping the hero
/// lays out its text and uploads a full-width backdrop to the GPU, which costs
/// a TV several frames: done on every move, it stuttered the row scroll and
/// queued decodes for titles already passed. Waiting lets held keys and quick
/// presses scroll smoothly, and the update lands as the scroll comes to rest
/// (`Theme.scroll` is 300 ms, nearly settled by now).
const HERO_SETTLE: Duration = Duration::from_millis(200);

/// Metahub's backdrop size, the same on every screen: "medium" and "large"
/// serve the same 1080p file, and one URL makes the detail page and the start
/// screen cache hits after the hero showed it.
pub const BACKDROP_SIZE: &str = "medium";

/// Everything shown in the hero for a focused card.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct HeroInfo {
    pub title: String,
    pub logo: Option<String>,
    pub backdrop: Option<String>,
    pub meta: String,
    pub rating: String,
    pub description: String,
}

impl HeroInfo {
    pub fn from_meta(meta: &MetaPreview) -> Self {
        Self {
            title: meta.name.clone(),
            logo: meta.logo.clone(),
            backdrop: meta
                .background
                .as_deref()
                .map(|b| metahub_size(b, BACKDROP_SIZE)),
            meta: format::meta_line(meta),
            rating: meta.imdb_rating.clone().unwrap_or_default(),
            description: meta.description.clone().unwrap_or_default(),
        }
    }
}

/// One card's data.
#[derive(Debug, Clone)]
pub struct RowItem {
    pub id: String,
    pub kind: MediaKind,
    pub title: String,
    pub subtitle: String,
    pub image: Option<String>,
    pub progress: f32,
    pub badge: String,
    pub hero: HeroInfo,
    pub target: OpenTarget,
    /// The Continue Watching entry this card shows.
    pub progress_record: Option<Progress>,
}

impl RowItem {
    pub fn from_meta(meta: &MetaPreview) -> Self {
        Self {
            id: meta.id.clone(),
            kind: meta.kind,
            title: meta.name.clone(),
            subtitle: meta.release_info.clone().unwrap_or_default(),
            image: meta.poster.as_deref().map(|p| metahub_size(p, "small")),
            progress: 0.0,
            badge: String::new(),
            hero: HeroInfo::from_meta(meta),
            target: OpenTarget { kind: meta.kind, id: meta.id.clone(), preview: Some(meta.clone()), focus_resume: false },
            progress_record: None,
        }
    }

    /// Continue Watching card.
    pub fn from_progress(p: &Progress) -> Self {
        let left = format::time_left(p.duration_secs - p.position_secs);
        let subtitle = match (p.video.episode_label(), &p.episode_title, p.up_next) {
            (Some(label), Some(title), true) => format!("Up next · {label} · {title}"),
            (Some(label), _, true) => format!("Up next · {label}"),
            (Some(label), Some(title), false) => format!("{label} · {title} · {left}"),
            (Some(label), None, false) => format!("{label} · {left}"),
            (None, _, _) => left,
        };
        Self {
            id: p.video.meta_id.clone(),
            kind: p.video.kind,
            title: p.name.clone(),
            subtitle,
            image: p.thumbnail.clone().or_else(|| p.background.clone()).or_else(|| p.poster.clone()),
            progress: if p.up_next { 0.0 } else { p.fraction() as f32 },
            badge: if p.up_next { "UP NEXT".into() } else { String::new() },
            hero: HeroInfo {
                title: p.name.clone(),
                logo: p.logo.clone(),
                backdrop: p.background.clone(),
                meta: match (&p.video.episode_label(), &p.episode_title) {
                    (Some(label), Some(title)) => format!("{label} · {title}"),
                    (Some(label), None) => label.clone(),
                    _ => format::time_left(p.duration_secs - p.position_secs),
                },
                rating: String::new(),
                // Continue Watching is where the action sheet matters most: say how to reach it.
                description: if p.up_next {
                    "Ready for the next episode.  ·  Hold OK for options".into()
                } else {
                    format!("Resume at {}  ·  Hold OK for options", format::clock(p.position_secs))
                },
            },
            // The page shows title and art at once, and stays usable if Cinemeta fails.
            target: OpenTarget {
                kind: p.video.kind,
                id: p.video.meta_id.clone(),
                preview: Some(MetaPreview {
                    id: p.video.meta_id.clone(),
                    kind: p.video.kind,
                    name: p.name.clone(),
                    poster: p.poster.clone(),
                    background: p.background.clone(),
                    logo: p.logo.clone(),
                    description: None,
                    release_info: None,
                    imdb_rating: None,
                    genres: vec![],
                    runtime: None,
                }),
                focus_resume: true,
            },
            progress_record: Some(p.clone()),
        }
    }

    pub fn to_poster(&self) -> Poster {
        let mut p = poster(&self.id, self.kind, &self.title, &self.subtitle);
        p.progress = self.progress;
        p.badge = shared(&self.badge);
        p
    }
}

#[derive(Debug, Clone)]
pub enum RowSource {
    Catalog(CatalogQuery),
    ContinueWatching,
    MyList,
}

pub struct RowCtl {
    pub title: String,
    pub source: RowSource,
    pub items: Vec<RowItem>,
    pub model: Rc<VecModel<Poster>>,
    pub focused: usize,
    pub loading: bool,
    pub wide: bool,
    pub empty_text: String,
    /// The network answered for this row (a saved copy mustn't replace it).
    pub fresh: bool,
    /// A network request for this row is in flight.
    pub fetching: bool,
}

impl RowCtl {
    pub fn new(title: impl Into<String>, source: RowSource) -> Self {
        let wide = matches!(source, RowSource::ContinueWatching);
        Self {
            title: title.into(),
            source,
            items: Vec::new(),
            model: Rc::new(VecModel::default()),
            focused: 0,
            loading: true,
            wide,
            empty_text: String::new(),
            fresh: false,
            fetching: false,
        }
    }

    pub fn set_items(&mut self, items: Vec<RowItem>) {
        // Same cards as shown (Continue Watching and My List reload on every
        // visit): keep the model, so the row's cards and textures survive.
        let same_card = |a: &RowItem, b: &RowItem| {
            a.id == b.id && a.subtitle == b.subtitle && a.progress == b.progress && a.badge == b.badge && a.image == b.image
        };
        let changed = self.items.iter().zip(&items).filter(|(a, b)| !same_card(a, b)).count();
        // Mostly the same cards (a few changed in place): patch them. A list
        // that shifted changes nearly every index: one reset is cheaper, and
        // its artwork comes straight back from the cache.
        if self.items.len() == items.len() && self.model.row_count() == items.len() && changed * 2 <= items.len() {
            // Patch changed cards only (a fresh catalog replacing the saved
            // one): a reset would rebuild every card and re-upload textures.
            for (i, (old, new)) in self.items.iter().zip(&items).enumerate() {
                if !same_card(old, new) {
                    self.model.set_row_data(i, new.to_poster());
                }
            }
        } else {
            self.model.set_vec(items.iter().map(RowItem::to_poster).collect::<Vec<_>>());
        }
        // Keep focus on the same title when the list moved under it.
        let focused_id = self.items.get(self.focused).map(|i| i.id.clone());
        if let Some(at) = focused_id.and_then(|id| items.iter().position(|i| i.id == id)) {
            self.focused = at;
        }
        self.items = items;
        self.focused = self.focused.min(self.items.len().saturating_sub(1));
        self.loading = false;
    }

    pub fn to_row(&self) -> Row {
        Row {
            title: shared(&self.title),
            items: ModelRc::from(self.model.clone()),
            focused_col: self.focused as i32,
            wide: self.wide,
            loading: self.loading,
            empty_text: shared(&self.empty_text),
            hidden: self.is_hidden(),
        }
    }

    pub fn image_urls(&self) -> Vec<Option<String>> {
        self.items.iter().map(|i| i.image.clone()).collect()
    }

    pub fn image_kind(&self) -> ImageKind {
        if self.wide { ImageKind::Wide } else { ImageKind::Poster }
    }

    /// Local rows (Continue Watching, My List) collapse when empty.
    pub fn is_hidden(&self) -> bool {
        !self.loading && self.items.is_empty() && !matches!(self.source, RowSource::Catalog(_))
    }

    pub fn height(&self) -> f32 {
        if self.is_hidden() {
            return 0.0;
        }
        // Matches PosterRow: 26 title + card + 18 gap.
        if self.wide { 26.0 + 110.0 + 34.0 + 18.0 } else { 26.0 + 156.0 + 18.0 }
    }

    pub fn is_navigable(&self) -> bool {
        !self.items.is_empty()
    }
}

pub struct BrowseCtl {
    pub section: Section,
    pub rows: Vec<RowCtl>,
    pub row: usize,
    pub model: Rc<VecModel<Row>>,
    pub loaded: bool,
    pub generation: u64,
    pub hero_backdrop: Option<String>,
    pub hero_logo: Option<String>,
    pub shown_backdrop: Option<String>,
    pub show_b: bool,
    /// Until the user moves, keep focus on the first row with content.
    pub user_moved: bool,
    /// Fires once focus has rested for `HERO_SETTLE`.
    hero_timer: slint::Timer,
}

impl BrowseCtl {
    pub fn new(section: Section) -> Self {
        Self {
            section,
            rows: Vec::new(),
            row: 0,
            model: Rc::new(VecModel::default()),
            loaded: false,
            generation: 0,
            hero_backdrop: None,
            hero_logo: None,
            shown_backdrop: None,
            show_b: false,
            user_moved: false,
            hero_timer: slint::Timer::default(),
        }
    }

    pub(super) fn focused_item(&self) -> Option<&RowItem> {
        let row = self.rows.get(self.row)?;
        row.items.get(row.focused)
    }
}

/// Row plan for each section. The relay builds the first rows (trending,
/// acclaimed, rom-coms, Christmas movies, each streaming service's most
/// popular); Cinemeta serves "New" and the genre rows. Christmas movies are on
/// Home and lead Movies only in the Christmas season.
fn plan(section: Section) -> Vec<RowCtl> {
    use joshflix_protocol::catalogs as lists;
    let today = format::today();
    let year = &today[..4];
    let christmas = lists::christmas_season(&today);
    let q = |kind, catalog| CatalogQuery::new(kind, catalog);
    let relay = |kind, list| RowSource::Catalog(CatalogQuery::new(kind, CatalogId::Relay(list)));
    let services = [
        (lists::NETFLIX, "Netflix"),
        (lists::HBO_MAX, "HBO Max"),
        (lists::DISNEY_PLUS, "Disney+"),
        (lists::PRIME_VIDEO, "Prime Video"),
        (lists::APPLE_TV, "Apple TV+"),
    ];
    let mut rows = Vec::new();
    match section {
        Section::Home => {
            rows.push(RowCtl::new("Continue Watching", RowSource::ContinueWatching));
            rows.push(RowCtl::new("My List", RowSource::MyList));
            if christmas {
                rows.push(RowCtl::new("Christmas Movies", relay(MediaKind::Movie, lists::CHRISTMAS)));
            }
            rows.push(RowCtl::new("Trending Movies", relay(MediaKind::Movie, lists::TRENDING)));
            rows.push(RowCtl::new("Trending Shows", relay(MediaKind::Series, lists::TRENDING)));
            rows.push(RowCtl::new("Critically Acclaimed Movies", relay(MediaKind::Movie, lists::ACCLAIMED)));
            rows.push(RowCtl::new("Classic Rom-Coms", relay(MediaKind::Movie, lists::ROMCOM)));
            rows.push(RowCtl::new("Award-Winning Shows", relay(MediaKind::Series, lists::ACCLAIMED)));
            rows.push(RowCtl::new("Popular Shows on Netflix", relay(MediaKind::Series, lists::NETFLIX)));
            rows.push(RowCtl::new("Popular Shows on HBO Max", relay(MediaKind::Series, lists::HBO_MAX)));
            rows.push(RowCtl::new("Popular Movies on Netflix", relay(MediaKind::Movie, lists::NETFLIX)));
            rows.push(RowCtl::new(format!("New in {year}: Movies"), RowSource::Catalog(q(MediaKind::Movie, CatalogId::Year).genre(year))));
        }
        Section::Movies | Section::Shows => {
            let movies = section == Section::Movies;
            let kind = if movies { MediaKind::Movie } else { MediaKind::Series };
            let christmas_row = || RowCtl::new("Christmas Movies", relay(kind, lists::CHRISTMAS));
            if movies && christmas {
                rows.push(christmas_row());
            }
            rows.push(RowCtl::new(if movies { "Trending Movies" } else { "Trending Shows" }, relay(kind, lists::TRENDING)));
            if movies {
                rows.push(RowCtl::new("Critically Acclaimed", relay(kind, lists::ACCLAIMED)));
                rows.push(RowCtl::new("Classic Rom-Coms", relay(kind, lists::ROMCOM)));
                if !christmas {
                    rows.push(christmas_row());
                }
            } else {
                rows.push(RowCtl::new("Award-Winning Shows", relay(kind, lists::ACCLAIMED)));
            }
            for (list, service) in services {
                rows.push(RowCtl::new(format!("Popular on {service}"), relay(kind, list)));
            }
            rows.push(RowCtl::new(format!("New in {year}"), RowSource::Catalog(q(kind, CatalogId::Year).genre(year))));
            for genre in ["Action", "Comedy", "Drama", "Sci-Fi", "Thriller", "Crime", "Animation", "Horror", "Documentary", "Romance", "Family", "Fantasy"] {
                rows.push(RowCtl::new(genre, RowSource::Catalog(q(kind, CatalogId::Top).genre(genre))));
            }
        }
        _ => {}
    }
    rows
}

impl Controller {
    pub(super) fn browse_index(&self, section: Section) -> usize {
        self.browse.iter().position(|b| b.section == section).unwrap_or(0)
    }

    pub fn show_browse(&mut self, section: Section) {
        let index = self.browse_index(section);
        if !self.browse[index].loaded {
            self.browse[index].loaded = true;
            self.browse[index].rows = plan(section);
            self.browse[index].generation += 1;
            let generation = self.browse[index].generation;
            for row in 0..self.browse[index].rows.len() {
                self.load_row(index, row, generation);
            }
        } else {
            // Local rows can change while away (progress, My List), and
            // catalog rows that failed (no network at startup) try again.
            for row in 0..self.browse[index].rows.len() {
                let r = &mut self.browse[index].rows[row];
                // Failed, or only showing last session's copy: ask again.
                let failed = matches!(r.source, RowSource::Catalog(_)) && !r.fetching && (r.items.is_empty() || !r.fresh);
                if failed && r.items.is_empty() {
                    r.loading = true;
                    r.empty_text.clear();
                }
                if !matches!(r.source, RowSource::Catalog(_)) || failed {
                    let generation = self.browse[index].generation;
                    self.load_row(index, row, generation);
                }
            }
        }
        // Start on the first non-empty row.
        let b = &mut self.browse[index];
        if !b.rows.get(b.row).is_some_and(|r| r.is_navigable() || r.loading) {
            b.row = b.rows.iter().position(|r| r.is_navigable()).unwrap_or(0);
        }
        let rows: Vec<Row> = b.rows.iter().map(RowCtl::to_row).collect();
        if b.model.row_count() == rows.len() {
            // Coming back: patch changed rows only. A reset would rebuild
            // every row and card and upload all their textures again.
            for (i, row) in rows.into_iter().enumerate() {
                if b.model.row_data(i).as_ref() != Some(&row) {
                    b.model.set_row_data(i, row);
                }
            }
        } else {
            b.model.set_vec(rows);
        }
        let state = BrowseState::get(&self.ui);
        state.set_rows(ModelRc::from(b.model.clone()));
        state.set_section_title(match section {
            Section::Movies => "MOVIES".into(),
            Section::Shows => "SHOWS".into(),
            _ => "".into(),
        });
        self.push_browse_focus(index);
        self.load_visible_rows(index);
    }

    fn load_row(&mut self, browse: usize, row: usize, generation: u64) {
        let source = self.browse[browse].rows[row].source.clone();
        match source {
            RowSource::ContinueWatching => {
                let items: Vec<RowItem> = self
                    .svc
                    .store
                    .continue_watching(20)
                    .unwrap_or_default()
                    .iter()
                    .map(RowItem::from_progress)
                    .collect();
                self.fill_row(browse, row, items);
            }
            RowSource::MyList => {
                let items: Vec<RowItem> = self
                    .svc
                    .store
                    .library()
                    .unwrap_or_default()
                    .iter()
                    .map(|item| {
                        let meta = MetaPreview {
                            id: item.id.clone(),
                            kind: item.kind,
                            name: item.name.clone(),
                            poster: item.poster.clone(),
                            background: item.background.clone(),
                            logo: item.logo.clone(),
                            description: None,
                            release_info: item.release_info.clone(),
                            imdb_rating: None,
                            genres: Vec::new(),
                            runtime: None,
                        };
                        RowItem::from_meta(&meta)
                    })
                    .collect();
                self.fill_row(browse, row, items);
            }
            RowSource::Catalog(query) => {
                // Last session's answer first (a cold start paints at once),
                // then the fresh one replaces it.
                self.browse[browse].rows[row].fresh = false;
                self.browse[browse].rows[row].fetching = true;
                let cinemeta = self.svc.catalogs_for(&query);
                let cached_query = query.clone();
                self.spawn(async move { cinemeta.cached_catalog(&cached_query).await }, move |c, cached| {
                    let Some(metas) = cached else { return };
                    if c.browse[browse].generation != generation || c.browse[browse].rows[row].fresh {
                        return;
                    }
                    let items = metas.iter().take(40).map(RowItem::from_meta).collect();
                    c.fill_row(browse, row, items);
                });
                let cinemeta = self.svc.catalogs_for(&query);
                self.spawn(async move { cinemeta.catalog(&query).await }, move |c, result| {
                    if c.browse[browse].generation != generation {
                        return;
                    }
                    c.browse[browse].rows[row].fetching = false;
                    match result {
                        Ok(metas) => {
                            c.browse[browse].rows[row].fresh = true;
                            let items = metas.iter().take(40).map(RowItem::from_meta).collect();
                            c.fill_row(browse, row, items);
                        }
                        // Keep the saved titles when the network is down.
                        Err(e) if !c.browse[browse].rows[row].items.is_empty() => tracing::warn!("row {row}: {e}"),
                        Err(e) => {
                            tracing::warn!("row {row}: {e}");
                            c.browse[browse].rows[row].empty_text = e.to_string();
                            c.fill_row(browse, row, Vec::new());
                        }
                    }
                });
            }
        }
    }

    fn fill_row(&mut self, browse: usize, row: usize, items: Vec<RowItem>) {
        {
            let r = &mut self.browse[browse].rows[row];
            r.set_items(items);
            let data = r.to_row();
            let b = &self.browse[browse];
            if row < b.model.row_count() {
                b.model.set_row_data(row, data);
            }
        }
        // If focus sat on an empty row, move to the first one with content.
        let is_current = self.section == self.browse[browse].section && self.screen == crate::Screen::Browse;
        let b = &mut self.browse[browse];
        let current_dead = !b.rows[b.row].is_navigable() && !b.rows[b.row].loading;
        if (current_dead || !b.user_moved)
            && let Some(first) = b.rows.iter().position(|r| r.is_navigable() || (r.loading && !b.user_moved))
            && b.rows[first].is_navigable()
        {
            b.row = first;
        }
        if is_current {
            // Rows arrive in a burst at startup: one hero update covers them.
            self.push_browse_scroll(browse);
            self.update_hero_later(browse);
            self.load_visible_rows(browse);
        }
    }

    fn load_visible_rows(&mut self, browse: usize) {
        let current = self.browse[browse].row;
        for row in current.saturating_sub(1)..(current + 4).min(self.browse[browse].rows.len()) {
            let (model, urls, kind, focused) = {
                let r = &self.browse[browse].rows[row];
                (r.model.clone(), r.image_urls(), r.image_kind(), r.focused)
            };
            let end = (focused + 9).min(urls.len());
            self.load_posters(&model, &urls, focused.saturating_sub(1)..end, kind);
        }
    }

    /// Push focus, scroll and hero for the visible browse section.
    fn push_browse_focus(&mut self, browse: usize) {
        self.push_browse_scroll(browse);
        self.update_hero(browse);
    }

    fn push_browse_scroll(&mut self, browse: usize) {
        let b = &self.browse[browse];
        let state = BrowseState::get(&self.ui);
        state.set_focused_row(b.row as i32);
        let scroll: f32 = b.rows[..b.row.min(b.rows.len())].iter().map(RowCtl::height).sum();
        state.set_scroll_y(scroll);
    }

    /// Update the hero once focus rests (see `HERO_SETTLE`).
    fn update_hero_later(&mut self, browse: usize) {
        let section = self.browse[browse].section;
        self.browse[browse].hero_timer.start(slint::TimerMode::SingleShot, HERO_SETTLE, move || {
            with_controller(|c| {
                if c.screen == crate::Screen::Browse && c.section == section {
                    c.update_hero(c.browse_index(section));
                }
            });
        });
    }

    fn update_hero(&mut self, browse: usize) {
        let Some(item) = self.browse[browse].focused_item().cloned() else { return };
        let hero = &item.hero;
        let state = BrowseState::get(&self.ui);
        let logo = hero.logo.as_deref().and_then(|url| self.images.request(url, ImageKind::Logo, ImageSlot::Named));
        // While a logo is on its way, show no title rather than flashing the plain one.
        let logo_pending =
            logo.is_none() && hero.logo.as_deref().is_some_and(|url| !self.images.has_failed(url, ImageKind::Logo));
        state.set_hero(Hero {
            title: shared(&hero.title),
            has_logo: logo.is_some(),
            logo_pending,
            logo: logo.unwrap_or_default(),
            meta: shared(&hero.meta),
            rating: shared(&hero.rating),
            description: shared(&hero.description),
        });
        if self.browse[browse].hero_backdrop != hero.backdrop {
            // Backdrops still queued for titles passed on the way are dropped.
            self.images.backdrops_moved_on();
        }
        self.browse[browse].hero_logo = hero.logo.clone();
        self.browse[browse].hero_backdrop = hero.backdrop.clone();
        if let Some(url) = hero.backdrop.clone()
            && let Some(image) = self.images.request(&url, ImageKind::Backdrop, ImageSlot::Named)
        {
            self.show_backdrop(browse, &url, &image);
        }
        self.prefetch_hero_neighbours(browse);
    }

    /// Load logos and backdrops for the titles one move away, so the hero
    /// changes at once instead of waiting on the network and a decode.
    fn prefetch_hero_neighbours(&mut self, browse: usize) {
        let b = &self.browse[browse];
        let mut heroes = Vec::new();
        if let Some(row) = b.rows.get(b.row) {
            for col in [row.focused + 1, row.focused.wrapping_sub(1)] {
                heroes.extend(row.items.get(col).map(|item| item.hero.clone()));
            }
        }
        for index in [b.row + 1, b.row.wrapping_sub(1)] {
            if let Some(row) = b.rows.get(index) {
                heroes.extend(row.items.get(row.focused).map(|item| item.hero.clone()));
            }
        }
        // Logos are small; a backdrop is a full 1080p decode, so only the
        // likeliest next one (the card to the right) is fetched ahead.
        for (i, hero) in heroes.into_iter().enumerate() {
            if let Some(url) = &hero.logo {
                self.images.prefetch(url, ImageKind::Logo);
            }
            if i == 0
                && let Some(url) = &hero.backdrop
            {
                self.images.prefetch(url, ImageKind::Backdrop);
            }
        }
    }

    fn show_backdrop(&mut self, browse: usize, url: &str, image: &Image) {
        let b = &mut self.browse[browse];
        if b.shown_backdrop.as_deref() == Some(url) {
            return;
        }
        b.shown_backdrop = Some(url.to_owned());
        b.show_b = !b.show_b;
        let state = BrowseState::get(&self.ui);
        if b.show_b {
            state.set_backdrop_b(image.clone());
        } else {
            state.set_backdrop_a(image.clone());
        }
        state.set_show_b(b.show_b);
    }

    pub(super) fn browse_backdrop_ready(&mut self, url: &str, image: &Image) {
        if self.screen != crate::Screen::Browse {
            return;
        }
        let browse = self.browse_index(self.section);
        if self.browse[browse].hero_backdrop.as_deref() == Some(url) {
            self.show_backdrop(browse, url, image);
        }
    }

    pub(super) fn browse_logo_ready(&mut self, url: &str, image: &Image) {
        if self.screen != crate::Screen::Browse {
            return;
        }
        let browse = self.browse_index(self.section);
        if self.browse[browse].hero_logo.as_deref() == Some(url) {
            let state = BrowseState::get(&self.ui);
            let mut hero = state.get_hero();
            hero.logo = image.clone();
            hero.has_logo = true;
            hero.logo_pending = false;
            state.set_hero(hero);
        }
    }

    /// The hero's logo won't come: show the title as text instead.
    pub(super) fn browse_logo_failed(&mut self, url: &str) {
        if self.screen != crate::Screen::Browse {
            return;
        }
        let browse = self.browse_index(self.section);
        if self.browse[browse].hero_logo.as_deref() == Some(url) {
            let state = BrowseState::get(&self.ui);
            let mut hero = state.get_hero();
            hero.logo_pending = false;
            state.set_hero(hero);
        }
    }

    pub fn browse_key(&mut self, key: Key) -> bool {
        let browse = self.browse_index(self.section);
        match key {
            Key::Up | Key::Down => {
                let b = &self.browse[browse];
                let mut target = b.row as i32;
                loop {
                    target += if key == Key::Up { -1 } else { 1 };
                    if target < 0 || target as usize >= b.rows.len() {
                        return true;
                    }
                    let row = &b.rows[target as usize];
                    if row.is_navigable() || row.loading {
                        break;
                    }
                }
                self.browse[browse].row = target as usize;
                self.browse[browse].user_moved = true;
                self.push_browse_scroll(browse);
                self.update_hero_later(browse);
                self.load_visible_rows(browse);
            }
            Key::Left | Key::Right => {
                let b = &mut self.browse[browse];
                b.user_moved = true;
                let row_index = b.row;
                let Some(row) = b.rows.get_mut(row_index) else { return true };
                if key == Key::Left {
                    if row.focused == 0 {
                        return self.focus_rail();
                    }
                    row.focused -= 1;
                } else if row.focused + 1 < row.items.len() {
                    row.focused += 1;
                } else {
                    return true;
                }
                let data = row.to_row();
                b.model.set_row_data(row_index, data);
                self.update_hero_later(browse);
                self.load_visible_rows(browse);
            }
            Key::Ok => {
                if let Some(item) = self.browse[browse].focused_item().cloned() {
                    self.open(item.target);
                }
            }
            Key::Back => {
                // Deep in the rows, Back first returns to the top (as on Netflix).
                let b = &mut self.browse[browse];
                let first = b.rows.iter().position(RowCtl::is_navigable).unwrap_or(0);
                let at_top = b.row == first && b.rows.get(b.row).is_none_or(|r| r.focused == 0);
                if at_top {
                    return self.focus_rail();
                }
                // Every row starts from its first card again.
                for (i, row) in b.rows.iter_mut().enumerate() {
                    if row.focused != 0 {
                        row.focused = 0;
                        let data = row.to_row();
                        b.model.set_row_data(i, data);
                    }
                }
                b.row = first;
                self.push_browse_scroll(browse);
                self.update_hero_later(browse);
                self.load_visible_rows(browse);
            }
            _ => {}
        }
        true
    }
}
