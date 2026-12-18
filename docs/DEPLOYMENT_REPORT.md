# Production deployment report — MediaLift

Date: 2026-12-17 · Auditor: engineering pass over the existing repository (no rebuild)
Environment used for verification: Debian 12 sandbox, 4 vCPU / 3.8 GiB, Node 22.23.4, Python 3.11.2,
PostgreSQL 15.19, no root, **no Docker daemon**, no Redis.

Status vocabulary: **PASS** (executed and observed) · **FAIL** · **BLOCKED** (blocked by an external
factor) · **NOT TESTED** (not executed in this environment).

---

## A. Original architecture (as found)

* Next.js 16 App Router UI + React 19 + Tailwind 4 + Radix primitives + Motion.
* Job API as Next.js route handlers (`/api/v1/extract`, `/jobs/{id}`, `/download`, `/progress`,
  `/file`, `/api/capabilities`, `/api/health`).
* Worker: in-process loop in the Next.js server claiming rows from PostgreSQL
  (`FOR UPDATE SKIP LOCKED`) and spawning `python3 -m media_core.cli`.
* Engine: `services/media_core` — yt-dlp 2026.12.12 + yt-dlp-ejs 0.9.0 + curl-cffi 0.13.0 driven by
  the Node 22 JS runtime, real FFmpeg/ffprobe binaries, per-job temp directories.
* Optional scalable path: FastAPI + Celery + Redis (never executed here).
* Deployment assets that existed: `docker/Dockerfile.web|api|worker`, `docker-compose.yml`.
* Every API call was hard-coded same-origin; no CORS; CSP restricted `connect-src` to `'self'`.

## B. Root cause of the Vercel build failure

Error: `Font file not found: Can't resolve '../../public/fonts/geist-mono-latin-var.woff2'`
(from `src/app/layout.tsx`).

Investigation result:

| Check | Finding |
| --- | --- |
| Files exist locally? | Yes — `public/fonts/*.woff2` (27,348 and 23,128 bytes) |
| Filenames match the import? | Yes, exact, lowercase |
| Path correct relative to `src/app/layout.tsx`? | Yes (`../../public/fonts/…`) |
| `.gitignore` excluding them? | No |
| Were they in the deployment repo? | **No** — the repository has no `.git` here and the files were generated in this workspace, so the Vercel checkout did not contain them |

**Cause:** the binary font assets never reached the deployment repository. `next/font/local` resolves
`src` at build time and fails hard when the file is absent, so the build aborted before compiling.

## C. All bugs and deployment blockers discovered

| # | Finding | Severity |
| --- | --- | --- |
| 1 | Fonts missing from the deployment repository → Vercel build failure | **Deployment blocker** |
| 2 | API client hard-coded same-origin `/api/...` → a Vercel/Netlify UI could never reach a remote backend | **Deployment blocker** for split hosting |
| 3 | No CORS handling anywhere | **Deployment blocker** for split hosting |
| 4 | CSP `connect-src 'self'` would block the remote backend even with CORS | **Deployment blocker** for split hosting |
| 5 | Worker started unconditionally → serverless hosts would poll Postgres pointlessly | Reliability |
| 6 | No root `Dockerfile`; manifests absent (Fly/Render/Railway could not build) | Deployment blocker |
| 7 | `vitest` and `@playwright/test` listed in `dependencies` → installed in production images | Image size / supply chain |
| 8 | No `engines.node`, no `.nvmrc`, no pinned `packageManager` | Reproducibility |
| 9 | No project `.npmrc` → a global `ignore-scripts=true` would skip esbuild's install script | Build warning |
| 10 | `package.json` still named `nextjs-postgresql-template` | Metadata |
| 11 | No configuration validation (bad `DATABASE_URL`, malformed API base, bad CORS origins surfaced as runtime 500s) | Operability |
| 12 | No CI, no live smoke workflow, no deployment self-check | Quality gate |
| 13 | A downloaded HTML/JSON error page (expired signed URL, HTTP 200) could be probed as "media" | Integrity |
| 14 | `verify` script absent; tests not wired to npm scripts | DX |

