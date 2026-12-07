import clsx from 'clsx'
import { Array, Effect, Option, Result, Schema, pipe } from 'effect'
import {
  AsyncData,
  Command,
  Runtime,
  Subscription,
  type Update,
  Update as UpdateModule,
} from 'foldkit'
import { Document, Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { UrlRequest, load, pushUrl } from 'foldkit/navigation'
import { modifyFields } from 'foldkit/struct'
import { Url, toString as urlToString } from 'foldkit/url'

import * as CardMenu from './cardMenu'
import { Status } from './domain/account'
import { CardSubject } from './domain/cardSubject'
import { LibraryItem, libraryEntryOfItem } from './domain/media'
import { Caps } from './domain/playback'
import { fetchLibrary, fetchStatus } from './endpoint'
import * as KeyForm from './keyForm'
import * as Browse from './page/browse'
import * as Home from './page/home'
import * as Player from './page/player'
import * as Search from './page/search'
import * as Settings from './page/settings'
import * as Title from './page/title'
import {
  AppRoute,
  homeRouter,
  moviesRouter,
  myListRouter,
  searchRouter,
  settingsRouter,
  showsRouter,
  titleRouter,
  urlToAppRoute,
} from './route'
import { menuOnly, posterCard } from './view/card'
import {
  emptyStateView,
  errorPanelView,
  pageHeadingView,
  spinnerView,
} from './view/feedback'
import * as Icon from './view/icon'
import { gridView } from './view/row'

export { AppRoute } from './route'

// FLAGS

/** What the app measures once at startup, outside the pure core. */
export const Flags = Schema.Struct({
  caps: Caps,
  currentYear: Schema.Number,
})
export type Flags = typeof Flags.Type

// MODEL

export const StatusAsyncData = AsyncData.Schema(Status, Schema.String)
export const LibraryAsyncData = AsyncData.Schema(
  Schema.Array(LibraryItem),
  Schema.String,
)

export const Model = Schema.Struct({
  route: AppRoute,
  status: StatusAsyncData.schema,
  setupForm: KeyForm.Model,
  library: LibraryAsyncData.schema,
  home: Home.Model,
  movies: Browse.Model,
  shows: Browse.Model,
  search: Search.Model,
  title: Title.Model,
  player: Player.Model,
  settings: Settings.Model,
  cardMenu: CardMenu.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  ClickedLink: { request: UrlRequest },
  ChangedUrl: { url: Url },
  CompletedNavigateInternal: {},
  CompletedLoadExternal: {},
  SucceededFetchStatus: { status: Status },
  FailedFetchStatus: { error: Schema.String },
  ClickedRetryStatus: {},
  SucceededFetchLibrary: { items: Schema.Array(LibraryItem) },
  FailedFetchLibrary: { error: Schema.String },
  ClickedRetryLibrary: {},
  ClickedMyListCardMenu: { subject: CardSubject },
  GotSetupFormMessage: { message: KeyForm.Message },
  GotHomeMessage: { message: Home.Message },
  GotMoviesMessage: { message: Browse.Message },
  GotShowsMessage: { message: Browse.Message },
  GotSearchMessage: { message: Search.Message },
  GotTitleMessage: { message: Title.Message },
  GotPlayerMessage: { message: Player.Message },
  GotSettingsMessage: { message: Settings.Message },
  GotCardMenuMessage: { message: CardMenu.Message },
})
export type Message = typeof Message.Type

// COMMAND

export const FetchStatus = Command.define('FetchStatus', {
  messages: [Message.SucceededFetchStatus, Message.FailedFetchStatus],
  execute: fetchStatus.pipe(
    Effect.map(status => Message.SucceededFetchStatus({ status })),
    Effect.catch(error => Effect.succeed(Message.FailedFetchStatus({ error }))),
  ),
})

export const FetchLibrary = Command.define('FetchLibrary', {
  messages: [Message.SucceededFetchLibrary, Message.FailedFetchLibrary],
  execute: fetchLibrary.pipe(
    Effect.map(items => Message.SucceededFetchLibrary({ items })),
    Effect.catch(error =>
      Effect.succeed(Message.FailedFetchLibrary({ error })),
    ),
  ),
})

/** Follows an in-app link and starts the new page at the top. */
export const NavigateInternal = Command.define('NavigateInternal', {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigateInternal],
  execute: ({ url }) =>
    pushUrl(url).pipe(
      Effect.andThen(Effect.sync(() => window.scrollTo({ top: 0 }))),
      Effect.as(Message.CompletedNavigateInternal()),
    ),
})

