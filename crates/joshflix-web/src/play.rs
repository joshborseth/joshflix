//! Playback: from a source to HLS the browser can play.
//!
//! A play session resolves the stream (Comet's redirect for cached sources,
//! Real-Debrid with live progress otherwise), probes it with ffprobe, and
//! serves a VOD playlist of 6-second segments covering the whole file. ffmpeg
//! makes the segments on demand:
//!
//! - **Video** is copied when the browser decodes it (H.264; HEVC where the
//!   browser says it can), otherwise re-encoded to H.264 at up to 1080p, with
//!   HDR tone-mapped to SDR.
//! - **Audio** is always the chosen track as stereo AAC.
//! - **Seeking** far from what ffmpeg has made restarts it at the requested
//!   segment (`-ss`), keeping the file's own timestamps (`-copyts`), so every
//!   segment sits at its place on one timeline.
//! - ffmpeg is paused (SIGSTOP) once it is two minutes ahead of the player,
//!   stopped after two idle minutes, and the session is dropped after three
//!   idle hours.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::Json;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use joshflix_core::cinemeta::MetaDetail;
use joshflix_core::realdebrid::ResolveProgress;
use joshflix_core::sources::{RankedSources, Source, alternatives, pick_for_binge, problem_key};
use joshflix_core::store::{LastSource, WATCHED_FRACTION};
use joshflix_core::{CoreError, VideoRef};
use serde::{Deserialize, Serialize};
use tokio::process::{Child, Command};
use tokio::sync::watch;

use crate::AppState;
use crate::api::{rank_for_web, write};
use crate::error::{ApiError, ApiResult, fresh};
use crate::views::{self, Caps, SourceView};

/// Segment length, in seconds.
pub const SEGMENT_SECS: f64 = 6.0;
/// How far ffmpeg may run ahead of the player before it is paused.
const AHEAD_SEGMENTS: u32 = 20;
/// A request this close after what ffmpeg has made waits instead of restarting.
const NEAR_SEGMENTS: u32 = 4;
/// ffmpeg stops after this long without requests.
const JOB_IDLE: Duration = Duration::from_secs(120);
/// Sessions are dropped after this long without requests.
const SESSION_IDLE: Duration = Duration::from_secs(3 * 3600);
/// Most sessions running ffmpeg at once; the oldest stops first.
const MAX_JOBS: usize = 4;
/// Longest wait for one segment.
/// Copies tried for one play before giving up (the chosen one included).
const MAX_TRIES: u32 = 4;
const SEGMENT_WAIT: Duration = Duration::from_secs(90);

pub fn router() -> axum::Router<AppState> {
    axum::Router::new()
        .route("/api/play", post(start))
        .route("/api/play/{sid}", get(session_status).delete(stop))
        .route("/api/play/{sid}/audio", post(switch_audio))
        .route("/api/play/{sid}/progress", post(save_progress))
        .route("/api/play/{sid}/subtitles/{file}", get(crate::subtitles::embedded))
        .route("/hls/{sid}/{generation}/{file}", get(hls_file))
}

// ---- sessions ----

/// Every live play session.
pub struct Sessions {
    dir: PathBuf,
    map: Mutex<HashMap<String, Arc<Session>>>,
}

impl Sessions {
    pub fn new(dir: PathBuf) -> Self {
        // Segments from before a restart are useless.
        let _ = std::fs::remove_dir_all(&dir);
        Self { dir, map: Mutex::default() }
    }

    pub fn get(&self, id: &str) -> ApiResult<Arc<Session>> {
        let session = self.map.lock().expect("sessions").get(id).cloned().ok_or_else(|| ApiError::not_found("This playback ended. Start it again."))?;
        session.touch();
        Ok(session)
    }

    fn insert(&self, session: Arc<Session>) {
        self.map.lock().expect("sessions").insert(session.id.clone(), session);
    }

    fn remove(&self, id: &str) -> Option<Arc<Session>> {
        self.map.lock().expect("sessions").remove(id)
    }

    /// Stop idle ffmpeg jobs and drop idle sessions. Runs every few seconds.
    pub fn sweep(&self) {
        let sessions: Vec<Arc<Session>> = self.map.lock().expect("sessions").values().cloned().collect();
        let mut running: Vec<(Instant, Arc<Session>)> = Vec::new();
        for session in sessions {
            let idle = session.last_seen.lock().expect("last seen").elapsed();
            if idle > SESSION_IDLE {
                tracing::info!(session = %session.id, "dropping idle session");
                if let Some(s) = self.remove(&session.id) {
                    s.shutdown();
                }
                continue;
            }
            let mut hls = session.hls.lock().expect("hls");
            if let Some(job) = hls.job.as_mut() {
                if idle > JOB_IDLE {
                    tracing::info!(session = %session.id, "stopping idle ffmpeg");
                    hls.job = None;
                } else {
                    job.throttle(*session.wanted.lock().expect("wanted"));
                    if job.running() {
                        running.push((*session.last_seen.lock().expect("last seen"), session.clone()));
                    }
                }
            }
        }
        if running.len() > MAX_JOBS {
            running.sort_by_key(|(seen, _)| *seen);
            for (_, session) in &running[..running.len() - MAX_JOBS] {
                tracing::info!(session = %session.id, "too many ffmpeg jobs: stopping the oldest");
                session.hls.lock().expect("hls").job = None;
            }
        }
    }
}

/// Probe results ffmpeg needs.
#[derive(Debug, Clone)]
struct Probe {
    duration: f64,
    video: Option<VideoStream>,
    audio: Vec<AudioStream>,
    subtitles: Vec<SubtitleStream>,
}

