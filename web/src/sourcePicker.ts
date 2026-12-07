import clsx from 'clsx'
import { Array, Effect, Option, Result, Schema } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { Dialog } from '@foldkit/ui'

import { MediaKind } from './domain/media'
import { Caps, SourceList, SourceView } from './domain/playback'
import { fetchSources } from './endpoint'
import { watchRouter } from './route'
import { spinnerView } from './view/feedback'
import * as Icon from './view/icon'

/** The source list for one video, in a bottom sheet on phones and a dialog
 *  on wider screens. Each source links to the player with its id. */

// MODEL

export const Target = Schema.Struct({
  kind: MediaKind,
  videoId: Schema.String,
  heading: Schema.String,
})
export type Target = typeof Target.Type

export const SourcesAsyncData = AsyncData.Schema(SourceList, Schema.String)

export const Model = Schema.Struct({
  caps: Caps,
  dialog: Dialog.Model,
  maybeTarget: Schema.Option(Target),
  sources: SourcesAsyncData.schema,
  isShowingHidden: Schema.Boolean,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  GotDialogMessage: { message: Dialog.Message },
  SucceededFetchSources: { videoId: Schema.String, sources: SourceList },
  FailedFetchSources: { videoId: Schema.String, error: Schema.String },
  ClickedShowHidden: {},
  ClickedRetry: {},
  ClickedSource: {},
})
export type Message = typeof Message.Type

// INIT

export const DIALOG_ID = 'source-picker'

export const init = (caps: Caps): Model => ({
  caps,
  dialog: Dialog.init({ id: DIALOG_ID }),
  maybeTarget: Option.none(),
  sources: SourcesAsyncData.Idle(),
  isShowingHidden: false,
})

// COMMAND

export const FetchSources = Command.define('FetchSources', {
  args: { kind: MediaKind, videoId: Schema.String, caps: Caps },
  messages: [Message.SucceededFetchSources, Message.FailedFetchSources],
  execute: ({ kind, videoId, caps }) =>
    fetchSources(kind, videoId, caps).pipe(
      Effect.map(sources =>
        Message.SucceededFetchSources({ videoId, sources }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedFetchSources({ videoId, error })),
      ),
    ),
})

// UPDATE

type UpdateReturn = Update.Return<Model, Message>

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

const isCurrentTarget = (model: Model, videoId: string): boolean =>
  Option.exists(model.maybeTarget, target => target.videoId === videoId)

/** Opens the picker for a video and loads its sources. */
export const open = (model: Model, target: Target): UpdateReturn =>
  Update.combine(model, [
    current => ({
      model: modifyFields(current, {
        maybeTarget: () => Option.some(target),
        sources: () => SourcesAsyncData.Loading(),
        isShowingHidden: () => false,
      }),
      commands: [
        FetchSources({
          kind: target.kind,
          videoId: target.videoId,
          caps: current.caps,
        }),
      ],
    }),
    openDialog,
  ])

export const close = (model: Model): UpdateReturn => closeDialog(model)

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    GotDialogMessage: ({ message }) => foldDialog(model, message),

    SucceededFetchSources: ({ videoId, sources }) =>
      isCurrentTarget(model, videoId)
        ? {
            model: modifyFields(model, {
              sources: () => SourcesAsyncData.Success({ data: sources }),
            }),
          }
        : { model },

    FailedFetchSources: ({ videoId, error }) =>
      isCurrentTarget(model, videoId)
        ? {
            model: modifyFields(model, {
              sources: sources => AsyncData.settle(sources, Result.fail(error)),
            }),
          }
        : { model },

    ClickedShowHidden: () => ({
      model: modifyFields(model, { isShowingHidden: () => true }),
    }),

    ClickedRetry: () =>
      Option.match(model.maybeTarget, {
        onNone: () => ({ model }),
        onSome: target => ({
          model: modifyFields(model, {
            sources: () => SourcesAsyncData.Loading(),
          }),
          commands: [
            FetchSources({
              kind: target.kind,
              videoId: target.videoId,
              caps: model.caps,
            }),
          ],
        }),
      }),

    ClickedSource: () => closeDialog(model),
  })

