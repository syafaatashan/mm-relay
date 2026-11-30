#!/bin/sh
# docker-entrypoint.sh - tarik state, jalankan relay, lalu tunnel Cloudflare.
set -e
DATA_DIR="${MM_DATA_DIR:-/data}"
mkdir -p "$DATA_DIR"

# 1) Tarik state terenkripsi dari repo privat (bila ada kredensial).
if [ -n "$MM_STATE_REPO" ] && [ -n "$GH_TOKEN" ]; then
  echo "state-sync: menarik state dari $MM_STATE_REPO"
  node scripts/pull_state.mjs || echo "state-sync: tarik gagal, lanjut dengan state lokal"
fi

# 2) Kredensial email|password untuk auto-seed (dari state terenkripsi).
if [ -f "$DATA_DIR/creds.txt" ]; then
  export MM_CRED_FILE="$DATA_DIR/creds.txt"
  echo "creds: $MM_CRED_FILE ($(wc -l < "$DATA_DIR/creds.txt") baris)"
fi

# 3) Relay.
echo "mm-relay: start pada port ${PORT:-8787}"
node src/server.mjs &
RELAY_PID=$!

# 4) Tunnel Cloudflare (biar domain tetap hidup walau laptop mati).
if [ -n "$CF_TUNNEL_TOKEN" ]; then
  echo "tunnel: start cloudflared"
  cloudflared tunnel --no-autoupdate run --token "$CF_TUNNEL_TOKEN" &
  TUNNEL_PID=$!
fi

trap "kill $RELAY_PID ${TUNNEL_PID:-} 2>/dev/null || true" TERM INT

# 5) Pantau: kalau relay mati, restart.
while true; do
  if ! kill -0 $RELAY_PID 2>/dev/null; then
    echo "mm-relay: relay mati, restart"
    node src/server.mjs &
    RELAY_PID=$!
  fi
  sleep 10
done
