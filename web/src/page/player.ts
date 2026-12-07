import clsx from 'clsx'
import {
  Array,
  Duration,
  Effect,
  Option,
  Result,
  Schema,
  Stream,
  pipe,
} from 'effect'
import {
  AsyncData,
  Command,
  Dom,
  Mount,
  Submodel,
  Subscription,
  type Update,
} from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { back, pushUrl } from 'foldkit/navigation'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { WebSettings, languageName } from '../domain/account'
import { MediaKind, metaIdOfVideoId, videoRefFromId } from '../domain/media'
import {
  AudioTrack,
  Caps,
  EmbeddedSubtitle,
  NextEpisode,
  OnlineSubtitle,
  PlaySession,
} from '../domain/playback'
import { formatClock, formatRemaining } from '../domain/time'
import {
  embeddedSubtitleUrl,
  fetchOnlineSubtitles,
  fetchSession,
  fetchSettings,
  reportProgress,
  startPlayback,
  switchAudio,
} from '../endpoint'
import { type WatchRoute, titleRouter, watchRouter } from '../route'
import { spinnerView } from '../view/feedback'
import * as Icon from '../view/icon'
import {
  AttachStream,
  PLAYER_ID,
  ShowTrack,
  TrackMessage,
  VIDEO_ID,
  VideoMessage,
  closeSession,
  pauseVideo,
  playVideo,
  seekVideo,
  setVideoMuted,
  toggleFullscreen,
  togglePictureInPicture,
} from './playerVideo'

/** The full-screen player: starts a session, polls it while the server
 *  prepares the stream, then plays the HLS stream with custom controls. */

const POLL_INTERVAL = Duration.seconds(1)
const PROGRESS_INTERVAL = Duration.seconds(10)
const CONTROLS_DELAY = Duration.seconds(3)
const SKIP_SECS = 10
const NEXT_CARD_SECS = 60

// MODEL

export const Phase = defineTaggedUnion({
  Starting: {},
  Preparing: { session: PlaySession },
  Playing: { session: PlaySession },
  Failed: { error: Schema.String, maybeSession: Schema.Option(PlaySession) },
})
export type Phase = typeof Phase.Type

export const Stream_ = Schema.Struct({
  hlsUrl: Schema.String,
  startSecs: Schema.Number,
})

export const SubtitleChoice = defineTaggedUnion({
  Off: {},
  Online: { subtitle: OnlineSubtitle },
  Embedded: { track: EmbeddedSubtitle },
})
export type SubtitleChoice = typeof SubtitleChoice.Type

export const SubtitleStatus = Schema.Literals([
  'Idle',
  'Loading',
  'Shown',
  'Failed',
])
export type SubtitleStatus = typeof SubtitleStatus.Type

export const Menu = Schema.Literals(['None', 'Audio', 'Subtitles'])
export type Menu = typeof Menu.Type

export const Shortcut = Schema.Literals([
  'PlayPause',
  'Back',
  'Forward',
  'Fullscreen',
  'Mute',
  'Escape',
])
export type Shortcut = typeof Shortcut.Type

export const OnlineSubtitlesAsyncData = AsyncData.Schema(
  Schema.Array(OnlineSubtitle),
  Schema.String,
)

export const Model = Schema.Struct({
  caps: Caps,
  kind: MediaKind,
  videoId: Schema.String,
  maybeSourceId: Schema.Option(Schema.String),
  maybeStartSecs: Schema.Option(Schema.Number),
  generation: Schema.Number,
  phase: Phase,
  maybeStream: Schema.Option(Stream_),
  maybeSettings: Schema.Option(WebSettings),
  positionSecs: Schema.Number,
  durationSecs: Schema.Number,
  maybeScrubSecs: Schema.Option(Schema.Number),
  isPaused: Schema.Boolean,
  isBuffering: Schema.Boolean,
  isMuted: Schema.Boolean,
  isFullscreen: Schema.Boolean,
  isPictureInPicture: Schema.Boolean,
  isAutoplayBlocked: Schema.Boolean,
  hasEnded: Schema.Boolean,
  areControlsVisible: Schema.Boolean,
  isHideDelayPending: Schema.Boolean,
  isPointerActive: Schema.Boolean,
  menu: Menu,
  subtitleChoice: SubtitleChoice,
  subtitleStatus: SubtitleStatus,
  hasChosenSubtitle: Schema.Boolean,
  onlineSubtitles: OnlineSubtitlesAsyncData.schema,
  isSwitchingAudio: Schema.Boolean,
  maybeAudioError: Schema.Option(Schema.String),
  isNextDismissed: Schema.Boolean,
  lastReportedSecs: Schema.Number,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededStartPlayback: { generation: Schema.Number, session: PlaySession },
  FailedStartPlayback: { generation: Schema.Number, error: Schema.String },
  SucceededPollSession: { generation: Schema.Number, session: PlaySession },
  FailedPollSession: { generation: Schema.Number, error: Schema.String },
  SucceededFetchSettings: { settings: WebSettings },
  FailedFetchSettings: { error: Schema.String },
  SucceededFetchOnlineSubtitles: {
    videoId: Schema.String,
    subtitles: Schema.Array(OnlineSubtitle),
  },
  FailedFetchOnlineSubtitles: { videoId: Schema.String, error: Schema.String },
  ClickedRetry: {},
  ClickedBack: {},
  ReceivedVideoEvent: { event: VideoMessage },
  ChangedFullscreen: { isFullscreen: Schema.Boolean },
  TappedSurface: { pointerType: Schema.String },
  MovedPointer: {},
  ClickedPlayPause: {},
  ClickedSkip: { secs: Schema.Number },
  InputScrub: { value: Schema.String },
  ChangedScrub: { value: Schema.String },
  ClickedMute: {},
  ClickedFullscreen: {},
  ClickedPictureInPicture: {},
  PressedShortcut: { shortcut: Shortcut },
  CompletedControlsDelay: { generation: Schema.Number },
  ClickedMenu: { menu: Menu },
  ClickedAudioTrack: { index: Schema.Number },
  SucceededSwitchAudio: { generation: Schema.Number, session: PlaySession },
  FailedSwitchAudio: { generation: Schema.Number, error: Schema.String },
  ClickedSubtitle: { choice: SubtitleChoice },
  LoadedSubtitleTrack: {},
  FailedSubtitleTrack: {},
  TickedProgress: {},
  CompletedReportProgress: {},
  ClickedDismissNext: {},
  CompletedVideoAction: {},
  CompletedNavigation: {},
})
export type Message = typeof Message.Type

// INIT

export const init = (caps: Caps): Model => ({
  caps,
  kind: 'movie',
  videoId: '',
  maybeSourceId: Option.none(),
  maybeStartSecs: Option.none(),
  generation: 0,
  phase: Phase.Starting(),
  maybeStream: Option.none(),
  maybeSettings: Option.none(),
  positionSecs: 0,
  durationSecs: 0,
  maybeScrubSecs: Option.none(),
  isPaused: false,
  isBuffering: true,
  isMuted: false,
  isFullscreen: false,
  isPictureInPicture: false,
  isAutoplayBlocked: false,
  hasEnded: false,
  areControlsVisible: true,
  isHideDelayPending: false,
  isPointerActive: false,
  menu: 'None',
  subtitleChoice: SubtitleChoice.Off(),
  subtitleStatus: 'Idle',
  hasChosenSubtitle: false,
  onlineSubtitles: OnlineSubtitlesAsyncData.Idle(),
  isSwitchingAudio: false,
  maybeAudioError: Option.none(),
  isNextDismissed: false,
  lastReportedSecs: 0,
})

// COMMAND

