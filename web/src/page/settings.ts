import clsx from 'clsx'
import { Array, Effect, Option, Result, Schema } from 'effect'
import { AsyncData, Command, Submodel, Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { Select, Switch } from '@foldkit/ui'

import {
  LANGUAGES,
  SettingsChange,
  Status,
  WebSettings,
} from '../domain/account'
import { changeSettings, fetchSettings, removeApiKey } from '../endpoint'
import * as KeyForm from '../keyForm'
import { errorPanelView, spinnerView } from '../view/feedback'

// MODEL

export const KeyAction = defineTaggedUnion({
  Idle: {},
  Changing: {},
  ConfirmingRemoval: {},
  Removing: {},
  FailedRemoval: { error: Schema.String },
})
export type KeyAction = typeof KeyAction.Type

export const SettingsAsyncData = AsyncData.Schema(WebSettings, Schema.String)

export const Model = Schema.Struct({
  settings: SettingsAsyncData.schema,
  maybeSaveError: Schema.Option(Schema.String),
  keyAction: KeyAction,
  keyForm: KeyForm.Model,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchSettings: { settings: WebSettings },
  FailedFetchSettings: { error: Schema.String },
  ChangedSetting: { change: SettingsChange },
  SucceededChangeSettings: { settings: WebSettings },
  FailedChangeSettings: { error: Schema.String },
  ClickedRetry: {},
  ClickedChangeKey: {},
  ClickedCancelKeyAction: {},
  ClickedRemoveKey: {},
  ClickedConfirmRemoveKey: {},
  SucceededRemoveApiKey: { status: Status },
  FailedRemoveApiKey: { error: Schema.String },
  GotKeyFormMessage: { message: KeyForm.Message },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  ChangedStatus: { status: Status },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const init = (): Model => ({
  settings: SettingsAsyncData.Idle(),
  maybeSaveError: Option.none(),
  keyAction: KeyAction.Idle(),
  keyForm: KeyForm.init('settings-key'),
})

// COMMAND

export const FetchSettings = Command.define('FetchSettings', {
  messages: [Message.SucceededFetchSettings, Message.FailedFetchSettings],
  execute: fetchSettings.pipe(
    Effect.map(settings => Message.SucceededFetchSettings({ settings })),
    Effect.catch(error =>
      Effect.succeed(Message.FailedFetchSettings({ error })),
    ),
  ),
})

export const ChangeSettings = Command.define('ChangeSettings', {
  args: { change: SettingsChange },
  messages: [Message.SucceededChangeSettings, Message.FailedChangeSettings],
  execute: ({ change }) =>
    changeSettings(change).pipe(
      Effect.map(settings => Message.SucceededChangeSettings({ settings })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedChangeSettings({ error })),
      ),
    ),
})

export const RemoveApiKey = Command.define('RemoveApiKey', {
  messages: [Message.SucceededRemoveApiKey, Message.FailedRemoveApiKey],
  execute: removeApiKey.pipe(
    Effect.map(status => Message.SucceededRemoveApiKey({ status })),
    Effect.catch(error =>
      Effect.succeed(Message.FailedRemoveApiKey({ error })),
    ),
  ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

/** Entering Settings: load the settings, or refresh the ones on screen. */
export const load = (model: Model): Update.Return<Model, Message> =>
  Option.match(AsyncData.revalidateOrLoad(model.settings), {
    onNone: () => ({ model }),
    onSome: settings => ({
      model: modifyFields(model, { settings: () => settings }),
      commands: [FetchSettings()],
    }),
  })

/** Applies a change locally so the control answers at once. */
export const applyChange = (
  settings: WebSettings,
  change: SettingsChange,
): WebSettings => {
  if ('isSubtitlesEnabled' in change) {
    return modifyFields(settings, {
      isSubtitlesEnabled: () => change.isSubtitlesEnabled,
    })
  }
  if ('subtitleLanguages' in change) {
    return modifyFields(settings, {
      subtitleLanguages: () => change.subtitleLanguages,
    })
  }
  if ('maybeAudioLanguage' in change) {
    return modifyFields(settings, {
      maybeAudioLanguage: () => change.maybeAudioLanguage,
    })
  }
  return modifyFields(settings, {
    isAutoplayNextEnabled: () => change.isAutoplayNextEnabled,
  })
}

const foldKeyFormOutMessage = KeyForm.OutMessage.match<
  Update.StepWithOutMessage<Model, Message, OutMessage>
>({
  SavedApiKey:
    ({ status }) =>
    model => ({
      model: modifyFields(model, { keyAction: () => KeyAction.Idle() }),
      outMessage: OutMessage.ChangedStatus({ status }),
    }),
})

const foldKeyForm = Update.foldChild({
  update: KeyForm.update,
  read: (model: Model) => Option.some(model.keyForm),
  write: (model, nextKeyForm) =>
    modifyFields(model, { keyForm: () => nextKeyForm }),
  toParentMessage: message => Message.GotKeyFormMessage({ message }),
  foldOutMessage: foldKeyFormOutMessage,
})

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchSettings: ({ settings }) => ({
      model: modifyFields(model, {
        settings: () => SettingsAsyncData.Success({ data: settings }),
      }),
    }),

    FailedFetchSettings: ({ error }) => ({
      model: modifyFields(model, {
        settings: settings => AsyncData.settle(settings, Result.fail(error)),
      }),
    }),

    ChangedSetting: ({ change }) => ({
      model: modifyFields(model, {
        settings: AsyncData.map(settings => applyChange(settings, change)),
        maybeSaveError: () => Option.none(),
      }),
      commands: [ChangeSettings({ change })],
    }),

    SucceededChangeSettings: ({ settings }) => ({
      model: modifyFields(model, {
        settings: () => SettingsAsyncData.Success({ data: settings }),
      }),
    }),

    FailedChangeSettings: ({ error }) => ({
      model: modifyFields(model, {
        maybeSaveError: () => Option.some(error),
        settings: settings =>
          Option.getOrElse(AsyncData.revalidate(settings), () => settings),
      }),
      commands: [FetchSettings()],
    }),

    ClickedRetry: () => load(model),

    ClickedChangeKey: () => ({
      model: modifyFields(model, {
        keyAction: () => KeyAction.Changing(),
        keyForm: () => KeyForm.init('settings-key'),
      }),
    }),

    ClickedCancelKeyAction: () => ({
      model: modifyFields(model, { keyAction: () => KeyAction.Idle() }),
    }),

    ClickedRemoveKey: () => ({
      model: modifyFields(model, {
        keyAction: () => KeyAction.ConfirmingRemoval(),
      }),
    }),

    ClickedConfirmRemoveKey: () => ({
      model: modifyFields(model, { keyAction: () => KeyAction.Removing() }),
      commands: [RemoveApiKey()],
    }),

    SucceededRemoveApiKey: ({ status }) => ({
      model: modifyFields(model, { keyAction: () => KeyAction.Idle() }),
      outMessage: OutMessage.ChangedStatus({ status }),
    }),

    FailedRemoveApiKey: ({ error }) => ({
      model: modifyFields(model, {
        keyAction: () => KeyAction.FailedRemoval({ error }),
      }),
    }),

    GotKeyFormMessage: ({ message }) => foldKeyForm(model, message),
  })

// VIEW

export type ViewInputs = Readonly<{ status: Status }>

const sectionView = (
  title: string,
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('section')(
    title,
    [h.AriaLabel(title), h.Class('flex flex-col gap-3')],
    [
      h.h2(
        [h.Class('text-xs font-semibold tracking-widest text-faint uppercase')],
        [title],
      ),
      h.div(
        [
          h.Class(
            'divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line',
          ),
        ],
        children,
      ),
    ],
  )

const rowClass = 'flex items-center justify-between gap-4 px-4 py-4 sm:px-5'

const smallButtonClass = (variant: 'Neutral' | 'Danger' | 'Primary') =>
  clsx(
    'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition disabled:opacity-50',
    {
      'bg-surface-2 text-ink ring-1 ring-line hover:bg-surface-3':
        variant === 'Neutral',
      'bg-danger/15 text-danger hover:bg-danger/25': variant === 'Danger',
      'bg-accent text-white hover:bg-accent-light hover:text-bg':
        variant === 'Primary',
    },
  )

const accountSummaryView = (status: Status, h: HtmlBuilder<Message>): Html =>
  h.div(
    [h.Class('min-w-0')],
    [
      h.div(
        [h.Class('truncate font-medium text-ink')],
        [Option.getOrElse(status.maybeRdUsername, () => 'Real-Debrid')],
      ),
      h.div(
        [h.Class('text-sm text-muted')],
        [
          Option.match(status.maybeRdPremiumDays, {
            onNone: () => 'No premium',
            onSome: days =>
              days === 1
                ? 'Premium · 1 day left'
                : `Premium · ${days} days left`,
          }),
        ],
      ),
    ],
  )

const keyActionView = (model: Model, h: HtmlBuilder<Message>): Html =>
  KeyAction.match(model.keyAction, {
    Idle: () =>
      h.div(
        [h.Class('flex flex-wrap gap-2')],
        [
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedChangeKey()),
              h.Class(smallButtonClass('Neutral')),
            ],
            ['Change key'],
          ),
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedRemoveKey()),
              h.Class(smallButtonClass('Danger')),
            ],
            ['Remove key'],
          ),
        ],
      ),
    Changing: () => h.empty,
    ConfirmingRemoval: () => removalConfirmView(Option.none(), false, h),
    Removing: () => removalConfirmView(Option.none(), true, h),
    FailedRemoval: ({ error }) =>
      removalConfirmView(Option.some(error), false, h),
  })

