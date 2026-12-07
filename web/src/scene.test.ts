import { Option } from 'effect'
import {
  Command,
  Mount,
  click,
  expect,
  given,
  label,
  role,
  scene,
  submit,
  type,
} from 'foldkit/scene'
import { fromString } from 'foldkit/url'
import { describe, test } from 'vitest'

import * as Dialog from '@foldkit/ui/dialog'

import * as CardMenu from './cardMenu'
import { libraryEntryOfPreview } from './domain/media'
import * as KeyForm from './keyForm'
import { FetchLibrary, Message, type Model, init, update, view } from './main'
import * as Home from './page/home'
import * as Fixture from './test/fixture'

const flags = { caps: Fixture.caps, currentYear: 2026 }

const startAt = (path: string): Model =>
  Option.match(fromString(`http://localhost${path}`), {
    onNone: () => {
      throw new Error(`bad test URL ${path}`)
    },
    onSome: url => init(flags, url).model,
  })

const withStatus = (model: Model, status: typeof Fixture.configuredStatus) =>
  update(model, Message.SucceededFetchStatus({ status }))

const nightTrain = Fixture.homeFeed.rows[0]!.items[0]!
const nightTrainItem = Fixture.libraryItem('tt8000001', 'Night Train')

/** Home with the status, library and feed loaded. */
const homeReady = (): Model => {
  const configured = withStatus(startAt('/'), Fixture.configuredStatus).model
  const withLibrary = update(
    configured,
    Message.SucceededFetchLibrary({ items: [] }),
  ).model
  return update(
    withLibrary,
    Message.GotHomeMessage({
      message: Home.Message.SucceededFetchHome({ feed: Fixture.homeFeed }),
    }),
  ).model
}

describe('app', () => {
  test('a server without a key shows setup, and saving one opens Home', () => {
    scene(
      { update, view },
      given(withStatus(startAt('/'), Fixture.unconfiguredStatus).model),
      expect(role('heading', { name: 'Welcome to Joshflix' })).toExist(),
      expect(role('navigation')).toBeAbsent(),
      type(label('Real-Debrid API key'), 'ABC123'),
      submit(role('form')),
      Command.expectExact(KeyForm.SaveApiKey({ apiKey: 'ABC123' })),
      Command.resolve(
        KeyForm.SaveApiKey,
        KeyForm.Message.SucceededSaveApiKey({
          status: Fixture.configuredStatus,
        }),
      ),
      Command.expectExact(FetchLibrary, Home.FetchHome),
      Command.resolveAll(
        [FetchLibrary, Message.SucceededFetchLibrary({ items: [] })],
        [
          Home.FetchHome,
          Home.Message.SucceededFetchHome({ feed: Fixture.homeFeed }),
        ],
      ),
      expect(role('heading', { name: 'Continue Watching' })).toExist(),
      expect(role('link', { name: 'Settings' })).toExist(),
    )
  })

  test('a page opened before setup waits for the key', () => {
    const result = withStatus(startAt('/settings'), Fixture.unconfiguredStatus)
    scene(
      { update, view },
      given(result.model),
      expect(role('heading', { name: 'Welcome to Joshflix' })).toExist(),
      expect(role('heading', { name: 'Settings' })).toBeAbsent(),
    )
  })

  test('adding a title to My List from a card updates the library and refreshes Home', () => {
    scene(
      { update, view },
      given(homeReady()),
      click(role('button', { name: 'More options for Night Train' })),
      Command.resolve(Dialog.ShowDialog, Dialog.Message.SucceededShowDialog()),
      Mount.resolve(
        Dialog.AcquireResources,
        Dialog.Message.SucceededAcquireResources(),
      ),
      click(role('button', { name: 'Add to My List' })),
      Command.expectExact(
        CardMenu.RunAction({
          action: CardMenu.MenuAction.AddToList({
            id: 'tt8000001',
            entry: libraryEntryOfPreview(nightTrain),
          }),
        }),
      ),
      Command.resolve(
        CardMenu.RunAction,
        CardMenu.Message.SucceededRunAction({
          action: CardMenu.MenuAction.AddToList({
            id: 'tt8000001',
            entry: libraryEntryOfPreview(nightTrain),
          }),
          maybeItems: Option.some([nightTrainItem]),
        }),
      ),
      Command.expectExact(Dialog.CloseDialog, Home.FetchHome),
      Command.resolveAll(
        [Dialog.CloseDialog, Dialog.Message.CompletedCloseDialog()],
        [
          Home.FetchHome,
          Home.Message.SucceededFetchHome({ feed: Fixture.homeFeed }),
        ],
      ),
      Mount.expectEnded(Dialog.AcquireResources),
    )
  })
})