export const LoadExternal = Command.define('LoadExternal', {
  args: { href: Schema.String },
  messages: [Message.CompletedLoadExternal],
  execute: ({ href }) =>
    load(href).pipe(Effect.as(Message.CompletedLoadExternal())),
})

// INIT

export const init = (
  flags: Flags,
  url: Url,
): Update.Return<Model, Message> => ({
  model: {
    route: urlToAppRoute(url),
    status: StatusAsyncData.Loading(),
    setupForm: KeyForm.init('setup-key'),
    library: LibraryAsyncData.Idle(),
    home: Home.init(),
    movies: Browse.init('movie', flags.currentYear),
    shows: Browse.init('series', flags.currentYear),
    search: Search.init(),
    title: Title.init(flags.caps),
    player: Player.init(flags.caps),
    settings: Settings.init(),
    cardMenu: CardMenu.init(),
  },
  commands: [FetchStatus()],
})

// UPDATE

type UpdateReturn = Update.Return<Model, Message>
type Step = Update.Step<Model, Message>

const isConfigured = (model: Model): boolean =>
  Option.exists(AsyncData.getData(model.status), status => status.isConfigured)

// Card menu

const foldCardMenuOpen = UpdateModule.foldChild({
  update: CardMenu.open,
  read: (model: Model) => Option.some(model.cardMenu),
  write: (model, cardMenu) => modifyFields(model, { cardMenu: () => cardMenu }),
  toParentMessage: (message): Message =>
    Message.GotCardMenuMessage({ message }),
})

const openCardMenu =
  (subject: CardSubject): Step =>
  model =>
    foldCardMenuOpen(model, subject)

// Refreshing after a change

const refreshFeeds: Step = model =>
  UpdateModule.combine(model, [
    foldHomeStep(Home.refresh),
    foldMoviesStep(Browse.refresh),
    foldShowsStep(Browse.refresh),
  ])

const refreshTitle: Step = model =>
  model.route._tag === 'Title' ? foldTitleStep(Title.refresh)(model) : { model }

const setLibrary =
  (items: ReadonlyArray<LibraryItem>): Step =>
  model => ({
    model: modifyFields(model, {
      library: () => LibraryAsyncData.Success({ data: items }),
    }),
  })

const afterWatchStateChange: Step = model =>
  UpdateModule.combine(model, [refreshFeeds, refreshTitle])

const afterLibraryChange =
  (items: ReadonlyArray<LibraryItem>): Step =>
  model =>
    UpdateModule.combine(model, [setLibrary(items), refreshFeeds, refreshTitle])

// Children

const foldHomeStep = (
  step: (home: Home.Model) => Update.Return<Home.Model, Home.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.home),
    write: (model, home) => modifyFields(model, { home: () => home }),
    toParentMessage: (message): Message => Message.GotHomeMessage({ message }),
  })

const foldMoviesStep = (
  step: (browse: Browse.Model) => Update.Return<Browse.Model, Browse.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.movies),
    write: (model, movies) => modifyFields(model, { movies: () => movies }),
    toParentMessage: (message): Message =>
      Message.GotMoviesMessage({ message }),
  })

