#!/usr/bin/env bash
# Start msgme locally and, if cloudflared is available, open a public URL.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-3210}"
export PORT
export OWNER_NAME="${OWNER_NAME:-Easin}"
CF="$(command -v cloudflared || true)"
[ -z "$CF" ] && [ -x "$HOME/.buddy/bin/cloudflared" ] && CF="$HOME/.buddy/bin/cloudflared"

if ! curl -sf "http://127.0.0.1:$PORT/api/config" >/dev/null 2>&1; then
  setsid nohup node server.js >> /tmp/msgme-run.log 2>&1 < /dev/null &
  sleep 1.5
fi
echo "local : http://localhost:$PORT/"
echo "inbox : http://localhost:$PORT/admin"

if [ -n "$CF" ]; then
  setsid nohup "$CF" tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate >> /tmp/msgme-cloudflared.log 2>&1 < /dev/null &
  sleep 12
  URL=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' /tmp/msgme-cloudflared.log | tail -1 || true)
  [ -n "$URL" ] && echo "public: $URL  (temporary — new URL each restart)"
else
  echo "cloudflared not found — public URL skipped"
fi
