# MediaLift

MediaLift is a self-hosted web app for downloading **public or owner-authorized** media from
YouTube, Instagram, Pinterest, Facebook, LinkedIn and TikTok. It uses real yt-dlp metadata, real format
selection, a durable job queue, FFmpeg/ffprobe processing and authenticated file delivery. It does
not collect accounts, cookies or API keys and does not bypass login walls or verification challenges.

For bulk-download limits, competitor research and the current production go/no-go assessment, read
**[docs/DOWNLOAD_SCOPE.md](docs/DOWNLOAD_SCOPE.md)**. The app currently downloads one selected item per
job; it is not an unrestricted profile/channel harvesting service.

## Architecture

```text
Browser
   │ HTTPS
   ▼
Next.js 16 / React 19 ───────────────┐
  UI + /api/v1/* route handlers      │ one all-in-one Node process
  embedded worker + cleanup          │
   │                                 │
   ▼ atomic transactions             │
SQLite (WAL) ◄───────────────────────┘
   │
   ▼ argv-only subprocess, isolated process group
Python media_core → yt-dlp → FFmpeg / ffprobe
   │
   ▼
Private per-job directory on the same persistent volume
```

The repository intentionally has **one supported execution topology**. SQLite and media files live
beside one another on a persistent volume; no PostgreSQL, Redis, Celery or external database is
required. Run **exactly one application replica/writer**. Multiple replicas do not provide safe
SQLite coordination or a shared local filesystem.

## Reliability and security highlights

- Lazy, automatically migrated SQLite with WAL, busy timeouts and readiness write probes.
- Atomic job admission: durable request-window, duplicate, per-client, hourly and global checks share the insert transaction.
- Atomic worker claims, independent extraction/download attempt budgets, durable backoff, per-attempt directories, ownership/state-fenced writes and crash recovery.
- Graceful SIGTERM handling stops claims, terminates engine process groups and requeues owned work without exceeding either attempt budget.
- Strict URL/host validation, DNS/private-range SSRF defenses and redirect revalidation.
- Bounded request bodies, subprocess output, progress reads, timeouts, per-stream/combined byte ceilings and retention.
- Fail-closed engine validation: downloads require real FFmpeg/ffprobe verification, matching envelope/probe/disk sizes, expected streams, container/extension agreement and an allowlisted container/MIME pairing.
- Per-job random bearer tokens stored only as SHA-256 hashes; constant-time comparisons.
- Server-selected formats only—clients cannot supply yt-dlp selectors, paths or output templates.
- Path-containment checks, symlink-safe file opening, sanitized download names and byte ranges.
- Real progress only; merging/conversion is indeterminate rather than showing invented percentages.
- Accessible format tabs/galleries, keyboard operation, reduced-motion support and responsive layouts.

See [docs/API.md](docs/API.md) for the HTTP contract and
[docs/DEPLOYMENT_ARCHITECTURE.md](docs/DEPLOYMENT_ARCHITECTURE.md) for operating constraints.

## Prerequisites

| Dependency | Supported version | Purpose |
| --- | --- | --- |
| Node.js | 22.x (`.nvmrc`) | Next.js and yt-dlp-ejs |
| Python | 3.11+ | `media_core` and yt-dlp |
| FFmpeg + ffprobe | real executables | merging, conversion and output verification |
| Docker | recent, optional | recommended production packaging |

Python dependencies are pinned in `services/requirements-runtime.txt`; development dependencies are
in `services/requirements-dev.txt`.

## Local development

```bash
cp .env.example .env
# Edit .env: set a long random CLIENT_HASH_SALT and your public site URL.
npm ci
bash scripts/bootstrap-runtime.sh
npm run dev
```

Open `http://localhost:3000`. The bootstrap script installs pinned Python packages into
`.runtime/pydeps` and FFmpeg/ffprobe into `.runtime/bin`. You can instead install FFmpeg with your
OS package manager and set `MEDIA_FFMPEG_PATH` / `MEDIA_FFPROBE_PATH`.

SQLite is created automatically at `.runtime/medialift.sqlite`; no schema command is needed. Job
files default to `.runtime/tmp/jobs`. Both locations are gitignored.

### Docker Compose

```bash
cp .env.example .env
# Set CLIENT_HASH_SALT in .env; Compose refuses to start with a missing salt.
docker compose up --build
```

The Compose file starts only the all-in-one app and a named `media-storage` volume mounted at
`/var/lib/media`.

## Configuration

