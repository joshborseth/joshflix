import {
  Command,
  expectNoOutMessage,
  expectOutMessage,
  given,
  message,
  model,
  story,
} from 'foldkit/story'
import { describe, expect, test } from 'vitest'

import { Message, OutMessage, SaveApiKey, init, update } from './keyForm'
import * as Fixture from './test/fixture'

describe('key form', () => {
  test('an empty key is not sent', () => {
    story(
      update,
      given(init('setup-key')),
      message(Message.UpdatedApiKey({ value: '   ' })),
      message(Message.SubmittedKeyForm()),
      model(model => {
        expect(model.submission._tag).toBe('Editing')
      }),
      Command.expectNone(),
    )
  })

  test('a saved key reports the new status and clears the field', () => {
    story(
      update,
      given(init('setup-key')),
      message(Message.UpdatedApiKey({ value: ' ABC123 ' })),
      message(Message.SubmittedKeyForm()),
      model(model => {
        expect(model.submission._tag).toBe('Submitting')
      }),
      Command.expectExact(SaveApiKey({ apiKey: 'ABC123' })),
      Command.resolve(
        SaveApiKey,
        Message.SucceededSaveApiKey({ status: Fixture.configuredStatus }),
      ),
      model(model => {
        expect(model.apiKey).toBe('')
        expect(model.submission._tag).toBe('Editing')
      }),
      expectOutMessage(
        OutMessage.SavedApiKey({ status: Fixture.configuredStatus }),
      ),
    )
  })

  test('a rejected key shows the error until the key is edited', () => {
    story(
      update,
      given(init('setup-key')),
      message(Message.UpdatedApiKey({ value: 'bad' })),
      message(Message.SubmittedKeyForm()),
      Command.resolve(
        SaveApiKey,
        Message.FailedSaveApiKey({ error: 'Real-Debrid rejected this key.' }),
      ),
      model(model => {
        expect(model.submission).toMatchObject({
          _tag: 'Failed',
          error: 'Real-Debrid rejected this key.',
        })
      }),
      expectNoOutMessage(),
      message(Message.UpdatedApiKey({ value: 'better' })),
      model(model => {
        expect(model.submission._tag).toBe('Editing')
      }),
    )
  })

  test('a second submit while saving is ignored', () => {
    story(
      update,
      given(init('setup-key')),
      message(Message.UpdatedApiKey({ value: 'key' })),
      message(Message.SubmittedKeyForm()),
      Command.resolve(
        SaveApiKey,
        Message.FailedSaveApiKey({ error: 'offline' }),
      ),
      message(Message.SubmittedKeyForm()),
      Command.expectExact(SaveApiKey),
      Command.resolve(
        SaveApiKey,
        Message.SucceededSaveApiKey({ status: Fixture.configuredStatus }),
      ),
    )
  })
})