const foldShowsStep = (
  step: (browse: Browse.Model) => Update.Return<Browse.Model, Browse.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.shows),
    write: (model, shows) => modifyFields(model, { shows: () => shows }),
    toParentMessage: (message): Message => Message.GotShowsMessage({ message }),
  })

const foldTitleStep = (
  step: (title: Title.Model) => Update.Return<Title.Model, Title.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.title),
    write: (model, title) => modifyFields(model, { title: () => title }),
    toParentMessage: (message): Message => Message.GotTitleMessage({ message }),
  })

const foldSearchStep = (
  step: (search: Search.Model) => Update.Return<Search.Model, Search.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.search),
    write: (model, search) => modifyFields(model, { search: () => search }),
    toParentMessage: (message): Message =>
      Message.GotSearchMessage({ message }),
  })

const foldPlayerStep = (
  step: (player: Player.Model) => Update.Return<Player.Model, Player.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.player),
    write: (model, player) => modifyFields(model, { player: () => player }),
    toParentMessage: (message): Message =>
      Message.GotPlayerMessage({ message }),
  })

const foldSettingsStep = (
  step: (
    settings: Settings.Model,
  ) => Update.Return<Settings.Model, Settings.Message>,
) =>
  UpdateModule.foldChildStep({
    update: step,
    read: (model: Model) => Option.some(model.settings),
    write: (model, settings) =>
      modifyFields(model, { settings: () => settings }),
    toParentMessage: (message): Message =>
      Message.GotSettingsMessage({ message }),
  })

const foldHome = UpdateModule.foldChild({
  update: Home.update,
  read: (model: Model) => Option.some(model.home),
  write: (model, home) => modifyFields(model, { home: () => home }),
  toParentMessage: (message): Message => Message.GotHomeMessage({ message }),
  foldOutMessage: (outMessage: Home.OutMessage) =>
    Home.OutMessage.match<Step>(outMessage, {
      RequestedCardMenu: ({ subject }) => openCardMenu(subject),
    }),
})

const foldBrowseOutMessage = (outMessage: Browse.OutMessage) =>
  Browse.OutMessage.match<Step>(outMessage, {
    RequestedCardMenu: ({ subject }) => openCardMenu(subject),
  })

const foldMovies = UpdateModule.foldChild({
  update: Browse.update,
  read: (model: Model) => Option.some(model.movies),
  write: (model, movies) => modifyFields(model, { movies: () => movies }),
  toParentMessage: (message): Message => Message.GotMoviesMessage({ message }),
  foldOutMessage: foldBrowseOutMessage,
})

const foldShows = UpdateModule.foldChild({
  update: Browse.update,
  read: (model: Model) => Option.some(model.shows),
  write: (model, shows) => modifyFields(model, { shows: () => shows }),
  toParentMessage: (message): Message => Message.GotShowsMessage({ message }),
  foldOutMessage: foldBrowseOutMessage,
})

const foldSearch = UpdateModule.foldChild({
  update: Search.update,
  read: (model: Model) => Option.some(model.search),
  write: (model, search) => modifyFields(model, { search: () => search }),
  toParentMessage: (message): Message => Message.GotSearchMessage({ message }),
  foldOutMessage: (outMessage: Search.OutMessage) =>
    Search.OutMessage.match<Step>(outMessage, {
      RequestedCardMenu: ({ subject }) => openCardMenu(subject),
    }),
})

const foldTitle = UpdateModule.foldChild({
  update: Title.update,
  read: (model: Model) => Option.some(model.title),
  write: (model, title) => modifyFields(model, { title: () => title }),
  toParentMessage: (message): Message => Message.GotTitleMessage({ message }),
  foldOutMessage: (outMessage: Title.OutMessage) =>
    Title.OutMessage.match<Step>(outMessage, {
      RequestedCardMenu: ({ subject }) => openCardMenu(subject),
      ChangedLibrary:
        ({ items }) =>
        model =>
          UpdateModule.combine(model, [setLibrary(items), refreshFeeds]),
      ChangedWatchState: () => refreshFeeds,
    }),
})

