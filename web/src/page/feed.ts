import { Array, Option, Schema, pipe } from 'effect'
import { AsyncData } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'

import { CardSubject } from '../domain/cardSubject'
import {
  HomeFeed,
  MediaKind,
  MetaPreview,
  PlayTarget,
  Row,
  libraryEntryOfItem,
  libraryEntryOfPreview,
} from '../domain/media'
import { continueCard, menuOnly, posterCard } from '../view/card'
import { rowView } from '../view/row'

/** What Home, Movies and Shows share: the server's rows and a featured
 *  title with its play button. */

export const FeedAsyncData = AsyncData.Schema(HomeFeed, Schema.String)
export type FeedAsyncData = typeof FeedAsyncData.schema.Type

export const FeaturedPlay = Schema.Struct({
  id: Schema.String,
  play: PlayTarget,
})
export type FeaturedPlay = typeof FeaturedPlay.Type

export const FeaturedPlayAsyncData = AsyncData.Schema(
  FeaturedPlay,
  Schema.String,
)
export type FeaturedPlayAsyncData = typeof FeaturedPlayAsyncData.schema.Type

/** The first title with artwork in the first row that has one. */
export const featuredOf = (
  rows: ReadonlyArray<Row>,
): Option.Option<MetaPreview> =>
  pipe(
    rows,
    Array.flatMap(row => Array.take(row.items, 6)),
    Array.findFirst(preview => Option.isSome(preview.maybeBackground)),
  )

export const rowsOfKind = (
  rows: ReadonlyArray<Row>,
  kind: MediaKind,
): ReadonlyArray<Row> => Array.filter(rows, row => row.kind === kind)

/** The play target fetched for the featured title, if it is still the one
 *  featured. */
export const featuredPlayFor = (
  featured: MetaPreview,
  featuredPlay: FeaturedPlayAsyncData,
): Option.Option<PlayTarget> =>
  pipe(
    AsyncData.getData(featuredPlay),
    Option.filter(({ id }) => id === featured.id),
    Option.map(({ play }) => play),
  )

export const titleSubject = (preview: MetaPreview): CardSubject =>
  CardSubject.Title({ id: preview.id, entry: libraryEntryOfPreview(preview) })

/** The server's rows as horizontally scrolling poster rows. */
export const serverRowsView = <Message>(
  rows: ReadonlyArray<Row>,
  toMenuMessage: (subject: CardSubject) => Message,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> =>
  pipe(
    rows,
    Array.filter(row => Array.isReadonlyArrayNonEmpty(row.items)),
    Array.map(row =>
      rowView(
        `${row.kind}:${row.catalog}:${Option.getOrElse(row.maybeGenre, () => '')}:${row.title}`,
        row.title,
        Array.map(row.items, preview =>
          posterCard(
            preview,
            'Row',
            menuOnly(toMenuMessage(titleSubject(preview))),
            h,
          ),
        ),
        h,
      ),
    ),
  )

/** Continue Watching and My List, when they have anything. */
export const personalRowsView = <Message>(
  feed: HomeFeed,
  toMenuMessage: (subject: CardSubject) => Message,
  h: HtmlBuilder<Message>,
): ReadonlyArray<Html> => [
  ...Array.match(feed.continueWatching, {
    onEmpty: () => [],
    onNonEmpty: cards => [
      rowView(
        'continue-watching',
        'Continue Watching',
        Array.map(cards, card =>
          continueCard(
            card,
            toMenuMessage(CardSubject.ContinueWatching({ card })),
            h,
          ),
        ),
        h,
      ),
    ],
  }),
  ...Array.match(feed.myList, {
    onEmpty: () => [],
    onNonEmpty: items => [
      rowView(
        'my-list',
        'My List',
        Array.map(items, item =>
          posterCard(
            item,
            'Row',
            menuOnly(
              toMenuMessage(
                CardSubject.Title({
                  id: item.id,
                  entry: libraryEntryOfItem(item),
                }),
              ),
            ),
            h,
          ),
        ),
        h,
      ),
    ],
  }),
]