export const StartPlayback = Command.define('StartPlayback', {
  args: {
    generation: Schema.Number,
    kind: MediaKind,
    videoId: Schema.String,
    maybeSourceId: Schema.Option(Schema.String),
    maybeStartSecs: Schema.Option(Schema.Number),
    caps: Caps,
  },
  messages: [Message.SucceededStartPlayback, Message.FailedStartPlayback],
  execute: ({
    generation,
    kind,
    videoId,
    maybeSourceId,
    maybeStartSecs,
    caps,
  }) =>
    startPlayback({
      video: videoRefFromId(kind, videoId),
      maybeSourceId,
      maybeStartSecs,
      caps,
    }).pipe(
      Effect.map(session =>
        Message.SucceededStartPlayback({ generation, session }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedStartPlayback({ generation, error })),
      ),
    ),
})

export const PollSession = Command.define('PollSession', {
  args: { generation: Schema.Number, sessionId: Schema.String },
  messages: [Message.SucceededPollSession, Message.FailedPollSession],
  execute: ({ generation, sessionId }) =>
    Effect.sleep(POLL_INTERVAL).pipe(
      Effect.andThen(fetchSession(sessionId)),
      Effect.map(session =>
        Message.SucceededPollSession({ generation, session }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedPollSession({ generation, error })),
      ),
    ),
})

export const FetchPlayerSettings = Command.define('FetchPlayerSettings', {
  messages: [Message.SucceededFetchSettings, Message.FailedFetchSettings],
  execute: fetchSettings.pipe(
    Effect.map(settings => Message.SucceededFetchSettings({ settings })),
    Effect.catch(error =>
      Effect.succeed(Message.FailedFetchSettings({ error })),
    ),
  ),
})

export const FetchOnlineSubtitles = Command.define('FetchOnlineSubtitles', {
  args: { kind: MediaKind, videoId: Schema.String },
  messages: [
    Message.SucceededFetchOnlineSubtitles,
    Message.FailedFetchOnlineSubtitles,
  ],
  execute: ({ kind, videoId }) =>
    fetchOnlineSubtitles(kind, videoId).pipe(
      Effect.map(subtitles =>
        Message.SucceededFetchOnlineSubtitles({ videoId, subtitles }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedFetchOnlineSubtitles({ videoId, error })),
      ),
    ),
})

export const ReportProgress = Command.define('ReportProgress', {
  args: {
    sessionId: Schema.String,
    positionSecs: Schema.Number,
    isFinished: Schema.Boolean,
  },
  messages: [Message.CompletedReportProgress],
  execute: ({ sessionId, positionSecs, isFinished }) =>
    reportProgress(sessionId, { positionSecs, isFinished }).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedReportProgress()),
    ),
})

export const CloseSession = Command.define('CloseSession', {
  args: {
    sessionId: Schema.String,
    maybePositionSecs: Schema.Option(Schema.Number),
  },
  messages: [Message.CompletedReportProgress],
  execute: ({ sessionId, maybePositionSecs }) =>
    closeSession(sessionId, maybePositionSecs).pipe(
      Effect.as(Message.CompletedReportProgress()),
    ),
})

export const SwitchAudio = Command.define('SwitchAudio', {
  args: {
    generation: Schema.Number,
    sessionId: Schema.String,
    index: Schema.Number,
  },
  messages: [Message.SucceededSwitchAudio, Message.FailedSwitchAudio],
  execute: ({ generation, sessionId, index }) =>
    switchAudio(sessionId, index).pipe(
      Effect.map(session =>
        Message.SucceededSwitchAudio({ generation, session }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedSwitchAudio({ generation, error })),
      ),
    ),
})

export const WaitToHideControls = Command.define('WaitToHideControls', {
  args: { generation: Schema.Number },
  messages: [Message.CompletedControlsDelay],
  execute: ({ generation }) =>
    Effect.sleep(CONTROLS_DELAY).pipe(
      Effect.as(Message.CompletedControlsDelay({ generation })),
    ),
})

export const PlayVideo = Command.define('PlayVideo', {
  messages: [Message.CompletedVideoAction],
  execute: playVideo.pipe(Effect.as(Message.CompletedVideoAction())),
})

export const PauseVideo = Command.define('PauseVideo', {
  messages: [Message.CompletedVideoAction],
  execute: pauseVideo.pipe(Effect.as(Message.CompletedVideoAction())),
})

export const ToggleFullscreen = Command.define('ToggleFullscreen', {
  messages: [Message.CompletedVideoAction],
  execute: toggleFullscreen.pipe(Effect.as(Message.CompletedVideoAction())),
})

export const TogglePictureInPicture = Command.define('TogglePictureInPicture', {
  messages: [Message.CompletedVideoAction],
  execute: togglePictureInPicture.pipe(
    Effect.as(Message.CompletedVideoAction()),
  ),
})

export const SeekVideo = Command.define('SeekVideo', {
  args: { positionSecs: Schema.Number },
  messages: [Message.CompletedVideoAction],
  execute: ({ positionSecs }) =>
    seekVideo(positionSecs).pipe(Effect.as(Message.CompletedVideoAction())),
})

export const SetMuted = Command.define('SetMuted', {
  args: { isMuted: Schema.Boolean },
  messages: [Message.CompletedVideoAction],
  execute: ({ isMuted }) =>
    setVideoMuted(isMuted).pipe(Effect.as(Message.CompletedVideoAction())),
})

export const PlayNext = Command.define('PlayNext', {
  args: { href: Schema.String },
  messages: [Message.CompletedNavigation],
  execute: ({ href }) =>
    pushUrl(href).pipe(Effect.as(Message.CompletedNavigation())),
})

/** Back to where the viewer came from, or to the title page when the
 *  player was opened directly. */
export const LeavePlayer = Command.define('LeavePlayer', {
  args: { fallbackHref: Schema.String },
  messages: [Message.CompletedNavigation],
  execute: ({ fallbackHref }) =>
    Effect.suspend(() =>
      window.history.length > 1 ? back() : pushUrl(fallbackHref),
    ).pipe(Effect.as(Message.CompletedNavigation())),
})

// UPDATE

type UpdateReturn = Update.Return<Model, Message>
type Commands = ReadonlyArray<Command.Command<Message>>

const sessionOf = (phase: Phase): Option.Option<PlaySession> =>
  Phase.match(phase, {
    Starting: () => Option.none(),
    Preparing: ({ session }) => Option.some(session),
    Playing: ({ session }) => Option.some(session),
    Failed: ({ maybeSession }) => maybeSession,
  })

const playingSession = (model: Model): Option.Option<PlaySession> =>
  model.phase._tag === 'Playing'
    ? Option.some(model.phase.session)
    : Option.none()

const titleHrefOf = (model: Model, maybePick: Option.Option<string>): string =>
  titleRouter({
    kind: model.kind,
    id: metaIdOfVideoId(model.videoId),
    maybePick,
  })

const startCommands = (model: Model): Commands => [
  StartPlayback({
    generation: model.generation,
    kind: model.kind,
    videoId: model.videoId,
    maybeSourceId: model.maybeSourceId,
    maybeStartSecs: model.maybeStartSecs,
    caps: model.caps,
  }),
  FetchOnlineSubtitles({ kind: model.kind, videoId: model.videoId }),
  ...(Option.isNone(model.maybeSettings) ? [FetchPlayerSettings()] : []),
]

/** Leaving the player, or starting another video in it: save the position
 *  and close the server's session. */
export const leave = (model: Model): UpdateReturn => ({
  model: modifyFields(init(model.caps), {
    generation: () => model.generation + 1,
    maybeSettings: () => model.maybeSettings,
  }),
  commands: pipe(
    sessionOf(model.phase),
    Option.map(session =>
      CloseSession({
        sessionId: session.id,
        maybePositionSecs:
          model.phase._tag === 'Playing' && model.positionSecs > 0
            ? Option.some(model.positionSecs)
            : Option.none(),
      }),
    ),
    Array.fromOption,
  ),
})

