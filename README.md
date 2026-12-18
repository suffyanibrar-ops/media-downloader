# MediaLift — a real media downloader

MediaLift is a premium, responsive web app for downloading **public or owner-authorized** media
from YouTube, Instagram, Pinterest, Facebook and LinkedIn. It is not a mock-up: pasting a public link produces real
metadata, real format options from the live extractor, a real queued job, a real file produced with
FFmpeg, verified output, and guaranteed cleanup.

> **Status (last verified 2026-12-18, Cloud Run readiness):** graceful shutdown requeues in-flight
> jobs on SIGTERM (verified live), liveness probe added, migrations env-driven, `cloudbuild.yaml` +
> `docs/GOOGLE_CLOUD_RUN.md` added. ** five platforms supported. Facebook
> videos/Reels (yt-dlp) and LinkedIn public posts (link-preview metadata) verified against real
> media; Facebook photo posts are gated for signed-out datacenter IPs and reported honestly. ** the production build no longer needs
> `DATABASE_URL` (lazy database client), so a Vercel/Netlify build succeeds; the app now explains
> honestly when it is hosted without a media engine. ** Vercel build failure fixed (font assets), split
> deployment (serverless UI + container backend) implemented and verified end-to-end, production Dockerfile
> and platform manifests added, CI + live-smoke workflows added. ** YouTube extraction, merging,
> conversion, delivery, expiry and crash recovery were verified end-to-end against live media in
> this repository. Instagram and Pinterest adapters are implemented over the same engine but were
> **not** verified against live media: Meta returns HTTP 429 from this environment and the sampled
> Pin 404s. Both cases are reported honestly by the product. See the
> [support matrix](#platform-support-matrix) and the
> [real extraction acceptance matrix](#real-extraction-acceptance-matrix).

---

## Contents

1. [Architecture](#architecture)
2. [What changed in Phase 2](#what-changed-in-phase-2)
3. [Repository layout](#repository-layout)
4. [Prerequisites](#prerequisites)
5. [Quick start](#quick-start)
6. [Environment variables](#environment-variables)
7. [API](#api)
8. [How extraction works](#how-extraction-works)
9. [Platform support matrix](#platform-support-matrix)
10. [Security notes](#security-notes)
11. [Storage, cleanup and recovery](#storage-cleanup-and-recovery)
12. [Platform health monitoring](#platform-health-monitoring)
13. [Testing](#testing)
14. [Real extraction acceptance matrix](#real-extraction-acceptance-matrix)
15. [Performance measurements](#performance-measurements)
16. [Docker / production deployment](#docker--production-deployment)
17. [Troubleshooting](#troubleshooting)
18. [Updating the extractor](#updating-the-extractor)
19. [Licences](#licences)

---

## Architecture

```
                            ┌────────────────────────────────────────────┐
  Browser ────────────────► │ Next.js 16 App Router (UI + route handlers) │
  (React 19, Tailwind 4,    │  /api/v1/extract  /api/v1/jobs/*  /file    │
   shadcn-style UI, Motion)  └───────────────┬────────────────────────────┘
                                            │ job rows (durable queue)
                                            ▼
                              ┌──────────────────────────┐
                              │ PostgreSQL: media_jobs    │
                              │ + platform_health_events  │
                              └───────────────┬──────────┘
                                              │ FOR UPDATE SKIP LOCKED
                                              ▼
                    ┌───────────────────────────────────────────────────┐
                    │ Local worker (src/server/worker.ts)               │
                    │ claim → spawn engine → stream progress → finalise │
                    │ crash recovery · expiry · retention · telemetry   │
                    └───────────────┬───────────────────────────────────┘
                                    │ argv arrays, no shell, own process group
                                    ▼
              ┌──────────────────────────────────────────────────────────────┐
              │ services/media_core (Python 3.11)                            │
              │  urlguard → platforms → extractors (yt-dlp) → formats →      │
              │  normalize → ffmpeg/ffprobe → verify → storage               │
              └───────────────┬───────────────────────────┬──────────────────┘
                              │                           │
                     yt-dlp + yt-dlp-ejs              ffmpeg / ffprobe
                     (+ Node/Deno JS runtime,          (real binaries)
                      curl-cffi for impersonation)
                              │
                    YouTube / Instagram / Pinterest
```

**Two interchangeable execution topologies share the same engine:**

| Topology | Queue | Where jobs run | Verified in this sandbox |
| --- | --- | --- | --- |
| Default (shipped) | PostgreSQL `media_jobs` + `FOR UPDATE SKIP LOCKED` | In-process Next.js worker spawning `python3 -m media_core.cli` | ✅ Yes, with real media |
| Scalable (`--profile scalable`) | Redis + Celery | `services/worker` container; `services/api` (FastAPI) exposes the same contract | ⚠️ Code complete, not executed here (no Redis/Docker available) |

Both call the identical `media_core` pipeline, so they cannot drift.

## What changed in Phase 2

Production hardening and verification work, all of it exercised by tests or live runs:

**Engine and processing**
* Output verification: a produced file must contain the expected streams and be at least ~88 % of
  the source duration, otherwise the job fails (retryable) instead of reporting a truncated file.
* Container fallback: if copy-muxing into MP4/WebM fails for a codec pair, the streams are remuxed
  into Matroska (still stream copy, no re-encode) and the file detail records why.
* Disk-space guard before any download (`STORAGE_LIMIT`), not just a post-hoc size check.
* Fixed a real bug: yt-dlp's Python API requires an `ImpersonateTarget` object; passing the CLI
  string `"chrome"` raised a bare `AssertionError` that surfaced as `EXTRACTOR_FAILURE`. Now
  correctly constructed, gated on `curl_cffi` being installed, with a bounded fallback that drops
  impersonation only on configuration failures (never on permanent platform errors).
* `curl-cffi` added to the pinned runtime requirements — yt-dlp's 2026 Instagram extractor needs it
  for reliable signed-out requests.

**Jobs, storage and recovery**
* Child processes are spawned detached and killed by **process group**, so FFmpeg grandchildren no
  longer survive a cancel or timeout.
* Crash recovery now **requeues** an abandoned job while it still has attempts (previously it was
  failed outright), and fails it honestly once attempts are exhausted.
* Retention: cleaned terminal rows are pruned after `MEDIA_ROW_RETENTION_DAYS` and health telemetry
  after `MEDIA_HEALTH_RETENTION_DAYS`, so the tables stay bounded.
* Streamed file delivery supports single `Range` requests (206/416) and `HEAD`; the byte-range
  parser is a tested pure module.
* Per-job bearer tokens are accepted in the query string **only** on the file endpoint; every other
  job call requires `X-Job-Token`.

**Observability**
* New `platform_health_events` table + worker telemetry: per-platform extraction/download success
  rate, error codes, duration and queue delay.
* New `GET /api/v1/health/platforms` (aggregates only) and `services/healthcheck.py` for scheduled
  smoke checks against maintained test media.
* New token-guarded `POST /api/internal/maintenance` so an external scheduler can run crash
  recovery, expiry, cleanup and retention (404 until `MEDIA_MAINTENANCE_TOKEN` is set).

**Frontend**
* Fixed a polling bug: the poll effect depended on the whole job object, so every progress update
  restarted the loop and defeated the backoff.
* Accessible format-type tabs (proper `tablist`/`tab`/`tabpanel`, roving tabindex, arrow/Home/End
  keys) replacing the previous empty Radix tab panels.
* Selection logic extracted to a pure, unit-tested module (`src/lib/selection.ts`).
* Mobile now shows the URL input **before** the supporting points (previously the form was pushed
  below three trust items on a phone).
* Skeleton shimmer during extraction, per-row "Converted"/"Merged" badges and an explicit selected
  accent, higher secondary-text contrast, clipboard tooltip, retry re-submits the same URL.
* Removed dead code (`card.tsx`, `tabs.tsx`) and unused dependencies (`@radix-ui/react-tabs`,
  `dotenv`).
* Open Graph image generated at build time (`app/opengraph-image.tsx`) and `WebApplication`
  structured data on the homepage; all `/api/*` responses are `noindex`.

**Database and tests**
* Real migration files (`drizzle/0000_init.sql` + `drizzle/meta`) in addition to `drizzle-kit push`.
* New test suites: `services/tests/test_hardening.py` (19 tests), `src/lib/__tests__/selection.test.ts`,
  `src/lib/__tests__/range.test.ts`, and `tests/e2e/ui-states.spec.ts` (deterministic stubbed-API
  UI state tests).

## Vercel build repair (latest)

**What failed on Vercel**

```
Error: Failed to collect configuration for /api/capabilities
[cause]: Error: DATABASE_URL is required   at src/db/index.ts:7:9
> Build error occurred ... Failed to collect page data for /api/capabilities
```

**Root cause.** `src/db/index.ts` created the connection pool and threw when `DATABASE_URL` was
missing **at module import time**. During `next build`, Next imports every route module to collect
page data, so `/api/capabilities` pulled in `@/db` and the build aborted. Locally this was invisible
because Next loads the gitignored `.env`; on Vercel there is no `.env` and runtime secrets are not
injected into the build phase.

**Fix**

* `src/db/index.ts` is now a lazy client: importing it never reads the environment, the pool is
  created on first query and shared process-wide (`globalThis`), and a missing `DATABASE_URL`
  raises a typed `DatabaseNotConfiguredError` **at request time**.
* `toAppError()` maps that (and unreachable-database errors) to **503 `SERVICE_UNAVAILABLE`**
  instead of a generic 500; logs now carry the error code.
* `LocalWorker.start()` refuses to poll without a job store and logs why.
* `/api/health` reports `databaseConfigured`, `worker` (only true when it really runs) and
  `serverless`.
* The UI shows an explanatory notice when no engine is present (`data-testid="engine-notice"`):
  on a serverless host it tells the operator to connect a backend; on a self-hosted host it points
  at `scripts/bootstrap-runtime.sh`.
* Proven: `env -u DATABASE_URL npm run build` with **no `.env`** now exits 0 — the exact Vercel
  condition, reproduced locally first.

**Other warnings from the same log, addressed**

| Warning | Resolution |
| --- | --- |
| `engines: { "node": ">=22.0.0" } ... will automatically upgrade` | pinned to `"22.x"` |
| `The "middleware" file convention is deprecated` | renamed `src/middleware.ts` → `src/proxy.ts` exporting `proxy` (Next 16 convention); CORS re-verified |
| `npm warn install-scripts ... not yet covered by allowScripts` | added pinned `allowScripts` entries for the three reviewed esbuild versions (esbuild's postinstall only links its platform binary) |
| `npm warn deprecated eslint@9.39.4` | kept on purpose: `eslint-config-next@16.4.6` ships plugins whose peer ranges stop at `^9`; ESLint 10 was trialled (lint passed, all 7 plugins fired) but `npm ci` then flagged inconsistent peers, so the supported combination stays |
| `npm warn deprecated @esbuild-kit/*` | transitive to `drizzle-kit` (latest 0.31.11 still ships it); dev-only, harmless |
| `npm warn Unknown env config "cache-dir"` | not from this repo — `.npmrc` contains only valid keys; the variable comes from the build environment (`cache-dir` is not an npm setting, `cache` is) |
| `[DEP0205] module.register() is deprecated` | emitted by Next.js/Turbopack internals on Node 22; no action available in project code |

**Vercel checklist (so the deployment is actually functional, not just building)**

| Path | Steps |
| --- | --- |
| Vercel UI + backend | 1) deploy this repo as a Docker service (Fly/Railway/Render) with `DATABASE_URL` and the schema applied; 2) set `MEDIA_CORS_ORIGINS=https://<your-app>.vercel.app` on it; 3) on Vercel set `NEXT_PUBLIC_API_BASE_URL=https://<your-backend>` and `MEDIA_WORKER_DISABLED=1`, then redeploy |
| All-in-one (recommended) | skip Vercel: deploy `Dockerfile` to Fly/Railway/Render/VPS — see **PRODUCTION DEPLOYMENT GUIDE** |

If you deploy to Vercel **without** step 3, the site loads and clearly states that downloads are
unavailable and why — it will not pretend to work.

---

## What changed in Phase 5 (Google Cloud Run readiness)

**Architecture decision: one always-on Cloud Run instance.** The worker polls PostgreSQL and writes
temporary media to the instance filesystem, so a single instance must own both. `cloudbuild.yaml`
therefore deploys with `--min-instances=1 --max-instances=1 --no-cpu-throttling`. Alternatives
(separate worker service, Cloud Run Jobs, Cloud Storage + signed URLs) are compared in
[`docs/GOOGLE_CLOUD_RUN.md`](docs/GOOGLE_CLOUD_RUN.md) §1.

**Graceful shutdown (new).** Cloud Run/Kubernetes/`docker stop` send SIGTERM. The worker now stops
claiming, kills engine + FFmpeg process groups, and **returns in-flight jobs to the PostgreSQL queue**
(stage `Recovering after a worker stopped`). Next.js calls `process.exit` from its own SIGTERM
handler before an async cleanup could commit, so an exit guard defers the exit until the requeue
finishes (6 s cap). Verified live: submit → SIGTERM mid-extraction → row became
`queued / worker_id NULL` → after restart the same job was re-claimed (`attempts=2`) and reached
`ready`. The stale-job sweep (now 5 min by default, crash-only) remains the safety net.

**Health probes split.** `GET /api/health/live` answers 200 whenever the process is up (no database
access) and is what the Docker `HEALTHCHECK` uses; `GET /api/health` stays the readiness/monitoring
endpoint (500 when the job store is unusable, and it reports `databaseConfigured`, `engine`,
`worker`, `serverless`).

**Port/bind contract.** `next start` reads `PORT` and binds `0.0.0.0`; the image CMD also passes
`-H 0.0.0.0`. Verified on `PORT=8080` (`*:8080` listening, liveness + readiness 200) — Cloud Run's
port is honoured, nothing is hardcoded.

**Migrations are env-driven.** `drizzle.config.json` (which hardcoded a localhost URL) was replaced by
`drizzle.config.ts`, which reads `DATABASE_URL` from the environment (falling back to `.env`/`.env.local`
for local work) and fails with an explicit message when it is missing. New scripts: `npm run db:push`,
`db:generate`, `db:check`.

**New deployment files.** `cloudbuild.yaml` (Docker build → Artifact Registry → Cloud Run with
Cloud SQL attachment and Secret Manager secrets) and `docs/GOOGLE_CLOUD_RUN.md` (architecture
decision, Mac terminal commands, secrets, Cloud SQL, migration, probes, cost, rollback,
troubleshooting).

**Security/ops touches.** `MEDIA_DB_POOL_MAX` (pool size is now tunable for Cloud SQL limits) and
`MEDIA_SERVICES_DIR` documented in `.env.example`; a Cloud Run preset block lists the recommended
values; `.gitignore`/`.dockerignore` tightened (`.env*`, `*.zip`, `.github`, `docs`, `tests`, caches);
release archives excluded from the image.

**Notes that remain true:** the app still refuses private/login-gated content, and YouTube may
challenge datacenter IPs (`CONTENT_UNAVAILABLE`) — both are reported honestly.

---

## What changed in Phase 4 (Facebook + LinkedIn)

Two new platforms, both verified against real media on 2026-12-18.

**Facebook** (`/facebook`) — `facebook.com`, `m.facebook.com`, `web.facebook.com`, `fb.watch`, `fb.me`
* Videos, Reels, `/watch/?v=…`, `/<page>/videos/<id>`, `/share/v/…`, `/share/r/…` → yt-dlp's
  maintained `Facebook` / `FacebookReel` extractors.
* Public photo and post links (`/photo/?fbid=…`, `/photo.php?fbid=…`, `/<page>/posts/<id>`,
  `permalink.php?story_fbid=…`, `/share/p/…`) → link-preview metadata fallback (see below).
* Verified real: Reel `1943984979901727` extracted (title, creator, 87 s, 5 formats) and `v1280`
  downloaded → **17,123,757 B MP4** (720×1280, AV1 + AAC, merged by FFmpeg), ffprobe-verified.
* Gated: Facebook refuses public photo/post pages to signed-out datacenter IPs (HTTP 400). That is
  reported as `LOGIN_REQUIRED` with a precise message — no cookies, no accounts, no bypass.

**LinkedIn** (`/linkedin`) — `linkedin.com`
* Public posts: `/posts/<slug>-activity-<id>`, `/feed/update/urn:li:activity:<id>`,
  `urn:li:ugcPost:<id>`, `/events/<id>/`, `/pulse/<slug>/`.
* Native video uses yt-dlp's `LinkedIn` extractor; image/article posts use the link-preview fallback.
* Verified real: public post `urn:li:activity:7501466755261820928` extracted (title, description,
  image) and downloaded → **42,751 B JPEG** 800×464, ffprobe-verified.
* `lnkd.in` short links are rejected with an explanation: they redirect through a session-gated
  page, so the full `linkedin.com` URL is required.
* Posts LinkedIn hides behind its sign-in wall (connections-only, private) → `LOGIN_REQUIRED`.

**Open Graph fallback extractor** (`services/media_core/opengraph.py`)
* Used **only** when yt-dlp finds no downloadable media, and only for platforms that opt in
  (Facebook, LinkedIn). Reads what the public page publishes for link previews: Open Graph
  (`og:image`, `og:video`, `og:title`, `og:description`), Twitter cards, `<link rel="image_src">`
  and schema.org JSON-LD.
* Fetches as a signed-out visitor would: no cookies, no credentials. Every URL and redirect is
  re-validated by the same SSRF guard as user input (scheme, host allowlist, DNS → public IP only),
  the response is size-capped, and sign-in walls are detected and reported.
* Media URLs found this way are downloaded directly with a bounded streaming fetch (size cap,
  timeout, redirect re-validation, HTML/JSON payload rejection) and then verified with ffprobe.
* Tested with fixtures: parsing, unsafe URL rejection, wall detection, direct-download success,
  HTML-payload rejection, size limits, refused status (19 tests).

**UI / product**
* New pages `/facebook` and `/linkedin` (same platform-landing system), platform cards, nav, footer,
  sitemap, FAQ entries, capability lists and copy updated to five platforms.
* `/api/capabilities` lists all five platforms and reports extractor availability for each.

**Honest note on YouTube at the time of writing:** after many verification runs, this sandbox's IP
received YouTube's "Sign in to confirm you're not a bot" challenge. MediaLift reports it as
`CONTENT_UNAVAILABLE` ("…asked for a signed-in verification challenge, which we do not bypass") —
the documented, correct behaviour; earlier in the day the same URL extracted and downloaded fine.

---

## What changed in Phase 3 (deployment)

**Vercel build failure — root cause and fix**
* `next/font/local` failed with `Font file not found: ../../public/fonts/*.woff2` because the `.woff2`
  files were only ever generated locally and never reached the deployment repository.
* Fonts now live in `src/app/fonts/` (colocated with the layout) and are committed **twice**: the
  binary `.woff2` plus a `.b64` text copy. `npm run build` runs `scripts/ensure-fonts.mjs` first,
  which restores a missing binary from the text copy offline and fails with exact recovery
  instructions only if both are gone. Verified by deleting the binary and rebuilding.

**Split deployment (serverless UI + container backend)**
* `src/lib/api-base.ts` + `NEXT_PUBLIC_API_BASE_URL`: the UI can target a remote backend; empty means
  same-origin (all-in-one).
* `src/middleware.ts`: exact-origin CORS allowlist (`MEDIA_CORS_ORIGINS`) with preflight handling,
  `Vary: Origin` and exposed download headers.
* CSP `connect-src` is generated from the configured backend origin; the worker never starts on
  Vercel or in split mode.
* Generic failure mapping: 502/503 → `SERVICE_UNAVAILABLE`, 504 → `TIMEOUT`, network rejection →
  `NETWORK_ERROR`, each with a user-facing message.

**Build and package configuration**
* Root production `Dockerfile` (multi-stage, non-root, pinned Python deps in `/opt/media/pydeps`,
  healthcheck, exec-form CMD). Replaces `docker/Dockerfile.web`; compose now uses it.
* `fly.toml`, `render.yaml`, and CI workflows: `ci.yml` (web, engine, e2e with Postgres, Docker
  image smoke) and `live-smoke.yml` (manual/weekly live platform probe).
* `package.json`: renamed, `engines.node >= 22`, `packageManager` pinned, `prebuild` font guard,
  `test`/`test:py`/`test:e2e`/`verify:config`/`check` scripts; `vitest` and `@playwright/test` moved
  to `devDependencies` so production images no longer install test tooling.
* `.npmrc` with valid keys only (`ignore-scripts=false`, `package-lock=true`, `fund=false`,
  `audit=false`) and `.nvmrc` (22).
* `scripts/verify-env.mjs` validates deployment configuration (database URL shape, API base URL,
  CORS origins, secrets, runtime presence) with `--strict` for pre-deploy checks.
* `scripts/bootstrap-runtime.sh --python-only` for CI jobs that do not need the FFmpeg download.

**Integrity**
* Downloaded payloads are inspected before probing: an HTML/JSON error page returned with HTTP 200
  (expired signed URL) is rejected as a retryable `EXTRACTOR_FAILURE` instead of being treated as
  media.

**Deployment docs**
* [`docs/DEPLOYMENT_ARCHITECTURE.md`](docs/DEPLOYMENT_ARCHITECTURE.md) — hosting evaluation, the two
  supported shapes, essential vs optional services, per-shape variables, blockers found.
* [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — build, runtime, split-deployment, database
  and Docker failures with real causes and fixes.
* `README.md` → [PRODUCTION DEPLOYMENT GUIDE](#production-deployment-guide).

---

## Repository layout

```
src/app/                 Pages (home, /youtube, /instagram, /pinterest, /how-it-works, /faq, legal, 404)
src/app/fonts/           Self-hosted woff2 fonts + .b64 text backups (prebuild restores them)
src/app/api/v1/…         Job API: extract, jobs/{id}, download, progress, file, health/platforms
src/app/api/internal/…   Token-guarded maintenance endpoint
src/middleware.ts        CORS allowlist for split deployments (no-op when unset)
src/server/              config, errors, engine bridge, job store, worker, HTTP helpers
src/components/          UI: shadcn-style primitives + downloader, result panel, hero, FAQ
src/lib/                 api-base, url validation, selection, range, formatting, API client
src/db/                  Drizzle schema + client (PostgreSQL)
drizzle/                 Generated SQL migration (0000_init.sql + meta snapshot)
services/media_core/     Shared Python core (url guard, platforms, extractors, formats, ffmpeg, pipeline, CLI)
services/api/            FastAPI service (optional scalable topology)
services/worker/         Celery app + tasks (optional scalable topology)
services/healthcheck.py  Live platform health probe (real extraction)
services/tests/          pytest suite (94 tests)
src/lib/__tests__/       Vitest suite (51 tests)
tests/e2e/               Playwright suite (17 tests)
Dockerfile               All-in-one production image (UI + API + worker)
docker/                  API + worker images for the scalable profile
docker-compose.yml       Local/self-host stack (all-in-one; optional scalable profile)
fly.toml, render.yaml    Platform manifests for the backend/all-in-one service
.github/workflows/       ci.yml (lint, types, tests, build, e2e, Docker) + live-smoke.yml
scripts/                 bootstrap-runtime.sh, ensure-fonts.mjs, verify-env.mjs, test-python.sh
docs/                    API.md, DEPLOYMENT_ARCHITECTURE.md, TROUBLESHOOTING.md, IMPLEMENTATION_REPORT.md
.env.example             Every supported variable, with placeholders
```


## Prerequisites

| Dependency | Version used | Notes |
| --- | --- | --- |
| Node.js | 22.23.4 (`.nvmrc`) | Required by yt-dlp-ejs (≥ 22) and Next.js 16; `engines.node: "22.x"` |
| Python | 3.11.2 | yt-dlp 2026.12.12 requires ≥ 3.11 |
| PostgreSQL | 15.19 | Job store + health telemetry |
| FFmpeg / ffprobe | real binaries | Installed by `scripts/bootstrap-runtime.sh` (static build) or apt |
| yt-dlp | 2026.12.12 | Pinned in `services/requirements-runtime.txt` |
| yt-dlp-ejs | 0.9.0 | Pulled in by `yt-dlp[default]`, version pinned by yt-dlp |
| curl-cffi | 0.13.0 | Optional but recommended: enables extractor impersonation (Instagram) |
| Redis | 7 | Only for the Celery topology |
| Docker | any recent | Only for the container topology |

No browser cookies, accounts, or API keys are ever required or accepted.

## Quick start

```bash
# 1. Dependencies
npm ci
cp .env.example .env                 # then edit DATABASE_URL, CLIENT_HASH_SALT, MEDIA_MAINTENANCE_TOKEN

# 2. Runtime bootstrap: real FFmpeg/ffprobe + pinned Python deps into .runtime/
bash scripts/bootstrap-runtime.sh

# 3. Database schema (reads DATABASE_URL from .env or the environment)
npm run db:push                                    # idempotent; creates/updates the tables

# 4. Run
npm run build && npm run start       # production, http://localhost:3000
npm run dev                          # development (worker starts with the server)
```

`npm run start` boots the Next.js server **and** the local worker (via `src/instrumentation.ts`).
Set `MEDIA_WORKER_DISABLED=1` to turn the worker off (for example when Celery workers own the queue).

Verify:

```bash
curl -s localhost:3000/api/health              # {"ok":true,"database":true,"engine":true,...}
curl -s localhost:3000/api/capabilities        # engine, extractor availability, limits, health
curl -s localhost:3000/api/v1/health/platforms # per-platform success rates
```

## Environment variables

See [`.env.example`](.env.example) for the full annotated list. Key ones:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | – | PostgreSQL connection string (required) |
| `MEDIA_STORAGE_DIR` | `./.runtime/tmp/jobs` | Per-job temporary directories |
| `MEDIA_RUNTIME_DIR` | `./.runtime` | FFmpeg binaries + Python deps |
| `MEDIA_WORKER_DISABLED` | `0` | `1` disables the in-process worker |
| `MEDIA_WORKER_CONCURRENCY` | `2` | Parallel jobs per worker |
| `MEDIA_JOB_TTL_SECONDS` | `900` | Expiry window for files |
| `MEDIA_MAX_HEIGHT` | `2160` | Highest resolution offered |
| `MEDIA_MAX_DURATION_SECONDS` | `3600` | Rejects longer media |
| `MEDIA_MAX_FILESIZE_BYTES` | `1572864000` | Size cap enforced by yt-dlp and re-checked after processing |
| `MEDIA_MAX_PLAYLIST_ITEMS` | `12` | Playlist / carousel bound |
| `MEDIA_MAX_ATTEMPTS` | `2` | Retries for transient failures only |
| `MEDIA_STALE_JOB_SECONDS` | `1800` | Crash-recovery window for abandoned jobs |
| `MEDIA_ROW_RETENTION_DAYS` | `7` | Prune cleaned job rows |
| `MEDIA_HEALTH_RETENTION_DAYS` | `30` | Prune health telemetry |
| `MEDIA_RATE_LIMIT_MAX` / `_WINDOW_SECONDS` | `20` / `600` | Per-client extraction window |
| `MEDIA_RETRY_AFTER_SECONDS` | `30` | `Retry-After` value on 429/503 |
| `MEDIA_MAX_ACTIVE_JOBS_PER_CLIENT` | `3` | Concurrent jobs per client |
| `MEDIA_MAX_ACTIVE_JOBS` | `40` | Global queue backpressure |
| `MEDIA_MAINTENANCE_TOKEN` | empty | Enables `POST /api/internal/maintenance` |
| `TRUST_PROXY` | `0` | Honour `X-Forwarded-For` only behind a trusted proxy |
| `CLIENT_HASH_SALT` | – | Salt for the IP hash used by rate limiting |
| `MEDIA_EXTRA_HOSTS` | empty | Extra allowlisted hosts for the generic adapter |
| `MEDIA_JS_RUNTIME` | `node` | JS runtime for yt-dlp-ejs (`node` ≥ 22 or `deno` ≥ 2.3) |

## API

Full reference: [`docs/API.md`](docs/API.md).

```
POST   /api/v1/extract               { url }                    → 202 { job, jobToken }
GET    /api/v1/jobs/{job_id}                                    → { job }
POST   /api/v1/jobs/{job_id}/download { formatId }               → 202 { job }
GET    /api/v1/jobs/{job_id}/progress                           → { status, stage, progress, … }
GET    /api/v1/jobs/{job_id}/file?token=…                       → streamed file (Range/HEAD supported)
DELETE /api/v1/jobs/{job_id}                                    → cancelled job
GET    /api/v1/health/platforms                                 → per-platform success rates
POST   /api/internal/maintenance     (x-maintenance-token)      → cleanup/recovery/retention tick
GET    /api/capabilities | GET /api/health | GET /api/health/live
```

* Every job call requires the per-job bearer token in `X-Job-Token`. The query-string form
  (`?token=`) is accepted **only** by the file endpoint, because navigations cannot set headers.
* `formatId` must match an option the extractor returned for that job. Client-supplied format
  selectors are never executed.
* Job states: `queued → extracting → ready → downloading → processing → completed`, plus `failed`,
  `cancelled`, `expired`. Invalid transitions return `409 JOB_STATE_CONFLICT`.
* 429/503 responses carry `Retry-After`.

## How extraction works

1. **Validation** (Node + Python, identical rules): scheme allowlist (`http`/`https` only), no
   credentials, no IP literals, port allowlist, strict host allowlist, then DNS resolution that must
   return globally routable addresses. Only after the host passes the allowlist is DNS consulted.
2. **Platform normalization**: `youtu.be/x`, `/shorts/x`, `/live/x`, `/embed/x`, `m.youtube.com` all
   become `https://www.youtube.com/watch?v=x`; playlists stay playlists; Instagram `/reel|p|x/…`
   and Pinterest `/pin/<id>/` are canonicalized. `pin.it` short links are resolved manually with
   per-hop re-validation.
3. **Extraction** with a fixed yt-dlp option allowlist (no cookies, no credentials, no plugins, no
   external downloaders, no user-controlled templates/paths). `js_runtimes` is enabled for the
   installed runtime so yt-dlp-ejs can solve YouTube's JS challenges. Instagram additionally uses
   `ImpersonateTarget("chrome")` when `curl_cffi` is installed.
4. **Format model** (`media_core/formats.py`): builds UI options from the formats the extractor
   actually reported — `best`, resolution-pinned merged options (`137+140` → MP4 via stream copy),
   pre-muxed single-file options, audio-only options, an explicitly labelled MP3 conversion (only
   when FFmpeg is present). Sizes are marked as estimates; unknown sizes say so.
5. **Normalization** (`media_core/normalize.py`): plain-text only, HTML tags and control characters
   stripped, lengths capped, thumbnails restricted to public https URLs. Playlists become a bounded
   entry list; multi-item posts (carousels, multi-image Pins) keep per-item format lists.
6. **Download**: the engine re-extracts for fresh URLs, regenerates the option list, looks the
   requested option up by id (a vanished format yields `FORMAT_UNAVAILABLE`), checks free disk,
   downloads into a per-job `src/` directory, merges with FFmpeg (`-c copy`) when needed with a
   Matroska fallback, optionally converts audio, then verifies the result with ffprobe (streams +
   duration) and records the real technical metadata.
7. **Delivery and cleanup**: the finished file is streamed (with Range support) once with
   `Content-Disposition`; temporary data is deleted on expiry, cancellation or failure.

## Platform support matrix

| Platform | Feature | Implementation | Test status | Verified capability | Known limitations | Failure conditions |
| --- | --- | --- | --- | --- | --- | --- |
| **YouTube** | Metadata + format list | Complete | ✅ Live (2026-12-17) | `jNQXAC9IVRw` → title, creator, duration, thumbnail, 7 format options | Live streams/premieres unsupported | `PRIVATE_CONTENT`, `CONTENT_UNAVAILABLE` (deleted/age/geo/bot challenge), `LOGIN_REQUIRED` |
| YouTube | Video + audio merge | Complete | ✅ Live | AV1 240p + Opus merged to MP4 by FFmpeg, ffprobe-verified, 475,990 B | Codec pairs MP4 cannot hold → MKV fallback (reported in file note) | `FFMPEG_FAILURE` on merge failure/absent binary |
| YouTube | Progressive single file | Complete | ✅ Live | `p18` → 629,172 B H.264/AAC MP4, decoded cleanly | Only formats the source publishes | `FORMAT_UNAVAILABLE` if the format disappears |
| YouTube | Audio-only | Complete | ✅ Live | `a-m4a`/`a-opus` listed; `a-mp3` converted (458,963 B @192 kbps) | MP3 is a conversion, always labelled | `FFMPEG_FAILURE` when converting without FFmpeg |
| YouTube | Playlists | Complete (bounded) | 🧪 Fixture tests | Entries listed with re-openable links, capped at 12 | Playlists are not bundled into one download | `UNSUPPORTED_CONTENT` for non-media pages |
| **Facebook** | Videos, Reels, watch links, fb.watch | Complete (yt-dlp) | ✅ **Verified real (2026-12-18)** | Public Reel `1943984979901727` → title, creator, 87 s, 5 format options; `v1280` downloaded → 17,123,757 B MP4 (720×1280, AV1+AAC), ffprobe-verified | Profile/Page/group URLs unsupported; private, friends-only, group, age-restricted refused | `PRIVATE_CONTENT`, `CONTENT_UNAVAILABLE`, `LOGIN_REQUIRED`, `RATE_LIMITED` |
| Facebook | Photo posts and text posts | Complete (link-preview fallback) | ⚠️ **Gated for signed-out datacenter IPs** | Page HTML is refused (HTTP 400) from this network → reported as `LOGIN_REQUIRED`; works where Facebook serves the public page | Non-video pages often need a session; never bypassed | `LOGIN_REQUIRED` |
| **LinkedIn** | Public posts (image / article / native video) | Complete (yt-dlp + link-preview fallback) | ✅ **Verified real (2026-12-18)** | Public post `urn:li:activity:7501466755261820928` → title, description, image; downloaded → 42,751 B JPEG 800×464, ffprobe-verified. Native-video posts use yt-dlp's LinkedIn extractor | Sign-in wall, connections-only posts refused; `lnkd.in` short links rejected (session-gated redirect) | `LOGIN_REQUIRED`, `UNSUPPORTED_CONTENT` |
| **Instagram** | Reels, posts, carousels | Complete | ⚠️ **Not verified live** | Adapter maps Meta's HTTP 429 to `RATE_LIMITED`; login walls map to `LOGIN_REQUIRED` | Signed-out access is unreliable; impersonation needs `curl_cffi`; stories/profiles unsupported | `RATE_LIMITED` (observed from this environment), `LOGIN_REQUIRED`, `PRIVATE_CONTENT`, `CONTENT_UNAVAILABLE` |
| **Pinterest** | Image Pins, video Pins | Complete | ⚠️ **Not verified live** | Sampled Pin id returned 404 → honest `CONTENT_UNAVAILABLE` | Board/profile pages unsupported; Pins that only link out are rejected | `CONTENT_UNAVAILABLE` (404), `UNSUPPORTED_CONTENT` (external-only Pin) |
| **Generic** | Operator-enabled hosts | Complete | 🧪 Unit tests | Only hosts listed in `MEDIA_EXTRA_HOSTS` are accepted | Disabled by default; no curated support claim | `UNSUPPORTED_PLATFORM` when not allowlisted |

Legend: ✅ verified against live media · 🧪 fixture/unit tests only · ⚠️ implemented, live verification
blocked by the platform from this environment.

## Security notes

* **SSRF**: strict host allowlist checked before DNS; rejection of IP literals / loopback /
  link-local / RFC1918 / CGNAT / cloud metadata; DNS verification after allowlisting; manual
  redirect following with per-hop re-validation; the worker only ever fetches the validated, stored
  URL.
* **Command execution**: the engine is spawned with argument arrays (`shell: false`), detached in
  its own process group so timeouts/cancels also kill FFmpeg; format selectors, output templates,
  filesystem paths and job directories are server-generated and validated (`SELECTOR_RE`, path
  containment checks).
* **Filesystem**: per-job directories named by UUID, randomized on-disk filenames, sanitized
  `Content-Disposition` names, path-containment checks before serving any file, `nosniff` on
  downloads, `Referrer-Policy: no-referrer` on file responses, `X-Robots-Tag: noindex` on all
  `/api/*` routes.
* **Authorization**: per-job bearer token (32 random bytes, stored as SHA-256), constant-time
  comparison, 403 for mismatches. Query-string tokens are limited to the file endpoint.
* **Maintenance endpoint**: disabled (404) unless `MEDIA_MAINTENANCE_TOKEN` is set; constant-time
  token comparison; never exposes file paths.
* **Headers**: CSP (self-only scripts/styles/fonts, https images for thumbnails), `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`.
* **Abuse control**: per-client sliding window, hourly job cap, concurrent job caps, global queue
  backpressure, 8 KiB body cap, bounded file sizes/durations/resolutions, bounded playlist items,
  `Retry-After` on 429/503.
* **Logging**: correlation IDs and error codes are logged; tokens and raw credentials are not.
* **Secrets**: no credentials or cookies exist by design; configure `CLIENT_HASH_SALT`,
  `POSTGRES_PASSWORD` and `MEDIA_MAINTENANCE_TOKEN` in production.

## Storage, cleanup and recovery

* Jobs write to `<MEDIA_STORAGE_DIR>/<job-uuid>/` (`src/` for intermediate streams, final file beside
  it, `extract.json`, `download.json`, `progress.jsonl`).
* A cleanup tick runs every 60 s and via `POST /api/internal/maintenance`:
  1. **Crash recovery** — active jobs whose worker vanished are requeued while attempts remain;
     jobs that exhausted `MEDIA_MAX_ATTEMPTS` become `failed` (`TIMEOUT`).
  2. **Expiry** — resting jobs past `expires_at` become `expired`.
  3. **Cleanup** — terminal job directories are removed and metadata is redacted (`media`,
     `selected_format`, `stored_path`, filenames; URL replaced with `(removed)`).
  4. **Retention** — cleaned terminal rows older than `MEDIA_ROW_RETENTION_DAYS` and telemetry older
     than `MEDIA_HEALTH_RETENTION_DAYS` are deleted.
  5. **Orphans** — UUID directories with no job row, or belonging to already-cleaned terminal jobs,
     are removed. Non-UUID directories are never touched.
* `DELETE /api/v1/jobs/{id}` cancels; an attached worker aborts its process group and deletes the
  directory; a `ready` job is cleaned immediately.

## Platform health monitoring

* Every extraction and download outcome is recorded in `platform_health_events` (platform,
  operation, outcome, error code, duration, queue delay, extractor name).
* `GET /api/v1/health/platforms` returns 7-day aggregates with a simple, documented rule:
  `healthy` ≥ 70 % success with ≥ 5 samples, `degraded` below that, `insufficient-data` otherwise.
* `GET /api/capabilities` also reports which maintained yt-dlp extractors back each platform
  (`platformExtractors`), whether impersonation is available, and a health summary.
* Scheduled probing:

  ```bash
  PYTHONPATH=services:.runtime/pydeps python3 services/healthcheck.py --json-out /tmp/health.jsonl --require
  ```

  It runs real extraction against a maintained matrix (YouTube reference video is required;
  Instagram/Pinterest entries are best-effort candidates) and exits non-zero only when a *required*
  platform fails. `--json-out` appends machine-readable lines for alerting.
* Permanent failures are never retried indefinitely: only `RATE_LIMITED`/`TIMEOUT` are retryable, and
  only up to `MEDIA_MAX_ATTEMPTS`.

## Testing

```bash
# Python unit + integration tests (no external network: DNS is stubbed)
cd services
PYTHONPATH="/app/.runtime/devdeps:/app/services:/app/.runtime/pydeps" python3 -m pytest

# Frontend logic
npx vitest run

# Browser tests against a running production server
npm run build && npm run start &
npx playwright install --with-deps chromium     # --with-deps needs root
npx playwright test                             # REAL_E2E=1 adds the live YouTube test
```

Current results (2026-12-17):

| Suite | Result | Notes |
| --- | --- | --- |
| pytest | **140 passed** | incl. 19 hardening tests (verification, disk guard, merge fallback, impersonation, adapters, health) |
| Vitest | **74 passed** | URL validation, formatting, selection logic, byte-range parsing |
| Playwright | **21 passed, 1 skipped** (live YouTube spec is opt-in via `REAL_E2E=1`) | 6 product tests + 7 deterministic UI-state tests (stubbed API); skipped = opt-in live YouTube |
| `eslint .` | clean | |
| `next typegen` / `tsc --noEmit` / `next build` | clean | |
| `scripts/verify-deployment.py` | **27/27 checks** | against the local production build: health, error taxonomy, real YouTube extraction → merged download → ffprobe, Range 206/416, HEAD, cancellation, maintenance |

Fixture tests prove the pipeline's logic, not live platform behaviour. Only the rows marked ✅ in the
acceptance matrix are real end-to-end verification.

## Real extraction acceptance matrix

Environment: Debian 12, Node 22.23.4, Python 3.11.2, yt-dlp **2026.12.12**, yt-dlp-ejs **0.9.0**,
curl-cffi **0.13.0**, JS runtime **node**, FFmpeg **N-130109-g56e11dfd4e-20261217**, PostgreSQL
15.19. Date: **2026-12-17**. Run through the production Next.js job API.

| Platform | Test media | Extraction | Download verified | Result |
| --- | --- | --- | --- | --- |
| YouTube | `watch?v=jNQXAC9IVRw` ("Me at the zoo") | ✅ 7 formats, 3.6 s | ✅ `best` merged → 475,990 B MP4 (AV1/Opus), ffprobe-verified, FFmpeg decode clean; ✅ earlier run `p18` → 629,172 B H.264/AAC; ✅ `a-mp3` → 458,963 B MP3 | **Pass** |
| YouTube (short link) | `youtu.be/jNQXAC9IVRw` | ✅ normalized to `watch?v=…` | ✅ `p18` completed | **Pass** |
| **Facebook** | `reel/1943984979901727` (public) | ✅ title, creator, 87 s, 5 formats | ✅ `v1280` → 17,123,757 B MP4 (720×1280, AV1+AAC), ffprobe-verified | **Pass** |
| **LinkedIn** | `feed/update/urn:li:activity:7501466755261820928` (public post) | ✅ title, description, image (link-preview metadata) | ✅ JPEG 800×464, 42,751 B, ffprobe-verified | **Pass** |
| Facebook (photo post) | `photo/?fbid=…` (candidate) | ❌ page refused (HTTP 400) for signed-out datacenter IP | – | **Gated by platform** — mapped to `LOGIN_REQUIRED`, shown honestly |
| Instagram | `reel/CqLMk7oJ4mZ` (candidate) | ❌ Meta returned **HTTP 429** | – | **Blocked by platform** — mapped to `RATE_LIMITED`, shown honestly |
| Pinterest | `pin/10825381462809760` (candidate) | ❌ Pin JSON 404 | – | **Not found** — mapped to `CONTENT_UNAVAILABLE`, shown honestly |
| Invalid / unsafe | `file:`, `javascript:`, `127.0.0.1`, `169.254.169.254`, lookalike hosts, channel pages | ✅ rejected with specific codes | – | **Pass** |

Delivery, cleanup and recovery checks in the same run: 29/30 automated checks passed, including
Range (206/416), DELETE cleanup, maintenance authorization, crash-recovery requeue, expiry redaction,
rate-limit 429 + `Retry-After`, and no orphan directories. The one non-passing check is `HEAD`:
Next omits `Content-Length` on bodyless responses (the header set is otherwise correct, and
`Range: bytes=0-0` returns the total size in `Content-Range`).

## Performance measurements

Measured on the sandbox (4 vCPU, 3.8 GiB, no tuning):

| Metric | Value |
| --- | --- |
| `GET /api/capabilities` (cold, spawns Python) | 333 ms |
| `GET /api/capabilities` (warm, cached) | 5–8 ms |
| `POST /api/v1/extract` accept (queue insert) | 18–21 ms |
| Extraction of the reference YouTube video | 3.6 s |
| Merged `best` download of the 19 s clip | 4.8–7.2 s |
| Homepage HTML | 72 KB in 30 ms |
| First-load JS for `/` | 15 files, ~904 KB uncompressed (~280 KB after HTTP compression) |
| Total `.next/static` | 1.09 MB |
| Worker concurrency | 2 jobs/process |

Media work happens in the Python engine outside request handling, so UI latency is independent of
download size.

## PRODUCTION DEPLOYMENT GUIDE

**Google Cloud Run:** see the dedicated [docs/GOOGLE_CLOUD_RUN.md](docs/GOOGLE_CLOUD_RUN.md) — architecture
decision (single always-on instance), Cloud SQL, Secret Manager, migrations, probes, cost, rollback and
the exact `gcloud` commands. The short version:

```bash
gcloud run deploy medialift --source . --region us-central1 --allow-unauthenticated \
  --port 8080 --cpu 2 --memory 2Gi --concurrency 40 \
  --min-instances 1 --max-instances 1 --no-cpu-throttling --timeout 300 \
  --add-cloudsql-instances PROJECT:REGION:INSTANCE \
  --set-secrets DATABASE_URL=DATABASE_URL:latest,CLIENT_HASH_SALT=CLIENT_HASH_SALT:latest \
  --set-env-vars "NODE_ENV=production,HOSTNAME=0.0.0.0,MEDIA_STORAGE_DIR=/tmp/medialift/jobs,MEDIA_WORKER_CONCURRENCY=2,MEDIA_DB_POOL_MAX=5,MEDIA_JOB_TTL_SECONDS=900,MEDIA_MAX_FILESIZE_BYTES=524288000,TRUST_PROXY=1"
```

**Read this first:** the downloader needs long-running subprocesses (yt-dlp), native binaries
(FFmpeg/ffprobe), writable temporary storage and a background worker. Vercel and Netlify serverless
functions cannot run that workload, so they are supported **only as the UI host** in the split shape
below. Full reasoning and the platform comparison: [`docs/DEPLOYMENT_ARCHITECTURE.md`](docs/DEPLOYMENT_ARCHITECTURE.md).

### 1. Recommended: all-in-one container + managed PostgreSQL

One image contains the Next.js UI, the job API and the worker. Applies to Fly.io, Railway, Render,
any VPS, and any container platform.

```bash
# build and run locally against your own Postgres
docker build -t medialift .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL=postgresql://user:pass@host:5432/medialift \
  -e CLIENT_HASH_SALT="$(openssl rand -hex 32)" \
  -e MEDIA_MAINTENANCE_TOKEN="$(openssl rand -hex 32)" \
  -v medialift-data:/var/lib/media \
  medialift
```

Apply the schema once against the target database (from any machine with the repo and network access):

```bash
DATABASE_URL=postgresql://… npx drizzle-kit push --force
# or, for a brand-new database only:
psql "$DATABASE_URL" -f drizzle/0000_init.sql
```

**Fly.io**

```bash
fly launch --no-deploy --copy-config --name medialift          # uses fly.toml
fly postgres create --name medialift-db && fly postgres attach medialift-db
fly volumes create medialift_data --size 3 --region iad
fly secrets set CLIENT_HASH_SALT="$(openssl rand -hex 32)"
fly secrets set MEDIA_MAINTENANCE_TOKEN="$(openssl rand -hex 32)"
fly secrets set NEXT_PUBLIC_SITE_URL="https://medialift.fly.dev"
fly deploy
curl -s https://medialift.fly.dev/api/health
```

**Render** — push the repo, then *New → Blueprint* and select it; `render.yaml` provisions the Docker web
service, managed PostgreSQL and a 10 GB persistent media disk, generates the salts, and sets the health check.
The container runs `scripts/bootstrap-render-db.mjs` before Next.js to create the initial tables/indexes
idempotently, so no manual first-deploy SQL step is needed. Use a paid always-on web service for the
background worker. See [`render.yaml`](../blob/main/render.yaml) and the startup bootstrap files.

**Railway** — *New Project → Deploy from GitHub*; Railway detects the root `Dockerfile`. Add a
PostgreSQL plugin, set `DATABASE_URL` (reference the plugin's variable), `CLIENT_HASH_SALT`,
optionally `MEDIA_MAINTENANCE_TOKEN`, and attach a volume at `/var/lib/media`.

**VPS (Docker Compose)**

```bash
cp .env.example .env    # set POSTGRES_PASSWORD, CLIENT_HASH_SALT, MEDIA_MAINTENANCE_TOKEN
docker compose up -d --build
docker compose exec web npx drizzle-kit push --force   # or apply drizzle/0000_init.sql with psql
```

Put TLS in front (Caddy/nginx/Traefik), then set `TRUST_PROXY=1` so rate limiting sees real client
IPs.

### 2. Vercel / Netlify UI + container backend (split deployment)

The **same repository** serves both roles.

| Variable | Where | Value |
| --- | --- | --- |
| `NEXT_PUBLIC_API_BASE_URL` | UI host, **build-time** | `https://api.example.com` (no trailing slash) |
| `MEDIA_WORKER_DISABLED` | UI host | `1` |
| `MEDIA_CORS_ORIGINS` | backend | `https://app.example.com` (exact origins, comma separated) |
| `DATABASE_URL` | backend | Postgres connection string |
| Worker variables | backend | as in shape 1 |

```bash
# 1. backend (Fly/Railway/Render/VPS) from the same image
fly secrets set MEDIA_CORS_ORIGINS="https://app.example.com"
fly deploy

# 2. UI on Vercel: import the repository, framework preset "Next.js",
#    no build-command overrides, then set the environment variable BEFORE building:
#      NEXT_PUBLIC_API_BASE_URL = https://api.example.com
#      MEDIA_WORKER_DISABLED    = 1
#    (Netlify: same settings; it is a standard Next.js build.)
```

Notes: `NEXT_PUBLIC_*` is baked at build time, so changing the backend URL requires a redeploy. The
CSP `connect-src` follows the configured origin automatically. The in-app `/api/v1/*` routes on the
UI host stay dormant; the worker never starts there (`VERCEL=1` is detected). File downloads navigate
to the backend URL (`Content-Disposition: attachment`), so no CORS is needed for the download itself.

**Verified in this environment:** UI built with `NEXT_PUBLIC_API_BASE_URL` pointing at a second
instance, performing a real YouTube extraction → FFmpeg merge → download through the backend, with
CORS preflight `204`, unknown-origin preflight `403`, and `connect-src` containing the origin.

### 3. Domain, HTTPS, CORS

* Terminate TLS at the platform or a reverse proxy; never serve the API over plain HTTP.
* Set `NEXT_PUBLIC_SITE_URL` to the public origin so canonical URLs, `sitemap.xml` and Open Graph
  tags are correct.
* Set `TRUST_PROXY=1` **only** when a proxy you control forwards client IPs.
* CORS is exact-match on `MEDIA_CORS_ORIGINS`; unset means no CORS headers at all (same-origin only).

### 4. Configuration checklist before going live

```bash
npm run verify:config            # add --strict to fail on warnings
```

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | Managed Postgres; SSL params if the provider requires them |
| `CLIENT_HASH_SALT` | ✅ | 32+ random hex chars (`openssl rand -hex 32`) |
| `MEDIA_STORAGE_DIR` | ✅ in Docker | `/var/lib/media/jobs`; mount a volume there |
| `MEDIA_MAINTENANCE_TOKEN` | recommended | Enables the ops endpoint for an external scheduler |
| `NEXT_PUBLIC_SITE_URL` | recommended | Public origin for SEO metadata |
| `NEXT_PUBLIC_CONTACT_EMAIL` | recommended | Shown on the legal pages |
| `NEXT_PUBLIC_API_BASE_URL` | split only | Build-time on the UI host |
| `MEDIA_CORS_ORIGINS` | split only | Exact UI origin(s) on the backend |
| `TRUST_PROXY` | behind TLS proxy | Never on a directly exposed server |
| `MEDIA_MAX_*`, `MEDIA_JOB_TTL_SECONDS`, `MEDIA_RATE_LIMIT_*` | optional | Tune limits per host |

### 5. Monitoring and maintenance

* `GET /api/health` — liveness + database + engine presence (used by container/platform healthchecks).
* `GET /api/capabilities` — engine versions, extractor availability, impersonation, limits.
* `GET /api/v1/health/platforms` — 7-day per-platform success rates.
* `POST /api/internal/maintenance` with `X-Maintenance-Token` — crash recovery, expiry, cleanup,
  retention. Schedule it (cron) or rely on the in-process timer (every 60 s).
* Live probe for CI/cron: `python3 services/healthcheck.py --require --json-out health.jsonl`.
* Deployment self-check (health, error taxonomy, real extraction → download → ffprobe, Range,
  cancellation, maintenance): `python3 scripts/verify-deployment.py --base-url https://your-host`
  (add `--skip-real-media` on hosts that must not contact platforms; `--expect-cors-origin` for
  split deployments; `--maintenance-token` to exercise cleanup).

### 6. Updating dependencies and redeploying

```bash
npm outdated                                   # review before upgrading
# bump the pin, then:
bash scripts/bootstrap-runtime.sh              # re-syncs pinned Python deps
npm run check && npm run test:py && npm run build
python3 services/healthcheck.py --require      # live confirmation (contacts platforms)
docker build -t medialift .                    # or let the platform rebuild
```

Never upgrade yt-dlp blindly: pin, test, run the live probe, then deploy. Rollback = previous image
tag / previous commit; the schema is additive.

### 7. Cost sketch (2026 list prices, order of magnitude)

| Shape | Components | Monthly |
| --- | --- | --- |
| All-in-one | 1 shared-2GB container + smallest managed Postgres | ~$5–$15 (Fly/Railway/Render) |
| VPS | 2 vCPU / 2 GB + Postgres on the same box | ~$6–$12 |
| Split | static/SSR UI (free tier) + 1 container + Postgres | ~$5–$15 |
| Scalable | API + worker + Redis + Postgres | ~$20+ |

Temporary media is deleted on expiry, so storage stays small; egress is dominated by downloads.


## Troubleshooting

The full guide lives in [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) — build failures, npm
warnings, runtime errors, split-deployment CORS, database issues and Docker problems, each with the
real cause and the fix. The quick reference:

| Symptom | Fix |
| --- | --- |
| `Font file not found` on build | `node scripts/ensure-fonts.mjs` restores from the `.b64` backup; make sure `src/app/fonts/*` is committed |
| `Unknown env config "cache-dir"` | A stray `npm_config_cache_dir` env var or `.npmrc` key; the valid npm key is `cache` |
| `Ignored build scripts: esbuild` | Benign (platform binary is installed regardless); the project `.npmrc` sets `ignore-scripts=false` |
| `EXTRACTOR_UNAVAILABLE` | Run `bash scripts/bootstrap-runtime.sh`; check `/api/capabilities` |
| `DATABASE_URL is required` | Set it; `npm run verify:config` reports it |
| Jobs stay `queued` | No worker on that host (`MEDIA_WORKER_DISABLED`), or the instance is asleep |
| Browser CORS error (split deploy) | Add the exact UI origin to `MEDIA_CORS_ORIGINS` |
| CSP blocks the backend (split deploy) | Rebuild the UI with `NEXT_PUBLIC_API_BASE_URL` set |
| `relation "media_jobs" does not exist` | `npx drizzle-kit push --force` or `psql "$DATABASE_URL" -f drizzle/0000_init.sql` |
| YouTube lists few formats | No JS runtime on `PATH` (Node ≥ 22 / Deno ≥ 2.3) |
| `RATE_LIMITED` on Instagram | Meta throttles the egress IP; reported honestly, not bypassed |


## Updating the extractor

1. Bump the pin in `services/requirements-runtime.txt` (`yt-dlp[default]==<version>`, and
   `curl-cffi==<version>` if needed). The `[default]` extra pins the matching `yt-dlp-ejs`.
2. Run `bash scripts/bootstrap-runtime.sh` — it now always re-syncs the pinned requirement set, so an
   upgrade actually installs the new pins on an existing runtime.
3. Confirm the JS runtime still satisfies yt-dlp's documented minimum (`node` ≥ 22 or `deno` ≥ 2.3)
   and that Python is ≥ 3.11.
4. Run `python3 -m media_core.cli capabilities`, then the pytest suite, then
   `python3 services/healthcheck.py --require` and the opt-in browser test (`REAL_E2E=1 npx playwright test`).
5. Record results in the acceptance matrix above; only then rebuild containers
   (`docker compose build`) so the pinned version ships.

## Licences

This project: MIT (add your own LICENSE file before distribution).
Direct dependencies and their upstream licences:

* **yt-dlp** — Unlicense; **yt-dlp-ejs** — Unlicense with bundled MIT/ISC components.
* **curl-cffi** — MIT (bundles cffi, MIT).
* **FFmpeg** — LGPL/GPL depending on the build (the BtbN *gpl* static build is GPL); FFmpeg is
  executed as a separate binary, not linked.
* **Next.js, React, Drizzle ORM, Tailwind CSS, shadcn-style components, Radix UI, Lucide, Motion,
  sonner, next-themes, class-variance-authority, clsx, tailwind-merge** — MIT / Apache-2.0 / ISC as
  stated in each package.
* **Plus Jakarta Sans** (SIL OFL 1.1) and **Geist Mono** (SIL OFL 1.1) — self-hosted woff2 subsets in
  `public/fonts`.
* **FastAPI, Uvicorn, Celery, Redis-py, psycopg, pytest, Vitest, Playwright** — MIT / BSD / Apache-2.0.

Review upstream licences before commercial use; in particular confirm the FFmpeg build's licence
matches your distribution model.
