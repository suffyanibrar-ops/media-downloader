# Google Cloud Run deployment guide

Everything below was written against the code in this repository. Where a value comes from the
application (ports, health paths, environment variables), it matches what the app actually reads.

> **Honest status:** the image build and the Cloud Run deploy were **not executed** in the environment
> where this was prepared (no Docker daemon, no Google Cloud project access). What *was* verified:
> the production build, all test suites, the production server, the graceful-shutdown requeue and the
> deployment self-check. Commands that must be run on your machine or in your project are marked
> **run locally**. Section 10 lists a local Docker verification you should run before the first deploy.

---

## 1. Architecture decision (read this first)

MediaLift is **not a stateless request/response app**. One job means: a queued row in PostgreSQL, a
worker that polls it, a Python process that runs yt-dlp, an FFmpeg subprocess, a file on the
instance filesystem, and a later `GET /api/v1/jobs/{id}/file` streaming that file back.

That has three consequences on Cloud Run:

| Cloud Run behaviour | Consequence for the current design |
| --- | --- |
| CPU is throttled outside requests unless "CPU always allocated" is set | The polling worker would only run while a request is in flight → jobs stall |
| Instances scale to zero and are replaced on every deploy | A worker thread dies with its instance |
| The container filesystem is **in-memory and per-instance** | A file written by instance A cannot be downloaded from instance B |

**Chosen architecture — one Cloud Run service, one instance, always on:**

```
Browser ──► Cloud Run service "medialift" (min-instances=1, max-instances=1,
            --no-cpu-throttling, 2 vCPU / 2 GiB)
              ├─ Next.js UI + /api/v1/* job API
              ├─ in-process worker (polls PostgreSQL, owns the queue)
              ├─ Python 3.11 media_core (yt-dlp 2026.12.12 + yt-dlp-ejs + curl-cffi)
              ├─ FFmpeg / ffprobe (real binaries)
              └─ temporary media in /tmp/medialift/jobs (memory-backed)
                        │
                        └──► Cloud SQL for PostgreSQL (jobs, health telemetry)
```

* `--min-instances=1` keeps the worker alive and makes the temp file owner stable.
* `--max-instances=1` is **required**: two instances would mean two file stores.
* `--no-cpu-throttling` gives the container CPU between requests so jobs progress.
* `--concurrency=40` is fine: the API returns immediately (jobs are asynchronous).
* `--memory=2Gi` holds Node + Python + FFmpeg + temporary media; `/tmp` writes count against it, so
  `MEDIA_MAX_FILESIZE_BYTES` is lowered to 500 MB in `cloudbuild.yaml`.

**Alternatives considered and why they were not chosen as the default**

| Option | Verdict |
| --- | --- |
| A. All-in-one, single instance (chosen) | Simplest thing that actually works. No extra services, no code redesign. Limits: no horizontal scaling; a restart interrupts in-flight jobs (they are returned to the queue and retried on the next start). |
| B. Cloud Run service + separate Cloud Run worker service | Still two filesystems: the worker writes, the web service cannot serve. Needs object storage first (D). |
| C. Cloud Run API + Cloud Run Jobs per download | Job reads/writes its own container; the result must go to object storage to be downloadable. Same prerequisite. |
| D. Service + worker + Cloud Storage + signed URLs | The correct design for horizontal scale, but it is a real change to the storage layer (not implemented here; the app streams from a local directory). |
| E. A persistent container host (Fly.io / Railway / Render / VPS with `docker compose`) | No `min-instances=1` cost and persistent disks; the shipped `Dockerfile` and `docker-compose.yml` work unchanged. Listed in the README. |

If you need more than one instance later, the path is D: move media to a GCS bucket, serve via
short-lived signed URLs, then raise `--max-instances`.

## 2. Prerequisites (Mac)

