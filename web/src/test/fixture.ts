import { Schema } from 'effect'

import { Status, WebSettings } from '../domain/account'
import {
  HomeFeed,
  LibraryItem,
  MetaPreview,
  SearchResults,
  TitlePage,
} from '../domain/media'
import {
  Caps,
  OnlineSubtitle,
  PlaySession,
  SourceList,
} from '../domain/playback'

/** Test data written the way the server sends it (API.md), decoded through
 *  the same Schemas the app uses, so a fixture that drifts from the
 *  contract fails to decode. */

export const caps: Caps = Schema.decodeSync(Caps)({
  hevc: false,
  hevc_main10: false,
  native_hls: false,
  max_height: 2160,
})

export const configuredStatus: Status = Schema.decodeSync(Status)({
  configured: true,
  rd_username: 'josh',
  rd_premium_until: '2027-04-01T00:00:00Z',
  rd_premium_days: 115,
  version: '0.2.0',
})

export const unconfiguredStatus: Status = Schema.decodeSync(Status)({
  configured: false,
  rd_username: null,
  rd_premium_until: null,
  rd_premium_days: null,
  version: '0.2.0',
})

export const settings = (
  overrides: Partial<typeof WebSettings.Encoded> = {},
): WebSettings =>
  Schema.decodeSync(WebSettings)({
    subtitles_enabled: false,
    subtitle_languages: ['eng'],
    audio_language: null,
    autoplay_next: true,
    ...overrides,
  })

export const preview = (
  id: string,
  name: string,
  kind: 'movie' | 'series' = 'movie',
): MetaPreview =>
  Schema.decodeSync(MetaPreview)({
    id,
    kind,
    name,
    poster: `https://img.example/${id}.jpg`,
    background: null,
    logo: null,
    description: `About ${name}.`,
    release_info: '2024',
    imdb_rating: '7.5',
    genres: ['Drama'],
    runtime: null,
  })

export const libraryItem = (
  id: string,
  name: string,
  kind: 'movie' | 'series' = 'movie',
): LibraryItem =>
  Schema.decodeSync(LibraryItem)({
    id,
    kind,
    name,
    poster: null,
    background: null,
    logo: null,
    release_info: '2024',
    added_at: 1_700_000_000,
  })

export const homeFeed: HomeFeed = Schema.decodeSync(HomeFeed)({
  continue_watching: [
    {
      video: { kind: 'series', meta_id: 'tt9000001', season: 1, episode: 3 },
      video_id: 'tt9000001:1:3',
      name: 'Harbor Lights',
      episode_title: 'The Tide',
      poster: null,
      background: null,
      thumbnail: null,
      logo: null,
      position_secs: 600,
      duration_secs: 2400,
      up_next: false,
    },
  ],
  my_list: [
    {
      id: 'tt8000002',
      kind: 'movie',
      name: 'Glass River',
      poster: null,
      background: null,
      logo: null,
      release_info: '2023',
      added_at: 1_700_000_000,
    },
  ],
  rows: [
    {
      title: 'Popular movies',
      kind: 'movie',
      catalog: 'top',
      genre: null,
      items: [
        {
          id: 'tt8000001',
          kind: 'movie',
          name: 'Night Train',
          poster: null,
          background: null,
          logo: null,
          description: null,
          release_info: '2024',
          imdb_rating: null,
          genres: [],
          runtime: null,
        },
      ],
    },
  ],
})

export const searchResults: SearchResults = Schema.decodeSync(SearchResults)({
  movies: [
    {
      id: 'tt8000003',
      kind: 'movie',
      name: 'Harvest Moon',
      poster: null,
      background: null,
      logo: null,
      description: null,
      release_info: '2021',
      imdb_rating: null,
      genres: [],
      runtime: null,
    },
  ],
  series: [],
})

const episode = (season: number, number: number, released: string | null) => ({
  id: `tt9000001:${season}:${number}`,
  season,
  episode: number,
  title: `Episode ${number}`,
  overview: null,
  thumbnail: null,
  released,
})

