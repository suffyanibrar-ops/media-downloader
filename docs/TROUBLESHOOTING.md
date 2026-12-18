# Deployment troubleshooting guide

Common deployment failures for MediaLift, their real cause, and the fix. Items marked
**observed** happened during development of this repository; the rest are the failures this
architecture can produce.

---

## Build failures

### `DATABASE_URL is required` during `next build` (observed on Vercel)

**Symptom**

```
Error: Failed to collect configuration for /api/capabilities
[cause]: Error: DATABASE_URL is required   at src/db/index.ts
> Build error occurred: Failed to collect page data for /api/capabilities
```

**Cause.** The database module used to create its pool at import time and throw when `DATABASE_URL`
was absent. `next build` imports every route module to collect page data, so any route touching
`@/db` aborted the build. It never reproduced locally because Next loads the gitignored `.env`;
Vercel has no `.env` and does not inject runtime secrets into the build.

**Fix (already applied).** `src/db/index.ts` is lazy: importing it is side-effect free, the pool is
created on first query, and a missing URL raises `DatabaseNotConfiguredError` at request time,
which the API maps to `503 SERVICE_UNAVAILABLE`.

**Verify locally (reproduces the Vercel condition exactly):**

```bash
mv .env /tmp/env.backup && env -u DATABASE_URL npm run build; echo "rc=$?"; mv /tmp/env.backup .env
# rc=0 expected after the fix
```

If you still see it, some module is instantiating the pool at import time. Do not `new Pool(...)` or
`drizzle(...)` at module scope — use the exported `db`.

**Related messages you may see instead (all healthy):**

* `[media] local worker not started: DATABASE_URL is not configured on this deployment` — expected
  on a host without a job store (e.g. a frontend-only Vercel deployment).
* `GET /api/health` → 500 with `"databaseConfigured": false` — the job API is not usable until
  `DATABASE_URL` is set.
* `POST /api/v1/extract` → `503 SERVICE_UNAVAILABLE` — same cause, surfaced honestly.

### The Vercel build succeeds but the deployed site says downloads are unavailable

The page shows a notice (`data-testid="engine-notice"`) explaining that this deployment has no media
engine. Vercel serverless cannot run yt-dlp/FFmpeg, so the downloader needs the container backend.
Either:

1. deploy the `Dockerfile` to Fly.io / Railway / Render / a VPS (recommended), or
2. keep Vercel for the UI and set `NEXT_PUBLIC_API_BASE_URL` to that backend origin,
   `MEDIA_WORKER_DISABLED=1`, and add the Vercel origin to the backend's `MEDIA_CORS_ORIGINS`.

### npm install warnings you can ignore (and one you cannot) on Vercel

| Warning | Status |
| --- | --- |
| `Unknown env config "cache-dir"` | Comes from the build environment, not this repo. `cache-dir` is not an npm setting; the valid key is `cache`. Nothing to fix in the project. |
| `deprecated @esbuild-kit/esm-loader` / `@esbuild-kit/core-utils` | Transitive to `drizzle-kit` (latest 0.31.11 still ships them). Dev-only. |
| `deprecated eslint@9.39.4` | `eslint-config-next@16.4.6` ships plugins whose peer ranges stop at `^9`. ESLint 10 was tried: lint passed and all 7 plugins reported correctly, but `npm ci` then flagged inconsistent peers, so the supported pair is kept. Upgrade eslint together with `eslint-config-next`. |
| `[DEP0205] module.register() is deprecated` | Emitted by Next/Turbopack internals on Node 22. No project-side action. |
| `install-scripts ... not yet covered by allowScripts` | Fixed: `package.json` now carries pinned `allowScripts` entries for the three reviewed esbuild versions. If a new esbuild version appears, review and add it (`npm install-scripts ls`). |

### `The "middleware" file convention is deprecated` warning

Next.js 16 renamed the convention: use `src/proxy.ts` and export a function named `proxy` (or a
default export). Already migrated here. If you add middleware-like logic, put it in `src/proxy.ts`;
the matcher syntax is unchanged. Verify with a preflight:

```bash
curl -i -X OPTIONS http://localhost:3000/api/v1/extract \
  -H "Origin: http://127.0.0.1:3100" -H "Access-Control-Request-Method: POST"
```

### `Font file not found: .../plus-jakarta-sans-latin-var.woff2` (observed on Vercel)

**Cause.** `next/font/local` resolves the font path relative to the file that calls it. The fonts
originally lived in `public/fonts/` and were generated locally, so the deployment repository did not
contain them. `public/` is also the folder people most often strip or replace.

