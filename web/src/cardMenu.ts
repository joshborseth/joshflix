import clsx from 'clsx'
import { Array, Effect, Option, Schema } from 'effect'
import { Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { Dialog } from '@foldkit/ui'

import { CardSubject } from './domain/cardSubject'
import {
  LibraryEntry,
  LibraryItem,
  VideoRef,
  episodeLabel,
  videoIdOf,
  videoRefFromId,
} from './domain/media'
import {
  addToLibrary,
  hideFromContinueWatching,
  markUnwatched,
  markWatched,
  removeFromLibrary,
} from './endpoint'
import { titleRouter } from './route'
import * as SourcePicker from './sourcePicker'
import { spinnerView } from './view/feedback'
import * as Icon from './view/icon'

/** The "⋯" menu of a card or an episode: Continue Watching, watched state,
 *  My List and the source list. One instance lives at the root. */

// MODEL

export const MenuAction = defineTaggedUnion({
  HideFromContinueWatching: { metaId: Schema.String },
  MarkWatched: { video: VideoRef, isEarlierIncluded: Schema.Boolean },
  MarkUnwatched: { video: VideoRef },
  AddToList: { id: Schema.String, entry: LibraryEntry },
  RemoveFromList: { id: Schema.String },
  ChooseSource: { target: SourcePicker.Target },
})
export type MenuAction = typeof MenuAction.Type

export const Progress = defineTaggedUnion({
  Idle: {},
  Working: { action: MenuAction },
  Failed: { error: Schema.String },
})
export type Progress = typeof Progress.Type

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  maybeSubject: Schema.Option(CardSubject),
  progress: Progress,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  GotDialogMessage: { message: Dialog.Message },
  ClickedAction: { action: MenuAction },
  SucceededRunAction: {
    action: MenuAction,
    maybeItems: Schema.Option(Schema.Array(LibraryItem)),
  },
  FailedRunAction: { error: Schema.String },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  ChangedWatchState: {},
  ChangedLibrary: { items: Schema.Array(LibraryItem) },
  RequestedSources: { target: SourcePicker.Target },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const DIALOG_ID = 'card-menu'

export const init = (): Model => ({
  dialog: Dialog.init({ id: DIALOG_ID }),
  maybeSubject: Option.none(),
  progress: Progress.Idle(),
})

// COMMAND

const runAction = (
  action: MenuAction,
): Effect.Effect<Option.Option<ReadonlyArray<LibraryItem>>, string> =>
  MenuAction.match(action, {
    HideFromContinueWatching: ({ metaId }) =>
      hideFromContinueWatching(metaId).pipe(Effect.as(Option.none())),
    MarkWatched: ({ video, isEarlierIncluded }) =>
      markWatched(video, isEarlierIncluded).pipe(Effect.as(Option.none())),
    MarkUnwatched: ({ video }) =>
      markUnwatched(video).pipe(Effect.as(Option.none())),
    AddToList: ({ id, entry }) =>
      addToLibrary(id, entry).pipe(Effect.map(Option.some)),
    RemoveFromList: ({ id }) =>
      removeFromLibrary(id).pipe(Effect.map(Option.some)),
    ChooseSource: () => Effect.succeed(Option.none()),
  })

export const RunAction = Command.define('RunAction', {
  args: { action: MenuAction },
  messages: [Message.SucceededRunAction, Message.FailedRunAction],
  execute: ({ action }) =>
    runAction(action).pipe(
      Effect.map(maybeItems =>
        Message.SucceededRunAction({ action, maybeItems }),
      ),
      Effect.catch(error => Effect.succeed(Message.FailedRunAction({ error }))),
    ),
})

// UPDATE

type UpdateReturn = Update.ReturnWithOutMessage<Model, Message, OutMessage>

const readDialog = (model: Model) => Option.some(model.dialog)

const writeDialog = (model: Model, dialog: Dialog.Model): Model =>
  modifyFields(model, { dialog: () => dialog })

const toGotDialogMessage = (message: Dialog.Message): Message =>
  Message.GotDialogMessage({ message })

const ignoreDialogOutMessage = (): Update.Step<Model, Message> => model => ({
  model,
})

const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: readDialog,
  write: writeDialog,
  toParentMessage: toGotDialogMessage,
  foldOutMessage: ignoreDialogOutMessage,
})

const openDialog = Update.foldChildStep({
  update: Dialog.open,
  read: readDialog,
  write: writeDialog,
  toParentMessage: toGotDialogMessage,
  foldOutMessage: ignoreDialogOutMessage,
})

const closeDialog = Update.foldChildStep({
  update: Dialog.close,
  read: readDialog,
  write: writeDialog,
  toParentMessage: toGotDialogMessage,
  foldOutMessage: ignoreDialogOutMessage,
})

/** Opens the menu for a card. */
export const open = (
  model: Model,
  subject: CardSubject,
): Update.Return<Model, Message> =>
  openDialog(
    modifyFields(model, {
      maybeSubject: () => Option.some(subject),
      progress: () => Progress.Idle(),
    }),
  )