Common variables (the complete annotated list is in `.env.example`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SQLITE_DATABASE_PATH` | `.runtime/medialift.sqlite` | Durable queue/telemetry database |
| `MEDIA_STORAGE_DIR` | `.runtime/tmp/jobs` | Private per-job files; also derives the DB path if the DB variable is unset |
| `CLIENT_HASH_SALT` | development fallback | Secret salt for irreversible client rate-limit hashes; set a long random value in production |
| `MEDIA_WORKER_CONCURRENCY` | `2` | Maximum local engine subprocesses (1–4) |
| `MEDIA_JOB_TTL_SECONDS` | `900` | Resting-job/file lifetime; active jobs heartbeat |
| `MEDIA_MAX_ATTEMPTS` | `2` | Maximum attempts per operation; extraction and download budgets are independent |
| `MEDIA_RETRY_BASE_MS` / `MEDIA_RETRY_MAX_MS` | `2000` / `60000` | Durable exponential-backoff bounds for transient failures |
| `MEDIA_RATE_LIMIT_RETRY_BASE_MS` / `MEDIA_RATE_LIMIT_RETRY_MAX_MS` | `60000` / `300000` | Longer durable backoff bounds for provider rate limits |
| `MEDIA_MAX_FILESIZE_BYTES` | `1572864000` | Per-stream, combined pre-merge and final-output size ceiling |
| `MEDIA_MAX_DURATION_SECONDS` | `3600` | Media duration ceiling |
| `MEDIA_MAX_HEIGHT` | `2160` | Maximum offered video height |
| `MEDIA_SOCKET_TIMEOUT_SECONDS` | `20` | Base yt-dlp socket timeout; named provider policies supply their own bounded overrides |
| `MEDIA_YTDLP_RETRIES` / `MEDIA_YTDLP_EXTRACTOR_RETRIES` / `MEDIA_YTDLP_FRAGMENT_RETRIES` | `2` / `1` / `3` | Base bounded yt-dlp retry policy; named provider policies supply their own overrides |
| `MEDIA_RATE_LIMIT_MAX` | `20` | Durable per-client admission attempts per window, including rejected attempts |
| `MEDIA_MAX_ACTIVE_JOBS_PER_CLIENT` | `3` | Durable per-client active-job ceiling |
| `MEDIA_MAX_JOBS_PER_HOUR_PER_CLIENT` | `40` | Durable per-client hourly ceiling |
| `MEDIA_MAX_ACTIVE_JOBS` | `40` | Durable global active-job ceiling |
| `TRUST_PROXY` | `0` | Set to `1` only behind a proxy you control |
| `MEDIA_CORS_ORIGINS` | empty | Exact browser origins for a separately hosted UI |
| `NEXT_PUBLIC_API_BASE_URL` | empty | Remote backend origin for a split **UI build** |
| `MEDIA_MAINTENANCE_TOKEN` | empty | Enables the token-protected maintenance endpoint when set |

Run `npm run verify:config` for local diagnostics or `node scripts/verify-env.mjs --strict` before
deployment. `DATABASE_URL` is unused and strict validation flags it as stale configuration.

## Production deployment

### Required storage and scaling rules

1. Mount a **persistent volume at `/var/lib/media`**.
2. Set `SQLITE_DATABASE_PATH=/var/lib/media/medialift.sqlite` and
   `MEDIA_STORAGE_DIR=/var/lib/media/jobs`.
3. Run **one replica**. Do not put the database on ephemeral storage or a filesystem without
   reliable POSIX locking.
4. Back up with SQLite's online backup mechanism, or stop the writer before taking a file/volume
   snapshot. Copying only the main DB file while WAL is active is not a complete backup.
5. Set a stable `CLIENT_HASH_SALT`, public `NEXT_PUBLIC_SITE_URL`, and optionally a maintenance
   token. Use the provider's secret manager rather than committing values.

### Bare Docker

```bash
docker build -t medialift .
docker volume create medialift-data
docker run -d --name medialift --restart unless-stopped \
  -p 3000:3000 \
  -v medialift-data:/var/lib/media \
  -e CLIENT_HASH_SALT='replace-with-a-long-random-value' \
  -e NEXT_PUBLIC_SITE_URL='https://media.example.com' \
  -e TRUST_PROXY=1 \
  medialift
```

The image contains Node, Python, pinned yt-dlp dependencies and FFmpeg/ffprobe, runs as the
unprivileged `node` user, listens on `0.0.0.0:$PORT`, and automatically applies migrations.

### Render

`render.yaml` defines one Docker web service and a 10 GB disk mounted at `/var/lib/media`. Use
**Render Dashboard → New → Blueprint**, then set `NEXT_PUBLIC_SITE_URL` to the assigned HTTPS
origin. The blueprint intentionally contains no managed database.

### Fly.io

`fly.toml` uses `/data` for both SQLite and job files. Create the app and volume in the same region,
set secrets, keep at least one machine running and do not scale beyond one writer:

```bash
fly volumes create medialift_data --size 10 --region iad
fly secrets set CLIENT_HASH_SALT="$(openssl rand -hex 32)"
fly secrets set MEDIA_MAINTENANCE_TOKEN="$(openssl rand -hex 32)"
fly deploy
```

### Separate UI and backend

A serverless UI can call an all-in-one Docker backend, but use **separate builds**:

- Backend: build/run without `NEXT_PUBLIC_API_BASE_URL`; attach its persistent volume and set
  `MEDIA_CORS_ORIGINS=https://ui.example.com`.
- UI: build with `NEXT_PUBLIC_API_BASE_URL=https://backend.example.com`; set
  `MEDIA_WORKER_DISABLED=1` on a non-serverless UI host. Serverless hosts never start the worker.

Do not reuse the UI build for the backend: its public API-base setting is intended for browser
requests, while the backend must own the local queue and worker.

### Cloud Run and ephemeral hosts

The current SQLite/local-disk design is not a durable Cloud Run/serverless deployment. See
[docs/GOOGLE_CLOUD_RUN.md](docs/GOOGLE_CLOUD_RUN.md) before choosing that platform. Vercel/Netlify
can serve only the separate UI described above.

## Health and operations

- `GET /api/health/live`: process liveness only; never opens SQLite.
- `GET /api/health`: readiness, including schema, a real SQLite write probe and actual engine/FFmpeg/ffprobe capabilities.
- `GET /api/capabilities`: diagnostic engine/limits document; `ok:false` identifies failed probes, and `engineReady` requires a real engine version plus FFmpeg and ffprobe.
- `GET /api/v1/health/platforms`: real outcome aggregates; dependency failures return an error,
  not an empty healthy report.
- `POST /api/internal/maintenance`: disabled unless `MEDIA_MAINTENANCE_TOKEN` is configured;
  requires `X-Maintenance-Token` and runs recovery, expiry, cleanup and retention.

Terminal files and metadata are redacted/cleaned after expiry. Terminal rows and telemetry are
pruned after their configured retention periods. Active work is heartbeated; abandoned work is
recovered after `MEDIA_STALE_JOB_SECONDS`. Retry delays are persisted before ownership is released;
extraction and download attempts have separate budgets and attempt directories. Unverified output,
missing probe sizes, size/container/MIME mismatches and missing required streams are never reported
as successful downloads.

## Validation

```bash
npm run check                 # ESLint, TypeScript and Vitest
npm run test:py               # Python engine tests (.venv is used when present)
npm run test:sqlite           # production build + real HTTP/SQLite lifecycle + restart
npx playwright install chromium
npm run test:browser          # isolated production server + deterministic Chromium tests
```

For Python, create the development environment first when `.venv` does not exist:

```bash
python3 -m venv .venv
.venv/bin/pip install -r services/requirements-dev.txt
```

`test:sqlite` and the default `test:browser` use `tests/fixtures/e2e-stub`: a deterministic engine
protocol fixture that performs no network access and needs no FFmpeg. These tests verify the real
Next.js routes, production build, SQLite transactions, worker, authorization, cancellation, file
bytes, GET/HEAD ranges, noncontiguous gallery selection, audio-only output and restart persistence.
They **do not prove live platform availability**.

The Python suite skips FFmpeg/ffprobe integration cases when those executables are unavailable.
CI installs real FFmpeg and runs the complete suite. To opt into external-platform browser tests on
a bootstrapped machine:

```bash
REAL_E2E=1 npm run test:browser
```

That mode uses your configured real engine and may fail because of platform challenges, network
policy or content availability; such failures must not be hidden by fixtures.

Facebook URL forms, resolver behavior, diagnostic codes and the separate manual public-URL integration
workflow are documented in [docs/FACEBOOK_DIAGNOSTICS.md](docs/FACEBOOK_DIAGNOSTICS.md). Its metadata
and one-file download confirmations are independent; deterministic tests are not live-download proof.

## Platform support and acceptable use

| Platform | Implementation | Caveat |
| --- | --- | --- |
| YouTube | yt-dlp + yt-dlp-ejs / Node | Platform challenges can require signed-in verification; never bypassed |
| Instagram | yt-dlp, optional curl-cffi impersonation | Login-gated/private content is rejected |
| Pinterest | yt-dlp | Source availability and rate limits vary |
| Facebook | yt-dlp + validated public Open Graph fallback | Some posts/reels are sign-in gated |
| LinkedIn | yt-dlp + validated public Open Graph fallback | Connections-only/private posts are rejected |

Use MediaLift only for content you own or have permission to download. Follow platform terms and
applicable law. The project does not provide credentials, cookie import, CAPTCHA solving or access
control circumvention.

## Repository layout

```text
src/app/                 Next.js pages and API route handlers
src/components/          React UI and accessible result/gallery components
src/server/              Configuration, engine bridge, jobs, worker and HTTP security
src/db/                  Drizzle SQLite schema, migrations client and DB tests
services/media_core/     Python URL guard, extractors, formats, pipeline and FFmpeg
services/tests/          Python unit/integration tests
drizzle/                 Versioned SQLite migrations
tests/fixtures/          Deterministic engine protocol fixture
tests/e2e/               Playwright UI and failure-state tests
scripts/                 Runtime, configuration and reproducible test runners
Dockerfile               All-in-one non-root production image
docker-compose.yml       One app + one persistent volume
render.yaml, fly.toml    Persistent-volume deployment manifests
```

## License

MIT. yt-dlp, FFmpeg, Next.js, React, Drizzle, SQLite and other dependencies retain their respective
licenses. You are responsible for complying with those licenses and with source-platform terms.