const foldPlayer = UpdateModule.foldChild({
  update: Player.update,
  read: (model: Model) => Option.some(model.player),
  write: (model, player) => modifyFields(model, { player: () => player }),
  toParentMessage: (message): Message => Message.GotPlayerMessage({ message }),
})

const applyStatus =
  (status: Status): Step =>
  model => {
    const wasConfigured = isConfigured(model)
    const withStatus = modifyFields(model, {
      status: () => StatusAsyncData.Success({ data: status }),
    })
    if (!status.isConfigured) {
      return {
        model: modifyFields(withStatus, {
          library: () => LibraryAsyncData.Idle(),
          setupForm: () => KeyForm.init('setup-key'),
        }),
      }
    }
    return wasConfigured
      ? { model: withStatus }
      : UpdateModule.combine(withStatus, [
          current => ({
            model: modifyFields(current, {
              library: () => LibraryAsyncData.Loading(),
            }),
            commands: [FetchLibrary()],
          }),
          enterRoute(withStatus.route),
        ])
  }

const foldSettings = UpdateModule.foldChild({
  update: Settings.update,
  read: (model: Model) => Option.some(model.settings),
  write: (model, settings) => modifyFields(model, { settings: () => settings }),
  toParentMessage: (message): Message =>
    Message.GotSettingsMessage({ message }),
  foldOutMessage: (outMessage: Settings.OutMessage) =>
    Settings.OutMessage.match<Step>(outMessage, {
      ChangedStatus: ({ status }) => applyStatus(status),
    }),
})

const foldSetupForm = UpdateModule.foldChild({
  update: KeyForm.update,
  read: (model: Model) => Option.some(model.setupForm),
  write: (model, setupForm) =>
    modifyFields(model, { setupForm: () => setupForm }),
  toParentMessage: (message): Message =>
    Message.GotSetupFormMessage({ message }),
  foldOutMessage: (outMessage: KeyForm.OutMessage) =>
    KeyForm.OutMessage.match<Step>(outMessage, {
      SavedApiKey: ({ status }) => applyStatus(status),
    }),
})

const foldCardMenu = UpdateModule.foldChild({
  update: CardMenu.update,
  read: (model: Model) => Option.some(model.cardMenu),
  write: (model, cardMenu) => modifyFields(model, { cardMenu: () => cardMenu }),
  toParentMessage: (message): Message =>
    Message.GotCardMenuMessage({ message }),
  foldOutMessage: (outMessage: CardMenu.OutMessage) =>
    CardMenu.OutMessage.match<Step>(outMessage, {
      ChangedWatchState: () => afterWatchStateChange,
      ChangedLibrary: ({ items }) => afterLibraryChange(items),
      RequestedSources:
        ({ target }) =>
        model =>
          model.route._tag === 'Title'
            ? foldTitleStep(title => Title.openPicker(title, target))(model)
            : {
                model,
                commands: [
                  NavigateInternal({
                    url: titleRouter({
                      kind: target.kind,
                      id: target.videoId.split(':')[0] ?? target.videoId,
                      maybePick: Option.some(target.videoId),
                    }),
                  }),
                ],
              },
    }),
})

// Routes

const loadLibrary: Step = model =>
  Option.match(AsyncData.revalidateOrLoad(model.library), {
    onNone: () => ({ model }),
    onSome: library => ({
      model: modifyFields(model, { library: () => library }),
      commands: [FetchLibrary()],
    }),
  })

/** What entering a route loads. */
const enterRoute = (route: AppRoute): Step =>
  AppRoute.match<Step>(route, {
    Home: () => foldHomeStep(Home.load),
    Movies: () => foldMoviesStep(Browse.load),
    Shows: () => foldShowsStep(Browse.load),
    Search: searchRoute =>
      foldSearchStep(search => Search.enter(search, searchRoute)),
    Title: titleRoute => foldTitleStep(title => Title.enter(title, titleRoute)),
    Watch: watchRoute =>
      foldPlayerStep(player => Player.enter(player, watchRoute)),
    MyList: () => loadLibrary,
    Settings: () => foldSettingsStep(Settings.load),
    NotFound: () => model => ({ model }),
  })

