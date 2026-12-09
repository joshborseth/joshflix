//! The TV's browse rows: catalogs the relay builds from keyless sources.
//!
//! Cinemeta's own catalogs only know popularity, IMDb rating and year, so the
//! relay builds better ones and serves them in Cinemeta's format at
//! `/catalog/{movie,series}/{id}.json` (IDs in [`joshflix_protocol::catalogs`]):
//!
//! | Catalog | Source |
//! | --- | --- |
//! | Trending movies | The public TMDB catalog service for Stremio (it uses its own TMDB key): trending this week, released films only |
//! | Trending shows | The streaming services' most popular shows, interleaved: running or recent ones only, without reality, talk, news and game shows |
//! | Popular on Netflix, HBO Max, Disney+, Prime Video, Apple TV+ | The public "Streaming Catalogs" service for Stremio |
//! | Critically acclaimed | Wikidata: Best Picture winners and nominees and Palme d'Or winners since 1970; Emmy and Golden Globe winners and nominees for best series since 1990. The 150 best known (most Wikipedia languages), shuffled daily |
//! | Classic rom-coms | `catalogs/romcoms.txt`, picked by hand, shuffled daily |
//! | Christmas movies | `catalogs/christmas.txt`, films and TV specials picked by hand, shuffled daily |
//!
//! None of them needs an account or a key. Every title is looked up in
//! Cinemeta, which supplies the artwork, description and rating the TV shows
//! (and the TV's detail page reads), so every row looks the same whatever its
//! source. Those lookups are kept on disk for a week.
//!
//! Each catalog is rebuilt when it gets old (6 hours for trending and the
//! services, a day for the rest) and saved to `<data_dir>/catalogs/`. A source
//! that fails keeps the last good copy, so a row never empties because a
//! community-hosted service is down for a while.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use axum::{
    Json,
    extract::{Path as UrlPath, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use futures_util::{StreamExt as _, stream};
use joshflix_protocol::catalogs as ids;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::{AppState, api_error};

/// Most titles a catalog keeps.
const MAX_TITLES: usize = 100;
/// How long a Cinemeta lookup stays good.
const META_TTL: Duration = Duration::from_secs(7 * 24 * 3600);
/// Cinemeta lookups in flight at once.
const LOOKUPS: usize = 6;
/// Genres that don't belong in "Trending Shows" (Cinemeta's names).
const NOT_TRENDING: &[&str] = &["Reality-TV", "Talk-Show", "News", "Game-Show"];
/// Award-winning shows rated lower than this on IMDb are Wikidata mistakes
/// (a children's cartoon) or TV movies from the miniseries awards.
const ACCLAIMED_SHOWS_MIN_RATING: f64 = 7.0;
/// "Trending" shows that ended more than this many years before their last
/// season started are old favorites on a service, not trending.
const TRENDING_SHOW_MAX_AGE_YEARS: i32 = 2;
/// The fields of a Cinemeta meta the TV reads for a row.
const KEPT_FIELDS: &[&str] = &[
    "name",
    "poster",
    "background",
    "logo",
    "description",
    "releaseInfo",
    "released",
    "imdbRating",
    "genres",
    "runtime",
];

const ROMCOMS: &str = include_str!("catalogs/romcoms.txt");
const CHRISTMAS: &str = include_str!("catalogs/christmas.txt");

/// Best Picture winners and nominees and Palme d'Or winners since 1970, best known first.
const ACCLAIMED_MOVIES_SPARQL: &str = r#"SELECT ?imdb (MAX(?n) AS ?links) WHERE {
  { ?f p:P166/ps:P166 wd:Q102427 } UNION { ?f p:P1411/ps:P1411 wd:Q102427 } UNION { ?f p:P166/ps:P166 wd:Q179808 }
  ?f wdt:P345 ?imdb; wdt:P577 ?date; wikibase:sitelinks ?n.
  FILTER(YEAR(?date) >= 1970 && STRSTARTS(?imdb, "tt"))
} GROUP BY ?imdb ORDER BY DESC(?links) LIMIT 150"#;

