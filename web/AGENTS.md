# Joshflix web app: agent notes

subtree_prompted: false

Read [README.md](README.md) and [API.md](API.md) first. [FOLDKIT.md](FOLDKIT.md) holds Foldkit's own conventions; Foldkit replaces it on upgrade, so project rules go here.

## Contract

`API.md` is the server contract. Every response is decoded with an Effect Schema in `src/domain/` before it reaches a Model, with keys renamed to the app's `maybe*`/`is*` names through `Schema.encodeKeys`. When the contract changes, change the Schema and the fixtures in `src/test/fixture.ts` together. The fixtures are written in the wire format and decoded through the same Schemas, so a fixture that no longer matches the contract fails to decode.

## Layout

- `src/main.ts`: the root Model, routing, the setup gate, the app shell (left rail on desktop, tab bar on phones) and the folds of every page's OutMessages.
- `src/page/`: one Submodel per screen (`home`, `browse` for Movies and Shows, `search`, `title`, `player`, `settings`, plus `feed` for the rows they share).
- `src/page/playerVideo.ts`: everything that touches the `<video>` element: hls.js (light build, loaded on demand) or native HLS, the Media Session, subtitle tracks, closing the session when the page is hidden.
- `src/cardMenu.ts`, `src/sourcePicker.ts`, `src/keyForm.ts`: shared Submodels.
- `src/endpoint.ts` and `src/api.ts`: one function per endpoint, all returning `Effect<A, string>`.

## Conventions

- A Command result that can arrive late carries what it was for (a `generation`, a `videoId`, a query) and `update` drops it when it no longer matches. The player bumps `generation` whenever it leaves or restarts a video.
- Commands never fail: errors become `Failed*` Messages with a sentence the viewer can read.
- Imperative DOM work lives in Mounts (`AttachStream`, `ShowTrack`, `ObserveDiscoverEnd`) or small Commands (`PlayVideo`, `SeekVideo`), never in `update`.

## Tests

Story tests (`*.story.test.ts`) drive `update`; Scene tests (`*.scene.test.ts`) drive the rendered view by role and label. Scene tests must resolve every Command and Mount they cause:

- Dialogs: resolve `Dialog.ShowDialog` and the `Dialog.AcquireResources` Mount with Dialog's own Messages, and acknowledge `Mount.expectEnded(Dialog.AcquireResources)` after a close.
- A Mount wrapped in `Mount.mapMessage` (the player's `AttachStream`) is resolved by instance, with its exact args, and the mapped parent Message.

## Checks

```sh
pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Test the player against a real stream before calling a playback change done: `pnpm build`, serve `dist/` from the Joshflix server (or `pnpm dev` with `JOSHFLIX_WEB_SERVER` pointing at one), and play something on a phone-sized and a desktop-sized window.
