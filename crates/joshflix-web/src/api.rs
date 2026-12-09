//! Setup, browsing, library and sources (`web/API.md`).

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::response::Response;
use axum::routing::{get, post, put};
use joshflix_core::cinemeta::{CatalogId, CatalogQuery, GENRES, MetaPreview};
use joshflix_core::release::{Hidden, StreamFilters};
use joshflix_core::sources::{RankedSources, problem_key};
use joshflix_core::store::{LibraryItem, Progress, Settings, Store};
use joshflix_core::{MediaKind, VideoRef};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::error::{ApiError, ApiResult, fresh};
use crate::views::{self, Caps, ContinueCard, SourceView, WatchState};

/// Recent searches kept.
const RECENT_SEARCHES: usize = 12;

pub fn router() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/status", get(status))
        .route("/api/setup", post(setup).delete(remove_key))
        .route("/api/settings", get(settings).patch(update_settings))
        .route("/api/home", get(home))
        .route("/api/catalog", get(catalog))
        .route("/api/genres", get(genres))
        .route("/api/search", get(search))
        .route("/api/recent-searches", get(recent_searches).post(add_recent_search).delete(clear_recent_searches))
        .route("/api/meta/{kind}/{id}", get(title_page))
        .route("/api/library", get(library))
        .route("/api/library/{id}", put(add_to_library).delete(remove_from_library))
        .route("/api/watched", post(mark_watched).delete(unmark_watched))
        .route("/api/continue/hide", post(hide_from_continue))
        .route("/api/sources", get(sources))
}