#[derive(Debug, Clone)]
struct VideoStream {
    codec: String,
    profile: Option<String>,
    level: Option<i64>,
    pix_fmt: Option<String>,
    height: Option<u32>,
    hdr: bool,
    dv_profile: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AudioStream {
    /// Index among the file's audio streams (`0:a:N`).
    pub index: u32,
    pub language: Option<String>,
    pub title: Option<String>,
    pub codec: String,
    pub channels: Option<u32>,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubtitleStream {
    /// Absolute stream index in the file (`0:N`).
    pub index: u32,
    pub language: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Copy,
    Transcode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Resolving,
    Probing,
    Ready,
    Failed,
}

/// What the browser polls.
#[derive(Debug, Clone)]
struct Public {
    phase: Phase,
    status: String,
    progress: Option<f32>,
    error: Option<String>,
}

/// One embedded subtitle track's extraction, shared by every request for it.
pub(crate) type Extraction = Arc<tokio::sync::OnceCell<Result<PathBuf, String>>>;

pub struct Session {
    pub id: String,
    pub video: VideoRef,
    meta: Arc<MetaDetail>,
    caps: Caps,
    dir: PathBuf,
    start_secs: Mutex<f64>,
    last_seen: Mutex<Instant>,
    public: Mutex<Public>,
    source: Mutex<Option<Source>>,
    /// The direct stream, once resolved.
    pub(crate) url: Mutex<Option<String>>,
    probe: Mutex<Option<Probe>>,
    hls: Mutex<Hls>,
    /// The segment the player asked for last.
    wanted: Mutex<u32>,
    cancel: watch::Sender<bool>,
    ffmpeg: PathBuf,
    encode_threads: u32,
    /// Embedded subtitles extracted so far, by stream index.
    pub(crate) subtitles: tokio::sync::Mutex<HashMap<u32, Extraction>>,
}

#[derive(Default)]
struct Hls {
    generation: u32,
    audio: Option<u32>,
    mode: Option<Mode>,
    job: Option<Job>,
    /// Jobs of this generation so far (each in its own folder).
    jobs: u32,
    /// Jobs in a row that failed before making a segment.
    failed_starts: u32,
}

impl Session {
    fn touch(&self) {
        *self.last_seen.lock().expect("last seen") = Instant::now();
    }

    fn set(&self, phase: Phase, status: impl Into<String>, progress: Option<f32>) {
        let mut public = self.public.lock().expect("public");
        if public.phase == Phase::Failed {
            return;
        }
        *public = Public { phase, status: status.into(), progress, error: None };
    }

    fn fail(&self, error: impl Into<String>) {
        let error = error.into();
        tracing::warn!(session = %self.id, "playback failed: {error}");
        *self.public.lock().expect("public") = Public { phase: Phase::Failed, status: "Couldn't play this".into(), progress: None, error: Some(error) };
    }

    fn shutdown(&self) {
        let _ = self.cancel.send(true);
        self.hls.lock().expect("hls").job = None;
        let _ = std::fs::remove_dir_all(&self.dir);
    }

    pub(crate) fn dir(&self) -> &FsPath {
        &self.dir
    }

    pub(crate) fn ffmpeg(&self) -> &FsPath {
        &self.ffmpeg
    }

    pub(crate) fn is_subtitle_stream(&self, index: u32) -> bool {
        self.probe.lock().expect("probe").as_ref().is_some_and(|p| p.subtitles.iter().any(|s| s.index == index))
    }

    fn view(&self) -> SessionView {
        let public = self.public.lock().expect("public").clone();
        let source = self.source.lock().expect("source").clone();
        let probe = self.probe.lock().expect("probe").clone();
        let hls = self.hls.lock().expect("hls");
        let ready = public.phase == Phase::Ready;
        let p = &self.meta.preview;
        let episode = views::episode_of(&self.meta, &self.video);
        SessionView {
            id: self.id.clone(),
            state: public.phase,
            status: public.status,
            progress: public.progress,
            error: public.error,
            video: self.video.clone(),
            video_id: self.video.video_id(),
            title: TitleView {
                name: p.name.clone(),
                episode_title: episode.map(|e| e.title.clone()),
                episode_label: views::episode_label(&self.video),
                logo: p.logo.clone(),
                background: p.background.clone(),
                poster: p.poster.clone(),
            },
            source: source.as_ref().map(|s| SourceView::new(s, &self.caps, None, None)),
            hls_url: ready.then(|| format!("/hls/{}/{}/index.m3u8", self.id, hls.generation)),
            duration_secs: probe.as_ref().map(|p| p.duration),
            start_secs: *self.start_secs.lock().expect("start"),
            mode: if ready { hls.mode } else { None },
            audio_tracks: probe.as_ref().map(|p| p.audio.clone()).unwrap_or_default(),
            audio_index: if ready { hls.audio } else { None },
            embedded_subtitles: probe.as_ref().map(|p| p.subtitles.clone()).unwrap_or_default(),
            next: next_episode(&self.meta, &self.video),
        }
    }
}

#[derive(Serialize)]
struct SessionView {
    id: String,
    state: Phase,
    status: String,
    progress: Option<f32>,
    error: Option<String>,
    video: VideoRef,
    video_id: String,
    title: TitleView,
    source: Option<SourceView>,
    hls_url: Option<String>,
    duration_secs: Option<f64>,
    start_secs: f64,
    mode: Option<Mode>,
    audio_tracks: Vec<AudioStream>,
    audio_index: Option<u32>,
    embedded_subtitles: Vec<SubtitleStream>,
    next: Option<NextView>,
}

#[derive(Serialize)]
struct TitleView {
    name: String,
    episode_title: Option<String>,
    episode_label: Option<String>,
    logo: Option<String>,
    background: Option<String>,
    poster: Option<String>,
}

#[derive(Serialize)]
struct NextView {
    video: VideoRef,
    video_id: String,
    label: String,
    episode_title: Option<String>,
    thumbnail: Option<String>,
}

fn next_episode(meta: &MetaDetail, video: &VideoRef) -> Option<NextView> {
    let (season, episode) = (video.season?, video.episode?);
    let next = meta.next_episode(season, episode).filter(|e| e.is_released(&views::today()))?;
    let label = if meta.is_series_finale(next.season, next.episode) {
        "Final Episode".to_owned()
    } else if meta.is_season_finale(season, episode) {
        format!("Season {season} Finale · Up next")
    } else {
        "Next Episode".to_owned()
    };
    let next_video = VideoRef::episode(&video.meta_id, next.season, next.episode);
    Some(NextView {
        video_id: next_video.video_id(),
        video: next_video,
        label,
        episode_title: Some(next.title.clone()),
        thumbnail: next.thumbnail.clone(),
    })
}

fn new_id() -> String {
    let mut bytes = [0u8; 16];
    rand::fill(&mut bytes[..]);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---- starting ----

#[derive(Deserialize)]
struct PlayRequest {
    video: VideoRef,
    source_id: Option<String>,
    start_secs: Option<f64>,
    #[serde(default)]
    caps: Caps,
}

async fn start(State(state): State<AppState>, Json(request): Json<PlayRequest>) -> ApiResult<Response> {
    if state.rd_key().is_none() {
        return Err(ApiError::setup_required());
    }
    let video = request.video;
    if !joshflix_core::ids::is_imdb_id(&video.meta_id) {
        return Err(ApiError::bad_request("Unknown title."));
    }
    let meta = state.meta(video.kind, &video.meta_id).await?;
    let saved = state.store().progress(&video)?;
    let start_secs = request.start_secs.or_else(|| saved.as_ref().and_then(|p| p.resume_position())).unwrap_or(0.0).max(0.0);
    let id = new_id();
    let (cancel, _) = watch::channel(false);
    let session = Arc::new(Session {
        dir: state.inner.sessions.dir.join(&id),
        id,
        video,
        meta,
        caps: request.caps,
        start_secs: Mutex::new(start_secs),
        last_seen: Mutex::new(Instant::now()),
        public: Mutex::new(Public { phase: Phase::Resolving, status: "Finding a source…".into(), progress: None, error: None }),
        source: Mutex::new(None),
        url: Mutex::new(None),
        probe: Mutex::new(None),
        hls: Mutex::new(Hls::default()),
        wanted: Mutex::new(0),
        cancel,
        ffmpeg: state.config().ffmpeg.clone(),
        encode_threads: state.config().encode_threads,
        subtitles: tokio::sync::Mutex::default(),
    });
    state.inner.sessions.insert(session.clone());
    tracing::info!(session = %session.id, video = %session.video.video_id(), "play");
    let task_state = state.clone();
    let task_session = session.clone();
    tokio::spawn(async move {
        let started = Instant::now();
        match prepare(&task_state, &task_session, request.source_id.as_deref()).await {
            Ok(()) => tracing::info!(session = %task_session.id, "ready in {:.1} s", started.elapsed().as_secs_f64()),
            Err(CoreError::Cancelled) => {}
            Err(e) => task_session.fail(e.to_string().replace("Check the TV's internet connection.", "Check the server's internet connection.")),
        }
    });
    Ok(fresh(session.view()))
}

/// Pick the source, resolve it, probe it.
async fn prepare(state: &AppState, session: &Arc<Session>, source_id: Option<&str>) -> joshflix_core::Result<()> {
    let video = &session.video;
    let remembered = state.store().progress(video)?.and_then(|p| p.last_source).map(|l| l.stream);
    let source = match source_id {
        Some(id) if remembered.as_ref().is_some_and(|s| views::source_id(s) == id) => remembered.clone().expect("checked"),
        Some(id) => {
            let (sources, _) = state.sources(video).await?;
            sources.iter().find(|s| views::source_id(s) == id).cloned().ok_or_else(|| CoreError::Invalid("That source isn't listed anymore. Pick another one.".into()))?
        }
        None => match remembered.clone() {
            Some(source) => source,
            None => {
                session.set(Phase::Resolving, "Finding the best source…", None);
                let (sources, notices) = state.sources(video).await?;
                let ranked = rank_for_web(state, video, sources.to_vec(), &session.caps);
                // The release the previous episode played, when there is one.
                let previous = state
                    .store()
                    .series_progress(&video.meta_id)?
                    .into_iter()
                    .filter(|p| p.video != *video && p.last_source.is_some())
                    .max_by_key(|p| p.updated_at)
                    .and_then(|p| p.last_source)
                    .map(|l| l.stream);
                pick(&ranked, previous.as_ref()).cloned().ok_or_else(|| {
                    CoreError::Invalid(notices.first().cloned().unwrap_or_else(|| "No sources found for this title.".into()))
                })?
            }
        },
    };
    *session.source.lock().expect("source") = Some(source.clone());
    // A copy Real-Debrid won't serve (a takedown, a dead torrent): try the
    // next instant copy, a few times, before giving up.
    let mut source = source;
    let mut attempt = 1;
    let mut tried = std::collections::HashSet::new();
    let url = loop {
        let error = match resolve(state, session, &source).await {
            Ok(url) => break url,
            Err(e) => e,
        };
        let next = if error.is_source_problem() && attempt < MAX_TRIES {
            tracing::warn!(session = %session.id, "source failed, trying another: {error}");
            if error.is_blocked()
                && let Err(e) = state.store().add_blocked_source(&problem_key(&video.video_id(), &source.info_hash))
            {
                tracing::warn!("saving a blocked source: {e}");
            }
            tried.insert(source.info_hash.clone());
            let (sources, _) = state.sources(video).await?;
            let ranked = rank_for_web(state, video, sources.to_vec(), &session.caps);
            alternatives(&ranked, &source).into_iter().find(|s| !tried.contains(&s.info_hash)).cloned()
        } else {
            None
        };
        let Some(next) = next else {
            return Err(match error {
                CoreError::Cancelled => error,
                e if attempt > 1 => CoreError::Invalid(format!("None of the {attempt} copies tried would play. The last one: {e}")),
                e if source_id.is_none() && remembered.is_some() => {
                    tracing::warn!("remembered source failed: {e}");
                    CoreError::Invalid("That source isn't available anymore. Pick another one.".into())
                }
                e => e,
            });
        };
        session.set(Phase::Resolving, "That copy didn't work. Trying another…", None);
        *session.source.lock().expect("source") = Some(next.clone());
        source = next;
        attempt += 1;
    };
    *session.url.lock().expect("url") = Some(url.clone());
    session.set(Phase::Probing, "Opening the stream…", None);
    let probe = probe(&state.config().ffprobe, &url).await?;
    let mode = choose_mode(&probe, &session.caps);
    let audio = choose_audio(&probe, state.store().settings()?.audio_language.as_deref());
    tracing::info!(
        session = %session.id,
        video = ?probe.video.as_ref().map(|v| (&v.codec, &v.pix_fmt, v.height, v.hdr, v.dv_profile)),
        audio = ?audio.and_then(|a| probe.audio.iter().find(|s| s.index == a)).map(|a| (&a.codec, a.channels)),
        duration = probe.duration,
        ?mode,
        "probed"
    );
    {
        let mut start = session.start_secs.lock().expect("start");
        if *start >= probe.duration - 5.0 {
            *start = 0.0;
        }
    }
    *session.probe.lock().expect("probe") = Some(probe);
    {
        let mut hls = session.hls.lock().expect("hls");
        hls.mode = Some(mode);
        hls.audio = audio;
    }
    session.set(Phase::Ready, "Ready", None);
    Ok(())
}

fn pick<'a>(ranked: &'a RankedSources, previous: Option<&Source>) -> Option<&'a Source> {
    pick_for_binge(ranked, previous)
}

async fn resolve(state: &AppState, session: &Arc<Session>, source: &Source) -> joshflix_core::Result<String> {
    let (Some(comet), Some(rd)) = (state.comet(), state.real_debrid()) else {
        return Err(CoreError::Invalid("Add your Real-Debrid key first.".into()));
    };
    if source.cached
        && let Some(url) = source.playback_url.as_deref()
        && !url.contains(joshflix_protocol::COMET_CONFIG_PLACEHOLDER)
    {
        session.set(Phase::Resolving, "Getting the stream from Real-Debrid…", None);
        match comet.resolve_playback(url).await {
            Ok(direct) => return Ok(direct),
            Err(e) => tracing::warn!("Comet playback failed, resolving with Real-Debrid: {e}"),
        }
    }
    session.set(Phase::Resolving, "Sending to Real-Debrid…", None);
    let progress_session = session.clone();
    let progress = move |p: ResolveProgress| {
        let (status, percent) = match p {
            ResolveProgress::Adding => ("Sending to Real-Debrid…".to_owned(), None),
            ResolveProgress::ReadingFiles => ("Real-Debrid is reading the torrent…".to_owned(), None),
            ResolveProgress::Downloading { percent, seeders, .. } => (
                match seeders {
                    Some(n) => format!("Real-Debrid is downloading: {percent:.0} % ({n} seeders)"),
                    None => format!("Real-Debrid is downloading: {percent:.0} %"),
                },
                Some(percent),
            ),
            ResolveProgress::Unrestricting => ("Getting the stream link…".to_owned(), None),
        };
        progress_session.set(Phase::Resolving, status, percent);
    };
    rd.resolve(source, &session.video, &progress, session.cancel.subscribe()).await.map(|r| r.url)
}

// ---- probing and choices ----

#[derive(Deserialize)]
struct RawProbe {
    #[serde(default)]
    streams: Vec<RawStream>,
    format: Option<RawFormat>,
}

#[derive(Deserialize)]
struct RawFormat {
    duration: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RawStream {
    index: u32,
    codec_type: String,
    codec_name: String,
    profile: Option<String>,
    level: Option<i64>,
    pix_fmt: Option<String>,
    height: Option<u32>,
    color_transfer: Option<String>,
    channels: Option<u32>,
    tags: HashMap<String, String>,
    disposition: HashMap<String, i64>,
    side_data_list: Vec<serde_json::Value>,
}

const PROBE_TIMEOUT: Duration = Duration::from_secs(60);

async fn probe(ffprobe: &FsPath, url: &str) -> joshflix_core::Result<Probe> {
    let output = tokio::time::timeout(
        PROBE_TIMEOUT,
        Command::new(ffprobe)
            .args(["-v", "error", "-rw_timeout", "20000000", "-print_format", "json", "-show_format", "-show_streams", "-i", url])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| CoreError::Invalid("The stream took too long to open. Try another source.".into()))?
    .map_err(|e| CoreError::Invalid(format!("Couldn't run ffprobe: {e}")))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        tracing::warn!("ffprobe failed: {}", stderr.trim());
        return Err(CoreError::Invalid("Couldn't open this stream. Try another source.".into()));
    }
    let raw: RawProbe = serde_json::from_slice(&output.stdout).map_err(|e| CoreError::Invalid(format!("Couldn't read the stream's details: {e}")))?;
    parse_probe(raw)
}

fn parse_probe(raw: RawProbe) -> joshflix_core::Result<Probe> {
    let duration = raw.format.and_then(|f| f.duration).and_then(|d| d.parse::<f64>().ok()).filter(|d| *d > 0.0);
    let Some(duration) = duration else {
        return Err(CoreError::Invalid("This file has no known length, so it can't be streamed here. Try another source.".into()));
    };
    let tag = |s: &RawStream, key: &str| s.tags.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    let mut video = None;
    let mut audio = Vec::new();
    let mut subtitles = Vec::new();
    for stream in &raw.streams {
        match stream.codec_type.as_str() {
            "video" if video.is_none() && stream.disposition.get("attached_pic").copied().unwrap_or(0) == 0 => {
                let dv_profile = stream.side_data_list.iter().find_map(|d| d.get("dv_profile").and_then(serde_json::Value::as_i64));
                video = Some(VideoStream {
                    codec: stream.codec_name.clone(),
                    profile: stream.profile.clone(),
                    level: stream.level,
                    pix_fmt: stream.pix_fmt.clone(),
                    height: stream.height,
                    hdr: matches!(stream.color_transfer.as_deref(), Some("smpte2084" | "arib-std-b67")),
                    dv_profile,
                });
            }
            "audio" => audio.push(AudioStream {
                index: audio.len() as u32,
                language: tag(stream, "language").filter(|l| l != "und"),
                title: tag(stream, "title"),
                codec: stream.codec_name.clone(),
                channels: stream.channels,
                default: stream.disposition.get("default").copied().unwrap_or(0) == 1,
            }),
            "subtitle" if matches!(stream.codec_name.as_str(), "subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text") => {
                subtitles.push(SubtitleStream { index: stream.index, language: tag(stream, "language").filter(|l| l != "und"), title: tag(stream, "title") });
            }
            _ => {}
        }
    }
    if video.is_none() {
        return Err(CoreError::Invalid("This file has no video. Try another source.".into()));
    }
    if audio.is_empty() {
        return Err(CoreError::Invalid("This file has no audio. Try another source.".into()));
    }
    Ok(Probe { duration, video, audio, subtitles })
}

fn eight_bit(pix_fmt: Option<&str>) -> bool {
    matches!(pix_fmt, Some("yuv420p" | "yuvj420p"))
}

fn choose_mode(probe: &Probe, caps: &Caps) -> Mode {
    let Some(v) = &probe.video else { return Mode::Transcode };
    let copy = match v.codec.as_str() {
        "h264" => eight_bit(v.pix_fmt.as_deref()),
        "hevc" => {
            caps.hevc
                && (eight_bit(v.pix_fmt.as_deref()) || (caps.hevc_main10 && v.pix_fmt.as_deref() == Some("yuv420p10le")))
                // Dolby Vision profile 5 has no HDR10 layer: wrong colors without DV.
                && v.dv_profile != Some(5)
        }
        _ => false,
    };
    if copy { Mode::Copy } else { Mode::Transcode }
}

/// The preferred language's track, else the file's default, else the first.
fn choose_audio(probe: &Probe, language: Option<&str>) -> Option<u32> {
    let by_language = language.and_then(|lang| probe.audio.iter().find(|a| a.language.as_deref() == Some(lang)));
    by_language.or_else(|| probe.audio.iter().find(|a| a.default)).or_else(|| probe.audio.first()).map(|a| a.index)
}

/// RFC 6381 codec string for the playlist.
fn codecs(probe: &Probe, mode: Mode) -> String {
    let video = match (mode, &probe.video) {
        (Mode::Copy, Some(v)) if v.codec == "hevc" => {
            let main10 = v.pix_fmt.as_deref() == Some("yuv420p10le");
            format!("hvc1.{}.L{}.B0", if main10 { "2.4" } else { "1.6" }, v.level.unwrap_or(150))
        }
        (Mode::Copy, Some(v)) => {
            let profile = match v.profile.as_deref() {
                Some("Baseline" | "Constrained Baseline") => 0x42,
                Some("Main") => 0x4d,
                _ => 0x64,
            };
            format!("avc1.{profile:02x}00{:02x}", v.level.unwrap_or(41).clamp(10, 62))
        }
        _ => "avc1.640029".to_owned(),
    };
    format!("{video},mp4a.40.2")
}

// ---- ffmpeg jobs ----

struct Job {
    child: Child,
    pid: Option<u32>,
    dir: PathBuf,
    first: u32,
    paused: bool,
    exited: bool,
    /// ffmpeg exited with an error.
    failed: bool,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Some(pid) = self.pid {
            // A stopped process must be continued to die cleanly.
            signal(pid, libc::SIGCONT);
        }
        let _ = self.child.start_kill();
    }
}

