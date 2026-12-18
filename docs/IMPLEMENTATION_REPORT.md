# Implementation report — MediaLift (Phase 2)

Date: 2026-12-17 · Environment: Debian 12 sandbox, 4 vCPU / 3.8 GiB, Node 22.23.4, Python 3.11.2,
PostgreSQL 15.19, no root, no Docker daemon, no Redis server · Engine: yt-dlp **2026.12.12**,
yt-dlp-ejs **0.9.0**, curl-cffi **0.13.0**, JS runtime **node**, FFmpeg
**N-130109-g56e11dfd4e-20261217**.

Status vocabulary used below: **Implemented** (code exists) · **Tested locally** (unit/fixture
tests) · **Verified real** (live end-to-end against a platform) · **Not verified** (no evidence).

---

## 1. Summary of improvements

Phase 2 was an audit-and-harden pass over the Phase 1 product. The headline changes:

* One real extraction bug fixed (`ImpersonateTarget`), one real UI bug fixed (poll loop restarted on
  every progress update), one real process-management bug fixed (FFmpeg grandchildren survived
  cancel/timeout).
* Output verification added: a produced file must contain the expected streams and a plausible
  duration before it can be reported as a download.
* Recovery reworked: abandoned jobs are requeued while attempts remain instead of being failed;
  tables are pruned by retention; cleanup can be driven externally by a scheduler.
* Security tightened: query-string tokens restricted to the file endpoint, byte-range streaming,
  `Retry-After` on throttling, `noindex` on all API routes, disk-space guard before download.
* Observability added: per-platform health telemetry, `/api/v1/health/platforms`, engine/extractor
  diagnostics in `/api/capabilities`, and a scheduled `services/healthcheck.py` probe.
* Frontend refined: accessible format tabs, skeleton loading state, mobile ordering fix, contrast
  fix, selection logic extracted and unit-tested, dead code and two dependencies removed, OG image
  and structured data added.
* Tooling and docs: real Drizzle migrations, idempotent runtime bootstrap, updated README/API docs.

## 2. Critical bugs discovered

| # | Bug | Impact | Evidence |
| --- | --- | --- | --- |
| 1 | `impersonate` passed to yt-dlp's Python API as the CLI string `"chrome"` | Instagram extraction crashed with a bare `AssertionError` → reported as generic `EXTRACTOR_FAILURE` with no diagnostics | Reproduced via `YoutubeDL({"impersonate": "chrome"})` → `AssertionError` in `networking/impersonate.py:119`; DB row showed `instagram|EXTRACTOR_FAILURE|AssertionError:` |
| 2 | FFmpeg child survived cancel/timeout (child spawned without its own process group; only the Python PID was killed) | Orphaned transcode/mux processes could keep writing into a deleted job directory | Code inspection of `engine.ts` kill path; fixed by detached spawn + `process.kill(-pid)` |
| 3 | Progress poll effect depended on the whole `job` object | Every progress update restarted the timer, defeating the backoff and re-subscribing repeatedly | `useEffect(..., [job?.id, token, phase, job])` |
| 4 | A truncated or stream-less output could be reported as success (ffprobe result was recorded but not asserted) | False success: "Your file is ready" for an incomplete file | `_execute_download` had no post-probe validation |
| 5 | `curl_cffi` missing from runtime requirements | yt-dlp's 2026 Instagram extractor needs it for reliable signed-out requests | `importlib.util.find_spec("curl_cffi")` → `None` |

## 3. Bugs fixed

All five above, plus: no disk-space check before download (`STORAGE_LIMIT` now raised pre-flight);
MP4 copy-mux failure had no compatible fallback (now remuxes to Matroska and says so); query-string
job tokens were accepted on every job route (now file-only); abandoned jobs were failed even when
retries remained (now requeued); no row/telemetry retention; `HEAD`/`Range` unsupported; throttling
responses lacked `Retry-After`; `/api/capabilities` and `/api/health` were indexable; two unused
dependencies (`@radix-ui/react-tabs`, `dotenv`) and two dead components (`card.tsx`, `tabs.tsx`);
hero placed the URL input below three trust points on phones; secondary text contrast was marginal
(`#687181` → `#58606f`); Radix tabs rendered empty panels (broken tab semantics).

## 4. Architecture improvements

* **Extractor interface** unchanged in shape (base `YtDlpAdapter` + per-platform adapters + registry
  + protocol) but now with: declarative `impersonate` per adapter, bounded impersonation fallback on
  configuration failure only, disk guard, container fallback, stream/duration verification, safe
  display-name generation.
