import clsx from 'clsx'
import {
  Array,
  Effect,
  Equal,
  Option,
  Queue,
  Result,
  Schema,
  Stream,
  pipe,
} from 'effect'
import { AsyncData, Command, Mount, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { Select } from '@foldkit/ui'

import { CardSubject } from '../domain/cardSubject'
import {
  Catalog,
  HomeFeed,
  MediaKind,
  MetaPreview,
  PlayTarget,
} from '../domain/media'
import {
  CATALOG_PAGE_SIZE,
  fetchCatalog,
  fetchGenres,
  fetchKindHome,
  fetchTitle,
} from '../endpoint'
import { menuOnly, posterCard } from '../view/card'
import { errorPanelView, spinnerView } from '../view/feedback'
import { heroView } from '../view/hero'
import { gridView, skeletonRowsView } from '../view/row'
import {
  FeaturedPlayAsyncData,
  FeedAsyncData,
  featuredOf,
  featuredPlayFor,
  personalRowsView,
  rowsOfKind,
  serverRowsView,
  titleSubject,
} from './feed'

/** Movies and Shows: the server's rows for one kind, then a Discover grid
 *  with sort and genre filters that loads more as it scrolls. */

// MODEL

export const Sort = Schema.Literals(['Popular', 'New', 'TopRated'])
export type Sort = typeof Sort.Type

const SORTS: ReadonlyArray<Readonly<{ sort: Sort; label: string }>> = [
  { sort: 'Popular', label: 'Popular' },
  { sort: 'New', label: 'New' },
  { sort: 'TopRated', label: 'Top rated' },
]

export const Paging = defineTaggedUnion({
  LoadingFirst: {},
  LoadingMore: {},
  Ready: { hasMore: Schema.Boolean },
  Failed: { error: Schema.String },
})
export type Paging = typeof Paging.Type

export const Discover = Schema.Struct({
  sort: Sort,
  maybeGenre: Schema.Option(Schema.String),
  items: Schema.Array(MetaPreview),
  paging: Paging,
})
export type Discover = typeof Discover.Type

export const GenresAsyncData = AsyncData.Schema(
  Schema.Array(Schema.String),
  Schema.String,
)

export const Model = Schema.Struct({
  kind: MediaKind,
  currentYear: Schema.Number,
  feed: FeedAsyncData.schema,
  featuredPlay: FeaturedPlayAsyncData.schema,
  genres: GenresAsyncData.schema,
  discover: Discover,
})
export type Model = typeof Model.Type

// MESSAGE

const CatalogQuery = Schema.Struct({
  sort: Sort,
  maybeGenre: Schema.Option(Schema.String),
  skip: Schema.Number,
})
type CatalogQuery = typeof CatalogQuery.Type

export const Message = defineMessageUnion({
  SucceededFetchFeed: { feed: HomeFeed },
  FailedFetchFeed: { error: Schema.String },
  SucceededFetchFeaturedPlay: { id: Schema.String, play: PlayTarget },
  FailedFetchFeaturedPlay: { error: Schema.String },
  SucceededFetchGenres: { genres: Schema.Array(Schema.String) },
  FailedFetchGenres: { error: Schema.String },
  SucceededFetchCatalog: {
    query: CatalogQuery,
    items: Schema.Array(MetaPreview),
  },
  FailedFetchCatalog: { query: CatalogQuery, error: Schema.String },
  SelectedSort: { sort: Sort },
  SelectedGenre: { value: Schema.String },
  EnteredDiscoverEnd: {},
  ClickedLoadMore: {},
  ClickedRetryFeed: {},
  ClickedCardMenu: { subject: CardSubject },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedCardMenu: { subject: CardSubject },
})
export type OutMessage = typeof OutMessage.Type

// INIT

const initialDiscover = (): Discover => ({
  sort: 'Popular',
  maybeGenre: Option.none(),
  items: [],
  paging: Paging.LoadingFirst(),
})

export const init = (kind: MediaKind, currentYear: number): Model => ({
  kind,
  currentYear,
  feed: FeedAsyncData.Idle(),
  featuredPlay: FeaturedPlayAsyncData.Idle(),
  genres: GenresAsyncData.Idle(),
  discover: initialDiscover(),
})

// COMMAND

const catalogOfSort = (sort: Sort): Catalog => {
  if (sort === 'New') {
    return 'year'
  }
  return sort === 'TopRated' ? 'imdbRating' : 'top'
}

export const FetchFeed = Command.define('FetchFeed', {
  args: { kind: MediaKind },
  messages: [Message.SucceededFetchFeed, Message.FailedFetchFeed],
  execute: ({ kind }) =>
    fetchKindHome(kind).pipe(
      Effect.map(feed => Message.SucceededFetchFeed({ feed })),
      Effect.catch(error => Effect.succeed(Message.FailedFetchFeed({ error }))),
    ),
})

export const FetchBrowseFeaturedPlay = Command.define(
  'FetchBrowseFeaturedPlay',
  {
    args: { preview: MetaPreview },
    messages: [
      Message.SucceededFetchFeaturedPlay,
      Message.FailedFetchFeaturedPlay,
    ],
    execute: ({ preview }) =>
      fetchTitle(preview.kind, preview.id).pipe(
        Effect.map(page =>
          Message.SucceededFetchFeaturedPlay({
            id: preview.id,
            play: page.play,
          }),
        ),
        Effect.catch(error =>
          Effect.succeed(Message.FailedFetchFeaturedPlay({ error })),
        ),
      ),
  },
)

export const FetchGenres = Command.define('FetchGenres', {
  messages: [Message.SucceededFetchGenres, Message.FailedFetchGenres],
  execute: fetchGenres.pipe(
    Effect.map(genres => Message.SucceededFetchGenres({ genres })),
    Effect.catch(error => Effect.succeed(Message.FailedFetchGenres({ error }))),
  ),
})

export const FetchCatalog = Command.define('FetchCatalog', {
  args: {
    kind: MediaKind,
    query: CatalogQuery,
    maybeCatalogGenre: Schema.Option(Schema.String),
  },
  messages: [Message.SucceededFetchCatalog, Message.FailedFetchCatalog],
  execute: ({ kind, query, maybeCatalogGenre }) =>
    fetchCatalog(
      kind,
      catalogOfSort(query.sort),
      maybeCatalogGenre,
      query.skip,
    ).pipe(
      Effect.map(items => Message.SucceededFetchCatalog({ query, items })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedFetchCatalog({ query, error })),
      ),
    ),
})

