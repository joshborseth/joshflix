import { Array } from 'effect'
import { Html, inertHtml as ih } from 'foldkit/html'

/** The TV app's icon set (`crates/joshflix-app/ui/icons`), drawn in the
 *  current text color. */

const outline = (className: string, children: ReadonlyArray<Html>): Html =>
  ih.svg(
    [
      ih.AriaHidden(true),
      ih.Class(className),
      ih.Xmlns('http://www.w3.org/2000/svg'),
      ih.ViewBox('0 0 24 24'),
      ih.Fill('none'),
      ih.Stroke('currentColor'),
      ih.StrokeWidth('2'),
      ih.StrokeLinecap('round'),
      ih.StrokeLinejoin('round'),
    ],
    children,
  )

const solid = (className: string, children: ReadonlyArray<Html>): Html =>
  ih.svg(
    [
      ih.AriaHidden(true),
      ih.Class(className),
      ih.Xmlns('http://www.w3.org/2000/svg'),
      ih.ViewBox('0 0 24 24'),
      ih.Fill('currentColor'),
    ],
    children,
  )

const paths = (ds: ReadonlyArray<string>): ReadonlyArray<Html> =>
  Array.map(ds, d => ih.path([ih.D(d)]))

const DEFAULT_SIZE = 'size-6'

export const home = (className = DEFAULT_SIZE): Html =>
  outline(
    className,
    paths([
      'M3 10.5 12 3l9 7.5',
      'M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5',
    ]),
  )

export const film = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.rect([
      ih.X('3'),
      ih.Y('4'),
      ih.Width('18'),
      ih.Height('16'),
      ih.Attribute('rx', '2'),
    ]),
    ...paths(['M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4']),
  ])

export const tv = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.rect([
      ih.X('2.5'),
      ih.Y('6'),
      ih.Width('19'),
      ih.Height('13'),
      ih.Attribute('rx', '2'),
    ]),
    ...paths(['M8 2.5 12 6l4-3.5']),
  ])

export const search = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.circle([ih.Cx('11'), ih.Cy('11'), ih.R('7')]),
    ...paths(['M20 20l-3.6-3.6']),
  ])

export const bookmark = (className = DEFAULT_SIZE): Html =>
  outline(
    className,
    paths(['M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.5L5 21V4.5a1 1 0 0 1 1-1z']),
  )

export const settings = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.circle([ih.Cx('12'), ih.Cy('12'), ih.R('3')]),
    ...paths([
      'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
    ]),
  ])

export const play = (className = DEFAULT_SIZE): Html =>
  solid(
    className,
    paths([
      'M7 4.6v14.8a1 1 0 0 0 1.5.9l12-7.4a1 1 0 0 0 0-1.8l-12-7.4A1 1 0 0 0 7 4.6z',
    ]),
  )

export const pause = (className = DEFAULT_SIZE): Html =>
  solid(className, [
    ih.rect([
      ih.X('5.5'),
      ih.Y('4'),
      ih.Width('4.5'),
      ih.Height('16'),
      ih.Attribute('rx', '1.2'),
    ]),
    ih.rect([
      ih.X('14'),
      ih.Y('4'),
      ih.Width('4.5'),
      ih.Height('16'),
      ih.Attribute('rx', '1.2'),
    ]),
  ])

export const plus = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M12 5v14M5 12h14']))

export const check = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['m4.5 12.5 5 5 10-11']))

export const back = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M15 5l-7 7 7 7']))

export const chevronRight = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['m9 5 7 7-7 7']))

export const chevronLeft = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['m15 5-7 7 7 7']))

export const close = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M6 6l12 12M18 6 6 18']))

export const audio = (className = DEFAULT_SIZE): Html =>
  outline(
    className,
    paths([
      'M4 9v6h4l5 4V5L8 9z',
      'M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
    ]),
  )

/** Headphones: the audio-track menu, distinct from the mute speaker. */
export const audioTracks = (className = DEFAULT_SIZE): Html =>
  outline(
    className,
    paths([
      'M4 15v-3a8 8 0 0 1 16 0v3',
      'M4 15a2 2 0 0 1 2-2h1v7H6a2 2 0 0 1-2-2zM20 15a2 2 0 0 0-2-2h-1v7h1a2 2 0 0 0 2-2z',
    ]),
  )

