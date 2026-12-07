import { Effect, Option, Queue, Schema, Stream } from 'effect'
import { Mount } from 'foldkit'
import { defineMessageUnion } from 'foldkit/message'

import { encodeProgressReport, progressPath, sessionPath } from '../endpoint'

/** The `<video>` element's side of the player: attaching the HLS stream
 *  (hls.js, or the browser's own HLS on iPhone), its events as Messages, the
 *  page-hide beacon and the Media Session. */

export const VIDEO_ID = 'player-video'
export const PLAYER_ID = 'player'

// MESSAGE

export const VideoMessage = defineMessageUnion({
  LoadedVideo: { durationSecs: Schema.Number },
  UpdatedTime: { positionSecs: Schema.Number, durationSecs: Schema.Number },
  StartedPlaying: {},
  PausedVideo: {},
  WaitedForData: {},
  EndedVideo: {},
  FailedVideo: { error: Schema.String },
  BlockedAutoplay: {},
  ChangedMuted: { isMuted: Schema.Boolean },
  ChangedPictureInPicture: { isActive: Schema.Boolean },
  ChangedNativeFullscreen: { isFullscreen: Schema.Boolean },
})
export type VideoMessage = typeof VideoMessage.Type

// HLS

type HlsModule = typeof import('hls.js/light')

/** hls.js where the browser has Media Source Extensions; the browser's own
 *  HLS otherwise (iPhone). iPhone Safari has only ManagedMediaSource, and
 *  its own HLS keeps AirPlay and native fullscreen working. */
const loadHls: Effect.Effect<Option.Option<HlsModule['default']>> =
  Effect.suspend(() =>
    typeof window.MediaSource === 'undefined'
      ? Effect.succeed(Option.none())
      : Effect.tryPromise(() => import('hls.js/light')).pipe(
          Effect.map(module =>
            module.default.isSupported()
              ? Option.some(module.default)
              : Option.none(),
          ),
          Effect.orElseSucceed(() => Option.none()),
        ),
  )

const finiteOr = (value: number, fallback: number): number =>
  Number.isFinite(value) ? value : fallback

type MediaInfo = Readonly<{
  title: string
  artist: string
  maybeArtwork: Option.Option<string>
}>

const setUpMediaSession = (
  video: HTMLVideoElement,
  info: MediaInfo,
): (() => void) => {
  if (!('mediaSession' in navigator)) {
    return () => {}
  }
  const session = navigator.mediaSession
  session.metadata = new MediaMetadata({
    title: info.title,
    artist: info.artist,
    artwork: Option.match(info.maybeArtwork, {
      onNone: () => [],
      onSome: src => [{ src }],
    }),
  })

  const handlers: ReadonlyArray<
    readonly [MediaSessionAction, MediaSessionActionHandler]
  > = [
    ['play', () => void video.play().catch(() => {})],
    ['pause', () => video.pause()],
    [
      'seekbackward',
      details => {
        video.currentTime = Math.max(
          0,
          video.currentTime - (details.seekOffset ?? 10),
        )
      },
    ],
    [
      'seekforward',
      details => {
        video.currentTime = video.currentTime + (details.seekOffset ?? 10)
      },
    ],
    [
      'seekto',
      details => {
        if (details.seekTime !== undefined) {
          video.currentTime = details.seekTime
        }
      },
    ],
  ]

  const setHandler = (
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ) => {
    try {
      session.setActionHandler(action, handler)
    } catch {
      // The browser doesn't support this action.
    }
  }

  handlers.forEach(([action, handler]) => setHandler(action, handler))

  return () => {
    handlers.forEach(([action]) => setHandler(action, null))
    session.metadata = null
  }
}

type Attachment = Readonly<{ detach: () => void }>