// VIEW

const chipView = (
  label: string,
  className: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.span(
    [
      h.Class(
        clsx(
          'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.7rem] font-semibold',
          className,
        ),
      ),
    ],
    [label],
  )

const sourceFacts = (source: SourceView): ReadonlyArray<string> =>
  Array.getSomes([
    source.maybeSize,
    Option.map(source.maybeSeeders, seeders => `${seeders} seeders`),
    source.maybeTracker,
    Option.liftPredicate(source.languages.join(', '), text => text !== ''),
  ])

const sourceRowView = (
  target: Target,
  source: SourceView,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('li')(
    source.id,
    [],
    [
      h.a(
        [
          h.Href(
            watchRouter({
              kind: target.kind,
              videoId: target.videoId,
              maybeSource: Option.some(source.id),
              maybeStart: Option.none(),
            }),
          ),
          h.OnClick(Message.ClickedSource()),
          h.Class(
            clsx(
              'flex gap-3 rounded-xl px-3 py-3 transition hover:bg-surface-2 sm:px-4',
              Option.isSome(source.maybeHiddenReason) && 'opacity-70',
            ),
          ),
        ],
        [
          h.div(
            [
              h.Class(
                'grid w-14 shrink-0 place-items-center self-start rounded-lg bg-surface-2 py-2 text-xs font-bold text-ink ring-1 ring-line',
              ),
            ],
            [Option.getOrElse(source.maybeResolution, () => '?')],
          ),
          h.div(
            [h.Class('flex min-w-0 flex-1 flex-col gap-1.5')],
            [
              h.div(
                [h.Class('flex flex-wrap items-center gap-1.5')],
                [
                  ...(source.isCached
                    ? [
                        h.span(
                          [
                            h.AriaLabel('Cached: starts at once'),
                            h.Class(
                              'inline-flex items-center gap-0.5 rounded-md bg-warning/15 px-1.5 py-0.5 text-[0.7rem] font-semibold text-warning',
                            ),
                          ],
                          [Icon.bolt('size-3'), 'Cached'],
                        ),
                      ]
                    : []),
                  ...(source.isLastUsed
                    ? [
                        chipView(
                          'Last used',
                          'bg-accent/20 text-accent-light',
                          h,
                        ),
                      ]
                    : []),
                  ...Array.map(source.badges, badge =>
                    chipView(badge, 'bg-surface-3 text-muted', h),
                  ),
                ],
              ),
              h.div(
                [h.Class('text-sm leading-snug break-all text-ink')],
                [source.title],
              ),
              h.div(
                [h.Class('flex flex-wrap gap-x-2 text-xs text-faint')],
                [
                  ...Array.map(sourceFacts(source), fact =>
                    h.span(
                      [
                        h.Class(
                          "before:mr-2 before:content-['·'] first:before:hidden",
                        ),
                      ],
                      [fact],
                    ),
                  ),
                ],
              ),
              h.div(
                [
                  h.Class(
                    clsx(
                      'text-xs font-medium',
                      source.webPlayback === 'copy'
                        ? 'text-success'
                        : 'text-muted',
                    ),
                  ),
                ],
                [
                  source.webPlayback === 'copy'
                    ? 'Plays directly'
                    : 'Converted on server',
                  ...Option.match(source.maybeHiddenReason, {
                    onNone: () => [],
                    onSome: reason => [` · Hidden: ${reason}`],
                  }),
                ],
              ),
            ],
          ),
        ],
      ),
    ],
  )

const sourceListView = (
  model: Model,
  target: Target,
  list: SourceList,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => [
  ...Array.map(list.notices, notice =>
    h.p(
      [
        h.Class(
          'mx-3 rounded-lg bg-warning/10 px-3 py-2 text-sm text-warning sm:mx-4',
        ),
      ],
      [notice],
    ),
  ),
  ...(Array.isReadonlyArrayEmpty(list.sources)
    ? [
        h.p(
          [h.Class('px-4 py-8 text-center text-sm text-muted')],
          ['No sources found for this one.'],
        ),
      ]
    : [
        h.ul(
          [h.AriaLabel('Sources'), h.Class('flex flex-col')],
          Array.map(list.sources, source => sourceRowView(target, source, h)),
        ),
      ]),
  ...Array.match(list.hidden, {
    onEmpty: () => [],
    onNonEmpty: hidden =>
      model.isShowingHidden
        ? [
            h.h3(
              [
                h.Class(
                  'px-4 pt-4 pb-1 text-xs font-semibold tracking-widest text-faint uppercase',
                ),
              ],
              ['Hidden sources'],
            ),
            h.ul(
              [h.AriaLabel('Hidden sources'), h.Class('flex flex-col')],
              Array.map(hidden, source => sourceRowView(target, source, h)),
            ),
          ]
        : [
            h.button(
              [
                h.Type('button'),
                h.OnClick(Message.ClickedShowHidden()),
                h.Class(
                  'mx-auto my-3 rounded-full px-4 py-2 text-sm font-semibold text-accent-light hover:bg-surface-2',
                ),
              ],
              [
                hidden.length === 1
                  ? 'Show 1 hidden source'
                  : `Show ${hidden.length} hidden sources`,
              ],
            ),
          ],
  }),
]

const bodyView = (
  model: Model,
  target: Target,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  AsyncData.match(model.sources, {
    onIdle: () => [],
    onLoading: () => [
      h.div(
        [h.Class('flex flex-col items-center gap-3 py-12 text-sm text-muted')],
        [spinnerView('size-6', h), 'Finding sources…'],
      ),
    ],
    onFailure: error => [
      h.div(
        [
          h.Role('alert'),
          h.Class('flex flex-col items-center gap-3 px-6 py-10 text-center'),
        ],
        [
          h.p([h.Class('text-sm text-danger')], [error]),
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedRetry()),
              h.Class(
                'inline-flex items-center gap-2 rounded-full bg-surface-2 px-4 py-2 text-sm font-semibold text-ink ring-1 ring-line hover:bg-surface-3',
              ),
            ],
            [Icon.refresh('size-4'), 'Try again'],
          ),
        ],
      ),
    ],
    onRefreshing: list => sourceListView(model, target, list, h),
    onStale: ({ data }) => sourceListView(model, target, data, h),
    onSuccess: list => sourceListView(model, target, list, h),
  })

export const view = Submodel.defineView<Model, Message>((model, h) =>
  h.submodel({
    slotId: 'source-picker-dialog',
    model: model.dialog,
    view: Dialog.view,
    toParentMessage: toGotDialogMessage,
    viewInputs: {
      toView: ({ dialog, backdrop, panel, title, closeButton, isVisible }) =>
        h.dialog(
          [...dialog, h.Class('bg-transparent')],
          isVisible
            ? Option.match(model.maybeTarget, {
                onNone: () => [],
                onSome: target => [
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
                        'pb-safe fixed inset-x-0 bottom-0 flex max-h-[85svh] flex-col overflow-hidden rounded-t-3xl bg-raised shadow-2xl ring-1 ring-line animate-fade-in sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[80vh] sm:w-[min(42rem,calc(100vw-4rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl sm:pb-0',
                      ),
                    ],
                    [
                      h.div(
                        [
                          h.Class(
                            'flex items-start justify-between gap-4 border-b border-line px-4 pt-4 pb-3 sm:px-6',
                          ),
                        ],
                        [
                          h.div(
                            [h.Class('min-w-0')],
                            [
                              h.h2(
                                [
                                  ...title,
                                  h.Class('text-lg font-semibold text-ink'),
                                ],
                                ['Choose a source'],
                              ),
                              h.p(
                                [h.Class('truncate text-sm text-muted')],
                                [target.heading],
                              ),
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
                      h.div(
                        [
                          h.Class(
                            'flex flex-col overflow-y-auto overscroll-contain py-2 sm:px-2',
                          ),
                        ],
                        bodyView(model, target, h),
                      ),
                    ],
                  ),
                ],
              })
            : [],
        ),
    },
  }),
)
