# syntax=docker/dockerfile:1
#
# MediaLift — all-in-one production image.
# Next.js UI + job API + in-process worker, with real FFmpeg and yt-dlp.
#
#   docker build -t medialift .
#   docker run -p 3000:3000 -e DATABASE_URL=... medialift
#
# Everything the product needs at runtime lives in this image, so it can be
# deployed unchanged to Google Cloud Run, Fly.io, Railway, Render, or any
# Docker/VPS host.
#
# Platform contract (Cloud Run, Kubernetes, Compose):
#   * listens on $PORT (default 3000) on 0.0.0.0 — `next start` reads PORT and
#     binds 0.0.0.0 by default; the CMD also passes -H 0.0.0.0 explicitly,
#   * runs the production server only (no `next dev`),
#   * exposes GET /api/health/live (process only) and GET /api/health
#     (database + media engine readiness),
#   * exits cleanly on SIGTERM: the worker stops claiming, returns in-flight
#     jobs to the PostgreSQL queue and kills engine/FFmpeg process groups.

# ---------- build ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Reproducible install from the committed lockfile.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# `npm run build` runs the prebuild font guard, which restores the woff2 files
# from their committed text backups if a binary asset is missing.
RUN npm run build

# ---------- runtime ----------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    MEDIA_STORAGE_DIR=/var/lib/media/jobs \
    MEDIA_PYDEPS_DIR=/opt/media/pydeps \
    MEDIA_SERVICES_DIR=/app/services \
    MEDIA_PYTHON_BIN=python3 \
    MEDIA_JS_RUNTIME=node \
    MEDIA_WORKER_CONCURRENCY=2 \
    MEDIA_DB_POOL_MAX=5

# python3 + pip for the extraction engine, ffmpeg/ffprobe as real binaries,
# curl for the container healthcheck.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Pinned Python runtime deps (yt-dlp[default] + matching yt-dlp-ejs, curl-cffi)
# installed into an explicit prefix so nothing depends on base-image layout.
COPY services/requirements-runtime.txt /opt/media/requirements-runtime.txt
RUN pip3 install --break-system-packages --no-cache-dir --upgrade \
      --target /opt/media/pydeps -r /opt/media/requirements-runtime.txt

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Apply safe, idempotent initial PostgreSQL schema before the web app starts.
# Render injects DATABASE_URL at runtime; bootstrap failures fail container startup
# rather than leaving a healthy-looking UI with a broken job queue.
COPY scripts/bootstrap-render-db.mjs ./scripts/bootstrap-render-db.mjs
COPY drizzle/render-bootstrap.sql ./drizzle/render-bootstrap.sql

COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/next.config.ts ./next.config.ts
COPY --from=build /app/drizzle ./drizzle
COPY services/media_core ./services/media_core

# Writable temporary storage; the node user owns the app and the media volume.
RUN mkdir -p /var/lib/media/jobs && chown -R node:node /app /var/lib/media
USER node

# Documentation only: Cloud Run injects PORT (8080) and ignores EXPOSE.
EXPOSE 3000
# Liveness probe for Docker/Compose: reports the process, never the database, so
# a briefly unreachable Postgres cannot make the container look dead. Readiness
# and monitoring use /api/health (returns 500 when the job store is unusable).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT:-3000}/api/health/live || exit 1

# Exec form so SIGTERM reaches Node directly (the worker requeues in-flight jobs
# and kills engine children and their FFmpeg grandchildren on exit). PORT is read
# from the environment by `next start`; 3000 is only the local default.
STOPSIGNAL SIGTERM
CMD ["sh", "-c", "node scripts/bootstrap-render-db.mjs && ./node_modules/.bin/next start -H 0.0.0.0"]