Previously fixed (Phase 2, re-verified here): `ImpersonateTarget` bug, process-group kill, poll-loop
dependency bug, output verification, crash-recovery requeue, retention, Range/HEAD delivery, token
scoping.

## D. All fixes implemented

1. **Fonts:** moved to `src/app/fonts/`, committed twice (binary `.woff2` + `.b64` text backup).
   `scripts/ensure-fonts.mjs` runs as `prebuild`, restores a missing binary offline, and otherwise
   fails with exact recovery instructions. `.woff2` files are byte-identical after restore.
2. **Split deployment:** `src/lib/api-base.ts` (`NEXT_PUBLIC_API_BASE_URL`, validated, same-origin
   fallback), API client + result panel routed through it, CSP generated from the configured origin,
   worker skipped on `VERCEL=1` or split mode, `src/middleware.ts` CORS allowlist with preflight,
   `Vary: Origin`, exposed download headers.
3. **Failure mapping:** 502/503 → `SERVICE_UNAVAILABLE`, 504 → `TIMEOUT`, 404 → `JOB_NOT_FOUND`,
   network rejection → `NETWORK_ERROR`, each with a user-facing message.
4. **Packaging:** root `Dockerfile` (multi-stage, non-root `node`, pinned Python deps in
   `/opt/media/pydeps`, `HEALTHCHECK`, exec-form `CMD`, writable `/var/lib/media`), compose updated
   to use it (`docker/Dockerfile.web` removed), `fly.toml`, `render.yaml`, `engines`, `.nvmrc`,
   `packageManager`, `.npmrc` (valid keys only), scripts
   `prebuild|test|test:py|test:e2e|verify:config|check`.
5. **Config validation:** `scripts/verify-env.mjs` (`--strict`, `--ci`).
6. **CI/CD:** `.github/workflows/ci.yml` (web, engine, e2e with Postgres, Docker build + image smoke)
   and `.github/workflows/live-smoke.yml` (manual/weekly live probe, artifact + job summary).
7. **Integrity:** HTML/JSON payload guard in the engine before probing (retryable failure).
8. **Ops:** `scripts/verify-deployment.py` — reusable deployment self-check; `bootstrap-runtime.sh
   --python-only` for CI.
9. **Docs:** `docs/DEPLOYMENT_ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`, README
   `PRODUCTION DEPLOYMENT GUIDE`, updated `.env.example`.

## E. Files created or modified

**Created**

```
Dockerfile
fly.toml
render.yaml
.npmrc
.nvmrc
src/app/fonts/plus-jakarta-sans-latin-var.woff2(.b64)
src/app/fonts/geist-mono-latin-var.woff2(.b64)
src/lib/api-base.ts
src/lib/__tests__/api-base.test.ts
src/middleware.ts
scripts/ensure-fonts.mjs
scripts/verify-env.mjs
scripts/test-python.sh
scripts/verify-deployment.py
services/tests/test_integrity.py
.github/workflows/ci.yml
.github/workflows/live-smoke.yml
docs/DEPLOYMENT_ARCHITECTURE.md
docs/TROUBLESHOOTING.md
docs/DEPLOYMENT_REPORT.md
```

**Modified**

```
src/app/layout.tsx          font paths -> ./fonts/*
src/lib/api-client.ts       API base, proxy/timeout/network error mapping
src/components/downloader.tsx  network error wording
src/components/result-panel.tsx file URL through the API base
next.config.ts              CSP connect-src from NEXT_PUBLIC_API_BASE_URL
src/instrumentation.ts      no worker on Vercel / split deployments
services/media_core/ffmpeg.py     looks_like_error_document()
services/media_core/extractors.py HTML/JSON payload guard
services/api/main.py        /api/capabilities parity for split deployments
scripts/bootstrap-runtime.sh --python-only flag
docker-compose.yml          web service uses the root Dockerfile
tests/e2e/ui-states.spec.ts deployment-agnostic assertions + 3 backend-failure tests
README.md, .env.example     deployment guide, variables, counts
```

**Removed:** `docker/Dockerfile.web` (superseded), `public/fonts/` (moved into the app tree).

## F. Dependencies changed and why