```bash
# Homebrew + Google Cloud CLI
brew install --cask google-cloud-sdk
# optional but useful: psql client and the Cloud SQL Auth Proxy
brew install libpq cloud-sql-proxy
echo 'export PATH="/opt/homebrew/opt/libpq/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc

gcloud version
docker --version     # optional: only for local image verification
```

You also need Node 22 (`nvm use` reads `.nvmrc`) if you want to run the migration from your Mac.

## 3. Project, billing and APIs

```bash
export PROJECT_ID="your-project-id"
export REGION="us-central1"
export SERVICE="medialift"
export SQL_INSTANCE="medialift-db"

gcloud auth login
gcloud projects create "$PROJECT_ID" --name="MediaLift"   # skip if it already exists
gcloud config set project "$PROJECT_ID"
# Billing must be enabled for Cloud Run, Cloud SQL and Artifact Registry:
gcloud beta billing accounts list
gcloud beta billing projects link "$PROJECT_ID" --billing-account=YOUR_BILLING_ACCOUNT_ID

gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  sqladmin.googleapis.com
```

## 4. Upload the source to GitHub (you do this manually)

1. Extract `medialift-production-source.zip` → one folder, `medialift/`.
2. Its root contains `package.json`, `Dockerfile`, `package-lock.json`, `src/`, `services/`, `drizzle/`.
3. On GitHub: **New repository** → name it `medialift` → **Create**.
4. On the empty repository page: **uploading an existing file** → drag the **contents** of the
   extracted `medialift/` folder (not the folder itself) → commit.
   If you prefer the CLI:

   ```bash
   cd /path/to/medialift
   git init && git add . && git commit -m "MediaLift"
   git branch -M main
   git remote add origin git@github.com:YOUR_GITHUB_USER/medialift.git
   git push -u origin main
   ```

`.gitignore` already excludes `node_modules/`, `.next/`, `.runtime/`, `.env*`, test artifacts and
`*.zip`. The font binaries **and** their `.b64` backups are part of the archive, and `.dockerignore`
keeps neither out of the image.

## 5. Database: Cloud SQL for PostgreSQL

```bash
gcloud sql instances create "$SQL_INSTANCE" \
  --database-version=POSTGRES_16 \
  --edition=ENTERPRISE \
  --tier=db-f1-micro \
  --region="$REGION" \
  --storage-type=SSD --storage-size=10GB \
  --backup-start-time=03:00

gcloud sql databases create medialift --instance="$SQL_INSTANCE"

# Application user + strong password
DB_PASSWORD="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
gcloud sql users create medialift --instance="$SQL_INSTANCE" --password="$DB_PASSWORD"

export CONNECTION_NAME="$(gcloud sql instances describe "$SQL_INSTANCE" --format='value(connectionName)')"
echo "Cloud SQL connection name: $CONNECTION_NAME"   # PROJECT:REGION:INSTANCE
```

`db-f1-micro` is shared-core and fine for a personal deployment; use `db-custom-1-1024` or larger
for steady traffic. Cloud SQL connections from Cloud Run go over the built-in Unix socket
(`/cloudsql/$CONNECTION_NAME`), so no proxy is needed at runtime.

## 6. Secrets

`DATABASE_URL` is stored with the Unix-socket host, which is what Cloud Run mounts:

```bash
printf 'postgresql://medialift:%s@/medialift?host=/cloudsql/%s' "$DB_PASSWORD" "$CONNECTION_NAME" \
  | gcloud secrets create DATABASE_URL --data-file=-
# or, for a later rotation:
# printf '…' | gcloud secrets versions add DATABASE_URL --data-file=-

openssl rand -hex 32 | tr -d '\n' | gcloud secrets create CLIENT_HASH_SALT --data-file=-
# optional: enables POST /api/internal/maintenance for a scheduler
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create MEDIA_MAINTENANCE_TOKEN --data-file=-
```

Grant the Cloud Run runtime service account access (default compute service account is used unless
you set `--service-account`):

