import { Array } from 'effect'
import { Html, HtmlBuilder } from 'foldkit/html'

/** A titled, horizontally scrolling row of cards. */
export const rowView = <Message>(
  key: string,
  title: string,
  cards: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('section')(
    key,
    [h.Class('relative'), h.AriaLabel(title)],
    [
      h.h2(
        [
          h.Class(
            'mb-3 px-4 text-base font-semibold tracking-tight text-ink sm:px-8 sm:text-lg lg:px-12',
          ),
        ],
        [title],
      ),
      h.div(
        [
          h.Class(
            'scrollbar-none flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-px-4 px-4 pb-2 sm:scroll-px-8 sm:px-8 lg:scroll-px-12 lg:px-12',
          ),
        ],
        cards,
      ),
    ],
  )

/** A responsive grid of poster cards. */
export const gridView = <Message>(
  cards: ReadonlyArray<Html>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(
        'grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7 2xl:grid-cols-8',
      ),
    ],
    cards,
  )

/** Placeholder rows while the first page loads. */
export const skeletonRowsView = <Message>(
  count: number,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class('flex flex-col gap-8 pt-6'),
      h.AriaBusy(true),
      h.AriaLabel('Loading'),
    ],
    Array.makeBy(count, rowIndex =>
      h.keyed('div')(
        `skeleton-${rowIndex}`,
        [h.Class('px-4 sm:px-8 lg:px-12')],
        [
          h.div([h.Class('skeleton mb-3 h-5 w-40 rounded')]),
          h.div(
            [h.Class('flex gap-3 overflow-hidden')],
            Array.makeBy(8, cardIndex =>
              h.keyed('div')(`skeleton-${rowIndex}-${cardIndex}`, [
                h.Class(
                  'skeleton aspect-[2/3] w-28 shrink-0 rounded-lg sm:w-36 lg:w-40',
                ),
              ]),
            ),
          ),
        ],
      ),
    ),
  )