const isSameRoute = (model: Model, route: WatchRoute): boolean =>
  model.kind === route.kind &&
  model.videoId === route.videoId &&
  Option.getOrNull(model.maybeSourceId) ===
    Option.getOrNull(route.maybeSource) &&
  Option.getOrNull(model.maybeStartSecs) === Option.getOrNull(route.maybeStart)

/** Entering the player for a route. A route already playing is left alone,
 *  so a URL change that only replaces history does not restart it. */
export const enter = (model: Model, route: WatchRoute): UpdateReturn => {
  if (
    isSameRoute(model, route) &&
    model.generation > 0 &&
    model.phase._tag !== 'Failed'
  ) {
    return { model }
  }
  const left = leave(model)
  const started = modifyFields(left.model, {
    kind: () => route.kind,
    videoId: () => route.videoId,
    maybeSourceId: () => route.maybeSource,
    maybeStartSecs: () => route.maybeStart,
  })
  return {
    model: started,
    commands: [...(left.commands ?? []), ...startCommands(started)],
  }
}

/** The subtitle to show when subtitles are on by default: the first
 *  OpenSubtitles match (the server lists preferred languages first), else an
 *  embedded track in a preferred language. */
const defaultSubtitle = (model: Model): Option.Option<SubtitleChoice> =>
  pipe(
    model.maybeSettings,
    Option.filter(settings => settings.isSubtitlesEnabled),
    Option.flatMap(settings =>
      pipe(
        AsyncData.getData(model.onlineSubtitles),
        Option.flatMap(Array.head),
        Option.map(subtitle => SubtitleChoice.Online({ subtitle })),
        Option.orElse(() =>
          pipe(
            playingSession(model),
            Option.flatMap(session =>
              Array.findFirst(session.embeddedSubtitles, track =>
                Option.exists(track.maybeLanguage, language =>
                  Array.contains(settings.subtitleLanguages, language),
                ),
              ),
            ),
            Option.map(track => SubtitleChoice.Embedded({ track })),
          ),
        ),
      ),
    ),
  )

/** Picks the default subtitle once everything it depends on is known, unless
 *  the viewer already chose. */
const applyDefaultSubtitle = (model: Model): Model => {
  const isOnlineSettled =
    AsyncData.isSuccess(model.onlineSubtitles) ||
    AsyncData.isFailure(model.onlineSubtitles)
  if (
    model.hasChosenSubtitle ||
    model.phase._tag !== 'Playing' ||
    Option.isNone(model.maybeSettings) ||
    !isOnlineSettled
  ) {
    return model
  }
  return Option.match(defaultSubtitle(model), {
    onNone: () => modifyFields(model, { hasChosenSubtitle: () => true }),
    onSome: choice =>
      modifyFields(model, {
        subtitleChoice: () => choice,
        subtitleStatus: () => 'Loading' as const,
        hasChosenSubtitle: () => true,
      }),
  })
}

/** Shows the controls and hides them again after a quiet spell. One delay
 *  runs at a time: activity during it only marks the pointer active, and
 *  the delay restarts when it ends. */
const showControls = (model: Model): UpdateReturn =>
  model.isHideDelayPending
    ? {
        model: modifyFields(model, {
          areControlsVisible: () => true,
          isPointerActive: () => true,
        }),
      }
    : {
        model: modifyFields(model, {
          areControlsVisible: () => true,
          isHideDelayPending: () => true,
          isPointerActive: () => false,
        }),
        commands: [WaitToHideControls({ generation: model.generation })],
      }

const withCommands = (
  result: UpdateReturn,
  commands: Commands,
): UpdateReturn => ({
  model: result.model,
  commands: [...(result.commands ?? []), ...commands],
})

const applySession = (model: Model, session: PlaySession): UpdateReturn =>
  pipe(session.state, state => {
    if (state === 'ready') {
      return Option.match(session.maybeHlsUrl, {
        onNone: () => ({
          model: modifyFields(model, {
            phase: () =>
              Phase.Failed({
                error: 'The server said the stream is ready but sent no link.',
                maybeSession: Option.some(session),
              }),
          }),
        }),
        onSome: hlsUrl =>
          showControls(
            applyDefaultSubtitle(
              modifyFields(model, {
                phase: () => Phase.Playing({ session }),
                maybeStream: () =>
                  Option.some({ hlsUrl, startSecs: session.startSecs }),
                positionSecs: () => session.startSecs,
                durationSecs: () =>
                  Option.getOrElse(session.maybeDurationSecs, () => 0),
                lastReportedSecs: () => session.startSecs,
                isBuffering: () => true,
              }),
            ),
          ),
      })
    }
    if (state === 'failed') {
      return {
        model: modifyFields(model, {
          phase: () =>
            Phase.Failed({
              error: Option.getOrElse(
                session.maybeError,
                () => 'This source could not be played.',
              ),
              maybeSession: Option.some(session),
            }),
        }),
      }
    }
    return {
      model: modifyFields(model, { phase: () => Phase.Preparing({ session }) }),
      commands: [
        PollSession({ generation: model.generation, sessionId: session.id }),
      ],
    }
  })

const report = (model: Model, isFinished: boolean): UpdateReturn =>
  Option.match(playingSession(model), {
    onNone: () => ({ model }),
    onSome: session => ({
      model: modifyFields(model, {
        lastReportedSecs: () => model.positionSecs,
      }),
      commands: [
        ReportProgress({
          sessionId: session.id,
          positionSecs: model.positionSecs,
          isFinished,
        }),
      ],
    }),
  })

const nextEpisodeHref = (next: NextEpisode): string =>
  watchRouter({
    kind: next.video.kind,
    videoId: next.videoId,
    maybeSource: Option.none(),
    maybeStart: Option.none(),
  })

const isAutoplayNextOn = (model: Model): boolean =>
  Option.exists(model.maybeSettings, settings => settings.isAutoplayNextEnabled)

const togglePlay = (model: Model): UpdateReturn =>
  model.phase._tag !== 'Playing'
    ? { model }
    : model.isPaused || model.hasEnded || model.isAutoplayBlocked
      ? withCommands(showControls(model), [PlayVideo()])
      : withCommands(showControls(model), [PauseVideo()])

const skip = (model: Model, secs: number): UpdateReturn => {
  const positionSecs = Math.min(
    Math.max(0, model.positionSecs + secs),
    model.durationSecs > 0 ? model.durationSecs - 1 : Number.POSITIVE_INFINITY,
  )
  return withCommands(
    showControls(modifyFields(model, { positionSecs: () => positionSecs })),
    [SeekVideo({ positionSecs })],
  )
}

const parseSecs = (value: string): Option.Option<number> =>
  Option.liftPredicate(Number(value), Number.isFinite)

