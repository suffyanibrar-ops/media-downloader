# Deployment architecture report

**Project:** MediaLift — premium media downloader (YouTube, Instagram, Pinterest)
**Audit date:** 2026-12-17
**Question answered here:** where can this application actually run, and what is the recommended hosting shape?

---

## 1. What the application is made of

| Layer | Technology | Runs where | Runtime requirements |
| --- | --- | --- | --- |
| UI | Next.js 16 App Router, React 19, Tailwind 4, Motion, Radix | Node.js **or** any static/SSR host | Node 22 |
| Job API | Next.js route handlers (`/api/v1/*`) | Same Node process as the UI | Node 22, PostgreSQL |
| Worker | In-process claim loop (`src/server/worker.ts`) spawning `python3 -m media_core.cli` | Same Node process | Python 3.11, yt-dlp + yt-dlp-ejs + curl-cffi, FFmpeg/ffprobe, Node ≥ 22 (JS runtime for yt-dlp-ejs) |
| Extraction engine | `services/media_core` (yt-dlp Python API) | Subprocess of the worker | Python 3.11+ |
| Media processing | FFmpeg / ffprobe binaries | Subprocess of the engine | Static FFmpeg build |
| Job store | PostgreSQL (`media_jobs`, `platform_health_events`) | Managed or container | PostgreSQL 15+ |
| Temporary media | Local filesystem (`MEDIA_STORAGE_DIR`) | Worker host | Writable disk, quota |
| Optional scalable path | FastAPI + Celery + Redis (`services/api`, `services/worker`) | Separate containers | Redis 7, Python 3.11 |

**Hard facts that constrain hosting**

1. Jobs require a **long-running process** (yt-dlp extraction 3–20 s, downloads 5 s–15 min).
2. The worker spawns **native binaries** (FFmpeg/ffprobe) and a **Python interpreter**.
3. Temporary media needs **writable disk** shared between download and file delivery.
4. The worker needs a **polling loop** that keeps running after the HTTP response is sent.
5. Progress requires **polling the job row** (`GET /api/v1/jobs/{id}/progress`) rather than a long-held connection, so no WebSocket support is required.

## 2. Hosting platform evaluation

| Platform | Can run the full product? | Why |
| --- | --- | --- |
| **Vercel** | ❌ for jobs · ✅ for the UI | Serverless functions have short execution limits, no FFmpeg/yt-dlp binaries, no persistent worker, read-only filesystem (only `/tmp`), no long-lived polling loop. Fine as the **frontend** in a split deployment. |
| **Netlify** | ❌ for jobs · ✅ for the UI | Same serverless constraints as Vercel (Netlify Functions also cap execution time and have no background workers). |
| **Google Cloud Run** | ✅ with `min-instances=1`, `max-instances=1`, `--no-cpu-throttling` | One always-on instance owns the poller and the temporary media. Full walkthrough: [`GOOGLE_CLOUD_RUN.md`](GOOGLE_CLOUD_RUN.md). Horizontal scaling needs object storage (see that guide §1). |
| **Fly.io** | ✅ recommended | Docker images, persistent volumes, always-on machines, no request timeout ceiling, region choice, cheap shared CPUs. |
| **Railway** | ✅ recommended | Dockerfile deploys, managed Postgres, simple env management, volume support. |
| **Render** | ✅ recommended | Docker web services + managed Postgres via `render.yaml`; free tier sleeps (stops the worker), paid tier is fine. |
| **VPS + Docker Compose** | ✅ recommended | Full control, works with the shipped `docker-compose.yml`. |
| **AWS/GCP/Azure container runtimes** | ✅ | Same container; needs a managed Postgres and a volume/object store decision. |
| **Static export** | ❌ | The UI is server-rendered and the job API is part of the same codebase. |

**Why not force the downloader into serverless:** the product's core action is a multi-second to
multi-minute subprocess job using two native toolchains and disk. Any serverless deployment of that
work either fails outright or degrades into a queue-with-no-worker. The honest architecture keeps
the UI and the job execution separate when a serverless host is used for the frontend.

## 3. Supported deployment shapes

### Shape A — All-in-one (recommended, fewest moving parts)

```
        ┌──────────────────────────────────────────────┐
        │  one container (root Dockerfile)             │
Browser │  Next.js UI + /api/v1/* + in-process worker  │ ◄──► PostgreSQL (managed)
───────►│  Python 3.11 · yt-dlp · FFmpeg · Node 22     │
        │  volume: /var/lib/media/jobs                 │
        └──────────────────────────────────────────────┘
```

* One service, one build, one runtime. No Redis, no CORS, no extra hop.
* Hosts: Fly.io (`fly.toml`), Render (`render.yaml`), Railway (Dockerfile auto-detect), any VPS
  (`docker compose up`), or any container platform.
* Scales vertically; horizontal scaling needs shared storage (not required for this product).

### Shape B — Split: serverless UI + container backend (Vercel/Netlify friendly)

```
   Vercel / Netlify                       Fly.io / Railway / Render / VPS
 ┌───────────────────────┐    CORS      ┌──────────────────────────────────┐
 │ Next.js UI (this repo)│ ───────────► │ same image, job API + worker     │ ◄──► PostgreSQL
 │ NEXT_PUBLIC_API_BASE_ │              │ MEDIA_CORS_ORIGINS=<ui origin>   │
 │ URL=https://api.…     │ ◄─────────── │                                  │
 └───────────────────────┘              └──────────────────────────────────┘
```

