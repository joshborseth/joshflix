import { Option } from 'effect'
import {
  Command,
  Mount,
  all,
  click,
  expect,
  expectAll,
  expectOutMessage,
  given,
  inside,
  role,
  scene,
  text,
} from 'foldkit/scene'
import { modifyFields } from 'foldkit/struct'
import { describe, test } from 'vitest'

import * as Dialog from '@foldkit/ui/dialog'

import { CardSubject } from '../domain/cardSubject'
import { AppRoute } from '../route'
import * as SourcePicker from '../sourcePicker'
import * as Fixture from '../test/fixture'
import {
  ChangeLibrary,
  ChangeWatched,
  FetchTitle,
  Message,
  OutMessage,
  TitleAsyncData,
  enter,
  init,
  update,
  view,
} from './title'

const FETCHED_AT_MS = Date.parse('2026-12-01T00:00:00Z')

const loaded = (page = Fixture.seriesPage()) =>
  modifyFields(
    enter(
      init(Fixture.caps),
      AppRoute.Title({
        kind: 'series',
        id: 'tt9000001',
        maybePick: Option.none(),
      }),
    ).model,
    {
      title: () =>
        TitleAsyncData.Success({ data: { page, fetchedAtMs: FETCHED_AT_MS } }),
    },
  )

const episodeVideo = (season: number, episode: number) => ({
  kind: 'series' as const,
  metaId: 'tt9000001',
  maybeSeason: Option.some(season),
  maybeEpisode: Option.some(episode),
})

describe('title page', () => {
  test('a failed load can be retried', () => {
    scene(
      { update, view },
      given(
        modifyFields(loaded(), {
          title: () =>
            TitleAsyncData.Failure({ error: 'The server is offline.' }),
        }),
      ),
      expect(text('The server is offline.')).toExist(),
      click(role('button', { name: 'Try again' })),
      Command.expectExact(FetchTitle({ kind: 'series', id: 'tt9000001' })),
      Command.resolve(
        FetchTitle,
        Message.SucceededFetchTitle({
          kind: 'series',
          id: 'tt9000001',
          page: Fixture.seriesPage(),
          fetchedAtMs: FETCHED_AT_MS,
        }),
      ),
      expect(role('heading', { name: 'Harbor Lights' })).toExist(),
    )
  })

  test('the play button resumes where the viewer stopped', () => {
    scene(
      { update, view },
      given(loaded()),
      expect(role('heading', { name: 'Harbor Lights' })).toExist(),
      expect(role('link', { name: /Resume S1 E3/ })).toHaveAttr(
        'href',
        '/watch/series/tt9000001:1:3',
      ),
      expect(role('link', { name: /Start over/ })).toHaveAttr(
        'href',
        '/watch/series/tt9000001:1:3?start=0',
      ),
    )
  })

  test('seasons switch the episode list, and unaired episodes are not playable', () => {
    scene(
      { update, view },
      given(loaded()),
      expect(role('button', { name: 'Season 1' })).toHaveAttr(
        'aria-pressed',
        'true',
      ),
      expectAll(all.role('link', { name: /^Play S1 E/ })).toHaveCount(3),
      click(role('button', { name: 'Season 2' })),
      expect(role('link', { name: 'Play S2 E1 · Episode 1' })).toExist(),
      expect(role('link', { name: 'Play S2 E2 · Episode 2' })).toBeAbsent(),
      expect(text(/^Airs .*2099$/)).toExist(),
    )
  })

  test('marking an episode watched refreshes the page and tells the app', () => {
    scene(
      { update, view },
      given(loaded()),
      click(role('button', { name: 'Mark S1 E2 · Episode 2 as watched' })),
      Command.expectExact(
        ChangeWatched({ video: episodeVideo(1, 2), isWatched: true }),
      ),
      Command.resolve(ChangeWatched, Message.SucceededChangeWatched()),
      expectOutMessage(OutMessage.ChangedWatchState()),
      Command.expectExact(FetchTitle),
      Command.resolve(
        FetchTitle,
        Message.SucceededFetchTitle({
          kind: 'series',
          id: 'tt9000001',
          page: Fixture.seriesPage(),
          fetchedAtMs: FETCHED_AT_MS,
        }),
      ),
    )
  })

  test('My List toggles at once and reverts when saving fails', () => {
    scene(
      { update, view },
      given(loaded()),
      click(role('button', { name: 'My List' })),
      expect(role('button', { name: 'In My List' })).toHaveAttr(
        'aria-pressed',
        'true',
      ),
      Command.expectExact(ChangeLibrary),
      Command.resolve(
        ChangeLibrary,
        Message.FailedChangeLibrary({ error: 'offline' }),
      ),
      expect(role('button', { name: 'My List' })).toHaveAttr(
        'aria-pressed',
        'false',
      ),
      expect(text("Couldn't change My List: offline")).toExist(),
    )
  })

  test('an episode menu asks the app to open the card menu', () => {
    scene(
      { update, view },
      given(loaded()),
      click(role('button', { name: 'More options for S1 E1 · Episode 1' })),
      expectOutMessage(
        OutMessage.RequestedCardMenu({
          subject: CardSubject.Episode({
            video: episodeVideo(1, 1),
            name: 'S1 E1 · Episode 1',
            isWatched: true,
            isFirst: true,
          }),
        }),
      ),
    )
  })

  test('Choose source lists the sources, and hidden ones on request', () => {
    scene(
      { update, view },
      given(loaded()),
      click(role('button', { name: 'Choose source' })),
      Command.expectHas(SourcePicker.FetchSources, Dialog.ShowDialog),
      Command.resolveAll(
        [
          SourcePicker.FetchSources,
          SourcePicker.Message.SucceededFetchSources({
            videoId: 'tt9000001:1:3',
            sources: Fixture.movieSources,
          }),
        ],
        [Dialog.ShowDialog, Dialog.Message.SucceededShowDialog()],
      ),
      Mount.resolve(
        Dialog.AcquireResources,
        Dialog.Message.SucceededAcquireResources(),
      ),
      inside(
        role('dialog'),
        expect(role('heading', { name: 'Choose a source' })).toExist(),
        expect(text(/S1 E3/)).toExist(),
        expect(role('link', { name: /Glass\.River\.2023\.1080p/ })).toHaveAttr(
          'href',
          '/watch/series/tt9000001:1:3?source=src-1',
        ),
        expect(role('link', { name: /2160p\.REMUX/ })).toBeAbsent(),
        click(role('button', { name: 'Show 1 hidden source' })),
        expect(text(/Dolby Vision without an HDR10 layer/)).toExist(),
      ),
    )
  })
})