```bash
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
for SECRET in DATABASE_URL CLIENT_HASH_SALT; do
  gcloud secrets add-iam-policy-binding "$SECRET" \
    --member="serviceAccount:${RUNTIME_SA}" --role="roles/secretmanager.secretAccessor"
done
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${RUNTIME_SA}" --role="roles/cloudsql.client"
```

`CLIENT_HASH_SALT` salts the IP hash used for rate limiting — never commit it. Nothing sensitive is
exposed through `/api/capabilities` or `/api/health` (they report versions, limits and booleans).

## 7. Apply the database schema (once, and after schema changes)

The runtime image does not ship `drizzle-kit`; migrations run from your Mac through the Cloud SQL
Auth Proxy. This is deliberate: schema changes are an explicit operator action, never something that
happens on a request.

```bash
# Terminal A — proxy on local port 5432
cloud-sql-proxy "$CONNECTION_NAME" --port 5432

# Terminal B — from the repository root
npm ci
export DATABASE_URL="postgresql://medialift:${DB_PASSWORD}@127.0.0.1:5432/medialift"
npx drizzle-kit check                 # validates the schema + drizzle/ snapshot
npm run db:push                       # creates/updates media_jobs + platform_health_events
psql "$DATABASE_URL" -c '\dt'         # expect: media_jobs, platform_health_events
```

`npm run db:push` is idempotent and additive; it does not drop existing rows. For a brand-new
database you can instead apply the generated SQL with `psql "$DATABASE_URL" -f drizzle/0000_init.sql`.
If you prefer IAM auth, use `--auto-iam-authn` on the proxy and `?sslmode=require` in your local URL.

## 8. Build and deploy

### Option A — one command (Cloud Run builds the root Dockerfile from source)

```bash
gcloud run deploy "$SERVICE" \
  --source . \
  --region "$REGION" \
  --platform managed \
  --allow-unauthenticated \
  --port 8080 \
  --cpu 2 --memory 2Gi \
  --concurrency 40 \
  --min-instances 1 --max-instances 1 \
  --no-cpu-throttling \
  --timeout 300 \
  --add-cloudsql-instances "$CONNECTION_NAME" \
  --set-secrets DATABASE_URL=DATABASE_URL:latest,CLIENT_HASH_SALT=CLIENT_HASH_SALT:latest \
  --set-env-vars "NODE_ENV=production,HOSTNAME=0.0.0.0,MEDIA_STORAGE_DIR=/tmp/medialift/jobs,MEDIA_WORKER_CONCURRENCY=2,MEDIA_DB_POOL_MAX=5,MEDIA_JOB_TTL_SECONDS=900,MEDIA_MAX_DURATION_SECONDS=3600,MEDIA_MAX_FILESIZE_BYTES=524288000,MEDIA_MAX_HEIGHT=2160,MEDIA_ROW_RETENTION_DAYS=7,TRUST_PROXY=1"
```

Because a `Dockerfile` exists at the repository root, `--source` builds that image; it does not fall
back to Buildpacks (which would not install FFmpeg, Python 3.11, yt-dlp or the JS runtime).

### Option B — Cloud Build pipeline (reproducible, image tagged per build)

```bash
gcloud artifacts repositories create medialift \
  --repository-format=docker --location="$REGION" --description="MediaLift images"

# Cloud Build's service account needs permission to deploy and to push images:
CB_SA="${PROJECT_NUMBER}@cloudbuild.gserviceaccount.com"
for ROLE in roles/run.admin roles/iam.serviceAccountUser roles/artifactregistry.writer; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${CB_SA}" --role="$ROLE"
done

gcloud builds submit --config cloudbuild.yaml \
  --substitutions="_SQL_INSTANCE=${CONNECTION_NAME},_REGION=${REGION}"
```