/// Run a store write off the async threads (redb fsyncs).
pub(crate) async fn write<T: Send + 'static>(
    state: &AppState,
    change: impl FnOnce(&Store) -> joshflix_core::Result<T> + Send + 'static,
) -> ApiResult<T> {
    let store = state.store().clone();
    tokio::task::spawn_blocking(move || change(&store))
        .await
        .map_err(|e| ApiError::new(axum::http::StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(ApiError::from)
}

fn parse_kind(kind: &str) -> ApiResult<MediaKind> {
    MediaKind::parse(kind).ok_or_else(|| ApiError::bad_request("kind must be movie or series"))
}

fn parse_video(kind: MediaKind, video_id: &str) -> ApiResult<VideoRef> {
    VideoRef::from_video_id(kind, video_id).ok_or_else(|| ApiError::bad_request("Unknown video id."))
}

// ---- setup and settings ----

#[derive(Serialize)]
struct Status {
    configured: bool,
    rd_username: Option<String>,
    rd_premium_until: Option<String>,
    rd_premium_days: Option<i64>,
    version: &'static str,
}

fn status_of(settings: &Settings) -> Status {
    let days = settings.rd_premium_until.as_deref().and_then(days_until);
    Status {
        configured: settings.has_rd_key(),
        rd_username: settings.rd_username.clone(),
        rd_premium_until: settings.rd_premium_until.clone(),
        rd_premium_days: days,
        version: env!("CARGO_PKG_VERSION"),
    }
}

/// Whole days from now until an RFC 3339 date (by its calendar day).
fn days_until(date: &str) -> Option<i64> {
    let day = |s: &str| -> Option<i64> {
        let y: i64 = s.get(0..4)?.parse().ok()?;
        let m: i64 = s.get(5..7)?.parse().ok()?;
        let d: i64 = s.get(8..10)?.parse().ok()?;
        // Days from civil (Howard Hinnant).
        let y = if m <= 2 { y - 1 } else { y };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        Some(era * 146_097 + doe - 719_468)
    };
    Some((day(date)? - day(&views::today())?).max(0))
}

async fn status(State(state): State<AppState>) -> ApiResult<Response> {
    Ok(fresh(status_of(&state.store().settings()?)))
}

#[derive(Deserialize)]
struct SetupBody {
    rd_api_key: String,
}

async fn setup(State(state): State<AppState>, Json(body): Json<SetupBody>) -> ApiResult<Response> {
    let key = body.rd_api_key.trim().to_owned();
    if key.len() < 20 || !key.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(ApiError::bad_request("That doesn't look like a Real-Debrid API key."));
    }
    let rd = match &state.config().rd_api_base {
        Some(base) => joshflix_core::realdebrid::RealDebrid::with_base(state.inner.http.clone(), base, key.clone()),
        None => joshflix_core::realdebrid::RealDebrid::new(state.inner.http.clone(), key.clone()),
    };
    let user = rd.user().await.map_err(|e| match e {
        joshflix_core::CoreError::RealDebrid(_) | joshflix_core::CoreError::Status { status: 401 | 403, .. } => {
            ApiError::bad_request("Real-Debrid didn't accept that key.")
        }
        other => ApiError::from(other),
    })?;
    if !user.is_premium() {
        return Err(ApiError::bad_request(format!("{} has no Real-Debrid premium.", user.username)));
    }
    let settings = write(&state, move |store| {
        store.update_settings(|s| {
            s.rd_api_key = Some(key);
            s.rd_username = Some(user.username.clone());
            s.rd_premium_until = user.expiration.clone();
            s.onboarding_done = true;
        })
    })
    .await?;
    state.clear_sources();
    tracing::info!("Real-Debrid key set");
    Ok(fresh(status_of(&settings)))
}

async fn remove_key(State(state): State<AppState>) -> ApiResult<Response> {
    let settings = write(&state, |store| {
        store.update_settings(|s| {
            s.rd_api_key = None;
            s.rd_username = None;
            s.rd_premium_until = None;
        })
    })
    .await?;
    state.clear_sources();
    Ok(fresh(status_of(&settings)))
}

#[derive(Serialize, Deserialize, Default)]
struct WebSettings {
    subtitles_enabled: bool,
    subtitle_languages: Vec<String>,
    audio_language: Option<String>,
    autoplay_next: bool,
}

#[derive(Deserialize)]
struct SettingsPatch {
    subtitles_enabled: Option<bool>,
    subtitle_languages: Option<Vec<String>>,
    #[serde(default, deserialize_with = "double_option")]
    audio_language: Option<Option<String>>,
    autoplay_next: Option<bool>,
}

/// `null` → `Some(None)`, absent → `None`.
fn double_option<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

fn web_settings(s: &Settings) -> WebSettings {
    WebSettings {
        subtitles_enabled: s.subtitles_enabled,
        subtitle_languages: s.subtitle_languages.clone(),
        audio_language: s.audio_language.clone(),
        autoplay_next: s.autoplay_next,
    }
}

async fn settings(State(state): State<AppState>) -> ApiResult<Response> {
    Ok(fresh(web_settings(&state.store().settings()?)))
}

async fn update_settings(State(state): State<AppState>, Json(patch): Json<SettingsPatch>) -> ApiResult<Response> {
    if let Some(langs) = &patch.subtitle_languages
        && (langs.len() > 8 || langs.iter().any(|l| l.len() != 3 || !l.bytes().all(|b| b.is_ascii_lowercase())))
    {
        return Err(ApiError::bad_request("Languages are three-letter codes like \"eng\"."));
    }
    let settings = write(&state, move |store| {
        store.update_settings(|s| {
            if let Some(v) = patch.subtitles_enabled {
                s.subtitles_enabled = v;
            }
            if let Some(v) = patch.subtitle_languages {
                s.subtitle_languages = v;
            }
            if let Some(v) = patch.audio_language {
                s.audio_language = v;
            }
            if let Some(v) = patch.autoplay_next {
                s.autoplay_next = v;
            }
        })
    })
    .await?;
    Ok(fresh(web_settings(&settings)))
}

// ---- browse ----

#[derive(Serialize)]
struct Row {
    title: String,
    kind: MediaKind,
    catalog: &'static str,
    genre: Option<String>,
    items: Vec<MetaPreview>,
}

#[derive(Deserialize)]
struct HomeQuery {
    kind: Option<String>,
}

/// The rows a page shows on `today` (`YYYY-MM-DD`), in order: (title, kind,
/// catalog, genre). The same as the TV's: the relay builds the first ones
/// (trending, acclaimed, rom-coms, Christmas movies, each streaming service's
/// most popular); Cinemeta serves New and the genres. Christmas movies are on
/// Home and lead Movies only in the Christmas season.
fn home_rows(kind: Option<MediaKind>, today: &str) -> Vec<(String, MediaKind, CatalogId, Option<String>)> {
    use CatalogId::{Relay, Top, Year};
    use MediaKind::{Movie, Series};
    use joshflix_protocol::catalogs as lists;
    let year = &today[..4];
    let christmas = lists::christmas_season(today);
    let row = |title: &str, kind, catalog, genre: Option<&str>| (title.to_owned(), kind, catalog, genre.map(str::to_owned));
    let services = [
        (lists::NETFLIX, "Netflix"),
        (lists::HBO_MAX, "HBO Max"),
        (lists::DISNEY_PLUS, "Disney+"),
        (lists::PRIME_VIDEO, "Prime Video"),
        (lists::APPLE_TV, "Apple TV+"),
    ];
    let christmas_row = || row("Christmas Movies", Movie, Relay(lists::CHRISTMAS), None);
    match kind {
        None => {
            let mut rows = Vec::new();
            if christmas {
                rows.push(christmas_row());
            }
            rows.extend([
                row("Trending Movies", Movie, Relay(lists::TRENDING), None),
                row("Trending Shows", Series, Relay(lists::TRENDING), None),
                row("Critically Acclaimed Movies", Movie, Relay(lists::ACCLAIMED), None),
                row("Classic Rom-Coms", Movie, Relay(lists::ROMCOM), None),
                row("Award-Winning Shows", Series, Relay(lists::ACCLAIMED), None),
                row("Popular Shows on Netflix", Series, Relay(lists::NETFLIX), None),
                row("Popular Shows on HBO Max", Series, Relay(lists::HBO_MAX), None),
                row("Popular Movies on Netflix", Movie, Relay(lists::NETFLIX), None),
                row(&format!("New in {year}: Movies"), Movie, Year, Some(year)),
            ]);
            rows
        }
        Some(kind) => {
            let movies = kind == Movie;
            let mut rows = Vec::new();
            if movies && christmas {
                rows.push(christmas_row());
            }
            rows.push(row(if movies { "Trending Movies" } else { "Trending Shows" }, kind, Relay(lists::TRENDING), None));
            if movies {
                rows.push(row("Critically Acclaimed", kind, Relay(lists::ACCLAIMED), None));
                rows.push(row("Classic Rom-Coms", kind, Relay(lists::ROMCOM), None));
                if !christmas {
                    rows.push(christmas_row());
                }
            } else {
                rows.push(row("Award-Winning Shows", kind, Relay(lists::ACCLAIMED), None));
            }
            for (list, service) in services {
                rows.push(row(&format!("Popular on {service}"), kind, Relay(list), None));
            }
            rows.push(row(&format!("New in {year}"), kind, Year, Some(year)));
            for genre in ["Action", "Comedy", "Drama", "Sci-Fi", "Thriller", "Animation", "Crime", "Documentary", "Family", "Horror", "Romance"] {
                rows.push(row(genre, kind, Top, Some(genre)));
            }
            rows
        }
    }
}

#[derive(Serialize)]
struct Home {
    continue_watching: Vec<ContinueCard>,
    my_list: Vec<LibraryItem>,
    rows: Vec<Row>,
}

async fn home(State(state): State<AppState>, Query(query): Query<HomeQuery>) -> ApiResult<Response> {
    let kind = query.kind.as_deref().map(parse_kind).transpose()?;
    let today = views::today();
    let mut tasks = tokio::task::JoinSet::new();
    for (index, (title, kind, catalog, genre)) in home_rows(kind, &today).into_iter().enumerate() {
        let cinemeta = if catalog.is_relay() {
            // Without a relay, its rows are left out.
            let Some(lists) = state.inner.lists.clone() else { continue };
            lists
        } else {
            state.inner.cinemeta.clone()
        };
        tasks.spawn(async move {
            let mut query = CatalogQuery::new(kind, catalog);
            if let Some(genre) = &genre {
                query = query.genre(genre.clone());
            }
            // A failed row falls back to its last answer, or is left out.
            let items = match cinemeta.catalog(&query).await {
                Ok(items) => items,
                Err(e) => {
                    tracing::warn!("catalog {title}: {e}");
                    cinemeta.cached_catalog(&query).await.unwrap_or_default()
                }
            };
            (index, Row { title, kind, catalog: catalog.as_str(), genre, items })
        });
    }
    let mut rows: Vec<(usize, Row)> = tasks.join_all().await.into_iter().filter(|(_, r)| !r.items.is_empty()).collect();
    rows.sort_by_key(|(i, _)| *i);
    let store = state.store();
    let in_kind = |k: MediaKind| kind.is_none_or(|want| want == k);
    let continue_watching = store
        .continue_watching(30)?
        .into_iter()
        .filter(|p| in_kind(p.video.kind))
        .map(ContinueCard::from)
        .collect();
    let my_list = store.library()?.into_iter().filter(|l| in_kind(l.kind)).collect();
    Ok(fresh(Home { continue_watching, my_list, rows: rows.into_iter().map(|(_, r)| r).collect() }))
}

#[derive(Deserialize)]
struct CatalogParams {
    kind: String,
    catalog: String,
    genre: Option<String>,
    #[serde(default)]
    skip: u32,
}

async fn catalog(State(state): State<AppState>, Query(params): Query<CatalogParams>) -> ApiResult<Response> {
    let kind = parse_kind(&params.kind)?;
    let catalog = match params.catalog.as_str() {
        "top" => CatalogId::Top,
        "year" => CatalogId::Year,
        "imdbRating" => CatalogId::ImdbRating,
        _ => return Err(ApiError::bad_request("catalog must be top, year or imdbRating")),
    };
    let mut query = CatalogQuery::new(kind, catalog).skip(params.skip.min(10_000));
    match (catalog, params.genre.filter(|g| !g.trim().is_empty())) {
        (_, Some(genre)) => query = query.genre(genre),
        (CatalogId::Year, None) => query = query.genre(views::today()[..4].to_owned()),
        _ => {}
    }
    let items = state.inner.cinemeta.catalog(&query).await?;
    Ok(fresh(serde_json::json!({ "items": items })))
}

async fn genres() -> Response {
    fresh(serde_json::json!({ "genres": GENRES }))
}

#[derive(Deserialize)]
struct SearchParams {
    q: String,
}

async fn search(State(state): State<AppState>, Query(params): Query<SearchParams>) -> ApiResult<Response> {
    let q = params.q.trim();
    if q.is_empty() {
        return Ok(fresh(serde_json::json!({ "movies": [], "series": [] })));
    }
    let cinemeta = &state.inner.cinemeta;
    let (movies, series) = tokio::join!(cinemeta.search(MediaKind::Movie, q), cinemeta.search(MediaKind::Series, q));
    if let (Err(e), Err(_)) = (&movies, &series) {
        return Err(ApiError::new(axum::http::StatusCode::BAD_GATEWAY, e.to_string()));
    }
    Ok(fresh(serde_json::json!({ "movies": movies.unwrap_or_default(), "series": series.unwrap_or_default() })))
}

async fn recent_searches(State(state): State<AppState>) -> ApiResult<Response> {
    Ok(fresh(serde_json::json!({ "queries": state.store().settings()?.recent_searches })))
}

#[derive(Deserialize)]
struct RecentBody {
    query: String,
}

async fn add_recent_search(State(state): State<AppState>, Json(body): Json<RecentBody>) -> ApiResult<Response> {
    let query: String = body.query.trim().chars().take(100).collect();
    if query.is_empty() {
        return Err(ApiError::bad_request("Empty search."));
    }
    let settings = write(&state, move |store| {
        store.update_settings(|s| {
            s.recent_searches.retain(|q| !q.eq_ignore_ascii_case(&query));
            s.recent_searches.insert(0, query);
            s.recent_searches.truncate(RECENT_SEARCHES);
        })
    })
    .await?;
    Ok(fresh(serde_json::json!({ "queries": settings.recent_searches })))
}

async fn clear_recent_searches(State(state): State<AppState>) -> ApiResult<Response> {
    write(&state, |store| store.update_settings(|s| s.recent_searches.clear())).await?;
    Ok(fresh(serde_json::json!({ "queries": [] })))
}

#[derive(Serialize)]
struct TitlePage<'a> {
    meta: &'a joshflix_core::cinemeta::MetaDetail,
    in_library: bool,
    watch: HashMap<String, WatchState>,
    play: views::PlayTarget,
}