const changeRoute =
  (nextRoute: AppRoute): Step =>
  model => {
    const isLeavingPlayer =
      model.route._tag === 'Watch' && nextRoute._tag !== 'Watch'
    const withRoute = modifyFields(model, { route: () => nextRoute })
    return UpdateModule.combine(withRoute, [
      ...(isLeavingPlayer ? [foldPlayerStep(Player.leave)] : []),
      ...(isConfigured(withRoute) ? [enterRoute(nextRoute)] : []),
    ])
  }

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    ClickedLink: ({ request }) =>
      UrlRequest.match<UpdateReturn>(request, {
        Internal: ({ url }) => ({
          model,
          commands: [NavigateInternal({ url: urlToString(url) })],
        }),
        External: ({ href }) => ({
          model,
          commands: [LoadExternal({ href })],
        }),
      }),

    ChangedUrl: ({ url }) => changeRoute(urlToAppRoute(url))(model),

    CompletedNavigateInternal: () => ({ model }),
    CompletedLoadExternal: () => ({ model }),

    SucceededFetchStatus: ({ status }) => applyStatus(status)(model),

    FailedFetchStatus: ({ error }) => ({
      model: modifyFields(model, {
        status: status => AsyncData.settle(status, Result.fail(error)),
      }),
    }),

    ClickedRetryStatus: () => ({
      model: modifyFields(model, { status: () => StatusAsyncData.Loading() }),
      commands: [FetchStatus()],
    }),

    SucceededFetchLibrary: ({ items }) => setLibrary(items)(model),

    FailedFetchLibrary: ({ error }) => ({
      model: modifyFields(model, {
        library: library => AsyncData.settle(library, Result.fail(error)),
      }),
    }),

    ClickedRetryLibrary: () => loadLibrary(model),

    ClickedMyListCardMenu: ({ subject }) => openCardMenu(subject)(model),

    GotSetupFormMessage: ({ message }) => foldSetupForm(model, message),
    GotHomeMessage: ({ message }) => foldHome(model, message),
    GotMoviesMessage: ({ message }) => foldMovies(model, message),
    GotShowsMessage: ({ message }) => foldShows(model, message),
    GotSearchMessage: ({ message }) => foldSearch(model, message),
    GotTitleMessage: ({ message }) => foldTitle(model, message),
    GotPlayerMessage: ({ message }) => foldPlayer(model, message),
    GotSettingsMessage: ({ message }) => foldSettings(model, message),
    GotCardMenuMessage: ({ message }) => foldCardMenu(model, message),
  })

// SUBSCRIPTION

export const subscriptions = Subscription.lift(Player.subscriptions)<
  Model,
  Message
>({
  read: model =>
    model.route._tag === 'Watch' ? Option.some(model.player) : Option.none(),
  toParentMessage: (message): Message => Message.GotPlayerMessage({ message }),
})

// VIEW

type NavItem = Readonly<{
  label: string
  href: string
  icon: (className?: string) => Html
  isCurrent: (route: AppRoute) => boolean
}>

