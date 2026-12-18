# Google Cloud Run suitability

## Current decision: not a supported durable target

MediaLift currently uses an embedded SQLite database, local per-job media directories and an
in-process polling worker. A normal Cloud Run revision does not provide the required combination of
a persistent POSIX filesystem and exactly one long-lived writer.

Setting `--min-instances=1 --max-instances=1` is **not sufficient**:

- instance replacement and redeployment can discard the local database and media;
- scale-out, a rolling revision or a retry can overlap writers;
- Cloud Storage FUSE is not a safe drop-in for SQLite locking/WAL semantics;
- attaching Cloud SQL does not help because the supported application does not use PostgreSQL.

For that reason this repository no longer ships a Cloud Build/Cloud SQL deployment manifest. Do not
reuse older instructions that set `DATABASE_URL`, attach Cloud SQL or deploy to `/tmp` while claiming
restart persistence.

## Use a supported target instead

Deploy the root `Dockerfile` to Render, Fly.io, Kubernetes or a VPS with:

1. one application replica;
2. a persistent POSIX-compatible volume at `/var/lib/media`;
3. `SQLITE_DATABASE_PATH=/var/lib/media/medialift.sqlite`;
4. `MEDIA_STORAGE_DIR=/var/lib/media/jobs`;
5. a stable `CLIENT_HASH_SALT` and the intended public site URL.

See [DEPLOYMENT_ARCHITECTURE.md](DEPLOYMENT_ARCHITECTURE.md) and the main README for concrete
Render, Fly and Docker commands.

## If Cloud Run is a requirement

Treat it as an architecture change, not a configuration tweak. First design and test a shared durable
queue/database, shared media storage with signed delivery, distributed rate limiting, and a worker
lifecycle that does not depend on one local filesystem. SQLite on ephemeral instance storage should
not be presented as durable. Until that work exists, use a separate static/serverless UI only and
point `NEXT_PUBLIC_API_BASE_URL` at a supported persistent backend.

## Probes if a custom platform adaptation is built

- Use `/api/health/live` for process liveness.
- Use `/api/health` for readiness; it performs a real SQLite write.
- Monitor `/api/v1/health/platforms`; dependency failures intentionally return non-2xx responses.
- Honor the injected `PORT`, bind `0.0.0.0`, allow enough shutdown grace for process-group termination
  and queue requeueing, and verify persistence with an actual instance replacement test.
