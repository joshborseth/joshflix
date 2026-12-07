import { Option } from 'effect'
import {
  Command,
  Mount,
  click,
  expect,
  given,
  inside,
  role,
  scene,
  text,
} from 'foldkit/scene'
import { modifyFields } from 'foldkit/struct'
import { describe, test } from 'vitest'

import { AppRoute } from '../route'
import * as Fixture from '../test/fixture'
import {
  FetchOnlineSubtitles,
  FetchPlayerSettings,
  Message,
  type Model,
  OnlineSubtitlesAsyncData,
  Phase,
  StartPlayback,
  SwitchAudio,
  WaitToHideControls,
  enter,
  init,
  update,
  view,
} from './player'
import { AttachStream, VideoMessage } from './playerVideo'

const route = AppRoute.Watch({
  kind: 'series',
  videoId: 'tt9000001:1:3',
  maybeSource: Option.none(),
  maybeStart: Option.none(),
})

const entered = (): Model => enter(init(Fixture.caps), route).model

const playing = (positionSecs = 600): Model =>
  modifyFields(entered(), {
    phase: () => Phase.Playing({ session: Fixture.session() }),
    maybeStream: () =>
      Option.some({ hlsUrl: '/hls/session-1/a0/index.m3u8', startSecs: 600 }),
    maybeSettings: () => Option.some(Fixture.settings()),
    onlineSubtitles: () =>
      OnlineSubtitlesAsyncData.Success({ data: [Fixture.onlineSubtitle] }),
    hasChosenSubtitle: () => true,
    positionSecs: () => positionSecs,
    durationSecs: () => 2400,
    isBuffering: () => false,
  })

/** The video element's Mount maps its events into player Messages, so it
 *  is matched by an instance (name and args) and resolved with the mapped
 *  Message. */
const resolveVideo = Mount.resolve(
  AttachStream({
    sessionId: 'session-1',
    hlsUrl: '/hls/session-1/a0/index.m3u8',
    startSecs: 600,
    fallbackDurationSecs: 2400,
    mediaTitle: 'The Tide',
    mediaArtist: 'Harbor Lights · S1 E3',
    maybeArtwork: Option.none(),
  }),
  Message.ReceivedVideoEvent({
    event: VideoMessage.LoadedVideo({ durationSecs: 2400 }),
  }),
)

describe('player screen', () => {
  test('preparing shows the server status and the download progress', () => {
    scene(
      { update, view },
      given(
        modifyFields(entered(), {
          phase: () =>
            Phase.Preparing({
              session: Fixture.session({
                state: 'resolving',
                status: 'Real-Debrid is downloading',
                progress: 42,
                hls_url: null,
              }),
            }),
        }),
      ),
      expect(text('Real-Debrid is downloading')).toExist(),
      expect(role('progressbar', { name: 'Real-Debrid download' })).toHaveAttr(
        'aria-valuenow',
        '42',
      ),
    )
  })

  test('a failure offers a retry and another source', () => {
    scene(
      { update, view },
      given(
        modifyFields(entered(), {
          phase: () =>
            Phase.Failed({
              error: 'This source could not be played.',
              maybeSession: Option.none(),
            }),
        }),
      ),
      expect(text('This source could not be played.')).toExist(),
      expect(role('link', { name: /Pick another source/ })).toHaveAttr(
        'href',
        '/title/series/tt9000001?pick=tt9000001%3A1%3A3',
      ),
      click(role('button', { name: /Try again/ })),
      Command.expectExact(
        StartPlayback,
        FetchOnlineSubtitles,
        FetchPlayerSettings,
      ),
      Command.resolveAll(
        [
          FetchPlayerSettings,
          Message.FailedFetchSettings({ error: 'offline' }),
        ],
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
      expect(text('still down')).toExist(),
    )
  })

  test('playing shows the title, the position and the track menus', () => {
    scene(
      { update, view },
      given(playing()),
      resolveVideo,
      expect(text('Harbor Lights')).toExist(),
      expect(role('slider', { name: 'Seek' })).toHaveValue('600'),
      click(role('button', { name: 'Subtitles' })),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      inside(
        role('menu'),
        expect(role('menuitemradio', { name: 'Off' })).toHaveAttr(
          'aria-checked',
          'true',
        ),
        expect(role('menuitemradio', { name: /English/ })).toExist(),
      ),
      click(role('button', { name: 'Audio' })),
      Command.resolve(
        WaitToHideControls,
        Message.CompletedControlsDelay({ generation: 1 }),
      ),
      click(role('menuitemradio', { name: /French/ })),
      Command.expectExact(
        SwitchAudio({ generation: 1, sessionId: 'session-1', index: 2 }),
      ),
      Command.resolve(
        SwitchAudio,
        Message.FailedSwitchAudio({ generation: 1, error: 'ffmpeg failed' }),
      ),
      expect(text(/ffmpeg failed/)).toExist(),
    )
  })

  test('near the end the next episode is offered with a countdown', () => {
    scene(
      { update, view },
      given(playing(2370)),
      resolveVideo,
      expect(text('Next episode in 30 s')).toExist(),
      expect(text('S1 E4 · Low Water')).toExist(),
      expect(role('link', { name: /Play now/ })).toHaveAttr(
        'href',
        '/watch/series/tt9000001:1:4',
      ),
      click(role('button', { name: 'Dismiss' })),
      expect(text('Next episode in 30 s')).toBeAbsent(),
    )
  })
})