const updateVideo = (model: Model, message: VideoMessage): UpdateReturn =>
  VideoMessage.match<UpdateReturn>(message, {
    LoadedVideo: ({ durationSecs }) => ({
      model: modifyFields(model, {
        durationSecs: () =>
          durationSecs > 0 ? durationSecs : model.durationSecs,
      }),
    }),
    UpdatedTime: ({ positionSecs, durationSecs }) => ({
      model: modifyFields(model, {
        positionSecs: () => positionSecs,
        durationSecs: () =>
          durationSecs > 0 ? durationSecs : model.durationSecs,
        isBuffering: () => false,
      }),
    }),
    StartedPlaying: () =>
      showControls(
        modifyFields(model, {
          isPaused: () => false,
          isBuffering: () => false,
          isAutoplayBlocked: () => false,
          hasEnded: () => false,
        }),
      ),
    PausedVideo: () =>
      report(
        modifyFields(model, {
          isPaused: () => true,
          areControlsVisible: () => true,
        }),
        false,
      ),
    WaitedForData: () => ({
      model: modifyFields(model, { isBuffering: () => true }),
    }),
    EndedVideo: () => {
      const ended = modifyFields(model, {
        hasEnded: () => true,
        isPaused: () => true,
        areControlsVisible: () => true,
        positionSecs: () => model.durationSecs,
      })
      const reported = report(ended, true)
      return pipe(
        playingSession(model),
        Option.flatMap(session => session.maybeNext),
        Option.filter(() => isAutoplayNextOn(model) && !model.isNextDismissed),
        Option.match({
          onNone: () => reported,
          onSome: next =>
            withCommands(reported, [PlayNext({ href: nextEpisodeHref(next) })]),
        }),
      )
    },
    FailedVideo: ({ error }) => ({
      model: modifyFields(model, {
        phase: () =>
          Phase.Failed({ error, maybeSession: sessionOf(model.phase) }),
      }),
    }),
    BlockedAutoplay: () => ({
      model: modifyFields(model, {
        isAutoplayBlocked: () => true,
        isPaused: () => true,
        isBuffering: () => false,
        areControlsVisible: () => true,
      }),
    }),
    ChangedMuted: ({ isMuted }) => ({
      model: modifyFields(model, { isMuted: () => isMuted }),
    }),
    ChangedPictureInPicture: ({ isActive }) => ({
      model: modifyFields(model, { isPictureInPicture: () => isActive }),
    }),
    ChangedNativeFullscreen: ({ isFullscreen }) => ({
      model: modifyFields(model, { isFullscreen: () => isFullscreen }),
    }),
  })

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    SucceededStartPlayback: ({ generation, session }) =>
      generation === model.generation
        ? applySession(model, session)
        : { model },

    FailedStartPlayback: ({ generation, error }) =>
      generation === model.generation
        ? {
            model: modifyFields(model, {
              phase: () => Phase.Failed({ error, maybeSession: Option.none() }),
            }),
          }
        : { model },

    SucceededPollSession: ({ generation, session }) =>
      generation === model.generation && model.phase._tag === 'Preparing'
        ? applySession(model, session)
        : { model },

    FailedPollSession: ({ generation, error }) =>
      generation === model.generation && model.phase._tag === 'Preparing'
        ? {
            model: modifyFields(model, {
              phase: () =>
                Phase.Failed({ error, maybeSession: sessionOf(model.phase) }),
            }),
          }
        : { model },

    SucceededFetchSettings: ({ settings }) => ({
      model: applyDefaultSubtitle(
        modifyFields(model, { maybeSettings: () => Option.some(settings) }),
      ),
    }),

    FailedFetchSettings: () => ({ model }),

    SucceededFetchOnlineSubtitles: ({ videoId, subtitles }) =>
      videoId === model.videoId
        ? {
            model: applyDefaultSubtitle(
              modifyFields(model, {
                onlineSubtitles: () =>
                  OnlineSubtitlesAsyncData.Success({ data: subtitles }),
              }),
            ),
          }
        : { model },

    FailedFetchOnlineSubtitles: ({ videoId, error }) =>
      videoId === model.videoId
        ? {
            model: applyDefaultSubtitle(
              modifyFields(model, {
                onlineSubtitles: onlineSubtitles =>
                  AsyncData.settle(onlineSubtitles, Result.fail(error)),
              }),
            ),
          }
        : { model },

    ClickedRetry: () => {
      const left = leave(model)
      const restarted = modifyFields(left.model, {
        kind: () => model.kind,
        videoId: () => model.videoId,
        maybeSourceId: () => model.maybeSourceId,
        maybeStartSecs: () =>
          model.positionSecs > 0
            ? Option.some(model.positionSecs)
            : model.maybeStartSecs,
      })
      return {
        model: restarted,
        commands: [...(left.commands ?? []), ...startCommands(restarted)],
      }
    },

    ClickedBack: () => ({
      model,
      commands: [
        LeavePlayer({ fallbackHref: titleHrefOf(model, Option.none()) }),
      ],
    }),

    ReceivedVideoEvent: ({ event }) => updateVideo(model, event),

    ChangedFullscreen: ({ isFullscreen }) => ({
      model: modifyFields(model, { isFullscreen: () => isFullscreen }),
    }),

    TappedSurface: ({ pointerType }) => {
      if (model.menu !== 'None') {
        return { model: modifyFields(model, { menu: () => 'None' as const }) }
      }
      if (pointerType === 'mouse') {
        return togglePlay(model)
      }
      return model.areControlsVisible && !model.isPaused
        ? { model: modifyFields(model, { areControlsVisible: () => false }) }
        : showControls(model)
    },

    MovedPointer: () => showControls(model),

    ClickedPlayPause: () => togglePlay(model),

    ClickedSkip: ({ secs }) => skip(model, secs),

    InputScrub: ({ value }) =>
      Option.match(parseSecs(value), {
        onNone: () => ({ model }),
        onSome: secs =>
          showControls(
            modifyFields(model, { maybeScrubSecs: () => Option.some(secs) }),
          ),
      }),

    ChangedScrub: ({ value }) =>
      Option.match(parseSecs(value), {
        onNone: () => ({ model }),
        onSome: positionSecs =>
          withCommands(
            showControls(
              modifyFields(model, {
                maybeScrubSecs: () => Option.none(),
                positionSecs: () => positionSecs,
              }),
            ),
            [SeekVideo({ positionSecs })],
          ),
      }),

    ClickedMute: () => ({
      model: modifyFields(model, { isMuted: () => !model.isMuted }),
      commands: [SetMuted({ isMuted: !model.isMuted })],
    }),

    ClickedFullscreen: () => ({ model, commands: [ToggleFullscreen()] }),

    ClickedPictureInPicture: () => ({
      model,
      commands: [TogglePictureInPicture()],
    }),

    PressedShortcut: ({ shortcut }) => {
      if (shortcut === 'PlayPause') {
        return togglePlay(model)
      }
      if (shortcut === 'Back') {
        return skip(model, -SKIP_SECS)
      }
      if (shortcut === 'Forward') {
        return skip(model, SKIP_SECS)
      }
      if (shortcut === 'Fullscreen') {
        return { model, commands: [ToggleFullscreen()] }
      }
      if (shortcut === 'Mute') {
        return {
          model: modifyFields(model, { isMuted: () => !model.isMuted }),
          commands: [SetMuted({ isMuted: !model.isMuted })],
        }
      }
      return { model: modifyFields(model, { menu: () => 'None' as const }) }
    },

    CompletedControlsDelay: ({ generation }) => {
      if (generation !== model.generation) {
        return { model }
      }
      const settled = modifyFields(model, { isHideDelayPending: () => false })
      if (model.isPointerActive) {
        return showControls(settled)
      }
      return !model.isPaused &&
        model.menu === 'None' &&
        Option.isNone(model.maybeScrubSecs) &&
        model.phase._tag === 'Playing'
        ? { model: modifyFields(settled, { areControlsVisible: () => false }) }
        : { model: settled }
    },

    ClickedMenu: ({ menu }) => {
      const nextMenu = model.menu === menu ? ('None' as const) : menu
      return showControls(modifyFields(model, { menu: () => nextMenu }))
    },

    ClickedAudioTrack: ({ index }) =>
      Option.match(playingSession(model), {
        onNone: () => ({ model }),
        onSome: session =>
          Option.contains(session.maybeAudioIndex, index)
            ? { model: modifyFields(model, { menu: () => 'None' as const }) }
            : {
                model: modifyFields(model, {
                  isSwitchingAudio: () => true,
                  maybeAudioError: () => Option.none(),
                }),
                commands: [
                  SwitchAudio({
                    generation: model.generation,
                    sessionId: session.id,
                    index,
                  }),
                ],
              },
      }),

    SucceededSwitchAudio: ({ generation, session }) =>
      generation !== model.generation
        ? { model }
        : Option.match(session.maybeHlsUrl, {
            onNone: () => ({
              model: modifyFields(model, {
                isSwitchingAudio: () => false,
                maybeAudioError: () =>
                  Option.some('The server sent no stream for that track.'),
              }),
            }),
            onSome: hlsUrl => ({
              model: modifyFields(model, {
                phase: () => Phase.Playing({ session }),
                maybeStream: () =>
                  Option.some({ hlsUrl, startSecs: model.positionSecs }),
                isSwitchingAudio: () => false,
                isBuffering: () => true,
                menu: () => 'None' as const,
                subtitleStatus: () =>
                  model.subtitleChoice._tag === 'Off'
                    ? ('Idle' as const)
                    : ('Loading' as const),
              }),
            }),
          }),

    FailedSwitchAudio: ({ generation, error }) =>
      generation === model.generation
        ? {
            model: modifyFields(model, {
              isSwitchingAudio: () => false,
              maybeAudioError: () => Option.some(error),
            }),
          }
        : { model },

    ClickedSubtitle: ({ choice }) =>
      showControls(
        modifyFields(model, {
          subtitleChoice: () => choice,
          // The same choice keeps its mounted track, so no new load follows.
          subtitleStatus: status =>
            subtitleKey(choice) === subtitleKey(model.subtitleChoice)
              ? status
              : choice._tag === 'Off'
                ? ('Idle' as const)
                : ('Loading' as const),
          hasChosenSubtitle: () => true,
          menu: () => 'None' as const,
        }),
      ),

    LoadedSubtitleTrack: () => ({
      model: modifyFields(model, { subtitleStatus: () => 'Shown' as const }),
    }),

    FailedSubtitleTrack: () => ({
      model: modifyFields(model, { subtitleStatus: () => 'Failed' as const }),
    }),

    TickedProgress: () =>
      Math.abs(model.positionSecs - model.lastReportedSecs) >= 1
        ? report(model, false)
        : { model },

    CompletedReportProgress: () => ({ model }),

    ClickedDismissNext: () => ({
      model: modifyFields(model, { isNextDismissed: () => true }),
    }),

    CompletedVideoAction: () => ({ model }),

    CompletedNavigation: () => ({ model }),
  })