| Change | Reason |
| --- | --- |
| `vitest`, `@playwright/test` moved to `devDependencies` (same versions) | Test tooling no longer ships in production images (`npm ci --omit=dev`) |
| `packageManager: npm@10.9.9`, `engines.node >= 22` | Reproducible installs; hosts pick a supported Node |
| No runtime dependency added or upgraded | Nothing was needed; `curl-cffi==0.13.0` was already pinned in Phase 2 |

`package-lock.json` refreshed by npm for the dependency move. Lockfile remains authoritative (`npm ci`).

## G. Build results

| Check | Result | Evidence |
| --- | --- | --- |
| `npm run build` after deleting the font binaries | **PASS** | prebuild restored 2 fonts, build exit 0, 0 "Font file not found" |
| `npm run build` (clean) | **PASS** | exit 0, middleware compiled ("Proxy (Middleware)"), BUILD_ID written |
| `npm run build` with `NEXT_PUBLIC_API_BASE_URL` set (split) | **PASS** | built; API base inlined; CSP contains the origin |
| Docker image build | **NOT TESTED** | no Docker daemon in this sandbox; wired into CI (`docker` job) |

## H. Lint results

`npm run lint` → **PASS** (eslint 9 flat config, no findings).

## I. TypeScript results

`npx next typegen` → **PASS**; `npm exec tsc -- --noEmit --pretty false` → **PASS** (0 errors).

## J. Unit test results

`npx vitest run` → **PASS**, 5 files / 51 tests (was 46). New: `api-base.test.ts` (5 tests) covering
base resolution, rejection of non-http(s) values, path composition.

## K. Integration test results

| Suite | Result | Notes |
| --- | --- | --- |
| `npm run test:py` (pytest) | **PASS** 94 tests (was 78) | +16 in `test_integrity.py`: HTML/JSON payload detection, real media not flagged, download rejects an HTML "media" file and leaves no residue, binary payload passes the guard |
| `scripts/verify-env.mjs` | **PASS** | 0 errors/0 warnings with a complete config; reports missing salt / DB otherwise |
| `scripts/verify-deployment.py` (local production build) | **PASS** 26/26 | health, capabilities, platform health, 6 rejection cases, CORS default, real extraction, format list, auth, arbitrary selector, download, stream verification, delivery, HTML-page check, ffprobe validation, Range 206/416, HEAD, cancellation, maintenance auth + tick |

## L. End-to-end test results

| Shape | Result | Detail |
| --- | --- | --- |
| All-in-one (`:3000`) | **PASS** 17/17 | includes the live YouTube journey (submit → metadata → format → download → file) |
| Split (`:3100` UI → `:3000` API, CORS) | **PASS** 17/17 | same suite, with the UI calling the backend cross-origin |
| CORS preflight, allowed origin | **PASS** | `204`, `access-control-allow-origin: http://127.0.0.1:3100`, methods/headers/`Vary` |
| CORS preflight, unknown origin | **PASS** | `403`, no `ACAO` |
| Frontend CSP | **PASS** | `connect-src 'self' http://127.0.0.1:3000` |
| Backend-outage UX | **PASS** | `NETWORK_ERROR` on aborted fetch, `SERVICE_UNAVAILABLE` on a proxy 502 page, expired job returns to an idle form |

## M. Real extraction results per platform

| Platform | Test media | Extraction | Download | Result |
| --- | --- | --- | --- | --- |
| YouTube | `watch?v=jNQXAC9IVRw` | 7 formats in ~2–4 s | merged `best` → 475,990 B MP4, ffprobe: video+audio, 19.01 s | **PASS** |
| YouTube (short link) | `youtu.be/jNQXAC9IVRw` | normalized | `p18` completed (Phase 2 run) | **PASS** |
| Instagram | candidate reel | Meta answered HTTP 429 | – | **BLOCKED** (platform rate limit; reported as `RATE_LIMITED`) |
| Pinterest | candidate pin | Pin JSON 404 | – | **FAIL** (candidate removed; reported as `CONTENT_UNAVAILABLE`) |

Nothing is claimed for Instagram/Pinterest beyond the honest error path: their adapters are
implemented, the shared download path is exercised by YouTube, and `services/healthcheck.py` /
`live-smoke.yml` are the mechanism to close the gap with valid media.

## N. Download integrity verification

