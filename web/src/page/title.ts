import clsx from 'clsx'
import {
  Array,
  Clock,
  Effect,
  Option,
  Record,
  Result,
  Schema,
  pipe,
} from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { replaceUrl } from 'foldkit/navigation'
import { modifyFields } from 'foldkit/struct'

import { CardSubject } from '../domain/cardSubject'
import {
  Episode,
  LibraryItem,
  MediaKind,
  MetaDetail,
  TitlePage,
  VideoRef,
  WatchState,
  episodeLabel,
  libraryEntryOfPreview,
  videoRefFromId,
} from '../domain/media'
import { Caps } from '../domain/playback'
import { formatAirDate, formatMinutes, progressFraction } from '../domain/time'
import {
  addToLibrary,
  fetchTitle,
  markUnwatched,
  markWatched,
  removeFromLibrary,
} from '../endpoint'
import { type TitleRoute, titleRouter, watchRouter } from '../route'
import * as SourcePicker from '../sourcePicker'
import { progressBarView } from '../view/card'
import { errorPanelView } from '../view/feedback'
import {
  backdropView,
  buttonClass,
  metaLineView,
  playButtonLabel,
  primaryLinkView,
  titleLogoView,
} from '../view/hero'
import * as Icon from '../view/icon'

/** A title's page: backdrop, details, the main play button, My List, and
 *  for a show its seasons and episodes. */

// MODEL

export const LoadedTitle = Schema.Struct({
  page: TitlePage,
  fetchedAtMs: Schema.Number,
})
export type LoadedTitle = typeof LoadedTitle.Type

export const TitleAsyncData = AsyncData.Schema(LoadedTitle, Schema.String)