const attach = (
  video: HTMLVideoElement,
  maybeHls: Option.Option<HlsModule['default']>,
  config: Readonly<{
    sessionId: string
    hlsUrl: string
    startSecs: number
    fallbackDurationSecs: number
    media: MediaInfo
  }>,
  emit: (message: VideoMessage) => void,
): Attachment => {
  const fallbackDuration = config.fallbackDurationSecs

  const tryPlay = () =>
    video.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        emit(VideoMessage.BlockedAutoplay())
      }
    })

  const listeners: ReadonlyArray<readonly [string, () => void]> = [
    [
      'loadedmetadata',
      () =>
        emit(
          VideoMessage.LoadedVideo({
            durationSecs: finiteOr(video.duration, fallbackDuration),
          }),
        ),
    ],
    [
      'timeupdate',
      () =>
        emit(
          VideoMessage.UpdatedTime({
            positionSecs: video.currentTime,
            durationSecs: finiteOr(video.duration, fallbackDuration),
          }),
        ),
    ],
    ['playing', () => emit(VideoMessage.StartedPlaying())],
    ['pause', () => emit(VideoMessage.PausedVideo())],
    ['waiting', () => emit(VideoMessage.WaitedForData())],
    ['ended', () => emit(VideoMessage.EndedVideo())],
    [
      'volumechange',
      () => emit(VideoMessage.ChangedMuted({ isMuted: video.muted })),
    ],
    [
      'enterpictureinpicture',
      () => emit(VideoMessage.ChangedPictureInPicture({ isActive: true })),
    ],
    [
      'leavepictureinpicture',
      () => emit(VideoMessage.ChangedPictureInPicture({ isActive: false })),
    ],
    [
      'webkitbeginfullscreen',
      () => emit(VideoMessage.ChangedNativeFullscreen({ isFullscreen: true })),
    ],
    [
      'webkitendfullscreen',
      () => emit(VideoMessage.ChangedNativeFullscreen({ isFullscreen: false })),
    ],
  ]
  listeners.forEach(([type, listener]) =>
    video.addEventListener(type, listener),
  )

  const onVideoError = () => {
    if (Option.isNone(maybeHls)) {
      emit(
        VideoMessage.FailedVideo({
          error: video.error?.message || 'The video stopped loading.',
        }),
      )
    }
  }
  video.addEventListener('error', onVideoError)

  const onPageHide = (event: PageTransitionEvent) => {
    navigator.sendBeacon(
      progressPath(config.sessionId),
      new Blob(
        [
          encodeProgressReport({
            positionSecs: video.currentTime,
            isFinished: false,
          }),
        ],
        { type: 'application/json' },
      ),
    )
    // Leaving for good (not into the back-forward cache) stops ffmpeg.
    if (!event.persisted) {
      void fetch(sessionPath(config.sessionId), {
        method: 'DELETE',
        keepalive: true,
      }).catch(() => {})
    }
  }
  window.addEventListener('pagehide', onPageHide)

  const detachMediaSession = setUpMediaSession(video, config.media)

  const detachSource = Option.match(maybeHls, {
    onNone: () => {
      if (video.canPlayType('application/vnd.apple.mpegurl') === '') {
        emit(
          VideoMessage.FailedVideo({
            error: "This browser can't play HLS video.",
          }),
        )
        return () => {}
      }
      const seekToStart = () => {
        if (config.startSecs > 0) {
          video.currentTime = config.startSecs
        }
      }
      video.addEventListener('loadedmetadata', seekToStart, { once: true })
      video.src = config.hlsUrl
      void tryPlay()
      return () => {
        video.removeEventListener('loadedmetadata', seekToStart)
        video.removeAttribute('src')
        video.load()
      }
    },
    onSome: Hls => {
      const hls = new Hls({
        startPosition: config.startSecs,
        enableWebVTT: false,
        enableCEA708Captions: false,
        maxBufferLength: 60,
      })
      let hasRecoveredMedia = false
      let networkRetries = 0
      hls.on(Hls.Events.MANIFEST_PARSED, () => void tryPlay())
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) {
          return
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hasRecoveredMedia) {
          hasRecoveredMedia = true
          hls.recoverMediaError()
          return
        }
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3) {
          networkRetries += 1
          hls.startLoad()
          return
        }
        emit(
          VideoMessage.FailedVideo({
            error: `The stream stopped (${data.details}).`,
          }),
        )
      })
      hls.loadSource(config.hlsUrl)
      hls.attachMedia(video)
      return () => hls.destroy()
    },
  })

  return {
    detach: () => {
      listeners.forEach(([type, listener]) =>
        video.removeEventListener(type, listener),
      )
      video.removeEventListener('error', onVideoError)
      window.removeEventListener('pagehide', onPageHide)
      detachMediaSession()
      detachSource()
    },
  }
}

/** Attaches the stream to the `<video>` it is mounted on, for as long as the
 *  element lives. The element is keyed by the HLS URL, so a new URL (another
 *  audio track) mounts a fresh element. */
