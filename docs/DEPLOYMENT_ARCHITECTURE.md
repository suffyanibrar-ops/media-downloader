# Deployment architecture

## Supported shape

MediaLift has one supported production shape: an all-in-one Docker/Node process containing the
Next.js UI, API routes, embedded worker, Python engine and FFmpeg. SQLite stores jobs and aggregate
health events. Private per-job media directories and the database share one persistent volume.

```text
                         persistent volume
                 ┌─────────────────────────────────┐
 HTTPS → Next.js │ medialift.sqlite (+ WAL/SHM)    │
                 │ jobs/<uuid>/extract-<n>/...     │
                 │ jobs/<uuid>/download-<n>/...    │
                 └─────────────────────────────────┘
```

There is no supported PostgreSQL, Redis, Celery, FastAPI or Cloud SQL sidecar. `DATABASE_URL` is
unused. The old alternate services were removed because they had no compatible migration path and
would present a second, drifted security/queue implementation.

## Non-negotiable constraints

### One writer

Run exactly **one application replica**. The worker claims jobs with SQLite `BEGIN IMMEDIATE`
transactions and conditional updates, which protects competing claims on one database. It does not
turn independent local disks into a shared queue. Even though admission events and retry gates are
durable in SQLite, multiple application replicas could still write media to different filesystems
and are therefore unsupported.

A single replica does not mean a single request at a time: Next.js can serve concurrent HTTP requests
while the worker runs a bounded number of engine subprocesses (`MEDIA_WORKER_CONCURRENCY`, 1–4).

### Persistent, POSIX-compatible storage

Mount a persistent volume at `/var/lib/media` and set:

```text
SQLITE_DATABASE_PATH=/var/lib/media/medialift.sqlite
MEDIA_STORAGE_DIR=/var/lib/media/jobs
```

Use a local volume/block device with working POSIX locks. Do not use an ephemeral container layer,
serverless filesystem, object-storage FUSE mount, or network filesystem with unreliable locking.
The database is created and migrated automatically; do not run PostgreSQL schema commands.

### Backups and restore

- Use SQLite's online backup API for a consistent backup while the app is running.
- Alternatively stop the application, then copy the database, `-wal` and `-shm` state/volume together.
- A copy of only `medialift.sqlite` can omit committed transactions still in WAL.
- Media files are temporary and expire; back them up separately only if your retention policy needs it.
- Restore to a new empty volume with the app stopped, preserve file ownership/permissions, then start
  one replica and check `/api/health`.

## Request and job flow

1. The API validates the URL and reads a bounded JSON body.
2. One immediate SQLite transaction records the admission attempt, checks the durable request window,
   duplicate guard and active/hourly/global limits, then inserts the queued job. Rejected attempts are
   recorded too; those checks and the insert cannot be interleaved with another writer.
3. The worker claims the oldest eligible row atomically and records a unique owner and operation-local
   attempt. Delayed retries remain invisible to claims until their persisted `nextAttemptAt` gate.
4. Python runs in an isolated process group with fixed argument arrays and bounded output/time.
5. Every operation/attempt uses its own `extract-<n>` or `download-<n>` directory. Database writes
   require both the current owner and expected state, so late subprocesses cannot overwrite
   cancellation, completion or a newer attempt.
6. Output is confined to the attempt directory, checked as a non-empty regular file and verified with
   ffprobe. Envelope/probe/disk sizes, container, MIME and required streams must agree; missing
   verification fails closed. The file route repeats containment and symlink checks at delivery time.
7. Expiry/cleanup redacts metadata and removes files. Retention bounds terminal rows and telemetry.

## Health semantics

| Endpoint | Purpose | Failure behavior |
| --- | --- | --- |
| `/api/health/live` | Process liveness | No database/engine access; suitable for liveness probes |
| `/api/health` | Readiness | Opens/migrates SQLite, checks schema/write access and probes real engine/FFmpeg/ffprobe capabilities; non-200 on failure |
| `/api/capabilities` | UI/operator diagnostics | HTTP 200 diagnostic document with `ok:false` when engine or telemetry is unavailable |
| `/api/v1/health/platforms` | Outcome monitoring | Returns a structured error when engine or telemetry probes fail |

Do not use liveness as a substitute for readiness. A load balancer should stop sending new work when
readiness fails, while Kubernetes/Docker can use liveness to decide whether to restart a broken process.

## Deployment targets

- **Docker Compose:** `docker-compose.yml` starts one app and one named volume. Set
  `CLIENT_HASH_SALT` in `.env`; Compose requires it.
- **Render:** `render.yaml` defines one web service and a persistent disk. Set the public site URL.
- **Fly.io:** `fly.toml` mounts `/data`; keep one machine running and do not scale out.
- **Kubernetes/VPS:** use the root Dockerfile, one replica, a persistent POSIX volume and a
  `Recreate` (not rolling multi-pod) update strategy so two writers never overlap.
- **Separate UI:** build the UI and backend separately. Only the UI build receives
  `NEXT_PUBLIC_API_BASE_URL`; the backend owns the worker and configures exact-origin CORS.

See [GOOGLE_CLOUD_RUN.md](GOOGLE_CLOUD_RUN.md) for why the current design is not a durable Cloud
Run/serverless deployment.

## Secrets and network exposure

- Set a stable, long random `CLIENT_HASH_SALT`; it is not a substitute for authentication.
- Job bearer tokens are random per job and stored only as hashes. Protect logs and browser history,
  especially because file-download URLs necessarily carry a query token.
- Set `TRUST_PROXY=1` only when a trusted reverse proxy overwrites forwarding headers. Otherwise
  clients can choose their own rate-limit identity.
- Set `MEDIA_CORS_ORIGINS` to exact HTTPS origins for split deployments; never reflect arbitrary
  origins or use `*` with credentials/tokens.
- Keep the maintenance endpoint disabled unless needed. If enabled, use a long random token and
  restrict network access as defense in depth.
- Terminate TLS at a trusted proxy or directly at the app. Do not expose the database volume or
  job directories through a static web server.

## Resource policy

Set memory/CPU and disk alerts alongside the application limits. `MEDIA_MAX_FILESIZE_BYTES`,
`MEDIA_MAX_DURATION_SECONDS`, playlist limits, subprocess timeouts, active-job ceilings and retention
are complementary controls; none alone guarantees capacity. Streaming hooks cap each response, the
combined stream size is checked before merging, and final output is checked again. Leave enough free
disk for concurrent attempts, FFmpeg temporary files, SQLite WAL and a safety margin. A full/readonly volume must make
readiness fail rather than silently losing jobs.
