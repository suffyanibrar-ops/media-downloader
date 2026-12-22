#!/usr/bin/env bash
# Run Playwright against an isolated PRODUCTION server. By default the real
# Next.js/SQLite/worker stack uses a network-free engine fixture. REAL_E2E=1
# instead uses the configured real runtime and opts into external platform tests.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="${E2E_BROWSER_WORK_DIR:-/tmp/e2e-medialift-browser}"
PORT="${E2E_PORT:-3112}"
BASE="http://127.0.0.1:$PORT"
PID=""

stop_server() {
  if [ -n "$PID" ]; then
    kill -TERM "$PID" 2>/dev/null || true
    for _ in $(seq 1 12); do
      kill -0 "$PID" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
    PID=""
  fi
}
on_exit() {
  local status=$?
  stop_server
  if [ "$status" -ne 0 ] && [ -f "$WORK/server.log" ]; then
    echo "--- production server log tail ---" >&2
    tail -80 "$WORK/server.log" >&2 || true
  fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cd "$ROOT"
rm -rf "$WORK"
mkdir -p "$WORK/jobs"
: > "$WORK/server.log"

python3 - "$PORT" <<'PY'
import socket
import sys
port = int(sys.argv[1])
with socket.socket() as sock:
    try:
        sock.bind(("0.0.0.0", port))
    except OSError as exc:
        raise SystemExit(f"Port {port} is unavailable: {exc}; set E2E_PORT to a free port")
PY

if [ "${E2E_SKIP_BUILD:-0}" != "1" ]; then
  npm run build
fi

COMMON_ENV=(
  "SQLITE_DATABASE_PATH=$WORK/medialift.sqlite"
  "MEDIA_STORAGE_DIR=$WORK/jobs"
  "MEDIA_WORKER_POLL_MS=100"
  "CLIENT_HASH_SALT=${CLIENT_HASH_SALT:-browser-test-only-salt}"
  "NEXT_TELEMETRY_DISABLED=1"
)
ENGINE_ENV=()
if [ "${REAL_E2E:-0}" != "1" ]; then
  ENGINE_ENV=(
    "MEDIA_SERVICES_DIR=$ROOT/tests/fixtures/e2e-stub"
    "MEDIA_PYDEPS_DIR=$ROOT/tests/fixtures/e2e-stub"
    "MEDIA_EXTRA_HOSTS=example.com"
    "MEDIA_OWNER_COPY_HOSTS=media.example.com"
    "MEDIA_MAINTENANCE_TOKEN=controlled-browser-audit"
    "E2E_OWNER_TRACE=$WORK/owner-copy-transport.jsonl"
    "NODE_OPTIONS=${NODE_OPTIONS:-} --require=$ROOT/tests/fixtures/e2e-stub/node-http-spy.cjs"
  )
fi

(
  cd "$ROOT"
  exec env "${COMMON_ENV[@]}" "${ENGINE_ENV[@]}" PORT="$PORT" \
    node node_modules/next/dist/bin/next start -H 0.0.0.0 >>"$WORK/server.log" 2>&1
) &
PID=$!

ready=0
for _ in $(seq 1 60); do
  if curl -fsS "$BASE/api/health" -o "$WORK/health.json" 2>/dev/null; then
    ready=1
    break
  fi
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ "$ready" != "1" ]; then
  echo "Production server did not become ready" >&2
  exit 1
fi

if [ "${E2E_VERIFY_DEPLOYMENT:-0}" = "1" ]; then
  VERIFY_ARGS=(--base-url "$BASE" --ffprobe "")
  if [ "${REAL_E2E:-0}" != "1" ]; then
    VERIFY_ARGS+=(--skip-real-media)
  fi
  python3 scripts/verify-deployment.py "${VERIFY_ARGS[@]}"
fi

if [ "${E2E_SKIP_PLAYWRIGHT:-0}" != "1" ]; then
  if [ "${REAL_E2E:-0}" = "1" ]; then
    E2E_BASE_URL="$BASE" npx playwright test
  else
    DETERMINISTIC_ENGINE_E2E=1 E2E_OWNER_TRACE="$WORK/owner-copy-transport.jsonl" E2E_BASE_URL="$BASE" npx playwright test
  fi
fi