* The **same repository and Docker image** serve both roles.
* On the UI host: `NEXT_PUBLIC_API_BASE_URL` (build-time) points at the backend;
  `MEDIA_WORKER_DISABLED=1` stops any local worker; the in-app `/api/v1/*` routes stay dormant and
  the worker never starts on Vercel (`VERCEL=1` is detected automatically).
* On the backend host: `MEDIA_CORS_ORIGINS` lists the exact UI origin(s). The middleware answers
  preflights (`204`) and rejects unknown origins (`403`).
* The UI's CSP automatically adds the backend origin to `connect-src`.
* File downloads navigate to the backend URL; the `Content-Disposition` header makes it a download.

**Verified in this sandbox:** frontend on `:3100` built with `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3000`
performing a real YouTube extraction → format selection → FFmpeg merge → file download through the
remote backend, with CORS preflight `204`, unknown-origin preflight `403`, and `connect-src` containing
the backend origin. 17/17 browser tests passed against that shape.

### Shape C — Scalable (FastAPI + Celery + Redis)

`docker compose --profile scalable up`. Same `media_core` engine, queue in Redis, workers in their
own container. Useful if you need to scale downloads independently of the API. **Not covered by CI
and not executed in this sandbox** (no Docker/Redis available) — treat as reviewed-but-unverified.

## 4. Essential vs optional services

| Service | Essential? | Notes |
| --- | --- | --- |
| Container runtime (Fly/Railway/Render/VPS) | **Essential** | Runs UI + API + worker |
| PostgreSQL | **Essential** | Durable job queue and health telemetry; any managed Postgres works |
| Writable volume for `/var/lib/media` | Recommended | Without it, temporary media lives in the container and is lost on redeploy; expiry still works |
| Redis + Celery + FastAPI | Optional | Only for Shape C |
| Object storage (S3/R2) | Optional | Not needed: files are short-lived and streamed directly |
| Reverse proxy / TLS | Provided by host | Required for HTTPS and correct client IPs (`TRUST_PROXY=1`) |

## 5. Configuration that differs per shape

| Variable | Shape A | Shape B (UI host) | Shape B (backend) |
| --- | --- | --- | --- |
| `DATABASE_URL` | ✅ | not needed | ✅ |
| `NEXT_PUBLIC_API_BASE_URL` | – | ✅ backend origin (build-time) | – |
| `MEDIA_CORS_ORIGINS` | – | – | ✅ UI origin(s) |
| `MEDIA_WORKER_DISABLED` | `0` | `1` | `0` |
| `CLIENT_HASH_SALT` | ✅ | – | ✅ |
| `MEDIA_MAINTENANCE_TOKEN` | optional | – | optional |
| `TRUST_PROXY` | `1` behind TLS proxy | – | `1` behind TLS proxy |

Everything else (limits, TTL, retention, timeouts) is identical and documented in `.env.example`.

## 6. Deployment blockers found in the audit (all fixed)

| # | Blocker | Effect | Fix |
| --- | --- | --- | --- |
| 1 | Font `.woff2` files referenced from `public/fonts` never reached the deployment repo | Vercel/CI build failed: `Font file not found` | Fonts moved to `src/app/fonts`, committed **twice** (binary + base64 text backup); `prebuild` script restores the binary if missing, offline |
| 2 | API client hard-coded same-origin `/api/...` | A Vercel-hosted UI could never reach a remote backend | `src/lib/api-base.ts` + `NEXT_PUBLIC_API_BASE_URL` |
| 3 | No CORS handling | Cross-origin API calls blocked by the browser | `src/middleware.ts` with exact-origin allowlist, preflight, `Vary: Origin`, exposed headers |
| 4 | CSP `connect-src 'self'` | Even with CORS, the browser blocked the remote backend | CSP built from `NEXT_PUBLIC_API_BASE_URL` at build/config load |
| 5 | Worker started unconditionally | Serverless hosts would poll Postgres pointlessly | Skipped on `VERCEL=1` or split deployments |
| 6 | No production Dockerfile at the repo root | Fly/Railway/Render could not build the app | Root `Dockerfile` (multi-stage, non-root, pinned Python deps in `/opt/media/pydeps`, healthcheck, exec-form CMD) |
| 7 | Test tooling in `dependencies` | Production image installed Playwright/Vitest | Moved to `devDependencies`; runtime image uses `npm ci --omit=dev` |
| 8 | No `engines`/`.nvmrc` | Hosts could pick an unsupported Node | `engines.node >= 22`, `.nvmrc` = 22, `packageManager` pinned |
| 9 | Ambiguous npm configuration | Warnings about ignored install scripts | Project `.npmrc` with valid keys (`ignore-scripts=false`, `package-lock=true`) |
| 10 | No config validation | Misconfiguration surfaced as runtime 500s | `scripts/verify-env.mjs` (+ `npm run verify:config`) |
| 11 | No CI | Regressions shipped unchecked | `.github/workflows/ci.yml` (4 jobs) + `live-smoke.yml` |