export const muted = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M4 9v6h4l5 4V5L8 9z', 'M16 9.5l5 5M21 9.5l-5 5']))

export const subtitles = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.rect([
      ih.X('2.5'),
      ih.Y('5'),
      ih.Width('19'),
      ih.Height('14'),
      ih.Attribute('rx', '2'),
    ]),
    ...paths(['M6.5 12.5h4M13.5 12.5h4M6.5 15.5h7M15.5 15.5h2']),
  ])

export const next = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M5 5l9 7-9 7z', 'M18.5 5v14']))

export const star = (className = DEFAULT_SIZE): Html =>
  solid(
    className,
    paths([
      'm12 2.8 2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z',
    ]),
  )

export const bolt = (className = DEFAULT_SIZE): Html =>
  solid(className, paths(['M13.5 2 4 13.5h7l-1 8.5 9.5-11.5h-7z']))

export const rewind = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M3.5 12a8.5 8.5 0 1 0 2.5-6', 'M3 3.5v5h5']))

export const forward = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M20.5 12A8.5 8.5 0 1 1 18 6', 'M21 3.5v5h-5']))

export const info = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.circle([ih.Cx('12'), ih.Cy('12'), ih.R('9')]),
    ...paths(['M12 11v5.5M12 7.5h.01']),
  ])

export const alert = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M12 3 2 20h20z', 'M12 10v4.5M12 17.5h.01']))

export const more = (className = DEFAULT_SIZE): Html =>
  solid(className, [
    ih.circle([ih.Cx('5'), ih.Cy('12'), ih.R('2')]),
    ih.circle([ih.Cx('12'), ih.Cy('12'), ih.R('2')]),
    ih.circle([ih.Cx('19'), ih.Cy('12'), ih.R('2')]),
  ])

export const fullscreen = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5']))

export const exitFullscreen = (className = DEFAULT_SIZE): Html =>
  outline(className, paths(['M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5']))

export const pictureInPicture = (className = DEFAULT_SIZE): Html =>
  outline(className, [
    ih.rect([
      ih.X('2.5'),
      ih.Y('4.5'),
      ih.Width('19'),
      ih.Height('15'),
      ih.Attribute('rx', '2'),
    ]),
    ih.rect([
      ih.X('12'),
      ih.Y('11.5'),
      ih.Width('7'),
      ih.Height('5'),
      ih.Attribute('rx', '1'),
      ih.Fill('currentColor'),
    ]),
  ])

export const refresh = (className = DEFAULT_SIZE): Html =>
  outline(
    className,
    paths([
      'M20 11a8 8 0 0 0-14.5-4.5L3.5 9M4 13a8 8 0 0 0 14.5 4.5l2-2.5',
      'M3.5 4v5h5M20.5 20v-5h-5',
    ]),
  )

/** The Joshflix mark from `assets/icon.svg`. */
export const logo = (className = 'size-8'): Html =>
  ih.svg(
    [
      ih.AriaHidden(true),
      ih.Class(className),
      ih.Xmlns('http://www.w3.org/2000/svg'),
      ih.ViewBox('0 0 64 64'),
    ],
    [
      ih.rect([
        ih.Width('64'),
        ih.Height('64'),
        ih.Attribute('rx', '14'),
        ih.Fill('#0B0D12'),
      ]),
      ih.path([
        ih.D('M43 14.5 V38.5 A11 11 0 0 1 21 38.5'),
        ih.Fill('none'),
        ih.Stroke('#5a9cff'),
        ih.StrokeWidth('9.5'),
        ih.StrokeLinecap('round'),
      ]),
      ih.path([
        ih.D('M20 14.5 L20 28.5 L32 21.5 Z'),
        ih.Fill('#7DB3FF'),
        ih.Stroke('#7DB3FF'),
        ih.StrokeWidth('2'),
        ih.StrokeLinejoin('round'),
      ]),
    ],
  )
