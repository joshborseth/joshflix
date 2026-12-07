import clsx from 'clsx'
import {
  Array,
  Duration,
  Effect,
  Option,
  Result,
  Schema,
  String,
  pipe,
} from 'effect'
import { AsyncData, Command, Dom, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { replaceUrl } from 'foldkit/navigation'
import { modifyFields } from 'foldkit/struct'

import { Input } from '@foldkit/ui'

import { CardSubject } from '../domain/cardSubject'
import { MetaPreview, SearchResults } from '../domain/media'
import {
  clearRecentSearches,
  fetchCatalog,
  fetchRecentSearches,
  recordSearch,
  searchTitles,
} from '../endpoint'
import { type SearchRoute, searchRouter } from '../route'
import { posterCard } from '../view/card'
import { emptyStateView, spinnerView } from '../view/feedback'
import * as Icon from '../view/icon'
import { gridView } from '../view/row'
import { titleSubject } from './feed'

/** Live search with a short pause after typing, recent searches and popular
 *  titles before anything is typed. The query lives in the URL (`?q=`) so
 *  Back from a title returns to the same results. */

const TYPING_PAUSE = Duration.millis(300)
const POPULAR_PER_KIND = 18
export const SEARCH_INPUT_ID = 'search-input'

// MODEL

export const SearchOutcome = Schema.Struct({
  query: Schema.String,
  results: SearchResults,
})
export type SearchOutcome = typeof SearchOutcome.Type

export const ResultsAsyncData = AsyncData.Schema(SearchOutcome, Schema.String)
export const RecentAsyncData = AsyncData.Schema(
  Schema.Array(Schema.String),
  Schema.String,
)
export const PopularAsyncData = AsyncData.Schema(
  Schema.Array(MetaPreview),
  Schema.String,
)

export const Model = Schema.Struct({
  query: Schema.String,
  typingGeneration: Schema.Number,
  results: ResultsAsyncData.schema,
  recent: RecentAsyncData.schema,
  popular: PopularAsyncData.schema,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  UpdatedQuery: { value: Schema.String },
  ClickedClearQuery: {},
  CompletedWaitForTypingPause: { generation: Schema.Number },
  SucceededSearchTitles: { query: Schema.String, results: SearchResults },
  FailedSearchTitles: { query: Schema.String, error: Schema.String },
  SucceededFetchRecentSearches: { queries: Schema.Array(Schema.String) },
  FailedFetchRecentSearches: { error: Schema.String },
  SucceededFetchPopular: { items: Schema.Array(MetaPreview) },
  FailedFetchPopular: { error: Schema.String },
  ClickedRecentSearch: { query: Schema.String },
  ClickedClearRecentSearches: {},
  SucceededClearRecentSearches: {},
  FailedClearRecentSearches: { error: Schema.String },
  ClickedResult: {},
  SucceededRecordSearch: { queries: Schema.Array(Schema.String) },
  FailedRecordSearch: { error: Schema.String },
  CompletedReplaceSearchUrl: {},
  CompletedFocusSearchInput: {},
  ClickedCardMenu: { subject: CardSubject },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedCardMenu: { subject: CardSubject },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const init = (): Model => ({
  query: '',
  typingGeneration: 0,
  results: ResultsAsyncData.Idle(),
  recent: RecentAsyncData.Idle(),
  popular: PopularAsyncData.Idle(),
})

// COMMAND

export const WaitForTypingPause = Command.define('WaitForTypingPause', {
  args: { generation: Schema.Number },
  messages: [Message.CompletedWaitForTypingPause],
  execute: ({ generation }) =>
    Effect.sleep(TYPING_PAUSE).pipe(
      Effect.as(Message.CompletedWaitForTypingPause({ generation })),
    ),
})

export const SearchTitles = Command.define('SearchTitles', {
  args: { query: Schema.String },
  messages: [Message.SucceededSearchTitles, Message.FailedSearchTitles],
  execute: ({ query }) =>
    searchTitles(query).pipe(
      Effect.map(results => Message.SucceededSearchTitles({ query, results })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedSearchTitles({ query, error })),
      ),
    ),
})

export const FetchRecentSearches = Command.define('FetchRecentSearches', {
  messages: [
    Message.SucceededFetchRecentSearches,
    Message.FailedFetchRecentSearches,
  ],
  execute: fetchRecentSearches.pipe(
    Effect.map(queries => Message.SucceededFetchRecentSearches({ queries })),
    Effect.catch(error =>
      Effect.succeed(Message.FailedFetchRecentSearches({ error })),
    ),
  ),
})

export const FetchPopular = Command.define('FetchPopular', {
  messages: [Message.SucceededFetchPopular, Message.FailedFetchPopular],
  execute: Effect.all(
    [
      fetchCatalog('movie', 'top', Option.none(), 0),
      fetchCatalog('series', 'top', Option.none(), 0),
    ],
    { concurrency: 2 },
  ).pipe(
    Effect.map(([movies, series]) =>
      Message.SucceededFetchPopular({
        items: Array.flatten(
          Array.zipWith(
            Array.take(movies, POPULAR_PER_KIND),
            Array.take(series, POPULAR_PER_KIND),
            (movie, show) => [movie, show],
          ),
        ),
      }),
    ),
    Effect.catch(error =>
      Effect.succeed(Message.FailedFetchPopular({ error })),
    ),
  ),
})

export const ClearRecentSearches = Command.define('ClearRecentSearches', {
  messages: [
    Message.SucceededClearRecentSearches,
    Message.FailedClearRecentSearches,
  ],
  execute: clearRecentSearches.pipe(
    Effect.as(Message.SucceededClearRecentSearches()),
    Effect.catch(error =>
      Effect.succeed(Message.FailedClearRecentSearches({ error })),
    ),
  ),
})

export const RecordSearch = Command.define('RecordSearch', {
  args: { query: Schema.String },
  messages: [Message.SucceededRecordSearch, Message.FailedRecordSearch],
  execute: ({ query }) =>
    recordSearch(query).pipe(
      Effect.map(queries => Message.SucceededRecordSearch({ queries })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedRecordSearch({ error })),
      ),
    ),
})

export const ReplaceSearchUrl = Command.define('ReplaceSearchUrl', {
  args: { maybeQuery: Schema.Option(Schema.String) },
  messages: [Message.CompletedReplaceSearchUrl],
  execute: ({ maybeQuery }) =>
    replaceUrl(searchRouter({ maybeQuery })).pipe(
      Effect.as(Message.CompletedReplaceSearchUrl()),
    ),
})

export const FocusSearchInput = Command.define('FocusSearchInput', {
  messages: [Message.CompletedFocusSearchInput],
  execute: Dom.focus(`#${SEARCH_INPUT_ID}`).pipe(
    Effect.ignore,
    Effect.as(Message.CompletedFocusSearchInput()),
  ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

const trimmedQuery = (model: Model): string => model.query.trim()

const startSearch = (model: Model, query: string): UpdateReturn => ({
  model: modifyFields(model, {
    query: () => query,
    results: results =>
      Option.getOrElse(AsyncData.revalidateOrLoad(results), () => results),
  }),
  commands: [
    SearchTitles({ query }),
    ReplaceSearchUrl({ maybeQuery: Option.some(query) }),
  ],
})

const loadSuggestions = (model: Model): Update.Return<Model, Message> => {
  const maybeRecent = AsyncData.revalidateOrLoad(model.recent)
  const maybePopular = AsyncData.loadIfMissing(model.popular)
  return {
    model: modifyFields(model, {
      recent: recent => Option.getOrElse(maybeRecent, () => recent),
      popular: popular => Option.getOrElse(maybePopular, () => popular),
    }),
    commands: [
      ...Array.fromOption(Option.as(maybeRecent, FetchRecentSearches())),
      ...Array.fromOption(Option.as(maybePopular, FetchPopular())),
    ],
  }
}

/** Entering Search, or the URL's query changing under it. */
export const enter = (
  model: Model,
  route: SearchRoute,
): Update.Return<Model, Message> => {
  const routeQuery = Option.getOrElse(route.maybeQuery, () => '').trim()
  const suggestions = loadSuggestions(model)
  const focus = [FocusSearchInput()]

  if (routeQuery === trimmedQuery(model)) {
    return {
      model: suggestions.model,
      commands: [...(suggestions.commands ?? []), ...focus],
    }
  }
  if (String.isEmpty(routeQuery)) {
    return {
      model: modifyFields(suggestions.model, {
        query: () => '',
        results: () => ResultsAsyncData.Idle(),
      }),
      commands: [...(suggestions.commands ?? []), ...focus],
    }
  }
  return {
    model: modifyFields(suggestions.model, {
      query: () => routeQuery,
      results: results =>
        Option.getOrElse(AsyncData.revalidateOrLoad(results), () => results),
    }),
    commands: [
      ...(suggestions.commands ?? []),
      SearchTitles({ query: routeQuery }),
    ],
  }
}

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    UpdatedQuery: ({ value }) => {
      const generation = model.typingGeneration + 1
      const nextModel = modifyFields(model, {
        query: () => value,
        typingGeneration: () => generation,
      })
      if (String.isEmpty(value.trim())) {
        return {
          model: modifyFields(nextModel, {
            results: () => ResultsAsyncData.Idle(),
          }),
          commands: [ReplaceSearchUrl({ maybeQuery: Option.none() })],
        }
      }
      return {
        model: nextModel,
        commands: [WaitForTypingPause({ generation })],
      }
    },

    ClickedClearQuery: () => ({
      model: modifyFields(model, {
        query: () => '',
        typingGeneration: generation => generation + 1,
        results: () => ResultsAsyncData.Idle(),
      }),
      commands: [
        ReplaceSearchUrl({ maybeQuery: Option.none() }),
        FocusSearchInput(),
      ],
    }),

    CompletedWaitForTypingPause: ({ generation }) => {
      const query = trimmedQuery(model)
      if (generation !== model.typingGeneration || String.isEmpty(query)) {
        return { model }
      }
      return startSearch(model, query)
    },

    SucceededSearchTitles: ({ query, results }) =>
      query === trimmedQuery(model)
        ? {
            model: modifyFields(model, {
              results: () =>
                ResultsAsyncData.Success({ data: { query, results } }),
            }),
          }
        : { model },

    FailedSearchTitles: ({ query, error }) =>
      query === trimmedQuery(model)
        ? {
            model: modifyFields(model, {
              results: results => AsyncData.settle(results, Result.fail(error)),
            }),
          }
        : { model },

    SucceededFetchRecentSearches: ({ queries }) => ({
      model: modifyFields(model, {
        recent: () => RecentAsyncData.Success({ data: queries }),
      }),
    }),

    FailedFetchRecentSearches: ({ error }) => ({
      model: modifyFields(model, {
        recent: recent => AsyncData.settle(recent, Result.fail(error)),
      }),
    }),

    SucceededFetchPopular: ({ items }) => ({
      model: modifyFields(model, {
        popular: () => PopularAsyncData.Success({ data: items }),
      }),
    }),

    FailedFetchPopular: ({ error }) => ({
      model: modifyFields(model, {
        popular: popular => AsyncData.settle(popular, Result.fail(error)),
      }),
    }),

    ClickedRecentSearch: ({ query }) =>
      startSearch(
        modifyFields(model, { typingGeneration: generation => generation + 1 }),
        query,
      ),

    ClickedClearRecentSearches: () => ({
      model,
      commands: [ClearRecentSearches()],
    }),

    SucceededClearRecentSearches: () => ({
      model: modifyFields(model, {
        recent: () => RecentAsyncData.Success({ data: [] }),
      }),
    }),

    FailedClearRecentSearches: ({ error }) => ({
      model: modifyFields(model, {
        recent: recent => AsyncData.settle(recent, Result.fail(error)),
      }),
    }),

    ClickedResult: () => {
      const query = trimmedQuery(model)
      return String.isEmpty(query)
        ? { model }
        : { model, commands: [RecordSearch({ query })] }
    },

    SucceededRecordSearch: ({ queries }) => ({
      model: modifyFields(model, {
        recent: () => RecentAsyncData.Success({ data: queries }),
      }),
    }),

    FailedRecordSearch: () => ({ model }),

    CompletedReplaceSearchUrl: () => ({ model }),

    CompletedFocusSearchInput: () => ({ model }),

    ClickedCardMenu: ({ subject }) => ({
      model,
      outMessage: OutMessage.RequestedCardMenu({ subject }),
    }),
  })

// VIEW

const searchFieldView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Input.view(
    {
      id: SEARCH_INPUT_ID,
      value: model.query,
      type: 'search',
      placeholder: 'Movies and shows',
      onInput: value => Message.UpdatedQuery({ value }),
      toView: attributes =>
        h.div(
          [h.Class('relative')],
          [
            h.label([...attributes.label, h.Class('sr-only')], ['Search']),
            h.span(
              [
                h.Class(
                  'pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-faint',
                ),
              ],
              [Icon.search('size-5')],
            ),
            h.input([
              ...attributes.input,
              h.Autocomplete('off'),
              h.Autocorrect('off'),
              h.Spellcheck(false),
              h.EnterKeyHint('search'),
              h.Class(
                'w-full rounded-2xl bg-surface-2 py-3.5 pr-12 pl-12 text-base text-ink ring-1 ring-line placeholder:text-faint focus:ring-2 focus:ring-accent focus:outline-none [&::-webkit-search-cancel-button]:hidden',
              ),
            ]),
            String.isEmpty(model.query)
              ? h.empty
              : h.button(
                  [
                    h.Type('button'),
                    h.AriaLabel('Clear search'),
                    h.OnClick(Message.ClickedClearQuery()),
                    h.Class(
                      'absolute top-1/2 right-3 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted hover:bg-surface-3 hover:text-ink',
                    ),
                  ],
                  [Icon.close('size-4')],
                ),
          ],
        ),
    },
    h,
  )

const resultCardsView = (
  items: ReadonlyArray<MetaPreview>,
  isRecording: boolean,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  Array.map(items, preview =>
    posterCard(
      preview,
      'Grid',
      {
        onMenu: Message.ClickedCardMenu({ subject: titleSubject(preview) }),
        maybeOnOpen: Option.liftPredicate(
          Message.ClickedResult(),
          () => isRecording,
        ),
      },
      h,
    ),
  )

const resultSectionView = (
  title: string,
  items: ReadonlyArray<MetaPreview>,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  Array.match(items, {
    onEmpty: () => [],
    onNonEmpty: nonEmptyItems => [
      h.keyed('section')(
        title,
        [h.AriaLabel(title), h.Class('flex flex-col gap-4')],
        [
          h.h2([h.Class('text-lg font-semibold text-ink')], [title]),
          gridView(resultCardsView(nonEmptyItems, true, h), h),
        ],
      ),
    ],
  })

const outcomeView = (
  outcome: SearchOutcome,
  isRefreshing: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.AriaLive('polite'),
      h.Class(
        clsx('flex flex-col gap-10 transition-opacity', {
          'opacity-60': isRefreshing,
        }),
      ),
    ],
    Array.match(
      [
        ...resultSectionView('Movies', outcome.results.movies, h),
        ...resultSectionView('Shows', outcome.results.series, h),
      ],
      {
        onEmpty: () => [
          emptyStateView(
            `Nothing found for “${outcome.query}”`,
            'Try another title, or check the spelling.',
            h,
          ),
        ],
        onNonEmpty: sections => sections,
      },
    ),
  )

const recentView = (model: Model, h: HtmlBuilder<Message>): Html =>
  pipe(
    AsyncData.getData(model.recent),
    Option.filter(Array.isReadonlyArrayNonEmpty),
    Option.match({
      onNone: () => h.empty,
      onSome: queries =>
        h.section(
          [h.AriaLabel('Recent searches'), h.Class('flex flex-col gap-3')],
          [
            h.div(
              [h.Class('flex items-center justify-between')],
              [
                h.h2(
                  [h.Class('text-lg font-semibold text-ink')],
                  ['Recent searches'],
                ),
                h.button(
                  [
                    h.Type('button'),
                    h.OnClick(Message.ClickedClearRecentSearches()),
                    h.Class('text-sm text-muted hover:text-ink'),
                  ],
                  ['Clear'],
                ),
              ],
            ),
            h.ul(
              [h.Class('flex flex-wrap gap-2')],
              Array.map(queries, query =>
                h.keyed('li')(
                  query,
                  [],
                  [
                    h.button(
                      [
                        h.Type('button'),
                        h.OnClick(Message.ClickedRecentSearch({ query })),
                        h.Class(
                          'inline-flex items-center gap-2 rounded-full bg-surface px-4 py-2 text-sm text-ink ring-1 ring-line hover:bg-surface-2',
                        ),
                      ],
                      [Icon.search('size-3.5 text-faint'), query],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
    }),
  )

const popularView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.match(model.popular, {
    onIdle: () => h.empty,
    onLoading: () =>
      h.div(
        [h.Class('grid place-items-center py-12')],
        [spinnerView('size-6', h)],
      ),
    onFailure: () => h.empty,
    onRefreshing: items => popularGridView(items, h),
    onStale: ({ data }) => popularGridView(data, h),
    onSuccess: items => popularGridView(items, h),
  })

const popularGridView = (
  items: ReadonlyArray<MetaPreview>,
  h: HtmlBuilder<Message>,
): Html =>
  h.section(
    [h.AriaLabel('Popular'), h.Class('flex flex-col gap-4')],
    [
      h.h2([h.Class('text-lg font-semibold text-ink')], ['Popular right now']),
      gridView(resultCardsView(items, false, h), h),
    ],
  )

const resultsView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.match(model.results, {
    onIdle: () =>
      h.div(
        [h.Class('flex flex-col gap-10')],
        [recentView(model, h), popularView(model, h)],
      ),
    onLoading: () =>
      h.div(
        [h.Class('grid place-items-center py-16')],
        [spinnerView('size-8', h)],
      ),
    onFailure: error =>
      h.p(
        [h.Role('alert'), h.Class('py-12 text-center text-sm text-danger')],
        [error],
      ),
    onRefreshing: outcome => outcomeView(outcome, true, h),
    onStale: ({ data, error }) =>
      h.div(
        [],
        [
          h.p([h.Role('alert'), h.Class('mb-4 text-sm text-danger')], [error]),
          outcomeView(data, false, h),
        ],
      ),
    onSuccess: outcome => outcomeView(outcome, false, h),
  })

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [h.Class('flex flex-col gap-8 px-4 pt-6 pb-12 sm:px-8 sm:pt-10 lg:px-12')],
    [
      h.h1(
        [h.Class('text-2xl font-bold tracking-tight text-ink sm:text-3xl')],
        ['Search'],
      ),
      h.div([h.Class('max-w-2xl')], [searchFieldView(model, h)]),
      resultsView(model, h),
    ],
  ),
)