const removalConfirmView = (
  maybeError: Option.Option<string>,
  isRemoving: boolean,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('alertdialog'),
      h.AriaLabel('Remove key'),
      h.Class('flex flex-col gap-2'),
    ],
    [
      h.p(
        [h.Class('text-sm text-muted')],
        ['Remove the key? Playback stops working until you add one again.'],
      ),
      ...Option.match(maybeError, {
        onNone: () => [],
        onSome: error => [
          h.p([h.Role('alert'), h.Class('text-sm text-danger')], [error]),
        ],
      }),
      h.div(
        [h.Class('flex gap-2')],
        [
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedCancelKeyAction()),
              h.Disabled(isRemoving),
              h.Class(smallButtonClass('Neutral')),
            ],
            ['Cancel'],
          ),
          h.button(
            [
              h.Type('button'),
              h.OnClick(Message.ClickedConfirmRemoveKey()),
              h.Disabled(isRemoving),
              h.Class(smallButtonClass('Danger')),
            ],
            isRemoving ? [spinnerView('size-4', h), 'Removing…'] : ['Remove'],
          ),
        ],
      ),
    ],
  )

const accountView = (
  model: Model,
  status: Status,
  h: HtmlBuilder<Message>,
): Html =>
  sectionView(
    'Real-Debrid',
    [
      h.div(
        [h.Class(clsx(rowClass, 'flex-wrap'))],
        [accountSummaryView(status, h), keyActionView(model, h)],
      ),
      ...(model.keyAction._tag === 'Changing'
        ? [
            h.div(
              [h.Class('flex flex-col gap-3 px-4 py-4 sm:px-5')],
              [
                h.submodel({
                  slotId: 'settings-key-form',
                  model: model.keyForm,
                  view: KeyForm.view,
                  toParentMessage: message =>
                    Message.GotKeyFormMessage({ message }),
                }),
                h.button(
                  [
                    h.Type('button'),
                    h.OnClick(Message.ClickedCancelKeyAction()),
                    h.Class('self-start text-sm text-muted hover:text-ink'),
                  ],
                  ['Cancel'],
                ),
              ],
            ),
          ]
        : []),
    ],
    h,
  )

