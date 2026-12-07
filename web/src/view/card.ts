import clsx from 'clsx'
import { Array, Option } from 'effect'
import { Html, HtmlBuilder } from 'foldkit/html'

import {
  ContinueCard,
  LibraryItem,
  MediaKind,
  MetaPreview,
  episodeLabel,
} from '../domain/media'
import { progressFraction } from '../domain/time'
import { titleRouter, watchRouter } from '../route'
import * as Icon from './icon'

export type CardLayout = 'Row' | 'Grid'

/** What a poster card shows, from a catalog preview or a library item. */
export type PosterCardData = Readonly<{
  id: string
  kind: MediaKind
  name: string
  maybePoster: Option.Option<string>
  maybeReleaseInfo: Option.Option<string>
}>

export const posterOfPreview = (preview: MetaPreview): PosterCardData => preview

export const posterOfLibraryItem = (item: LibraryItem): PosterCardData => item

const menuButtonView = <Message>(
  name: string,
  onMenu: Message,
  h: HtmlBuilder<Message>,
): Html =>
  h.button(
    [
      h.Type('button'),
      h.AriaLabel(`More options for ${name}`),
      h.AriaHasPopup('dialog'),
      h.OnClick(onMenu),
      h.Class(
        'absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-black/60 text-ink backdrop-blur-sm transition hover:bg-accent focus-visible:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100',
      ),
    ],
    [Icon.more('size-4')],
  )

const artworkView = <Message>(
  maybeUrl: Option.Option<string>,
  fallbackText: string,
  className: string,
  h: HtmlBuilder<Message>,
): Html =>
  Option.match(maybeUrl, {
    onNone: () =>
      h.div(
        [
          h.Class(
            clsx(
              'grid place-items-center bg-gradient-to-br from-surface-2 to-surface p-3 text-center text-sm font-semibold text-muted',
              className,
            ),
          ),
        ],
        [fallbackText],
      ),
    onSome: url =>
      h.img([
        h.Src(url),
        h.Alt(''),
        h.Loading('lazy'),
        h.Decoding('async'),
        h.Class(clsx('bg-surface object-cover', className)),
      ]),
  })

/** What a poster card dispatches: its "⋯" menu, and optionally a Message
 *  alongside following its link. */
export type PosterCardActions<Message> = Readonly<{
  onMenu: Message
  maybeOnOpen: Option.Option<Message>
}>

export const menuOnly = <Message>(
  onMenu: Message,
): PosterCardActions<Message> => ({
  onMenu,
  maybeOnOpen: Option.none(),
})

/** A 2:3 poster linking to its title page, with a "⋯" menu. */
export const posterCard = <Message>(
  data: PosterCardData,
  layout: CardLayout,
  actions: PosterCardActions<Message>,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('div')(
    `${data.kind}:${data.id}`,
    [
      h.Class(
        clsx('group no-callout relative shrink-0 snap-start', {
          'w-28 sm:w-36 lg:w-40': layout === 'Row',
          'w-full': layout === 'Grid',
        }),
      ),
    ],
    [
      h.a(
        [
          h.Href(
            titleRouter({
              kind: data.kind,
              id: data.id,
              maybePick: Option.none(),
            }),
          ),
          h.Class('block rounded-lg outline-offset-4'),
          ...Array.fromOption(Option.map(actions.maybeOnOpen, h.OnClick)),
        ],
        [
          artworkView(
            data.maybePoster,
            data.name,
            'aspect-[2/3] w-full rounded-lg ring-1 ring-white/5 transition duration-200 group-hover:ring-accent/70',
            h,
          ),
          h.div(
            [h.Class('mt-2 truncate text-sm font-medium text-ink')],
            [data.name],
          ),
          h.div(
            [h.Class('truncate text-xs text-faint')],
            [Option.getOrElse(data.maybeReleaseInfo, () => ' ')],
          ),
        ],
      ),
      menuButtonView(data.name, actions.onMenu, h),
    ],
  )

const continueCaption = (card: ContinueCard): string => {
  if (card.isUpNext) {
    return Option.match(episodeLabel(card.video), {
      onNone: () => 'Up next',
      onSome: label => `Up next · ${label}`,
    })
  }
  return Option.match(episodeLabel(card.video), {
    onNone: () => 'Continue',
    onSome: label =>
      Option.match(card.maybeEpisodeTitle, {
        onNone: () => label,
        onSome: episodeTitle => `${label} · ${episodeTitle}`,
      }),
  })
}

/** A 16:9 Continue Watching card that resumes playback. */
export const continueCard = <Message>(
  card: ContinueCard,
  onMenu: Message,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('div')(
    card.videoId,
    [h.Class('group no-callout relative w-64 shrink-0 snap-start sm:w-72')],
    [
      h.a(
        [
          h.Href(
            watchRouter({
              kind: card.video.kind,
              videoId: card.videoId,
              maybeSource: Option.none(),
              maybeStart: Option.none(),
            }),
          ),
          h.AriaLabel(`Resume ${card.name}`),
          h.Class('block rounded-lg outline-offset-4'),
        ],
        [
          h.div(
            [
              h.Class(
                'relative aspect-video overflow-hidden rounded-lg bg-surface ring-1 ring-white/5 transition duration-200 group-hover:ring-accent/70',
              ),
            ],
            [
              artworkView(
                Option.orElse(card.maybeThumbnail, () => card.maybeBackground),
                card.name,
                'absolute inset-0 size-full',
                h,
              ),
              h.div([
                h.Class(
                  'absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent',
                ),
              ]),
              h.div(
                [
                  h.Class(
                    'absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100',
                  ),
                ],
                [
                  h.span(
                    [
                      h.Class(
                        'grid size-12 place-items-center rounded-full bg-accent/90 text-white shadow-lg shadow-accent/40',
                      ),
                    ],
                    [Icon.play('size-5 translate-x-px')],
                  ),
                ],
              ),
              h.div(
                [h.Class('absolute inset-x-3 bottom-3')],
                [
                  h.div(
                    [h.Class('truncate text-sm font-semibold text-white')],
                    [card.name],
                  ),
                  progressBarView(
                    card.isUpNext
                      ? 0
                      : progressFraction(card.positionSecs, card.durationSecs),
                    'mt-2',
                    h,
                  ),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class('mt-2 truncate text-xs text-muted')],
            [continueCaption(card)],
          ),
        ],
      ),
      menuButtonView(card.name, onMenu, h),
    ],
  )

/** A thin progress bar in the accent color. */
export const progressBarView = <Message>(
  fraction: number,
  className: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Role('progressbar'),
      h.AriaLabel('Watched'),
      h.Attribute('aria-valuemin', '0'),
      h.Attribute('aria-valuemax', '100'),
      h.Attribute('aria-valuenow', Math.round(fraction * 100).toString()),
      h.Class(clsx('h-1 overflow-hidden rounded-full bg-white/25', className)),
    ],
    [
      h.div([
        h.Class('h-full rounded-full bg-accent'),
        h.Style({ width: `${(fraction * 100).toFixed(1)}%` }),
      ]),
    ],
  )
