import { Effect, Option, Schema } from 'effect'

import * as Api from './api'
import {
  SettingsChange,
  SetupRequest,
  Status,
  WebSettings,
} from './domain/account'
import {
  Acknowledgement,
  Catalog,
  CatalogPage,
  GenreList,
  HomeFeed,
  LibraryEntry,
  LibraryList,
  MediaKind,
  RecentSearches,
  SearchResults,
  TitlePage,
  VideoRef,
} from './domain/media'
import {
  AudioChoice,
  Caps,
  OnlineSubtitleList,
  PlayRequest,
  PlaySession,
  ProgressReport,
  SourceList,
} from './domain/playback'

/** Every server endpoint the app calls, with its path and Schemas. */

// SETUP AND STATUS

export const fetchStatus = Api.get('/api/status', Status)

export const saveApiKey = (rdApiKey: string) =>
  Api.sendJson(
    'POST',
    '/api/setup',
    { schema: SetupRequest, value: { rdApiKey } },
    Status,
  )

export const removeApiKey = Api.send('DELETE', '/api/setup', Status)

export const fetchSettings = Api.get('/api/settings', WebSettings)

export const changeSettings = (change: SettingsChange) =>
  Api.sendJson(
    'PATCH',
    '/api/settings',
    { schema: SettingsChange, value: change },
    WebSettings,
  )

// BROWSE

export const fetchHome = Api.get('/api/home', HomeFeed)

/** The Movies or Shows page's feed: that kind only, with more genre rows. */
export const fetchKindHome = (kind: MediaKind) =>
  Api.get('/api/home', HomeFeed, { kind })

export const CATALOG_PAGE_SIZE = 100

export const fetchCatalog = (
  kind: MediaKind,
  catalog: Catalog,
  maybeGenre: Option.Option<string>,
  skip: number,
) =>
  Api.get('/api/catalog', CatalogPage, {
    kind,
    catalog,
    skip: skip.toString(),
    ...Option.match(maybeGenre, {
      onNone: () => ({}),
      onSome: genre => ({ genre }),
    }),
  }).pipe(Effect.map(page => page.items))

export const fetchGenres = Api.get('/api/genres', GenreList).pipe(
  Effect.map(list => list.genres),
)

export const searchTitles = (query: string) =>
  Api.get('/api/search', SearchResults, { q: query })

export const fetchRecentSearches = Api.get(
  '/api/recent-searches',
  RecentSearches,
).pipe(Effect.map(recent => recent.queries))

const SearchQuery = Schema.Struct({ query: Schema.String })

export const recordSearch = (query: string) =>
  Api.sendJson(
    'POST',
    '/api/recent-searches',
    { schema: SearchQuery, value: { query } },
    RecentSearches,
  ).pipe(Effect.map(recent => recent.queries))

export const clearRecentSearches = Api.send(
  'DELETE',
  '/api/recent-searches',
  RecentSearches,
).pipe(Effect.map(recent => recent.queries))

export const fetchTitle = (kind: MediaKind, id: string) =>
  Api.get(`/api/meta/${kind}/${Api.segment(id)}`, TitlePage)

// LIBRARY AND WATCH STATE

export const fetchLibrary = Api.get('/api/library', LibraryList).pipe(
  Effect.map(list => list.items),
)

export const addToLibrary = (id: string, entry: LibraryEntry) =>
  Api.sendJson(
    'PUT',
    `/api/library/${Api.segment(id)}`,
    { schema: LibraryEntry, value: entry },
    LibraryList,
  ).pipe(Effect.map(list => list.items))

export const removeFromLibrary = (id: string) =>
  Api.send('DELETE', `/api/library/${Api.segment(id)}`, LibraryList).pipe(
    Effect.map(list => list.items),
  )

const WatchedRequest = Schema.Struct({
  video: VideoRef,
  isEarlierIncluded: Schema.Boolean,
}).pipe(Schema.encodeKeys({ isEarlierIncluded: 'earlier' }))

const UnwatchedRequest = Schema.Struct({ video: VideoRef })

export const markWatched = (video: VideoRef, isEarlierIncluded: boolean) =>
  Api.sendJson(
    'POST',
    '/api/watched',
    { schema: WatchedRequest, value: { video, isEarlierIncluded } },
    Acknowledgement,
  )

export const markUnwatched = (video: VideoRef) =>
  Api.sendJson(
    'DELETE',
    '/api/watched',
    { schema: UnwatchedRequest, value: { video } },
    Acknowledgement,
  )

const HideRequest = Schema.Struct({ metaId: Schema.String }).pipe(
  Schema.encodeKeys({ metaId: 'meta_id' }),
)

export const hideFromContinueWatching = (metaId: string) =>
  Api.sendJson(
    'POST',
    '/api/continue/hide',
    { schema: HideRequest, value: { metaId } },
    Acknowledgement,
  )

// SOURCES AND PLAYBACK

const flag = (isOn: boolean): string => (isOn ? '1' : '0')

export const fetchSources = (kind: MediaKind, videoId: string, caps: Caps) =>
  Api.get('/api/sources', SourceList, {
    kind,
    video_id: videoId,
    hevc: flag(caps.hevc),
    hevc_main10: flag(caps.hevcMain10),
    max_height: caps.maxHeight.toString(),
  })

export const startPlayback = (request: PlayRequest) =>
  Api.sendJson(
    'POST',
    '/api/play',
    { schema: PlayRequest, value: request },
    PlaySession,
  )

export const fetchSession = (sessionId: string) =>
  Api.get(`/api/play/${Api.segment(sessionId)}`, PlaySession)

export const switchAudio = (sessionId: string, index: number) =>
  Api.sendJson(
    'POST',
    `/api/play/${Api.segment(sessionId)}/audio`,
    { schema: AudioChoice, value: { index } },
    PlaySession,
  )

export const reportProgress = (sessionId: string, report: ProgressReport) =>
  Api.sendJson(
    'POST',
    progressPath(sessionId),
    { schema: ProgressReport, value: report },
    Acknowledgement,
  )

export const progressPath = (sessionId: string): string =>
  `/api/play/${Api.segment(sessionId)}/progress`

export const sessionPath = (sessionId: string): string =>
  `/api/play/${Api.segment(sessionId)}`

export const fetchOnlineSubtitles = (kind: MediaKind, videoId: string) =>
  Api.get('/api/subtitles', OnlineSubtitleList, {
    kind,
    video_id: videoId,
  }).pipe(Effect.map(list => list.subtitles))

export const embeddedSubtitleUrl = (sessionId: string, index: number): string =>
  `/api/play/${Api.segment(sessionId)}/subtitles/${index}.vtt`

/** Encodes a progress report for `sendBeacon` and keepalive requests, which
 *  run outside the HTTP client. */
export const encodeProgressReport = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(ProgressReport)),
)
