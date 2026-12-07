import { Option } from 'effect'
import {
  Command,
  click,
  expect,
  given,
  role,
  scene,
  text,
  type,
} from 'foldkit/scene'
import { modifyFields } from 'foldkit/struct'
import { describe, test } from 'vitest'

import * as Fixture from '../test/fixture'
import {
  Message,
  RecentAsyncData,
  RecordSearch,
  ReplaceSearchUrl,
  SearchTitles,
  WaitForTypingPause,
  init,
  update,
  view,
} from './search'

const withRecent = (queries: ReadonlyArray<string>) =>
  modifyFields(init(), {
    recent: () => RecentAsyncData.Success({ data: queries }),
  })

describe('search', () => {
  test('typing searches once the viewer pauses, ignoring earlier pauses', () => {
    scene(
      { update, view },
      given(withRecent([])),
      type(role('searchbox'), 'ha'),
      Command.expectExact(WaitForTypingPause({ generation: 1 })),
      Command.resolve(
        WaitForTypingPause,
        Message.CompletedWaitForTypingPause({ generation: 0 }),
      ),
      Command.expectNone(),
      type(role('searchbox'), 'har'),
      Command.resolve(
        WaitForTypingPause({ generation: 2 }),
        Message.CompletedWaitForTypingPause({ generation: 2 }),
      ),
      Command.expectExact(
        SearchTitles({ query: 'har' }),
        ReplaceSearchUrl({ maybeQuery: Option.some('har') }),
      ),
      Command.resolveAll(
        [
          SearchTitles,
          Message.SucceededSearchTitles({
            query: 'har',
            results: Fixture.searchResults,
          }),
        ],
        [ReplaceSearchUrl, Message.CompletedReplaceSearchUrl()],
      ),
      expect(role('link', { name: /Harvest Moon/ })).toHaveAttr(
        'href',
        '/title/movie/tt8000003',
      ),
    )
  })

  test('opening a result records the search', () => {
    scene(
      { update, view },
      given(withRecent([])),
      type(role('searchbox'), 'har'),
      Command.resolve(
        WaitForTypingPause,
        Message.CompletedWaitForTypingPause({ generation: 1 }),
      ),
      Command.resolveAll(
        [
          SearchTitles,
          Message.SucceededSearchTitles({
            query: 'har',
            results: Fixture.searchResults,
          }),
        ],
        [ReplaceSearchUrl, Message.CompletedReplaceSearchUrl()],
      ),
      click(role('link', { name: /Harvest Moon/ })),
      Command.expectExact(RecordSearch({ query: 'har' })),
      Command.resolve(
        RecordSearch,
        Message.SucceededRecordSearch({ queries: ['har'] }),
      ),
    )
  })

  test('a recent search runs again with one tap', () => {
    scene(
      { update, view },
      given(withRecent(['night train'])),
      expect(text('Recent searches')).toExist(),
      click(role('button', { name: 'night train' })),
      Command.expectExact(
        SearchTitles({ query: 'night train' }),
        ReplaceSearchUrl({ maybeQuery: Option.some('night train') }),
      ),
      Command.resolveAll(
        [
          SearchTitles,
          Message.SucceededSearchTitles({
            query: 'night train',
            results: { movies: [], series: [] },
          }),
        ],
        [ReplaceSearchUrl, Message.CompletedReplaceSearchUrl()],
      ),
      expect(text('Nothing found for “night train”')).toExist(),
    )
  })
})
