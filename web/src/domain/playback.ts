import { Schema } from 'effect'

import { VideoRef } from './media'

/** What this browser can decode, measured once at startup. */
export const Caps = Schema.Struct({
  hevc: Schema.Boolean,
  hevcMain10: Schema.Boolean,
  nativeHls: Schema.Boolean,
  maxHeight: Schema.Number,
}).pipe(
  Schema.encodeKeys({
    hevcMain10: 'hevc_main10',
    nativeHls: 'native_hls',
    maxHeight: 'max_height',
  }),
)
export type Caps = typeof Caps.Type

export const WebPlayback = Schema.Literals(['copy', 'transcode'])
export type WebPlayback = typeof WebPlayback.Type

export const SourceView = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  maybeResolution: Schema.OptionFromNullOr(Schema.String),
  badges: Schema.Array(Schema.String),
  maybeSize: Schema.OptionFromNullOr(Schema.String),
  maybeSeeders: Schema.OptionFromNullOr(Schema.Number),
  maybeTracker: Schema.OptionFromNullOr(Schema.String),
  maybeGroup: Schema.OptionFromNullOr(Schema.String),
  languages: Schema.Array(Schema.String),
  isCached: Schema.Boolean,
  webPlayback: WebPlayback,
  isLastUsed: Schema.Boolean,
  maybeHiddenReason: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    maybeResolution: 'resolution',
    maybeSize: 'size',
    maybeSeeders: 'seeders',
    maybeTracker: 'tracker',
    maybeGroup: 'group',
    isCached: 'cached',
    webPlayback: 'web_playback',
    isLastUsed: 'last_used',
    maybeHiddenReason: 'hidden_reason',
  }),
)
export type SourceView = typeof SourceView.Type

export const SourceList = Schema.Struct({
  sources: Schema.Array(SourceView),
  hidden: Schema.Array(SourceView),
  notices: Schema.Array(Schema.String),
})
export type SourceList = typeof SourceList.Type

export const PlayRequest = Schema.Struct({
  video: VideoRef,
  maybeSourceId: Schema.OptionFromNullOr(Schema.String),
  maybeStartSecs: Schema.OptionFromNullOr(Schema.Number),
  caps: Caps,
}).pipe(
  Schema.encodeKeys({
    maybeSourceId: 'source_id',
    maybeStartSecs: 'start_secs',
  }),
)
export type PlayRequest = typeof PlayRequest.Type

export const SessionState = Schema.Literals([
  'resolving',
  'probing',
  'ready',
  'failed',
])
export type SessionState = typeof SessionState.Type

export const SessionTitle = Schema.Struct({
  name: Schema.String,
  maybeEpisodeTitle: Schema.OptionFromNullOr(Schema.String),
  maybeEpisodeLabel: Schema.OptionFromNullOr(Schema.String),
  maybeLogo: Schema.OptionFromNullOr(Schema.String),
  maybeBackground: Schema.OptionFromNullOr(Schema.String),
  maybePoster: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    maybeEpisodeTitle: 'episode_title',
    maybeEpisodeLabel: 'episode_label',
    maybeLogo: 'logo',
    maybeBackground: 'background',
    maybePoster: 'poster',
  }),
)
export type SessionTitle = typeof SessionTitle.Type

export const AudioTrack = Schema.Struct({
  index: Schema.Number,
  maybeLanguage: Schema.OptionFromNullOr(Schema.String),
  maybeTitle: Schema.OptionFromNullOr(Schema.String),
  codec: Schema.String,
  maybeChannels: Schema.OptionFromNullOr(Schema.Number),
  isDefault: Schema.Boolean,
}).pipe(
  Schema.encodeKeys({
    maybeLanguage: 'language',
    maybeTitle: 'title',
    maybeChannels: 'channels',
    isDefault: 'default',
  }),
)
export type AudioTrack = typeof AudioTrack.Type

export const EmbeddedSubtitle = Schema.Struct({
  index: Schema.Number,
  maybeLanguage: Schema.OptionFromNullOr(Schema.String),
  maybeTitle: Schema.OptionFromNullOr(Schema.String),
}).pipe(Schema.encodeKeys({ maybeLanguage: 'language', maybeTitle: 'title' }))
export type EmbeddedSubtitle = typeof EmbeddedSubtitle.Type

export const NextEpisode = Schema.Struct({
  video: VideoRef,
  videoId: Schema.String,
  label: Schema.String,
  maybeEpisodeTitle: Schema.OptionFromNullOr(Schema.String),
  maybeThumbnail: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    videoId: 'video_id',
    maybeEpisodeTitle: 'episode_title',
    maybeThumbnail: 'thumbnail',
  }),
)
export type NextEpisode = typeof NextEpisode.Type

export const PlaySession = Schema.Struct({
  id: Schema.String,
  state: SessionState,
  status: Schema.String,
  maybeProgress: Schema.OptionFromNullOr(Schema.Number),
  maybeError: Schema.OptionFromNullOr(Schema.String),
  video: VideoRef,
  videoId: Schema.String,
  title: SessionTitle,
  maybeSource: Schema.OptionFromNullOr(SourceView),
  maybeHlsUrl: Schema.OptionFromNullOr(Schema.String),
  maybeDurationSecs: Schema.OptionFromNullOr(Schema.Number),
  startSecs: Schema.Number,
  maybeMode: Schema.OptionFromNullOr(WebPlayback),
  audioTracks: Schema.Array(AudioTrack),
  maybeAudioIndex: Schema.OptionFromNullOr(Schema.Number),
  embeddedSubtitles: Schema.Array(EmbeddedSubtitle),
  maybeNext: Schema.OptionFromNullOr(NextEpisode),
}).pipe(
  Schema.encodeKeys({
    maybeProgress: 'progress',
    maybeError: 'error',
    videoId: 'video_id',
    maybeSource: 'source',
    maybeHlsUrl: 'hls_url',
    maybeDurationSecs: 'duration_secs',
    startSecs: 'start_secs',
    maybeMode: 'mode',
    audioTracks: 'audio_tracks',
    maybeAudioIndex: 'audio_index',
    embeddedSubtitles: 'embedded_subtitles',
    maybeNext: 'next',
  }),
)
export type PlaySession = typeof PlaySession.Type

export const AudioChoice = Schema.Struct({ index: Schema.Number })

export const ProgressReport = Schema.Struct({
  positionSecs: Schema.Number,
  isFinished: Schema.Boolean,
}).pipe(
  Schema.encodeKeys({ positionSecs: 'position_secs', isFinished: 'finished' }),
)
export type ProgressReport = typeof ProgressReport.Type

export const OnlineSubtitle = Schema.Struct({
  id: Schema.String,
  lang: Schema.String,
  languageName: Schema.String,
  url: Schema.String,
}).pipe(Schema.encodeKeys({ languageName: 'language_name' }))
export type OnlineSubtitle = typeof OnlineSubtitle.Type

export const OnlineSubtitleList = Schema.Struct({
  subtitles: Schema.Array(OnlineSubtitle),
})
