//! The JSON shapes the browser sees (`web/API.md`), built from core types.

use joshflix_core::cinemeta::{Episode, MetaDetail};
use joshflix_core::release::{DisplayCaps, Hidden, Resolution, VideoCodec, format_size};
use joshflix_core::sources::Source;
use joshflix_core::store::{LaterEpisode, Progress};
use joshflix_core::{MediaKind, VideoRef};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// What a browser can decode, measured in the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Caps {
    #[serde(default)]
    pub hevc: bool,
    #[serde(default)]
    pub hevc_main10: bool,
    #[serde(default)]
    pub native_hls: bool,
    #[serde(default = "default_height")]
    pub max_height: u32,
}

fn default_height() -> u32 {
    2160
}

impl Default for Caps {
    fn default() -> Self {
        Self { hevc: false, hevc_main10: false, native_hls: false, max_height: 2160 }
    }
}

impl Caps {
    /// The display caps used to filter and rank sources: the server can
    /// tone-map HDR10 and HLG, but not Dolby Vision without an HDR10 layer.
    pub fn display(&self) -> DisplayCaps {
        DisplayCaps { max_height: self.max_height.max(1080), hdr10: true, hdr10_plus: true, dolby_vision: false, hlg: true }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebPlayback {
    Copy,
    Transcode,
}

/// Whether the browser could play a source's video as it is, judged from
/// its release name (ffprobe decides for real when it plays).
pub fn predict_playback(source: &Source, caps: &Caps) -> WebPlayback {
    let release = &source.release;
    let ten_bit = release.ten_bit || release.hdr10 || release.hdr10_plus || release.hlg || release.dolby_vision;
    let copy = match release.codec {
        Some(VideoCodec::Avc) => !release.ten_bit,
        Some(VideoCodec::Hevc) => caps.hevc && (!ten_bit || caps.hevc_main10),
        Some(_) => false,
        // Unlabelled HD releases are nearly always H.264.
        None => release.resolution.and_then(Resolution::height).is_none_or(|h| h <= 1080) && !ten_bit,
    };
    if copy { WebPlayback::Copy } else { WebPlayback::Transcode }
}

/// Stable id for a source in a video's list.
pub fn source_id(source: &Source) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source.info_hash.as_bytes());
    hasher.update(source.file_idx.map(|i| i.to_string()).unwrap_or_default().as_bytes());
    hasher.update(source.filename.as_deref().unwrap_or_default().as_bytes());
    hasher.finalize()[..9].iter().map(|b| format!("{b:02x}")).collect()
}