/** Reports when the end of the Discover grid scrolls into view. */
export const ObserveDiscoverEnd = Mount.defineStream('ObserveDiscoverEnd', {
  messages: [Message.EnteredDiscoverEnd],
  execute: ({ element }) =>
    Stream.callback<typeof Message.EnteredDiscoverEnd.Type>(queue =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const observer = new IntersectionObserver(
            entries => {
              if (Array.some(entries, entry => entry.isIntersecting)) {
                Queue.offerUnsafe(queue, Message.EnteredDiscoverEnd())
              }
            },
            { rootMargin: '600px 0px' },
          )
          observer.observe(element)
          return observer
        }),
        observer => Effect.sync(() => observer.disconnect()),
      ).pipe(Effect.andThen(Effect.never)),
    ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

/** The genre the catalog filters by: the current year for New. */
const catalogGenre = (model: Model, discover: Discover) =>
  discover.sort === 'New'
    ? Option.some(model.currentYear.toString())
    : discover.maybeGenre

const fetchDiscoverPage = (model: Model, discover: Discover, skip: number) =>
  FetchCatalog({
    kind: model.kind,
    query: { sort: discover.sort, maybeGenre: discover.maybeGenre, skip },
    maybeCatalogGenre: catalogGenre(model, discover),
  })

const restartDiscover = (model: Model, discover: Discover) => {
  const nextDiscover = modifyFields(discover, {
    items: () => [],
    paging: () => Paging.LoadingFirst(),
  })
  return {
    model: modifyFields(model, { discover: () => nextDiscover }),
    commands: [fetchDiscoverPage(model, nextDiscover, 0)],
  }
}