const switchRowView = (
  id: string,
  label: string,
  description: string,
  isChecked: boolean,
  toChange: (isChecked: boolean) => SettingsChange,
  h: HtmlBuilder<Message>,
): Html =>
  Switch.view(
    {
      id,
      isChecked,
      hasDescription: true,
      onToggle: isOn => Message.ChangedSetting({ change: toChange(isOn) }),
      toView: attributes =>
        h.div(
          [h.Class(rowClass)],
          [
            h.div(
              [h.Class('min-w-0 flex-1')],
              [
                h.label(
                  [...attributes.label, h.Class('font-medium text-ink')],
                  [label],
                ),
                h.p(
                  [...attributes.description, h.Class('text-sm text-muted')],
                  [description],
                ),
              ],
            ),
            h.button(
              [
                ...attributes.button,
                h.Class(
                  clsx(
                    'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition',
                    isChecked ? 'bg-accent' : 'bg-surface-3',
                  ),
                ),
              ],
              [
                h.span([
                  h.Class(
                    clsx(
                      'inline-block size-5 rounded-full bg-white shadow transition',
                      isChecked ? 'translate-x-6' : 'translate-x-1',
                    ),
                  ),
                ]),
              ],
            ),
          ],
        ),
    },
    h,
  )

const languageSelectView = (
  id: string,
  label: string,
  value: string,
  defaultOption: Option.Option<string>,
  toChange: (value: string) => SettingsChange,
  h: HtmlBuilder<Message>,
): Html =>
  Select.view(
    {
      id,
      value,
      onChange: selected =>
        Message.ChangedSetting({ change: toChange(selected) }),
      toView: attributes =>
        h.div(
          [h.Class(rowClass)],
          [
            h.label(
              [...attributes.label, h.Class('font-medium text-ink')],
              [label],
            ),
            h.select(
              [
                ...attributes.select,
                h.Class(
                  'max-w-[11rem] rounded-full bg-surface-2 px-4 py-2 text-sm text-ink ring-1 ring-line focus:ring-2 focus:ring-accent focus:outline-none',
                ),
              ],
              [
                ...Option.match(defaultOption, {
                  onNone: () => [],
                  onSome: defaultLabel => [
                    h.option([h.Value('')], [defaultLabel]),
                  ],
                }),
                ...Array.map(LANGUAGES, language =>
                  h.keyed('option')(
                    language.code,
                    [h.Value(language.code)],
                    [language.name],
                  ),
                ),
              ],
            ),
          ],
        ),
    },
    h,
  )

