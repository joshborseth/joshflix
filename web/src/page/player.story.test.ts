import { Option } from 'effect'
import { Command, given, message, model, story } from 'foldkit/story'
import { modifyFields } from 'foldkit/struct'
import { describe, expect, test } from 'vitest'

import { AppRoute } from '../route'
import * as Fixture from '../test/fixture'
import {
  CloseSession,
  FetchOnlineSubtitles,
  FetchPlayerSettings,
  LeavePlayer,
  Message,
  type Model,
  PauseVideo,
  Phase,
  PlayNext,
  PlayVideo,
  PollSession,
  ReportProgress,
  SeekVideo,
  StartPlayback,
  SubtitleChoice,
  SwitchAudio,
  WaitToHideControls,
  enter,
  init,
  leave,
  update,
} from './player'
import { VideoMessage } from './playerVideo'

const route = AppRoute.Watch({
  kind: 'series',
  videoId: 'tt9000001:1:3',
  maybeSource: Option.none(),
  maybeStart: Option.none(),
})

const entered = (): Model => enter(init(Fixture.caps), route).model

const preparing = Fixture.session({
  state: 'resolving',
  status: 'Finding a source',
  hls_url: null,
})

/** A model already playing the fixture session, with settings and the
 *  online subtitle list settled. */
const playing = (
  settings = Fixture.settings(),
  overrides: Partial<{
    [K in keyof Model]: (value: Model[K]) => Model[K]
  }> = {},
): Model => {
  const base: Model = modifyFields(entered(), {
    phase: (): Phase => Phase.Playing({ session: Fixture.session() }),
    maybeSettings: () => Option.some(settings),
    positionSecs: () => 600,
    durationSecs: () => 2400,
    lastReportedSecs: () => 600,
    hasChosenSubtitle: () => true,
  })
  return modifyFields(base, overrides)
}

const videoEvent = (event: VideoMessage) =>
  Message.ReceivedVideoEvent({ event })

