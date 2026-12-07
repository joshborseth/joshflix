import { Effect, Schema, String } from 'effect'
import { Command, Submodel, type Update } from 'foldkit'
import { Html } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { defineTaggedUnion } from 'foldkit/schema'
import { modifyFields } from 'foldkit/struct'

import { Button, Input } from '@foldkit/ui'

import { Status } from './domain/account'
import { saveApiKey } from './endpoint'
import { spinnerView } from './view/feedback'

/** The "Paste your Real-Debrid API key" form, used by the welcome screen and
 *  by Settings when the key changes. */

export const API_TOKEN_URL = 'https://real-debrid.com/apitoken'

// MODEL

export const Submission = defineTaggedUnion({
  Editing: {},
  Submitting: {},
  Failed: { error: Schema.String },
})
export type Submission = typeof Submission.Type

export const Model = Schema.Struct({
  id: Schema.String,
  apiKey: Schema.String,
  submission: Submission,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  UpdatedApiKey: { value: Schema.String },
  SubmittedKeyForm: {},
  SucceededSaveApiKey: { status: Status },
  FailedSaveApiKey: { error: Schema.String },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  SavedApiKey: { status: Status },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const init = (id: string): Model => ({
  id,
  apiKey: '',
  submission: Submission.Editing(),
})

// COMMAND

export const SaveApiKey = Command.define('SaveApiKey', {
  args: { apiKey: Schema.String },
  messages: [Message.SucceededSaveApiKey, Message.FailedSaveApiKey],
  execute: ({ apiKey }) =>
    saveApiKey(apiKey).pipe(
      Effect.map(status => Message.SucceededSaveApiKey({ status })),
      Effect.catch(error =>
        Effect.succeed(Message.FailedSaveApiKey({ error })),
      ),
    ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    UpdatedApiKey: ({ value }) => ({
      model: modifyFields(model, {
        apiKey: () => value,
        submission: submission =>
          Submission.matchOrElse(
            submission,
            { Submitting: () => submission },
            () => Submission.Editing(),
          ),
      }),
    }),

    SubmittedKeyForm: () => {
      const apiKey = model.apiKey.trim()
      if (model.submission._tag === 'Submitting' || String.isEmpty(apiKey)) {
        return { model }
      }
      return {
        model: modifyFields(model, {
          submission: () => Submission.Submitting(),
        }),
        commands: [SaveApiKey({ apiKey })],
      }
    },

    SucceededSaveApiKey: ({ status }) => ({
      model: init(model.id),
      outMessage: OutMessage.SavedApiKey({ status }),
    }),

    FailedSaveApiKey: ({ error }) => ({
      model: modifyFields(model, {
        submission: () => Submission.Failed({ error }),
      }),
    }),
  })

// VIEW

export const view = Submodel.defineView<Model, Message>((model, h): Html => {
  const isSubmitting = model.submission._tag === 'Submitting'
  const inputId = `${model.id}-input`

  return h.form(
    [
      h.OnSubmit(Message.SubmittedKeyForm()),
      h.Class('flex w-full flex-col gap-4'),
      h.Novalidate(true),
    ],
    [
      Input.view(
        {
          id: inputId,
          value: model.apiKey,
          onInput: value => Message.UpdatedApiKey({ value }),
          isInvalid: model.submission._tag === 'Failed',
          isDisabled: isSubmitting,
          hasDescription: true,
          placeholder: 'Paste the key here',
          toView: attributes =>
            h.div(
              [h.Class('flex flex-col gap-2')],
              [
                h.label(
                  [
                    ...attributes.label,
                    h.Class('text-sm font-medium text-ink'),
                  ],
                  ['Real-Debrid API key'],
                ),
                h.input([
                  ...attributes.input,
                  h.Autocomplete('off'),
                  h.Autocapitalize('off'),
                  h.Spellcheck(false),
                  h.Class(
                    'w-full rounded-xl bg-surface-2 px-4 py-3 font-mono text-sm text-ink ring-1 ring-line placeholder:text-faint focus:ring-2 focus:ring-accent focus:outline-none aria-invalid:ring-danger',
                  ),
                ]),
                h.p(
                  [...attributes.description, h.Class('text-xs text-muted')],
                  [
                    'Find it at ',
                    h.a(
                      [
                        h.Href(API_TOKEN_URL),
                        h.Target('_blank'),
                        h.Rel('noopener noreferrer'),
                        h.Class(
                          'font-medium text-accent-light underline-offset-2 hover:underline',
                        ),
                      ],
                      ['real-debrid.com/apitoken'],
                    ),
                    '. It is checked with Real-Debrid and stays on your server.',
                  ],
                ),
              ],
            ),
        },
        h,
      ),
      Submission.match(model.submission, {
        Editing: () => h.empty,
        Submitting: () => h.empty,
        Failed: ({ error }) =>
          h.p(
            [
              h.Role('alert'),
              h.Class('rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger'),
            ],
            [error],
          ),
      }),
      Button.view(
        {
          type: 'submit',
          isDisabled: isSubmitting || String.isEmpty(model.apiKey.trim()),
          toView: ({ button }) =>
            h.button(
              [
                ...button,
                h.Class(
                  'inline-flex items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-accent/30 transition hover:bg-accent-light hover:text-bg disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none',
                ),
              ],
              isSubmitting
                ? [spinnerView('size-4', h), 'Checking with Real-Debrid…']
                : ['Save key'],
            ),
        },
        h,
      ),
    ],
  )
})
