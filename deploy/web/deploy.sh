#!/usr/bin/env bash
# Build the browser app here, then build and install joshflix-web on the host
# that serves it, over ssh. Run from the repository root.
#
#   deploy/web/deploy.sh [ssh-host]
#
# Without an argument the host comes from JOSHFLIX_WEB_HOST, in the environment
# or in the gitignored .local/relay.env.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
host="${1:-${JOSHFLIX_WEB_HOST:-}}"
if [ -z "$host" ] && [ -f "$root/.local/relay.env" ]; then
  host="$(sed -n 's/^JOSHFLIX_WEB_HOST=//p' "$root/.local/relay.env" | tail -n 1)"
fi
if [ -z "$host" ]; then
  echo "usage: deploy/web/deploy.sh <ssh-host> (or set JOSHFLIX_WEB_HOST)" >&2
  exit 2
fi
remote_src='code/joshflix'

echo "==> building the browser app"
(cd "$root/web" && pnpm install --frozen-lockfile && pnpm build)

echo "==> copying the source to $host"
ssh "$host" "mkdir -p $remote_src"
rsync -a --delete \
  --exclude target --exclude .local --exclude .git --exclude dist \
  --exclude web/node_modules --exclude 'web/.vite' \
  "$root/" "$host:$remote_src/"
rsync -a --delete "$root/web/dist/" "$host:.local/share/joshflix-web/dist/"

echo "==> building and installing on $host"
ssh "$host" bash -se <<REMOTE
set -euo pipefail
export PATH="\$HOME/.cargo/bin:\$PATH"
cd "$remote_src"
cargo build --release -p joshflix-web
install -D -m 0755 target/release/joshflix-web "\$HOME/.local/bin/joshflix-web"
install -D -m 0644 deploy/web/joshflix-web.service "\$HOME/.config/systemd/user/joshflix-web.service"
mkdir -p "\$HOME/.config/joshflix-web"
if [ ! -f "\$HOME/.config/joshflix-web/env" ]; then
  umask 077
  printf 'JOSHFLIX_SYNC_TOKEN=%s\n' "\$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 40)" > "\$HOME/.config/joshflix-web/env"
  echo "created ~/.config/joshflix-web/env with a new sync token"
fi
systemctl --user daemon-reload
systemctl --user enable joshflix-web >/dev/null 2>&1 || true
systemctl --user restart joshflix-web
sleep 1
systemctl --user --no-pager --lines=5 status joshflix-web
REMOTE
echo "==> done: https://$host.<tailnet>.ts.net"
