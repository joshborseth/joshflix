import {
  Command,
  click,
  expect,
  expectOutMessage,
  given,
  role,
  scene,
} from 'foldkit/scene'
import { describe, test } from 'vitest'

import { CardSubject } from '../domain/cardSubject'
import * as Fixture from '../test/fixture'
import {
  FetchHome,
  Message,
  OutMessage,
  init,
  load,
  update,
  view,
} from './home'

const continueCard = Fixture.homeFeed.continueWatching[0]!

const loadedFeed = () =>
  update(
    load(init()).model,
    Message.SucceededFetchHome({ feed: Fixture.homeFeed }),
  ).model

describe('home', () => {
  test('the feed shows Continue Watching, My List and the server rows', () => {
    scene(
      { update, view },
      given(loadedFeed()),
      expect(role('heading', { name: 'Continue Watching' })).toExist(),
      expect(role('link', { name: /Resume Harbor Lights/ })).toHaveAttr(
        'href',
        '/watch/series/tt9000001:1:3',
      ),
      expect(role('heading', { name: 'My List' })).toExist(),
      expect(role('heading', { name: 'Popular movies' })).toExist(),
      expect(role('link', { name: /Night Train/ })).toExist(),
    )
  })

  test('a card menu asks the app to open it', () => {
    scene(
      { update, view },
      given(loadedFeed()),
      click(role('button', { name: 'More options for Harbor Lights' })),
      expectOutMessage(
        OutMessage.RequestedCardMenu({
          subject: CardSubject.ContinueWatching({ card: continueCard }),
        }),
      ),
    )
  })

  test('a failed feed can be retried', () => {
    scene(
      { update, view },
      given(
        update(
          load(init()).model,
          Message.FailedFetchHome({ error: 'offline' }),
        ).model,
      ),
      click(role('button', { name: 'Try again' })),
      Command.expectExact(FetchHome),
      Command.resolve(
        FetchHome,
        Message.SucceededFetchHome({ feed: Fixture.homeFeed }),
      ),
      Command.expectNone(),
      expect(role('heading', { name: 'Continue Watching' })).toExist(),
    )
  })
})
