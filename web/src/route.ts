import { Schema, pipe } from 'effect'
import { Route } from 'foldkit'
import {
  defineRouteUnion,
  literal,
  schemaSegment,
  slash,
  string,
} from 'foldkit/route'

import { MediaKind } from './domain/media'

export const AppRoute = defineRouteUnion({
  Home: {},
  Movies: {},
  Shows: {},
  Search: { maybeQuery: Schema.Option(Schema.String) },
  Title: {
    kind: MediaKind,
    id: Schema.String,
    maybePick: Schema.Option(Schema.String),
  },
  Watch: {
    kind: MediaKind,
    videoId: Schema.String,
    maybeSource: Schema.Option(Schema.String),
    maybeStart: Schema.Option(Schema.Number),
  },
  MyList: {},
  Settings: {},
  NotFound: { path: Schema.String },
})
export type AppRoute = typeof AppRoute.Type
export type SearchRoute = typeof AppRoute.Search.Type
export type TitleRoute = typeof AppRoute.Title.Type
export type WatchRoute = typeof AppRoute.Watch.Type

export const homeRouter = pipe(Route.root, Route.mapTo(AppRoute.Home))

export const moviesRouter = pipe(
  literal('movies'),
  Route.mapTo(AppRoute.Movies),
)

export const showsRouter = pipe(literal('shows'), Route.mapTo(AppRoute.Shows))

export const searchRouter = pipe(
  literal('search'),
  Route.query(
    Schema.Struct({
      maybeQuery: Schema.OptionFromOptional(Schema.String),
    }).pipe(Schema.encodeKeys({ maybeQuery: 'q' })),
  ),
  Route.mapTo(AppRoute.Search),
)

export const titleRouter = pipe(
  literal('title'),
  slash(schemaSegment('kind', MediaKind)),
  slash(string('id')),
  Route.query(
    Schema.Struct({
      maybePick: Schema.OptionFromOptional(Schema.String),
    }).pipe(Schema.encodeKeys({ maybePick: 'pick' })),
  ),
  Route.mapTo(AppRoute.Title),
)

export const watchRouter = pipe(
  literal('watch'),
  slash(schemaSegment('kind', MediaKind)),
  slash(string('videoId')),
  Route.query(
    Schema.Struct({
      maybeSource: Schema.OptionFromOptional(Schema.String),
      maybeStart: Schema.OptionFromOptional(Schema.NumberFromString),
    }).pipe(Schema.encodeKeys({ maybeSource: 'source', maybeStart: 'start' })),
  ),
  Route.mapTo(AppRoute.Watch),
)

export const myListRouter = pipe(
  literal('my-list'),
  Route.mapTo(AppRoute.MyList),
)

export const settingsRouter = pipe(
  literal('settings'),
  Route.mapTo(AppRoute.Settings),
)

const routeParser = Route.oneOf(
  titleRouter,
  watchRouter,
  searchRouter,
  moviesRouter,
  showsRouter,
  myListRouter,
  settingsRouter,
  homeRouter,
)

export const urlToAppRoute = Route.parseUrlWithFallback(
  routeParser,
  AppRoute.NotFound,
)
