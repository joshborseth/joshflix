import { Array, Option } from 'effect'
import { Command, given, message, model, story } from 'foldkit/story'
import { describe, expect, test } from 'vitest'

import * as Fixture from '../test/fixture'
import {
  FetchBrowseFeaturedPlay,
  FetchCatalog,
  FetchFeed,
  FetchGenres,
  Message,
  init,
  load,
  update,
} from './browse'

const page = (count: number, offset = 0) =>
  Array.makeBy(count, index =>
    Fixture.preview(
      `tt7${String(offset + index).padStart(6, '0')}`,
      `Film ${offset + index}`,
    ),
  )

const popular = (skip: number) => ({
  sort: 'Popular' as const,
  maybeGenre: Option.none<string>(),
  skip,
})

describe('browse', () => {
  test('entering loads the feed for this kind, the genres and the first page', () => {
    const result = load(init('movie', 2026))
    expect(result.model.feed._tag).toBe('Loading')
    expect(result.commands).toMatchObject([
      { name: FetchFeed.name, args: { kind: 'movie' } },
      { name: FetchGenres.name },
      {
        name: FetchCatalog.name,
        args: { kind: 'movie', query: popular(0) },
      },
    ])
  })

  test('the featured title gets its play target', () => {
    const featured = Fixture.preview('tt8000009', 'Bright Field')
    const withBackground = {
      ...featured,
      maybeBackground: Option.some('bg.jpg'),
    }
    story(
      update,
      given(load(init('movie', 2026)).model),
      message(
        Message.SucceededFetchFeed({
          feed: {
            ...Fixture.homeFeed,
            rows: [{ ...Fixture.homeFeed.rows[0]!, items: [withBackground] }],
          },
        }),
      ),
      Command.expectExact(FetchBrowseFeaturedPlay),
      Command.resolve(
        FetchBrowseFeaturedPlay,
        Message.FailedFetchFeaturedPlay({ error: 'offline' }),
      ),
    )
  })

  test('New sorts by year and filters to the current year', () => {
    story(
      update,
      given(init('series', 2026)),
      message(Message.SelectedSort({ sort: 'New' })),
      model(model => {
        expect(model.discover.paging._tag).toBe('LoadingFirst')
      }),
      Command.expectExact(
        FetchCatalog({
          kind: 'series',
          query: { sort: 'New', maybeGenre: Option.none(), skip: 0 },
          maybeCatalogGenre: Option.some('2026'),
        }),
      ),
      Command.resolve(
        FetchCatalog,
        Message.SucceededFetchCatalog({
          query: { sort: 'New', maybeGenre: Option.none(), skip: 0 },
          items: page(3),
        }),
      ),
      model(model => {
        expect(model.discover.items).toHaveLength(3)
        expect(model.discover.paging).toMatchObject({
          _tag: 'Ready',
          hasMore: false,
        })
      }),
    )
  })

  test('results for an earlier sort are dropped', () => {
    story(
      update,
      given(init('movie', 2026)),
      message(Message.SelectedSort({ sort: 'TopRated' })),
      Command.resolve(
        FetchCatalog,
        Message.SucceededFetchCatalog({ query: popular(0), items: page(5) }),
      ),
      model(model => {
        expect(model.discover.items).toHaveLength(0)
        expect(model.discover.paging._tag).toBe('LoadingFirst')
      }),
    )
  })

  test('a full page offers more, and the next page appends', () => {
    story(
      update,
      given(init('movie', 2026)),
      message(
        Message.SucceededFetchCatalog({ query: popular(0), items: page(100) }),
      ),
      model(model => {
        expect(model.discover.paging).toMatchObject({
          _tag: 'Ready',
          hasMore: true,
        })
      }),
      message(Message.EnteredDiscoverEnd()),
      model(model => {
        expect(model.discover.paging._tag).toBe('LoadingMore')
      }),
      Command.expectExact(
        FetchCatalog({
          kind: 'movie',
          query: popular(100),
          maybeCatalogGenre: Option.none(),
        }),
      ),
      Command.resolve(
        FetchCatalog,
        Message.SucceededFetchCatalog({
          query: popular(100),
          items: page(20, 100),
        }),
      ),
      model(model => {
        expect(model.discover.items).toHaveLength(120)
        expect(model.discover.paging).toMatchObject({
          _tag: 'Ready',
          hasMore: false,
        })
      }),
    )
  })
})