`cloudbuild.yaml` builds the root `Dockerfile`, pushes to Artifact Registry (tagged with the build id
and `latest`) and deploys with the flags above. Adjust `_CPU`, `_MEMORY`, `_MAX_FILESIZE_BYTES` there
if you change resources.

## 9. Verify the deployment

```bash
export URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
echo "$URL"

# 1. liveness (process only, never touches the database)
curl -fsS "$URL/api/health/live"
# → {"ok":true,"live":true,"uptimeSeconds":…}

# 2. readiness (database + media engine)
curl -fsS "$URL/api/health"
# → {"ok":true,"database":true,"databaseConfigured":true,"engine":true,"worker":true,…}

# 3. engine diagnostics (public, no secrets)
curl -fsS "$URL/api/capabilities" | python3 -m json.tool | head -30
# engineVersion 2026.12.12, ejsVersion 0.9.0, ffmpeg true, jsRuntime "node", impersonation true

# 4. deployment self-check (skips platforms: no external calls)
python3 scripts/verify-deployment.py --base-url "$URL" --skip-real-media

# 5. one real download through the API (YouTube public reference video)
python3 scripts/verify-deployment.py --base-url "$URL"
```

Logs while you test:

```bash
gcloud run services logs read "$SERVICE" --region "$REGION" --limit 80
# the worker logs "[media] local worker local-<pid>-<id> started (concurrency=2)" once
```

## 10. Local Docker verification (do this before the first cloud deploy)

Docker was not available in the environment where this repository was prepared, so **the image build
itself has not been executed**. Run it once locally:

```bash
docker build -t medialift:local .

docker run --rm -p 8080:8080 \
  -e PORT=8080 \
  -e DATABASE_URL="postgresql://postgres:postgres@host.docker.internal:5432/app_db" \
  -e CLIENT_HASH_SALT="$(openssl rand -hex 32)" \
  -e MEDIA_STORAGE_DIR=/tmp/medialift/jobs \
  medialift:local

curl -fsS http://localhost:8080/api/health/live
curl -fsS http://localhost:8080/api/health
```

Inside the image, confirm the engine is present:

```bash
docker run --rm --entrypoint sh medialift:local -c \
  'ffmpeg -version | head -1; python3 -c "import yt_dlp, yt_dlp_ejs; print(yt_dlp.version.__version__)"; node --version; ls /opt/media/pydeps | head'
```

Expected: FFmpeg banner, `2026.12.12`, `v22.x`, and `yt_dlp` in the dependency directory.

## 11. Domain, HTTPS and access

Cloud Run serves HTTPS on `*.run.app` automatically. For a custom domain:

```bash
gcloud beta run domain-mappings create --service "$SERVICE" --domain medialift.example.com --region "$REGION"
# then create the DNS records it prints (A/AAAA or CNAME as instructed)
```

Set `NEXT_PUBLIC_SITE_URL` to your final origin (canonical URLs, sitemap, Open Graph) and rename it
with `gcloud run services update "$SERVICE" --region "$REGION" --update-env-vars NEXT_PUBLIC_SITE_URL=https://medialift.example.com`.
`TRUST_PROXY=1` is correct on Cloud Run: the platform terminates TLS and forwards client IPs.

## 12. Redeploy, rollback, logs

```bash
# redeploy after a code change
gcloud run deploy "$SERVICE" --source . --region "$REGION"   # same flags as Option A
# or: gcloud builds submit --config cloudbuild.yaml --substitutions="_SQL_INSTANCE=${CONNECTION_NAME}"

# revisions
gcloud run revisions list --service "$SERVICE" --region "$REGION"
# roll traffic back to the previous revision
gcloud run services update-traffic "$SERVICE" --region "$REGION" \
  --to-revisions=$(gcloud run revisions list --service "$SERVICE" --region "$REGION" \
    --format='value(metadata.name)' --limit=2 | tail -1)=100

gcloud run services logs read "$SERVICE" --region "$REGION" --limit 200
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="medialift" AND severity>=WARNING' --limit 50
```

