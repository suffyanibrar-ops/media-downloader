# Current full-repository audit and repair inventory

- **Audit date:** 2026-12-18.
- **Branch:** `arena/8304c515-media-downloader` (`pr_open`).
- **Audited tree:** `cf98c6bbd061d5248ce19981a3cc3ed5518fd9b2` (`origin/main`, merged PR #8), 191 tracked files.
- **Status:** H1–H5, M1–M3, and L1–L6 are implemented with focused pre/post-fix evidence. Final deterministic, production-build, SQLite, and Chromium gates are green. A post-repair hosted real-media matrix has not yet run, so real-media acceptance remains unproven.
- **Evidence rule:** deterministic fixture/helper results, code-confirmed contract violations, hosted provider outcomes, and unproven leads are listed separately. A green workflow or fixture is not real-media acceptance.

## 1. Repository coverage and baseline

The audit covered the Python URL/SSRF boundary, platform normalization, yt-dlp adapters, format generation, normalization, Open Graph fallback, direct/native downloads, FFmpeg verification, CLI protocol, Next.js API routes, embedded SQLite jobs, worker/retry/cancellation/cleanup, file/range delivery, browser validation/selection/result rendering, capabilities/health, deterministic tests, live API/Chromium harnesses, CI/manual workflows, deployment manifests, migrations, scripts, and documentation. Binary fonts/icons and generated migration snapshots were inventoried but are not repair targets.

| Check | Baseline result | Evidence boundary |
| --- | --- | --- |
| `npm run test:py` | 325 passed | Deterministic Python suite at `cf98c6b`; not provider evidence. |
| `npm test` | 177 passed in 16 files | Deterministic Vitest suite at `cf98c6b`. |
| Main CI run `50904937189` | Successful | Hosted application/deterministic CI at `cf98c6b`. |
| Real-media run `50906415539` | Workflow `success`; Production API/browser job succeeded; isolated YouTube skipped | Diagnostic used `require_success=false`; workflow success is not delivery acceptance. |

Preserved local evidence:

- `.runtime/audit/baseline-50906415539/live-report.json`, SHA-256 `c4c127f5c41626706a30c968f294b8ca1cdae3f05c2018eb2c3ef9f43c6a9272`.
- `.runtime/audit/baseline-50906415539/browser-report.json`, SHA-256 `0b2b36c389c1cb41936d4730a39ac5c5059fb7996213b7cdf996d496b793fdbd`.
- `.runtime/audit/current-cf98c6b/reproductions.json`, SHA-256 `60cb30294154eb1811be97d0863b687cd98a2b45c9409a05b9304ab4e387eb78`.
- `.runtime/audit/current-cf98c6b/pinterest-native-source.txt` records the installed yt-dlp Pinterest implementation inspected during triage.

Git state at the start of this inventory: local HEAD and `origin/main` were `cf98c6b`; `origin/arena/8304c515-media-downloader` was `f8110cdabfad1608c6dce9e3b29b2f1c5b1ff399`; the local branch was one merge commit ahead and the tracked worktree was clean. Reconcile/push without force after the repair; do not rewrite the merged history.

## 2. Hosted real-media baseline (pre-repair; not a post-fix result)

Run `50906415539` reconstructed from compact Checks annotations because artifact/log blob retrieval failed. API: 8 cases, 5 verified deliveries, 3 extraction non-deliveries, 0 harness errors. Chromium: 5 verified, 3 not deliverable, 0 failed.

| Case | Hosted outcome |
| --- | --- |
| Required Pinterest `https://www.pinterest.com/pin/10825381462809760/` | `CONTENT_UNAVAILABLE`; native metadata HTTP 404 and public fallback had no usable media URL. No download attempted. Provider/content unavailability, not a proven app regression. |
| Required LinkedIn `https://lnkd.in/p/dgg5W8Af` | API and Chromium delivered option `img-og-0`: 912,535 bytes, SHA-256 `a271059374cd096860c52e0e0510fe9b4869179939b68f9bd1d21e80b5dc783e`, actual GIF 800×800, 5.01 s, endpoint bytes/hash/MIME matched. UI label said `Source resolution · JPG`; this is a metadata/label lead, not a failed byte delivery. |
| Required YouTube Short `https://youtube.com/shorts/MLKV4qrwCBA` | `CONTENT_UNAVAILABLE`: signed-in bot verification. No download or bypass. |
| YouTube control `https://www.youtube.com/watch?v=jNQXAC9IVRw` | Same hosted verification challenge; no delivery. |
| Instagram `https://www.instagram.com/p/DE3I3_Vyg6X/` | Verified JPEG, 746,038 bytes, 1080×1350, option `img-image-0`. |
| Facebook `https://www.facebook.com/reel/1943984979901727` | Verified MP4, 25,272,247 bytes, AV1 1080×1920 + AAC, option `best`. |
| LinkedIn NASA control | Verified MP4, 5,752,345 bytes, H.264 1280×720 + AAC, option `best`. |
| TikTok `https://www.tiktok.com/@tiktok/video/7509169947533184287` | Verified MP4, 7,524,883 bytes, HEVC 1080×1920 + AAC, option `best`. |

Exact job IDs, probes, hashes, and per-check evidence remain in the two preserved reports. Historical runs and `docs/LIVE_MEDIA_MATRIX.md` describe older trees and are not current acceptance results; that document also has stale PR/deployment status.

## 3. Current repair and verification status

| Finding | Current status |
| --- | --- |
| H1–H2 Pinterest/browser source indexes | Repaired; noncontiguous gallery UI, worker, SQLite, and Chromium regressions pass. Production raw-entry indexing remains unchanged. |
| H3 MIME/container acceptance | Repaired with mirrored Python/TypeScript harness coverage and real-file expected/cross-label probes. |
| H4 stage/code failure ownership | Repaired; extraction, download, API-delivery, provider, and harness outcomes are distinguished. |
| H5 exact entries/collections | Exact required URLs are maintained; deterministic noncontiguous-gallery and bounded-playlist coverage passes. Hosted collection delivery is not claimed. |
| M1 direct-output suffix/MIME | Repaired; direct-download/file-route regressions and real MP4/MKV/WebM probes pass. |
| M2 per-item Open Graph metadata | Repaired with ordered structured-property fixtures. |
| M3 LinkedIn GIF labeling | Repaired; extensionless-GIF offer, label, filename, MIME, bytes, and browser regressions pass. |
| L1–L2 lifecycle redaction/residuals | Repaired with shared fenced cleanup, cancellation ownership, raw-state assertions, and restart coverage. Two additional result-race regressions proved and fixed departed-owner retention when cancellation wins before extraction commit or the download row check. |
| L3 merge-timeout propagation | Repaired and covered at the Node→Python boundary. |
| L4–L5 URL parity | Repaired with mirrored scheme-port and generic-query tests. |
| L6 configured-host prevalidation | Repaired with authoritative allowed/unconfigured/lookalike/credentialed-host Chromium coverage. |
| Truncated ISO `ftyp` | Repaired in production Python, live-matrix Python, and browser node parsers; declared boxes beyond the available prefix now fail closed before brand acceptance. |
| AVIF/HEIC brand validation | Repaired with bounded compatible-brand parsing; valid `mif1`+`avif`, missing hints, non-ISO, and wrong-major-brand cases are covered. |

Final local evidence on the repaired tree is under `.runtime/audit/current-cf98c6b/final-*`: **350 Python tests, 200 Vitest tests/18 files, 25 node harness tests**, compileall/ESLint/TypeScript/production build exit 0, **57 SQLite checks/0 failures**, and **25 Chromium tests passed/1 opt-in real-YouTube test skipped**. These are local results, not a new hosted verdict.

The deterministic gallery fixture uses small checked-in real H.264/AAC MP4 and AAC M4A samples, padded to stable 69,632-byte outputs; deterministic CI needs no FFmpeg/FFprobe installation. The final Vitest, SQLite, and Chromium runs deliberately used invalid media-tool paths and still passed. Chromium verifies the actual native download against fixture SHA-256 `4b4dede9611b77fc8a9484f05d0f661a45c757d74f4c88d66e6f501ccc52b284` and independent file-endpoint bytes/hash. SQLite verifies the actual gallery M4A size and SHA-256 `dbdef809ed1bd09ce44272818b1d4e6724bb24d75d54f9dc9fa2f5ef8b5e01d0`. Separate local FFprobe inspection of those actual downloads passed: the Chromium MP4 has H.264 1280×720 video plus AAC audio and `isom`; the SQLite M4A has audio-only AAC and major brand `M4A `; both report two seconds and 69,632 bytes. Evidence is in `final-native-download-probes.txt` and `final-native-download-probes.json`. Fixture-supplied `outputInfo` remains stub envelope data, not independent decodability evidence. These results establish real-container fixture integrity through the application stack, not real provider delivery or hosted acceptance.

The cancellation result-race reproduction is preserved in `pre-fix/cancellation-result-race.txt` (2 failed/7 passed); the focused post-fix lifecycle run passed 32 tests in `post-fix-cancellation-result-race.txt`.

## 4. Original confirmed-defect inventory (historical repair specification)

The following records the reproduced baseline defects and intended minimal repairs. The table above records their current implementation status; this section is retained to preserve the original reproduction and scope decisions.

Priority order was correctness of acceptance evidence first, then delivery/metadata correctness, lifecycle/configuration, and URL parity. Each retained item required a pre-fix failing regression or an explicit deterministic reproduction, a minimal architecture-preserving patch, and a post-fix pass. The initial hyphenated-stream probe was invalid because it paired `kind=video` with an audio-only selector; that separate `_expected_streams` lead was withdrawn, not the direct-output suffix/MIME defect recorded as M1 below.

### A. Acceptance harness correctness

| ID | Finding and reproduction | Required minimal repair / acceptance test |
| --- | --- | --- |
| H1 | **Pinterest live helper confuses compact position with raw source index.** `scripts/test-pinterest-live.py::_select_download` uses `items[item_index]` and defaults a single item to `0`, although public `items[]` is compacted and each item/format retains its source `index`/`itemIndex`. Reproduced with source indexes `[1,3]`: request `1` returned `('e3-img', 1)` instead of `('e1-img', 1)`; request `3` was rejected. | Select by `item.index`, validate the selected format’s `itemIndex`, and return that original index. Add unavailable/null/noncontiguous and single-item-source-index-nonzero cases to `services/tests/test_pinterest_live.py`. Keep the production adapter’s raw `entries[item_index]` unchanged. |
| H2 | **Chromium matrix indexes compact `uiItems[]` with a source index.** In `scripts/verify-browser-matrix.mjs`, `activeItemIndex` is taken from `selectedFormat.itemIndex` and used for `uiItems[activeItemIndex]`. The UI correctly uses compact positions for `activeItem` state/array access but original source indexes for `#gallery-tab-${item.index}` IDs; the download payload also needs the source index. A gallery with returned source indexes `[1,3]` therefore selects the wrong format metadata or throws even though the tab ID itself is source-based. | Extract a pure helper that maps a requested source `itemIndex` to a compact UI position by `mediaItem.index`, selects formats from that compact position, retains the source index for the tab ID/correlation, and never uses the source index as an array offset. Add node tests with unavailable/noncontiguous entries and a deterministic production-UI replay. |
| H3 | **MIME acceptance is too broad for known container/signature mismatches.** Python `mime_matches` accepts any `video/*`/`audio/*` for generic ISO-base-media and any video/audio MIME for Matroska/WebM; JS `mimeMatchesInspected` similarly checks only broad type plus stream presence for non-images. A WebM/MP4 or audio/video container mislabel can pass. | Compare inspected `format_name`, codecs/stream kinds, magic, declared MIME, selected kind, and expected container where knowable. Keep unknown formats fail-closed. Extend both Python and node harness tests with explicit MP4/WebM/Matroska and audio-only cases; do not weaken the existing PNG-as-JPEG rejection. |
| H4 | **Terminal classification ignores operation stage and overclaims ownership.** `classifyTerminalCode` has no extraction/download context; generic extraction/engine/format/FFmpeg codes become automatic `application_defect`, while provider/content codes become automatic non-deliveries even if a separate API job delivered. This can hide an app regression or blame the provider without evidence. | Pass observed stage and independent API/UI evidence into classification. Distinguish verified delivery, provider/content non-delivery, transient/unresolved extraction failure, application delivery defect, and harness defect. Add stage/code/API-delivery matrix tests; preserve ambiguous generic `RATE_LIMITED` as origin-unresolved. |
| H5 | **Required exact URLs and collection modes are absent from the maintained default matrix.** `DEFAULT_CASES` lacks required LinkedIn `https://lnkd.in/p/dgg5W8Af` and YouTube Short `https://youtube.com/shorts/MLKV4qrwCBA`; no default case proves noncontiguous gallery selection or bounded playlist behavior. Current five deliveries are all single media. | Add the two exact required URLs without deleting existing controls. Add stable public collection candidates only after source verification; if provider access fails, report that honestly. Add deterministic noncontiguous-gallery and bounded-playlist harness cases regardless of provider availability. Do not claim unrun collection coverage. |

### B. Media/metadata correctness

| ID | Finding and reproduction | Required minimal repair / acceptance test |
| --- | --- | --- |
| M1 | **Direct Open Graph video output keeps guessed container/MIME after probing.** `_execute_direct_download` corrects image extensions using inspected bytes but not video/audio extensions. It builds `final_path` and MIME from the URL-derived `ext` before/after `describe`; Node validates envelope against that same guessed suffix, not independent container metadata. This can deliver correct bytes with a false filename/MIME. | Derive a bounded container/extension from ffprobe format/streams, reconcile or remux when safe, and make filename, envelope container, MIME, and actual suffix agree. Add direct-video fixtures for extensionless URLs and MP4/WebM/Matroska mismatches, plus Node trust-boundary tests. |
| M2 | **Open Graph structured dimensions are associated globally, not per media item.** Reproduced with two `og:image` entries sized 800×800 and 1200×600: both parsed as 800×800. `parse_page_metadata` applies `first("og:image:width")` to every image; videos have the analogous issue. Unknown extensions also default to JPG, explaining how a correct GIF delivery can be labeled JPG. | Parse Open Graph structured properties in document order and associate each width/height/type with the correct preceding media URL; keep independent JSON-LD dimensions. Add multi-image/multi-video ordered fixtures and extensionless GIF/video cases. Verify labels against inspected output without treating thumbnails as source media. |
| M3 | **The required LinkedIn GIF exposes the combined metadata risk.** Hosted bytes were GIF and endpoint MIME was correctly `image/gif`, while the selected UI label said JPG. This is not evidence of byte corruption, but M1/M2 can make source labels and non-image deliveries untruthful. | Preserve the hosted hash/byte result as a control. Add a deterministic GIF-with-no-extension regression covering offered label, downloaded suffix, envelope MIME/container, endpoint headers, and browser inspection. |

### C. Lifecycle, configuration, and URL contracts

| ID | Finding and reproduction | Required minimal repair / acceptance test |
| --- | --- | --- |
| L1 | **Immediate DELETE cleanup marks rows cleaned without redacting them.** `src/app/api/v1/jobs/[jobId]/route.ts` calls `removeJobFiles` then sets only `cleanedAt` for a ready job. Media/source/selected format/progress and other fields remain in SQLite and DTO responses. The adjacent `previousStatus === "failed"` branch is unreachable because `cancelJob` rejects failed terminal jobs before returning. | Introduce one shared, fenced terminal-cleanup operation used by DELETE and scheduled cleanup. Test ready cancellation, already-cancelled idempotency, active-worker fencing, and terminal failed/expired behavior through the real route and SQLite. |
| L2 | **Scheduled cleanup leaves residual file/error metadata.** `runCleanup` clears media, selected format, progress, stored path, filename, output info, and URLs, but not `errorDetail`, `fileSize`, or `mimeType`; its `cleanedAt IS NULL` selection also cannot repair rows incorrectly marked cleaned by L1. | Clear all file/error/diagnostic fields required by the retention contract, make cleanup idempotent, and add raw-SQL assertions for every sensitive/residual column after repeated cleanup. Do not delete completed files before their documented expiry. |
| L3 | **Merge timeout configuration does not cross the Node→Python boundary.** Python reads `MEDIA_MERGE_TIMEOUT_SECONDS` for merge/convert/remux, but `src/server/engine.ts::engineEnv` does not propagate it. An operator’s setting therefore silently falls back to Python’s default. | Propagate the bounded setting through the existing environment allowlist and test the actual spawned CLI environment/FFmpeg timeout behavior. Keep the outer download timeout as the independent hard ceiling. |
| L4 | **Scheme-default port validation is wrong in both runtimes.** Python `ALLOWED_PORTS={None,80,443}` accepts HTTP:443 and HTTPS:80 despite its scheme-default contract; reproduced with `check_url(..., resolve_dns=False)` accepting both. TypeScript independently allows either port for either scheme. | Require no explicit port, HTTP:80, or HTTPS:443 only; reject cross-scheme ports before DNS/network. Add mirrored Python/Vitest cases, including redirect targets and generic hosts. |
| L5 | **Generic-host normalization drops the query in TypeScript.** `validateMediaUrl` returns `${url.protocol}//${url.host}${url.pathname}` for `Platform.GENERIC`, while Python `_clean` preserves the query. Signed/meaningful generic media URLs can therefore be changed before submission. | Preserve the validated query (and only the validated query) in the generic normalized URL; add parity cases with meaningful and tracking parameters. Do not log or persist credentials/tokens in diagnostics. |
| L6 | **Configured `MEDIA_EXTRA_HOSTS` are not honored by downloader prevalidation.** API extraction passes `extraHosts()`, but `downloader.tsx` calls `validateMediaUrl` without them in apply/submit/paste paths and submits the raw URL. A valid opt-in generic host can be rejected in the browser before the authoritative API sees it. | Supply only the configured public host names through the existing capabilities/diagnostic flow, or remove the duplicated authoritative allowlist decision while retaining immediate structural feedback. Add route/capabilities and downloader tests for allowed, unconfigured, and lookalike hosts. Keep Python DNS/SSRF validation authoritative. |

## 4. Leads explicitly not approved for speculative repair

- **Withdrawn `_expected_streams` hyphen claim:** the selector regex already includes hyphens, and the initial `audio-main` probe incorrectly used `kind=video` for an audio-only format. Its `(True, True)` result followed the declared kind and did not reproduce a valid offered-format defect. No `_expected_streams` change is authorized without a new valid selector/kind reproduction.
- **Production raw gallery indexing is intentional and currently covered.** `normalize.py` preserves raw entries/source indexes; public `items[]` is compacted; `result-panel.tsx` uses compact positions for `activeItem`/array access and source indexes for tab IDs; `media-validation.ts` checks format `itemIndex` against item source `index`; `worker.ts` sends `selected.itemIndex`; `engine.ts` emits `--item-index`; `extractors.py` uses raw `entries[item_index]` and one-based `playlist_items`. Existing tests prove source indexes `[1,3]`. **Do not change `entries[item_index]` to compact indexing.** H1/H2 are consumer/harness defects, not justification for an adapter rewrite.
- **Pinterest external embeds / `url_transparent`:** installed yt-dlp returns external embeds transparently and native video/HLS formats, not native image formats. No current hosted case reproduced an external-embed or HLS failure. Build a deterministic adapter fixture and a real public control before changing fallback or host policy.
- **LinkedIn `/posts/` slug mismatch:** the latest installed `LinkedInIE.suitable` check accepted the required `-share-<id>-<suffix>` URL and rejected a suffixless activity form. The earlier claimed deterministic mismatch was not reproduced. Do not rewrite LinkedIn normalization/resolution based on that old commentary.
- **Direct file streaming:** the route uses fresh `stat` plus `createReadStream` and declares `Content-Length`, but no received-byte counter was found. Existing route tests prove normal/range bytes and acceptance compares complete hashes. Treat mid-stream mutation/short-read detection as a hardening lead requiring a deterministic fault-injection reproduction, not a claimed current failure.
- **Local provider TLS/SSL EOF:** local Pinterest, LinkedIn, and YouTube probes failed before useful extraction; LinkedIn curl returned HTTP `000`/SSL syscall. These are sandbox/network outcomes, not provider or application defects. Hosted outcomes above are the valid real-provider baseline.
- **CDN policy:** public CDN hosts are normal for direct media. Do not invent a restrictive CDN allowlist. Existing public-DNS, redirect revalidation, host allowlist, size, timeout, and SSRF checks remain mandatory.
- **Generic `RATE_LIMITED`:** remains ambiguous between MediaLift admission control and upstream throttling. Do not assign an origin without stage/request evidence.
- **Artifact retrieval:** hosted artifact `17484125849` and job-log retrieval failed with EOF; compact annotations are the preserved evidence. Do not quote unread traces/screenshots/logs or regenerate evidence from stale scripts.

## 5. Repair and acceptance sequence

1. Land this inventory and preserve the baseline artifacts/hashes.
2. Add focused failing regressions for H1–H5, M1–M3, and L1–L6; run them against the unmodified implementation and record the expected failures. Keep each patch limited to its reproduced contract.
3. Implement minimal fixes without changing the six-platform/public-only/no-bypass architecture or raw gallery source-index contract.
4. Run focused tests, then `npm run test:py`, `npm test`, browser media/classification node tests, lint, strict typecheck, production build, compileall, SQLite lifecycle, deployment probes, and deterministic Chromium E2E. Use the working local Chromium at `.runtime/browser-acceptance/chromium-tmp/chromium` with `/tmp/al2023/lib` only as a disclosed local environment detail.
5. Run deterministic production-UI gallery/playlist replays with unavailable and noncontiguous entries; verify exact selected source index, requested format, native bytes, endpoint bytes/hash, filename, MIME/container, and independent ffprobe result.
6. Dispatch a bounded hosted real API+Chromium matrix containing all exact required URLs and controls. Use explicit public/download confirmation; keep `require_success` semantics visible. Report every provider refusal separately and never convert it into a pass. A post-repair hosted run is required before claiming real-media repair acceptance.
7. Inspect the final diff and working tree, update current evidence/docs without erasing historical results, reconcile `origin/main` and the tracked remote branch without force, run hosted CI on the final head, and push only `arena/8304c515-media-downloader`.

**Current acceptance verdict:** repairs are implemented and deterministic/local production gates are green; hosted real-media acceptance is **not yet accepted**. The preserved baseline proves five real deliveries and three provider/content non-deliveries in the eight-case pre-repair hosted run. A fresh post-repair hosted API+Chromium matrix is still required to reconcile every maintained URL and control. Neither local nor hosted evidence proves universal platform support or production deployment readiness.

### Follow-up on PR #9

Hosted matrix [51078110606](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/51078110606) on `a46ec3e` reported 15 API cases: eight extractions, six verified file deliveries, one metadata-only playlist, seven extraction failures, and one download failure. The API harness reported zero errors. The Chromium step failed without a recoverable case report; its cause remains unknown. CI on that head does not validate the follow-up changes.

The failed `linkedin_required_short` download had selected `img-og-0`. A deterministic regression reproduces the legacy provider refresh failing before use of the selected image. The repaired path stores the selected OpenGraph source privately, validates it again at download time, and passes it to the engine through a mode-0600 request file rather than argv. Public DTOs omit this metadata, and direct fetches retain URL and redirect validation. The real-worker fixture verifies both legacy video and pinned GIF completion without network access. This is not a fresh hosted LinkedIn delivery.

Browser reporting now falls back to bounded annotations with an artifact pointer. An invalid Chromium executable replay produced a failing exit status, an error annotation, and a report explicitly recording that no UI cases ran. Neither regression establishes the cause of the earlier hosted Chromium failure.

Local evidence: 356 Python tests, 205 Vitest tests, 30 Node harness tests, lint, typecheck, production build, compile checks, 57 SQLite checks, and 25 deterministic Chromium passes with one opt-in live-media skip. Hosted acceptance remains pending on the follow-up head.

### Shared queue admission and API evidence follow-up

Baseline `32d9378` contains the yt-dlp final-output fix. Hosted Chromium on the underlying repair commit in [51101212801](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/51101212801) verified seven files: Instagram post, Reel and carousel; Facebook Reel; LinkedIn post and `lnkd.in` short link; and TikTok video. Both exact YouTube IDs reached signed-out verification, and the Pinterest Pin did not deliver. The YouTube playlist result was metadata only. The API step exited 1 without case annotations; the log archive was inaccessible, so the exit cause is unconfirmed.

Two independent defects were confirmed in code: both mutation routes could persist work after a swallowed worker startup failure (or with the worker disabled), and the API acceptance reporter deliberately threw when the annotation quota was exceeded. Queue admission now checks the running local worker before either mutation and returns 503 when unavailable. API annotations now degrade to per-case outcomes or numeric totals with an artifact pointer, without changing acceptance status. Neither change bypasses providers or establishes the cause of the user's Render failures.

Local follow-up: 358 Python tests, 208 Vitest tests, lint, typecheck and production build pass. Embedded SQLite lifecycle passed 57 checks, including restart and file delivery. Chromium passed 26 tests with one opt-in live skip; deterministic fixture tests are not provider evidence. Docker was unavailable locally. The reported Render host failed TLS from this sandbox; deployed SHA, dashboard events, worker logs and persistent-disk state remain unverified.