export const Model = Schema.Struct({
  kind: MediaKind,
  id: Schema.String,
  title: TitleAsyncData.schema,
  maybeSeason: Schema.Option(Schema.Number),
  maybeNotice: Schema.Option(Schema.String),
  isLibrarySaving: Schema.Boolean,
  picker: SourcePicker.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchTitle: {
    kind: MediaKind,
    id: Schema.String,
    page: TitlePage,
    fetchedAtMs: Schema.Number,
  },
  FailedFetchTitle: {
    kind: MediaKind,
    id: Schema.String,
    error: Schema.String,
  },
  ClickedRetry: {},
  SelectedSeason: { season: Schema.Number },
  ClickedLibraryToggle: {},
  SucceededChangeLibrary: { items: Schema.Array(LibraryItem) },
  FailedChangeLibrary: { error: Schema.String },
  ClickedEpisodeWatched: { video: VideoRef, isWatched: Schema.Boolean },
  SucceededChangeWatched: {},
  FailedChangeWatched: { error: Schema.String },
  ClickedEpisodeMenu: { subject: CardSubject },
  ClickedChooseSource: { target: SourcePicker.Target },
  ClickedDismissNotice: {},
  CompletedClearPick: {},
  GotSourcePickerMessage: { message: SourcePicker.Message },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedCardMenu: { subject: CardSubject },
  ChangedLibrary: { items: Schema.Array(LibraryItem) },
  ChangedWatchState: {},
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const init = (caps: Caps): Model => ({
  kind: 'movie',
  id: '',
  title: TitleAsyncData.Idle(),
  maybeSeason: Option.none(),
  maybeNotice: Option.none(),
  isLibrarySaving: false,
  picker: SourcePicker.init(caps),
})

// COMMAND

export const FetchTitle = Command.define('FetchTitle', {
  args: { kind: MediaKind, id: Schema.String },
  messages: [Message.SucceededFetchTitle, Message.FailedFetchTitle],
  execute: ({ kind, id }) =>
    Effect.all([fetchTitle(kind, id), Clock.currentTimeMillis]).pipe(
      Effect.map(([page, fetchedAtMs]) =>
        Message.SucceededFetchTitle({ kind, id, page, fetchedAtMs }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedFetchTitle({ kind, id, error })),
      ),
    ),
})

export const ChangeLibrary = Command.define('ChangeLibrary', {
  args: { isAdding: Schema.Boolean, meta: MetaDetail },
  messages: [Message.SucceededChangeLibrary, Message.FailedChangeLibrary],
  execute: ({ isAdding, meta }) =>
    (isAdding
      ? addToLibrary(meta.preview.id, libraryEntryOfPreview(meta.preview))
      : removeFromLibrary(meta.preview.id)
    ).pipe(
      Effect.map(items => Message.SucceededChangeLibrary({ items })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedChangeLibrary({ error })),
      ),
    ),
})

export const ChangeWatched = Command.define('ChangeWatched', {
  args: { video: VideoRef, isWatched: Schema.Boolean },
  messages: [Message.SucceededChangeWatched, Message.FailedChangeWatched],
  execute: ({ video, isWatched }) =>
    (isWatched ? markWatched(video, false) : markUnwatched(video)).pipe(
      Effect.as(Message.SucceededChangeWatched()),
      Effect.catch(error =>
        Effect.succeed(Message.FailedChangeWatched({ error })),
      ),
    ),
})

export const ClearPick = Command.define('ClearPick', {
  args: { kind: MediaKind, id: Schema.String },
  messages: [Message.CompletedClearPick],
  execute: ({ kind, id }) =>
    replaceUrl(titleRouter({ kind, id, maybePick: Option.none() })).pipe(
      Effect.as(Message.CompletedClearPick()),
    ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>
type Return = Update.Return<Model, Message>

const readPicker = (model: Model) => Option.some(model.picker)

const writePicker = (model: Model, picker: SourcePicker.Model): Model =>
  modifyFields(model, { picker: () => picker })

const toGotSourcePickerMessage = (message: SourcePicker.Message): Message =>
  Message.GotSourcePickerMessage({ message })

const foldPicker = Update.foldChild({
  update: SourcePicker.update,
  read: readPicker,
  write: writePicker,
  toParentMessage: toGotSourcePickerMessage,
})

const openPickerFold = Update.foldChild({
  update: SourcePicker.open,
  read: readPicker,
  write: writePicker,
  toParentMessage: toGotSourcePickerMessage,
})

/** Opens the source list for one video of this title. */
export const openPicker = (model: Model, target: SourcePicker.Target): Return =>
  openPickerFold(model, target)

const fetchStep =
  (
    transition: typeof AsyncData.revalidateOrLoad,
  ): Update.Step<Model, Message> =>
  model =>
    Option.match(transition(model.title), {
      onNone: () => ({ model }),
      onSome: title => ({
        model: modifyFields(model, { title: () => title }),
        commands: [FetchTitle({ kind: model.kind, id: model.id })],
      }),
    })

/** Entering a title page: load it (or refresh it when it is the one on
 *  screen), and open the source list when the URL asks for one. */
export const enter = (model: Model, route: TitleRoute): Return => {
  const isSameTitle = model.kind === route.kind && model.id === route.id
  const base = isSameTitle
    ? model
    : modifyFields(model, {
        kind: () => route.kind,
        id: () => route.id,
        title: () => TitleAsyncData.Idle(),
        maybeSeason: () => Option.none(),
        maybeNotice: () => Option.none(),
        isLibrarySaving: () => false,
      })

  return Update.combine(base, [
    fetchStep(AsyncData.revalidateOrLoad),
    ...Option.match(route.maybePick, {
      onNone: () => [],
      onSome: videoId => [
        (current: Model): Return =>
          openPicker(current, {
            kind: route.kind,
            videoId,
            heading: pickHeading(current, videoId),
          }),
        (current: Model): Return => ({
          model: current,
          commands: [ClearPick({ kind: route.kind, id: route.id })],
        }),
      ],
    }),
  ])
}

/** After a library or watch-state change elsewhere: refresh a page already
 *  loaded. */
export const refresh = (model: Model): Return =>
  fetchStep(AsyncData.revalidate)(model)

const withNotice = (model: Model, notice: string): Model =>
  modifyFields(model, { maybeNotice: () => Option.some(notice) })

const setInLibrary = (model: Model, isInLibrary: boolean): Model =>
  modifyFields(model, {
    title: AsyncData.map(loaded =>
      modifyFields(loaded, {
        page: page => modifyFields(page, { isInLibrary: () => isInLibrary }),
      }),
    ),
  })

const isCurrentTitle = (model: Model, kind: MediaKind, id: string): boolean =>
  model.kind === kind && model.id === id

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchTitle: ({ kind, id, page, fetchedAtMs }) =>
      isCurrentTitle(model, kind, id)
        ? {
            model: modifyFields(model, {
              title: () =>
                TitleAsyncData.Success({ data: { page, fetchedAtMs } }),
            }),
          }
        : { model },

    FailedFetchTitle: ({ kind, id, error }) =>
      isCurrentTitle(model, kind, id)
        ? {
            model: modifyFields(model, {
              title: title => AsyncData.settle(title, Result.fail(error)),
            }),
          }
        : { model },

    ClickedRetry: () => fetchStep(AsyncData.revalidateOrLoad)(model),

    SelectedSeason: ({ season }) => ({
      model: modifyFields(model, { maybeSeason: () => Option.some(season) }),
    }),

    ClickedLibraryToggle: () =>
      Option.match(AsyncData.getData(model.title), {
        onNone: () => ({ model }),
        onSome: ({ page }) =>
          model.isLibrarySaving
            ? { model }
            : {
                model: modifyFields(setInLibrary(model, !page.isInLibrary), {
                  isLibrarySaving: () => true,
                  maybeNotice: () => Option.none(),
                }),
                commands: [
                  ChangeLibrary({
                    isAdding: !page.isInLibrary,
                    meta: page.meta,
                  }),
                ],
              },
      }),

    SucceededChangeLibrary: ({ items }) => ({
      model: modifyFields(model, { isLibrarySaving: () => false }),
      outMessage: OutMessage.ChangedLibrary({ items }),
    }),

    FailedChangeLibrary: ({ error }) => {
      const isInLibrary = pipe(
        AsyncData.getData(model.title),
        Option.exists(({ page }) => page.isInLibrary),
      )
      return {
        model: withNotice(
          modifyFields(setInLibrary(model, !isInLibrary), {
            isLibrarySaving: () => false,
          }),
          `Couldn't change My List: ${error}`,
        ),
      }
    },

    ClickedEpisodeWatched: ({ video, isWatched }) => ({
      model: modifyFields(model, { maybeNotice: () => Option.none() }),
      commands: [ChangeWatched({ video, isWatched })],
    }),

    SucceededChangeWatched: () => ({
      ...refresh(model),
      outMessage: OutMessage.ChangedWatchState(),
    }),

    FailedChangeWatched: ({ error }) => ({
      model: withNotice(model, `Couldn't change watched: ${error}`),
    }),

    ClickedEpisodeMenu: ({ subject }) => ({
      model,
      outMessage: OutMessage.RequestedCardMenu({ subject }),
    }),

    ClickedChooseSource: ({ target }) => openPicker(model, target),

    ClickedDismissNotice: () => ({
      model: modifyFields(model, { maybeNotice: () => Option.none() }),
    }),

    CompletedClearPick: () => ({ model }),

    GotSourcePickerMessage: ({ message }) => foldPicker(model, message),
  })

// DERIVED

const watchOf = (page: TitlePage, videoId: string): Option.Option<WatchState> =>
  Record.get(page.watch, videoId)

/** Seasons in the server's order (specials last). */
export const seasonsOf = (meta: MetaDetail): ReadonlyArray<number> =>
  Array.dedupe(Array.map(meta.episodes, episode => episode.season))

/** The season on screen: the one picked, else the one the play button
 *  points at, else the first. */
export const selectedSeason = (
  model: Model,
  page: TitlePage,
): Option.Option<number> => {
  const seasons = seasonsOf(page.meta)
  return pipe(
    model.maybeSeason,
    Option.filter(season => Array.contains(seasons, season)),
    Option.orElse(() =>
      Option.filter(page.play.video.maybeSeason, season =>
        Array.contains(seasons, season),
      ),
    ),
    Option.orElse(() => Array.head(seasons)),
  )
}

export const isUnaired = (episode: Episode, nowMs: number): boolean =>
  Option.exists(episode.maybeReleased, released => {
    const releasedMs = Date.parse(released)
    return Number.isFinite(releasedMs) && releasedMs > nowMs
  })

const episodeHeading = (episode: Episode): string =>
  `S${episode.season} E${episode.episode} · ${episode.title}`

const pickHeading = (model: Model, videoId: string): string =>
  pipe(
    AsyncData.getData(model.title),
    Option.flatMap(({ page }) =>
      model.kind === 'movie'
        ? Option.some(page.meta.preview.name)
        : pipe(
            page.meta.episodes,
            Array.findFirst(episode => episode.id === videoId),
            Option.map(episodeHeading),
          ),
    ),
    Option.orElse(() => episodeLabel(videoRefFromId(model.kind, videoId))),
    Option.getOrElse(() => 'This title'),
  )

/** The page's name for the document title. */
export const documentTitle = (model: Model): Option.Option<string> =>
  Option.map(
    AsyncData.getData(model.title),
    ({ page }) => page.meta.preview.name,
  )

// VIEW

const seasonLabel = (season: number): string =>
  season === 0 ? 'Specials' : `Season ${season}`

const episodeVideo = (model: Model, episode: Episode): VideoRef => ({
  kind: model.kind,
  metaId: model.id,
  maybeSeason: Option.some(episode.season),
  maybeEpisode: Option.some(episode.episode),
})

const actionsView = (
  model: Model,
  page: TitlePage,
  h: HtmlBuilder<Message>,
): Html => {
  const play = page.play
  const playHref = (maybeStart: Option.Option<number>) =>
    watchRouter({
      kind: play.video.kind,
      videoId: play.videoId,
      maybeSource: Option.none(),
      maybeStart,
    })

  return h.div(
    [h.Class('flex flex-wrap items-center gap-3 pt-1')],
    [
      primaryLinkView(playHref(Option.none()), playButtonLabel(play), h),
      ...(Option.isSome(play.maybeResumeSecs)
        ? [
            h.a(
              [
                h.Href(playHref(Option.some(0))),
                h.Class(buttonClass.secondary),
              ],
              [Icon.rewind('size-4'), 'Start over'],
            ),
          ]
        : []),
      h.button(
        [
          h.Type('button'),
          h.AriaPressed(page.isInLibrary ? 'true' : 'false'),
          h.Disabled(model.isLibrarySaving),
          h.OnClick(Message.ClickedLibraryToggle()),
          h.Class(buttonClass.secondary),
        ],
        page.isInLibrary
          ? [Icon.check('size-4'), 'In My List']
          : [Icon.plus('size-4'), 'My List'],
      ),
      h.button(
        [
          h.Type('button'),
          h.AriaHasPopup('dialog'),
          h.OnClick(
            Message.ClickedChooseSource({
              target: {
                kind: play.video.kind,
                videoId: play.videoId,
                heading:
                  page.meta.preview.kind === 'movie'
                    ? page.meta.preview.name
                    : Option.match(episodeLabel(play.video), {
                        onNone: () => page.meta.preview.name,
                        onSome: label =>
                          Option.match(play.maybeEpisodeTitle, {
                            onNone: () => label,
                            onSome: episodeTitle =>
                              `${label} · ${episodeTitle}`,
                          }),
                      }),
              },
            }),
          ),
          h.Class(buttonClass.secondary),
        ],
        [Icon.bolt('size-4'), 'Choose source'],
      ),
    ],
  )
}

const movieProgressView = (
  page: TitlePage,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  pipe(
    watchOf(page, page.meta.preview.id),
    Option.filter(watch => watch.isInProgress),
    Option.map(watch =>
      h.div(
        [h.Class('flex max-w-sm items-center gap-3 text-xs text-muted')],
        [
          progressBarView(
            progressFraction(watch.positionSecs, watch.durationSecs),
            'flex-1',
            h,
          ),
          `${formatMinutes(watch.durationSecs - watch.positionSecs)} left`,
        ],
      ),
    ),
    Array.fromOption,
  )

const creditsView = (meta: MetaDetail, h: HtmlBuilder<Message>): Html =>
  h.dl(
    [h.Class('grid max-w-2xl grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm')],
    [
      ...Array.match(meta.cast, {
        onEmpty: () => [],
        onNonEmpty: cast => [
          h.dt([h.Class('text-faint')], ['Starring']),
          h.dd([h.Class('text-muted')], [Array.take(cast, 6).join(', ')]),
        ],
      }),
      ...Array.match(meta.director, {
        onEmpty: () => [],
        onNonEmpty: director => [
          h.dt(
            [h.Class('text-faint')],
            [director.length > 1 ? 'Directors' : 'Director'],
          ),
          h.dd([h.Class('text-muted')], [director.join(', ')]),
        ],
      }),
      ...Option.match(meta.maybeStatus, {
        onNone: () => [],
        onSome: status => [
          h.dt([h.Class('text-faint')], ['Status']),
          h.dd([h.Class('text-muted')], [status]),
        ],
      }),
    ],
  )

const heroView = (
  model: Model,
  page: TitlePage,
  h: HtmlBuilder<Message>,
): Html => {
  const preview = page.meta.preview
  return h.section(
    [
      h.AriaLabel(preview.name),
      h.Class(
        'relative flex min-h-[34rem] items-end pt-24 pb-8 sm:min-h-[40rem] sm:pb-10',
      ),
    ],
    [
      backdropView(preview.maybeBackground, '', h),
      h.div(
        [
          h.Class(
            'relative z-10 flex w-full max-w-3xl flex-col gap-4 px-4 sm:px-8 lg:px-12',
          ),
        ],
        [
          titleLogoView(preview.name, preview.maybeLogo, 'h1', h),
          metaLineView(preview, '', h),
          ...Option.match(preview.maybeDescription, {
            onNone: () => [],
            onSome: description => [
              h.p(
                [
                  h.Class(
                    'max-w-2xl text-sm leading-relaxed text-ink/85 sm:text-base',
                  ),
                ],
                [description],
              ),
            ],
          }),
          actionsView(model, page, h),
          ...movieProgressView(page, h),
          creditsView(page.meta, h),
        ],
      ),
    ],
  )
}

const seasonChipsView = (
  seasons: ReadonlyArray<number>,
  selected: number,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('group'),
      h.AriaLabel('Seasons'),
      h.Class(
        'scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0',
      ),
    ],
    Array.map(seasons, season =>
      h.keyed('button')(
        `season-${season}`,
        [
          h.Type('button'),
          h.AriaPressed(season === selected ? 'true' : 'false'),
          h.OnClick(Message.SelectedSeason({ season })),
          h.Class(
            clsx(
              'shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition',
              season === selected
                ? 'bg-ink text-bg'
                : 'bg-surface-2 text-muted ring-1 ring-line hover:text-ink',
            ),
          ),
        ],
        [seasonLabel(season)],
      ),
    ),
  )

const episodeRowView = (
  model: Model,
  loaded: LoadedTitle,
  episode: Episode,
  isFirst: boolean,
  h: HtmlBuilder<Message>,
): Html => {
  const page = loaded.page
  const video = episodeVideo(model, episode)
  const maybeWatch = watchOf(page, episode.id)
  const isWatched = Option.exists(maybeWatch, watch => watch.isWatched)
  const maybeProgress = pipe(
    maybeWatch,
    Option.filter(watch => watch.isInProgress),
    Option.map(watch =>
      progressFraction(watch.positionSecs, watch.durationSecs),
    ),
  )
  const isUpcoming = isUnaired(episode, loaded.fetchedAtMs)
  const heading = `${episode.episode}. ${episode.title}`

  const thumbnail = h.div(
    [
      h.Class(
        'relative aspect-video w-36 shrink-0 overflow-hidden rounded-lg bg-surface-2 ring-1 ring-white/5 sm:w-52',
      ),
    ],
    [
      ...Option.match(episode.maybeThumbnail, {
        onNone: () => [
          h.div(
            [
              h.Class(
                'grid size-full place-items-center text-xs font-semibold text-faint',
              ),
            ],
            [`E${episode.episode}`],
          ),
        ],
        onSome: thumbnailUrl => [
          h.img([
            h.Src(thumbnailUrl),
            h.Alt(''),
            h.Loading('lazy'),
            h.Decoding('async'),
            h.Class(
              clsx(
                'size-full object-cover',
                isUpcoming && 'opacity-50 grayscale',
              ),
            ),
          ]),
        ],
      }),
      ...(isUpcoming
        ? []
        : [
            h.div(
              [
                h.Class(
                  'absolute inset-0 grid place-items-center bg-black/30 opacity-0 transition group-hover:opacity-100',
                ),
              ],
              [Icon.play('size-7 text-white drop-shadow')],
            ),
          ]),
      ...Option.match(maybeProgress, {
        onNone: () => [],
        onSome: fraction => [
          progressBarView(fraction, 'absolute inset-x-2 bottom-2', h),
        ],
      }),
    ],
  )

  const text = h.div(
    [h.Class('flex min-w-0 flex-1 flex-col gap-1')],
    [
      h.div(
        [
          h.Class(
            clsx(
              'text-sm font-semibold sm:text-base',
              isUpcoming ? 'text-muted' : 'text-ink',
            ),
          ),
        ],
        [heading],
      ),
      ...(isUpcoming
        ? Option.match(episode.maybeReleased, {
            onNone: () => [],
            onSome: released => [
              h.div(
                [h.Class('text-xs font-medium text-accent-light')],
                [`Airs ${formatAirDate(released)}`],
              ),
            ],
          })
        : []),
      ...Option.match(episode.maybeOverview, {
        onNone: () => [],
        onSome: overview => [
          h.p(
            [
              h.Class(
                'line-clamp-2 text-xs leading-relaxed text-muted sm:line-clamp-3 sm:text-sm',
              ),
            ],
            [overview],
          ),
        ],
      }),
    ],
  )

  return h.keyed('li')(
    episode.id,
    [h.Class('group no-callout flex items-start gap-2')],
    [
      isUpcoming
        ? h.div(
            [
              h.Class('flex min-w-0 flex-1 gap-3 rounded-xl p-2'),
              h.AriaDisabled(true),
            ],
            [thumbnail, text],
          )
        : h.a(
            [
              h.Href(
                watchRouter({
                  kind: model.kind,
                  videoId: episode.id,
                  maybeSource: Option.none(),
                  maybeStart: Option.none(),
                }),
              ),
              h.AriaLabel(`Play ${episodeHeading(episode)}`),
              h.Class(
                'flex min-w-0 flex-1 gap-3 rounded-xl p-2 transition hover:bg-surface',
              ),
            ],
            [thumbnail, text],
          ),
      h.div(
        [h.Class('flex shrink-0 flex-col items-center gap-1 pt-2')],
        [
          ...(isUpcoming
            ? []
            : [
                h.button(
                  [
                    h.Type('button'),
                    h.AriaPressed(isWatched ? 'true' : 'false'),
                    h.AriaLabel(
                      isWatched
                        ? `Mark ${episodeHeading(episode)} as unwatched`
                        : `Mark ${episodeHeading(episode)} as watched`,
                    ),
                    h.OnClick(
                      Message.ClickedEpisodeWatched({
                        video,
                        isWatched: !isWatched,
                      }),
                    ),
                    h.Class(
                      clsx(
                        'grid size-9 place-items-center rounded-full transition',
                        isWatched
                          ? 'bg-accent text-white'
                          : 'text-faint ring-1 ring-line hover:text-ink',
                      ),
                    ),
                  ],
                  [Icon.check('size-4')],
                ),
              ]),
          h.button(
            [
              h.Type('button'),
              h.AriaLabel(`More options for ${episodeHeading(episode)}`),
              h.AriaHasPopup('dialog'),
              h.OnClick(
                Message.ClickedEpisodeMenu({
                  subject: CardSubject.Episode({
                    video,
                    name: episodeHeading(episode),
                    isWatched,
                    isFirst: isFirst || isUpcoming,
                  }),
                }),
              ),
              h.Class(
                'grid size-9 place-items-center rounded-full text-faint hover:text-ink',
              ),
            ],
            [Icon.more('size-4')],
          ),
        ],
      ),
    ],
  )
}

const episodesView = (
  model: Model,
  loaded: LoadedTitle,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => {
  const meta = loaded.page.meta
  const seasons = seasonsOf(meta)

  return Option.match(selectedSeason(model, loaded.page), {
    onNone: () => [],
    onSome: season => {
      const episodes = Array.filter(
        meta.episodes,
        episode => episode.season === season,
      )
      const firstEpisodeId = pipe(
        meta.episodes,
        Array.findFirst(episode => episode.season > 0),
        Option.map(episode => episode.id),
      )
      return [
        h.section(
          [
            h.AriaLabel('Episodes'),
            h.Class('flex flex-col gap-4 px-4 sm:px-8 lg:px-12'),
          ],
          [
            h.h2([h.Class('text-lg font-semibold text-ink')], ['Episodes']),
            ...(seasons.length > 1
              ? [seasonChipsView(seasons, season, h)]
              : []),
            h.ol(
              [h.Class('-mx-2 flex max-w-4xl flex-col gap-1')],
              Array.map(episodes, episode =>
                episodeRowView(
                  model,
                  loaded,
                  episode,
                  episode.season === 0 ||
                    Option.contains(firstEpisodeId, episode.id),
                  h,
                ),
              ),
            ),
          ],
        ),
      ]
    },
  })
}

const noticeView = (
  model: Model,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  Option.match(model.maybeNotice, {
    onNone: () => [],
    onSome: notice => [
      h.div(
        [
          h.Role('alert'),
          h.Class(
            'mx-4 flex items-center justify-between gap-3 rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger sm:mx-8 lg:mx-12',
          ),
        ],
        [
          notice,
          h.button(
            [
              h.Type('button'),
              h.AriaLabel('Dismiss'),
              h.OnClick(Message.ClickedDismissNotice()),
              h.Class('shrink-0'),
            ],
            [Icon.close('size-4')],
          ),
        ],
      ),
    ],
  })

const loadedView = (
  model: Model,
  loaded: LoadedTitle,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('flex flex-col gap-8 pb-16')],
    [
      heroView(model, loaded.page, h),
      ...noticeView(model, h),
      ...(model.kind === 'series' ? episodesView(model, loaded, h) : []),
    ],
  )

const loadingView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('flex flex-col gap-4 px-4 pt-[40svh] sm:px-8 lg:px-12')],
    [
      h.div([h.Class('skeleton h-12 w-64 rounded-lg')]),
      h.div([h.Class('skeleton h-4 w-80 max-w-full rounded')]),
      h.div([h.Class('skeleton h-16 w-full max-w-2xl rounded')]),
      h.div([h.Class('skeleton h-11 w-40 rounded-full')]),
    ],
  )

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [],
    [
      AsyncData.match(model.title, {
        onIdle: () => loadingView(h),
        onLoading: () => loadingView(h),
        onFailure: error =>
          errorPanelView(
            "Couldn't load this title",
            error,
            Message.ClickedRetry(),
            h,
          ),
        onRefreshing: loaded => loadedView(model, loaded, h),
        onStale: ({ data }) => loadedView(model, data, h),
        onSuccess: loaded => loadedView(model, loaded, h),
      }),
      h.submodel({
        slotId: 'title-source-picker',
        model: model.picker,
        view: SourcePicker.view,
        toParentMessage: toGotSourcePickerMessage,
      }),
    ],
  ),
)