* Delivered bytes: 475,990 — identical to ffprobe's reported size.
* `ffprobe` on the delivered file: container `mov,mp4,m4a,3gp,3g2,mj2`, streams `video` + `audio`, duration 19.01 s.
* Magic bytes: `\x00\x00\x00 ftypisom` (MP4), not an HTML page.
* Engine-side checks: expected streams present, duration within 12 % of the source, HTML/JSON payload
  guard, size cap re-checked after processing.
* Phase 2 evidence still valid: `ffmpeg -frames:v 1` decode of a delivered file succeeded with empty stderr.

## O. Security issues addressed

| Issue | Fix |
| --- | --- |
| HTML/JSON error page could be accepted as media | Payload guard before probing; retryable `EXTRACTOR_FAILURE`; test asserts no residue |
| Split deployment had no CORS policy | Exact-origin allowlist; unknown origins get `403` and no `ACAO`; `Vary: Origin` |
| CSP would silently block the remote backend | `connect-src` derived from the configured origin |
| Query-string tokens | Still restricted to the file endpoint (`403` verified for `/progress`) |
| Config secrets | `verify-env.mjs` warns on missing/placeholder `CLIENT_HASH_SALT`; no secrets in logs or build output |
| SSRF | Re-verified live: `127.0.0.1`, `169.254.169.254`, `file:` → `BLOCKED_HOST` / `INVALID_URL` |
| Serverless worker leak | Worker cannot start on Vercel or in split mode |

## P. Hosting architecture selected and why

**Recommended: Shape A — one container (UI + API + worker) + managed PostgreSQL** on Fly.io,
Railway, Render or a VPS. Reasons: the workload needs subprocesses, native binaries, writable disk
and an always-on worker; Vercel/Netlify serverless cannot provide any of them; Shape A is one build,
one service, no CORS, no Redis.

**Supported alternative: Shape B — Vercel/Netlify UI + the same image as a backend service**
(`NEXT_PUBLIC_API_BASE_URL` + `MEDIA_CORS_ORIGINS`). Verified end-to-end in this sandbox.

Shape C (FastAPI + Celery + Redis) remains available and documented, but is unexecuted here.

## Q. Deployment configuration completed

`Dockerfile`, `docker-compose.yml` (all-in-one + optional scalable profile), `fly.toml`,
`render.yaml`, `.github/workflows/ci.yml`, `.github/workflows/live-smoke.yml`, `.env.example`,
`.npmrc`, `.nvmrc`, `scripts/verify-env.mjs`, `scripts/verify-deployment.py`,
`docs/DEPLOYMENT_ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`, README `PRODUCTION DEPLOYMENT GUIDE`.
`vercel.json` / `netlify.toml` are intentionally absent: both platforms auto-detect Next.js and need
only environment variables.

## R. Required environment variables

Essential: `DATABASE_URL`. Strongly recommended: `CLIENT_HASH_SALT`, `MEDIA_STORAGE_DIR` (Docker:
`/var/lib/media/jobs`), `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_CONTACT_EMAIL`. Split deployment only:
`NEXT_PUBLIC_API_BASE_URL` (UI, build-time) and `MEDIA_CORS_ORIGINS` (backend). Optional:
`MEDIA_MAINTENANCE_TOKEN`, `TRUST_PROXY`, all `MEDIA_MAX_*`, `MEDIA_JOB_TTL_SECONDS`,
`MEDIA_RATE_LIMIT_*`, `MEDIA_ROW_RETENTION_DAYS`, `MEDIA_HEALTH_RETENTION_DAYS`,
`MEDIA_EXTRA_HOSTS`, `MEDIA_JS_RUNTIME`. Full table in `.env.example`.

## S. Exact deployment steps

Are in the README → **PRODUCTION DEPLOYMENT GUIDE** (Fly.io, Render, Railway, VPS, Vercel/Netlify
split), including schema application (`npx drizzle-kit push --force` or
`psql "$DATABASE_URL" -f drizzle/0000_init.sql`), secrets, volumes and verification commands.

## T. Remaining limitations

1. Instagram and Pinterest live extraction remain unverified from this network (Meta 429; sampled
   Pin 404). Failure paths are verified; success paths are not.