// SUBSCRIPTION

const shortcut = (value: Shortcut) => () =>
  Message.PressedShortcut({ shortcut: value })

export const subscriptions = Subscription.make<Model, Message>()(entry => ({
  progressTicker: entry(
    { isActive: Schema.Boolean },
    {
      modelToDependencies: model => ({
        isActive:
          model.phase._tag === 'Playing' && !model.isPaused && !model.hasEnded,
      }),
      dependenciesToStream: ({ isActive }) =>
        isActive
          ? Stream.tick(PROGRESS_INTERVAL).pipe(
              Stream.drop(1),
              Stream.map(() => Message.TickedProgress()),
            )
          : Stream.empty,
    },
  ),
  keyboard: entry(
    { isActive: Schema.Boolean },
    {
      modelToDependencies: model => ({
        isActive: model.phase._tag === 'Playing',
      }),
      dependenciesToStream: ({ isActive }) =>
        isActive
          ? Dom.streamFromKeyBindings<Message>({
              bindings: [
                { keys: 'Space', mapEvent: shortcut('PlayPause') },
                { keys: 'K', mapEvent: shortcut('PlayPause') },
                {
                  keys: 'ArrowLeft',
                  mapEvent: shortcut('Back'),
                  whenRepeated: 'Allow',
                },
                { keys: 'J', mapEvent: shortcut('Back') },
                {
                  keys: 'ArrowRight',
                  mapEvent: shortcut('Forward'),
                  whenRepeated: 'Allow',
                },
                { keys: 'L', mapEvent: shortcut('Forward') },
                { keys: 'F', mapEvent: shortcut('Fullscreen') },
                { keys: 'M', mapEvent: shortcut('Mute') },
                {
                  keys: 'Escape',
                  mapEvent: shortcut('Escape'),
                  preventDefault: false,
                },
              ],
            })
          : Stream.empty,
    },
  ),
  fullscreen: entry(
    { isActive: Schema.Boolean },
    {
      modelToDependencies: model => ({
        isActive: model.phase._tag === 'Playing',
      }),
      dependenciesToStream: ({ isActive }) =>
        isActive
          ? Dom.streamFromEvent({
              target: document,
              type: 'fullscreenchange',
              mapEvent: () =>
                Message.ChangedFullscreen({
                  isFullscreen: document.fullscreenElement !== null,
                }),
            })
          : Stream.empty,
    },
  ),
}))

// VIEW

const toTrackMessage = (message: TrackMessage): Message =>
  message._tag === 'LoadedTrack'
    ? Message.LoadedSubtitleTrack()
    : Message.FailedSubtitleTrack()

const toVideoEventMessage = (event: VideoMessage): Message =>
  Message.ReceivedVideoEvent({ event })

const iconButtonClass =
  'grid size-11 shrink-0 place-items-center rounded-full text-white transition hover:bg-white/15 active:scale-95 disabled:opacity-40'

const iconButton = (
  label: string,
  icon: Html,
  message: Message,
  h: HtmlBuilder<Message>,
  extraClass = '',
): Html =>
  h.button(
    [
      h.Type('button'),
      h.AriaLabel(label),
      h.Title(label),
      h.OnClick(message),
      h.Class(clsx(iconButtonClass, extraClass)),
    ],
    [icon],
  )

const sessionHeading = (session: PlaySession): string =>
  Option.match(session.title.maybeEpisodeLabel, {
    onNone: () => session.title.name,
    onSome: label =>
      Option.match(session.title.maybeEpisodeTitle, {
        onNone: () => `${session.title.name} · ${label}`,
        onSome: episodeTitle =>
          `${session.title.name} · ${label} · ${episodeTitle}`,
      }),
  })

/** The text after the name in the document title and Media Session. */
export const documentTitle = (model: Model): Option.Option<string> =>
  Option.map(sessionOf(model.phase), sessionHeading)

const backButton = (h: HtmlBuilder<Message>): Html =>
  iconButton('Back', Icon.back('size-6'), Message.ClickedBack(), h)

const startScreenView = (
  model: Model,
  maybeSession: Option.Option<PlaySession>,
  h: HtmlBuilder<Message>,
): Html => {
  const maybeBackground = Option.flatMap(
    maybeSession,
    session => session.title.maybeBackground,
  )
  const status = Option.match(maybeSession, {
    onNone: () => 'Starting…',
    onSome: session => session.status,
  })
  const maybeProgress = Option.flatMap(
    maybeSession,
    session => session.maybeProgress,
  )

  return h.div(
    [h.Class('relative flex size-full flex-col bg-black')],
    [
      ...Option.match(maybeBackground, {
        onNone: () => [],
        onSome: background => [
          h.img([
            h.Src(background),
            h.Alt(''),
            h.Class(
              'absolute inset-0 size-full object-cover opacity-30 blur-sm animate-fade-in',
            ),
          ]),
        ],
      }),
      h.div([
        h.Class(
          'absolute inset-0 bg-gradient-to-t from-black via-black/60 to-black/30',
        ),
      ]),
      h.div(
        [
          h.Class(
            'relative z-10 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pl-[max(0.75rem,env(safe-area-inset-left))]',
          ),
        ],
        [backButton(h)],
      ),
      h.div(
        [
          h.Role('status'),
          h.AriaLive('polite'),
          h.Class(
            'relative z-10 m-auto flex max-w-md flex-col items-center gap-5 px-6 pb-20 text-center',
          ),
        ],
        [
          ...Option.match(maybeSession, {
            onNone: () => [],
            onSome: session =>
              Option.match(session.title.maybeLogo, {
                onNone: () => [
                  h.h1(
                    [h.Class('text-2xl font-bold text-white')],
                    [session.title.name],
                  ),
                ],
                onSome: logo => [
                  h.h1(
                    [],
                    [
                      h.img([
                        h.Src(logo),
                        h.Alt(session.title.name),
                        h.Class('max-h-24 max-w-[18rem] object-contain'),
                      ]),
                    ],
                  ),
                ],
              }),
          }),
          ...Option.match(
            Option.flatMap(
              maybeSession,
              session => session.title.maybeEpisodeLabel,
            ),
            {
              onNone: () => [],
              onSome: label => [h.p([h.Class('text-sm text-muted')], [label])],
            },
          ),
          spinnerView('size-8', h),
          h.p([h.Class('text-sm text-ink')], [status]),
          ...Option.match(maybeProgress, {
            onNone: () => [],
            onSome: progress => [
              h.div(
                [
                  h.Role('progressbar'),
                  h.AriaLabel('Real-Debrid download'),
                  h.Attribute('aria-valuemin', '0'),
                  h.Attribute('aria-valuemax', '100'),
                  h.Attribute('aria-valuenow', Math.round(progress).toString()),
                  h.Class(
                    'h-1.5 w-56 overflow-hidden rounded-full bg-white/15',
                  ),
                ],
                [
                  h.div([
                    h.Class(
                      'h-full rounded-full bg-accent transition-[width] duration-700',
                    ),
                    h.Style({
                      width: `${Math.min(100, Math.max(0, progress))}%`,
                    }),
                  ]),
                ],
              ),
              h.p(
                [h.Class('text-xs text-muted tabular-nums')],
                [`${Math.round(progress)} %`],
              ),
            ],
          }),
        ],
      ),
    ],
  )
}

