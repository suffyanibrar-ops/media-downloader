#!/usr/bin/env bash
# End-to-end verification of the embedded SQLite deployment, no PostgreSQL:
# starts the PRODUCTION build (next start) with a stub media engine, runs a
# full job lifecycle through the HTTP API, restarts the server and verifies
# persistence. Exits non-zero on the first failed assertion.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STUB_DIR="$ROOT/scripts/e2e-stub"
WORK="${E2E_WORK_DIR:-/tmp/e2e-medialift}"
PORT="${E2E_PORT:-3111}"
BASE="http://127.0.0.1:$PORT"

PASS=0
FAIL=0

check() { # check <description> <condition-exit-code>
  if [ "$2" -eq 0 ]; then
    echo "  PASS: $1"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $1"
    FAIL=$((FAIL + 1))
  fi
}

expect_eq() { # expect_eq <description> <actual> <expected>
  if [ "$2" = "$3" ]; then
    check "$1" 0
  else
    echo "    expected: $3"
    echo "    actual:   $2"
    check "$1" 1
  fi
}

json() { python3 -c "import json,sys; d=json.load(sys.stdin); print(d$1)" 2>/dev/null; }

start_server() {
  ( cd "$ROOT" && exec env \
      SQLITE_DATABASE_PATH="$WORK/medialift.sqlite" \
      MEDIA_STORAGE_DIR="$WORK/jobs" \
      MEDIA_SERVICES_DIR="$STUB_DIR" \
      MEDIA_PYDEPS_DIR="$ROOT/.runtime/pydeps" \
      MEDIA_EXTRA_HOSTS="example.com" \
      MEDIA_WORKER_POLL_MS="300" \
      CLIENT_HASH_SALT="e2e-test-salt" \
      PORT="$PORT" \
      node node_modules/next/dist/bin/next start -H 0.0.0.0 >>"$WORK/server.log" 2>&1 ) &
  echo $! > "$WORK/server.pid"
  disown "$!" 2>/dev/null || true
}

wait_for_health() {
  for _ in $(seq 1 60); do
    if curl -fsS "$BASE/api/health" -o "$WORK/health.json" 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

stop_server() {
  if [ -f "$WORK/server.pid" ]; then
    local pid
    pid=$(cat "$WORK/server.pid")
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 12); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$pid" 2>/dev/null || true
    rm -f "$WORK/server.pid"
  fi
}
trap stop_server EXIT

echo "== MediaLift embedded-SQLite end-to-end =="
rm -rf "$WORK"
mkdir -p "$WORK/jobs"
: > "$WORK/server.log"

# Preflight: make sure no previous run left a server on the port.
pkill -f "next/dist/bin/next start" 2>/dev/null || true
sleep 2

echo "-- 1. clean state: start production server (no PostgreSQL anywhere) --"
start_server
wait_for_health; check "server becomes healthy" $?

health_ok=$(json "['ok']" < "$WORK/health.json" || echo missing)
db_ok=$(json "['database']" < "$WORK/health.json" || echo missing)
schema_ok=$(json "['storage']['schemaOk']" < "$WORK/health.json" || echo missing)
writable=$(json "['storage']['writable']" < "$WORK/health.json" || echo missing)
journal=$(json "['storage']['journalMode']" < "$WORK/health.json" || echo missing)
stype=$(json "['storage']['type']" < "$WORK/health.json" || echo missing)
expect_eq "health.ok" "$health_ok" "True"
expect_eq "health.database" "$db_ok" "True"
expect_eq "health.storage.schemaOk" "$schema_ok" "True"
expect_eq "health.storage.writable" "$writable" "True"
expect_eq "health.storage.journalMode" "$journal" "wal"
expect_eq "health.storage.type" "$stype" "embedded-sqlite"

[ -f "$WORK/medialift.sqlite" ]; check "database file created at SQLITE_DATABASE_PATH" $?
[ -f "$WORK/medialift.sqlite-wal" ]; check "WAL mode active (-wal file present)" $?

liveness=$(curl -fsS -o "$WORK/live.json" -w "%{http_code}" "$BASE/api/health/live" || echo fail)
expect_eq "GET /api/health/live -> 200" "$liveness" "200"

caps=$(curl -fsS "$BASE/api/capabilities" 2>/dev/null | json "['engineReady']" || echo missing)
expect_eq "engine ready via stub" "$caps" "True"