2. Docker images and the Celery/Redis topology were never executed here (no Docker/Redis).
3. No real Vercel/Render/Fly/Railway deployment was performed — no accounts/credentials were
   available. All configuration is prepared and locally verified.
4. The `HEAD` file response omits `Content-Length` (Next.js strips it on bodyless responses);
   `Range: bytes=0-0` exposes the total via `Content-Range`.
5. `npm audit` reports advisories in transitive dev dependencies.
6. Rate limiting is per process (in-memory window), so it is not shared across replicas.
7. Cleanup timing is verified by invoking maintenance directly, not by waiting out the TTL.

## U. Remaining manual steps (need credentials/access I do not have)

1. Create the GitHub repository and push this tree (fonts included — `git ls-files src/app/fonts`
   must list 4 files).
2. Provision Postgres (Fly/Render/Railway/Neon/Supabase) and expose `DATABASE_URL` to the service.
3. Apply the schema once against the production database.
4. Set secrets: `CLIENT_HASH_SALT`, optionally `MEDIA_MAINTENANCE_TOKEN`, `NEXT_PUBLIC_SITE_URL`.
5. Attach a volume at `/var/lib/media` (or accept container-local temp storage).
6. For the Vercel/Netlify shape: deploy the backend first, then set
   `NEXT_PUBLIC_API_BASE_URL` (UI) and `MEDIA_CORS_ORIGINS` (backend) and rebuild the UI.
7. Point DNS at the host, confirm HTTPS, then set `TRUST_PROXY=1`.
8. Run `python3 scripts/verify-deployment.py --base-url https://your-host --maintenance-token …`
   and `services/healthcheck.py --require` against production.
9. Enable branch protection / required checks on the CI workflow.

## V. Final production readiness assessment

**Ready for production deployment (Shape A)** for YouTube with the documented limits, on the
evidence above: reproducible install, clean build, lint/types/tests green (94 pytest · 51 Vitest ·
17 Playwright), 26/26 deployment self-checks, real extraction and download with ffprobe validation,
documented security posture and recovery behaviour.

**Ready as a frontend host (Shape B)** for Vercel/Netlify when pointed at a running backend — the
split path was verified end-to-end, including the exact failure that broke the earlier Vercel build.

**Caveats that remain:** Instagram/Pinterest live extraction could not be confirmed from this
network; Docker/CI and the Celery topology were not executed here; no real cloud deployment was
performed. These are environment/credential limits, not known code defects — each has a prepared
command or workflow to close it, listed in section U.

---

## Addendum (2026-12-18): Vercel build failure #2 — `DATABASE_URL is required` at build time

**What was reported.** After the font fix, the Vercel build reached "Collecting page data" and
failed with:

```
Error: Failed to collect configuration for /api/capabilities
[cause]: Error: DATABASE_URL is required   at src/db/index.ts:7:9
```

**Root cause.** `src/db/index.ts` built the pool and threw at module import time. `next build`
imports every route module to collect page data; `/api/capabilities` imports `@/db`; Vercel has no
`.env` and does not expose runtime secrets to the build. Locally the build passed only because Next
loads the gitignored `.env` — reproduced exactly by moving `.env` aside.

**Fix.** Lazy database client (`src/db/index.ts`), `toAppError()` mapping missing/unreachable
database to `503 SERVICE_UNAVAILABLE` (typed `DatabaseNotConfiguredError`), worker refuses to poll
without a job store, `/api/health` reports `databaseConfigured`/`worker`/`serverless` truthfully,
`logError` classifies known failures, and the UI shows an explanatory `engine-notice` when no engine
is present (serverless wording vs self-hosted wording).

**Warnings from the same build log**

| Warning | Action |
| --- | --- |
| `engines >=22.0.0` auto-upgrade | pinned `22.x` |
| `middleware` file convention deprecated | renamed to `src/proxy.ts` exporting `proxy`; CORS re-verified |
| `install-scripts ... allowScripts` | pinned `allowScripts` entries for `esbuild@0.18.20`, `0.25.12`, `0.28.2` |
| `deprecated eslint@9.39.4` | kept: eslint 10 trialled (lint green, plugins verified) but peers inconsistent → reverted to the supported pair |
| `deprecated @esbuild-kit/*` | transitive to drizzle-kit; dev-only |
| `Unknown env config "cache-dir"` | build-environment variable, not from this repo |
| `[DEP0205] module.register()` | Next/Turbopack internals on Node 22 |