const failedView = (
  model: Model,
  error: string,
  maybeSession: Option.Option<PlaySession>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('relative flex size-full flex-col bg-black')],
    [
      h.div(
        [
          h.Class(
            'p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pl-[max(0.75rem,env(safe-area-inset-left))]',
          ),
        ],
        [backButton(h)],
      ),
      h.div(
        [
          h.Role('alert'),
          h.Class(
            'm-auto flex max-w-md flex-col items-center gap-4 px-6 pb-20 text-center',
          ),
        ],
        [
          h.span(
            [
              h.Class(
                'grid size-14 place-items-center rounded-full bg-danger/15 text-danger',
              ),
            ],
            [Icon.alert('size-7')],
          ),
          h.h1(
            [h.Class('text-lg font-semibold text-white')],
            [
              Option.match(maybeSession, {
                onNone: () => "Couldn't start playback",
                onSome: session => `Couldn't play ${session.title.name}`,
              }),
            ],
          ),
          h.p([h.Class('text-sm text-muted')], [error]),
          h.div(
            [h.Class('flex flex-wrap justify-center gap-3 pt-2')],
            [
              h.button(
                [
                  h.Type('button'),
                  h.OnClick(Message.ClickedRetry()),
                  h.Class(
                    'inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-light hover:text-bg',
                  ),
                ],
                [Icon.refresh('size-4'), 'Try again'],
              ),
              h.a(
                [
                  h.Href(titleHrefOf(model, Option.some(model.videoId))),
                  h.Class(
                    'inline-flex items-center gap-2 rounded-full bg-white/10 px-5 py-2.5 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20',
                  ),
                ],
                [Icon.bolt('size-4'), 'Pick another source'],
              ),
            ],
          ),
        ],
      ),
    ],
  )

const audioTrackLabel = (track: AudioTrack): string =>
  pipe(
    [
      Option.map(track.maybeLanguage, languageName),
      track.maybeTitle,
      Option.map(track.maybeChannels, channels =>
        channels === 6
          ? '5.1'
          : channels === 8
            ? '7.1'
            : channels === 2
              ? 'Stereo'
              : `${channels} ch`,
      ),
      Option.some(track.codec.toUpperCase()),
    ],
    Array.getSomes,
    Array.dedupe,
    Array.join(' · '),
  )

const embeddedLabel = (track: EmbeddedSubtitle): string =>
  pipe(
    [Option.map(track.maybeLanguage, languageName), track.maybeTitle],
    Array.getSomes,
    Array.join(' · '),
    label => (label === '' ? `Track ${track.index}` : label),
  )

const subtitleKey = (choice: SubtitleChoice): string =>
  SubtitleChoice.match(choice, {
    Off: () => 'off',
    Online: ({ subtitle }) => `online:${subtitle.id}`,
    Embedded: ({ track }) => `embedded:${track.index}`,
  })

const menuOptionView = (
  key: string,
  label: string,
  isSelected: boolean,
  message: Message,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('li')(
    key,
    [],
    [
      h.button(
        [
          h.Type('button'),
          h.Role('menuitemradio'),
          h.AriaChecked(isSelected),
          h.OnClick(message),
          h.Class(
            clsx(
              'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition hover:bg-white/10',
              isSelected ? 'font-semibold text-white' : 'text-white/80',
            ),
          ),
        ],
        [
          h.span(
            [
              h.Class(
                'grid size-4 shrink-0 place-items-center text-accent-light',
              ),
            ],
            isSelected ? [Icon.check('size-4')] : [],
          ),
          h.span([h.Class('min-w-0 flex-1 truncate')], [label]),
        ],
      ),
    ],
  )

const menuPanel = (
  label: string,
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('menu'),
      h.AriaLabel(label),
      h.Class(
        'absolute right-3 bottom-full mb-2 max-h-[min(24rem,60svh)] w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-2xl bg-black/85 p-2 shadow-2xl ring-1 ring-white/10 backdrop-blur-xl animate-fade-in',
      ),
    ],
    [
      h.div(
        [
          h.Class(
            'px-3 pt-1 pb-2 text-xs font-semibold tracking-widest text-white/50 uppercase',
          ),
        ],
        [label],
      ),
      ...children,
    ],
  )

const audioMenuView = (
  model: Model,
  session: PlaySession,
  h: HtmlBuilder<Message>,
): Html =>
  menuPanel(
    'Audio',
    [
      ...Option.match(model.maybeAudioError, {
        onNone: () => [],
        onSome: error => [
          h.p(
            [h.Role('alert'), h.Class('px-3 pb-2 text-xs text-danger')],
            [error],
          ),
        ],
      }),
      ...(model.isSwitchingAudio
        ? [
            h.div(
              [
                h.Class(
                  'flex items-center gap-2 px-3 pb-2 text-xs text-white/70',
                ),
              ],
              [spinnerView('size-3.5', h), 'Switching…'],
            ),
          ]
        : []),
      h.ul(
        [],
        Array.map(session.audioTracks, track =>
          menuOptionView(
            `audio-${track.index}`,
            audioTrackLabel(track),
            Option.contains(session.maybeAudioIndex, track.index),
            Message.ClickedAudioTrack({ index: track.index }),
            h,
          ),
        ),
      ),
    ],
    h,
  )