Every deploy creates a new revision → the old instance is stopped (the worker requeues in-flight jobs
on SIGTERM) and the new one starts, runs one cleanup tick and resumes processing.

## 13. Environment variables on Cloud Run

| Variable | Value on Cloud Run | Notes |
| --- | --- | --- |
| `DATABASE_URL` | **Secret Manager** | `postgresql://user:pass@/medialift?host=/cloudsql/PROJECT:REGION:INSTANCE` |
| `CLIENT_HASH_SALT` | **Secret Manager** | random, 32+ chars |
| `MEDIA_MAINTENANCE_TOKEN` | optional secret | enables `POST /api/internal/maintenance` |
| `PORT` | injected by Cloud Run (8080) | never hardcode it; `next start` reads it |
| `HOSTNAME` | `0.0.0.0` | the Dockerfile CMD also passes `-H 0.0.0.0` |
| `MEDIA_STORAGE_DIR` | `/tmp/medialift/jobs` | memory-backed; counts toward the memory limit |
| `MEDIA_PYDEPS_DIR` | `/opt/media/pydeps` (image default) | yt-dlp + yt-dlp-ejs + curl-cffi |
| `MEDIA_SERVICES_DIR` | `/app/services` (image default) | `media_core` package |
| `MEDIA_WORKER_CONCURRENCY` | `2` | parallel jobs in the single instance |
| `MEDIA_DB_POOL_MAX` | `5` | 1 instance × 5 connections |
| `MEDIA_JOB_TTL_SECONDS` | `900` | files + media metadata expire after 15 min |
| `MEDIA_MAX_DURATION_SECONDS` | `3600` | rejects longer media |
| `MEDIA_MAX_FILESIZE_BYTES` | `524288000` (500 MB) | keep below the memory limit |
| `MEDIA_MAX_HEIGHT` | `2160` | highest resolution offered |
| `MEDIA_ROW_RETENTION_DAYS` | `7` | cleans terminal job rows |
| `TRUST_PROXY` | `1` | Cloud Run is behind a trusted proxy |
| `NEXT_PUBLIC_SITE_URL` | your origin | canonical URLs / sitemap / OG |
| `NEXT_PUBLIC_API_BASE_URL` | **leave unset** | unset = same-origin (UI and API in one service) |
| `MEDIA_JS_RUNTIME` | `node` (image default) | required by yt-dlp-ejs for YouTube |

Not needed on Cloud Run: `MEDIA_CORS_ORIGINS` (same origin), `CELERY_*`/Redis (optional topology),
`MEDIA_FFMPEG_PATH`/`MEDIA_FFPROBE_PATH` (found on `PATH` in the image).

## 14. Resource limits and cost

Recommendations (single instance, always on):

| Setting | Small / personal | Busy |
| --- | --- | --- |
| CPU / memory | 2 vCPU / 2 GiB | 4 vCPU / 4–8 GiB |
| `--concurrency` | 40 | 80 |
| `MEDIA_WORKER_CONCURRENCY` | 2 | 2–3 (CPU-bound FFmpeg) |
| `MEDIA_MAX_FILESIZE_BYTES` | 500 MB | ≤ 1/3 of memory |
| `MEDIA_JOB_TTL_SECONDS` | 900 | 900–1800 |
| Cloud SQL tier | `db-f1-micro` | `db-custom-1-1024`+ |

`--min-instances=1` with `--no-cpu-throttling` means you pay for one always-on instance. At list
prices this is roughly **tens of dollars per month** for 1–2 vCPU (Cloud Run bills vCPU-seconds and
GiB-seconds while the instance is allocated; check the current pricing page and use the pricing
calculator before choosing). Ways to reduce it: `1 vCPU / 1 GiB`, a smaller
`MEDIA_WORKER_CONCURRENCY`, or run `docker compose` on a ~$5–12/month VM/Fly machine instead (see
the README) — with the trade-off of managing the host yourself.