**Verification after the fix**

| Check | Result |
| --- | --- |
| `env -u DATABASE_URL npm run build` with no `.env` | **PASS** (exit 0) — the exact Vercel condition |
| Host with no `DATABASE_URL`: `/api/health` | **PASS** 500, `databaseConfigured:false`, `worker:false` |
| Host with no `DATABASE_URL`: `/api/v1/extract`, `/api/v1/jobs/{id}` | **PASS** 503 `SERVICE_UNAVAILABLE` (retryable), not 500 |
| Host with no `DATABASE_URL`: worker | **PASS** does not start; logs the reason |
| `eslint .` / `tsc --noEmit` / `next typegen` | **PASS** |
| Vitest | **PASS** 62 tests (+11 for `toAppError`) |
| pytest | **PASS** 94 tests |
| `scripts/verify-deployment.py` (DB + CORS + maintenance + real media) | **PASS** 27/27 |
| CORS through `src/proxy.ts` | **PASS** 204 for the configured origin, 403 for an unknown one |
| Playwright (`REAL_E2E=1`) | **PASS** 19 tests (+2 for the engine-notice states) |
| Real extraction/download after the refactor | **PASS** 475,990 B merged MP4, ffprobe video+audio, 19.01 s |
| Vercel deployment of the repaired commit | **NOT TESTED** — no Vercel credentials in this environment; every failing step reproduced and fixed locally |

**Remaining manual step.** Redeploy to Vercel. The build will pass. For the site to *download*
media, connect a backend (see README → Vercel checklist): set `NEXT_PUBLIC_API_BASE_URL` to the
Docker backend and `MEDIA_CORS_ORIGINS` on that backend — otherwise the page states plainly that
downloads are unavailable.

---

## Addendum (2026-12-18, later): Facebook + LinkedIn platforms

**Scope.** Added two platforms end to end: Python allowlist/normalization, adapters, a shared
Open Graph fallback extractor, direct media download, TypeScript validation, pages, nav, FAQ,
sitemap, capabilities, docs and tests.

**Verified real (through the running job API):**

| Platform | Media | Result |
| --- | --- | --- |
| Facebook | `reel/1943984979901727` | metadata + 5 formats; `v1280` → 17,123,757 B MP4 (720×1280, AV1+AAC), ffprobe verified |
| LinkedIn | `feed/update/urn:li:activity:7501466755261820928` | title/description/image; download → 42,751 B JPEG 800×464, ffprobe verified |
| Facebook (photo post) | `photo/?fbid=…` | page refused to signed-out datacenter IP → `LOGIN_REQUIRED` (honest) |
| YouTube | `watch?v=jNQXAC9IVRw` | bot challenge from this IP at the time of writing → `CONTENT_UNAVAILABLE` (honest); verified working earlier the same day |

**Tests.** pytest 140 (was 94: +19 Open Graph fixtures, +URL cases), Vitest 72 (was 62),
Playwright 20 passed + 1 opt-in skipped (was 19). Lint, typegen, tsc, build: clean.
`verify-deployment.py --skip-real-media`: 10/10 (the real-media path was blocked by the YouTube
challenge, not by code).

**Limitations (unchanged policy).** No cookies, accounts, sessions or sign-in bypass. Facebook
non-video pages and LinkedIn gated posts are refused with `LOGIN_REQUIRED`. `lnkd.in` short links
are rejected (session-gated redirect). Native-video LinkedIn posts use yt-dlp's extractor but were
not observed live in this session (no public native-video post URL was found).

---

## Addendum (2026-12-18, later): Google Cloud Run preparation

**Architecture chosen.** One always-on Cloud Run service (UI + job API + in-process worker) with
`--min-instances=1 --max-instances=1 --no-cpu-throttling`, Cloud SQL for PostgreSQL and temporary
media on the instance `/tmp`. Rationale and alternatives: `docs/GOOGLE_CLOUD_RUN.md` §1.

**Implemented**