/// Emmy winners and nominees for best drama, comedy and limited series, and
/// Golden Globe winners and nominees for best drama and comedy series, that
/// started in 1990 or later; best known first. (Wikidata knows few Emmy
/// nominees, so the Globes fill in.)
const ACCLAIMED_SHOWS_SPARQL: &str = r#"SELECT ?imdb (MAX(?n) AS ?links) WHERE {
  VALUES ?award { wd:Q989438 wd:Q2110156 wd:Q20714679 wd:Q1255198 wd:Q596294 }
  { ?f p:P166/ps:P166 ?award } UNION { ?f p:P1411/ps:P1411 ?award }
  ?f wdt:P345 ?imdb; wikibase:sitelinks ?n.
  OPTIONAL { ?f wdt:P580 ?start } OPTIONAL { ?f wdt:P577 ?published }
  FILTER(STRSTARTS(?imdb, "tt"))
  FILTER(YEAR(COALESCE(?start, ?published, "2000-01-01"^^xsd:dateTime)) >= 1990)
} GROUP BY ?imdb ORDER BY DESC(?links) LIMIT 150"#;

/// Where the catalogs come from. Tests point these at fake servers.
#[derive(Debug, Clone)]
pub struct Sources {
    /// Cinemeta, for each title's artwork and details.
    pub cinemeta: String,
    /// TMDB catalog services for Stremio, tried in order.
    pub tmdb: Vec<String>,
    /// The "Streaming Catalogs" service for Stremio.
    pub streaming: String,
    /// Wikidata's SPARQL endpoint.
    pub wikidata: String,
}

