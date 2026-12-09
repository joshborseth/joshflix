# Joshflix relay

`joshflix-relay` is a small private server on a computer in your home network. It does five jobs for the TV app:

- **Real-Debrid pairing.** The TV shows a QR code. The phone opens the relay's page, pastes its Real-Debrid API key, and the relay checks the key and hands it to the TV once. The key stays in memory only and is forgotten after delivery.
- **App updates.** It serves `updates/manifest.json` and the APKs that `cargo xtask publish` writes into the data directory.
- **TV logs.** TVs usually have no adb, so the app posts its log lines every few seconds. The relay appends them to `logs/tv.log` in the data directory, and rotates it to `tv.log.1` past 8 MB. The app removes the Real-Debrid key, and the Comet link segment that contains it, before sending.

- **Screen colors.** While a video plays, the TV posts its title, whether it plays, and (while someone listens) a 48×27 copy of the picture about once a second to `POST /api/v1/screen`. The relay finds the one color the picture reads as (k-means in OKLab, the most prominent colorful cluster) and streams it on the read-only WebSocket `/api/v1/screen/feed`, which the lights app's automations service listens to. Frames look like `{"_tag":"ScreenColors","playing":true,"title":"Dune","color":"#c8742f"}`; `color` is null for a dark or grey picture. A new color goes out only after the picture's color has clearly changed and held for 1.5 seconds, and at most every 2 seconds. A TV silent for 20 seconds counts as stopped. Nothing is written to disk.

- **Browse rows.** It builds the TV's catalogs and serves them in Cinemeta's format at `/catalog/{movie,series}/{id}.json` (IDs in `joshflix_protocol::catalogs`). None needs an account or key:
  - **Trending movies:** this week's trending films from TMDB, through the public TMDB catalog service for Stremio (`94c8cb9f702d-tmdb-addon.baby-beamup.club`, then `tmdb.elfhosted.com`). Films not out yet are dropped.
  - **Popular on Netflix, HBO Max, Disney+, Prime Video, Apple TV+:** the public "Streaming Catalogs" service for Stremio (US).
  - **Trending shows:** those services' most popular shows, interleaved. Only shows still running or from the last two years, without reality, talk, news or game shows.
  - **Critically acclaimed:** Wikidata. Movies: Best Picture winners and nominees and Palme d'Or winners since 1970. Shows: Emmy and Golden Globe winners and nominees for best series since 1990, rated 7.0 or more. The best known (most Wikipedia languages), shuffled daily.
  - **Classic rom-coms:** the hand-picked list in `crates/joshflix-relay/src/catalogs/romcoms.txt`, shuffled daily. Add a title by its IMDb ID.
  - **Christmas movies:** the hand-picked films and TV specials in `crates/joshflix-relay/src/catalogs/christmas.txt`, shuffled daily. Add a title by its IMDb ID.

  Every title is looked up in Cinemeta for its artwork, description and rating. Lookups are kept in `catalogs/meta/` for a week; built catalogs are saved in `catalogs/` and rebuilt when old (6 hours for trending and the services, a day for the rest). A source that fails keeps the last good copy; a catalog that was never built tries again every two minutes. The first start takes about a minute to build everything; until then a catalog answers 503.

It answers only on private addresses: loopback, the home LAN (10/8, 172.16/12, 192.168/16), link-local, IPv6 unique-local, and Tailscale (100.64/10). Requests from any other address get 403. Do not port-forward it, open firewall ports for it, or put it behind Tailscale Funnel or serve.

## Endpoints

The wire contract lives in `crates/joshflix-protocol/src/lib.rs`. Quick checks:

```sh
curl http://127.0.0.1:8788/healthz                     # ok
curl -X POST http://127.0.0.1:8788/api/v1/pairings     # create a pairing
curl http://127.0.0.1:8788/api/v1/updates/latest       # current manifest, 404 if none
curl http://127.0.0.1:8788/catalog/movie/trending.json  # a browse row
websocat ws://127.0.0.1:8788/api/v1/screen/feed        # screen colors, one JSON frame per change
```

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `JOSHFLIX_RELAY_BIND` | `0.0.0.0:8788` | Listen address. IPv4 only, because a host's IPv6 address is often public. |
| `JOSHFLIX_RELAY_DATA` | `~/.local/share/joshflix-relay` | Data directory. Updates go in `updates/`, catalogs in `catalogs/`. |
| `JOSHFLIX_RELAY_PUBLIC_URL` | unset | Base URL put in the QR code, such as `http://<relay-host>:8788`. When unset, the relay uses the `Host` header of the TV's request. |
| `JOSHFLIX_RD_API_BASE` | `https://api.real-debrid.com/rest/1.0` | Real-Debrid API base. Override only for testing. |
| `RUST_LOG` | `info` | Log filter. |

## Install or update

Run from the repository root as `slammer`:

```sh
CARGO_BUILD_JOBS=6 cargo build --release -p joshflix-relay
install -m 0755 target/release/joshflix-relay ~/.local/bin/joshflix-relay
install -m 0644 deploy/joshflix-relay.service ~/.config/systemd/user/joshflix-relay.service
systemctl --user daemon-reload
systemctl --user enable --now joshflix-relay    # first install
systemctl --user restart joshflix-relay         # after an update
```

Lingering must be on so the service keeps running after logout:

```sh
loginctl show-user slammer -p Linger            # expect Linger=yes
sudo loginctl enable-linger slammer             # if it is off
```

Restarting drops any pairing in progress. The TV then shows an expired code and makes a new one.

## Logs

```sh
systemctl --user status joshflix-relay
journalctl --user -u joshflix-relay -f
tail -f ~/.local/share/joshflix-relay/logs/tv.log   # what the TVs report
```

Logs never include API keys, TV secrets, or full pairing codes. A code appears only as its first four characters.