const subtitleMenuView = (
  model: Model,
  session: PlaySession,
  h: HtmlBuilder<Message>,
): Html => {
  const selectedKey = subtitleKey(model.subtitleChoice)
  const option = (choice: SubtitleChoice, label: string) =>
    menuOptionView(
      subtitleKey(choice),
      label,
      subtitleKey(choice) === selectedKey,
      Message.ClickedSubtitle({ choice }),
      h,
    )

  return menuPanel(
    'Subtitles',
    [
      h.ul([], [option(SubtitleChoice.Off(), 'Off')]),
      ...Array.match(session.embeddedSubtitles, {
        onEmpty: () => [],
        onNonEmpty: tracks => [
          h.div(
            [h.Class('px-3 pt-3 pb-1 text-xs text-white/50')],
            ['In the file'],
          ),
          h.ul(
            [],
            Array.map(tracks, track =>
              option(SubtitleChoice.Embedded({ track }), embeddedLabel(track)),
            ),
          ),
        ],
      }),
      h.div(
        [h.Class('px-3 pt-3 pb-1 text-xs text-white/50')],
        ['OpenSubtitles'],
      ),
      ...AsyncData.match(model.onlineSubtitles, {
        onIdle: () => [],
        onLoading: () => [
          h.div(
            [
              h.Class(
                'flex items-center gap-2 px-3 py-2 text-xs text-white/70',
              ),
            ],
            [spinnerView('size-3.5', h), 'Searching…'],
          ),
        ],
        onFailure: error => [
          h.p([h.Class('px-3 py-2 text-xs text-white/60')], [error]),
        ],
        onRefreshing: subtitles => onlineOptions(subtitles),
        onStale: ({ data }) => onlineOptions(data),
        onSuccess: subtitles => onlineOptions(subtitles),
      }),
    ],
    h,
  )

  function onlineOptions(
    subtitles: ReadonlyArray<OnlineSubtitle>,
  ): ReadonlyArray<Html> {
    return Array.match(subtitles, {
      onEmpty: () => [
        h.p([h.Class('px-3 py-2 text-xs text-white/60')], ['None found.']),
      ],
      onNonEmpty: list => [
        h.ul(
          [],
          Array.map(list, subtitle =>
            option(SubtitleChoice.Online({ subtitle }), subtitle.languageName),
          ),
        ),
      ],
    })
  }
}