/// Same release as `other` (for "Last used").
pub fn same_source(a: &Source, b: &Source) -> bool {
    a.info_hash == b.info_hash && (a.file_idx == b.file_idx || a.file_idx.is_none() || b.file_idx.is_none())
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceView {
    pub id: String,
    pub title: String,
    pub resolution: Option<String>,
    pub badges: Vec<String>,
    pub size: Option<String>,
    pub seeders: Option<u32>,
    pub tracker: Option<String>,
    pub group: Option<String>,
    pub languages: Vec<String>,
    pub cached: bool,
    pub web_playback: WebPlayback,
    pub last_used: bool,
    pub hidden_reason: Option<String>,
}

impl SourceView {
    pub fn new(source: &Source, caps: &Caps, last: Option<&Source>, hidden: Option<Hidden>) -> Self {
        let r = &source.release;
        Self {
            id: source_id(source),
            title: if r.release_name.is_empty() { source.filename.clone().unwrap_or_default() } else { r.release_name.clone() },
            resolution: r.resolution.map(|res| res.label().to_owned()),
            badges: r.badges(),
            size: r.size_bytes.map(format_size),
            seeders: r.seeders,
            tracker: r.tracker.clone(),
            group: r.group.clone(),
            languages: r.languages.clone(),
            cached: source.cached,
            web_playback: predict_playback(source, caps),
            last_used: last.is_some_and(|l| same_source(l, source)),
            hidden_reason: hidden.map(|h| hidden_text(h).to_owned()),
        }
    }
}

fn hidden_text(hidden: Hidden) -> &'static str {
    match hidden {
        Hidden::Junk => "Camera or screener copy",
        Hidden::TooSharpForDisplay => "Sharper than this screen",
        Hidden::HdrUnsupported => "Dolby Vision only: colors would look wrong",
        Hidden::AboveMaxResolution => "Above your resolution limit",
        Hidden::TooLarge => "Larger than your size limit",
        Hidden::Blocked => "Blocked by Real-Debrid",
        Hidden::Failed => "Didn't play a moment ago",
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct WatchState {
    pub video_id: String,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub watched: bool,
    pub in_progress: bool,
    pub up_next: bool,
}

impl From<&Progress> for WatchState {
    fn from(p: &Progress) -> Self {
        Self {
            video_id: p.video.video_id(),
            position_secs: p.position_secs,
            duration_secs: p.duration_secs,
            watched: !p.up_next && p.is_watched(),
            in_progress: !p.up_next && p.is_in_progress(),
            up_next: p.up_next,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ContinueCard {
    pub video: VideoRef,
    pub video_id: String,
    pub name: String,
    pub episode_title: Option<String>,
    pub poster: Option<String>,
    pub background: Option<String>,
    pub thumbnail: Option<String>,
    pub logo: Option<String>,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub up_next: bool,
}

impl From<Progress> for ContinueCard {
    fn from(p: Progress) -> Self {
        Self {
            video_id: p.video.video_id(),
            video: p.video,
            name: p.name,
            episode_title: p.episode_title,
            poster: p.poster,
            background: p.background,
            thumbnail: p.thumbnail,
            logo: p.logo,
            position_secs: p.position_secs,
            duration_secs: p.duration_secs,
            up_next: p.up_next,
        }
    }
}

/// What a title page's main button plays.
#[derive(Debug, Clone, Serialize)]
pub struct PlayTarget {
    pub video: VideoRef,
    pub video_id: String,
    pub label: String,
    pub resume_secs: Option<f64>,
    pub episode_title: Option<String>,
}

/// "S2 E3".
pub fn episode_label(video: &VideoRef) -> Option<String> {
    Some(format!("S{} E{}", video.season?, video.episode?))
}

/// Decide the main button from the title's progress records.
pub fn play_target(meta: &MetaDetail, records: &[Progress], today: &str) -> PlayTarget {
    let id = &meta.preview.id;
    let target = |video: VideoRef, verb: &str, resume: Option<f64>| {
        let title = episode_of(meta, &video).map(|e| e.title.clone());
        let label = match episode_label(&video) {
            Some(ep) if verb != "Watch again" => format!("{verb} {ep}"),
            _ => verb.to_owned(),
        };
        PlayTarget { video_id: video.video_id(), video, label, resume_secs: resume, episode_title: title }
    };
    if meta.preview.kind == MediaKind::Movie {
        let video = VideoRef::movie(id);
        return match records.iter().find(|p| p.video == video) {
            Some(p) if p.is_in_progress() => target(video, "Resume", Some(p.position_secs)),
            Some(p) if p.is_watched() => target(video, "Watch again", None),
            _ => target(video, "Play", None),
        };
    }
    let first = || meta.first_episode().map(|e| VideoRef::episode(id, e.season, e.episode));
    let Some(latest) = records.iter().filter(|p| p.video.season.is_some()).max_by_key(|p| p.updated_at) else {
        return first().map_or_else(|| target(VideoRef::movie(id), "Play", None), |v| target(v, "Play", None));
    };
    if latest.up_next {
        return target(latest.video.clone(), "Play", None);
    }
    if latest.is_in_progress() {
        return target(latest.video.clone(), "Resume", Some(latest.position_secs));
    }
    let (Some(season), Some(episode)) = (latest.video.season, latest.video.episode) else {
        return target(latest.video.clone(), "Play", None);
    };
    if latest.is_watched() {
        if let Some(next) = meta.next_episode(season, episode).filter(|e| e.is_released(today)) {
            return target(VideoRef::episode(id, next.season, next.episode), "Play", None);
        }
        return first().map_or_else(|| target(latest.video.clone(), "Watch again", None), |v| target(v, "Watch again", None));
    }
    target(latest.video.clone(), "Play", None)
}

pub fn episode_of<'a>(meta: &'a MetaDetail, video: &VideoRef) -> Option<&'a Episode> {
    meta.episodes.iter().find(|e| Some(e.season) == video.season && Some(e.episode) == video.episode)
}

/// The aired episodes after `video`, in order (regular seasons only).
pub fn later_in(meta: &MetaDetail, video: &VideoRef, today: &str) -> Vec<LaterEpisode> {
    let (Some(season), Some(episode)) = (video.season, video.episode) else { return Vec::new() };
    let Some(at) = meta.episodes.iter().position(|e| e.season == season && e.episode == episode) else { return Vec::new() };
    meta.episodes[at + 1..]
        .iter()
        .filter(|e| e.season != 0)
        .take_while(|e| e.is_released(today))
        .map(|e| LaterEpisode {
            video: VideoRef::episode(&video.meta_id, e.season, e.episode),
            title: Some(e.title.clone()),
            thumbnail: e.thumbnail.clone(),
        })
        .collect()
}

/// A progress record for `video` carrying the title's names and art.
pub fn progress_template(meta: &MetaDetail, video: &VideoRef) -> Progress {
    let episode = episode_of(meta, video);
    let p = &meta.preview;
    Progress {
        video: video.clone(),
        name: p.name.clone(),
        episode_title: episode.map(|e| e.title.clone()),
        poster: p.poster.clone(),
        background: p.background.clone(),
        thumbnail: episode.and_then(|e| e.thumbnail.clone()),
        logo: p.logo.clone(),
        position_secs: 0.0,
        duration_secs: 0.0,
        updated_at: 0,
        up_next: false,
        last_source: None,
        hidden: false,
        marked_from: None,
        queued: None,
        queued_prev_at: None,
        marked_prev_at: None,
        marked_earlier: Vec::new(),
        marked_at: None,
        marked_was_up_next: false,
    }
}

/// Today as `YYYY-MM-DD` (UTC).
pub fn today() -> String {
    let days = (joshflix_core::store::now() / 86_400_000) as i64;
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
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

#[cfg(test)]
mod tests {
    use super::*;
    use joshflix_core::cinemeta::MetaPreview;

    fn meta() -> MetaDetail {
        let ep = |s, e| Episode {
            id: format!("tt1:{s}:{e}"),
            season: s,
            episode: e,
            title: format!("E{e}"),
            overview: None,
            thumbnail: None,
            released: Some("2020-01-01T00:00:00Z".into()),
        };
        MetaDetail {
            preview: MetaPreview {
                id: "tt1".into(),
                kind: MediaKind::Series,
                name: "Show".into(),
                poster: None,
                background: None,
                logo: None,
                description: None,
                release_info: None,
                imdb_rating: None,
                genres: vec![],
                runtime: None,
            },
            cast: vec![],
            director: vec![],
            status: None,
            trailers: vec![],
            episodes: vec![ep(1, 1), ep(1, 2), ep(2, 1)],
        }
    }

    #[test]
    fn main_button_follows_progress() {
        let meta = meta();
        assert_eq!(play_target(&meta, &[], "2026-01-01").label, "Play S1 E1");
        let mut p = progress_template(&meta, &VideoRef::episode("tt1", 1, 2));
        p.position_secs = 300.0;
        p.duration_secs = 1000.0;
        p.updated_at = 5;
        let t = play_target(&meta, std::slice::from_ref(&p), "2026-01-01");
        assert_eq!((t.label.as_str(), t.resume_secs), ("Resume S1 E2", Some(300.0)));
        p.position_secs = 1000.0;
        assert_eq!(play_target(&meta, &[p.clone()], "2026-01-01").label, "Play S2 E1");
        assert_eq!(later_in(&meta, &p.video, "2026-01-01").len(), 1);
    }

    #[test]
    fn source_ids_are_stable_and_short() {
        let source = Source {
            info_hash: "a".repeat(40),
            file_idx: Some(2),
            filename: None,
            binge_group: None,
            trackers: vec![],
            cached: true,
            playback_url: None,
            release: joshflix_core::release::ReleaseInfo::parse("Torrentio\n1080p", "Show.1080p.WEB-DL.x264-GRP"),
        };
        assert_eq!(source_id(&source), source_id(&source.clone()));
        assert_eq!(source_id(&source).len(), 18);
        assert_eq!(predict_playback(&source, &Caps::default()), WebPlayback::Copy);
    }
}