**Fix (already applied).** Fonts now live in `src/app/fonts/` next to the layout, are committed
twice — the `.woff2` binary and a `.woff2.b64` text copy — and `npm run build` runs
`scripts/ensure-fonts.mjs` first, which restores a missing binary from the text copy offline. If
both copies are missing the build stops with exact recovery instructions.

**Verify.**

```bash
ls -la src/app/fonts            # .woff2 and .woff2.b64 for both families
node scripts/ensure-fonts.mjs   # prints "[fonts] ready"
```

**If you still see it:** confirm `src/app/fonts/*.woff2` is not caught by `.gitignore` or a global
gitignore (`git check-ignore -v src/app/fonts/*.woff2`), and that the files were actually committed
(`git ls-files src/app/fonts`).

### `DATABASE_URL is required`

`src/db/index.ts` throws when `DATABASE_URL` is missing. Set it in the hosting provider, or in
`.env` for local development. CI sets a syntactically valid placeholder because the build never
connects.

### `Unknown env config "cache-dir"` (npm warning)

**Cause.** Something exports an npm configuration key that does not exist. The valid npm key is
`cache`; `cache-dir` is not an npm setting (it is a pnpm/yarn-adjacent spelling). npm ≥ 11 prints
this warning for unknown `npm_config_*` environment variables or unknown `.npmrc` keys.

**Find it.**

```bash
env | grep -i npm_config        # e.g. npm_config_cache_dir=...
npm config ls -l | grep -i cache
```

**Fix.** Remove the offending variable/key, or rename it: `NPM_CONFIG_CACHE=/tmp/.npm` (or
`cache=/tmp/.npm` in `~/.npmrc`). This repository's `.npmrc` only contains valid keys, so the
warning never originates here.

### `Ignored build scripts: esbuild` (observed when a global `ignore-scripts=true` is set)

**Cause.** npm skipped lifecycle scripts, so esbuild's `postinstall` did not run.

**Does it break the build?** No. esbuild ships its binary in the platform package
(`@esbuild/linux-x64`), which is installed regardless; esbuild resolves that binary at runtime.
Verified in this repo: `node -e "require('esbuild').transformSync('const x=1')"` works even with
scripts skipped. Vitest/Vite builds are unaffected.

**Fix.** The project `.npmrc` now sets `ignore-scripts=false`, which overrides user/global config.
If you still see it, run `npm rebuild esbuild` once (do not blanket-approve every dependency:
esbuild is the only package here that uses an install script).

### Build runs out of memory / times out on a small host

`next build` peaks around 1 GB. Use a host with ≥ 2 GB, or build the Docker image in CI and push it.

---

## Runtime failures

### `/api/health` returns `{"ok":false,"database":false}`

Postgres is unreachable from the app. Check `DATABASE_URL`, the database's health, and for managed
providers whether the app's IP is allowed (Fly: `fly postgres attach`; Render: the blueprint injects
the connection string).

### `/api/health` is fine but `engine` is `false`, jobs fail with `EXTRACTOR_UNAVAILABLE`

The Python engine is not present where the server looks for it. Locally run
`bash scripts/bootstrap-runtime.sh`. In Docker, the image installs deps to `/opt/media/pydeps`;
make sure `MEDIA_PYDEPS_DIR=/opt/media/pydeps` and `MEDIA_SERVICES_DIR=/app/services` are set (the
image sets them).

### Jobs stay in `queued` forever

The worker is not running. Causes: `MEDIA_WORKER_DISABLED=1` on the host that owns the queue, the
platform sleeps/suspends the instance (Render free tier, Fly with `auto_stop_machines`), or the
server crashed. Logs show `[media] local worker local-<pid>-<id> started`. Set
`MEDIA_WORKER_CONCURRENCY` ≥ 1, keep the machine running, and check the process log.

### YouTube lists very few formats or warns about JS challenges

No supported JavaScript runtime. Install Node ≥ 22 (or Deno ≥ 2.3) so it is on the server's `PATH`;
`GET /api/capabilities` shows `"jsRuntime": "node"`. The Docker image includes Node 22.

### Instagram jobs return `RATE_LIMITED`

Meta is throttling the server's egress IP. This was observed from the sandbox used to build the
project. It is reported honestly, not bypassed. Mitigations: different egress IP, lower job rate, or
wait. `curl_cffi` must be installed for the impersonation path (`capabilities.impersonation`).

### `FFMPEG_FAILURE`

FFmpeg/ffprobe missing, or the stream pair cannot be muxed. The engine already falls back to
Matroska for exotic codec pairs. Check `MEDIA_FFMPEG_PATH`, or that the image installed `ffmpeg`.