* **Failure isolation**: each adapter still maps its own errors; a registry lookup is the only
  dispatch point; verified by a test that all four adapters are distinct instances bound to their
  platform.
* **Extractor health** (`platform_extractor_health`) reports which maintained yt-dlp extractor backs
  each platform; surfaced through `/api/capabilities` and `/api/v1/health/platforms`.
* **Queue/worker**: crash recovery now distinguishes retryable abandonment from exhausted attempts;
  engine processes are killed by process group and cleaned up on process exit; telemetry is written
  per outcome; cleanup is callable both in-process and via a token-guarded endpoint.
* **Error mapping** order fixed in Phase 1 and re-verified: bot/verification challenges are
  `CONTENT_UNAVAILABLE`, not `LOGIN_REQUIRED`; only `RATE_LIMITED`/`TIMEOUT` are retryable.
* **Database**: real migration files generated (`drizzle/0000_init.sql` + snapshot) alongside the
  push workflow; new `platform_health_events` table with indexes.

## 5. Extraction engine improvements

* yt-dlp options remain a strict allowlist; a test asserts forbidden keys (`cookiefile`,
  `cookiesfrombrowser`, `username`, `password`, `exec_cmd`, `external_downloader`, `plugin_dirs`,
  …) are absent and that `ignoreerrors`, `allow_unplayable_formats` and `geo_bypass` stay off.
* JS runtime configuration verified: `js_runtimes={"node": {"path": …}}` with Node 22 → YouTube
  returns the full format list; `yt-dlp-ejs 0.9.0` present.
* Format selection remains server-generated (`best`, resolution pairs, progressive, audio-only,
  labelled MP3 conversion); client-supplied selectors are rejected with `FORMAT_UNAVAILABLE`.
* Post-processing: stream copy merges, Matroska fallback, optional MP3 conversion, ffprobe
  verification of streams/duration/size, size cap re-check after processing.
* No unnecessary upgrades: only `curl-cffi` was added, pinned to `0.13.0`; yt-dlp stayed at the
  already-verified `2026.12.12`.

## 6. Platform-specific findings

**YouTube — verified real.** `watch?v=jNQXAC9IVRw`: title/creator/duration/thumbnail, 7 formats
(`best, v240, v144, p18, a-m4a, a-opus, a-mp3`), extraction 3.6 s. Downloads verified: `best` →
475,990 B MP4 (AV1 video + Opus audio merged by FFmpeg, not re-encoded), decoded cleanly with
`ffmpeg -frames:v 1`; `p18` → 629,172 B H.264/AAC MP4; `a-mp3` → 458,963 B MP3 @192 kbps.
`youtu.be` short link normalizes and downloads.

**Instagram — not verified live.** A candidate Reel returned **HTTP 429 Too Many Requests** from
Meta for this sandbox's egress, both with and without impersonation. After the
`ImpersonateTarget` fix, the job fails honestly with `RATE_LIMITED` and a clear user message;
before the fix it failed with a diagnostic-free `EXTRACTOR_FAILURE`. Impersonation is wired and
gated on `curl_cffi`; a configuration failure drops impersonation once and retries, but permanent
platform failures are never retried against another strategy. Stories/profiles remain unsupported
and login walls map to `LOGIN_REQUIRED`.

**Pinterest — not verified live.** The sampled Pin id returned a Pinterest JSON 404 → honest
`CONTENT_UNAVAILABLE`. The adapter's external-link-only path (`UNSUPPORTED_CONTENT`) is covered by
tests; `pin.it` resolution is covered with a stubbed redirect chain; real redirect handling
re-validates every hop.

## 7. UI and design improvements

* Format selector: accessible tab pattern (`role=tablist/tab/tabpanel`, roving tabindex,
  Arrow/Home/End keys), explicit selected accent bar, "Converted"/"Merged" badges, per-row notes
  instead of duplicated tooltip icons.
* Loading: shimmer skeletons during extraction plus an explicit status line (no giant spinners).
* Mobile: URL input and action come first; trust points follow. Verified by an E2E bounding-box
  assertion at 390 px.
* Contrast: secondary text darkened to pass AA on both the off-white and muted surfaces; dark theme
  kept semantic.
* Feedback: clipboard tooltip, retry re-submits the same URL, cancel returns to the idle form,
  success mark animation, toasts for completion/cancel/expiry.
* Server-rendered: OG image at build time, `WebApplication` structured data, sitemap/robots
  unchanged, all API routes `noindex`.
* Dead code removal + dependency pruning; `Skeleton` now actually used.

