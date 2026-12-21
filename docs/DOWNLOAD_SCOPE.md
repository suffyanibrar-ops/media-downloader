# Download scope, research and production reality check

Last reviewed: 2026-12-18.

## Short answer

The current application is a hardened downloader for **individual public or owner-authorized URLs**
on an explicit six-platform allowlist. It is **not** a universal downloader for every image, post,
video, profile or platform, and it does not bypass access controls or platform restrictions.

There is **no production URL** in this workspace. Committing code to GitHub does not deploy it, and a
sandbox preview would not prove real-platform compatibility. Do not spend time testing a preview as
if it were the requested universal production service.

## What the current code actually supports

- YouTube, Instagram, Pinterest, Facebook, LinkedIn and TikTok URL patterns on the explicit allowlist.
- Public/owner-authorized media that the deployed network and extractor can actually access.
- One download per job, with server-returned format selection and per-job authorization.
- Multi-image/multi-video/audio posts through a gallery picker; unavailable entries are omitted and
  the selected item retains its original source index for an individual download.
- YouTube playlist metadata for at most `MEDIA_MAX_PLAYLIST_ITEMS` returned entries (default 12, code
  maximum 100). Entries are opened individually; the app does not create a bulk archive. Source totals
  and unavailable/not-returned counts are exposed rather than presenting a bounded list as complete.
- Bounded request/body/per-stream/combined/final-file/duration/active-job limits, durable independent
  extraction/download retries, expiry and cleanup.

It does **not** currently provide profile/channel/search harvesting, unlimited pagination, thousands
of items in one job, ZIP archives, credential/cookie import, CAPTCHA solving, private-account access,
regional-block circumvention, proxy rotation, or a guarantee that every yt-dlp extractor works.

## Research: what established tools do

### yt-dlp

The official supported-sites document lists many extractors but explicitly says support is not
guaranteed, sites change, and the only reliable check is to try the site. The official extractor wiki
also documents external PO-token requirements for some YouTube formats and guest/account request-rate
limits. Therefore “yt-dlp supports it” is not equivalent to “this deployment can download it reliably.”

Sources:
- https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md
- https://github.com/yt-dlp/yt-dlp/wiki/extractors

### cobalt

cobalt publishes a per-service/per-media-type support matrix rather than claiming universal support.
Its notes call out public-only Facebook behavior and unreliable Twitter/X behavior. Multi-media posts
use an item picker. Its API is rate-limited, offers several delivery/processing modes, and its docs say
hosted APIs are not intended for unrelated projects without permission; self-hosting is the expected
integration path. Its API code is AGPL-3.0, so copying it into this MIT project would also require a
license review. No cobalt code was copied for this repair.

Sources:
- https://github.com/imputnet/cobalt/blob/main/api/README.md
- https://github.com/imputnet/cobalt/blob/main/docs/api.md

### gallery-dl

gallery-dl focuses on image galleries and collections, with per-site extractors and configuration. It
can integrate yt-dlp for video and FFmpeg for specific conversions. Some extractors need authentication;
that does not make authenticated or restricted access appropriate for this project's no-credentials
promise. Its README also notes that active development moved to Codeberg, illustrating why upstream
and release status must be checked rather than assumed.

Source:
- https://github.com/mikf/gallery-dl/blob/master/README.rst
- https://codeberg.org/mikf/gallery-dl

### Platform terms

YouTube's official terms restrict downloading, automated access and circumvention except where
expressly authorized or otherwise permitted. Other platforms have their own terms and robots rules.
“Publicly visible” does not automatically mean “authorized for bulk reproduction.” Each additional
platform needs a terms/robots and rights review, not just a working extractor.

Source:
- https://www.youtube.com/static?template=terms

### Deployment at scale

Render's official persistent-disk documentation says disks require a paid service, are accessible to
one service instance, prevent scaling to multiple instances, and prevent zero-downtime deploys. It also
warns against using disk snapshots as custom-database recovery. This matches the current app's one-
writer SQLite design, but it is not a horizontal-scale architecture for thousands of concurrent jobs.

Source:
- https://render.com/docs/disks

## Engineering direction that would be honest and useful

1. **Finish single-item reliability first.** Verify real FFmpeg/ffprobe, real public source media,
   authorization, ranges, cancellation, restart persistence and cleanup on the target host.
2. **Add explicit item selection.** Let users inspect a public carousel/playlist and choose individual
   items. Create one independently authorized job per item, with per-item success/failure and bounded
   concurrency. Do not silently turn a profile into a mass-harvesting job.
