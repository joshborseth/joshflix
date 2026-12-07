import { Option } from 'effect'
import {
  Command,
  expectOutMessage,
  given,
  message,
  model,
  story,
} from 'foldkit/story'
import { modifyFields } from 'foldkit/struct'
import { describe, expect, test } from 'vitest'

import * as KeyForm from '../keyForm'
import * as Fixture from '../test/fixture'
import {
  ChangeSettings,
  FetchSettings,
  Message,
  OutMessage,
  RemoveApiKey,
  SettingsAsyncData,
  init,
  load,
  update,
} from './settings'

const loaded = () =>
  modifyFields(init(), {
    settings: () => SettingsAsyncData.Success({ data: Fixture.settings() }),
  })

const settingsOf = (model: ReturnType<typeof init>) =>
  model.settings._tag === 'Success'
    ? Option.some(model.settings.data)
    : Option.none()

describe('settings', () => {
  test('loading fetches the settings once', () => {
    const first = load(init())
    expect(first.model.settings._tag).toBe('Loading')
    expect(first.commands?.map(command => command.name)).toEqual([
      FetchSettings.name,
    ])
    expect(load(first.model).commands).toBeUndefined()
  })

  test('a change shows at once and keeps the server copy', () => {
    story(
      update,
      given(loaded()),
      message(Message.ChangedSetting({ change: { isSubtitlesEnabled: true } })),
      model(model => {
        expect(
          Option.map(
            settingsOf(model),
            settings => settings.isSubtitlesEnabled,
          ),
        ).toEqual(Option.some(true))
      }),
      Command.expectExact(
        ChangeSettings({ change: { isSubtitlesEnabled: true } }),
      ),
      Command.resolve(
        ChangeSettings,
        Message.SucceededChangeSettings({
          settings: Fixture.settings({ subtitles_enabled: true }),
        }),
      ),
      model(model => {
        expect(model.maybeSaveError).toEqual(Option.none())
      }),
    )
  })

  test('a failed change shows the error and reloads the settings', () => {
    story(
      update,
      given(loaded()),
      message(
        Message.ChangedSetting({ change: { isAutoplayNextEnabled: false } }),
      ),
      Command.resolve(
        ChangeSettings,
        Message.FailedChangeSettings({ error: 'The server is offline.' }),
      ),
      model(model => {
        expect(model.maybeSaveError).toEqual(
          Option.some('The server is offline.'),
        )
      }),
      Command.expectExact(FetchSettings),
      Command.resolve(
        FetchSettings,
        Message.SucceededFetchSettings({ settings: Fixture.settings() }),
      ),
      model(model => {
        expect(
          Option.map(
            settingsOf(model),
            settings => settings.isAutoplayNextEnabled,
          ),
        ).toEqual(Option.some(true))
      }),
    )
  })

  test('removing the key asks first, then reports the new status', () => {
    story(
      update,
      given(loaded()),
      message(Message.ClickedRemoveKey()),
      model(model => {
        expect(model.keyAction._tag).toBe('ConfirmingRemoval')
      }),
      Command.expectNone(),
      message(Message.ClickedConfirmRemoveKey()),
      Command.expectExact(RemoveApiKey),
      Command.resolve(
        RemoveApiKey,
        Message.SucceededRemoveApiKey({ status: Fixture.unconfiguredStatus }),
      ),
      model(model => {
        expect(model.keyAction._tag).toBe('Idle')
      }),
      expectOutMessage(
        OutMessage.ChangedStatus({ status: Fixture.unconfiguredStatus }),
      ),
    )
  })

  test('a new key from the key form changes the status', () => {
    story(
      update,
      given(loaded()),
      message(Message.ClickedChangeKey()),
      message(
        Message.GotKeyFormMessage({
          message: KeyForm.Message.UpdatedApiKey({ value: 'NEWKEY' }),
        }),
      ),
      message(
        Message.GotKeyFormMessage({
          message: KeyForm.Message.SubmittedKeyForm(),
        }),
      ),
      Command.expectExact(KeyForm.SaveApiKey),
      Command.resolve(
        KeyForm.SaveApiKey,
        KeyForm.Message.SucceededSaveApiKey({
          status: Fixture.configuredStatus,
        }),
      ),
      model(model => {
        expect(model.keyAction._tag).toBe('Idle')
      }),
      expectOutMessage(
        OutMessage.ChangedStatus({ status: Fixture.configuredStatus }),
      ),
    )
  })
})