export const AttachStream = Mount.defineStream('AttachStream', {
  args: {
    sessionId: Schema.String,
    hlsUrl: Schema.String,
    startSecs: Schema.Number,
    fallbackDurationSecs: Schema.Number,
    mediaTitle: Schema.String,
    mediaArtist: Schema.String,
    maybeArtwork: Schema.Option(Schema.String),
  },
  messages: [
    VideoMessage.LoadedVideo,
    VideoMessage.UpdatedTime,
    VideoMessage.StartedPlaying,
    VideoMessage.PausedVideo,
    VideoMessage.WaitedForData,
    VideoMessage.EndedVideo,
    VideoMessage.FailedVideo,
    VideoMessage.BlockedAutoplay,
    VideoMessage.ChangedMuted,
    VideoMessage.ChangedPictureInPicture,
    VideoMessage.ChangedNativeFullscreen,
  ],
  execute: ({ element, mediaTitle, mediaArtist, maybeArtwork, ...config }) =>
    element instanceof HTMLVideoElement
      ? Stream.callback<VideoMessage>(queue =>
          Effect.gen(function* () {
            const maybeHls = yield* loadHls
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                attach(
                  element,
                  maybeHls,
                  {
                    ...config,
                    media: {
                      title: mediaTitle,
                      artist: mediaArtist,
                      maybeArtwork,
                    },
                  },
                  message => Queue.offerUnsafe(queue, message),
                ),
              ),
              attachment => Effect.sync(() => attachment.detach()),
            )
            return yield* Effect.never
          }),
        )
      : Stream.empty,
})

// SUBTITLE TRACKS

export const TrackMessage = defineMessageUnion({
  LoadedTrack: {},
  FailedTrack: {},
})
export type TrackMessage = typeof TrackMessage.Type

const TRACK_LOADED = 2
const TRACK_ERROR = 3

/** Room the control bar takes at the bottom of the player, in CSS pixels. */
const CONTROLS_CLEARANCE_PX = 120

/** Where cues sit, as a percentage of the video's height: their bottom edge
 *  clears the control bar. Line-based positions don't, because a line is
 *  much shorter on a phone than the bar is. */
const cueLinePercent = (video: HTMLVideoElement): number =>
  video.clientHeight > 0
    ? Math.round(
        Math.min(
          90,
          Math.max(
            50,
            100 - (CONTROLS_CLEARANCE_PX / video.clientHeight) * 100,
          ),
        ),
      )
    : 85

/** Moves every cue above the control bar. Chrome keeps drawing a cue that
 *  was already on screen where it was, so the track is hidden and shown
 *  again to redraw it. */
const placeCues = (track: TextTrack, video: HTMLVideoElement) => {
  const line = cueLinePercent(video)
  const moved = globalThis.Array.from(track.cues ?? []).filter(
    (cue): cue is VTTCue =>
      cue instanceof VTTCue && (cue.snapToLines || cue.line !== line),
  )
  moved.forEach(cue => {
    cue.snapToLines = false
    cue.line = line
    cue.lineAlign = 'end'
  })
  if (moved.length > 0 && track.mode === 'showing') {
    track.mode = 'hidden'
    track.mode = 'showing'
  }
}

/** Shows the track, hides the video's other text tracks (`default` alone is
 *  honored only for the first track), reports when its file loaded or
 *  failed, and keeps its cues above the controls as the window resizes.
 *  Reading `readyState` covers a file that loaded before the listeners were
 *  attached. Returns the cleanup. */
const showTrack = (
  element: HTMLTrackElement,
  video: HTMLVideoElement,
  emit: (message: TrackMessage) => void,
): (() => void) => {
  globalThis.Array.from(video.textTracks).forEach(track => {
    if (track !== element.track) {
      track.mode = 'disabled'
    }
  })
  element.track.mode = 'showing'

  const place = () => {
    if (element.readyState === TRACK_LOADED) {
      placeCues(element.track, video)
    }
  }
  const onLoad = () => {
    place()
    emit(TrackMessage.LoadedTrack())
  }
  const onError = () => emit(TrackMessage.FailedTrack())

  if (element.readyState === TRACK_LOADED) {
    onLoad()
  } else if (element.readyState === TRACK_ERROR) {
    onError()
  } else {
    element.addEventListener('load', onLoad, { once: true })
    element.addEventListener('error', onError, { once: true })
  }
  window.addEventListener('resize', place)

  return () => {
    element.removeEventListener('load', onLoad)
    element.removeEventListener('error', onError)
    window.removeEventListener('resize', place)
  }
}

