import { Array, Effect, Option, Result, Schema, pipe } from 'effect'
import { AsyncData, Command, Submodel, type Update } from 'foldkit'
import { Html, HtmlBuilder } from 'foldkit/html'
import { defineMessageUnion } from 'foldkit/message'
import { modifyFields } from 'foldkit/struct'

import { CardSubject } from '../domain/cardSubject'
import { HomeFeed, MetaPreview, PlayTarget } from '../domain/media'
import { fetchHome, fetchTitle } from '../endpoint'
import { errorPanelView } from '../view/feedback'
import { heroView } from '../view/hero'
import { skeletonRowsView } from '../view/row'
import {
  FeaturedPlayAsyncData,
  FeedAsyncData,
  featuredOf,
  featuredPlayFor,
  personalRowsView,
  serverRowsView,
} from './feed'

// MODEL

export const Model = Schema.Struct({
  feed: FeedAsyncData.schema,
  featuredPlay: FeaturedPlayAsyncData.schema,
})
export type Model = typeof Model.Type

// MESSAGE

export const Message = defineMessageUnion({
  SucceededFetchHome: { feed: HomeFeed },
  FailedFetchHome: { error: Schema.String },
  SucceededFetchFeaturedPlay: { id: Schema.String, play: PlayTarget },
  FailedFetchFeaturedPlay: { error: Schema.String },
  ClickedRetry: {},
  ClickedCardMenu: { subject: CardSubject },
})
export type Message = typeof Message.Type

export const OutMessage = defineMessageUnion({
  RequestedCardMenu: { subject: CardSubject },
})
export type OutMessage = typeof OutMessage.Type

// INIT

export const init = (): Model => ({
  feed: FeedAsyncData.Idle(),
  featuredPlay: FeaturedPlayAsyncData.Idle(),
})

// COMMAND

export const FetchHome = Command.define('FetchHome', {
  messages: [Message.SucceededFetchHome, Message.FailedFetchHome],
  execute: fetchHome.pipe(
    Effect.map(feed => Message.SucceededFetchHome({ feed })),
    Effect.catch(error => Effect.succeed(Message.FailedFetchHome({ error }))),
  ),
})

export const FetchFeaturedPlay = Command.define('FetchFeaturedPlay', {
  args: { preview: MetaPreview },
  messages: [
    Message.SucceededFetchFeaturedPlay,
    Message.FailedFetchFeaturedPlay,
  ],
  execute: ({ preview }) =>
    fetchTitle(preview.kind, preview.id).pipe(
      Effect.map(page =>
        Message.SucceededFetchFeaturedPlay({ id: preview.id, play: page.play }),
      ),
      Effect.catch(error =>
        Effect.succeed(Message.FailedFetchFeaturedPlay({ error })),
      ),
    ),
})

// UPDATE

export type UpdateReturn = Update.ReturnWithOutMessage<
  Model,
  Message,
  OutMessage
>

const loadWith =
  (transition: typeof AsyncData.revalidateOrLoad) =>
  (model: Model): Update.Return<Model, Message> =>
    Option.match(transition(model.feed), {
      onNone: () => ({ model }),
      onSome: feed => ({
        model: modifyFields(model, { feed: () => feed }),
        commands: [FetchHome()],
      }),
    })

/** Entering Home: load the feed, or refresh the one on screen. */
export const load = loadWith(AsyncData.revalidateOrLoad)

/** After a library or watch-state change: refresh a feed already loaded. */
export const refresh = loadWith(AsyncData.revalidate)

export const update = (model: Model, message: Message) =>
  Message.match<UpdateReturn>(message, {
    SucceededFetchHome: ({ feed }) => {
      const nextModel = modifyFields(model, {
        feed: () => FeedAsyncData.Success({ data: feed }),
      })
      return {
        model: nextModel,
        commands: pipe(
          featuredOf(feed.rows),
          Option.filter(featured =>
            Option.isNone(featuredPlayFor(featured, model.featuredPlay)),
          ),
          Option.map(preview => FetchFeaturedPlay({ preview })),
          Array.fromOption,
        ),
      }
    },

    FailedFetchHome: ({ error }) => ({
      model: modifyFields(model, {
        feed: feed => AsyncData.settle(feed, Result.fail(error)),
      }),
    }),

    SucceededFetchFeaturedPlay: ({ id, play }) => ({
      model: modifyFields(model, {
        featuredPlay: () =>
          FeaturedPlayAsyncData.Success({ data: { id, play } }),
      }),
    }),

    FailedFetchFeaturedPlay: ({ error }) => ({
      model: modifyFields(model, {
        featuredPlay: featuredPlay =>
          AsyncData.settle(featuredPlay, Result.fail(error)),
      }),
    }),

    ClickedRetry: () => load(model),

    ClickedCardMenu: ({ subject }) => ({
      model,
      outMessage: OutMessage.RequestedCardMenu({ subject }),
    }),
  })

// VIEW

const toMenuMessage = (subject: CardSubject): Message =>
  Message.ClickedCardMenu({ subject })

const feedView = (
  feed: HomeFeed,
  model: Model,
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [h.Class('pb-10')],
    [
      Option.match(featuredOf(feed.rows), {
        onNone: () => h.div([h.Class('h-6')]),
        onSome: featured =>
          heroView(featured, featuredPlayFor(featured, model.featuredPlay), h),
      }),
      h.div(
        [h.Class('relative z-10 mt-2 flex flex-col gap-8')],
        [
          ...personalRowsView(feed, toMenuMessage, h),
          ...serverRowsView(feed.rows, toMenuMessage, h),
        ],
      ),
    ],
  )

const loadingView = (h: HtmlBuilder<Message>): Html =>
  h.div(
    [],
    [
      h.div([h.Class('skeleton h-[60svh] max-h-[44rem] w-full opacity-60')]),
      skeletonRowsView(3, h),
    ],
  )

export const view = Submodel.defineView<Model, Message>((model, h): Html =>
  h.div(
    [],
    [
      h.h1([h.Class('sr-only')], ['Home']),
      AsyncData.match(model.feed, {
        onIdle: () => loadingView(h),
        onLoading: () => loadingView(h),
        onFailure: error =>
          errorPanelView(
            "Couldn't load Home",
            error,
            Message.ClickedRetry(),
            h,
          ),
        onRefreshing: feed => feedView(feed, model, h),
        onStale: ({ data }) => feedView(data, model, h),
        onSuccess: feed => feedView(feed, model, h),
      }),
    ],
  ),
)
