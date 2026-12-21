# MediaLift API reference

Base URL: your deployment origin (e.g. `http://localhost:3000`). All endpoints are same-origin and
never emit CORS headers unless the Next.js backend is configured with `MEDIA_CORS_ORIGINS`.

Responses are JSON with `Cache-Control: no-store`, and every `/api/*` response carries
`X-Robots-Tag: noindex, nofollow`. Errors share one envelope:

```json
{ "ok": false, "error": { "code": "CONTENT_UNAVAILABLE", "message": "…", "retryable": false },
  "correlationId": "b0e1…" }
```

Diagnostics stay in server logs (`correlationId` links them); stack traces are never returned.
`429` and queue-overload `503` responses include `Retry-After: <seconds>`. This is a client
retry hint (`MEDIA_RETRY_AFTER_SECONDS`), not the worker's durable provider-backoff schedule;
other 503 failures do not invent a queue-delay header.

### Authentication model

Every job call requires the per-job bearer token issued once by `POST /api/v1/extract`:

* `X-Job-Token: <jobToken>` — required for `GET /jobs/{id}`, `POST /download`, `GET /progress`,
  `DELETE /jobs/{id}`.
* `?token=<jobToken>` — accepted **only** by `GET|HEAD /jobs/{id}/file`, because a browser
  navigation cannot attach headers. Tokens are stored server-side as SHA-256 only.

---

## POST /api/v1/extract

Queues a metadata-extraction job.

**Body** `{ "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw" }` (≤ 8 KiB).

**202**

```json
{ "ok": true,
  "job": { "id": "uuid", "status": "queued", "stage": "Waiting for an extraction slot",
           "platform": "youtube", "sourceUrl": "https://www.youtube.com/watch?v=…",
           "createdAt": "…", "updatedAt": "…", "expiresAt": "…",
           "progress": null, "media": null, "selectedFormat": null, "error": null, "file": null },
  "jobToken": "32-byte-base64url" }
```

**Errors**: `INVALID_URL` (400), `BLOCKED_HOST` (422), `UNSUPPORTED_PLATFORM` (422),
`UNSUPPORTED_CONTENT` (422), `LOGIN_REQUIRED` (403), `RATE_LIMITED` (429, with `Retry-After`),
`QUEUE_OVERLOAD` (503), `EXTRACTOR_UNAVAILABLE` (503), `SERVICE_UNAVAILABLE` (503).

Duplicate guard: a second extract for the same URL while one is active (including `ready`) for the
same client returns `429 RATE_LIMITED` ("That link is already being processed…"). The durable
request-window event, duplicate/rate-limit checks and insert share one SQLite immediate transaction,
so concurrent requests cannot both pass the guard and rejected admissions remain accounted for after
a restart.

## GET /api/v1/jobs/{job_id}

Header `X-Job-Token`. Returns the full job, including `media` once extraction finished.

```json
{ "ok": true, "job": { …,
  "media": { "platform": "youtube", "platformLabel": "YouTube", "kind": "video",
             "title": "…", "creator": "…", "durationSeconds": 19,
             "thumbnailUrl": "https://i.ytimg.com/…", "isPlaylist": false, "itemCount": 1,
             "formats": [ { "id": "v240", "label": "240p · MP4 · video + audio merged",
                            "kind": "video", "container": "mp4", "selector": "230+140",
                            "height": 240, "codecs": "H.264 / AAC", "sizeBytes": 123,
                            "sizeIsEstimate": true, "requiresMerge": true,
                            "requiresTranscode": false, "labelKind": "source",
                            "note": "…" } ],
             "items": [] },
  "file": { "name": "Title_1080p.mp4", "sizeBytes": 12345678, "mimeType": "video/mp4",
            "info": { "container": "mov,mp4,…", "durationSeconds": 212.4, "hasVideo": true, … } } } }
```

