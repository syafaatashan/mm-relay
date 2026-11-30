#!/bin/sh
# docker-entrypoint.sh - tarik state, jalankan relay, lalu tunnel Cloudflare.
set -e
DATA_DIR="${MM_DATA_DIR:-/data}"
mkdir -p "$DATA_DIR"

# 1) Kunci deploy SSH untuk repo state (dari secret Northflank).
if [ -n "$MM_STATE_SSH_KEY" ]; then
  printf '%s\n' "$MM_STATE_SSH_KEY" > "$DATA_DIR/state_key"
  chmod 600 "$DATA_DIR/state_key"
  echo "state: deploy key ditulis"
fi

# 2) Tarik state terenkripsi (vault + creds) dari repo privat.
if [ -n "$MM_STATE_REPO" ] && [ -f "$DATA_DIR/state_key" ]; then
  echo "state-sync: menarik state dari $MM_STATE_REPO"
  node scripts/pull_state.mjs || echo "state-sync: tarik gagal, lanjut dengan state lokal"
fi

# 3) Kredensial email|password untuk auto-seed & re-login.
if [ -f "$DATA_DIR/creds.txt" ]; then
  export MM_CRED_FILE="$DATA_DIR/creds.txt"
  echo "creds: ${MM_CRED_FILE} ($(wc -l < "$DATA_DIR/creds.txt") baris)"
fi

# 4) Relay.
echo "mm-relay: start pada port ${PORT:-8787}"
node src/server.mjs &
RELAY_PID=$!

# 5) Tunnel Cloudflare (domain tetap hidup walau laptop mati).
if [ -n "$CF_TUNNEL_TOKEN" ]; then
  echo "tunnel: start cloudflared"
  cloudflared tunnel --no-autoupdate run --token "$CF_TUNNEL_TOKEN" &
  TUNNEL_PID=$!
fi

trap "kill $RELAY_PID ${TUNNEL_PID:-} 2>/dev/null || true" TERM INT

# 6) Pantau: relay mati -> restart.
while true; do
  if ! kill -0 $RELAY_PID 2>/dev/null; then
    echo "mm-relay: relay mati, restart"
    node src/server.mjs &
    RELAY_PID=$!
  fi
  sleep 10
done
