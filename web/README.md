# Joshflix web

The browser front end for Joshflix: the same library, Continue Watching and My List as the TV, played in any browser. The Rust server in `crates/joshflix-web` serves it and the JSON API it talks to ([API.md](API.md)).

Built with [Foldkit](https://foldkit.dev) on Effect, Tailwind CSS and hls.js. It installs as a home-screen app (PWA) on phones and has no service worker.

## Screens

- **Setup**: paste a Real-Debrid API key the first time.
- **Home**, **Movies**, **Shows**: Continue Watching, My List, catalog rows, and a Discover grid that sorts by popular, new or top rated and filters by genre.
- **Search**: results as you type, recent searches and popular titles.
- **Title**: play or resume, start over, My List, seasons and episodes, mark watched, and the source picker.
- **Player**: custom controls, keyboard shortcuts (space or K, arrows or J and L, F, M), audio track switching, OpenSubtitles and embedded subtitles, picture in picture, and the next episode at the end.
- **My List** and **Settings**.

## Develop

Needs Node 22+ and pnpm.

```sh
pnpm install
JOSHFLIX_WEB_SERVER=http://127.0.0.1:8790 pnpm dev
```

`pnpm dev` proxies `/api` and `/hls` to `JOSHFLIX_WEB_SERVER` (default `http://127.0.0.1:8790`).

| Command          | Does                                      |
| ---------------- | ----------------------------------------- |
| `pnpm build`     | Type checks and builds to `dist/`         |
| `pnpm test`      | Story and Scene tests (Vitest, happy-dom) |
| `pnpm typecheck` | `tsc --noEmit`                            |
| `pnpm lint`      | Oxlint with the Foldkit and Effect rules  |
| `pnpm format`    | Oxfmt                                     |

## Playback

The browser reports what it can decode (HEVC, HEVC Main 10, native HLS, and a height limit) when it starts a session; the server picks a source and either copies or converts its video for that browser. Safari and iOS play the HLS stream natively; everything else uses hls.js.
