# Joshflix web API

The contract between the browser app (`web/`) and its server (`crates/joshflix-web`). All bodies are JSON with snake_case field names. Errors come back as a non-2xx status with `{ "error": "Human-readable message" }`.

The server answers only through `tailscale serve`, so every request is already from one of the owner's devices. There is no login.

## Shared shapes

```ts
type MediaKind = "movie" | "series"

// One playable thing. `video_id` is "tt123" for a movie, "tt123:1:2" for an episode.
interface VideoRef { kind: MediaKind; meta_id: string; season?: number; episode?: number }

interface MetaPreview {
  id: string; kind: MediaKind; name: string
  poster: string | null; background: string | null; logo: string | null
  description: string | null
  release_info: string | null      // "2024" or "2008–2013"
  imdb_rating: string | null
  genres: string[]
  runtime: string | null
}

interface Episode {
  id: string                       // video id "tt123:1:2"
  season: number; episode: number
  title: string; overview: string | null; thumbnail: string | null
  released: string | null          // RFC 3339
}

interface MetaDetail {
  preview: MetaPreview
  cast: string[]; director: string[]
  status: string | null            // "Ended", "Continuing"
  trailers: string[]               // YouTube ids
  episodes: Episode[]              // season, episode order; season 0 (specials) last
}

// Watch state of one video.
interface WatchState {
  video_id: string
  position_secs: number; duration_secs: number
  watched: boolean                 // >= 92 %
  in_progress: boolean             // 2 % .. 92 %
  up_next: boolean                 // queued next episode
}

// A Continue Watching card.
interface ContinueCard {
  video: VideoRef; video_id: string
  name: string; episode_title: string | null
  poster: string | null; background: string | null; thumbnail: string | null; logo: string | null
  position_secs: number; duration_secs: number
  up_next: boolean
}

interface LibraryItem {
  id: string; kind: MediaKind; name: string
  poster: string | null; background: string | null; logo: string | null
  release_info: string | null
  added_at: number                 // ms since epoch
}

interface SourceView {
  id: string                       // opaque; send back to /api/play
  title: string                    // release name
  resolution: string | null        // "4K", "1080p", "720p", "SD"
  badges: string[]                 // "Dolby Vision", "HDR", "WEB-DL", "HEVC", "Atmos", "5.1"…
  size: string | null              // "14.2 GB"
  seeders: number | null
  tracker: string | null
  group: string | null
  languages: string[]
  cached: boolean                  // ⚡ starts at once
  // How this browser would play it (from the caps sent with the request):
  // "copy" = no video re-encoding, "transcode" = the server re-encodes to H.264.
  web_playback: "copy" | "transcode"
  last_used: boolean               // the source Resume would use
  hidden_reason: string | null     // set only in `hidden`
}

// What this browser can decode. Measure with MediaSource.isTypeSupported /
// video.canPlayType('application/vnd.apple.mpegurl').
interface Caps {
  hevc: boolean                    // 'video/mp4; codecs="hvc1.1.6.L120.90"'
  hevc_main10: boolean             // 'video/mp4; codecs="hvc1.2.4.L153.90"'
  native_hls: boolean              // Safari / iOS: play HLS in <video> without hls.js
  max_height: number               // 2160 on desktop, 1080 on phones is fine
}
```