const trackView = (
  model: Model,
  session: PlaySession,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  SubtitleChoice.match(model.subtitleChoice, {
    Off: () => [],
    Online: ({ subtitle }) => [
      h.keyed('track')(subtitleKey(model.subtitleChoice), [
        h.Attribute('kind', 'subtitles'),
        h.Src(subtitle.url),
        h.Attribute('srclang', subtitle.lang),
        h.Attribute('label', subtitle.languageName),
        h.Attribute('default', ''),
        h.OnMount(Mount.mapMessage(ShowTrack(), toTrackMessage)),
      ]),
    ],
    Embedded: ({ track }) => [
      h.keyed('track')(subtitleKey(model.subtitleChoice), [
        h.Attribute('kind', 'subtitles'),
        h.Src(embeddedSubtitleUrl(session.id, track.index)),
        h.Attribute(
          'srclang',
          Option.getOrElse(track.maybeLanguage, () => 'und'),
        ),
        h.Attribute('label', embeddedLabel(track)),
        h.Attribute('default', ''),
        h.OnMount(Mount.mapMessage(ShowTrack(), toTrackMessage)),
      ]),
    ],
  })

const subtitleStatusView = (
  model: Model,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  model.subtitleStatus === 'Loading'
    ? [
        h.div(
          [
            h.Role('status'),
            h.Class(
              'absolute top-20 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/70 px-4 py-2 text-xs text-white backdrop-blur',
            ),
          ],
          [spinnerView('size-3.5', h), 'Loading subtitles…'],
        ),
      ]
    : model.subtitleStatus === 'Failed'
      ? [
          h.div(
            [
              h.Role('alert'),
              h.Class(
                'absolute top-20 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-xs text-danger backdrop-blur',
              ),
            ],
            ["Couldn't load those subtitles."],
          ),
        ]
      : []

const nextCardView = (
  model: Model,
  session: PlaySession,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  const remainingSecs = model.durationSecs - model.positionSecs
  return pipe(
    session.maybeNext,
    Option.filter(
      () =>
        !model.isNextDismissed &&
        model.durationSecs > 0 &&
        (remainingSecs <= NEXT_CARD_SECS || model.hasEnded),
    ),
    Option.map(next =>
      h.div(
        [
          h.AriaLabel('Next episode'),
          h.Class(
            'absolute right-3 bottom-36 z-20 flex w-[min(22rem,calc(100vw-1.5rem))] gap-3 rounded-2xl bg-black/80 p-3 shadow-2xl ring-1 ring-white/10 backdrop-blur-xl animate-fade-in sm:right-6 sm:bottom-32',
          ),
        ],
        [
          ...Option.match(next.maybeThumbnail, {
            onNone: () => [],
            onSome: thumbnail => [
              h.img([
                h.Src(thumbnail),
                h.Alt(''),
                h.Class('aspect-video w-28 shrink-0 rounded-lg object-cover'),
              ]),
            ],
          }),
          h.div(
            [h.Class('flex min-w-0 flex-1 flex-col gap-1')],
            [
              h.div(
                [h.Class('text-xs text-white/60')],
                [
                  isAutoplayNextOn(model) && !model.hasEnded
                    ? `Next episode in ${Math.max(0, Math.ceil(remainingSecs))} s`
                    : 'Next episode',
                ],
              ),
              h.div(
                [h.Class('truncate text-sm font-semibold text-white')],
                [
                  Option.match(next.maybeEpisodeTitle, {
                    onNone: () => next.label,
                    onSome: episodeTitle => `${next.label} · ${episodeTitle}`,
                  }),
                ],
              ),
              h.div(
                [h.Class('mt-1 flex gap-2')],
                [
                  h.a(
                    [
                      h.Href(nextEpisodeHref(next)),
                      h.Class(
                        'inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-black hover:bg-accent-light',
                      ),
                    ],
                    [Icon.play('size-3.5'), 'Play now'],
                  ),
                  h.button(
                    [
                      h.Type('button'),
                      h.OnClick(Message.ClickedDismissNext()),
                      h.Class(
                        'rounded-full px-3 py-1.5 text-xs font-semibold text-white/80 hover:bg-white/10',
                      ),
                    ],
                    ['Dismiss'],
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    ),
    Array.fromOption,
  )
}

const scrubberView = (model: Model, h: HtmlBuilder<Message>): Html => {
  const shownSecs = Option.getOrElse(
    model.maybeScrubSecs,
    () => model.positionSecs,
  )
  const durationSecs = Math.max(model.durationSecs, 0)
  const percent =
    durationSecs > 0 ? Math.min(100, (shownSecs / durationSecs) * 100) : 0

  return h.div(
    [
      h.Class(
        'flex items-center gap-3 px-1 text-xs text-white tabular-nums sm:text-sm',
      ),
    ],
    [
      h.span([h.Class('w-14 text-right')], [formatClock(shownSecs)]),
      h.input([
        h.Type('range'),
        h.AriaLabel('Seek'),
        h.Attribute(
          'aria-valuetext',
          `${formatClock(shownSecs)} of ${formatClock(durationSecs)}`,
        ),
        h.Min('0'),
        h.Max(Math.floor(durationSecs).toString()),
        h.Step('1'),
        h.Value(Math.floor(shownSecs).toString()),
        h.Disabled(durationSecs <= 0),
        h.OnInput(value => Message.InputScrub({ value })),
        h.OnChange(value => Message.ChangedScrub({ value })),
        h.Class('player-scrubber h-6 min-w-0 flex-1 cursor-pointer'),
        h.Style({ '--scrub-percent': `${percent.toFixed(2)}%` }),
      ]),
      h.span([h.Class('w-14')], [formatRemaining(shownSecs, durationSecs)]),
    ],
  )
}

const controlsView = (
  model: Model,
  session: PlaySession,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  const isShowingControls =
    model.areControlsVisible || model.isPaused || model.menu !== 'None'
  const visibility = isShowingControls
    ? 'opacity-100'
    : 'pointer-events-none opacity-0'
  const hasSubtitles =
    Array.isReadonlyArrayNonEmpty(session.embeddedSubtitles) ||
    !AsyncData.isIdle(model.onlineSubtitles)

  return [
    h.div(
      [
        h.Class(
          clsx(
            'absolute inset-x-0 top-0 z-10 flex items-center gap-2 bg-gradient-to-b from-black/80 to-transparent p-3 pb-10 pt-[max(0.75rem,env(safe-area-inset-top))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] transition-opacity duration-300',
            visibility,
          ),
        ),
      ],
      [
        backButton(h),
        h.div(
          [h.Class('min-w-0')],
          [
            h.h1(
              [
                h.Class(
                  'truncate text-sm font-semibold text-white sm:text-base',
                ),
              ],
              [session.title.name],
            ),
            ...Option.match(session.title.maybeEpisodeLabel, {
              onNone: () => [],
              onSome: label => [
                h.p(
                  [h.Class('truncate text-xs text-white/70')],
                  [
                    Option.match(session.title.maybeEpisodeTitle, {
                      onNone: () => label,
                      onSome: episodeTitle => `${label} · ${episodeTitle}`,
                    }),
                  ],
                ),
              ],
            }),
          ],
        ),
      ],
    ),
    h.div(
      [
        h.Class(
          clsx(
            'absolute inset-x-0 bottom-0 z-10 flex flex-col gap-1 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2 pt-16 pr-[max(0.5rem,env(safe-area-inset-right))] pb-[max(0.25rem,env(safe-area-inset-bottom))] pl-[max(0.5rem,env(safe-area-inset-left))] transition-opacity duration-300 sm:px-6',
            visibility,
          ),
        ),
      ],
      [
        scrubberView(model, h),
        h.div(
          [h.Class('relative flex items-center gap-1 pb-2 sm:gap-2')],
          [
            iconButton(
              model.isPaused || model.hasEnded ? 'Play' : 'Pause',
              model.isPaused || model.hasEnded
                ? Icon.play('size-6')
                : Icon.pause('size-6'),
              Message.ClickedPlayPause(),
              h,
            ),
            iconButton(
              'Back 10 seconds',
              Icon.rewind('size-6'),
              Message.ClickedSkip({ secs: -SKIP_SECS }),
              h,
            ),
            iconButton(
              'Forward 10 seconds',
              Icon.forward('size-6'),
              Message.ClickedSkip({ secs: SKIP_SECS }),
              h,
            ),
            iconButton(
              model.isMuted ? 'Unmute' : 'Mute',
              model.isMuted ? Icon.muted('size-6') : Icon.audio('size-6'),
              Message.ClickedMute(),
              h,
              'hidden sm:grid',
            ),
            h.div([h.Class('flex-1')]),
            ...(session.audioTracks.length > 1
              ? [
                  h.button(
                    [
                      h.Type('button'),
                      h.AriaLabel('Audio'),
                      h.Title('Audio'),
                      h.AriaHasPopup('menu'),
                      h.AriaExpanded(model.menu === 'Audio'),
                      h.OnClick(Message.ClickedMenu({ menu: 'Audio' })),
                      h.Class(iconButtonClass),
                    ],
                    [Icon.audioTracks('size-6')],
                  ),
                ]
              : []),
            ...(hasSubtitles
              ? [
                  h.button(
                    [
                      h.Type('button'),
                      h.AriaLabel('Subtitles'),
                      h.Title('Subtitles'),
                      h.AriaHasPopup('menu'),
                      h.AriaExpanded(model.menu === 'Subtitles'),
                      h.OnClick(Message.ClickedMenu({ menu: 'Subtitles' })),
                      h.Class(
                        clsx(
                          iconButtonClass,
                          model.subtitleChoice._tag !== 'Off' &&
                            'text-accent-light',
                        ),
                      ),
                    ],
                    [Icon.subtitles('size-6')],
                  ),
                ]
              : []),
            iconButton(
              model.isPictureInPicture
                ? 'Exit picture in picture'
                : 'Picture in picture',
              Icon.pictureInPicture('size-6'),
              Message.ClickedPictureInPicture(),
              h,
            ),
            iconButton(
              model.isFullscreen ? 'Exit full screen' : 'Full screen',
              model.isFullscreen
                ? Icon.exitFullscreen('size-6')
                : Icon.fullscreen('size-6'),
              Message.ClickedFullscreen(),
              h,
            ),
            ...(model.menu === 'Audio'
              ? [audioMenuView(model, session, h)]
              : []),
            ...(model.menu === 'Subtitles'
              ? [subtitleMenuView(model, session, h)]
              : []),
          ],
        ),
      ],
    ),
  ]
}

const playingView = (
  model: Model,
  session: PlaySession,
  stream: typeof Stream_.Type,
  h: HtmlBuilder<Message>,
): Html => {
  const isShowingControls =
    model.areControlsVisible || model.isPaused || model.menu !== 'None'
  return h.div(
    [
      h.OnPointerMove((_x, _y, pointerType) =>
        pointerType === 'mouse'
          ? Option.some(Message.MovedPointer())
          : Option.none(),
      ),
      h.Class(
        clsx(
          'relative size-full overflow-hidden bg-black',
          !isShowingControls && 'cursor-none',
        ),
      ),
    ],
    [
      h.keyed('video')(
        stream.hlsUrl,
        [
          h.Id(VIDEO_ID),
          h.Playsinline(true),
          h.Preload('auto'),
          ...Option.match(session.title.maybeBackground, {
            onNone: () => [],
            onSome: background => [h.Poster(background)],
          }),
          h.OnMount(
            Mount.mapMessage(
              AttachStream({
                sessionId: session.id,
                hlsUrl: stream.hlsUrl,
                startSecs: stream.startSecs,
                fallbackDurationSecs: Option.getOrElse(
                  session.maybeDurationSecs,
                  () => 0,
                ),
                mediaTitle: Option.match(session.title.maybeEpisodeTitle, {
                  onNone: () => session.title.name,
                  onSome: episodeTitle => episodeTitle,
                }),
                mediaArtist: Option.match(session.title.maybeEpisodeLabel, {
                  onNone: () => 'Joshflix',
                  onSome: label => `${session.title.name} · ${label}`,
                }),
                maybeArtwork: Option.orElse(
                  session.title.maybePoster,
                  () => session.title.maybeBackground,
                ),
              }),
              toVideoEventMessage,
            ),
          ),
          h.Class('absolute inset-0 size-full object-contain'),
        ],
        trackView(model, session, h),
      ),
      h.div([
        h.AriaHidden(true),
        h.OnPointerUp((_x, _y, pointerType) =>
          Option.some(Message.TappedSurface({ pointerType })),
        ),
        h.OnDoubleClick(Message.ClickedFullscreen()),
        h.Class('absolute inset-0'),
      ]),
      ...(model.isBuffering && !model.isAutoplayBlocked
        ? [
            h.div(
              [
                h.Class(
                  'pointer-events-none absolute inset-0 grid place-items-center',
                ),
              ],
              [spinnerView('size-12 border-4', h)],
            ),
          ]
        : []),
      ...(model.isAutoplayBlocked
        ? [
            h.div(
              [h.Class('absolute inset-0 grid place-items-center')],
              [
                h.button(
                  [
                    h.Type('button'),
                    h.AriaLabel('Play'),
                    h.OnClick(Message.ClickedPlayPause()),
                    h.Class(
                      'grid size-20 place-items-center rounded-full bg-accent text-white shadow-2xl shadow-accent/40 transition hover:scale-105',
                    ),
                  ],
                  [Icon.play('size-9 translate-x-0.5')],
                ),
              ],
            ),
          ]
        : []),
      ...subtitleStatusView(model, h),
      ...nextCardView(model, session, h),
      ...controlsView(model, session, h),
    ],
  )
}

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [h.Id(PLAYER_ID), h.Class('fixed inset-0 z-50 bg-black text-white')],
    [
      Phase.match(model.phase, {
        Starting: () => startScreenView(model, Option.none(), h),
        Preparing: ({ session }) =>
          startScreenView(model, Option.some(session), h),
        Failed: ({ error, maybeSession }) =>
          failedView(model, error, maybeSession, h),
        Playing: ({ session }) =>
          Option.match(model.maybeStream, {
            onNone: () => startScreenView(model, Option.some(session), h),
            onSome: stream => playingView(model, session, stream, h),
          }),
      }),
    ],
  ),
)
