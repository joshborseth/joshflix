import { Effect, Option, Schema } from 'effect'
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from 'effect/http'
import { Http } from 'foldkit'

/** The JSON API in `web/API.md`, decoded through Schema at the boundary.
 *  Every function resolves to the decoded value or fails with a sentence the
 *  view can show as is. */

const UNREACHABLE = "Can't reach the Joshflix server. Check your connection."
const UNEXPECTED =
  'The Joshflix server sent an answer this app does not understand.'

const ErrorBody = Schema.Struct({ error: Schema.String })

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type Params = Readonly<Record<string, string>>

export type Body<B, BI> = Readonly<{ schema: Schema.Codec<B, BI>; value: B }>

const isOk = (status: number): boolean => status >= 200 && status < 300

const errorMessage = (status: number, json: unknown): string =>
  Option.match(Schema.decodeUnknownOption(ErrorBody)(json), {
    onNone: () => `The Joshflix server answered ${status}.`,
    onSome: ({ error }) => error,
  })

const readResponse =
  <A, I>(schema: Schema.Codec<A, I>) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    Effect.gen(function* () {
      const json = yield* response.json.pipe(
        Effect.mapError(() =>
          isOk(response.status)
            ? UNEXPECTED
            : `The Joshflix server answered ${response.status}.`,
        ),
      )
      if (!isOk(response.status)) {
        return yield* Effect.fail(errorMessage(response.status, json))
      }
      return yield* Schema.decodeUnknownEffect(schema)(json).pipe(
        Effect.mapError(() => UNEXPECTED),
      )
    })

const withBody = <B, BI>(
  request: HttpClientRequest.HttpClientRequest,
  body: Body<B, BI>,
) =>
  Schema.encodeEffect(body.schema)(body.value).pipe(
    Effect.flatMap(encoded => HttpClientRequest.bodyJson(request, encoded)),
    Effect.mapError(() => 'This request could not be encoded.'),
  )

const execute = <A, I>(
  request: Effect.Effect<HttpClientRequest.HttpClientRequest, string>,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, string> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const prepared = yield* request
    const response = yield* client
      .execute(prepared)
      .pipe(Effect.mapError(() => UNREACHABLE))
    return yield* readResponse(schema)(response)
  }).pipe(Effect.provide(Http.layer))

const makeRequest = (method: Method, path: string, params: Params) =>
  HttpClientRequest.make(method)(path).pipe(
    HttpClientRequest.setUrlParams(params),
  )

/** `GET path?params`, decoded with `schema`. */
export const get = <A, I>(
  path: string,
  schema: Schema.Codec<A, I>,
  params: Params = {},
): Effect.Effect<A, string> =>
  execute(Effect.succeed(makeRequest('GET', path, params)), schema)

/** A request without a body, such as `DELETE /api/library/:id`. */
export const send = <A, I>(
  method: Method,
  path: string,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, string> =>
  execute(Effect.succeed(makeRequest(method, path, {})), schema)

/** A request with a JSON body encoded through `body.schema`. */
export const sendJson = <A, I, B, BI>(
  method: Method,
  path: string,
  body: Body<B, BI>,
  schema: Schema.Codec<A, I>,
): Effect.Effect<A, string> =>
  execute(withBody(makeRequest(method, path, {}), body), schema)

/** Encodes a path segment such as a meta id. */
export const segment = (value: string): string => encodeURIComponent(value)