3. **Add explicit URL-list batches if required.** Validate every URL, deduplicate, cap list size and
   total bytes, preserve per-URL status, and never retry permanent restrictions indefinitely.
4. **Add archives only after per-item jobs work.** Stream a ZIP with deterministic names, total-size
   and item-count limits, CRC verification and cleanup. Never buffer thousands of files in memory.
5. **Add platforms one at a time.** Each needs URL validation, SSRF rules, fixture tests, an explicit
   media-type support matrix, terms review and opt-in live acceptance tests on the production network.
6. **For real horizontal scale, change the architecture.** Use a shared durable queue/database and
   shared object storage with signed URLs. One SQLite volume cannot safely provide that scale.

## Production URL: current blocker and required action

No Render, Fly.io, VPS or other hosting deployment has been authorized or created in this session.
No production domain has been assigned. The sandbox also cannot verify arbitrary external platforms,
and its local FFmpeg/ffprobe and Chromium setup is incomplete. A fixture-backed preview would test
application plumbing only; it must not be represented as a working real-media service.

To produce a real URL, the owner must choose and authorize a host (or deploy the supplied Dockerfile
themselves), attach persistent POSIX storage, permit outbound access to the intended public sources,
and provide the resulting HTTPS origin. Credentials should be entered through the provider's own
connection/deployment flow, never pasted into chat.

Render is the most prepared path because `render.yaml` already defines the all-in-one service and
persistent disk. Fly.io and generic Docker/VPS manifests are also present. The deployed origin must
then pass the acceptance checks below before it is called production-ready.

## Verification performed

Local results at commit `2c152c0`:

- Production Next.js build, ESLint and strict TypeScript: passed.
- Vitest: **100 passed, 0 failed**.
- Python pytest: **131 passed, 10 skipped, 0 failed**. Local FFmpeg/ffprobe integration facilities
  were incomplete; the hosted Engine job installs both tools.
- Production HTTP/SQLite lifecycle: **45 passed, 0 failed**, using the deterministic engine fixture.
  This includes parallel admission races, exact file bytes, GET/HEAD ranges, 416 metadata, artifact
  cache/referrer headers, authorization, cancellation and restart persistence.
- Deployment self-check with real media disabled: **10/10 passed**.
- Chromium: **not run locally** because the browser download was blocked by the sandbox TLS connection.

Hosted GitHub Actions result at commit `faee2eb`:

- [Run 50393447534](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50393447534):
  **all four jobs passed**—Web (clean install, lint, types, unit tests and build), Engine (pytest with
  FFmpeg/ffprobe installed), E2E (production SQLite lifecycle, Chromium installation, deployment
  self-check and Playwright), and Docker (image build and health/capabilities smoke test).
- Job conclusions were verified through GitHub. A subsequent detailed-log download failed with a
  network EOF, so this document does not quote unverified hosted pytest or Playwright test counts.

Real external-platform extraction/download remains **unverified**. Fixture, FFmpeg, Chromium and Docker
success are not evidence that YouTube, Instagram, Pinterest, Facebook, LinkedIn or any additional
platform works from a production host.

## Go/no-go acceptance checklist

Do not share a URL as “completely working” until all claimed modes pass on that exact deployment:

- [ ] `/api/health` and `/api/capabilities` are genuinely ready, including real FFmpeg and ffprobe.
- [ ] At least one real public image, post and video passes for **each platform advertised**.
- [ ] Multi-item posts expose every discoverable item and each selected item downloads independently.
- [ ] Playlist limits and truncation are shown honestly; no silent partial success.
- [ ] Private/login/region/CAPTCHA/rate-limit cases return honest errors without bypass attempts.
- [ ] Wrong tokens, path traversal, symlink escapes, malformed ranges and oversized bodies are rejected.
- [ ] Cancellation terminates the whole subprocess group; restart recovery preserves valid jobs/files.
- [ ] A batch/load test stays within documented request, concurrency, disk and source-platform limits.
- [ ] Browser tests run against the production build; real-network tests are not replaced by fixtures.
- [ ] The operator has reviewed source terms, content rights, abuse controls and backup/restore steps.

**Go:** the repaired app can be evaluated as a single-public-link downloader after real deployment
acceptance. **No-go:** it does not satisfy a requirement for unrestricted, universal, thousands-of-
items downloading. A production URL for that stronger claim would currently be misleading.