echo "-- 2. full job lifecycle: create -> extract -> download -> file --"
create_code=$(curl -fsS -o "$WORK/create.json" -w "%{http_code}" -X POST "$BASE/api/v1/extract" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/watch/stub-video-1"}' || echo fail)
expect_eq "POST /api/v1/extract -> 202" "$create_code" "202"

job_id=$(json "['job']['id']" < "$WORK/create.json" || echo "")
job_token=$(json "['jobToken']" < "$WORK/create.json" || echo "")
[ -n "$job_id" ]; check "job id returned" $?
[ -n "$job_token" ]; check "job token returned" $?

# wait until extraction finishes (ready)
ready_status="unknown"
for _ in $(seq 1 30); do
  curl -fsS "$BASE/api/v1/jobs/$job_id" -H "X-Job-Token: $job_token" -o "$WORK/job.json" 2>/dev/null || true
  ready_status=$(json "['job']['status']" < "$WORK/job.json" 2>/dev/null || echo unknown)
  [ "$ready_status" = "ready" ] && break
  sleep 1
done
expect_eq "job reaches 'ready' after extraction" "$ready_status" "ready"
media_title=$(json "['job']['media']['title']" < "$WORK/job.json" || echo missing)
expect_eq "extracted media title stored" "$media_title" "Stub test video"

dl_code=$(curl -fsS -o "$WORK/dl.json" -w "%{http_code}" -X POST "$BASE/api/v1/jobs/$job_id/download" \
  -H "Content-Type: application/json" -H "X-Job-Token: $job_token" \
  -d '{"formatId":"f720"}' || echo fail)
expect_eq "POST /download -> 202" "$dl_code" "202"

completed_status="unknown"
for _ in $(seq 1 40); do
  curl -fsS "$BASE/api/v1/jobs/$job_id" -H "X-Job-Token: $job_token" -o "$WORK/job.json" 2>/dev/null || true
  completed_status=$(json "['job']['status']" < "$WORK/job.json" 2>/dev/null || echo unknown)
  [ "$completed_status" = "completed" ] && break
  sleep 1
done
expect_eq "job reaches 'completed' after download" "$completed_status" "completed"
file_size=$(json "['job']['file']['sizeBytes']" < "$WORK/job.json" || echo missing)
expect_eq "completed file size reported" "$file_size" "69632"

file_code=$(curl -fsS -o "$WORK/file.mp4" -w "%{http_code}" "$BASE/api/v1/jobs/$job_id/file?token=$job_token" || echo fail)
expect_eq "GET /file -> 200" "$file_code" "200"
actual_bytes=$(wc -c < "$WORK/file.mp4" 2>/dev/null | tr -d ' ' || echo 0)
expect_eq "downloaded file bytes" "$actual_bytes" "69632"

echo "-- 3. cancel + authz paths --"
create2=$(curl -fsS -X POST "$BASE/api/v1/extract" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/watch/cancel-me"}' || echo "{}")
job2=$(echo "$create2" | json "['job']['id']" || echo "")
token2=$(echo "$create2" | json "['jobToken']" || echo "")
del_code=$(curl -s -o /dev/null -w "%{http_code}" -X DELETE "$BASE/api/v1/jobs/$job2" -H "X-Job-Token: $token2" || echo fail)
expect_eq "DELETE job -> 200" "$del_code" "200"

unauth=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/v1/jobs/$job_id" -H "X-Job-Token: wrong-token" || echo fail)
expect_eq "wrong token rejected (403)" "$unauth" "403"

echo "-- 4. restart: jobs must survive (persistence on persistent path) --"
stop_server
start_server
wait_for_health; check "server healthy after restart" $?

curl -fsS "$BASE/api/v1/jobs/$job_id" -H "X-Job-Token: $job_token" -o "$WORK/job2.json" || true
persist_status=$(json "['job']['status']" < "$WORK/job2.json" || echo missing)
expect_eq "completed job still readable after restart" "$persist_status" "completed"
persist_title=$(json "['job']['media']['title']" < "$WORK/job2.json" || echo missing)
expect_eq "job metadata intact after restart" "$persist_title" "Stub test video"

file2_code=$(curl -fsS -o /dev/null -w "%{http_code}" "$BASE/api/v1/jobs/$job_id/file?token=$job_token" || echo fail)
expect_eq "file still downloadable after restart" "$file2_code" "200"

ph_code=$(curl -fsS -o "$WORK/ph.json" -w "%{http_code}" "$BASE/api/v1/health/platforms" || echo fail)
expect_eq "GET /api/v1/health/platforms -> 200" "$ph_code" "200"

stop_server

echo
echo "== Summary: $PASS passed, $FAIL failed =="
if [ "$FAIL" -gt 0 ]; then
  echo "--- server.log tail ---"
  tail -30 "$WORK/server.log" || true
  exit 1
fi
echo "Embedded SQLite end-to-end: ALL GREEN"
