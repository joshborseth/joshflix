# Joshflix web app

`joshflix-web` lets you watch Joshflix in a browser on a phone or a computer. It also keeps the TV and the browser in step: watch progress, Continue Watching, My List, the last source per title and recent searches.

It is one Rust binary (`crates/joshflix-web`) plus the built browser app (`web/dist`). It listens in two places:

| Listener | Default | Who uses it |
| --- | --- | --- |
| Web app and API | `127.0.0.1:8790` | Browsers, through `tailscale serve` (HTTPS on the tailnet). |
| TV sync | `0.0.0.0:8791` | The TV app on the home LAN. It needs the sync token and answers only private addresses. |

Never expose either one to the internet: no port forwarding and no Tailscale Funnel. The web app has no login of its own, because only your tailnet can reach it.

## Playback

Browsers can't play most Real-Debrid files (MKV, HEVC, DTS, TrueHD), so the server turns each stream into HLS with ffmpeg:

- **Video** is copied when the browser decodes it: H.264 everywhere, and HEVC where the browser says it can (Safari on iPhone and Mac). Anything else is re-encoded to H.264 at up to 1080p, and HDR is tone-mapped to SDR. On a 32-core Xeon E5-2640 v3, a 4K HDR file re-encodes at about 2.5× real time.
- **Audio** is always the chosen track as stereo AAC.
- The playlist covers the whole file in 6-second segments. Seeking far ahead restarts ffmpeg at that point. ffmpeg pauses once it is two minutes ahead of the player, stops after two idle minutes, and runs at most four at a time.
- **Subtitles** come from OpenSubtitles (SRT, converted to WebVTT) and from text tracks in the file. ffmpeg has to read the whole file to extract a file's own track, so that takes up to a minute.

The source list ranks sources the browser plays without re-encoding just below cached ones. Dolby Vision files without an HDR10 layer are hidden, because their colors would be wrong.

## Install or update

The server runs as an ordinary user on an always-on Linux machine on the home LAN that is also on your tailnet. It needs Rust, ffmpeg (with `zscale`), and enough CPU to re-encode video. From the repository root on a machine with `pnpm` and ssh access to it:

```sh
deploy/web/deploy.sh <ssh-host>
```

`JOSHFLIX_WEB_HOST=<ssh-host>` in the environment or in `.local/relay.env` saves typing the host. The host `local` installs on the machine you run it on, building from your checkout instead of copying it over ssh.

The script builds `web/dist`, copies the source to `~/code/joshflix` on the host, builds `joshflix-web` in release mode there, installs it to `~/.local/bin`, installs the user unit, and restarts it. On the first run it creates `~/.config/joshflix-web/env` with a random `JOSHFLIX_SYNC_TOKEN`. Every run writes the relay's URL there as `JOSHFLIX_RELAY_URL`.

One-time setup on the host:

```sh
sudo loginctl enable-linger "$USER"                               # keep running after logout
sudo tailscale serve --bg --https=443 http://127.0.0.1:8790       # tailnet HTTPS, no Funnel
sudo ufw allow from 192.168.1.0/24 to any port 8791 proto tcp comment 'joshflix-web TV sync'
```

Then open `https://<host>.<tailnet>.ts.net`, paste your Real-Debrid API key once, and add the page to your iPhone's home screen (Share → Add to Home Screen).

## Connect the TV

The TV app syncs when it was built with the server's sync address and token. Put both in `.local/relay.env` in the main checkout, next to the relay URL:

```sh
JOSHFLIX_SYNC_URL=http://<host LAN address>:8791
JOSHFLIX_SYNC_TOKEN=<the token from ~/.config/joshflix-web/env on the host>
```

`cargo xtask apk` compiles them in. The next release then syncs a few seconds after every change, when the app comes back to the front, and every minute. Its first sync sends everything the TV already has. For each record, the newest change wins. Comet links in synced records carry a placeholder instead of the Real-Debrid config, and each device puts its own key back.

## Environment

`~/.config/joshflix-web/env` on the host:

| Variable | Default | Meaning |
| --- | --- | --- |
| `JOSHFLIX_SYNC_TOKEN` | unset (sync off) | Bearer token the TV sends, at least 24 characters. |
| `JOSHFLIX_WEB_BIND` | `127.0.0.1:8790` | Web app and API. |
| `JOSHFLIX_WEB_SYNC_BIND` | `0.0.0.0:8791` | TV sync; `off` turns it off. |
| `JOSHFLIX_WEB_DATA` | `~/.local/share/joshflix-web` | Database (`joshflix.redb`), catalog cache, HLS segments (`hls/`, cleared on start). |
| `JOSHFLIX_WEB_STATIC` | `$JOSHFLIX_WEB_DATA/dist` | The built browser app. |
| `JOSHFLIX_WEB_ALLOWED_LOGINS` | unset (whole tailnet) | Comma-separated Tailscale logins allowed in, from the header `tailscale serve` adds. |
| `JOSHFLIX_ENCODE_THREADS` | `16` | Threads one re-encode may use. |
| `JOSHFLIX_FFMPEG`, `JOSHFLIX_FFPROBE` | `ffmpeg`, `ffprobe` | Paths to the tools (Debian's ffmpeg 7.1 has the `zscale` and `tonemap` filters this needs). |
| `JOSHFLIX_RELAY_URL` | unset | The Joshflix relay ([../README.md](../README.md)), which builds the browse rows the TV shows too: trending, critically acclaimed, classic rom-coms, Christmas movies and each streaming service's most popular. `deploy.sh` sets it from `JOSHFLIX_SERVER_URL` in `.local/relay.env`. Without it, Home shows only New and the genre rows. |
| `JOSHFLIX_COMET_URL`, `JOSHFLIX_RD_API_BASE` | ElfHosted, Real-Debrid | For testing against mocks. |

## Logs

```sh
systemctl --user status joshflix-web
journalctl --user -u joshflix-web -f
```

Every play logs `play`, `probed` (codecs, the mode it chose, the audio track), `ffmpeg started` (on start and after every far seek) and `ready in X s`. ffmpeg's own errors are in `hls/<session>/g<generation>/j<job>/ffmpeg.log` while a session lives.