Design was reviewed by running the production build and inspecting rendered pages through
Playwright at 320/390/768/1280 px (overflow assertions on six routes) — not from source alone.

## 8. Security improvements

* Query-string job tokens limited to the file endpoint (header required everywhere else).
* `X-Robots-Tag: noindex, nofollow` on `/api/*`; file responses add `Referrer-Policy: no-referrer`.
* Byte-range parsing as a tested pure module; unsatisfiable ranges → 416 with `bytes */size`.
* Disk-space guard before download; process-group termination; path-containment checks on serve and
  after download; server-generated filenames (tested with `../../etc/passwd <script>` titles).
* Maintenance endpoint disabled unless explicitly enabled; constant-time token comparison.
* `Retry-After` on 429/503; per-client window, hourly cap, active-job caps and global backpressure
  unchanged and re-verified (429 observed after the window filled).
* SSRF defences unchanged and re-verified: `BLOCKED_HOST` for loopback/metadata/IP-literal inputs,
  allowlist before DNS, per-hop redirect validation.

## 9. Performance measurements (measured, not estimated)

| Metric | Value |
| --- | --- |
| `GET /api/capabilities` cold (spawns Python) / warm (cached) | 333 ms / 5–8 ms |
| `POST /api/v1/extract` acceptance | 18–21 ms |
| Reference YouTube extraction | 3.6 s |
| Merged `best` download (19 s clip) | 4.8–7.2 s |
| Homepage HTML | 72 KB in 30 ms |
| First-load JS for `/` | 15 files, ~904 KB uncompressed (~280 KB compressed) |
| Total `.next/static` | 1.09 MB |

No performance claim is made for the Celery topology (not executed here).

## 10. Test results

| Suite | Result | Command |
| --- | --- | --- |
| pytest | **78 passed** (was 59) | `cd services && PYTHONPATH="/app/.runtime/devdeps:/app/services:/app/.runtime/pydeps" python3 -m pytest` |
| Vitest | **46 passed** (was 34) | `npx vitest run` |
| Playwright | **13 passed, 1 skipped** (was 6 passed) | `npx playwright test` (server running; `REAL_E2E=1` enables the live test) |
| `eslint .` | clean | `npm run lint` |
| `next typegen` / `tsc --noEmit` / `next build` | clean | see §16 |
| Live API verification script | **29/30 checks** | ad-hoc script; the single non-pass is `HEAD` omitting `Content-Length` |

New tests this phase: `services/tests/test_hardening.py` (19 tests: disk guard, truncated/stream-less
verification, merge fallback to Matroska, audio-option-without-audio failure, adapter registry
isolation, non-retryable permanent errors, filename safety, impersonation gating + `ImpersonateTarget`
regression, forbidden yt-dlp option keys, extractor health), `src/lib/__tests__/selection.test.ts`
(7), `src/lib/__tests__/range.test.ts` (5), `tests/e2e/ui-states.spec.ts` (7 deterministic UI-state
tests with a network-stubbed job API).

Environment note: Chromium needed system libraries absent from this sandbox; they were extracted
locally into `.runtime/pwlibs` and supplied via `LD_LIBRARY_PATH`. On a normal machine use
`npx playwright install --with-deps chromium`.

## 11. Real media extraction results (verified real)

| Check | Result |
| --- | --- |
| Worker extracted metadata | ✅ "Me at the zoo", creator `jawed`, 19 s, thumbnail |
| Real format list | ✅ `['best','v240','v144','p18','a-m4a','a-opus','a-mp3']` |
| Merged download + FFmpeg merge | ✅ 475,990 B MP4, `hasVideo`+`hasAudio`, 19.01 s |
| ffprobe verification of output | ✅ streams, duration, size recorded |
| Delivered bytes identical to file | ✅ 475,990 B; `ffmpeg -frames:v 1` decode with no errors |
| Range request | ✅ 206, `Content-Range: bytes 0-99/475990`; unsatisfiable → 416 |
| Cancellation + immediate cleanup | ✅ `DELETE` on a ready job → row `cancelled`, directory removed |
| Maintenance authorization | ✅ 403 without/with wrong token |
| Crash recovery | ✅ stale job requeued (`attempts=1`), stale job with exhausted attempts → `failed/TIMEOUT`, requeued job later re-claimed and failed truthfully |
| Expiry + redaction | ✅ `expired`, directory removed, `source_url=(removed)`, `stored_path=NULL` |
| Rate limiting | ✅ 429 + `Retry-After` after the window filled |
| Orphan directories | ✅ none for cleaned jobs |
| `HEAD` file | ⚠️ 200 + `Accept-Ranges: bytes`; `Content-Length` omitted by Next for bodyless responses |