const navItems: ReadonlyArray<NavItem> = [
  {
    label: 'Home',
    href: homeRouter(),
    icon: Icon.home,
    isCurrent: route => route._tag === 'Home',
  },
  {
    label: 'Movies',
    href: moviesRouter(),
    icon: Icon.film,
    isCurrent: route =>
      route._tag === 'Movies' ||
      (route._tag === 'Title' && route.kind === 'movie'),
  },
  {
    label: 'Shows',
    href: showsRouter(),
    icon: Icon.tv,
    isCurrent: route =>
      route._tag === 'Shows' ||
      (route._tag === 'Title' && route.kind === 'series'),
  },
  {
    label: 'Search',
    href: searchRouter({ maybeQuery: Option.none() }),
    icon: Icon.search,
    isCurrent: route => route._tag === 'Search',
  },
  {
    label: 'My List',
    href: myListRouter(),
    icon: Icon.bookmark,
    isCurrent: route => route._tag === 'MyList',
  },
  {
    label: 'Settings',
    href: settingsRouter(),
    icon: Icon.settings,
    isCurrent: route => route._tag === 'Settings',
  },
]

const railView = (route: AppRoute, h: HtmlBuilder<Message>): Html =>
  h.nav(
    [
      h.AriaLabel('Main'),
      h.Class(
        'pl-safe fixed inset-y-0 left-0 z-40 hidden w-60 flex-col gap-1 border-r border-line/60 bg-bg/85 px-3 py-6 backdrop-blur-xl lg:flex',
      ),
    ],
    [
      h.a(
        [
          h.Href(homeRouter()),
          h.AriaLabel('Joshflix home'),
          h.Class('mb-6 flex items-center gap-3 px-3'),
        ],
        [
          Icon.logo('size-9 rounded-xl'),
          h.span(
            [h.Class('text-lg font-bold tracking-tight text-ink')],
            ['Joshflix'],
          ),
        ],
      ),
      ...Array.map(navItems, item => {
        const isCurrent = item.isCurrent(route)
        return h.keyed('a')(
          item.label,
          [
            h.Href(item.href),
            ...(isCurrent ? [h.Attribute('aria-current', 'page')] : []),
            h.Class(
              clsx(
                'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition',
                isCurrent
                  ? 'bg-surface-2 text-ink'
                  : 'text-muted hover:bg-surface hover:text-ink',
              ),
            ),
          ],
          [
            item.icon(clsx('size-5', isCurrent && 'text-accent-light')),
            item.label,
          ],
        )
      }),
    ],
  )

const tabBarView = (route: AppRoute, h: HtmlBuilder<Message>): Html =>
  h.nav(
    [
      h.AriaLabel('Main'),
      h.Class(
        'pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line/60 bg-bg/90 backdrop-blur-xl lg:hidden',
      ),
    ],
    [
      h.div(
        [h.Class('pl-safe pr-safe mx-auto grid max-w-xl grid-cols-6')],
        Array.map(navItems, item => {
          const isCurrent = item.isCurrent(route)
          return h.keyed('a')(
            item.label,
            [
              h.Href(item.href),
              ...(isCurrent ? [h.Attribute('aria-current', 'page')] : []),
              h.Class(
                clsx(
                  'flex flex-col items-center gap-1 pt-2 pb-1.5 text-[0.65rem] font-medium transition',
                  isCurrent ? 'text-ink' : 'text-faint',
                ),
              ),
            ],
            [
              item.icon(clsx('size-6', isCurrent && 'text-accent-light')),
              h.span([h.Class('truncate')], [item.label]),
            ],
          )
        }),
      ),
    ],
  )

const myListView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('pb-10')],
    [
      pageHeadingView('My List', h),
      AsyncData.match(model.library, {
        onIdle: () => h.empty,
        onLoading: () =>
          h.div(
            [h.Class('grid place-items-center py-16')],
            [spinnerView('size-8', h)],
          ),
        onFailure: error =>
          errorPanelView(
            "Couldn't load My List",
            error,
            Message.ClickedRetryLibrary(),
            h,
          ),
        onRefreshing: items => libraryGridView(items, h),
        onStale: ({ data }) => libraryGridView(data, h),
        onSuccess: items => libraryGridView(items, h),
      }),
    ],
  )