async fn title_page(State(state): State<AppState>, Path((kind, id)): Path<(String, String)>) -> ApiResult<Response> {
    let kind = parse_kind(&kind)?;
    if !joshflix_core::ids::is_imdb_id(&id) {
        return Err(ApiError::not_found("Unknown title."));
    }
    let meta = state.meta(kind, &id).await?;
    let store = state.store();
    let records = store.series_progress(&id)?;
    let watch = records.iter().map(|p| (p.video.video_id(), WatchState::from(p))).collect();
    let play = views::play_target(&meta, &records, &views::today());
    Ok(fresh(TitlePage { in_library: store.in_library(&id)?, watch, play, meta: &meta }))
}

// ---- library and watch state ----

async fn library(State(state): State<AppState>) -> ApiResult<Response> {
    Ok(fresh(serde_json::json!({ "items": state.store().library()? })))
}

#[derive(Deserialize)]
struct LibraryBody {
    kind: MediaKind,
    name: String,
    poster: Option<String>,
    background: Option<String>,
    logo: Option<String>,
    release_info: Option<String>,
}

async fn add_to_library(State(state): State<AppState>, Path(id): Path<String>, Json(body): Json<LibraryBody>) -> ApiResult<Response> {
    if !joshflix_core::ids::is_imdb_id(&id) {
        return Err(ApiError::bad_request("Unknown title."));
    }
    let item = LibraryItem {
        id,
        kind: body.kind,
        name: body.name,
        poster: body.poster,
        background: body.background,
        logo: body.logo,
        release_info: body.release_info,
        added_at: 0,
    };
    let items = write(&state, move |store| {
        store.add_to_library(item)?;
        store.library()
    })
    .await?;
    Ok(fresh(serde_json::json!({ "items": items })))
}

