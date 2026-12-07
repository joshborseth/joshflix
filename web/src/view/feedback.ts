import clsx from 'clsx'
import { Html, HtmlBuilder } from 'foldkit/html'

import * as Icon from './icon'

export const spinnerView = <Message>(
  className: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.span([
    h.Role('status'),
    h.AriaLabel('Loading'),
    h.Class(
      clsx(
        'inline-block animate-spin rounded-full border-2 border-white/20 border-t-accent',
        className,
      ),
    ),
  ])

/** A centered failure with a retry button. */
export const errorPanelView = <Message>(
  title: string,
  error: string,
  onRetry: Message,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('alert'),
      h.Class(
        'mx-auto my-16 flex max-w-md flex-col items-center gap-4 px-6 text-center',
      ),
    ],
    [
      h.span(
        [
          h.Class(
            'grid size-12 place-items-center rounded-full bg-danger/15 text-danger',
          ),
        ],
        [Icon.alert('size-6')],
      ),
      h.h2([h.Class('text-lg font-semibold text-ink')], [title]),
      h.p([h.Class('text-sm text-muted')], [error]),
      h.button(
        [
          h.Type('button'),
          h.OnClick(onRetry),
          h.Class(
            'inline-flex items-center gap-2 rounded-full bg-surface-2 px-5 py-2.5 text-sm font-semibold text-ink ring-1 ring-line transition hover:bg-surface-3',
          ),
        ],
        [Icon.refresh('size-4'), 'Try again'],
      ),
    ],
  )

/** A short inline note, such as an empty list. */
export const emptyStateView = <Message>(
  title: string,
  body: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('mx-auto my-16 max-w-md px-6 text-center')],
    [
      h.h2([h.Class('text-lg font-semibold text-ink')], [title]),
      h.p([h.Class('mt-2 text-sm text-muted')], [body]),
    ],
  )

/** A page heading under the safe area, for pages without a hero. */
export const pageHeadingView = <Message>(
  title: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.h1(
    [
      h.Class(
        'px-4 pt-6 pb-4 text-2xl font-bold tracking-tight text-ink sm:px-8 sm:pt-10 sm:text-3xl lg:px-12',
      ),
    ],
    [title],
  )
