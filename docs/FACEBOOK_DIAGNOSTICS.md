# Facebook extraction and diagnostics

Last reviewed: 2026-12-18.

## Scope and current evidence

MediaLift accepts individual public or owner-authorized Facebook media URLs. It does not use
accounts, cookies, proxies, CAPTCHA solving, private-content access, or region/age/rate-limit
bypasses. yt-dlp remains the primary engine; validated public Open Graph metadata is a fallback for
media that yt-dlp does not expose. A gallery returns item tabs and per-item formats, and only the
selected item is downloaded.

The exact supplied URL `https://www.facebook.com/share/p/1Mgke8vaG8/` was attempted signed-out through
both the direct Python pipeline and local API before these changes. Both attempts failed in the public
share resolver with TLS EOF, before yt-dlp returned metadata or formats. The local API mapped that to
`SERVICE_UNAVAILABLE`/503. This establishes a sandbox resolver/network failure, **not** deletion and
**not** the root cause of an unverified production error. No real metadata or result file has been
obtained for that URL, so this document does not claim that it works.

## Request path

1. `src/lib/url.ts` gives immediate browser validation; `src/app/api/v1/extract/route.ts` repeats it
   before creating a job.
2. `services/media_core/platforms.py` authoritatively validates structure, host allowlist and public
   DNS, then normalizes the URL. The API/job row retains the original source and normalized URL.
3. `src/server/worker.ts` claims the queued job and `src/server/engine.ts` starts the pinned Python
   engine without a shell. Cancellation and timeouts terminate the child process group.
4. `FacebookAdapter` resolves `/share/` and `fb.watch` with at most five revalidated redirects. Every
   hop undergoes structural, host-allowlist and public-DNS checks. Login/checkpoint redirects are
   refused. Canonical resolution is shared by metadata extraction and the later file download.
5. yt-dlp extracts bounded metadata. Public Open Graph fallback runs only for eligible extraction
   failures, never to bypass authentication, rate limits or timeouts. Its initial page and every HTML
   redirect apply the platform host allowlist before DNS, public-address validation and a five-hop bound.
6. `normalize.py` produces safe normalized metadata, media kinds, bounded gallery items and real
   format options. `resolvedUrl` records the canonical adapter input while `sourceUrl` remains the
   user's original URL.
7. The result panel renders item and format selectors. A download revalidates the URL, refreshes the
   formats, verifies the selected option and writes inside the attempt directory.
8. FFmpeg/ffprobe checks the produced streams/duration when available; direct images are probe-checked
   for a valid image stream and dimensions. The file route streams only the completed, authorized file with range support. Temporary
   files expire and are cleaned up.
9. Python errors cross the CLI envelope into `src/server/errors.ts`; only safe code/message/retryable
   fields reach the browser. Detailed engine diagnostics remain in server logs.

## Accepted Facebook URL forms

Both Python and TypeScript validators cover the same supported shapes:

- `/share/p/<code>/`, `/share/v/<code>/`, `/share/r/<code>/` and `/share/video/<code>/`;
- `/reel/<numeric-id>/` and `/reel.php?v=<numeric-id>`;
- `/watch/?v=<numeric-id>` (including `/watch/live/` input normalization);
- `/permalink.php` and `/story.php` with validated `story_fbid` and `id`;
- `/<username>/posts/<id>`, `/<username>/videos/<id>`, `videos/pfbid...`, and
  `videos/pcb.<post-id>/<video-id>`;
- `/photo/` and `/photo.php` with validated `fbid`;
- mobile/subdomain Facebook hosts and `fb.watch`/`fb.me` short links.

Normalization moves mobile/canonical inputs to `www.facebook.com` where appropriate and removes
tracking parameters. It retains validated meaningful photo/album parameters (`id`, `set`, `type`) and
permalink `substory_index`, plus Watch `v` and photo `fbid`. Invalid values are not copied. Profiles,
groups, feeds and malformed IDs remain unsupported.

