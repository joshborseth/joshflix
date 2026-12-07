import { Array, Option, Schema, pipe } from 'effect'

/** A movie or a show, spelled the way the server spells it. */
export const MediaKind = Schema.Literals(['movie', 'series'])
export type MediaKind = typeof MediaKind.Type

/** One playable thing: a movie, or one episode of a show. */
export const VideoRef = Schema.Struct({
  kind: MediaKind,
  metaId: Schema.String,
  maybeSeason: Schema.OptionFromOptional(Schema.Number),
  maybeEpisode: Schema.OptionFromOptional(Schema.Number),
}).pipe(
  Schema.encodeKeys({
    metaId: 'meta_id',
    maybeSeason: 'season',
    maybeEpisode: 'episode',
  }),
)
export type VideoRef = typeof VideoRef.Type

export const MetaPreview = Schema.Struct({
  id: Schema.String,
  kind: MediaKind,
  name: Schema.String,
  maybePoster: Schema.OptionFromNullOr(Schema.String),
  maybeBackground: Schema.OptionFromNullOr(Schema.String),
  maybeLogo: Schema.OptionFromNullOr(Schema.String),
  maybeDescription: Schema.OptionFromNullOr(Schema.String),
  maybeReleaseInfo: Schema.OptionFromNullOr(Schema.String),
  maybeImdbRating: Schema.OptionFromNullOr(Schema.String),
  genres: Schema.Array(Schema.String),
  maybeRuntime: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    maybePoster: 'poster',
    maybeBackground: 'background',
    maybeLogo: 'logo',
    maybeDescription: 'description',
    maybeReleaseInfo: 'release_info',
    maybeImdbRating: 'imdb_rating',
    maybeRuntime: 'runtime',
  }),
)
export type MetaPreview = typeof MetaPreview.Type

export const Episode = Schema.Struct({
  id: Schema.String,
  season: Schema.Number,
  episode: Schema.Number,
  title: Schema.String,
  maybeOverview: Schema.OptionFromNullOr(Schema.String),
  maybeThumbnail: Schema.OptionFromNullOr(Schema.String),
  maybeReleased: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    maybeOverview: 'overview',
    maybeThumbnail: 'thumbnail',
    maybeReleased: 'released',
  }),
)
export type Episode = typeof Episode.Type

export const MetaDetail = Schema.Struct({
  preview: MetaPreview,
  cast: Schema.Array(Schema.String),
  director: Schema.Array(Schema.String),
  maybeStatus: Schema.OptionFromNullOr(Schema.String),
  trailers: Schema.Array(Schema.String),
  episodes: Schema.Array(Episode),
}).pipe(Schema.encodeKeys({ maybeStatus: 'status' }))
export type MetaDetail = typeof MetaDetail.Type

export const WatchState = Schema.Struct({
  videoId: Schema.String,
  positionSecs: Schema.Number,
  durationSecs: Schema.Number,
  isWatched: Schema.Boolean,
  isInProgress: Schema.Boolean,
  isUpNext: Schema.Boolean,
}).pipe(
  Schema.encodeKeys({
    videoId: 'video_id',
    positionSecs: 'position_secs',
    durationSecs: 'duration_secs',
    isWatched: 'watched',
    isInProgress: 'in_progress',
    isUpNext: 'up_next',
  }),
)
export type WatchState = typeof WatchState.Type

export const ContinueCard = Schema.Struct({
  video: VideoRef,
  videoId: Schema.String,
  name: Schema.String,
  maybeEpisodeTitle: Schema.OptionFromNullOr(Schema.String),
  maybePoster: Schema.OptionFromNullOr(Schema.String),
  maybeBackground: Schema.OptionFromNullOr(Schema.String),
  maybeThumbnail: Schema.OptionFromNullOr(Schema.String),
  maybeLogo: Schema.OptionFromNullOr(Schema.String),
  positionSecs: Schema.Number,
  durationSecs: Schema.Number,
  isUpNext: Schema.Boolean,
}).pipe(
  Schema.encodeKeys({
    videoId: 'video_id',
    maybeEpisodeTitle: 'episode_title',
    maybePoster: 'poster',
    maybeBackground: 'background',
    maybeThumbnail: 'thumbnail',
    maybeLogo: 'logo',
    positionSecs: 'position_secs',
    durationSecs: 'duration_secs',
    isUpNext: 'up_next',
  }),
)
export type ContinueCard = typeof ContinueCard.Type

export const LibraryItem = Schema.Struct({
  id: Schema.String,
  kind: MediaKind,
  name: Schema.String,
  maybePoster: Schema.OptionFromNullOr(Schema.String),
  maybeBackground: Schema.OptionFromNullOr(Schema.String),
  maybeLogo: Schema.OptionFromNullOr(Schema.String),
  maybeReleaseInfo: Schema.OptionFromNullOr(Schema.String),
  addedAt: Schema.Number,
}).pipe(
  Schema.encodeKeys({
    maybePoster: 'poster',
    maybeBackground: 'background',
    maybeLogo: 'logo',
    maybeReleaseInfo: 'release_info',
    addedAt: 'added_at',
  }),
)
export type LibraryItem = typeof LibraryItem.Type