| Change | Why |
| --- | --- |
| Graceful shutdown (`src/server/worker.ts`) | Cloud Run sends SIGTERM on scale-down/deploy. The worker stops claiming, kills engine/FFmpeg process groups and requeues in-flight jobs. An exit guard defers `process.exit` (Next's own SIGTERM handler exits immediately) until the requeue commits. |
| `GET /api/health/live` | Liveness must not depend on PostgreSQL, otherwise a brief DB outage fails the startup probe. `/api/health` remains readiness. Docker `HEALTHCHECK` now uses `/live`. |
| Stale-job default 1800 s → 300 s | Crash-only safety net; graceful path covers normal restarts. |
| `drizzle.config.ts` (env-driven) replaces `drizzle.config.json` | The old file hardcoded `postgresql://postgres:postgres@127.0.0.1:5432/app_db`, so migrations could not run against Cloud SQL. Now `DATABASE_URL` comes from the environment with an explicit error when missing; `npm run db:push/db:generate/db:check`. |
| `cloudbuild.yaml` | Docker build → Artifact Registry → Cloud Run with Cloud SQL attachment + Secret Manager. |
| `CMD ... -H 0.0.0.0` | Explicit bind for Cloud Run; `PORT` is read from the environment by `next start`. |
| `docs/GOOGLE_CLOUD_RUN.md` | Full deployment guide with Mac commands, cost, probes, rollback, troubleshooting. |
| `.env.example`, `.gitignore`, `.dockerignore` | Documented `MEDIA_SERVICES_DIR`, `MEDIA_DB_POOL_MAX`, Cloud Run preset; excluded secrets, archives, docs, tests and caches from image/archive. |
| Tests | `health-live.test.ts` (liveness never touches DB/never leaks config), Playwright "database unavailable" state (503 `SERVICE_UNAVAILABLE` rendered honestly). |

**Verification**

| Check | Status | Evidence |
| --- | --- | --- |
| Fonts from `.b64` only (ZIP condition) | **PASS** | binaries deleted → `npm run build` restored both (27,348 / 23,128 bytes) → build exit 0 |
| `next.config.ts` loads without the `typescript` package | **PASS** | `typescript` hidden → "Running next.config.ts" then only "no production build"; runtime image's `npm ci --omit=dev` is safe |
| `PORT=8080` honoured, binds all interfaces | **PASS** | `LISTEN *:8080`; `/api/health/live` 200, `/api/health` 200 |
| Liveness independent of the database | **PASS** | vitest `health-live.test.ts` with `DATABASE_URL` unset → 200 |
| SIGTERM requeues in-flight job | **PASS** | live: `extracting` → SIGTERM → `queued / worker_id NULL / stage Recovering after a worker stopped`; after restart re-claimed (`attempts=2`) → `ready` |
| Real download from the production instance | **PASS** | LinkedIn public post through `/api/v1/*` on :8080 → 42,751 B JPEG delivered, magic `FFD8FFE0` |
| `scripts/verify-deployment.py --skip-real-media` | **PASS** | 10/10 against :8080 |
| `npm run db:check` with `DATABASE_URL` | **PASS** | "Everything's fine" |
| `npm run db:check` without `DATABASE_URL`/`.env` | **PASS** | explicit "[drizzle] DATABASE_URL is not set…" message |
| pytest / Vitest / Playwright | **PASS** | 140 / 74 / 21 passed (1 opt-in live test skipped) |
| lint / typegen / tsc / build | **PASS** | clean |
| **Docker image build** | **BLOCKED** | no Docker daemon in this environment. Exact commands: `docs/GOOGLE_CLOUD_RUN.md` §10 (`docker build -t medialift:local .` …). CI job `docker` runs the same build + capability smoke test. |
| Cloud Run deployment | **NOT TESTED** | no Google Cloud credentials/project access here. |
| YouTube live extraction | **BLOCKED** | "Sign in to confirm you're not a bot" from this IP; reported as `CONTENT_UNAVAILABLE`. Extracted and downloaded successfully earlier the same day. |

**Manual steps that remain** are the numbered sections of `docs/GOOGLE_CLOUD_RUN.md` (create project,
enable APIs, Cloud SQL, secrets, `db:push`, deploy, verify).
