//! Subtitles as WebVTT: OpenSubtitles files (SRT, converted here) and text
//! tracks inside the playing file (extracted with ffmpeg).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use joshflix_core::subtitles::OpenSubtitles;
use joshflix_core::{MediaKind, VideoRef};
use serde::{Deserialize, Serialize};

use crate::AppState;
use crate::error::{ApiError, ApiResult, fresh};

/// Files per language offered from OpenSubtitles.
const PER_LANGUAGE: usize = 4;
/// Longest an embedded track may take to extract.
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(20 * 60);

pub fn router() -> axum::Router<AppState> {
    axum::Router::new().route("/api/subtitles", get(list)).route("/api/subtitles/file", get(file))
}

#[derive(Deserialize)]
struct ListParams {
    kind: String,
    video_id: String,
}

#[derive(Serialize)]
struct SubtitleView {
    id: String,
    lang: String,
    language_name: &'static str,
    url: String,
}

async fn list(State(state): State<AppState>, Query(params): Query<ListParams>) -> ApiResult<Response> {
    let kind = MediaKind::parse(&params.kind).ok_or_else(|| ApiError::bad_request("kind must be movie or series"))?;
    let video = VideoRef::from_video_id(kind, &params.video_id).ok_or_else(|| ApiError::bad_request("Unknown video id."))?;
    let languages = {
        let mut langs = state.store().settings()?.subtitle_languages;
        if langs.is_empty() {
            langs.push("eng".into());
        }
        langs
    };
    let found = OpenSubtitles::new(state.inner.http.clone()).find(&video, &languages, PER_LANGUAGE).await?;
    let subtitles: Vec<SubtitleView> = found
        .into_iter()
        .filter(|s| allowed_url(&s.url))
        .map(|s| SubtitleView {
            url: format!("/api/subtitles/file?u={}", url::form_urlencoded::byte_serialize(s.url.as_bytes()).collect::<String>()),
            language_name: s.language_name(),
            id: s.id,
            lang: s.lang,
        })
        .collect();
    Ok(fresh(serde_json::json!({ "subtitles": subtitles })))
}

/// Only fetch from Stremio's subtitle hosts, so the server can't be used to
/// fetch anything else.
fn allowed_url(raw: &str) -> bool {
    url::Url::parse(raw).is_ok_and(|u| {
        u.scheme() == "https" && u.host_str().is_some_and(|h| h == "strem.io" || h.ends_with(".strem.io") || h.ends_with(".opensubtitles.org") || h.ends_with(".opensubtitles.com"))
    })
}

#[derive(Deserialize)]
struct FileParams {
    u: String,
}

async fn file(State(state): State<AppState>, Query(params): Query<FileParams>) -> ApiResult<Response> {
    if !allowed_url(&params.u) {
        return Err(ApiError::bad_request("Not a subtitle link."));
    }
    let bytes = state.inner.http.get_bytes("OpenSubtitles", &params.u).await?;
    if bytes.len() > 5 * 1024 * 1024 {
        return Err(ApiError::bad_request("That subtitle file is too large."));
    }
    Ok(vtt(srt_to_vtt(&decode_text(&bytes)), "private, max-age=86400"))
}

fn vtt(body: String, cache: &'static str) -> Response {
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/vtt; charset=utf-8"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

/// UTF-8 (with or without BOM), else Windows-1252, the usual fallback for
/// older subtitle files.
fn decode_text(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) => bytes.iter().map(|&b| cp1252(b)).collect(),
    }
}

fn cp1252(b: u8) -> char {
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ',
        '\u{9d}', 'ž', 'Ÿ',
    ];
    match b {
        0x80..=0x9f => HIGH[usize::from(b - 0x80)],
        _ => char::from(b),
    }
}