## Setup and status

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/status` | | `{ configured: boolean, rd_username: string \| null, rd_premium_until: string \| null, rd_premium_days: number \| null, version: string }` |
| POST | `/api/setup` | `{ rd_api_key: string }` | status (400 with `error` if Real-Debrid rejects the key) |
| DELETE | `/api/setup` | | status (key removed) |
| GET | `/api/settings` | | `WebSettings` |
| PATCH | `/api/settings` | partial `WebSettings` | `WebSettings` |

```ts
interface WebSettings {
  subtitles_enabled: boolean
  subtitle_languages: string[]     // ISO 639-2, e.g. ["eng"]
  audio_language: string | null    // ISO 639-2 or null for the file's default
  autoplay_next: boolean
}
```

Every other `/api/*` route answers 409 `{ error, setup_required: true }` until a key is configured. Browse routes (home, catalog, search, meta) work without a key; sources and play need it.

## Browse

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/home` | `{ continue_watching: ContinueCard[], my_list: LibraryItem[], rows: Row[] }`. `?kind=movie` or `?kind=series` gives the Movies or Shows page: only that kind, with more genre rows. The first rows (trending, acclaimed, rom-coms, popular on each streaming service) come from the relay (`JOSHFLIX_RELAY_URL`); their `catalog` is the relay's catalog ID (`trending`, `acclaimed`, `romcom`, `netflix`…) and isn't accepted by `/api/catalog`. |
| GET | `/api/catalog?kind=movie\|series&catalog=top\|year\|imdbRating&genre=X&skip=N` | `{ items: MetaPreview[] }` (100 per page; `year` needs `genre` = a year) |
| GET | `/api/genres` | `{ genres: string[] }` |
| GET | `/api/search?q=…` | `{ movies: MetaPreview[], series: MetaPreview[] }` |
| GET | `/api/recent-searches` | `{ queries: string[] }` newest first |
| POST | `/api/recent-searches` | body `{ query }`: a search that led to a title. Returns `{ queries }` |
| DELETE | `/api/recent-searches` | `{ queries: [] }` |
| GET | `/api/meta/:kind/:id` | `TitlePage` |

```ts
interface Row { title: string; kind: MediaKind; catalog: string; genre: string | null; items: MetaPreview[] }

interface TitlePage {
  meta: MetaDetail
  in_library: boolean
  watch: Record<string, WatchState>   // by video_id: the movie, or each episode with a record
  // What the main button does. label: "Play", "Resume", "Play S2 E3", "Resume S2 E3", "Watch again".
  play: { video: VideoRef; video_id: string; label: string; resume_secs: number | null; episode_title: string | null }
}
```

Artwork URLs are public (Stremio's metahub CDN); load them directly.

## Library and watch state

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/library` | | `{ items: LibraryItem[] }` newest first |
| PUT | `/api/library/:id` | `{ kind, name, poster, background, logo, release_info }` | `{ items }` |
| DELETE | `/api/library/:id` | | `{ items }` |
| POST | `/api/watched` | `{ video: VideoRef, earlier?: boolean }` | `{ ok: true }` (mark watched; `earlier` also marks earlier episodes; moves the show on to its next episode) |
| DELETE | `/api/watched` | `{ video: VideoRef }` | `{ ok: true }` (undo exactly what marking did) |
| POST | `/api/continue/hide` | `{ meta_id }` | `{ ok: true }` (remove from Continue Watching, keep the resume point) |

## Sources

`GET /api/sources?kind=movie|series&video_id=tt123:1:2&hevc=0|1&hevc_main10=0|1&max_height=1080`

```ts
{ sources: SourceView[], hidden: SourceView[], notices: string[] }
```

Ranked cached first, then sources this browser plays without re-encoding, then quality. `hidden` holds junk (CAM, screeners) and filtered sources with `hidden_reason`.

## Playback

The server resolves the stream with Real-Debrid, probes it with ffprobe, and serves HLS made by ffmpeg: video copied when the browser can decode it, otherwise re-encoded to 1080p H.264; audio always stereo AAC. The playlist is VOD and covers the whole file, so `video.currentTime` is the position in the film and the scrubber covers everything. Seeking far ahead restarts ffmpeg on the server; the player only sees a slower segment.

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/play` | `PlayRequest` | `PlaySession` |
| GET | `/api/play/:sid` | | `PlaySession` (poll about once a second until `state` is `ready` or `failed`) |
| POST | `/api/play/:sid/audio` | `{ index: number }` | `PlaySession` with a new `hls_url` (keep the position, reload the player) |
| POST | `/api/play/:sid/progress` | `{ position_secs: number, finished: boolean }` | `{ ok: true }` — every 10 s while playing, on pause, on leaving, and `finished: true` at the end |
| DELETE | `/api/play/:sid` | | `{ ok: true }` — leaving the player stops ffmpeg |

```ts
interface PlayRequest {
  video: VideoRef
  // A SourceView.id, or null for automatic: the last source used for this
  // title (Resume), else the same release family as the previous episode, else the best ranked.
  source_id: string | null
  // Where to start, in seconds. null = the saved resume point; 0 = Start over.
  start_secs: number | null
  caps: Caps
}

interface PlaySession {
  id: string
  state: "resolving" | "probing" | "ready" | "failed"
  status: string                   // "Getting the stream from Real-Debrid…", "Real-Debrid is downloading: 42 %"…
  progress: number | null          // 0..100 while Real-Debrid downloads an uncached source
  error: string | null             // when failed
  video: VideoRef; video_id: string
  title: { name: string; episode_title: string | null; episode_label: string | null; logo: string | null; background: string | null; poster: string | null }
  source: SourceView | null
  // Set when ready:
  hls_url: string | null           // "/hls/<sid>/<gen>/index.m3u8"
  duration_secs: number | null
  start_secs: number               // seek here after loading
  mode: "copy" | "transcode" | null
  audio_tracks: { index: number; language: string | null; title: string | null; codec: string; channels: number | null; default: boolean }[]
  audio_index: number | null       // the AudioTrack.index being played
  embedded_subtitles: { index: number; language: string | null; title: string | null }[]  // text tracks inside the file
  // The next episode, for the card in the last minute.
  next: { video: VideoRef; video_id: string; label: string; episode_title: string | null; thumbnail: string | null } | null
}
```

Errors: `failed` with `error` set. "Pick another source" goes back to the source list.

### Subtitles

| Method | Path | Response |
| --- | --- | --- |
| GET | `/api/subtitles?kind=…&video_id=…` | `{ subtitles: { id: string, lang: string, language_name: string, url: string }[] }` from OpenSubtitles, preferred languages first. `url` is a same-origin `/api/subtitles/file?…` link. |
| GET | `/api/subtitles/file?…` | `text/vtt` (converted from SRT on the server) |
| GET | `/api/play/:sid/subtitles/:index.vtt` | `text/vtt` of an embedded text track. It may take up to a minute on large files (the server reads the file once); show "Loading subtitles…". |

Add subtitles as `<track kind="subtitles">` (or `video.addTextTrack` + `VTTCue`), so iPhone's native fullscreen shows them too.

## Sync (TV only)

`POST /api/v1/sync` on the LAN listener, with `Authorization: Bearer <sync token>`. The web app never calls it. See `crates/joshflix-protocol` (`SyncRequest`, `SyncResponse`).