export const ShowTrack = Mount.defineStream('ShowTrack', {
  messages: [TrackMessage.LoadedTrack, TrackMessage.FailedTrack],
  execute: ({ element }) => {
    const video = element.parentElement
    return element instanceof HTMLTrackElement &&
      video instanceof HTMLVideoElement
      ? Stream.callback<TrackMessage>(queue =>
          Effect.acquireRelease(
            Effect.sync(() =>
              showTrack(element, video, message =>
                Queue.offerUnsafe(queue, message),
              ),
            ),
            cleanup => Effect.sync(cleanup),
          ).pipe(Effect.andThen(Effect.never)),
        )
      : Stream.make(TrackMessage.FailedTrack())
  },
})

// IMPERATIVE CONTROLS

const findVideo: Effect.Effect<Option.Option<HTMLVideoElement>> = Effect.sync(
  () => {
    const element = document.getElementById(VIDEO_ID)
    return element instanceof HTMLVideoElement
      ? Option.some(element)
      : Option.none()
  },
)

/** Runs `f` on the player's `<video>`, if it is on the page. */
export const withVideo = (
  f: (video: HTMLVideoElement) => Effect.Effect<void>,
): Effect.Effect<void> =>
  findVideo.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: f,
      }),
    ),
  )

export const playVideo = withVideo(video =>
  Effect.tryPromise(() => video.play()).pipe(Effect.ignore),
)

export const pauseVideo = withVideo(video => Effect.sync(() => video.pause()))

export const seekVideo = (positionSecs: number) =>
  withVideo(video =>
    Effect.sync(() => {
      video.currentTime = Math.max(0, positionSecs)
    }),
  )

export const setVideoMuted = (isMuted: boolean) =>
  withVideo(video =>
    Effect.sync(() => {
      video.muted = isMuted
    }),
  )

type WebkitVideo = HTMLVideoElement & { webkitEnterFullscreen: () => void }

const hasWebkitFullscreen = (video: HTMLVideoElement): video is WebkitVideo =>
  'webkitEnterFullscreen' in video &&
  typeof video.webkitEnterFullscreen === 'function'

/** Full screen for the whole player, so the custom controls stay; the
 *  video's own full screen on iPhone, which has no Fullscreen API. */
export const toggleFullscreen: Effect.Effect<void> = Effect.suspend(() => {
  if (document.fullscreenElement !== null) {
    return Effect.tryPromise(() => document.exitFullscreen()).pipe(
      Effect.ignore,
    )
  }
  const player = document.getElementById(PLAYER_ID)
  if (player !== null && document.fullscreenEnabled) {
    return Effect.tryPromise(() => player.requestFullscreen()).pipe(
      Effect.ignore,
    )
  }
  return withVideo(video =>
    Effect.sync(() => {
      if (hasWebkitFullscreen(video)) {
        video.webkitEnterFullscreen()
      }
    }),
  )
})

export const togglePictureInPicture: Effect.Effect<void> = Effect.suspend(() =>
  document.pictureInPictureElement !== null
    ? Effect.tryPromise(() => document.exitPictureInPicture()).pipe(
        Effect.ignore,
      )
    : withVideo(video =>
        Effect.tryPromise(() => video.requestPictureInPicture()).pipe(
          Effect.ignore,
        ),
      ),
)

/** Leaving the player: save the position and stop the server's ffmpeg. Uses
 *  keepalive requests so they finish even when the page is closing. */
export const closeSession = (
  sessionId: string,
  maybePositionSecs: Option.Option<number>,
): Effect.Effect<void> =>
  Effect.tryPromise(async () => {
    if (Option.isSome(maybePositionSecs)) {
      await fetch(progressPath(sessionId), {
        method: 'POST',
        keepalive: true,
        headers: { 'content-type': 'application/json' },
        body: encodeProgressReport({
          positionSecs: maybePositionSecs.value,
          isFinished: false,
        }),
      })
    }
    await fetch(sessionPath(sessionId), {
      method: 'DELETE',
      keepalive: true,
    })
  }).pipe(Effect.ignore)