async fn remove_from_library(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<Response> {
    let items = write(&state, move |store| {
        store.remove_from_library(&id)?;
        store.library()
    })
    .await?;
    Ok(fresh(serde_json::json!({ "items": items })))
}

#[derive(Deserialize)]
struct WatchedBody {
    video: VideoRef,
    #[serde(default)]
    earlier: bool,
}

async fn mark_watched(State(state): State<AppState>, Json(body): Json<WatchedBody>) -> ApiResult<Response> {
    let meta = state.meta(body.video.kind, &body.video.meta_id).await?;
    let today = views::today();
    let template = views::progress_template(&meta, &body.video);
    let later = views::later_in(&meta, &body.video, &today);
    let earlier: Vec<Progress> = if body.earlier {
        meta.episodes
            .iter()
            .filter(|e| e.season != 0)
            .take_while(|e| Some(e.season) != body.video.season || Some(e.episode) != body.video.episode)
            .map(|e| views::progress_template(&meta, &VideoRef::episode(&body.video.meta_id, e.season, e.episode)))
            .collect()
    } else {
        Vec::new()
    };
    write(&state, move |store| store.mark_watched(template, &earlier, &later)).await?;
    Ok(fresh(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct VideoBody {
    video: VideoRef,
}

async fn unmark_watched(State(state): State<AppState>, Json(body): Json<VideoBody>) -> ApiResult<Response> {
    write(&state, move |store| store.unmark_watched(&body.video)).await?;
    Ok(fresh(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct HideBody {
    meta_id: String,
}

async fn hide_from_continue(State(state): State<AppState>, Json(body): Json<HideBody>) -> ApiResult<Response> {
    write(&state, move |store| store.hide_from_continue(&body.meta_id)).await?;
    Ok(fresh(serde_json::json!({ "ok": true })))
}

// ---- sources ----

#[derive(Deserialize)]
struct SourcesParams {
    kind: String,
    video_id: String,
    #[serde(default)]
    hevc: u8,
    #[serde(default)]
    hevc_main10: u8,
    max_height: Option<u32>,
}

/// Rank for the web: cached first, then what plays without re-encoding,
/// then the usual quality ranking. Copies Real-Debrid blocked are hidden.
pub fn rank_for_web(state: &AppState, video: &VideoRef, sources: Vec<joshflix_core::sources::Source>, caps: &Caps) -> RankedSources {
    let mut ranked = RankedSources::rank(sources, &StreamFilters::default(), &caps.display());
    ranked.visible.sort_by_key(|s| (!s.cached, views::predict_playback(s, caps) != views::WebPlayback::Copy));
    let blocked = state.store().blocked_sources().unwrap_or_default();
    let id = video.video_id();
    ranked.hide(|s| blocked.contains(&problem_key(&id, &s.info_hash)).then_some(Hidden::Blocked));
    ranked
}

async fn sources(State(state): State<AppState>, Query(params): Query<SourcesParams>) -> ApiResult<Response> {
    if state.rd_key().is_none() {
        return Err(ApiError::setup_required());
    }
    let kind = parse_kind(&params.kind)?;
    let video = parse_video(kind, &params.video_id)?;
    let caps = Caps {
        hevc: params.hevc == 1,
        hevc_main10: params.hevc_main10 == 1,
        native_hls: false,
        max_height: params.max_height.unwrap_or(2160),
    };
    let (sources, notices) = state.sources(&video).await?;
    let last = state.store().progress(&video)?.and_then(|p| p.last_source).map(|l| l.stream);
    let ranked = rank_for_web(&state, &video, sources.to_vec(), &caps);
    let visible: Vec<SourceView> = ranked.visible.iter().map(|s| SourceView::new(s, &caps, last.as_ref(), None)).collect();
    let hidden: Vec<SourceView> = ranked.hidden.iter().map(|(s, why)| SourceView::new(s, &caps, last.as_ref(), Some(*why))).collect();
    Ok(fresh(serde_json::json!({ "sources": visible, "hidden": hidden, "notices": notices })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_lead_with_the_relay_rows_and_titles_are_unique() {
        for today in ["2026-07-04", "2026-12-08"] {
            for kind in [None, Some(MediaKind::Movie), Some(MediaKind::Series)] {
                let rows = home_rows(kind, today);
                assert!(rows[0].2.is_relay(), "{kind:?} starts with {}", rows[0].0);
                let titles: std::collections::HashSet<_> = rows.iter().map(|r| &r.0).collect();
                assert_eq!(titles.len(), rows.len(), "{kind:?} repeats a title");
                assert!(rows.iter().all(|r| kind.is_none_or(|k| k == r.1)));
            }
            let shows = home_rows(Some(MediaKind::Series), today);
            assert!(!shows.iter().any(|r| r.2 == CatalogId::Relay(joshflix_protocol::catalogs::ROMCOM)));
            assert!(!shows.iter().any(|r| r.2 == CatalogId::Relay(joshflix_protocol::catalogs::CHRISTMAS)));
        }
    }

    #[test]
    fn christmas_movies_lead_in_the_season_and_stay_on_movies_all_year() {
        use joshflix_protocol::catalogs::CHRISTMAS;
        let position = |kind, today| home_rows(kind, today).iter().position(|r| r.2 == CatalogId::Relay(CHRISTMAS));
        assert_eq!(position(None, "2026-12-08"), Some(0));
        assert_eq!(position(None, "2026-07-04"), None);
        assert_eq!(position(Some(MediaKind::Movie), "2026-12-08"), Some(0));
        assert!(position(Some(MediaKind::Movie), "2026-07-04").is_some_and(|p| p > 0));
    }
}