/** Entering Movies or Shows: load what is missing, refresh the rest. */
export const load = (model: Model): Update.Return<Model, Message> => {
  const maybeFeed = AsyncData.revalidateOrLoad(model.feed)
  const maybeGenres = AsyncData.loadIfMissing(model.genres)
  const isDiscoverEmpty =
    model.discover.paging._tag === 'LoadingFirst' ||
    model.discover.paging._tag === 'Failed'

  return {
    model: modifyFields(model, {
      feed: feed => Option.getOrElse(maybeFeed, () => feed),
      genres: genres => Option.getOrElse(maybeGenres, () => genres),
    }),
    commands: [
      ...Array.fromOption(
        Option.as(maybeFeed, FetchFeed({ kind: model.kind })),
      ),
      ...Array.fromOption(Option.as(maybeGenres, FetchGenres())),
      ...(isDiscoverEmpty
        ? [
            fetchDiscoverPage(
              model,
              model.discover,
              model.discover.items.length,
            ),
          ]
        : []),
    ],
  }
}

/** After a library or watch-state change: refresh the rows on screen. */
export const refresh = (model: Model): Update.Return<Model, Message> =>
  Option.match(AsyncData.revalidate(model.feed), {
    onNone: () => ({ model }),
    onSome: feed => ({
      model: modifyFields(model, { feed: () => feed }),
      commands: [FetchFeed({ kind: model.kind })],
    }),
  })

const isCurrentQuery = (discover: Discover, query: CatalogQuery): boolean =>
  discover.sort === query.sort &&
  Equal.equals(discover.maybeGenre, query.maybeGenre) &&
  discover.items.length === query.skip

const loadMore = (model: Model): UpdateReturn =>
  Paging.matchOrElse<UpdateReturn>(
    model.discover.paging,
    {
      Ready: ({ hasMore }) =>
        hasMore
          ? {
              model: modifyFields(model, {
                discover: discover =>
                  modifyFields(discover, {
                    paging: () => Paging.LoadingMore(),
                  }),
              }),
              commands: [
                fetchDiscoverPage(
                  model,
                  model.discover,
                  model.discover.items.length,
                ),
              ],
            }
          : { model },
    },
    () => ({ model }),
  )

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchFeed: ({ feed }) => ({
      model: modifyFields(model, {
        feed: () => FeedAsyncData.Success({ data: feed }),
      }),
      commands: pipe(
        featuredOf(rowsOfKind(feed.rows, model.kind)),
        Option.filter(featured =>
          Option.isNone(featuredPlayFor(featured, model.featuredPlay)),
        ),
        Option.map(preview => FetchBrowseFeaturedPlay({ preview })),
        Array.fromOption,
      ),
    }),

    FailedFetchFeed: ({ error }) => ({
      model: modifyFields(model, {
        feed: feed => AsyncData.settle(feed, Result.fail(error)),
      }),
    }),

    SucceededFetchFeaturedPlay: ({ id, play }) => ({
      model: modifyFields(model, {
        featuredPlay: () =>
          FeaturedPlayAsyncData.Success({ data: { id, play } }),
      }),
    }),

    FailedFetchFeaturedPlay: ({ error }) => ({
      model: modifyFields(model, {
        featuredPlay: featuredPlay =>
          AsyncData.settle(featuredPlay, Result.fail(error)),
      }),
    }),

    SucceededFetchGenres: ({ genres }) => ({
      model: modifyFields(model, {
        genres: () => GenresAsyncData.Success({ data: genres }),
      }),
    }),

    FailedFetchGenres: ({ error }) => ({
      model: modifyFields(model, {
        genres: genres => AsyncData.settle(genres, Result.fail(error)),
      }),
    }),

    SucceededFetchCatalog: ({ query, items }) => {
      if (!isCurrentQuery(model.discover, query)) {
        return { model }
      }
      return {
        model: modifyFields(model, {
          discover: discover =>
            modifyFields(discover, {
              items: Array.appendAll(items),
              paging: () =>
                Paging.Ready({ hasMore: items.length >= CATALOG_PAGE_SIZE }),
            }),
        }),
      }
    },

    FailedFetchCatalog: ({ query, error }) => {
      if (!isCurrentQuery(model.discover, query)) {
        return { model }
      }
      return {
        model: modifyFields(model, {
          discover: discover =>
            modifyFields(discover, { paging: () => Paging.Failed({ error }) }),
        }),
      }
    },

    SelectedSort: ({ sort }) =>
      sort === model.discover.sort
        ? { model }
        : restartDiscover(
            model,
            modifyFields(model.discover, { sort: () => sort }),
          ),

    SelectedGenre: ({ value }) => {
      const maybeGenre = Option.liftPredicate(value, genre => genre !== '')
      return Equal.equals(maybeGenre, model.discover.maybeGenre)
        ? { model }
        : restartDiscover(
            model,
            modifyFields(model.discover, { maybeGenre: () => maybeGenre }),
          )
    },

    EnteredDiscoverEnd: () => loadMore(model),

    ClickedLoadMore: () =>
      model.discover.paging._tag === 'Failed'
        ? {
            model: modifyFields(model, {
              discover: discover =>
                modifyFields(discover, {
                  paging: () =>
                    Array.isReadonlyArrayEmpty(discover.items)
                      ? Paging.LoadingFirst()
                      : Paging.LoadingMore(),
                }),
            }),
            commands: [
              fetchDiscoverPage(
                model,
                model.discover,
                model.discover.items.length,
              ),
            ],
          }
        : loadMore(model),

    ClickedRetryFeed: () => load(model),

    ClickedCardMenu: ({ subject }) => ({
      model,
      outMessage: OutMessage.RequestedCardMenu({ subject }),
    }),
  })