For playlists, `media.isPlaylist` is `true`, `media.formats` is empty and `media.items[]` carries
`title`, `durationSeconds`, `thumbnailUrl` and `entryUrl` (re-submit that URL to extract the single
video). For carousels/multi-image Pins, `media.kind` is `"gallery"` and each `items[]` entry has its
own `formats[]`; option ids are prefixed `e<index>-`. Gallery items may be `video`, `audio` or
`image`. Unavailable entries are omitted, while each returned item and its formats retain the
original zero-based source `index`/`itemIndex` (indexes can therefore be noncontiguous). For bounded
collections, `itemCount` is the source total and `unavailableItemCount` is `itemCount -
items.length`, covering unavailable and not-returned entries; single-media payloads use zero when
that optional field is present.

## POST /api/v1/jobs/{job_id}/download

Header `X-Job-Token`. Body `{ "formatId": "v240" }`.

Transitions `ready → downloading` and lets the worker claim the job. **202** with the updated job.
The server looks up the stored option (including its original gallery `itemIndex`); clients cannot
supply a selector or path. Extraction and download have independent attempt budgets. Transient
failures persist `nextAttemptAt` with bounded exponential backoff before releasing ownership, and a
completed file must have `verified: true`, matching envelope/probe/disk sizes, matching container
and file extension, an allowlisted container/MIME pairing, kind-appropriate MIME and all required
streams (or image dimensions). Missing FFmpeg/ffprobe or
verification data fails closed rather than producing an unverified success.

**Errors**: `FORMAT_UNAVAILABLE` (422, unknown/vanished option), `JOB_STATE_CONFLICT` (409, job is
not `ready` or a download is already running), `JOB_EXPIRED` (410), `JOB_CANCELLED` (409).

## GET /api/v1/jobs/{job_id}/progress

Header `X-Job-Token` (query tokens rejected here). Cheap polling endpoint for the UI.

```json
{ "ok": true, "id": "uuid", "status": "downloading", "stage": "Preparing download",
  "progress": { "stage": "downloading", "percent": 42.5, "downloadedBytes": 5242880,
                "totalBytes": 12345678, "indeterminate": false, "detail": "Video stream",
                "updatedAt": "…" },
  "error": null, "file": null, "expiresAt": "…", "updatedAt": "…" }
```

`progress.indeterminate` is `true` whenever exact bytes are unavailable (queueing, FFmpeg merge or
conversion). The server never interpolates a fake percentage: a stalled download reports the same
percentage until it advances.

## GET | HEAD /api/v1/jobs/{job_id}/file

Header `X-Job-Token` **or** `?token=<jobToken>`.

Streams the completed file with `Content-Disposition: attachment`, `Content-Length`,
`Accept-Ranges: bytes`, `Content-Type`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`, `Cache-Control: no-store, private`.

* `Range: bytes=start-end` (or `bytes=start-`, `bytes=-suffix`) → **206** with
  `Content-Range: bytes start-end/size`.
* Unsatisfiable or malformed ranges → **416** with `Content-Range: bytes */size`.
* `HEAD` returns the same status and range metadata without a body. The Next.js production server
  can omit `Content-Length` on HEAD; use `Content-Range` on a ranged HEAD/GET to determine the total.
* **Errors**: `JOB_STATE_CONFLICT` (not completed), `JOB_EXPIRED` (file removed), `JOB_UNAUTHORIZED`.

## DELETE /api/v1/jobs/{job_id}

Header `X-Job-Token`. Cancels a `queued`, `extracting`, `ready`, `downloading` or `processing` job,
kills the running engine process group, and deletes the job directory (immediately for `ready` jobs,
by the worker/cleanup loop otherwise).

## GET /api/capabilities

Public diagnostics: supported platforms, engine (`yt-dlp` version, `yt-dlp-ejs` version, FFmpeg and
ffprobe availability, JS runtime, whether `curl_cffi` impersonation is available), maintainer
extractor availability per platform, limits (`maxHeight`, `maxDurationSeconds`, `maxFilesizeBytes`,
`jobTtlSeconds`, `workerConcurrency`), worker mode and a health summary. Never exposes filesystem
paths. This remains an HTTP 200 diagnostic document so the UI can explain an unavailable engine;
`ok` is false when the engine or telemetry probe fails, and `telemetryAvailable` reports the latter.
`engineReady` requires a nonempty engine version and both FFmpeg and ffprobe, not merely the presence
of Python source files.

## GET /api/v1/health/platforms

7-day aggregates from real job outcomes (`platform_health_events`). Aggregates only — no job ids,
URLs or client identifiers.

```json
{ "ok": true, "windowDays": 7,
  "criteria": { "healthyAtOrAbovePercent": 70, "minimumSamples": 5 },
  "platforms": [ { "platform": "youtube", "operation": "extract", "total": 6, "successes": 5,
                   "failures": 1, "successRate": 83.3, "avgDurationMs": 3600,
                   "avgQueueDelayMs": 420, "lastFailureAt": "…",
                   "topErrors": [{ "code": "CONTENT_UNAVAILABLE", "count": 1 }],
                   "status": "healthy" } ],
  "engine": { "engine": "yt-dlp", "engineVersion": "2026.12.12", "ejsVersion": "0.9.0",
              "jsRuntime": "node", "ffmpeg": true, "impersonation": true,
              "platformExtractors": { "youtube": { "available": true, "…": "…" } } } }