fn signal(pid: u32, sig: libc::c_int) {
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        // SAFETY: kill(2) with a pid we spawned and still own (not yet reaped).
        unsafe {
            libc::kill(pid, sig);
        }
    }
}

impl Job {
    fn running(&mut self) -> bool {
        if !self.exited {
            match self.child.try_wait() {
                Ok(None) => {}
                Ok(Some(status)) => {
                    self.exited = true;
                    self.failed = !status.success();
                }
                Err(_) => {
                    self.exited = true;
                    self.failed = true;
                }
            }
        }
        !self.exited
    }

    /// Segments this job has finished, from ffmpeg's own playlist.
    fn done(&self) -> Vec<u32> {
        done_segments(&self.dir)
    }

    /// Pause ffmpeg when far enough ahead of the player; continue it when
    /// the player catches up. Drops segments long behind it.
    fn throttle(&mut self, wanted: u32) {
        let Some(pid) = self.pid else { return };
        if !self.running() {
            return;
        }
        let made = self.done().into_iter().max().unwrap_or(self.first);
        if !self.paused && made > wanted + AHEAD_SEGMENTS {
            signal(pid, libc::SIGSTOP);
            self.paused = true;
        } else if self.paused && made < wanted + AHEAD_SEGMENTS / 2 {
            signal(pid, libc::SIGCONT);
            self.paused = false;
        }
        for n in self.done() {
            if n + 60 < wanted {
                let _ = std::fs::remove_file(self.dir.join(format!("seg{n}.m4s")));
            }
        }
    }