Support for a URL shape is not a guarantee that Facebook serves its media signed-out. Text-only posts,
external-link posts, private/login-gated media and unavailable content can still fail honestly.

## Diagnostic contract

| Code | HTTP | Use |
| --- | --- | --- |
| `LINK_RESOLUTION_FAILED` | 502 | Short-link network, redirect, loop or canonicalization failure |
| `FACEBOOK_LOGIN_REQUIRED` | 403 | Explicit sign-in/checkpoint requirement; never bypassed |
| `FACEBOOK_CONTENT_PRIVATE` | 403 | Explicit private/audience-restricted refusal |
| `FACEBOOK_POST_DELETED` | 410 | Explicit deletion or owner-removal evidence only |
| `FACEBOOK_MEDIA_NOT_FOUND` | 404 | Explicit HTTP/media-not-found evidence; availability remains unknown |
| `FACEBOOK_PHOTO_EXTRACTION_FAILED` | 502 | A photo URL yielded no usable photo after fallback |
| `FACEBOOK_VIDEO_EXTRACTION_FAILED` | 502 | A video/Reel/Watch URL yielded no usable video after fallback |
| `FACEBOOK_RATE_LIMITED` | 429 | Explicit platform rate limiting; no bypass |
| `FACEBOOK_TEMPORARY_ERROR` | 503 | Timeout, TLS/network, server or temporary parse failure |
| `UNSUPPORTED_MEDIA_TYPE` | 422 | Text-only/unknown/unsupported media; not proof of deletion |
| `EXTRACTION_ENGINE_ERROR` | 502 | Unexpected engine failure; not proof of deletion |

Existing format, storage, FFmpeg, queue and cancellation errors keep their original codes. Other
platforms retain their existing mapper. A bare number containing `404` is not treated as HTTP evidence.

## Deterministic verification

```bash
npm run check
npm run test:py
PYTHONPATH=services .venv/bin/python -m pytest -q \
  services/tests/test_facebook.py \
  services/tests/test_facebook_errors.py \
  services/tests/test_facebook_live.py \
  services/tests/test_url_validation.py \
  services/tests/test_urlguard.py
```

The mocked suites cover canonical extraction/download consistency, `fb.watch`, login refusal,
no-redirect Open Graph fallback, redirect/DNS guards, every new diagnostic, explicit-vs-unknown
availability, photo/video/text-only classification, mobile and permalink normalization, meaningful
query retention, gallery option selection, report redaction, hash verification and cleanup. They do
not prove external availability.

## Separate real-public-URL integration

`.github/workflows/facebook-live.yml` is **manual only**. It uses the pinned runtime, real
FFmpeg/ffprobe and no credentials. Metadata is the default. The operator must explicitly confirm the
URL is public/owner-authorized; a second explicit confirmation is required for one file download.

```bash
# Metadata only; no media file is downloaded.
gh workflow run facebook-live.yml --ref <branch> \
  -F facebook_url='https://www.facebook.com/share/p/1Mgke8vaG8/' \
  -F confirm_public=true -F confirm_download=false

# Only after separate authorization for one selected item/format:
gh workflow run facebook-live.yml --ref <branch> \
  -F facebook_url='https://www.facebook.com/share/p/1Mgke8vaG8/' \
  -F confirm_public=true -F confirm_download=true
```

Optional `option_id` and zero-based `item_index` inputs select a server-returned option. Without them,
the harness chooses the first format for single media and refuses to choose ambiguously for a
multi-item post. The report contains original/normalized/resolved URLs, resolver trace, extractor,
media/item/format counts and safe format summaries. A confirmed download additionally records option,
item, file name, MIME/container, byte size, SHA-256 and available stream/dimension probes. Media is
deleted after verification and is not uploaded; only the sanitized JSON report is retained.

A metadata-only success is not download proof. A real result-file claim requires the separate download
run to succeed. Hosted Docker/CI success is also not production Render verification; no Render
deployment is established by this repository change.