```

`status` is `insufficient-data` below 5 samples, `healthy` at ≥ 70 % success, otherwise `degraded`.
A failed database/telemetry query or engine probe returns a structured non-2xx error; it is never
converted into `ok:true` with an empty platform list.

## POST /api/internal/maintenance

Ops-only. Disabled (**404**) unless `MEDIA_MAINTENANCE_TOKEN` is set. Requires
`X-Maintenance-Token: <token>` (constant-time comparison).

Runs the same routine as the in-process timer: crash recovery (requeue or fail abandoned jobs),
expiry, terminal cleanup with metadata redaction, row/telemetry retention, orphan-directory cleanup.

```json
{ "ok": true,
  "maintenance": { "requeued": 1, "failed": 1, "expired": 1, "cleaned": 2, "pruned": 0 },
  "correlationId": "…" }
```

## GET /api/health

`{ "ok": true, "database": true, "engine": true, "worker": true, "storage": { … }, "timestamp": "…" }`.
For the supported all-in-one service, HTTP 500 is returned when the SQLite query/schema/write probe,
real engine-capability check (engine version, FFmpeg and ffprobe) or enabled-worker check fails. The
individual fields identify the failed dependency; `engineDetails` reports non-sensitive capability
status. `/api/health/live` is the separate process-only liveness probe.

---

## Job states

```
queued ──► extracting ──► ready ──► downloading ──► processing ──► completed
   │            │            │            │               │
   └────────────┴────────────┴────────────┴───────────────┴──► failed / cancelled
                                                  completed ──► expired