Do **not** set `--min-instances=0` for this design: with no instance alive nothing polls the queue,
and with CPU throttling a job stops progressing between requests. If you want scale-to-zero, the
architecture needs the object-storage redesign (option D).

Abuse and cost guards already in the code: per-client extraction window (`MEDIA_RATE_LIMIT_MAX`),
hourly and active job caps, global queue backpressure (`MEDIA_MAX_ACTIVE_JOBS`), body size cap,
duration/size limits, job expiry, row retention, and a bounded temporary directory cleaned on
expiry/cancel/failure.

## 15. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Revision fails to start, logs show `DATABASE_URL is required` | Secret not attached: check `--set-secrets` and that the runtime service account has `secretAccessor` on `DATABASE_URL`. |
| `/api/health/live` is 200 but `/api/health` is 500 with `"databaseConfigured": false` | Same as above — the process is fine, the secret is missing. |
| `/api/health` → `"database": false` | Wrong `DATABASE_URL` host. On Cloud Run it must use `?host=/cloudsql/PROJECT:REGION:INSTANCE` **and** `--add-cloudsql-instances`. Also check `roles/cloudsql.client`. Use the Cloud SQL Auth Proxy locally to confirm the credentials. |
| `/api/v1/extract` returns `503 SERVICE_UNAVAILABLE` | Database unreachable or missing `DATABASE_URL`; details in the Cloud Run logs with the correlation id. |
| Jobs stay `queued` | The worker is not running. Confirm `MEDIA_WORKER_DISABLED` is not `1`, `--no-cpu-throttling` is set and `--min-instances=1`. Logs contain `[media] local worker … started`. |
| `/api/health` → `"engine": false`, jobs fail `EXTRACTOR_UNAVAILABLE` | The image was built from something other than the root `Dockerfile` (Buildpacks). Rebuild with Option A/B. Check `docker run --entrypoint sh …` (section 10). |
| `FFMPEG_FAILURE` | FFmpeg missing from the image or the stream pair is not muxable; the engine already retries into Matroska. Check `ffmpeg -version` inside the image. |
| YouTube lists few formats / warns about JS challenges | Node must be on `PATH` for yt-dlp-ejs (it is, in this image); `/api/capabilities` shows `"jsRuntime": "node"`. |
| Downloads fail with `JOB_EXPIRED` right after a deploy | The old instance owned the file; new instances cannot see it. Expected in this single-instance design — re-run the extraction. |
| Two revisions serving at once during rollout | Keep `--max-instances=1`; the old revision stops accepting new work once traffic shifts. |
| `relation "media_jobs" does not exist` | Schema not applied — see section 7. |
| Image build fails on `npm ci` | `package-lock.json` out of sync with `package.json`; run `npm install` locally and commit the lockfile. |
| Image build fails with “Font file not found” | The font binaries and `.b64` backups must both be committed (`src/app/fonts/`); `npm run build` restores the binaries from the backups. |
| Cloud Build permission errors | Give the Cloud Build service account `roles/run.admin`, `roles/iam.serviceAccountUser`, `roles/artifactregistry.writer` (section 8, Option B). |
| `--source` deploy uses the wrong builder | A root `Dockerfile` must be present in the uploaded tree; confirm it is at the repository root. |

## 16. Cost and cleanup

```bash
# remove everything when you are done testing
gcloud run services delete "$SERVICE" --region "$REGION"
gcloud sql instances delete "$SQL_INSTANCE"
gcloud artifacts repositories delete medialift --location="$REGION"
gcloud secrets delete DATABASE_URL; gcloud secrets delete CLIENT_HASH_SALT
```

Cloud SQL and the always-on Cloud Run instance are the two recurring charges; deleting the service
stops the Cloud Run billing immediately.