impl Default for Sources {
    fn default() -> Self {
        Self {
            cinemeta: "https://v3-cinemeta.strem.io".into(),
            tmdb: vec![
                // Its catalog pages carry IMDb IDs.
                "https://94c8cb9f702d-tmdb-addon.baby-beamup.club".into(),
                // ElfHosted's carry TMDB IDs only: each title costs a lookup.
                "https://tmdb.elfhosted.com".into(),
            ],
            streaming: "https://7a82163c306e-stremio-netflix-catalog-addon.baby-beamup.club".into(),
            wikidata: "https://query.wikidata.org/sparql".into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Movie,
    Series,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Series => "series",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        match s {
            "movie" => Some(Self::Movie),
            "series" => Some(Self::Series),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Service {
    Netflix,
    HboMax,
    DisneyPlus,
    PrimeVideo,
    AppleTv,
}

impl Service {
    const ALL: [Self; 5] = [Self::Netflix, Self::HboMax, Self::DisneyPlus, Self::PrimeVideo, Self::AppleTv];

    fn id(self) -> &'static str {
        match self {
            Self::Netflix => ids::NETFLIX,
            Self::HboMax => ids::HBO_MAX,
            Self::DisneyPlus => ids::DISNEY_PLUS,
            Self::PrimeVideo => ids::PRIME_VIDEO,
            Self::AppleTv => ids::APPLE_TV,
        }
    }

    /// The service's catalog ID in "Streaming Catalogs".
    fn code(self) -> &'static str {
        match self {
            Self::Netflix => "nfx",
            Self::HboMax => "hbm",
            Self::DisneyPlus => "dnp",
            Self::PrimeVideo => "amp",
            Self::AppleTv => "atp",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum List {
    Trending,
    Acclaimed,
    RomCom,
    Christmas,
    Popular(Service),
}

impl List {
    pub fn id(self) -> &'static str {
        match self {
            Self::Trending => ids::TRENDING,
            Self::Acclaimed => ids::ACCLAIMED,
            Self::RomCom => ids::ROMCOM,
            Self::Christmas => ids::CHRISTMAS,
            Self::Popular(service) => service.id(),
        }
    }

    fn max_age(self) -> Duration {
        match self {
            Self::Trending | Self::Popular(_) => Duration::from_secs(6 * 3600),
            Self::Acclaimed | Self::RomCom | Self::Christmas => Duration::from_secs(24 * 3600),
        }
    }

    /// Lists of classics: the same titles every day, so they're shuffled.
    fn shuffled(self) -> bool {
        matches!(self, Self::Acclaimed | Self::RomCom | Self::Christmas)
    }
}

/// Every catalog, in build order: trending shows reuse the services' lists.
pub fn all() -> Vec<(Kind, List)> {
    let mut all = Vec::new();
    for kind in [Kind::Movie, Kind::Series] {
        for service in Service::ALL {
            all.push((kind, List::Popular(service)));
        }
        all.push((kind, List::Trending));
        all.push((kind, List::Acclaimed));
    }
    all.push((Kind::Movie, List::RomCom));
    all.push((Kind::Movie, List::Christmas));
    all
}

fn find(kind: &str, id: &str) -> Option<(Kind, List)> {
    let kind = Kind::parse(kind)?;
    all().into_iter().find(|&(k, list)| k == kind && list.id() == id)
}

/// A built catalog, as saved to disk.
#[derive(Debug, Serialize, Deserialize)]
struct Built {
    /// Unix seconds.
    built_at: u64,
    metas: Vec<Value>,
}

/// The relay's catalogs: built in the background, served from memory.
pub struct Catalogs {
    sources: Sources,
    client: reqwest::Client,
    dir: PathBuf,
    built: RwLock<HashMap<(Kind, List), Arc<Built>>>,
    /// One refresh at a time.
    refreshing: tokio::sync::Mutex<()>,
}

impl Catalogs {
    /// Loads the catalogs saved in `dir`. Nothing is fetched until [`Catalogs::refresh`].
    pub fn new(sources: Sources, client: reqwest::Client, dir: PathBuf) -> Self {
        let mut built = HashMap::new();
        for (kind, list) in all() {
            let path = dir.join(file_name(kind, list));
            if let Ok(bytes) = std::fs::read(&path) {
                match serde_json::from_slice::<Built>(&bytes) {
                    Ok(catalog) => {
                        built.insert((kind, list), Arc::new(catalog));
                    }
                    Err(error) => tracing::warn!(%error, path = %path.display(), "ignoring a malformed saved catalog"),
                }
            }
        }
        Self {
            sources,
            client,
            dir,
            built: RwLock::new(built),
            refreshing: tokio::sync::Mutex::new(()),
        }
    }

    fn get(&self, kind: Kind, list: List) -> Option<Arc<Built>> {
        self.built
            .read()
            .unwrap_or_else(|poison| poison.into_inner())
            .get(&(kind, list))
            .cloned()
    }

    /// How many catalogs have never been built.
    pub fn missing(&self) -> usize {
        let built = self.built.read().unwrap_or_else(|poison| poison.into_inner());
        all().iter().filter(|key| !built.contains_key(key)).count()
    }

    /// Rebuilds every catalog older than its age limit (all of them with `force`).
    pub async fn refresh(&self, force: bool) {
        let _one_at_a_time = self.refreshing.lock().await;
        let now = unix_now();
        // The services' lists, for trending shows (and as a fallback for trending movies).
        let mut popular: HashMap<(Kind, Service), Vec<String>> = HashMap::new();
        for (kind, list) in all() {
            let age = self.get(kind, list).map(|b| now.saturating_sub(b.built_at));
            if !force && age.is_some_and(|age| age < list.max_age().as_secs()) {
                continue;
            }
            let name = format!("{}/{}", kind.as_str(), list.id());
            match self.build(kind, list, &mut popular).await {
                Ok(metas) if !metas.is_empty() => {
                    tracing::info!(catalog = %name, titles = metas.len(), "built catalog");
                    let built = Built { built_at: unix_now(), metas };
                    if let Err(error) = self.save(kind, list, &built).await {
                        tracing::warn!(catalog = %name, %error, "cannot save catalog");
                    }
                    self.built
                        .write()
                        .unwrap_or_else(|poison| poison.into_inner())
                        .insert((kind, list), Arc::new(built));
                }
                Ok(_) => tracing::warn!(catalog = %name, "catalog came back empty; keeping the last one"),
                Err(error) => tracing::warn!(catalog = %name, %error, "cannot build catalog; keeping the last one"),
            }
        }
    }

    async fn save(&self, kind: Kind, list: List, built: &Built) -> std::io::Result<()> {
        tokio::fs::create_dir_all(&self.dir).await?;
        let path = self.dir.join(file_name(kind, list));
        let tmp = path.with_extension("tmp");
        tokio::fs::write(&tmp, serde_json::to_vec(built)?).await?;
        tokio::fs::rename(&tmp, &path).await
    }

    async fn build(
        &self,
        kind: Kind,
        list: List,
        popular: &mut HashMap<(Kind, Service), Vec<String>>,
    ) -> Result<Vec<Value>, String> {
        let ids = match list {
            List::Popular(service) => {
                let ids = self.streaming(kind, service).await?;
                popular.insert((kind, service), ids.clone());
                ids
            }
            List::Trending if kind == Kind::Series => self.popular_everywhere(kind, popular).await,
            List::Trending => match self.tmdb_trending(kind).await {
                Ok(ids) => ids,
                Err(error) => {
                    tracing::warn!(%error, "TMDB trending is unavailable; using the services' popular movies");
                    self.popular_everywhere(kind, popular).await
                }
            },
            List::Acclaimed => {
                let query = if kind == Kind::Movie { ACCLAIMED_MOVIES_SPARQL } else { ACCLAIMED_SHOWS_SPARQL };
                self.wikidata(query).await?
            }
            List::RomCom => hand_picked(ROMCOMS),
            List::Christmas => hand_picked(CHRISTMAS),
        };
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let today = today_utc();
        let this_year: i32 = today[..4].parse().unwrap_or(2026);
        let trending_shows = list == List::Trending && kind == Kind::Series;
        let metas: Vec<Option<Value>> = stream::iter(dedupe(ids))
            .map(|id| async move { self.meta(kind, &id).await })
            .buffered(LOOKUPS)
            .collect()
            .await;
        let mut metas: Vec<Value> = metas
            .into_iter()
            .flatten()
            // Trending films include ones not out yet: they have nothing to play.
            .filter(|meta| released(meta, &today, list == List::Trending && kind == Kind::Movie))
            .filter(|meta| !(trending_shows && has_genre(meta, NOT_TRENDING)))
            .filter(|meta| !trending_shows || running_or_recent(meta, this_year - TRENDING_SHOW_MAX_AGE_YEARS))
            .filter(|meta| {
                !(list == List::Acclaimed && kind == Kind::Series)
                    || rating(meta).is_none_or(|r| r >= ACCLAIMED_SHOWS_MIN_RATING)
            })
            .take(MAX_TITLES)
            .collect();
        if list.shuffled() {
            use rand::seq::SliceRandom as _;
            metas.shuffle(&mut rand::rng());
        }
        Ok(metas)
    }

    /// The services' popular titles, interleaved: each one's #1, then each one's #2…
    async fn popular_everywhere(&self, kind: Kind, popular: &mut HashMap<(Kind, Service), Vec<String>>) -> Vec<String> {
        let mut lists = Vec::new();
        for service in Service::ALL {
            if let std::collections::hash_map::Entry::Vacant(slot) = popular.entry((kind, service)) {
                match self.streaming(kind, service).await {
                    Ok(ids) => {
                        slot.insert(ids);
                    }
                    Err(error) => tracing::warn!(service = service.id(), %error, "cannot load popular titles"),
                }
            }
            lists.push(popular.get(&(kind, service)).cloned().unwrap_or_default());
        }
        interleave(&lists)
    }

    async fn get_json(&self, url: &str) -> Result<Value, String> {
        let response = self
            .client
            .get(url)
            .header(header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        response.json().await.map_err(|e| e.without_url().to_string())
    }

    /// One service's popular titles.
    async fn streaming(&self, kind: Kind, service: Service) -> Result<Vec<String>, String> {
        let url = format!("{}/catalog/{}/{}.json", self.sources.streaming, kind.as_str(), service.code());
        let page = self.get_json(&url).await?;
        let ids = addon_imdb_ids(&page);
        if ids.is_empty() {
            return Err("no titles".into());
        }
        Ok(ids)
    }

    /// This week's trending titles from the first TMDB service that answers.
    async fn tmdb_trending(&self, kind: Kind) -> Result<Vec<String>, String> {
        let mut last_error = String::from("no TMDB service configured");
        for host in &self.sources.tmdb {
            match self.tmdb_trending_from(host, kind).await {
                Ok(ids) if ids.len() >= 10 => return Ok(ids),
                Ok(ids) => last_error = format!("{host}: only {} titles", ids.len()),
                Err(error) => last_error = format!("{host}: {error}"),
            }
        }
        Err(last_error)
    }

    async fn tmdb_trending_from(&self, host: &str, kind: Kind) -> Result<Vec<String>, String> {
        let mut ids = Vec::new();
        for skip in [0, 20, 40] {
            let url = if skip == 0 {
                format!("{host}/catalog/{}/tmdb.trending.json", kind.as_str())
            } else {
                format!("{host}/catalog/{}/tmdb.trending/skip={skip}.json", kind.as_str())
            };
            let page = match self.get_json(&url).await {
                Ok(page) => page,
                // The first page matters; later ones are a bonus.
                Err(error) if skip == 0 => return Err(error),
                Err(_) => break,
            };
            let metas = page.get("metas").and_then(Value::as_array).cloned().unwrap_or_default();
            // The service reports its own failures as a fake title.
            if metas.iter().any(|m| m.get("id").and_then(Value::as_str) == Some("tmdb:no-content")) {
                if skip == 0 {
                    return Err("the service reported an error".into());
                }
                break;
            }
            for meta in metas {
                if let Some(id) = imdb_id_of(&meta) {
                    ids.push(id);
                } else if let Some(tmdb) = meta.get("id").and_then(Value::as_str).filter(|id| is_tmdb_id(id)) {
                    // No IMDb ID in the catalog: the title's own page has it.
                    let url = format!("{host}/meta/{}/{tmdb}.json", kind.as_str());
                    if let Ok(page) = self.get_json(&url).await
                        && let Some(id) = page.get("meta").and_then(imdb_id_of)
                    {
                        ids.push(id);
                    }
                }
            }
        }
        Ok(ids)
    }

    /// IMDb IDs from a SPARQL query that selects `?imdb`.
    async fn wikidata(&self, query: &str) -> Result<Vec<String>, String> {
        let url = reqwest::Url::parse_with_params(&self.sources.wikidata, [("query", query), ("format", "json")])
            .map_err(|e| e.to_string())?;
        let answer = self.get_json(url.as_str()).await?;
        Ok(sparql_imdb_ids(&answer))
    }

    /// A title's row fields from Cinemeta, through the week-long disk cache.
    /// `None` when Cinemeta doesn't know it.
    async fn meta(&self, kind: Kind, id: &str) -> Option<Value> {
        if !is_imdb_id(id) {
            return None;
        }
        let path = self.dir.join("meta").join(kind.as_str()).join(format!("{id}.json"));
        let saved = read_saved_meta(&path).await;
        if let Some((meta, age)) = &saved
            && *age < META_TTL
        {
            return meta.clone();
        }
        let url = format!("{}/meta/{}/{id}.json", self.sources.cinemeta, kind.as_str());
        match self.get_json(&url).await {
            Ok(page) => {
                let meta = page.get("meta").and_then(|m| row_fields(m, kind, id));
                // Unknown titles are remembered too, so they aren't asked for again all week.
                if let Some(parent) = path.parent()
                    && tokio::fs::create_dir_all(parent).await.is_ok()
                {
                    let bytes = serde_json::to_vec(&meta).unwrap_or_default();
                    let _ = tokio::fs::write(&path, bytes).await;
                }
                meta
            }
            // Cinemeta is down: an old answer beats none.
            Err(_) => saved.and_then(|(meta, _)| meta),
        }
    }
}

async fn read_saved_meta(path: &Path) -> Option<(Option<Value>, Duration)> {
    let modified = tokio::fs::metadata(path).await.ok()?.modified().ok()?;
    let age = SystemTime::now().duration_since(modified).unwrap_or_default();
    let bytes = tokio::fs::read(path).await.ok()?;
    let meta: Option<Value> = serde_json::from_slice(&bytes).ok()?;
    Some((meta, age))
}

fn file_name(kind: Kind, list: List) -> String {
    format!("{}-{}.json", kind.as_str(), list.id())
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or_default()
}

/// Today's date as `YYYY-MM-DD` (UTC).
fn today_utc() -> String {
    civil_date(unix_now() / 86_400)
}

/// `YYYY-MM-DD` for a count of days since 1970-01-01 (Howard Hinnant's civil-from-days).
fn civil_date(days: u64) -> String {
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn is_imdb_id(id: &str) -> bool {
    id.len() > 2 && id.len() < 16 && id.starts_with("tt") && id[2..].bytes().all(|b| b.is_ascii_digit())
}

fn is_tmdb_id(id: &str) -> bool {
    id.strip_prefix("tmdb:")
        .is_some_and(|n| !n.is_empty() && n.len() < 12 && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A catalog entry's IMDb ID: its `imdb_id`, or its `id` when that is one.
fn imdb_id_of(meta: &Value) -> Option<String> {
    ["imdb_id", "id"]
        .iter()
        .filter_map(|key| meta.get(*key).and_then(Value::as_str))
        .find(|id| is_imdb_id(id))
        .map(str::to_owned)
}

/// IMDb IDs from a Stremio catalog page, in order.
fn addon_imdb_ids(page: &Value) -> Vec<String> {
    page.get("metas")
        .and_then(Value::as_array)
        .map(|metas| metas.iter().filter_map(imdb_id_of).collect())
        .unwrap_or_default()
}

/// `?imdb` values from a SPARQL JSON answer, in order.
fn sparql_imdb_ids(answer: &Value) -> Vec<String> {
    answer
        .pointer("/results/bindings")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row.pointer("/imdb/value").and_then(Value::as_str))
                .filter(|id| is_imdb_id(id))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// The IDs in a hand-picked list (`romcoms.txt`, `christmas.txt`).
fn hand_picked(list: &str) -> Vec<String> {
    list.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| line.split_whitespace().next())
        .filter(|id| is_imdb_id(id))
        .map(str::to_owned)
        .collect()
}

fn dedupe(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.into_iter().filter(|id| seen.insert(id.clone())).collect()
}

/// Round-robin over `lists`, skipping repeats.
fn interleave(lists: &[Vec<String>]) -> Vec<String> {
    let longest = lists.iter().map(Vec::len).max().unwrap_or(0);
    let mut out = Vec::new();
    for i in 0..longest {
        for list in lists {
            if let Some(id) = list.get(i) {
                out.push(id.clone());
            }
        }
    }
    dedupe(out)
}

/// The fields a row needs from a Cinemeta meta, or `None` for an empty one.
fn row_fields(meta: &Value, kind: Kind, id: &str) -> Option<Value> {
    let meta = meta.as_object()?;
    meta.get("name").and_then(Value::as_str).filter(|n| !n.trim().is_empty())?;
    let mut row = Map::new();
    row.insert("id".into(), Value::String(id.to_owned()));
    row.insert("type".into(), Value::String(kind.as_str().to_owned()));
    for field in KEPT_FIELDS {
        if let Some(value) = meta.get(*field).filter(|v| !v.is_null()) {
            row.insert((*field).to_owned(), value.clone());
        }
    }
    Some(Value::Object(row))
}

/// Out by `today`. Titles without a date count as out unless `need_date`.
fn released(meta: &Value, today: &str, need_date: bool) -> bool {
    match meta.get("released").and_then(Value::as_str).and_then(|r| r.get(..10)) {
        Some(day) => day <= today,
        None => !need_date,
    }
}

/// A show still running ("2022–") or whose years reach `since` ("2025", "2019–2025").
fn running_or_recent(meta: &Value, since: i32) -> bool {
    let Some(info) = meta.get("releaseInfo").and_then(Value::as_str).map(str::trim) else { return false };
    if info.ends_with('–') || info.ends_with('-') {
        return true;
    }
    let last_year = info.rsplit(['–', '-']).next().and_then(|y| y.trim().get(..4)).and_then(|y| y.parse::<i32>().ok());
    last_year.is_some_and(|year| year >= since)
}

/// IMDb rating, whether Cinemeta sent it as a string or a number.
fn rating(meta: &Value) -> Option<f64> {
    match meta.get("imdbRating")? {
        Value::String(s) => s.trim().parse().ok(),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
}

fn has_genre(meta: &Value, genres: &[&str]) -> bool {
    meta.get("genres")
        .and_then(Value::as_array)
        .is_some_and(|gs| gs.iter().filter_map(Value::as_str).any(|g| genres.contains(&g)))
}

/// `GET /catalog/{kind}/{id}.json`
pub async fn catalog(State(state): State<AppState>, UrlPath((kind, file)): UrlPath<(String, String)>) -> Response {
    let Some(id) = file.strip_suffix(".json") else { return not_found() };
    serve(&state, &kind, id, 0)
}

/// `GET /catalog/{kind}/{id}/{extra}.json`, where extra is `skip=N` (other extras are ignored).
pub async fn catalog_page(
    State(state): State<AppState>,
    UrlPath((kind, id, extra)): UrlPath<(String, String, String)>,
) -> Response {
    let Some(extra) = extra.strip_suffix(".json") else { return not_found() };
    let skip = extra
        .split('&')
        .find_map(|pair| pair.strip_prefix("skip="))
        .and_then(|n| n.parse::<usize>().ok())
        .unwrap_or(0);
    serve(&state, &kind, &id, skip)
}

fn serve(state: &AppState, kind: &str, id: &str, skip: usize) -> Response {
    let Some((kind, list)) = find(kind, id) else { return not_found() };
    let Some(built) = state.catalogs().get(kind, list) else {
        return api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "catalog_not_ready",
            "This catalog is still being built. Try again in a minute.",
        );
    };
    let metas: Vec<&Value> = built.metas.iter().skip(skip).take(MAX_TITLES).collect();
    let mut response = Json(serde_json::json!({ "metas": metas })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("max-age=300"));
    response
}

fn not_found() -> Response {
    api_error(StatusCode::NOT_FOUND, "no_catalog", "No such catalog.")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hand_picked_lists_are_all_imdb_ids() {
        for (name, list) in [("romcoms.txt", ROMCOMS), ("christmas.txt", CHRISTMAS)] {
            let ids = hand_picked(list);
            assert!(ids.len() >= 60, "{name}: {} titles", ids.len());
            assert!(ids.len() <= MAX_TITLES, "{name}: {} titles, more than a catalog keeps", ids.len());
            assert_eq!(dedupe(ids.clone()).len(), ids.len(), "{name} lists a title twice");
            // Every non-comment line yields an ID.
            let lines = list.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#')).count();
            assert_eq!(lines, ids.len(), "{name}");
        }
    }

    #[test]
    fn every_catalog_has_a_unique_route() {
        let all = all();
        let routes: HashSet<String> = all.iter().map(|&(k, l)| file_name(k, l)).collect();
        assert_eq!(routes.len(), all.len());
        assert_eq!(find("movie", "romcom"), Some((Kind::Movie, List::RomCom)));
        assert_eq!(find("series", "romcom"), None);
        assert_eq!(find("movie", "christmas"), Some((Kind::Movie, List::Christmas)));
        assert_eq!(find("series", "christmas"), None);
        assert_eq!(find("series", "hbo-max"), Some((Kind::Series, List::Popular(Service::HboMax))));
        assert_eq!(find("tv", "trending"), None);
        // Trending shows are built after the services they draw on.
        let position = |item| all.iter().position(|x| *x == item).unwrap();
        for service in Service::ALL {
            assert!(position((Kind::Series, List::Popular(service))) < position((Kind::Series, List::Trending)));
        }
    }

    #[test]
    fn reads_ids_from_catalogs_and_sparql() {
        let page = json!({"metas": [
            {"id": "tmdb:1", "imdb_id": "tt0000001"},
            {"id": "tt0000002"},
            {"id": "tmdb:3"},
            {"id": "kitsu:4"},
        ]});
        assert_eq!(addon_imdb_ids(&page), ["tt0000001", "tt0000002"]);
        let answer = json!({"results": {"bindings": [
            {"imdb": {"value": "tt0000005"}},
            {"imdb": {"value": "nm0000175"}},
            {"links": {"value": "3"}},
        ]}});
        assert_eq!(sparql_imdb_ids(&answer), ["tt0000005"]);
        assert!(is_tmdb_id("tmdb:123"));
        assert!(!is_tmdb_id("tmdb:no-content"));
        assert!(!is_imdb_id("tt123/../x"));
    }

    #[test]
    fn interleaves_without_repeats() {
        let lists = vec![
            vec!["a".to_owned(), "b".to_owned(), "c".to_owned()],
            vec!["x".to_owned(), "a".to_owned()],
            vec![],
        ];
        assert_eq!(interleave(&lists), ["a", "x", "b", "c"]);
    }

    #[test]
    fn keeps_row_fields_and_checks_release() {
        let meta = json!({
            "id": "tt1", "name": "Dune", "poster": "p", "released": "2027-03-01T00:00:00.000Z",
            "genres": ["Sci-Fi"], "videos": [1, 2, 3], "cast": ["x"], "logo": null,
        });
        let row = row_fields(&meta, Kind::Movie, "tt0000001").unwrap();
        assert_eq!(row["id"], "tt0000001");
        assert_eq!(row["type"], "movie");
        assert_eq!(row["poster"], "p");
        assert!(row.get("videos").is_none() && row.get("cast").is_none() && row.get("logo").is_none());
        assert!(!released(&row, "2026-12-07", false));
        assert!(released(&row, "2027-03-01", true));
        assert!(released(&json!({}), "2026-12-07", false));
        assert!(!released(&json!({}), "2026-12-07", true));
        assert!(row_fields(&json!({"name": " "}), Kind::Movie, "tt1").is_none());
        assert!(has_genre(&row, &["Sci-Fi"]));
        assert!(!has_genre(&row, NOT_TRENDING));
    }

    #[test]
    fn trending_shows_are_running_or_recent() {
        let show = |info: &str| json!({ "releaseInfo": info });
        assert!(running_or_recent(&show("2022–"), 2024));
        assert!(running_or_recent(&show("2005-"), 2024));
        assert!(running_or_recent(&show("2019–2025"), 2024));
        assert!(running_or_recent(&show("2026"), 2024));
        assert!(!running_or_recent(&show("2005–2020"), 2024));
        assert!(!running_or_recent(&show("2001"), 2024));
        assert!(!running_or_recent(&json!({}), 2024));
        assert_eq!(rating(&json!({ "imdbRating": "6.9" })), Some(6.9));
        assert_eq!(rating(&json!({ "imdbRating": 8 })), Some(8.0));
        assert_eq!(rating(&json!({})), None);
    }

    #[test]
    fn civil_dates() {
        assert_eq!(civil_date(0), "1970-01-01");
        assert_eq!(civil_date(20_429), "2025-12-07");
        assert_eq!(civil_date(11_016), "2000-02-29");
    }
}