    fn resume(&mut self) {
        if self.paused
            && let Some(pid) = self.pid
        {
            signal(pid, libc::SIGCONT);
            self.paused = false;
        }
    }
}

fn done_segments(dir: &FsPath) -> Vec<u32> {
    let Ok(playlist) = std::fs::read_to_string(dir.join("ffmpeg.m3u8")) else { return Vec::new() };
    playlist
        .lines()
        .filter_map(|l| l.strip_prefix("seg")?.strip_suffix(".m4s")?.parse().ok())
        .collect()
}

/// The ffmpeg arguments for one job starting at segment `first`.
fn ffmpeg_args(url: &str, probe: &Probe, mode: Mode, audio: u32, first: u32, dir: &FsPath, threads: u32) -> Vec<String> {
    let start = f64::from(first) * SEGMENT_SECS;
    let mut args: Vec<String> = ["-nostdin", "-hide_banner", "-loglevel", "error"].map(String::from).to_vec();
    args.extend(
        ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "20", "-rw_timeout", "30000000"]
            .map(String::from),
    );
    if first > 0 {
        args.extend(["-ss".into(), format!("{start:.3}")]);
    }
    args.extend(["-copyts", "-start_at_zero", "-i", url].map(String::from));
    args.extend(["-map".into(), "0:v:0".into(), "-map".into(), format!("0:a:{audio}")]);
    args.extend(["-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn"].map(String::from));
    match mode {
        Mode::Copy => {
            args.extend(["-c:v", "copy"].map(String::from));
            if probe.video.as_ref().is_some_and(|v| v.codec == "hevc") {
                args.extend(["-tag:v", "hvc1"].map(String::from));
            }
        }
        Mode::Transcode => {
            let hdr = probe.video.as_ref().is_some_and(|v| v.hdr);
            let height = probe.video.as_ref().and_then(|v| v.height).unwrap_or(1080);
            let mut filters = Vec::new();
            if height > 1080 {
                filters.push("scale=-2:1080:flags=bicubic".to_owned());
            }
            if hdr {
                filters.push(
                    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv".to_owned(),
                );
            }
            filters.push("format=yuv420p".to_owned());
            args.extend(["-vf".into(), filters.join(",")]);
            args.extend(
                ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "12M", "-bufsize", "24M", "-profile:v", "high", "-level:v", "4.1"]
                    .map(String::from),
            );
            // Keyframes exactly on the segment grid. `t` counts from the
            // job's first frame, which sits on the grid.
            args.extend(["-force_key_frames".into(), format!("expr:gte(t,n_forced*{SEGMENT_SECS})")]);
            args.extend(["-threads".into(), threads.to_string()]);
        }
    }
    args.extend(["-c:a", "aac", "-ac", "2", "-b:a", "192k", "-af", "aresample=async=1"].map(String::from));
    args.extend(["-avoid_negative_ts", "disabled", "-max_muxing_queue_size", "4096"].map(String::from));
    args.extend(["-f", "hls", "-hls_time", "6", "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", "init.mp4"].map(String::from));
    args.extend(["-hls_list_size", "0", "-hls_playlist_type", "event", "-hls_flags", "temp_file"].map(String::from));
    args.extend(["-hls_segment_options".into(), "movflags=+frag_discont".into()]);
    args.extend(["-start_number".into(), first.to_string()]);
    args.extend(["-hls_segment_filename".into(), dir.join("seg%d.m4s").display().to_string()]);
    args.push(dir.join("ffmpeg.m3u8").display().to_string());
    args
}

