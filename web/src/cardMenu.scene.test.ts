import { Option } from 'effect'
import {
  Command,
  Mount,
  click,
  expect,
  expectOutMessage,
  given,
  role,
  scene,
  withViewInputs,
} from 'foldkit/scene'
import { describe, test } from 'vitest'

import * as Dialog from '@foldkit/ui/dialog'

import {
  MenuAction,
  Message,
  OutMessage,
  RunAction,
  init,
  open,
  update,
  view,
} from './cardMenu'
import { CardSubject } from './domain/cardSubject'
import { libraryEntryOfItem } from './domain/media'
import * as Fixture from './test/fixture'

const sceneView = withViewInputs(view, { libraryIds: [] })

const continueCard = Fixture.homeFeed.continueWatching[0]!
const movie = Fixture.libraryItem('tt8000002', 'Glass River')

const opened = (subject: CardSubject) => open(init(), subject).model

const resolveDialogMount = Mount.resolve(
  Dialog.AcquireResources,
  Dialog.Message.SucceededAcquireResources(),
)

describe('card menu', () => {
  test('Continue Watching offers hide, mark watched and My List', () => {
    scene(
      { update, view: sceneView() },
      given(opened(CardSubject.ContinueWatching({ card: continueCard }))),
      resolveDialogMount,
      expect(role('heading', { name: 'Harbor Lights' })).toExist(),
      expect(
        role('button', { name: 'Remove from Continue Watching' }),
      ).toExist(),
      expect(role('button', { name: 'Mark as watched' })).toExist(),
      expect(role('button', { name: 'Add to My List' })).toExist(),
      expect(role('link', { name: 'Details' })).toHaveAttr(
        'href',
        '/title/series/tt9000001',
      ),
    )
  })

  test('adding a title to My List reports the new list', () => {
    const subject = CardSubject.Title({
      id: movie.id,
      entry: libraryEntryOfItem(movie),
    })
    scene(
      { update, view: sceneView() },
      given(opened(subject)),
      resolveDialogMount,
      click(role('button', { name: 'Add to My List' })),
      Command.expectExact(RunAction),
      Command.resolve(
        RunAction,
        Message.SucceededRunAction({
          action: MenuAction.AddToList({
            id: movie.id,
            entry: libraryEntryOfItem(movie),
          }),
          maybeItems: Option.some([movie]),
        }),
      ),
      expectOutMessage(OutMessage.ChangedLibrary({ items: [movie] })),
      Command.resolve(
        Dialog.CloseDialog,
        Dialog.Message.CompletedCloseDialog(),
      ),
      Mount.expectEnded(Dialog.AcquireResources),
    )
  })

  test('a title already in My List offers removal', () => {
    scene(
      { update, view: sceneView({ libraryIds: [movie.id] }) },
      given(
        opened(
          CardSubject.Title({ id: movie.id, entry: libraryEntryOfItem(movie) }),
        ),
      ),
      resolveDialogMount,
      expect(role('button', { name: 'Remove from My List' })).toExist(),
      expect(role('button', { name: 'Add to My List' })).toBeAbsent(),
    )
  })

  test('a failed action shows its error and keeps the menu open', () => {
    scene(
      { update, view: sceneView() },
      given(opened(CardSubject.ContinueWatching({ card: continueCard }))),
      resolveDialogMount,
      click(role('button', { name: 'Remove from Continue Watching' })),
      Command.resolve(
        RunAction,
        Message.FailedRunAction({ error: 'The server is offline.' }),
      ),
      expect(role('alert')).toContainText('The server is offline.'),
    )
  })
})