export const seriesPage = (
  overrides: Partial<typeof TitlePage.Encoded> = {},
): TitlePage =>
  Schema.decodeSync(TitlePage)({
    meta: {
      preview: {
        id: 'tt9000001',
        kind: 'series',
        name: 'Harbor Lights',
        poster: null,
        background: null,
        logo: null,
        description: 'A town by the sea.',
        release_info: '2022–',
        imdb_rating: '8.1',
        genres: ['Drama'],
        runtime: null,
      },
      cast: ['Ana Ruiz'],
      director: [],
      status: 'Continuing',
      trailers: [],
      episodes: [
        episode(1, 1, '2022-01-01T00:00:00.000Z'),
        episode(1, 2, '2022-01-08T00:00:00.000Z'),
        episode(1, 3, '2022-01-15T00:00:00.000Z'),
        episode(2, 1, '2023-01-01T00:00:00.000Z'),
        episode(2, 2, '2099-01-01T00:00:00.000Z'),
      ],
    },
    in_library: false,
    watch: {
      'tt9000001:1:1': {
        video_id: 'tt9000001:1:1',
        position_secs: 2400,
        duration_secs: 2400,
        watched: true,
        in_progress: false,
        up_next: false,
      },
      'tt9000001:1:3': {
        video_id: 'tt9000001:1:3',
        position_secs: 600,
        duration_secs: 2400,
        watched: false,
        in_progress: true,
        up_next: false,
      },
    },
    play: {
      video: { kind: 'series', meta_id: 'tt9000001', season: 1, episode: 3 },
      video_id: 'tt9000001:1:3',
      label: 'Resume S1 E3',
      resume_secs: 600,
      episode_title: 'Episode 3',
    },
    ...overrides,
  })

export const movieSources: SourceList = Schema.decodeSync(SourceList)({
  sources: [
    {
      id: 'src-1',
      title: 'Glass.River.2023.1080p.WEB-DL',
      resolution: '1080p',
      badges: ['WEB-DL'],
      size: '4.2 GB',
      seeders: 120,
      tracker: 'ExampleTracker',
      group: null,
      languages: ['English'],
      cached: true,
      web_playback: 'copy',
      last_used: true,
      hidden_reason: null,
    },
  ],
  hidden: [
    {
      id: 'src-2',
      title: 'Glass.River.2023.2160p.REMUX',
      resolution: '4K',
      badges: ['REMUX', 'DV'],
      size: '60 GB',
      seeders: 4,
      tracker: null,
      group: null,
      languages: [],
      cached: false,
      web_playback: 'transcode',
      last_used: false,
      hidden_reason: 'Dolby Vision without an HDR10 layer',
    },
  ],
  notices: [],
})

export const onlineSubtitle: OnlineSubtitle = Schema.decodeSync(OnlineSubtitle)(
  {
    id: 'os-1',
    lang: 'en',
    language_name: 'English',
    url: '/api/subtitles/file?id=os-1',
  },
)

export const session = (
  overrides: Partial<typeof PlaySession.Encoded> = {},
): PlaySession =>
  Schema.decodeSync(PlaySession)({
    id: 'session-1',
    state: 'ready',
    status: 'Ready',
    progress: null,
    error: null,
    video: { kind: 'series', meta_id: 'tt9000001', season: 1, episode: 3 },
    video_id: 'tt9000001:1:3',
    title: {
      name: 'Harbor Lights',
      episode_title: 'The Tide',
      episode_label: 'S1 E3',
      logo: null,
      background: null,
      poster: null,
    },
    source: null,
    hls_url: '/hls/session-1/a0/index.m3u8',
    duration_secs: 2400,
    start_secs: 600,
    mode: 'copy',
    audio_tracks: [
      {
        index: 1,
        language: 'eng',
        title: null,
        codec: 'aac',
        channels: 2,
        default: true,
      },
      {
        index: 2,
        language: 'fre',
        title: null,
        codec: 'aac',
        channels: 2,
        default: false,
      },
    ],
    audio_index: 1,
    embedded_subtitles: [{ index: 3, language: 'eng', title: 'English' }],
    next: {
      video: { kind: 'series', meta_id: 'tt9000001', season: 1, episode: 4 },
      video_id: 'tt9000001:1:4',
      label: 'S1 E4',
      episode_title: 'Low Water',
      thumbnail: null,
    },
    ...overrides,
  })