impl Session {
    fn segment_count(&self) -> u32 {
        let duration = self.probe.lock().expect("probe").as_ref().map_or(0.0, |p| p.duration);
        (duration / SEGMENT_SECS).ceil().max(1.0) as u32
    }

    /// Start ffmpeg at segment `first` for `generation`, replacing any job.
    fn start_job(&self, hls: &mut Hls, first: u32) -> Result<(), String> {
        let url = self.url.lock().expect("url").clone().ok_or("The stream isn't ready yet.")?;
        let probe = self.probe.lock().expect("probe").clone().ok_or("The stream isn't ready yet.")?;
        let (Some(mode), Some(audio)) = (hls.mode, hls.audio) else { return Err("The stream isn't ready yet.".into()) };
        hls.job = None;
        hls.jobs += 1;
        let dir = self.dir.join(format!("g{}", hls.generation)).join(format!("j{}", hls.jobs));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let args = ffmpeg_args(&url, &probe, mode, audio, first, &dir, self.encode_threads);
        let stderr = std::fs::File::create(dir.join("ffmpeg.log")).map_err(|e| e.to_string())?;
        let child = Command::new(&self.ffmpeg)
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(stderr)
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
        tracing::info!(session = %self.id, generation = hls.generation, first, ?mode, "ffmpeg started");
        hls.job = Some(Job { pid: child.id(), child, dir, first, paused: false, exited: false, failed: false });
        Ok(())
    }