## 12. Fixture-only test results (not live evidence)

* Instagram/Pinterest normalization, carousel/multi-item shaping, playlist bounds, image-format
  options: fixture tests only.
* Merge fallback to Matroska, truncated-file rejection, missing-stream rejection, disk guard:
  synthetic FFmpeg media generated locally (real binaries, synthetic content).
* Error-code mapping for private/login/geo/deleted/promo errors: string fixtures.
* Rate-limit thresholds beyond the observed 429, hourly caps and queue backpressure: logic reviewed,
  not stress-tested.
* FastAPI + Redis + Celery topology: compiled, never executed here (no Redis/Docker).

## 13. Known platform limitations

* No DRM, paywall, private-content or login circumvention; no cookies or credentials are accepted.
* Live streams, premieres, age-restricted, region-blocked, private and members-only content are
  refused; YouTube bot/verification challenges produce `CONTENT_UNAVAILABLE`.
* Instagram's signed-out access is unreliable and currently rate-limited from this environment.
* Pinterest Pins that only link out are rejected; boards/profiles are unsupported.
* Playlists are listed, not bundled; MP3 is an explicit labelled conversion; ceilings of 2160p /
  60 min / 1.5 GB / 12 items are configurable defaults.

## 14. Deployment readiness

* Dockerfiles for web, API and worker; compose stack with non-root worker, `tmpfs`, memory/CPU
  limits, healthchecks and unexposed Postgres/Redis. **Not executed** in this sandbox (no Docker
  daemon), so containers are reviewed-but-unverified.
* Migrations available (`npx drizzle-kit migrate` on a fresh database) and verified against a live
  Postgres for the push path.
* Startup from a clean environment: `npm ci` → `scripts/bootstrap-runtime.sh` → schema → build →
  start. The bootstrap now re-syncs pinned requirements, so upgrades apply on existing runtimes.
* Production checklist (TLS proxy, `TRUST_PROXY`, secrets, egress firewall, disk monitoring, external
  scheduler) documented in README §"Docker / production deployment".

## 15. Remaining issues

1. Instagram and Pinterest are still unverified against live media; `services/healthcheck.py` is the
   mechanism to close this once valid public test URLs are curated.
2. The Celery/Redis topology and Docker images have never been executed in this environment.
3. `HEAD` responses lack `Content-Length` (framework behaviour); `Range` GETs are the supported way
   to discover sizes.
4. Cleanup timing is covered by direct maintenance invocations and state assertions, not by waiting
   out a 15-minute TTL.
5. `npm audit` reports advisories in transitive dev dependencies; review before release.
6. Playwright needs system browser libraries that this sandbox lacks (worked around locally).
7. No HTTP/2 or multi-range support on file delivery; single-range only.

## 16. Commands to run the application

```bash
npm ci
cp .env.example .env
bash scripts/bootstrap-runtime.sh
npx drizzle-kit push --force            # or: npx drizzle-kit migrate (fresh database)
npm run build
npm run start                           # http://localhost:3000  (UI + local worker)
# optional ops surface:
#   MEDIA_MAINTENANCE_TOKEN=… npm run start
```

## 17. Commands to run tests

```bash
cd services && PYTHONPATH="/app/.runtime/devdeps:/app/services:/app/.runtime/pydeps" python3 -m pytest && cd ..
npx vitest run
npm run lint
npx next typegen && npm exec tsc -- --noEmit
npm run build
# browser tests (server must be running):
npx playwright install --with-deps chromium
npx playwright test                       # REAL_E2E=1 adds the live YouTube flow
# live platform probe:
PYTHONPATH=services:.runtime/pydeps python3 services/healthcheck.py --require --json-out /tmp/health.jsonl
```

## 18. Recommended next engineering priorities

1. Curate owner-controlled Instagram and Pinterest test media; wire them into `healthcheck.py` and
   the opt-in Playwright spec, then record live results in the acceptance matrix.
2. Execute the Docker/Celery topology in CI (or locally with Docker) and add a Redis-interruption
   recovery test.
3. Move rate limiting to a shared store (Redis or Postgres) so limits hold across multiple web
   instances; today the sliding window is per process.
4. Add a `Range`-based resume test to the E2E suite and expose `Content-Length` on a dedicated
   metadata endpoint for download managers.
5. Wire `/api/v1/health/platforms` into alerts with a rolling baseline, and add a canary job so
   extractor regressions are detected within minutes of an upstream change.
