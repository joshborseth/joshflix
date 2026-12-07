import clsx from 'clsx'
import { Array, Option, pipe } from 'effect'
import { Html, HtmlBuilder } from 'foldkit/html'

import { MetaPreview, PlayTarget } from '../domain/media'
import { formatClock } from '../domain/time'
import { titleRouter, watchRouter } from '../route'
import * as Icon from './icon'

/** "Resume 42:10", "Resume S2 E3 · 42:10", "Play S1 E1", "Watch again". */
export const playButtonLabel = (play: PlayTarget): string =>
  Option.match(play.maybeResumeSecs, {
    onNone: () => play.label,
    onSome: resumeSecs =>
      play.label === 'Resume'
        ? `Resume ${formatClock(resumeSecs)}`
        : `${play.label} · ${formatClock(resumeSecs)}`,
  })

/** "★ 7.8 · 2024 · 2h 10min · Drama, Thriller" */
export const metaLineView = <Message>(
  preview: MetaPreview,
  className: string,
  h: HtmlBuilder<Message>,
): Html => {
  const facts = Array.getSomes([
    preview.maybeReleaseInfo,
    preview.maybeRuntime,
    pipe(
      Array.take(preview.genres, 3),
      Option.liftPredicate(Array.isReadonlyArrayNonEmpty),
      Option.map(Array.join(', ')),
    ),
  ])

  return h.div(
    [
      h.Class(
        clsx(
          'flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted',
          className,
        ),
      ),
    ],
    [
      ...Option.match(preview.maybeImdbRating, {
        onNone: () => [],
        onSome: rating => [
          h.span(
            [
              h.Class('inline-flex items-center gap-1 font-semibold text-ink'),
              h.AriaLabel(`IMDb rating ${rating}`),
            ],
            [Icon.star('size-3.5 text-warning'), rating],
          ),
        ],
      }),
      ...Array.map(facts, fact =>
        h.span(
          [h.Class("before:mr-2 before:content-['·'] first:before:hidden")],
          [fact],
        ),
      ),
    ],
  )
}

/** The title's logo, or its name set large when it has none. */
export const titleLogoView = <Message>(
  name: string,
  maybeLogo: Option.Option<string>,
  headingLevel: 'h1' | 'h2',
  h: HtmlBuilder<Message>,
): Html => {
  const heading = headingLevel === 'h1' ? h.h1 : h.h2
  return Option.match(maybeLogo, {
    onNone: () =>
      heading(
        [
          h.Class(
            'text-3xl font-black tracking-tight text-balance text-white drop-shadow-lg sm:text-5xl',
          ),
        ],
        [name],
      ),
    onSome: logo =>
      heading(
        [h.Class('max-w-[min(80vw,26rem)]')],
        [
          h.img([
            h.Src(logo),
            h.Alt(name),
            h.Class(
              'max-h-24 w-auto object-contain object-left drop-shadow-[0_4px_24px_rgba(0,0,0,0.7)] sm:max-h-32',
            ),
          ]),
        ],
      ),
  })
}

/** A full-bleed backdrop that fades into the page. */
export const backdropView = <Message>(
  maybeBackground: Option.Option<string>,
  className: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(
        clsx('pointer-events-none absolute inset-0 overflow-hidden', className),
      ),
    ],
    [
      ...Option.match(maybeBackground, {
        onNone: () => [
          h.div([
            h.Class(
              'absolute inset-0 bg-[radial-gradient(ellipse_at_70%_20%,rgba(61,139,255,0.25),transparent_60%)]',
            ),
          ]),
        ],
        onSome: background => [
          h.img([
            h.Src(background),
            h.Alt(''),
            h.Fetchpriority('high'),
            h.Class(
              'absolute inset-0 size-full object-cover object-[center_20%] animate-fade-in',
            ),
          ]),
        ],
      }),
      h.div([
        h.Class('absolute inset-0 bg-gradient-to-t from-bg via-bg/55 to-bg/10'),
      ]),
      h.div([
        h.Class(
          'absolute inset-0 bg-gradient-to-r from-bg/90 via-bg/35 to-transparent',
        ),
      ]),
    ],
  )

const primaryButtonClass =
  'inline-flex items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-accent/30 transition hover:bg-accent-light hover:text-bg active:scale-[0.98]'

const secondaryButtonClass =
  'inline-flex items-center justify-center gap-2 rounded-full bg-white/12 px-5 py-3 text-sm font-semibold text-white backdrop-blur-md ring-1 ring-white/15 transition hover:bg-white/20 active:scale-[0.98]'

export const primaryLinkView = <Message>(
  href: string,
  label: string,
  h: HtmlBuilder<Message>,
): Html =>
  h.a([h.Href(href), h.Class(primaryButtonClass)], [Icon.play('size-4'), label])

export const buttonClass = {
  primary: primaryButtonClass,
  secondary: secondaryButtonClass,
}

const featuredPlayHref = (
  preview: MetaPreview,
  maybePlay: Option.Option<PlayTarget>,
): string =>
  Option.match(maybePlay, {
    onNone: () =>
      preview.kind === 'movie'
        ? watchRouter({
            kind: 'movie',
            videoId: preview.id,
            maybeSource: Option.none(),
            maybeStart: Option.none(),
          })
        : titleRouter({
            kind: preview.kind,
            id: preview.id,
            maybePick: Option.none(),
          }),
    onSome: play =>
      watchRouter({
        kind: play.video.kind,
        videoId: play.videoId,
        maybeSource: Option.none(),
        maybeStart: Option.none(),
      }),
  })

/** The billboard at the top of Home, Movies and Shows. */
export const heroView = <Message>(
  preview: MetaPreview,
  maybePlay: Option.Option<PlayTarget>,
  h: HtmlBuilder<Message>,
): Html =>
  h.keyed('section')(
    preview.id,
    [
      h.AriaLabel(`Featured: ${preview.name}`),
      h.Class(
        'relative flex min-h-[30rem] items-end overflow-hidden pb-8 h-[72svh] max-h-[52rem] sm:pb-12',
      ),
    ],
    [
      backdropView(preview.maybeBackground, '', h),
      h.div(
        [
          h.Class(
            'relative z-10 flex max-w-2xl flex-col gap-4 px-4 sm:px-8 lg:px-12',
          ),
        ],
        [
          titleLogoView(preview.name, preview.maybeLogo, 'h2', h),
          metaLineView(preview, '', h),
          ...Option.match(preview.maybeDescription, {
            onNone: () => [],
            onSome: description => [
              h.p(
                [
                  h.Class(
                    'line-clamp-3 max-w-xl text-sm leading-relaxed text-ink/85 sm:text-base',
                  ),
                ],
                [description],
              ),
            ],
          }),
          h.div(
            [h.Class('flex flex-wrap gap-3 pt-1')],
            [
              primaryLinkView(
                featuredPlayHref(preview, maybePlay),
                Option.match(maybePlay, {
                  onNone: () => 'Play',
                  onSome: playButtonLabel,
                }),
                h,
              ),
              h.a(
                [
                  h.Href(
                    titleRouter({
                      kind: preview.kind,
                      id: preview.id,
                      maybePick: Option.none(),
                    }),
                  ),
                  h.Class(secondaryButtonClass),
                ],
                [Icon.info('size-4'), 'More info'],
              ),
            ],
          ),
        ],
      ),
    ],
  )