// VIEW

const toMenuMessage = (subject: CardSubject): Message =>
  Message.ClickedCardMenu({ subject })

const pageTitle = (kind: MediaKind): string =>
  kind === 'movie' ? 'Movies' : 'Shows'

const feedView = (
  feed: HomeFeed,
  model: Model,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  const rows = rowsOfKind(feed.rows, model.kind)
  return [
    Option.match(featuredOf(rows), {
      onNone: () => h.div([h.Class('h-6')]),
      onSome: featured =>
        heroView(featured, featuredPlayFor(featured, model.featuredPlay), h),
    }),
    h.div(
      [h.Class('relative z-10 mt-2 flex flex-col gap-8')],
      [
        ...personalRowsView(feed, toMenuMessage, h),
        ...serverRowsView(rows, toMenuMessage, h),
      ],
    ),
  ]
}

const sortButtonView = (
  option: Readonly<{ sort: Sort; label: string }>,
  currentSort: Sort,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('button')(
    option.sort,
    [
      h.Type('button'),
      h.AriaPressed(option.sort === currentSort ? 'true' : 'false'),
      h.OnClick(Message.SelectedSort({ sort: option.sort })),
      h.Class(
        clsx(
          'rounded-full px-4 py-2 text-sm font-medium ring-1 transition',
          option.sort === currentSort
            ? 'bg-accent text-white ring-accent'
            : 'bg-surface text-muted ring-line hover:text-ink',
        ),
      ),
    ],
    [option.label],
  )

const genreSelectView = (model: Model, h: HtmlBuilder<Message>): Html =>
  Select.view(
    {
      id: `discover-genre-${model.kind}`,
      value: Option.getOrElse(model.discover.maybeGenre, () => ''),
      onChange: value => Message.SelectedGenre({ value }),
      isDisabled: model.discover.sort === 'New',
      toView: attributes =>
        h.div(
          [h.Class('flex items-center gap-2')],
          [
            h.label([...attributes.label, h.Class('sr-only')], ['Genre']),
            h.select(
              [
                ...attributes.select,
                h.Class(
                  'rounded-full bg-surface px-4 py-2 text-sm text-ink ring-1 ring-line focus:ring-2 focus:ring-accent focus:outline-none disabled:opacity-50',
                ),
              ],
              [
                h.option([h.Value('')], ['All genres']),
                ...Array.map(
                  Option.getOrElse(AsyncData.getData(model.genres), () => []),
                  genre => h.keyed('option')(genre, [h.Value(genre)], [genre]),
                ),
              ],
            ),
          ],
        ),
    },
    h,
  )

const discoverFooterView = (
  discover: Discover,
  h: HtmlBuilder<Message>,
): Html =>
  Paging.match(discover.paging, {
    LoadingFirst: () =>
      h.div(
        [h.Class('grid place-items-center py-16')],
        [spinnerView('size-8', h)],
      ),
    LoadingMore: () =>
      h.div(
        [h.Class('grid place-items-center py-10')],
        [spinnerView('size-6', h)],
      ),
    Ready: ({ hasMore }) =>
      hasMore
        ? h.div(
            [h.Class('grid place-items-center py-8')],
            [
              h.div([h.OnMount(ObserveDiscoverEnd()), h.Class('h-px w-full')]),
              h.button(
                [
                  h.Type('button'),
                  h.OnClick(Message.ClickedLoadMore()),
                  h.Class(
                    'rounded-full bg-surface-2 px-5 py-2.5 text-sm font-semibold text-ink ring-1 ring-line hover:bg-surface-3',
                  ),
                ],
                ['Load more'],
              ),
            ],
          )
        : Array.match(discover.items, {
            onEmpty: () =>
              h.p(
                [h.Class('py-12 text-center text-sm text-muted')],
                ['Nothing here yet.'],
              ),
            onNonEmpty: () => h.div([h.Class('h-10')]),
          }),
    Failed: ({ error }) =>
      h.div(
        [h.Role('alert'), h.Class('flex flex-col items-center gap-3 py-10')],
        [
          h.p([h.Class('text-sm text-danger')], [error]),
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedLoadMore()),
              h.Class(
                'rounded-full bg-surface-2 px-5 py-2.5 text-sm font-semibold text-ink ring-1 ring-line hover:bg-surface-3',
              ),
            ],
            ['Try again'],
          ),
        ],
      ),
  })