const playbackView = (settings: WebSettings, h: HtmlBuilder<Message>): Html =>
  sectionView(
    'Playback',
    [
      switchRowView(
        'setting-subtitles',
        'Subtitles',
        'Turn subtitles on when a video starts.',
        settings.isSubtitlesEnabled,
        isSubtitlesEnabled => ({ isSubtitlesEnabled }),
        h,
      ),
      languageSelectView(
        'setting-subtitle-language',
        'Subtitle language',
        Option.getOrElse(Array.head(settings.subtitleLanguages), () => 'eng'),
        Option.none(),
        code => ({ subtitleLanguages: [code] }),
        h,
      ),
      languageSelectView(
        'setting-audio-language',
        'Audio language',
        Option.getOrElse(settings.maybeAudioLanguage, () => ''),
        Option.some("File's default"),
        code => ({
          maybeAudioLanguage: Option.liftPredicate(
            code,
            selected => selected !== '',
          ),
        }),
        h,
      ),
      switchRowView(
        'setting-autoplay',
        'Autoplay next episode',
        'Start the next episode when one ends.',
        settings.isAutoplayNextEnabled,
        isAutoplayNextEnabled => ({ isAutoplayNextEnabled }),
        h,
      ),
    ],
    h,
  )

const settingsView = (model: Model, h: HtmlBuilder<Message>): Html =>
  AsyncData.match(model.settings, {
    onIdle: () => h.empty,
    onLoading: () =>
      h.div(
        [h.Class('grid place-items-center py-10')],
        [spinnerView('size-6', h)],
      ),
    onFailure: error =>
      errorPanelView(
        "Couldn't load settings",
        error,
        Message.ClickedRetry(),
        h,
      ),
    onRefreshing: settings => playbackView(settings, h),
    onStale: ({ data }) => playbackView(data, h),
    onSuccess: settings => playbackView(settings, h),
  })

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { status }, h): Html =>
    h.div(
      [
        h.Class(
          'mx-auto flex max-w-2xl flex-col gap-8 px-4 pt-6 pb-16 sm:px-8 sm:pt-10',
        ),
      ],
      [
        h.h1(
          [h.Class('text-2xl font-bold tracking-tight text-ink sm:text-3xl')],
          ['Settings'],
        ),
        accountView(model, status, h),
        ...Option.match(model.maybeSaveError, {
          onNone: () => [],
          onSome: error => [
            h.p(
              [
                h.Role('alert'),
                h.Class(
                  'rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger',
                ),
              ],
              [`Couldn't save that change: ${error}`],
            ),
          ],
        }),
        settingsView(model, h),
        sectionView(
          'About',
          [
            h.div(
              [h.Class(rowClass)],
              [
                h.span([h.Class('font-medium text-ink')], ['Version']),
                h.span(
                  [h.Class('text-sm text-muted tabular-nums')],
                  [status.version],
                ),
              ],
            ),
            h.div(
              [h.Class(rowClass)],
              [
                h.span([h.Class('font-medium text-ink')], ['License']),
                h.span([h.Class('text-sm text-muted')], ['GPL-3.0']),
              ],
            ),
          ],
          h,
        ),
      ],
    ),
)
