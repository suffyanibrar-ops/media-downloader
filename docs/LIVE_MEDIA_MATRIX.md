# MediaLift 13-phase repair and real-media verification — 15-part report

- **Report date:** 2026-12-18.
- **Branch / PR:** `arena/8304c515-media-downloader` / [PR #8](https://github.com/suffyanibrar-ops/media-downloader/pull/8), open.
- **Hosted media-evidence commit:** `4e72d19ea5e695a5034fdd3eb376b0d4150eac91` (`4e72d19`).
- **Evidence boundary:** the hosted media runs below predate the final browser-harness classification and regression-test changes in this PR. No post-fix hosted media matrix is claimed.
- **Deployment boundary:** nothing in this report merges PR #8, deploys a service, assigns a production URL, or changes YouTube production clients.

## Part 1 — Executive verdict

**Partial delivery was verified; universal platform support was not.** In the final maintained 11-case API matrix at `4e72d19`, **5 extractions and 5 downloads passed all recorded verification checks, 6 extractions failed, 0 downloads failed after successful extraction, 0 downloads completed without verification, and 0 API harness errors occurred**. The separate real-Chromium pass recorded **4 verified deliveries, 2 failed cases, and 5 not-deliverable cases**.

The two browser `failed` labels are not proof of two application delivery defects. Pinterest was left `unclassified`; LinkedIn was labeled `application_defect` even though its separate API job delivered and both UI observations displayed `RATE_LIMITED`. The old harness could miss a displayed error code when no structured terminal code was captured. The final PR change recognizes known displayed codes and classifies generic `RATE_LIMITED` as **`not_deliverable / rate_limited_origin_unresolved`**, because MediaLift admission control and upstream throttling share that code. Original hosted outcomes are preserved below, not retroactively rewritten.

The exact final Shorts/default-client diagnostic produced **0 successful extractions, 0 downloads, and 0 verified deliveries from 1 case**, with `provider_verification_challenge`. Green CI or an orchestrationally successful diagnostic is not media-delivery evidence. No production deployment or universal-support claim is justified.

## Part 2 — Scope, constraints, and acceptance standard

The application is an individual public/owner-authorized URL downloader on an explicit six-platform allowlist: YouTube, Instagram, Facebook, LinkedIn, TikTok, and Pinterest. It is not a profile/channel/search harvester, bulk archiver, credential service, or universal downloader. Candidate labels such as “photo” or “multi-photo” do not establish upstream media type when extraction fails.

No accounts, cookies, CAPTCHA solving, proxy rotation, private endpoints, PO Token provider, or verification/access-control bypass was added or used. Hosted matrix and diagnostic runs used `confirm_public=true`, `confirm_download=true`, and `require_success=false`; this permits evidence collection without hiding provider refusals. Consequently, workflow status and media success are reported separately.

An API success requires completed extraction/download plus nonempty, non-HTML stored and authorized-endpoint files, matching byte counts and SHA-256 hashes, appropriate MIME/media properties, and independent `ffprobe` readability. Every final API success has **14/14 recorded checks true**. Browser success requires exact UI format selection, a native Chromium download, independent same-job endpoint/header/byte verification, and file inspection. Cross-job API comparisons are informational, not a substitute for same-job browser evidence. Metadata-only responses, fixtures, thumbnails mislabeled as source media, historical merges, and green CI do not count.

## Part 3 — Evidence inventory and integrity

| Evidence | Hosted identity | What it establishes |
| --- | --- | --- |
| Application/deterministic CI | [run 50900349527](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50900349527), `4e72d19ea5e695a5034fdd3eb376b0d4150eac91` | All four jobs passed; E2E used the deterministic engine. |
| Maintained real-media matrix | [run 50900395216](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50900395216), job/check-run `157119114361`, `4e72d19ea5e695a5034fdd3eb376b0d4150eac91` | API step 12 and artifact upload step 15 succeeded; UI step 14 exited 1. Isolated diagnostic job `157119117359` was skipped. |
| Exact Shorts/default-client diagnostic | [run 50900399826](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50900399826), job/check-run `157119130746`, `4e72d19ea5e695a5034fdd3eb376b0d4150eac91` | Orchestration succeeded; media totals were zero. Normal matrix job `157119134044` was skipped. |

The matrix Checks API returned **14 annotations**: seven live-report chunks, six independently encoded browser-report chunks, and one step-failure annotation. Concatenating the seven live chunks and merging the six browser `results` arrays produced 11 API cases and 11 browser cases. All JSON parsed without escape repair. Recomputed browser totals matched exactly; every annotated API total field matched recomputation from the case rows.

- Raw matrix annotations SHA-256: `75238d1489805f7d8da555b359b8f9eec3a455413c7e3efff3036356421c7355`.
- Locally reconstructed, formatted API JSON SHA-256: `308d545c680290158258f6bf54784214cb4a1365c255f262c24b02c14558d28a`.
- Locally reconstructed, formatted browser JSON SHA-256: `c18f7ab93c021508df514dfb5aa4aa9e4c7d29a7dfb88e8e24da66fac18a12ba`.
- Final Shorts Checks annotations: three payloads (totals, default-client case, runtime), saved under `.runtime/audit/final-shorts-50900399826-annotations.json`.

These reconstruction hashes identify local derived files, not GitHub's artifact digests. Ignored working evidence is under `.runtime/audit/final-matrix-50900395216/`; portable source references are the hosted run/check-run links above.

| Artifact | Metadata retrieved | Content status |
| --- | --- | --- |
| Matrix `17479958491` | 156,253,699 bytes; SHA-256 `026874179f2760d86476d1b5b179fdaa066031cbba8de4d9096c7690afdc3060` | Not retrieved; no archive content is claimed. The raw job-log request also failed with blob EOF, leaving a zero-byte local file that is not evidence. |
| Shorts `17480651730` | 3,138 bytes; SHA-256 `82af892b40428384fd322d82a912760e975b167bfd37d6635b79d5f91c54e86b` | A bounded retrieval attempt failed with blob EOF; the empty ZIP was removed. Annotation evidence, not archive content, is used. |

## Part 4 — Final 11-case outcome matrix

The browser column below reproduces the **original hosted classification**. It does not silently apply the later harness fix to old evidence.

| Case | Exact original input URL | API extraction / download | API failure | Original browser result / classification | UI error evidence |
| --- | --- | --- | --- | --- | --- |
| Facebook photo | `https://www.facebook.com/photo.php?fbid=1587644152730955` | failed / not_attempted | FACEBOOK_LOGIN_REQUIRED | not_deliverable / content_or_provider_unavailable | FACEBOOK_LOGIN_REQUIRED |
| Facebook multi-photo candidate | `https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl` | failed / not_attempted | FACEBOOK_MEDIA_NOT_FOUND | not_deliverable / content_or_provider_unavailable | FACEBOOK_MEDIA_NOT_FOUND |
| Facebook video | `https://www.facebook.com/NASA/videos/890067148162282/` | failed / not_attempted | FACEBOOK_LOGIN_REQUIRED | not_deliverable / content_or_provider_unavailable | FACEBOOK_LOGIN_REQUIRED |
| Facebook Reel | `https://www.facebook.com/reel/1943984979901727` | success / success | — | success / verified_delivery | — |
| Facebook required share | `https://www.facebook.com/share/p/1Mgke8vaG8/` | failed / not_attempted | FACEBOOK_MEDIA_NOT_FOUND | not_deliverable / content_or_provider_unavailable | FACEBOOK_MEDIA_NOT_FOUND |
| Instagram post | `https://www.instagram.com/p/DE3I3_Vyg6X/` | success / success | — | success / verified_delivery | — |
| Instagram Reel | `https://www.instagram.com/reel/DeTUk4sDSp-/` | success / success | — | success / verified_delivery | — |
| TikTok video | `https://www.tiktok.com/@tiktok/video/7509169947533184287` | success / success | — | success / verified_delivery | — |
| YouTube video | `https://www.youtube.com/watch?v=jNQXAC9IVRw` | failed / not_attempted | CONTENT_UNAVAILABLE | not_deliverable / content_or_provider_unavailable | CONTENT_UNAVAILABLE |
| Pinterest Pin | `https://www.pinterest.com/pin/10825381462809760/` | failed / not_attempted | CONTENT_UNAVAILABLE | failed / unclassified | RATE_LIMITED in displayed text |
| LinkedIn post | `https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-` | success / success | — | failed / application_defect | RATE_LIMITED in displayed text |

Thus the five API successes are Facebook Reel, Instagram post, Instagram Reel, TikTok, and LinkedIn. The four verified browser deliveries are Facebook Reel, Instagram post, Instagram Reel, and TikTok. **LinkedIn is an API success only in this final run; its separate UI extraction did not deliver.** Pinterest has neither an API nor a browser delivery.

## Part 5 — Baseline, reproduction, and completed repair history

- Baseline [run 50890967067](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50890967067) at `7495899` and repeat [run 50892965815](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50892965815) at `bb31a6c` each recorded 9 cases, 6 successful extractions/downloads, and 3 failed extractions; their browser aggregates were 6 verified and 3 provider-unavailable. Neither was 9/9 delivery, and those 9-case totals are not directly comparable with the final maintained 11-case matrix.
- Exact hosted Shorts reproduction [run 50896793969](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50896793969) at `ecb37be` likewise produced zero API/browser deliveries.
- Instagram repairs covered explicit image candidates, candidate order, metadata limits, and rejection of thumbnail/static-preview substitutions. TikTok required registry, normalization, adapter, UI, and test support. LinkedIn repairs covered activity-post native routing and public short-link resolution. Facebook share resolution and Pinterest public-metadata/image fallbacks retain sanitized diagnostic evidence.
- Format/state repairs disabled yt-dlp `trim_file_name` for deep absolute paths and narrowly cleared stale `requested_formats` / `requested_downloads` before a new selection. Browser acceptance was changed to verify native bytes against the **same browser job**, rather than relying on a different API job.

These repairs are established only to the extent of their focused regressions and cited real observations; they do not prove every URL or media mode on every platform.

## Part 6 — Platform registry and format-selection boundaries

Six registry entries cover YouTube, Instagram, Facebook, LinkedIn/`lnkd.in`, TikTok, and Pinterest/`pin.it`; unsupported platforms remain rejected. The registry and user-facing copy were aligned rather than implying that every yt-dlp extractor is available.

`best` advertises concrete `137+140` MP4/H.264+AAC behavior where returned by the engine. The Opus pairing advertises `137+251` Matroska rather than mislabeling it as MP4. Dimensionless progressive `hd` retains truthful unknown-height/no-merge metadata; height-only filtering was not restored. Format labels distinguish source from converted output, and unavailable gallery entries retain their original source indexes for individual download requests.

The final matrix establishes the listed renditions only. It does not establish that every advertised quality, codec, gallery item, playlist entry, or future provider response will work.

## Part 7 — Verified API deliveries and job correlation

Final API totals: **11 cases; 5 successful extractions; 5 successful downloads; 6 failed extractions; 0 failed downloads among successful extractions; 0 completed-but-unverified downloads; 0 harness errors**. Extraction failures were `FACEBOOK_LOGIN_REQUIRED=2`, `FACEBOOK_MEDIA_NOT_FOUND=2`, and `CONTENT_UNAVAILABLE=2`; download, verification, and harness failure-category maps were empty.

| Case | Bytes | Duration | Independently inspected media | SHA-256 |
| --- | ---: | ---: | --- | --- |
| Facebook Reel | 25,272,247 | 87.893000 s | MP4/MOV; AAC/AV1; 1080×1920 | `0ba3a133c327a7c34cda436b4ec158e8473adaab1afae7682f166224171359ba` |
| Instagram post | 746,038 | Not applicable (image) | image2; MJPEG; 1080×1350 | `835a875f951d9c8586dd6b9525418715f977f9f8058d2aa9bc47e59e43199d62` |
| Instagram Reel | 8,052,811 | 43.766667 s | MP4/MOV; AAC/VP9; 1074×1908 | `8417244c07a546493d92a543efd0c8788b4f636e4a9221dc827553e2fdef84c3` |
| TikTok video | 7,524,883 | 87.879546 s | MP4/MOV; AAC/HEVC; 1080×1920 | `76ef7337586e85f559c3cf8f2456d644e41ee3fd7fa927467f611cbbd164018b` |
| LinkedIn post | 4,669,911 | 79.466009 s | MP4/MOV; AAC/H264; 1138×640 | `577fbbfa9d0a0ef64fe0edb0289c025c5fd5ff6cd14a1d3ac074c8c7b5b79b5d` |

| Case | Provider / selected format | API job | Browser job | Saved filename |
| --- | --- | --- | --- | --- |
| Facebook Reel | Facebook / `best` | `beb9e693-4d21-4fd8-8fcf-ade6a991e8b1` | `99f61120-6cde-4319-9d39-157bb2d6916f` | `1_3M_views_64K_reactions_Where_they_came_from_where_they_wen_1920p.mp4` |
| Instagram post | Instagram / `img-image-0` | `c26a0755-32c3-45df-a0a2-434d72727400` | `17f8a659-6191-40fc-ace7-d608d44ecb89` | `Video_by_nasa.jpg` |
| Instagram Reel | Instagram / `best` | `60445c42-e5d0-494e-9f82-4e4ac4145f49` | `90aa3a25-c3bf-4d15-885a-5087d2e8e70c` | `Video_by_nasa_1908p.mp4` |
| TikTok video | TikTok / `best` | `1151f70e-4df6-4be9-8486-7db455c728ef` | `58093390-fc42-4061-86f3-d7545327db4c` | `a_song_written_for_one_person_that_s_reached_millions_1920p.mp4` |
| LinkedIn post | LinkedIn / `best` | `a7daf091-eaf6-406a-9ce6-0ece94a67b89` | `not verified` | `The_Universe_is_Calling_Apply_to_Be_a_NASA_Astronaut_720p.mp4` |

For each row, stored/endpoint size, hash, MIME, and `ffprobe` checks passed. The Instagram value is a 1080×1350 JPEG source image, not a video thumbnail; its image-sequence probe duration is not presented as a video duration. LinkedIn's final API file is 4,669,911 bytes at 1138×640, H.264/AAC, SHA-256 `577fbbfa9d0a0ef64fe0edb0289c025c5fd5ff6cd14a1d3ac074c8c7b5b79b5d`.

## Part 8 — Real Chromium results and the rate-limit harness defect

The original browser report totals were **11 cases; 4 verified; 2 failed; 5 not deliverable**, with classifications `{"application_defect": 1, "content_or_provider_unavailable": 5, "unclassified": 1, "verified_delivery": 4}`. The four verified cases had the same byte counts and SHA-256 hashes as their API counterparts and passing annotated format/endpoint/hash/inspection evidence. Compact annotations contain aggregated check results, not the unread archive's full per-check/log payloads.

| Verified browser case | Browser job | Bytes | SHA-256 matches API |
| --- | --- | ---: | --- |
| Facebook Reel | `99f61120-6cde-4319-9d39-157bb2d6916f` | 25,272,247 | `true` |
| Instagram post | `17f8a659-6191-40fc-ace7-d608d44ecb89` | 746,038 | `true` |
| Instagram Reel | `90aa3a25-c3bf-4d15-885a-5087d2e8e70c` | 8,052,811 | `true` |
| TikTok video | `58093390-fc42-4061-86f3-d7545327db4c` | 7,524,883 | `true` |

Pinterest's API failed with `CONTENT_UNAVAILABLE` after Pinterest JSON HTTP 404/no usable public metadata; its later UI extraction displayed `RATE_LIMITED` and was left `unclassified`. LinkedIn's API job passed all 14 checks, but its separate UI extraction displayed `RATE_LIMITED` and was labeled `application_defect`. The compact evidence does not establish whether either generic rate limit came from provider throttling or MediaLift's own admission control.

The defect is the harness's failure to recognize the displayed code and its unsupported ownership label, not proof that LinkedIn or Pinterest delivered through the UI. The final PR change parses only known displayed error codes, preserves unknown text as unclassified, keeps generic rate-limit origin unresolved, and adds at most four sanitized API method/path/status summaries plus bounded terminal snapshots for non-success cases. A local deterministic production-UI replay with a synthetic prior API success and a separate UI `RATE_LIMITED` ended `not_deliverable / rate_limited_origin_unresolved` and exited 0 with `require_success=false`. **No hosted post-fix matrix has been run.**

## Part 9 — Unresolved API extraction and provider/access failures

| Case | Code | Retrieved technical observation | Interpretation limit |
| --- | --- | --- | --- |
| Facebook photo | `FACEBOOK_LOGIN_REQUIRED` | Generic extraction followed Facebook's login flow. | No signed-out media returned; no login/cookie bypass attempted. |
| Facebook multi-photo candidate | `FACEBOOK_MEDIA_NOT_FOUND` | Facebook post webpage returned HTTP 404. | Availability and upstream media type remain unknown. |
| Facebook video | `FACEBOOK_LOGIN_REQUIRED` | Facebook reported no accessible signed-out video/login requirement. | No signed-out video returned; the provider's cookie suggestion was not followed. |
| Facebook required share | `FACEBOOK_MEDIA_NOT_FOUND` | Facebook resolver/extractor returned HTTP 404. | The exact share URL remained undeliverable; no target media type is inferred. |
| YouTube video | `CONTENT_UNAVAILABLE` | Player responses asked for signed-in bot verification. | Verification boundary retained; no cookies or CAPTCHA/access bypass. |
| Pinterest Pin | `CONTENT_UNAVAILABLE` | Pin JSON returned HTTP 404; public HTML fallback found no usable Open Graph, Twitter-card, or JSON-LD media URL. | Original extractor and fallback outcomes are retained; later UI rate limiting is separate evidence. |

No media file, byte count, dimensions, duration, or hash is claimed for these failed extractions. These responses do not prove deletion, privacy, region blocking, or universal unavailability. Provider responses can vary between runs, and reproducibility or a universal root cause is not inferred from one final matrix.

## Part 10 — YouTube Shorts and client diagnostics

Final [run 50900399826](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50900399826) tested `https://youtube.com/shorts/MLKV4qrwCBA` with the production `default` client at `4e72d19`. Its isolated job succeeded orchestrationally in 41 seconds but recorded **1 case, 0 successful extractions/downloads/verified deliveries, 1 failed extraction, and 0 harness errors**. Classification was `provider_verification_challenge`; error `CONTENT_UNAVAILABLE`, retryable `false`, download `not_attempted`, `formatIds: []`, duration 1,809 ms.

The sanitized provider text was `Sign in to confirm you’re not a bot. This helps protect our community.` Observed evidence included `PO Token Providers: none`, `tv samsung` config/player requests, and `visionos` player requests. Runtime evidence recorded yt-dlp `2026.12.12`, EJS `0.9.0`, curl-cffi `0.13.0`, Python `3.11.18`, Node `22.24.0`, and system FFmpeg/ffprobe. The harness added no PO Token provider, cookies, or verification bypass.

Earlier controls also failed to deliver: [run 50897758447](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50897758447) tested `mweb,web_safari,android_vr` against the watch URL for `MLKV4qrwCBA` (0/3, all verification challenge); [run 50898030068](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50898030068) tested the default client against `jNQXAC9IVRw` (0/1, same challenge). These observations do not justify changing production clients. A separate local Shorts probe failed on TLS/SSL EOF before player extraction; that sandbox/network failure is inconclusive and is not substituted for hosted provider evidence.

Official yt-dlp [PO Token guidance](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide) and [extractor documentation](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#youtube) describe client/session-bound expiring tokens and rate-limit behavior, not universal availability. No third-party provider or bypass was adopted.

## Part 11 — Diagnostic, retry, serialization, and harness hardening

Commit `4e72d19` centralized diagnostic sanitization through `media_core.diagnostics.sanitize_diagnostic`, including the YouTube verification script; bounded redaction in server/worker/job/health paths; preserved independent extraction/download retry boundaries; and handled zero-bitrate probe metadata without treating it as a missing file. Blanket URL redaction and over-broad sensitive-line consumption were rejected because they erased useful Facebook evidence or consumed subsequent fields.

The final PR adds two focused regressions: a raw-SQL legacy SQLite row proves JSON-text `outputInfo` is parsed before `toJobDto` and returned in `file.info`; probe bitrate `0` remains accepted while `-1` is rejected. No speculative DTO production rewrite was needed. The browser harness now recognizes known displayed terminal codes for extraction and download, classifies generic `RATE_LIMITED` without guessing its origin, retains Facebook-specific provider classification, and emits bounded sanitized API evidence. Unknown codes remain unclassified rather than being guessed.

## Part 12 — Final local deterministic verification

| Check | Result |
| --- | --- |
| Python services | **325 passed** |
| Vitest | **177 passed in 16 files** |
| Fail-closed browser media/classification checks | **8/8 passed** |
| ESLint, strict TypeScript, production Next.js build, compileall, diff check | Passed |
| Configuration validation | **0 errors**; two expected local warnings for unset `CLIENT_HASH_SALT` and unbootstrapped local yt-dlp runtime |
| Isolated production SQLite lifecycle | **56/56 passed** |
| Deployment probes with real media disabled | **10/10 passed** |
| Local Chromium | **21 passed, 1 opt-in real-media test skipped** |
| Deterministic production-UI rate-limit replay | Passed; non-deliverable/origin-unresolved, diagnostic exit 0 |

These are local working-tree results; hosted CI for the latest PR head is tracked separately on PR #8. The hosted CI in the next part is specifically for media-evidence commit `4e72d19`. Local Chromium reported `158.0.8127.0`, while Playwright dry-run identified Chrome 161/build 1260; local browser symlinks and ephemeral `/tmp/al2023/lib` NSS/NSPR libraries were required. That environment difference is disclosed rather than presented as portable hosted-browser evidence. Fixture, SQLite, deployment-probe, and Chromium success does not establish external-provider availability.

## Part 13 — Hosted CI and deployment reality

At media-evidence SHA `4e72d19`, [CI run 50900349527](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50900349527) concluded `success`: Web `157118948843`, Engine `157118948037`, E2E `157119579021`, and Docker `157118948629`. E2E explicitly used the deterministic engine; this is application/deterministic CI, not real-provider delivery evidence or CI for the latest PR head.

Render's official [compute-plan documentation](https://render.com/docs/compute-plans) validates only the Blueprint field `plan: 1c-2g` as 1 CPU/2 GB RAM, equivalent to legacy `standard`. It does not validate a deployment, persistent disk, outbound provider access, or a production domain. No Render, Fly.io, VPS, or other hosting deployment was authorized or created; no production URL exists in this workspace. Docker image smoke success and manifest inspection are not deployment evidence. PR #8 remains open and unmerged.

## Part 14 — Historical comparisons and remaining evidence limits

Earlier LinkedIn controls are retained rather than erased: a native control delivered 5,752,345 API bytes at 1280×720 and 4,669,911 browser bytes at 1138×640, both readable H.264/AAC MP4. API/browser byte, hash, and filename comparisons were false while MIME matched; that was recorded as rendition variability, not counted as a harness failure. An earlier required LinkedIn short-link control delivered 77,749 bytes and is historical evidence only. The final LinkedIn API observation is the 4,669,911-byte file listed above; it is not represented as a final browser delivery.

Historical live failures `50830898733` and `50823130283` at `d6877729240692e4e9955da21b613ea81550e44e` remain undiagnosed against current main and are not counted as current-pass evidence. Repeated GitHub raw-log/artifact downloads have failed with blob EOF. The final large matrix archive and final Shorts archive contents remain unread; compact Checks annotations are the evidence used here. No unretrieved log, trace, screenshot, or per-check artifact content is quoted.

The local `.runtime/bin/ffmpeg` is an old 2018 static build, not deployed FFmpeg. Hosted media verification used the workflow's matched apt FFmpeg/ffprobe. Single-run observations do not establish reproducibility, future availability, universal provider behavior, or the origin of generic rate limits.

## Part 15 — Go/no-go decision and remaining actions

**Go for PR review as a hardened single-public-link downloader with explicitly partial verified support. No-go for a universal-downloader claim or a “completely working production service” claim.** The exact final evidence is 5/11 verified API deliveries, 4/11 verified browser deliveries in the original browser report, 6 failed API extractions, and 0/1 delivery in the exact final Shorts diagnostic.

The latest PR-head CI result is maintained separately on PR #8 rather than embedded here as a moving target. Further work requires: (1) an explicit owner confirmation before any bounded post-cool-down live matrix that validates the harness fix and captures rate-limit origin evidence, rather than immediately hammering providers; (2) keeping the six failed API cases and exact Shorts challenge as non-deliveries unless new public evidence changes them; and (3) owner-authorized hosting, persistent POSIX storage, outbound access, an HTTPS origin, and real deployment acceptance for every advertised platform/media mode before producing a production URL.

No merge, deployment, YouTube production-client change, credential/cookie import, CAPTCHA solving, proxy rotation, private endpoint, PO Token provider, or verification bypass is part of this completion.