    /// Before replacing a job: log how it ended, and give up after three
    /// that failed without making a segment (ffmpeg can't convert this file).
    fn note_job_end(&self, hls: &mut Hls) -> ApiResult<()> {
        let Some(job) = hls.job.as_mut() else { return Ok(()) };
        if job.running() {
            return Ok(());
        }
        let log = std::fs::read_to_string(job.dir.join("ffmpeg.log")).unwrap_or_default();
        if job.failed {
            tracing::warn!(session = %self.id, "ffmpeg failed: {}", log.trim().lines().last().unwrap_or("no output"));
        }
        if job.failed && job.done().is_empty() {
            hls.failed_starts += 1;
        } else {
            hls.failed_starts = 0;
        }
        if hls.failed_starts >= 3 {
            self.fail("The server couldn't convert this video. Try another source.");
            return Err(ApiError::new(StatusCode::BAD_GATEWAY, "The server couldn't convert this video. Try another source."));
        }
        Ok(())
    }

    /// Wait for segment `n` of `generation`, starting or restarting ffmpeg as needed.
    async fn segment(&self, generation: u32, n: u32) -> ApiResult<PathBuf> {
        if n >= self.segment_count() {
            return Err(ApiError::not_found("No such segment."));
        }
        *self.wanted.lock().expect("wanted") = n;
        let deadline = Instant::now() + SEGMENT_WAIT;
        loop {
            self.touch();
            {
                let mut hls = self.hls.lock().expect("hls");
                if hls.generation != generation {
                    return Err(ApiError::new(StatusCode::GONE, "The audio track changed."));
                }
                let gen_dir = self.dir.join(format!("g{generation}"));
                if let Some(path) = find_segment(&gen_dir, n) {
                    return Ok(path);
                }
                let job_state = hls.job.as_mut().map(|job| {
                    let done = job.done();
                    let made = done.iter().copied().max();
                    let running = job.running();
                    (job.first, made, running)
                });
                let restart = match job_state {
                    None => true,
                    Some((first, made, running)) => {
                        let frontier = made.map_or(first, |m| m + 1);
                        let ahead_ok = n >= first && n <= frontier + NEAR_SEGMENTS;
                        if !running {
                            // It finished or died: a gap only a new job can fill.
                            true
                        } else if ahead_ok {
                            if let Some(job) = hls.job.as_mut() {
                                job.resume();
                            }
                            false
                        } else {
                            true
                        }
                    }
                };
                if restart {
                    self.note_job_end(&mut hls)?;
                    self.start_job(&mut hls, n).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
                }
            }
            if Instant::now() > deadline {
                return Err(ApiError::new(StatusCode::GATEWAY_TIMEOUT, "The server is too slow to convert this video. Try another source."));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }

    async fn init_segment(&self, generation: u32) -> ApiResult<PathBuf> {
        let deadline = Instant::now() + SEGMENT_WAIT;
        loop {
            self.touch();
            {
                let mut hls = self.hls.lock().expect("hls");
                if hls.generation != generation {
                    return Err(ApiError::new(StatusCode::GONE, "The audio track changed."));
                }
                // Every job writes the same init segment; take the newest.
                let gen_dir = self.dir.join(format!("g{generation}"));
                if let Some(path) = newest_init(&gen_dir) {
                    return Ok(path);
                }
                if hls.job.as_mut().is_none_or(|j| !j.running()) {
                    self.note_job_end(&mut hls)?;
                    let first = (*self.start_secs.lock().expect("start") / SEGMENT_SECS).floor() as u32;
                    let first = first.min(self.segment_count().saturating_sub(1));
                    *self.wanted.lock().expect("wanted") = first;
                    self.start_job(&mut hls, first).map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
                }
            }
            if Instant::now() > deadline {
                return Err(ApiError::new(StatusCode::GATEWAY_TIMEOUT, "The stream didn't start. Try another source."));
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    }
}

/// A finished segment `n` in any job folder of a generation.
fn find_segment(gen_dir: &FsPath, n: u32) -> Option<PathBuf> {
    let entries = std::fs::read_dir(gen_dir).ok()?;
    let mut jobs: BTreeMap<u32, PathBuf> = BTreeMap::new();
    for entry in entries.flatten() {
        if let Some(number) = entry.file_name().to_str().and_then(|n| n.strip_prefix('j')).and_then(|n| n.parse().ok()) {
            jobs.insert(number, entry.path());
        }
    }
    jobs.into_values().rev().find_map(|dir| {
        let path = dir.join(format!("seg{n}.m4s"));
        (done_segments(&dir).contains(&n) && path.exists()).then_some(path)
    })
}

fn newest_init(gen_dir: &FsPath) -> Option<PathBuf> {
    let entries = std::fs::read_dir(gen_dir).ok()?;
    entries
        .flatten()
        .filter_map(|e| {
            let number: u32 = e.file_name().to_str()?.strip_prefix('j')?.parse().ok()?;
            let path = e.path().join("init.mp4");
            // ffmpeg writes init.mp4 before the first segment is listed.
            (path.exists() && !done_segments(&e.path()).is_empty()).then_some((number, path))
        })
        .max_by_key(|(n, _)| *n)
        .map(|(_, p)| p)
}

// ---- handlers ----

async fn session_status(State(state): State<AppState>, Path(sid): Path<String>) -> ApiResult<Response> {
    Ok(fresh(state.inner.sessions.get(&sid)?.view()))
}

async fn stop(State(state): State<AppState>, Path(sid): Path<String>) -> ApiResult<Response> {
    if let Some(session) = state.inner.sessions.remove(&sid) {
        tracing::info!(session = %sid, "stopped");
        tokio::task::spawn_blocking(move || session.shutdown());
    }
    Ok(fresh(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct AudioBody {
    index: u32,
}

async fn switch_audio(State(state): State<AppState>, Path(sid): Path<String>, Json(body): Json<AudioBody>) -> ApiResult<Response> {
    let session = state.inner.sessions.get(&sid)?;
    let known = session.probe.lock().expect("probe").as_ref().is_some_and(|p| p.audio.iter().any(|a| a.index == body.index));
    if !known {
        return Err(ApiError::bad_request("No such audio track."));
    }
    {
        let mut hls = session.hls.lock().expect("hls");
        if hls.audio != Some(body.index) {
            hls.job = None;
            hls.generation += 1;
            hls.jobs = 0;
            hls.audio = Some(body.index);
            let old = session.dir.join(format!("g{}", hls.generation - 1));
            std::thread::spawn(move || std::fs::remove_dir_all(old));
        }
    }
    // Remember the language for the next episode and title.
    let language = session.probe.lock().expect("probe").as_ref().and_then(|p| p.audio.iter().find(|a| a.index == body.index)?.language.clone());
    if let Some(language) = language {
        write(&state, move |store| store.update_settings(|s| s.audio_language = Some(language))).await?;
    }
    Ok(fresh(session.view()))
}

#[derive(Deserialize)]
struct ProgressBody {
    position_secs: f64,
    #[serde(default)]
    finished: bool,
}

async fn save_progress(State(state): State<AppState>, Path(sid): Path<String>, Json(body): Json<ProgressBody>) -> ApiResult<Response> {
    let session = state.inner.sessions.get(&sid)?;
    let duration = session.probe.lock().expect("probe").as_ref().map(|p| p.duration).ok_or_else(|| ApiError::bad_request("Not playing yet."))?;
    if !body.position_secs.is_finite() || body.position_secs < 0.0 {
        return Err(ApiError::bad_request("Bad position."));
    }
    let position = if body.finished { duration } else { body.position_secs.min(duration) };
    *session.start_secs.lock().expect("start") = position;
    if position < 1.0 && !body.finished {
        return Ok(fresh(serde_json::json!({ "ok": true })));
    }
    let source = session.source.lock().expect("source").clone();
    let mut progress = views::progress_template(&session.meta, &session.video);
    progress.position_secs = position;
    progress.duration_secs = duration;
    progress.last_source = source.map(|stream| LastSource { stream });
    let later = if position / duration >= WATCHED_FRACTION { views::later_in(&session.meta, &session.video, &views::today()) } else { Vec::new() };
    write(&state, move |store| store.save_progress_and_queue(progress, &later)).await?;
    Ok(fresh(serde_json::json!({ "ok": true })))
}

async fn hls_file(State(state): State<AppState>, Path((sid, generation, file)): Path<(String, u32, String)>) -> ApiResult<Response> {
    let session = state.inner.sessions.get(&sid)?;
    {
        let hls = session.hls.lock().expect("hls");
        if hls.generation != generation {
            return Err(ApiError::new(StatusCode::GONE, "The audio track changed."));
        }
    }
    let probe = session.probe.lock().expect("probe").clone().ok_or_else(|| ApiError::not_found("Not ready yet."))?;
    let mode = session.hls.lock().expect("hls").mode.ok_or_else(|| ApiError::not_found("Not ready yet."))?;
    match file.as_str() {
        "index.m3u8" => Ok(playlist(format!(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-STREAM-INF:BANDWIDTH={},CODECS=\"{}\"\nmedia.m3u8\n",
            if mode == Mode::Copy { 20_000_000 } else { 12_000_000 },
            codecs(&probe, mode)
        ))),
        "media.m3u8" => Ok(playlist(media_playlist(probe.duration, mode))),
        "init.mp4" => serve(session.init_segment(generation).await?, "video/mp4").await,
        name => {
            let n: u32 = name
                .strip_prefix("seg")
                .and_then(|n| n.strip_suffix(".m4s"))
                .and_then(|n| n.parse().ok())
                .ok_or_else(|| ApiError::not_found("No such file."))?;
            serve(session.segment(generation, n).await?, "video/iso.segment").await
        }
    }
}

fn media_playlist(duration: f64, mode: Mode) -> String {
    let count = (duration / SEGMENT_SECS).ceil().max(1.0) as u32;
    // Copied video is cut at its own keyframes: segments run a little long.
    let target = if mode == Mode::Copy { 10 } else { SEGMENT_SECS as u32 };
    let mut out = format!(
        "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:{target}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MAP:URI=\"init.mp4\"\n"
    );
    for n in 0..count {
        let length = (duration - f64::from(n) * SEGMENT_SECS).min(SEGMENT_SECS);
        out.push_str(&format!("#EXTINF:{length:.6},\nseg{n}.m4s\n"));
    }
    out.push_str("#EXT-X-ENDLIST\n");
    out
}

fn playlist(body: String) -> Response {
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.apple.mpegurl"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn serve(path: PathBuf, content_type: &'static str) -> ApiResult<Response> {
    let bytes = tokio::fs::read(&path).await.map_err(|_| ApiError::not_found("Segment gone; seek again."))?;
    let mut response = Body::from(bytes).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe_of(json: &str) -> Probe {
        parse_probe(serde_json::from_str(json).unwrap()).unwrap()
    }

    const MKV: &str = r#"{"format":{"duration":"3600.5"},"streams":[
        {"index":0,"codec_type":"video","codec_name":"hevc","profile":"Main 10","level":153,"pix_fmt":"yuv420p10le","height":2160,"color_transfer":"smpte2084","side_data_list":[{"side_data_type":"DOVI configuration record","dv_profile":8}]},
        {"index":1,"codec_type":"audio","codec_name":"eac3","channels":6,"tags":{"language":"eng","title":"Atmos"},"disposition":{"default":1}},
        {"index":2,"codec_type":"audio","codec_name":"ac3","channels":2,"tags":{"language":"fre"},"disposition":{"default":0}},
        {"index":3,"codec_type":"subtitle","codec_name":"subrip","tags":{"language":"eng"}},
        {"index":4,"codec_type":"subtitle","codec_name":"hdmv_pgs_subtitle","tags":{"language":"eng"}}]}"#;

    #[test]
    fn reads_streams_and_chooses() {
        let probe = probe_of(MKV);
        assert_eq!(probe.audio.len(), 2);
        assert_eq!(probe.subtitles.len(), 1, "bitmap subtitles are left out");
        assert_eq!(probe.subtitles[0].index, 3);
        let v = probe.video.as_ref().unwrap();
        assert!(v.hdr && v.dv_profile == Some(8));
        let iphone = Caps { hevc: true, hevc_main10: true, native_hls: true, max_height: 2160 };
        assert_eq!(choose_mode(&probe, &iphone), Mode::Copy);
        assert_eq!(choose_mode(&probe, &Caps::default()), Mode::Transcode);
        assert_eq!(choose_audio(&probe, Some("fre")), Some(1));
        assert_eq!(choose_audio(&probe, None), Some(0));
        assert_eq!(codecs(&probe, Mode::Copy), "hvc1.2.4.L153.B0,mp4a.40.2");
        assert_eq!(codecs(&probe, Mode::Transcode), "avc1.640029,mp4a.40.2");
    }

    #[test]
    fn playlist_covers_the_whole_file() {
        let list = media_playlist(13.0, Mode::Transcode);
        assert!(list.contains("seg2.m4s") && !list.contains("seg3.m4s"));
        assert!(list.contains("#EXTINF:1.000000,\nseg2.m4s"));
        assert!(list.ends_with("#EXT-X-ENDLIST\n"));
    }

    #[test]
    fn transcode_args_seek_and_force_keyframes_on_the_grid() {
        let probe = probe_of(MKV);
        let args = ffmpeg_args("https://x/y.mkv", &probe, Mode::Transcode, 1, 10, FsPath::new("/d"), 8).join(" ");
        assert!(args.contains("-ss 60.000 -copyts -start_at_zero -i https://x/y.mkv"));
        assert!(args.contains("expr:gte(t,n_forced*6)"));
        assert!(args.contains("tonemap=hable"));
        assert!(args.contains("scale=-2:1080"));
        assert!(args.contains("-map 0:a:1"));
        assert!(args.contains("-start_number 10"));
        let copy = ffmpeg_args("u", &probe, Mode::Copy, 0, 0, FsPath::new("/d"), 8).join(" ");
        assert!(copy.contains("-c:v copy -tag:v hvc1") && !copy.contains("-ss"));
    }
}