/// SubRip to WebVTT: a header, `.` for the milliseconds comma, and no
/// stray position tags.
pub fn srt_to_vtt(text: &str) -> String {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    if text.trim_start().starts_with("WEBVTT") {
        return text;
    }
    let mut out = String::from("WEBVTT\n\n");
    for line in text.lines() {
        if line.contains("-->") {
            let fixed: String = line.replace(',', ".");
            // Drop SRT coordinates (X1:… Y2:…) after the times.
            let mut parts = fixed.split_whitespace();
            let (Some(a), Some(arrow), Some(b)) = (parts.next(), parts.next(), parts.next()) else { continue };
            out.push_str(&format!("{} {arrow} {}\n", pad_hours(a), pad_hours(b)));
        } else {
            let line = line.replace("{\\an8}", "");
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// `1:02:03.000` → `01:02:03.000`.
fn pad_hours(time: &str) -> String {
    match time.split_once(':') {
        Some((h, rest)) if h.len() == 1 => format!("0{h}:{rest}"),
        _ => time.to_owned(),
    }
}

/// `GET /api/play/{sid}/subtitles/{index}.vtt`: a text track inside the
/// file, extracted once per session (ffmpeg has to read the whole file).
pub async fn embedded(State(state): State<AppState>, Path((sid, file)): Path<(String, String)>) -> ApiResult<Response> {
    let session = state.inner.sessions.get(&sid)?;
    let index: u32 = file.strip_suffix(".vtt").and_then(|n| n.parse().ok()).ok_or_else(|| ApiError::not_found("No such track."))?;
    if !session.is_subtitle_stream(index) {
        return Err(ApiError::not_found("No such track."));
    }
    let cell = session.subtitles.lock().await.entry(index).or_insert_with(|| Arc::new(tokio::sync::OnceCell::new())).clone();
    let result = cell
        .get_or_init(|| {
            let session = session.clone();
            async move {
                let url = session.url.lock().expect("url").clone().ok_or("The stream isn't ready yet.")?;
                let dir = session.dir().join("subs");
                std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                let out = dir.join(format!("{index}.vtt"));
                extract(session.ffmpeg(), &url, index, &out).await.map(|()| out)
            }
        })
        .await
        .clone();
    match result {
        Ok(path) => {
            let text = tokio::fs::read_to_string(&path).await.map_err(|_| ApiError::not_found("Subtitles gone; try again."))?;
            Ok(vtt(text, "private, max-age=3600"))
        }
        Err(e) => {
            // Let a later request try again.
            session.subtitles.lock().await.remove(&index);
            Err(ApiError::new(StatusCode::BAD_GATEWAY, e))
        }
    }
}

async fn extract(ffmpeg: &std::path::Path, url: &str, index: u32, out: &PathBuf) -> Result<(), String> {
    let started = std::time::Instant::now();
    let partial = out.with_extension("part.vtt");
    let child = tokio::process::Command::new(ffmpeg)
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-reconnect", "1", "-reconnect_on_network_error", "1", "-rw_timeout", "30000000", "-i", url])
        .args(["-map".to_owned(), format!("0:{index}"), "-c:s".to_owned(), "webvtt".to_owned(), "-f".to_owned(), "webvtt".to_owned(), "-y".to_owned()])
        .arg(&partial)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Couldn't start ffmpeg: {e}"))?;
    let output = tokio::time::timeout(EXTRACT_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "Reading the subtitles took too long.".to_owned())?
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        tracing::warn!("subtitle extraction failed: {}", String::from_utf8_lossy(&output.stderr).trim());
        return Err("Couldn't read these subtitles.".into());
    }
    tokio::fs::rename(&partial, out).await.map_err(|e| e.to_string())?;
    tracing::info!("extracted subtitle track {index} in {:.0} s", started.elapsed().as_secs_f64());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_srt() {
        let srt = "1\r\n00:00:01,000 --> 00:00:02,500 X1:10 X2:20\r\nHello\r\n\r\n2\r\n1:00:03,000 --> 1:00:04,000\r\n{\\an8}World\r\n";
        let vtt = srt_to_vtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nHello\n"));
        assert!(vtt.contains("01:00:03.000 --> 01:00:04.000\nWorld"));
    }

    #[test]
    fn decodes_latin1() {
        assert_eq!(decode_text(b"caf\xe9 \x93hi\x94"), "café “hi”");
        assert_eq!(decode_text("\u{feff}ok".as_bytes()), "ok");
    }

    #[test]
    fn only_subtitle_hosts() {
        assert!(allowed_url("https://subs5.strem.io/en/download/file/1"));
        assert!(!allowed_url("http://subs5.strem.io/x"));
        assert!(!allowed_url("https://127.0.0.1/x"));
        assert!(!allowed_url("https://evilstrem.io/x"));
    }
}