const outMessageOf = (
  action: MenuAction,
  maybeItems: Option.Option<ReadonlyArray<LibraryItem>>,
): OutMessage =>
  Option.match(maybeItems, {
    onSome: items => OutMessage.ChangedLibrary({ items }),
    onNone: () =>
      action._tag === 'ChooseSource'
        ? OutMessage.RequestedSources({ target: action.target })
        : OutMessage.ChangedWatchState(),
  })

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    GotDialogMessage: ({ message }) => foldDialog(model, message),

    ClickedAction: ({ action }) =>
      action._tag === 'ChooseSource'
        ? {
            ...closeDialog(model),
            outMessage: OutMessage.RequestedSources({ target: action.target }),
          }
        : {
            model: modifyFields(model, {
              progress: () => Progress.Working({ action }),
            }),
            commands: [RunAction({ action })],
          },

    SucceededRunAction: ({ action, maybeItems }) => ({
      ...closeDialog(modifyFields(model, { progress: () => Progress.Idle() })),
      outMessage: outMessageOf(action, maybeItems),
    }),

    FailedRunAction: ({ error }) => ({
      model: modifyFields(model, {
        progress: () => Progress.Failed({ error }),
      }),
    }),
  })

// VIEW

export type ViewInputs = Readonly<{
  /** Ids of the titles in My List. */
  libraryIds: ReadonlyArray<string>
}>

type MenuItem = Readonly<{
  key: string
  label: string
  icon: Html
  action: MenuAction
  isDanger?: boolean
}>

const listItems = (
  id: string,
  entry: LibraryEntry,
  libraryIds: ReadonlyArray<string>,
): ReadonlyArray<MenuItem> =>
  Array.contains(libraryIds, id)
    ? [
        {
          key: 'remove-list',
          label: 'Remove from My List',
          icon: Icon.check('size-5'),
          action: MenuAction.RemoveFromList({ id }),
        },
      ]
    : [
        {
          key: 'add-list',
          label: 'Add to My List',
          icon: Icon.plus('size-5'),
          action: MenuAction.AddToList({ id, entry }),
        },
      ]

const menuItems = (
  subject: CardSubject,
  libraryIds: ReadonlyArray<string>,
): ReadonlyArray<MenuItem> =>
  CardSubject.match(subject, {
    ContinueWatching: ({ card }) => [
      {
        key: 'hide',
        label: 'Remove from Continue Watching',
        icon: Icon.close('size-5'),
        action: MenuAction.HideFromContinueWatching({
          metaId: card.video.metaId,
        }),
      },
      ...(card.isUpNext
        ? []
        : [
            {
              key: 'watched',
              label: 'Mark as watched',
              icon: Icon.check('size-5'),
              action: MenuAction.MarkWatched({
                video: card.video,
                isEarlierIncluded: false,
              }),
            },
          ]),
      ...listItems(
        card.video.metaId,
        {
          kind: card.video.kind,
          name: card.name,
          maybePoster: card.maybePoster,
          maybeBackground: card.maybeBackground,
          maybeLogo: card.maybeLogo,
          maybeReleaseInfo: Option.none(),
        },
        libraryIds,
      ),
    ],
    Title: ({ id, entry }) => [
      ...listItems(id, entry, libraryIds),
      ...(entry.kind === 'movie'
        ? [
            {
              key: 'watched',
              label: 'Mark as watched',
              icon: Icon.check('size-5'),
              action: MenuAction.MarkWatched({
                video: videoRefFromId('movie', id),
                isEarlierIncluded: false,
              }),
            },
            {
              key: 'unwatched',
              label: 'Mark as unwatched',
              icon: Icon.refresh('size-5'),
              action: MenuAction.MarkUnwatched({
                video: videoRefFromId('movie', id),
              }),
            },
          ]
        : []),
    ],
    Episode: ({ video, name, isWatched, isFirst }) => [
      isWatched
        ? {
            key: 'unwatched',
            label: 'Mark as unwatched',
            icon: Icon.refresh('size-5'),
            action: MenuAction.MarkUnwatched({ video }),
          }
        : {
            key: 'watched',
            label: 'Mark as watched',
            icon: Icon.check('size-5'),
            action: MenuAction.MarkWatched({ video, isEarlierIncluded: false }),
          },
      ...(isFirst
        ? []
        : [
            {
              key: 'earlier',
              label: 'Mark this and earlier as watched',
              icon: Icon.check('size-5'),
              action: MenuAction.MarkWatched({
                video,
                isEarlierIncluded: true,
              }),
            },
          ]),
      {
        key: 'sources',
        label: 'Choose source',
        icon: Icon.bolt('size-5'),
        action: MenuAction.ChooseSource({
          target: {
            kind: video.kind,
            videoId: videoIdOf(video),
            heading: name,
          },
        }),
      },
    ],
  })