```

Crash recovery moves an abandoned `extracting` job back to `queued` while
`attempts < MEDIA_MAX_ATTEMPTS`, and an abandoned `downloading`/`processing` job back to
`downloading` while `downloadAttempts < MEDIA_MAX_ATTEMPTS`. Exhausted budgets become `failed`
(`TIMEOUT` for stale recovery). Graceful shutdown applies the same per-operation ceilings. Retry
delays are durable (`nextAttemptAt`), so another worker cannot claim the job early.

## Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `INVALID_URL` | 400 | Malformed, too long, non-http(s) or credentialed URL |
| `BLOCKED_HOST` | 422 | Private/internal destination, IP literal, disallowed port |
| `UNSUPPORTED_PLATFORM` | 422 | Host not on the allowlist |
| `UNSUPPORTED_CONTENT` | 422 | Valid host, but not a single downloadable media item |
| `PRIVATE_CONTENT` | 403 | Private / unauthorized media |
| `LOGIN_REQUIRED` | 403 | Platform demands a signed-in session (never bypassed) |
| `CONTENT_UNAVAILABLE` | 404 | Unavailable/verification challenge; the exact cause may be ambiguous |
| `LINK_RESOLUTION_FAILED` | 502 | Short-link resolution failed; use a canonical URL or retry |
| `FACEBOOK_LOGIN_REQUIRED` / `FACEBOOK_CONTENT_PRIVATE` | 403 / 403 | Explicit Facebook sign-in or audience restriction |
| `FACEBOOK_POST_DELETED` | 410 | Explicit Facebook deletion/owner-removal evidence only |
| `FACEBOOK_MEDIA_NOT_FOUND` | 404 | Explicit media-not-found evidence; availability remains unknown |
| `FACEBOOK_PHOTO_EXTRACTION_FAILED` / `FACEBOOK_VIDEO_EXTRACTION_FAILED` | 502 / 502 | No usable photo/video after provider fallback |
| `FACEBOOK_RATE_LIMITED` | 429 | Facebook rate-limited the request; never bypassed |
| `FACEBOOK_TEMPORARY_ERROR` | 503 | Temporary Facebook/network/engine response failure |
| `UNSUPPORTED_MEDIA_TYPE` | 422 | Text-only, unknown or unsupported media; not proof of deletion |
| `EXTRACTION_ENGINE_ERROR` | 502 | Unexpected extraction-engine failure |
| `EXTRACTOR_FAILURE` | 502 | Extractor error (also used when a produced file fails verification) |
| `EXTRACTOR_UNAVAILABLE` | 503 | Engine, FFmpeg/ffprobe or required output verification is unavailable |
| `SERVICE_UNAVAILABLE` | 503 | SQLite/job service or a required health dependency is unavailable |
| `RATE_LIMITED` | 429 | Client window / concurrency / hourly limits, or the platform rate-limited us |
| `QUEUE_OVERLOAD` | 503 | Global concurrency cap reached |
| `TIMEOUT` | 504 | Engine, FFmpeg, or a crashed worker exceeded its budget |
| `FORMAT_UNAVAILABLE` | 422 | Requested option is not offered (any more) |
| `FFMPEG_FAILURE` | 500 | Merge/conversion failed or the output is missing expected streams |
| `STORAGE_LIMIT` / `FILE_TOO_LARGE` | 507 / 413 | Disk-space guard or size cap |
| `DURATION_LIMIT` | 422 | Media longer than the configured limit |
| `JOB_NOT_FOUND` | 404 | Unknown job id |
| `JOB_UNAUTHORIZED` | 403 | Missing/wrong job or maintenance token |
| `JOB_STATE_CONFLICT` | 409 | Invalid state transition |
| `JOB_EXPIRED` | 410 | Expired and cleaned up |
| `JOB_CANCELLED` | 409 | Cancelled |
| `INTERNAL_ERROR` | 500 | Unexpected failure (logged with a correlation ID) |

## Example: full flow with curl

```bash
JOB=$(curl -s -X POST localhost:3000/api/v1/extract \
  -H 'content-type: application/json' \
  -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw"}')
ID=$(echo "$JOB" | python3 -c 'import sys,json;print(json.load(sys.stdin)["job"]["id"])')
TOKEN=$(echo "$JOB" | python3 -c 'import sys,json;print(json.load(sys.stdin)["jobToken"])')

curl -s localhost:3000/api/v1/jobs/$ID/progress -H "X-Job-Token: $TOKEN"

curl -s -X POST localhost:3000/api/v1/jobs/$ID/download \
  -H "X-Job-Token: $TOKEN" -H 'content-type: application/json' -d '{"formatId":"best"}'

curl -s -OJ "localhost:3000/api/v1/jobs/$ID/file?token=$TOKEN"
curl -s -r 0-99 -D - -o /dev/null "localhost:3000/api/v1/jobs/$ID/file?token=$TOKEN"   # 206 + Content-Range

curl -s -X DELETE localhost:3000/api/v1/jobs/$ID -H "X-Job-Token: $TOKEN"
```