### `STORAGE_LIMIT` / `FILE_TOO_LARGE`

The volume holding `MEDIA_STORAGE_DIR` is below the required free space, or the result exceeds
`MEDIA_MAX_FILESIZE_BYTES`. Add a volume, prune old jobs (`POST /api/internal/maintenance`), or
lower the cap.

### Jobs recover to `failed` with `TIMEOUT` after a deploy

Expected behaviour: the instance died mid-job. Crash recovery requeues an abandoned job while it
still has `MEDIA_MAX_ATTEMPTS`; once exhausted the job fails honestly. Jobs are not silently retried
forever.

---

## Split-deployment (Vercel UI + Docker backend) issues

### Browser console: `blocked by CORS policy`

* Backend must list the exact UI origin in `MEDIA_CORS_ORIGINS` (`https://app.example.com`, no
  trailing slash, scheme included).
* Check the preflight by hand:

  ```bash
  curl -i -X OPTIONS https://api.example.com/api/v1/extract \
    -H "Origin: https://app.example.com" \
    -H "Access-Control-Request-Method: POST" \
    -H "Access-Control-Request-Headers: content-type,x-job-token"
  ```

  Expect `204` plus `access-control-allow-origin`.

### `Refused to connect ... because it violates the Content Security Policy`

`NEXT_PUBLIC_API_BASE_URL` was not set when the UI was **built** (it is inlined into the bundle and
into the CSP). Set it in the build environment and redeploy.

### UI shows "We could not reach the download service"

The backend is unreachable from the browser: wrong URL, backend asleep, or TLS problem. Confirm
`curl https://api.example.com/api/health` from your machine, then check `NEXT_PUBLIC_API_BASE_URL`
(no trailing slash needed, `https://` required).

### The UI host also tries to run jobs

Set `MEDIA_WORKER_DISABLED=1` on the UI host. On Vercel this is automatic (`VERCEL=1` is detected),
but an explicit flag keeps other hosts honest. Check `/api/capabilities` → `worker.enabled`.

---

## Database issues

### `relation "media_jobs" does not exist`

The schema was never applied. Either

```bash
npx drizzle-kit push --force          # from a machine with DATABASE_URL pointing at the database
# or, for a brand-new database only:
psql "$DATABASE_URL" -f drizzle/0000_init.sql
```

### `column ... does not exist` after upgrading

Apply the schema again (`npx drizzle-kit push --force`); the project's migrations live in
`drizzle/`. Never edit production tables by hand.

---

## Docker issues

### Container exits immediately

Check `docker logs <container>`. Usual cause: `DATABASE_URL` missing (the app throws at first DB
access).

### Healthcheck fails but the app works in a browser

The image's healthcheck hits `http://127.0.0.1:${PORT}/api/health`, which returns **500** when
Postgres is unreachable. Fix the database link first.

### Files disappear after a redeploy

Temporary media is stored in the container unless a volume is mounted at `/var/lib/media`. Mount a
volume (Fly `[[mounts]]`, compose `media-storage:/var/lib/media`, Render disk). Job rows survive in
Postgres regardless; expired jobs are cleaned either way.

### `permission denied` writing to `/var/lib/media/jobs`

The image runs as the non-root `node` user (uid 1000). If you bind-mount a host directory, make it
writable by that uid: `chown -R 1000:1000 ./media`.

---

## Local development issues

### `next: not found` / install fails

Use Node 22 (`nvm use` reads `.nvmrc`) and `npm ci` (lockfile is authoritative). If the lockfile and
`package.json` disagree, run `npm install` once and commit the updated lockfile.

### Playwright: `libnspr4.so: cannot open shared object file` or `Executable doesn't exist`

Browser system libraries are missing, or the browser cache was cleared. Run
`npx playwright install --with-deps chromium` (needs root for the `--with-deps` part).

### Playwright tests fail only in the "keyboard" spec

That spec creates a real job, which requires the Python engine to be importable. In CI we run
`bash scripts/bootstrap-runtime.sh --python-only` first. Locally, run the full bootstrap.

---

## Getting more information

* Server logs: `[media]` lines include a correlation ID, job id, error code and sanitized detail.
  Stack traces never reach the browser.
* Job diagnostics: `SELECT status, error_code, error_message, error_detail FROM media_jobs WHERE id = '…';`
* Engine state: `GET /api/capabilities`, `GET /api/v1/health/platforms`.
* Live probe: `PYTHONPATH=services python3 services/healthcheck.py` (contacts platforms).
* Cleanup/recovery on demand: `POST /api/internal/maintenance` with `X-Maintenance-Token`
  (requires `MEDIA_MAINTENANCE_TOKEN`).