const libraryGridView = (
  items: ReadonlyArray<LibraryItem>,
  h: HtmlBuilder<Message>,
): Html =>
  Array.match(items, {
    onEmpty: () =>
      emptyStateView(
        'Nothing here yet',
        'Add movies and shows with “My List” on a title page, or from a card’s ⋯ menu.',
        h,
      ),
    onNonEmpty: list =>
      gridView(
        Array.map(list, item =>
          posterCard(
            item,
            'Grid',
            menuOnly(
              Message.ClickedMyListCardMenu({
                subject: CardSubject.Title({
                  id: item.id,
                  entry: libraryEntryOfItem(item),
                }),
              }),
            ),
            h,
          ),
        ),
        h,
      ),
  })

const notFoundView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Class(
        'mx-auto my-24 flex max-w-md flex-col items-center gap-4 px-6 text-center',
      ),
    ],
    [
      h.h1([h.Class('text-2xl font-bold text-ink')], ['Page not found']),
      h.p(
        [h.Class('text-sm text-muted')],
        ["There's nothing at this address."],
      ),
      h.a(
        [
          h.Href(homeRouter()),
          h.Class(
            'rounded-full bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-light hover:text-bg',
          ),
        ],
        ['Go home'],
      ),
    ],
  )

const pageView = (
  model: Model,
  status: Status,
  h: HtmlBuilder<Message>,
): Html =>
  AppRoute.match(model.route, {
    Home: () =>
      h.submodel({
        slotId: 'home',
        model: model.home,
        view: Home.view,
        toParentMessage: (message): Message =>
          Message.GotHomeMessage({ message }),
      }),
    Movies: () =>
      h.submodel({
        slotId: 'movies',
        model: model.movies,
        view: Browse.view,
        toParentMessage: (message): Message =>
          Message.GotMoviesMessage({ message }),
      }),
    Shows: () =>
      h.submodel({
        slotId: 'shows',
        model: model.shows,
        view: Browse.view,
        toParentMessage: (message): Message =>
          Message.GotShowsMessage({ message }),
      }),
    Search: () =>
      h.submodel({
        slotId: 'search',
        model: model.search,
        view: Search.view,
        toParentMessage: (message): Message =>
          Message.GotSearchMessage({ message }),
      }),
    Title: () =>
      h.submodel({
        slotId: 'title',
        model: model.title,
        view: Title.view,
        toParentMessage: (message): Message =>
          Message.GotTitleMessage({ message }),
      }),
    Watch: () =>
      h.submodel({
        slotId: 'player',
        model: model.player,
        view: Player.view,
        toParentMessage: (message): Message =>
          Message.GotPlayerMessage({ message }),
      }),
    MyList: () => myListView(model, h),
    Settings: () =>
      h.submodel({
        slotId: 'settings',
        model: model.settings,
        view: Settings.view,
        toParentMessage: (message): Message =>
          Message.GotSettingsMessage({ message }),
        viewInputs: { status },
      }),
    NotFound: () => notFoundView(h),
  })

const libraryIds = (model: Model): ReadonlyArray<string> =>
  pipe(
    AsyncData.getData(model.library),
    Option.map(Array.map(item => item.id)),
    Option.getOrElse((): ReadonlyArray<string> => []),
  )

const shellView = (
  model: Model,
  status: Status,
  h: HtmlBuilder<Message>,
): Html =>
  model.route._tag === 'Watch'
    ? pageView(model, status, h)
    : h.div(
        [h.Class('min-h-svh')],
        [
          railView(model.route, h),
          h.main(
            [
              h.Class(
                'pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-0 lg:pl-60',
              ),
            ],
            [pageView(model, status, h)],
          ),
          tabBarView(model.route, h),
          h.submodel({
            slotId: 'card-menu',
            model: model.cardMenu,
            view: CardMenu.view,
            toParentMessage: (message): Message =>
              Message.GotCardMenuMessage({ message }),
            viewInputs: { libraryIds: libraryIds(model) },
          }),
        ],
      )

