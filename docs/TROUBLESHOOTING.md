# Troubleshooting

Always collect the HTTP status, structured error `code` and `correlationId`. Server logs contain the
safe diagnostic detail; public responses intentionally omit paths, SQL, secrets and stack traces.

## Build and installation

### `npm ci` reports that the lockfile is out of sync

Use the committed Node version (`.nvmrc`, Node 22), then run `npm ci` again. If dependencies were
intentionally changed, run `npm install` once, review both `package.json` and `package-lock.json`, and
commit them together. Do not hand-edit lockfile integrity hashes.

### Font file not found

Run `node scripts/ensure-fonts.mjs`. The binary fonts in `src/app/fonts/` must be committed; the
script can restore them from their text backups. If both forms are absent, restore the files from the
repository rather than disabling the font check.

### better-sqlite3 will not load

Confirm that the runtime uses the same Node ABI/architecture used for installation. In Docker, use the
root multi-stage Dockerfile; it includes the documented source-build fallback. Rebuild the image after
changing Node versions instead of copying `node_modules` between unlike images.

## SQLite and persistence

### `/api/health` returns non-200

Inspect the response fields and server log:

- `database:false`: the file could not be opened or queried.
- `storage.schemaOk:false`: migrations/schema are missing or incompatible.
- `storage.writable:false`: the volume is full, read-only or not writable by the `node` user.
- `storage.journalMode` other than `wal`: investigate the filesystem and database initialization log.

Confirm the volume is mounted at the exact `SQLITE_DATABASE_PATH` parent and that free disk/inodes are
available. Liveness can remain 200 during these failures by design.

### Jobs or files disappear after restart/redeploy

The usual cause is ephemeral storage. Set `SQLITE_DATABASE_PATH` and `MEDIA_STORAGE_DIR` on a persistent
volume and mount that same volume on every restart. One replica is required. Do not put the database on
object-storage FUSE or an unreliable network lock filesystem.

### `database is locked` / `SQLITE_BUSY`

Check for a second application replica, another writer, or a filesystem with broken POSIX locking.
The app sets a bounded busy timeout; it does not retry forever. Scale back to one writer and fix the
volume rather than disabling transactions.

### Restoring a backup loses recent jobs

A main-file-only copy can omit committed WAL transactions. Use SQLite online backup, or stop the writer
and preserve the complete database/WAL state. Restore with the app stopped, then run one replica.

### `DATABASE_URL` appears in configuration validation

It is unused. Remove it from the environment. MediaLift automatically creates and migrates SQLite; do
not run `psql`, Cloud SQL proxies or PostgreSQL Drizzle commands.

## Engine and media failures

### `EXTRACTOR_UNAVAILABLE`

Verify all of the following in the **runtime** environment:

- `MEDIA_SERVICES_DIR` contains `media_core/cli.py`;
- `MEDIA_PYDEPS_DIR` contains `yt_dlp`;
- `MEDIA_PYTHON_BIN` is executable by the unprivileged container user.

For local development run `bash scripts/bootstrap-runtime.sh`. The root Docker image installs these
dependencies itself. `GET /api/capabilities` should have `engineReady:true` and `ok:true`.

### Merge/convert options are absent or MP3 is unavailable

FFmpeg was not found or is not executable. Install FFmpeg **and ffprobe**, or set
`MEDIA_FFMPEG_PATH` and `MEDIA_FFPROBE_PATH` to absolute executable paths. Restart the process after
changing them. Single-file source formats can remain available without FFmpeg; merge/transcode options
are intentionally hidden rather than offered with a guaranteed failure.

### `CONTENT_UNAVAILABLE`, `LOGIN_REQUIRED` or `PRIVATE_CONTENT`

The source deleted/region-blocked the media, issued a verification challenge, or requires authorization.
The app does not bypass these controls. Test with a public/owner-authorized URL from the same network as
the server; a successful browser session on your laptop does not prove the datacenter IP can access it.

### `TIMEOUT`, truncated output or `FFMPEG_FAILURE`

Check source responsiveness, CPU/memory, free disk and the configured extraction/download timeouts.
The worker kills the entire engine process group on cancellation/timeout. Output must be a non-empty
regular file and pass the configured stream/duration integrity checks. Retry only with a valid public
source and adequate resources.

## API and browser

### `JOB_UNAUTHORIZED`

Use the exact `jobToken` returned by the extract call in `X-Job-Token`. Query tokens are accepted only
for `GET|HEAD /file`. Tokens are not recoverable from the database; create a new job if the token is lost.

### `JOB_STATE_CONFLICT`

The job changed state before the request arrived. Downloads start only from `ready`; only active/ready
jobs can be cancelled. Poll the current job instead of retrying a stale transition indefinitely.

### `RATE_LIMITED` or `QUEUE_OVERLOAD`

Wait for `Retry-After` and for active jobs to finish. Check duplicate submissions, per-client active and
hourly limits, and the global active ceiling. If `TRUST_PROXY=1`, ensure only a trusted proxy can set
forwarding headers; otherwise clients can evade or accidentally share rate-limit identities.

### Browser requests fail only in a split deployment

Build the UI with the exact backend origin in `NEXT_PUBLIC_API_BASE_URL`. On the backend set
`MEDIA_CORS_ORIGINS` to the exact UI origin, without a path or trailing slash. Use separate UI/backend
builds and persistent backend storage. Check preflight responses and browser console CORS errors.

### Ranges or downloads behave differently through a proxy

Ensure the proxy forwards `Range`, `HEAD`, `Content-Range`, `Content-Length` and `Content-Disposition`,
does not buffer/transform the media, and does not strip authorization query parameters. Test the app
directly first, then the proxy. The production lifecycle suite covers 200, 206, 416, GET and HEAD.

## Tests

### Python FFmpeg tests are skipped

Install real FFmpeg/ffprobe or set their explicit paths, then rerun `npm run test:py`. CI installs
FFmpeg and runs these tests. The deterministic Node lifecycle fixture does not need FFmpeg and must not
be described as real-media verification.

### Browser tests contacted a real platform unexpectedly

Use `npm run test:browser`, not a bare `npm run test:e2e` against an arbitrary real server. The runner
starts an isolated production server with `tests/fixtures/e2e-stub`. Only `REAL_E2E=1` opts into external
platform access and uses the configured real runtime.

### The test port is already in use

Set `E2E_PORT` to a free port for `test:sqlite` or `test:browser`. The runners refuse to kill unrelated
servers and always clean up the process they started.

### Website downloads do not require a desktop app

YouTube and other supported sites use the same browser flow: **Get formats**, choose an offered format, start the download job, then use **Save file** when the server has verified the output. “File ready to save” means the server has prepared the file, not that the browser has finished saving it. A playlist list or a verification prompt is not a file download.

The server streams only an authorized completed file whose on-disk size still matches its verified record. Range requests can resume while the temporary file still exists. A removed, truncated, or expired file must be recreated from a fresh job. The persistent disk still needs to cover SQLite and concurrent temporary source/output files; keep one service replica and size the worker concurrency and media limits for available disk and memory. Increasing concurrency or changing the link format does not resolve a provider verification challenge.