export const Row = Schema.Struct({
  title: Schema.String,
  kind: MediaKind,
  catalog: Schema.String,
  maybeGenre: Schema.OptionFromNullOr(Schema.String),
  items: Schema.Array(MetaPreview),
}).pipe(Schema.encodeKeys({ maybeGenre: 'genre' }))
export type Row = typeof Row.Type

export const HomeFeed = Schema.Struct({
  continueWatching: Schema.Array(ContinueCard),
  myList: Schema.Array(LibraryItem),
  rows: Schema.Array(Row),
}).pipe(
  Schema.encodeKeys({
    continueWatching: 'continue_watching',
    myList: 'my_list',
  }),
)
export type HomeFeed = typeof HomeFeed.Type

export const PlayTarget = Schema.Struct({
  video: VideoRef,
  videoId: Schema.String,
  label: Schema.String,
  maybeResumeSecs: Schema.OptionFromNullOr(Schema.Number),
  maybeEpisodeTitle: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    videoId: 'video_id',
    maybeResumeSecs: 'resume_secs',
    maybeEpisodeTitle: 'episode_title',
  }),
)
export type PlayTarget = typeof PlayTarget.Type

export const TitlePage = Schema.Struct({
  meta: MetaDetail,
  isInLibrary: Schema.Boolean,
  watch: Schema.Record(Schema.String, WatchState),
  play: PlayTarget,
}).pipe(Schema.encodeKeys({ isInLibrary: 'in_library' }))
export type TitlePage = typeof TitlePage.Type

export const Catalog = Schema.Literals(['top', 'year', 'imdbRating'])
export type Catalog = typeof Catalog.Type

export const CatalogPage = Schema.Struct({ items: Schema.Array(MetaPreview) })
export type CatalogPage = typeof CatalogPage.Type

export const GenreList = Schema.Struct({ genres: Schema.Array(Schema.String) })

export const SearchResults = Schema.Struct({
  movies: Schema.Array(MetaPreview),
  series: Schema.Array(MetaPreview),
})
export type SearchResults = typeof SearchResults.Type

export const RecentSearches = Schema.Struct({
  queries: Schema.Array(Schema.String),
})

export const LibraryList = Schema.Struct({ items: Schema.Array(LibraryItem) })

export const Acknowledgement = Schema.Struct({ ok: Schema.Boolean })

/** The fields `PUT /api/library/:id` stores for a title. */
export const LibraryEntry = Schema.Struct({
  kind: MediaKind,
  name: Schema.String,
  maybePoster: Schema.OptionFromNullOr(Schema.String),
  maybeBackground: Schema.OptionFromNullOr(Schema.String),
  maybeLogo: Schema.OptionFromNullOr(Schema.String),
  maybeReleaseInfo: Schema.OptionFromNullOr(Schema.String),
}).pipe(
  Schema.encodeKeys({
    maybePoster: 'poster',
    maybeBackground: 'background',
    maybeLogo: 'logo',
    maybeReleaseInfo: 'release_info',
  }),
)
export type LibraryEntry = typeof LibraryEntry.Type

// VIDEO IDS

/** Parses a video id: "tt123" for a movie, "tt123:1:2" for an episode. */
export const videoRefFromId = (kind: MediaKind, videoId: string): VideoRef => {
  const [metaId = videoId, maybeSeasonText, maybeEpisodeText] =
    videoId.split(':')
  const toNumber = (maybeText: string | undefined) =>
    pipe(
      Option.fromNullishOr(maybeText),
      Option.map(globalThis.Number),
      Option.filter(globalThis.Number.isFinite),
    )

  return {
    kind,
    metaId,
    maybeSeason: toNumber(maybeSeasonText),
    maybeEpisode: toNumber(maybeEpisodeText),
  }
}

/** "S2 E3" for an episode, None for a movie. */
export const episodeLabel = (video: VideoRef): Option.Option<string> =>
  Option.zipWith(
    video.maybeSeason,
    video.maybeEpisode,
    (season, episode) => `S${season} E${episode}`,
  )

/** The meta id of a video id: "tt123:1:2" → "tt123". */
export const metaIdOfVideoId = (videoId: string): string =>
  pipe(
    videoId.split(':'),
    Array.head,
    Option.getOrElse(() => videoId),
  )

export const libraryEntryOfPreview = (preview: MetaPreview): LibraryEntry => ({
  kind: preview.kind,
  name: preview.name,
  maybePoster: preview.maybePoster,
  maybeBackground: preview.maybeBackground,
  maybeLogo: preview.maybeLogo,
  maybeReleaseInfo: preview.maybeReleaseInfo,
})

export const libraryEntryOfItem = (item: LibraryItem): LibraryEntry => ({
  kind: item.kind,
  name: item.name,
  maybePoster: item.maybePoster,
  maybeBackground: item.maybeBackground,
  maybeLogo: item.maybeLogo,
  maybeReleaseInfo: item.maybeReleaseInfo,
})

export const kindLabel = (kind: MediaKind): string =>
  kind === 'movie' ? 'Movie' : 'Show'

/** The video id of a ref: "tt123", or "tt123:1:2" for an episode. */
export const videoIdOf = (video: VideoRef): string =>
  Option.match(
    Option.zipWith(video.maybeSeason, video.maybeEpisode, (season, episode) => [
      season,
      episode,
    ]),
    {
      onNone: () => video.metaId,
      onSome: ([season, episode]) => `${video.metaId}:${season}:${episode}`,
    },
  )