const subjectHeading = (subject: CardSubject): string =>
  CardSubject.match(subject, {
    ContinueWatching: ({ card }) => card.name,
    Title: ({ entry }) => entry.name,
    Episode: ({ name }) => name,
  })

const subjectSubheading = (subject: CardSubject): Option.Option<string> =>
  CardSubject.match(subject, {
    ContinueWatching: ({ card }) => episodeLabel(card.video),
    Title: () => Option.none(),
    Episode: () => Option.none(),
  })

const subjectTitleHref = (subject: CardSubject): string =>
  CardSubject.match(subject, {
    ContinueWatching: ({ card }) =>
      titleRouter({
        kind: card.video.kind,
        id: card.video.metaId,
        maybePick: Option.none(),
      }),
    Title: ({ id, entry }) =>
      titleRouter({ kind: entry.kind, id, maybePick: Option.none() }),
    Episode: ({ video }) =>
      titleRouter({
        kind: video.kind,
        id: video.metaId,
        maybePick: Option.none(),
      }),
  })

const itemClass =
  'flex w-full items-center gap-4 rounded-xl px-4 py-3.5 text-left text-base font-medium text-ink transition hover:bg-surface-2 disabled:opacity-50'

const menuItemView = (
  item: MenuItem,
  progress: Progress,
  h: HtmlBuilder<Message>,
): Html => {
  const isWorking =
    progress._tag === 'Working' && progress.action._tag === item.action._tag
  return h.keyed('li')(
    item.key,
    [],
    [
      h.button(
        [
          h.Type('button'),
          h.Disabled(progress._tag === 'Working'),
          h.OnClick(Message.ClickedAction({ action: item.action })),
          h.Class(itemClass),
        ],
        [
          h.span(
            [h.Class('grid size-6 place-items-center text-muted')],
            [isWorking ? spinnerView('size-5', h) : item.icon],
          ),
          item.label,
        ],
      ),
    ],
  )
}

const panelView = (
  model: Model,
  subject: CardSubject,
  libraryIds: ReadonlyArray<string>,
  title: Dialog.RenderInfo['title'],
  closeButton: Dialog.RenderInfo['closeButton'],
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => [
  h.div(
    [h.Class('flex items-start justify-between gap-4 px-5 pt-5 pb-2')],
    [
      h.div(
        [h.Class('min-w-0')],
        [
          h.h2(
            [...title, h.Class('truncate text-lg font-semibold text-ink')],
            [subjectHeading(subject)],
          ),
          ...Option.match(subjectSubheading(subject), {
            onNone: () => [],
            onSome: subheading => [
              h.p([h.Class('text-sm text-muted')], [subheading]),
            ],
          }),
        ],
      ),
      h.button(
        [
          ...closeButton,
          h.AriaLabel('Close'),
          h.Class(
            'grid size-9 shrink-0 place-items-center rounded-full bg-surface-2 text-muted hover:text-ink',
          ),
        ],
        [Icon.close('size-5')],
      ),
    ],
  ),
  ...(model.progress._tag === 'Failed'
    ? [
        h.p(
          [
            h.Role('alert'),
            h.Class(
              'mx-5 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger',
            ),
          ],
          [model.progress.error],
        ),
      ]
    : []),
  h.ul(
    [h.Class('flex flex-col px-2 pt-1 pb-3')],
    [
      ...Array.map(menuItems(subject, libraryIds), item =>
        menuItemView(item, model.progress, h),
      ),
      h.keyed('li')(
        'details',
        [],
        [
          h.a(
            [
              ...closeButton,
              h.Href(subjectTitleHref(subject)),
              h.Class(clsx(itemClass, 'no-underline')),
            ],
            [
              h.span(
                [h.Class('grid size-6 place-items-center text-muted')],
                [Icon.info('size-5')],
              ),
              'Details',
            ],
          ),
        ],
      ),
    ],
  ),
]

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { libraryIds }, h) =>
    h.submodel({
      slotId: 'card-menu-dialog',
      model: model.dialog,
      view: Dialog.view,
      toParentMessage: toGotDialogMessage,
      viewInputs: {
        toView: ({ dialog, backdrop, panel, title, closeButton, isVisible }) =>
          h.dialog(
            [...dialog, h.Class('bg-transparent')],
            isVisible
              ? Option.match(model.maybeSubject, {
                  onNone: () => [],
                  onSome: subject => [
                    h.div([
                      ...backdrop,
                      h.Class(
                        'fixed inset-0 bg-black/70 backdrop-blur-sm animate-fade-in',
                      ),
                    ]),
                    h.div(
                      [
                        ...panel,
                        h.Class(
                          'pb-safe fixed inset-x-0 bottom-0 rounded-t-3xl bg-raised shadow-2xl ring-1 ring-line animate-fade-in sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[24rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:pb-0',
                        ),
                      ],
                      panelView(
                        model,
                        subject,
                        libraryIds,
                        title,
                        closeButton,
                        h,
                      ),
                    ),
                  ],
                })
              : [],
          ),
      },
    }),
)