const discoverView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.section(
    [
      h.AriaLabelledBy(`discover-heading-${model.kind}`),
      h.Class('mt-12 px-4 sm:px-8 lg:px-12'),
    ],
    [
      h.div(
        [h.Class('mb-5 flex flex-wrap items-center justify-between gap-3')],
        [
          h.h2(
            [
              h.Id(`discover-heading-${model.kind}`),
              h.Class('text-xl font-bold tracking-tight text-ink'),
            ],
            [`Discover ${pageTitle(model.kind).toLowerCase()}`],
          ),
          h.div(
            [h.Class('flex flex-wrap items-center gap-2')],
            [
              h.div(
                [h.Role('group'), h.AriaLabel('Sort'), h.Class('flex gap-2')],
                Array.map(SORTS, option =>
                  sortButtonView(option, model.discover.sort, h),
                ),
              ),
              genreSelectView(model, h),
            ],
          ),
        ],
      ),
      gridView(
        Array.map(model.discover.items, preview =>
          posterCard(
            preview,
            'Grid',
            menuOnly(toMenuMessage(titleSubject(preview))),
            h,
          ),
        ),
        h,
      ),
      discoverFooterView(model.discover, h),
    ],
  )

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [h.Class('pb-12')],
    [
      h.h1([h.Class('sr-only')], [pageTitle(model.kind)]),
      ...AsyncData.match(model.feed, {
        onIdle: () => [skeletonRowsView(2, h)],
        onLoading: () => [skeletonRowsView(2, h)],
        onFailure: error => [
          errorPanelView(
            `Couldn't load ${pageTitle(model.kind)}`,
            error,
            Message.ClickedRetryFeed(),
            h,
          ),
        ],
        onRefreshing: feed => feedView(feed, model, h),
        onStale: ({ data }) => feedView(data, model, h),
        onSuccess: feed => feedView(feed, model, h),
      }),
      discoverView(model, h),
    ],
  ),
)