describe('player', () => {
  test('entering starts a session, fetches subtitles and settings', () => {
    const result = enter(init(Fixture.caps), route)
    expect(result.model.generation).toBe(1)
    expect(result.model.videoId).toBe('tt9000001:1:3')
    expect(result.commands?.map(command => command.name)).toEqual([
      StartPlayback.name,
      FetchOnlineSubtitles.name,
      FetchPlayerSettings.name,
    ])
  })

  test('entering the route already playing does nothing', () => {
    const result = enter(playing(), route)
    expect(result.commands).toBeUndefined()
  })

  test('a preparing session is polled until it is ready, then plays', () => {
    story(
      update,
      given(entered()),
      message(
        Message.SucceededStartPlayback({ generation: 1, session: preparing }),
      ),
      model(model => {
        expect(model.phase._tag).toBe('Preparing')
      }),
      Command.expectExact(PollSession),
      Command.resolve(
        PollSession,
        Message.SucceededPollSession({ generation: 1, session: preparing }),
      ),
      Command.expectExact(PollSession),
      Command.resolve(
        PollSession,
        Message.SucceededPollSession({
          generation: 1,
          session: Fixture.session(),
        }),
      ),
      model(model => {
        expect(model.phase._tag).toBe('Playing')
        expect(model.maybeStream).toEqual(
          Option.some({
            hlsUrl: '/hls/session-1/a0/index.m3u8',
            startSecs: 600,
          }),
        )
        expect(model.positionSecs).toBe(600)
        expect(model.durationSecs).toBe(2400)
        expect(model.areControlsVisible).toBe(true)
      }),
      Command.expectExact(WaitToHideControls),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      model(model => {
        expect(model.areControlsVisible).toBe(false)
      }),
    )
  })

  test('a failed session shows its error', () => {
    story(
      update,
      given(entered()),
      message(
        Message.SucceededStartPlayback({
          generation: 1,
          session: Fixture.session({
            state: 'failed',
            hls_url: null,
            error: 'Real-Debrid could not download this source.',
          }),
        }),
      ),
      model(model => {
        expect(model.phase).toMatchObject({
          _tag: 'Failed',
          error: 'Real-Debrid could not download this source.',
        })
      }),
    )
  })

  test('results from an earlier generation are ignored', () => {
    story(
      update,
      given(entered()),
      message(
        Message.SucceededStartPlayback({
          generation: 0,
          session: Fixture.session(),
        }),
      ),
      model(model => {
        expect(model.phase._tag).toBe('Starting')
      }),
      message(Message.FailedStartPlayback({ generation: 0, error: 'old' })),
      model(model => {
        expect(model.phase._tag).toBe('Starting')
      }),
    )
  })

  test('leaving closes the session with the position and bumps the generation', () => {
    const result = leave(playing())
    expect(result.model.generation).toBe(2)
    expect(result.model.phase._tag).toBe('Starting')
    expect(Option.isSome(result.model.maybeSettings)).toBe(true)
    expect(result.commands).toMatchObject([
      {
        name: CloseSession.name,
        args: { sessionId: 'session-1', maybePositionSecs: Option.some(600) },
      },
    ])
  })

  test('pausing reports progress', () => {
    story(
      update,
      given(playing(Fixture.settings(), { positionSecs: () => 700 })),
      message(videoEvent(VideoMessage.PausedVideo())),
      model(model => {
        expect(model.isPaused).toBe(true)
        expect(model.lastReportedSecs).toBe(700)
      }),
      Command.expectExact(
        ReportProgress({
          sessionId: 'session-1',
          positionSecs: 700,
          isFinished: false,
        }),
      ),
      Command.resolve(ReportProgress, Message.CompletedReportProgress()),
    )
  })

  test('the progress tick reports only when the position moved', () => {
    story(
      update,
      given(playing()),
      message(Message.TickedProgress()),
      Command.expectNone(),
      message(
        videoEvent(
          VideoMessage.UpdatedTime({ positionSecs: 612, durationSecs: 2400 }),
        ),
      ),
      message(Message.TickedProgress()),
      Command.expectExact(ReportProgress),
      Command.resolve(ReportProgress, Message.CompletedReportProgress()),
    )
  })

  test('the end of an episode reports it finished and plays the next one', () => {
    story(
      update,
      given(playing()),
      message(videoEvent(VideoMessage.EndedVideo())),
      model(model => {
        expect(model.hasEnded).toBe(true)
        expect(model.positionSecs).toBe(2400)
      }),
      Command.expectExact(
        ReportProgress({
          sessionId: 'session-1',
          positionSecs: 2400,
          isFinished: true,
        }),
        PlayNext({ href: '/watch/series/tt9000001:1:4' }),
      ),
      Command.resolveAll(
        [ReportProgress, Message.CompletedReportProgress()],
        [PlayNext, Message.CompletedNavigation()],
      ),
    )
  })

  test('the next episode does not start when autoplay is off or dismissed', () => {
    story(
      update,
      given(playing(Fixture.settings({ autoplay_next: false }))),
      message(videoEvent(VideoMessage.EndedVideo())),
      Command.expectExact(ReportProgress),
      Command.resolve(ReportProgress, Message.CompletedReportProgress()),
    )
    story(
      update,
      given(playing()),
      message(Message.ClickedDismissNext()),
      message(videoEvent(VideoMessage.EndedVideo())),
      Command.expectExact(ReportProgress),
      Command.resolve(ReportProgress, Message.CompletedReportProgress()),
    )
  })

  test('switching audio restarts the stream at the current position', () => {
    story(
      update,
      given(playing(Fixture.settings(), { positionSecs: () => 905 })),
      message(Message.ClickedAudioTrack({ index: 2 })),
      model(model => {
        expect(model.isSwitchingAudio).toBe(true)
      }),
      Command.expectExact(
        SwitchAudio({ generation: 1, sessionId: 'session-1', index: 2 }),
      ),
      Command.resolve(
        SwitchAudio,
        Message.SucceededSwitchAudio({
          generation: 1,
          session: Fixture.session({
            audio_index: 2,
            hls_url: '/hls/session-1/a2/index.m3u8',
          }),
        }),
      ),
      model(model => {
        expect(model.isSwitchingAudio).toBe(false)
        expect(model.maybeStream).toEqual(
          Option.some({
            hlsUrl: '/hls/session-1/a2/index.m3u8',
            startSecs: 905,
          }),
        )
      }),
    )
  })

  test('choosing the audio track already playing only closes the menu', () => {
    story(
      update,
      given(playing(Fixture.settings(), { menu: () => 'Audio' })),
      message(Message.ClickedAudioTrack({ index: 1 })),
      model(model => {
        expect(model.menu).toBe('None')
        expect(model.isSwitchingAudio).toBe(false)
      }),
      Command.expectNone(),
    )
  })

  test('with subtitles on, the first online subtitle is shown by default', () => {
    story(
      update,
      given(entered()),
      message(
        Message.SucceededStartPlayback({
          generation: 1,
          session: Fixture.session(),
        }),
      ),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      message(
        Message.SucceededFetchSettings({
          settings: Fixture.settings({ subtitles_enabled: true }),
        }),
      ),
      model(model => {
        expect(model.subtitleChoice._tag).toBe('Off')
      }),
      message(
        Message.SucceededFetchOnlineSubtitles({
          videoId: 'tt9000001:1:3',
          subtitles: [Fixture.onlineSubtitle],
        }),
      ),
      model(model => {
        expect(model.subtitleChoice).toEqual(
          SubtitleChoice.Online({ subtitle: Fixture.onlineSubtitle }),
        )
        expect(model.subtitleStatus).toBe('Loading')
      }),
      message(Message.LoadedSubtitleTrack()),
      model(model => {
        expect(model.subtitleStatus).toBe('Shown')
      }),
    )
  })

  test('with no online subtitles, an embedded track in a preferred language is used', () => {
    story(
      update,
      given(
        playing(Fixture.settings({ subtitles_enabled: true }), {
          hasChosenSubtitle: () => false,
        }),
      ),
      message(
        Message.FailedFetchOnlineSubtitles({
          videoId: 'tt9000001:1:3',
          error: 'OpenSubtitles is down',
        }),
      ),
      model(model => {
        expect(model.subtitleChoice).toMatchObject({
          _tag: 'Embedded',
          track: { index: 3 },
        })
      }),
    )
  })

  test('picking the subtitle already shown keeps its status', () => {
    const shown = SubtitleChoice.Online({ subtitle: Fixture.onlineSubtitle })
    story(
      update,
      given(
        playing(Fixture.settings(), {
          subtitleChoice: () => shown,
          subtitleStatus: () => 'Shown',
        }),
      ),
      message(Message.ClickedSubtitle({ choice: shown })),
      model(model => {
        expect(model.subtitleStatus).toBe('Shown')
      }),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      message(Message.ClickedSubtitle({ choice: SubtitleChoice.Off() })),
      model(model => {
        expect(model.subtitleStatus).toBe('Idle')
      }),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
    )
  })

  test('play and pause go through the video element', () => {
    story(
      update,
      given(playing()),
      message(Message.ClickedPlayPause()),
      Command.expectHas(PauseVideo),
      Command.resolveAll(
        [PauseVideo, Message.CompletedVideoAction()],
        [WaitToHideControls, Message.CompletedControlsDelay({ generation: 1 })],
      ),
      message(videoEvent(VideoMessage.PausedVideo())),
      Command.resolve(ReportProgress, Message.CompletedReportProgress()),
      message(Message.PressedShortcut({ shortcut: 'PlayPause' })),
      Command.expectHas(PlayVideo),
      Command.resolveAll(
        [PlayVideo, Message.CompletedVideoAction()],
        [WaitToHideControls, Message.CompletedControlsDelay({ generation: 1 })],
      ),
    )
  })

  test('skipping stays inside the video', () => {
    story(
      update,
      given(playing(Fixture.settings(), { positionSecs: () => 4 })),
      message(Message.ClickedSkip({ secs: -10 })),
      model(model => {
        expect(model.positionSecs).toBe(0)
      }),
      Command.expectHas(SeekVideo({ positionSecs: 0 })),
      Command.resolveAll(
        [SeekVideo, Message.CompletedVideoAction()],
        [WaitToHideControls, Message.CompletedControlsDelay({ generation: 1 })],
      ),
    )
  })

  test('scrubbing shows the target, and letting go seeks', () => {
    story(
      update,
      given(playing()),
      message(Message.InputScrub({ value: '1200' })),
      model(model => {
        expect(model.maybeScrubSecs).toEqual(Option.some(1200))
      }),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      message(Message.ChangedScrub({ value: '1200' })),
      model(model => {
        expect(model.maybeScrubSecs).toEqual(Option.none())
        expect(model.positionSecs).toBe(1200)
      }),
      Command.expectHas(SeekVideo({ positionSecs: 1200 })),
      Command.resolveAll(
        [SeekVideo, Message.CompletedVideoAction()],
        [WaitToHideControls, Message.CompletedControlsDelay({ generation: 1 })],
      ),
    )
  })

  test('a tap with touch toggles the controls instead of pausing', () => {
    story(
      update,
      given(playing()),
      message(Message.TappedSurface({ pointerType: 'touch' })),
      model(model => {
        expect(model.areControlsVisible).toBe(false)
      }),
      Command.expectNone(),
    )
  })

  test('Back leaves for the title page when there is no history', () => {
    story(
      update,
      given(playing()),
      message(Message.ClickedBack()),
      Command.expectExact(
        LeavePlayer({ fallbackHref: '/title/series/tt9000001' }),
      ),
      Command.resolve(LeavePlayer, Message.CompletedNavigation()),
    )
  })

  test('retrying resumes from where playback stopped', () => {
    story(
      update,
      given(
        playing(Fixture.settings(), {
          positionSecs: () => 820,
          phase: () =>
            Phase.Failed({
              error: 'The stream stopped.',
              maybeSession: Option.some(Fixture.session()),
            }),
        }),
      ),
      message(Message.ClickedRetry()),
      model(model => {
        expect(model.generation).toBe(2)
        expect(model.maybeStartSecs).toEqual(Option.some(820))
      }),
      Command.expectExact(CloseSession, StartPlayback, FetchOnlineSubtitles),
      Command.resolveAll(
        [CloseSession, Message.CompletedReportProgress()],
        [
          StartPlayback,
          Message.FailedStartPlayback({ generation: 2, error: 'still down' }),
        ],
        [
          FetchOnlineSubtitles,
          Message.SucceededFetchOnlineSubtitles({
            videoId: 'tt9000001:1:3',
            subtitles: [],
          }),
        ],
      ),
    )
  })
})