const splashView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('grid min-h-svh place-items-center')],
    [
      h.div(
        [h.Class('flex flex-col items-center gap-6')],
        [Icon.logo('size-16 rounded-2xl'), spinnerView('size-6', h)],
      ),
    ],
  )

const setupView = (model: Model, h: HtmlBuilder<Message>): Html =>
  h.div(
    [
      h.Class(
        'pt-safe pb-safe relative grid min-h-svh place-items-center overflow-hidden px-4',
      ),
    ],
    [
      h.div([
        h.Class(
          'pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(61,139,255,0.28),transparent_60%)]',
        ),
      ]),
      h.div(
        [h.Class('relative flex w-full max-w-md flex-col gap-6 py-12')],
        [
          h.div(
            [h.Class('flex flex-col items-center gap-4 text-center')],
            [
              Icon.logo('size-16 rounded-2xl shadow-2xl shadow-accent/30'),
              h.h1(
                [h.Class('text-3xl font-black tracking-tight text-ink')],
                ['Welcome to Joshflix'],
              ),
              h.p(
                [h.Class('text-sm leading-relaxed text-muted')],
                [
                  'Joshflix streams through your Real-Debrid account. Paste your API key to start; it stays on your Joshflix server.',
                ],
              ),
            ],
          ),
          h.div(
            [h.Class('rounded-3xl bg-surface p-5 ring-1 ring-line sm:p-6')],
            [
              h.submodel({
                slotId: 'setup-key-form',
                model: model.setupForm,
                view: KeyForm.view,
                toParentMessage: (message): Message =>
                  Message.GotSetupFormMessage({ message }),
              }),
            ],
          ),
        ],
      ),
    ],
  )

const APP_NAME = 'Joshflix'

const withAppName = (title: string): string => `${title} · ${APP_NAME}`

const documentTitle = (model: Model): string =>
  AppRoute.match(model.route, {
    Home: () => APP_NAME,
    Movies: () => withAppName('Movies'),
    Shows: () => withAppName('Shows'),
    Search: ({ maybeQuery }) =>
      withAppName(
        Option.match(maybeQuery, {
          onNone: () => 'Search',
          onSome: query => `“${query}”`,
        }),
      ),
    Title: () =>
      Option.match(Title.documentTitle(model.title), {
        onNone: () => APP_NAME,
        onSome: withAppName,
      }),
    Watch: () =>
      Option.match(Player.documentTitle(model.player), {
        onNone: () => withAppName('Playing'),
        onSome: withAppName,
      }),
    MyList: () => withAppName('My List'),
    Settings: () => withAppName('Settings'),
    NotFound: () => withAppName('Not found'),
  })

export const view = (model: Model, h: HtmlBuilder<Message>): Document => ({
  title: documentTitle(model),
  body: AsyncData.match(model.status, {
    onIdle: () => splashView(h),
    onLoading: () => splashView(h),
    onFailure: error =>
      h.div(
        [h.Class('grid min-h-svh place-items-center')],
        [
          errorPanelView(
            "Couldn't reach the Joshflix server",
            error,
            Message.ClickedRetryStatus(),
            h,
          ),
        ],
      ),
    onRefreshing: status => gatedView(model, status, h),
    onStale: ({ data }) => gatedView(model, data, h),
    onSuccess: status => gatedView(model, status, h),
  }),
})

const gatedView = (
  model: Model,
  status: Status,
  h: HtmlBuilder<Message>,
): Html =>
  status.isConfigured ? shellView(model, status, h) : setupView(model, h)

// APPLICATION

/** Builds the application; `entry.ts` runs it with measured Flags. */
export const makeApplication = (container: HTMLElement | null) =>
  Runtime.makeApplication({
    Model,
    Flags,
    init,
    update,
    view,
    subscriptions,
    container,
    routing: {
      onUrlRequest: request => Message.ClickedLink({ request }),
      onUrlChange: url => Message.ChangedUrl({ url }),
    },
    devTools: { Message },
  })
