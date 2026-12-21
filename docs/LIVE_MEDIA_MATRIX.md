# Real public-media acceptance matrix

## Verdict

**Five of the 11 original URLs were verified end to end in the final same-run matrix; six remain undeliverable in the signed-out production path.** This is a result for these exact URLs and this code, not a universal platform-support claim.

Final code under test: `ab15fb87b0d98000573e5fac398b09daad06bf5e` (`ab15fb8`). Final evidence: [run 50866116201](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50866116201), job/check-run `157000516698`.

| Final measurement | Count |
| --- | ---: |
| Original URLs tested | 11 |
| Successful metadata extractions | 5 |
| Fully verified API downloads | 5 |
| Fully verified native Chromium downloads | 5 |
| Failed extractions / not deliverable in the UI | 6 |
| Failed downloads among successful extractions | 0 |
| Completed but unverified downloads | 0 |
| Harness errors | 0 |

The workflow was intentionally run with `require_success=false` so provider-restricted cases could be recorded without hiding them. Its green workflow status means the diagnostic harness completed; **the 5/11 media result above comes from the reconstructed case evidence, not from workflow status**.

## Evidence standard and scope

A success counts only when all of the following happened against the exact original input URL:

1. The real production Next.js API extracted metadata and completed a download.
2. The stored file and authenticated file endpoint were nonempty and non-HTML.
3. Stored and endpoint byte counts and SHA-256 hashes matched each other and the API report.
4. Independent `ffprobe` inspection succeeded at both locations and agreed with the reported MIME/media properties.
5. The real UI showed the formats, selected the API-tested format, reached completion, and triggered Chromium's native download event.
6. The browser-saved file had the expected filename, byte count, and SHA-256; it was non-HTML, readable by `ffprobe`, matched both API locations, and was deleted after inspection.

Every successful case passed all **14 API/file checks** and all **12 browser checks**. Metadata-only responses, mocked downloads, thumbnails mislabeled as source photos, historical merges, and green CI do not count.

Testing used an isolated production build in hosted GitHub Actions, including its real API, SQLite job store, file endpoint, UI, and Chromium. This is not evidence for an undeployed Render instance. No accounts, cookies, CAPTCHA solving, proxy rotation, or access-control bypass was used.

## All original URLs: final outcome

| Case | Exact original input URL | Final result |
| --- | --- | --- |
| Facebook photo | `https://www.facebook.com/photo.php?fbid=1587644152730955` | Failed extraction: `FACEBOOK_LOGIN_REQUIRED` |
| Facebook multi-photo candidate | `https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl` | Failed extraction: `FACEBOOK_MEDIA_NOT_FOUND` |
| Facebook video | `https://www.facebook.com/NASA/videos/890067148162282/` | Failed extraction: `FACEBOOK_LOGIN_REQUIRED` |
| Facebook Reel | `https://www.facebook.com/reel/1943984979901727` | **Verified API + Chromium delivery** |
| Facebook required share | `https://www.facebook.com/share/p/1Mgke8vaG8/` | Failed extraction: `FACEBOOK_MEDIA_NOT_FOUND` |
| Instagram post | `https://www.instagram.com/p/DE3I3_Vyg6X/` | **Verified API + Chromium delivery** |
| Instagram Reel | `https://www.instagram.com/reel/DeTUk4sDSp-/` | **Verified API + Chromium delivery** |
| TikTok video | `https://www.tiktok.com/@tiktok/video/7509169947533184287` | **Verified API + Chromium delivery** |
| YouTube video | `https://www.youtube.com/watch?v=jNQXAC9IVRw` | Failed extraction: `CONTENT_UNAVAILABLE` |
| Pinterest Pin | `https://www.pinterest.com/pin/10825381462809760/` | Failed extraction: `CONTENT_UNAVAILABLE` |
| LinkedIn post | `https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-` | **Verified API + Chromium delivery after native-routing fix** |

For failed cases, the candidate labels do not establish the upstream media type. No media file, dimensions, duration, or hash is claimed for them.

## Verified delivered media

All values below are from final run `50866116201`, not copied from an earlier run.

| Case | Saved filename | Inspected media | Bytes | Duration | SHA-256 |
| --- | --- | --- | ---: | ---: | --- |
| Facebook Reel | `1_3M_views_64K_reactions_Where_they_came_from_where_they_wen_1920p.mp4` | MP4/MOV; AV1 video 1080×1920 + AAC audio | 25,272,247 | 87.893000 s | `0ba3a133c327a7c34cda436b4ec158e8473adaab1afae7682f166224171359ba` |
| Instagram post | `Video_by_nasa.jpg` | JPEG/MJPEG image 1080×1350; source image, not a video thumbnail | 746,038 | Not applicable | `835a875f951d9c8586dd6b9525418715f977f9f8058d2aa9bc47e59e43199d62` |
| Instagram Reel | `Video_by_nasa_1908p.mp4` | MP4/MOV; VP9 video 1074×1908 + AAC audio | 8,052,811 | 43.766667 s | `ab978f3b7eaa6b2032715b19d7241e86683f73004e50d8e03f403ec2fdd8f2ea` |
| TikTok video | `a_song_written_for_one_person_that_s_reached_millions_1920p.mp4` | MP4/MOV; HEVC video 1080×1920 + AAC audio | 7,524,883 | 87.879546 s | `76ef7337586e85f559c3cf8f2456d644e41ee3fd7fa927467f611cbbd164018b` |
| LinkedIn post | `The_Universe_is_Calling_Apply_to_Be_a_NASA_Astronaut_NASA_-.mp4` | MP4/MOV; H.264 video 1280×720 + AAC audio | 5,752,345 | 79.466009 s | `fd6fcf717a44598ecd744511713b7eac2b13c96a3e982641684a6f9c1e6245f5` |

The Instagram image's stored-file probe reports a 0.04-second image-sequence duration; it is not presented as a video duration. The endpoint probe correctly reports no duration for the piped JPEG.

### API and browser job correlation

| Case | Extraction provider | Selected format | API job | Chromium job | Browser result |
| --- | --- | --- | --- | --- | --- |
| Facebook Reel | `Facebook` | `best` | `593aece3-3bdf-4537-b7b6-af2241c2fa76` | `6956e8ec-af97-4932-9728-bd7dc2f7440e` | Native save; all checks passed |
| Instagram post | `Instagram` | `img-image-0` | `96a83d81-743b-4fc0-a89f-71e68910a92b` | `e0d08c98-3074-49d2-9d1c-ca9ab55a7c93` | Native save; all checks passed |
| Instagram Reel | `Instagram` | `best` | `dbd28b09-7efd-4330-b504-cb1bc610e446` | `9b74c6ec-2afb-4301-b23e-434451ed18bd` | Native save; all checks passed |
| TikTok video | `TikTok` | `best` | `a48f06c4-2277-4966-b664-5860fe270b93` | `36d6495b-858e-4827-8343-0db8f19d54cc` | Native save; all checks passed |
| LinkedIn post | `LinkedIn` | `best` | `69143636-ba33-45c5-9192-23e76fdd588b` | `3a774fc3-b928-4aa2-b1a0-852f87b8b0ed` | Native save; all checks passed |

For each row, the browser filename, byte count, and hash matched the API job's stored file and authenticated endpoint. Temporary browser downloads were deleted after validation.

## Unresolved provider/access failures

These are the final run's actual responses. They do **not** prove that content was deleted, private, or universally unavailable, and earlier targeted runs produced some different Facebook classifications. Reproducibility and a universal root cause are not inferred.

| Case | Observed technical evidence | Result and limit |
| --- | --- | --- |
| Facebook photo | Generic extraction followed redirects into Facebook's login flow; classified as `FACEBOOK_LOGIN_REQUIRED`. | No signed-out media was returned. No login or cookie bypass attempted. |
| Facebook multi-photo candidate | Facebook extractor received HTTP 404 while downloading the post webpage; classified as `FACEBOOK_MEDIA_NOT_FOUND`. | Availability and upstream media type remain unknown. |
| Facebook video | Facebook extractor reported `No video found` for ID `890067148162282` and asked whether the post is accessible without login; classified as `FACEBOOK_LOGIN_REQUIRED`. | No signed-out video was returned. The error's suggestion to use cookies was not followed. |
| Facebook required share | Facebook extractor received HTTP 404; classified as `FACEBOOK_MEDIA_NOT_FOUND`. | The exact share URL remains undeliverable in this run; no target media type is inferred. |
| YouTube video | Player responses ended with `Sign in to confirm you’re not a bot`; classified as `CONTENT_UNAVAILABLE`. | The verification boundary remains intact; no cookies or CAPTCHA/access-control bypass used. |
| Pinterest Pin | Pin JSON metadata returned HTTP 404. The public HTML fallback then fetched `www.pinterest.com` successfully but published no usable Open Graph, Twitter-card, or JSON-LD media URL. | Classified as `CONTENT_UNAVAILABLE`; both the original extractor error and fallback outcome are retained. A local TLS probe was inconclusive and is not substituted for this hosted evidence. |

## Fixes established by real acceptance evidence

- **Instagram image delivery:** earlier real runs exposed metadata-limit handling and then a rejected 150×150, 2,921-byte thumbnail. Format selection was corrected; the final exact post delivered a 1080×1350, 746,038-byte JPEG through both API and Chromium.
- **TikTok support:** platform detection, normalization, Python adapter routing, UI/platform copy, sitemap, and tests were added. The final exact TikTok URL delivered the verified MP4 listed above; it is no longer rejected as an unsupported platform.
- **LinkedIn native routing:** the original `/posts/` slug has a short/trailing suffix that yt-dlp's native `/posts/` matcher does not accept. It previously fell through to Generic extraction. Python and TypeScript now canonicalize activity posts to `https://www.linkedin.com/feed/update/urn:li:activity:7170837163293532160/`, preserving the original input separately. A regression checks the exact URL against `LinkedInIE.suitable`. Final extraction provider is `LinkedIn`, not `Generic`.
- **Diagnostic preservation:** public-metadata fallback failures retain both the original extractor error and the fallback result instead of replacing one with the other.
- **Complete hosted evidence transport:** GitHub silently truncated the earlier per-case notice annotations at ten per step, omitting LinkedIn's browser result and totals. The harness now emits compact, quota-checked reports and fails loudly rather than exceeding the budget. The final run reconstructs all 11 API cases and all 11 browser outcomes from **7 matrix + 3 browser annotations**.

## LinkedIn history and final reconciliation

Earlier observations are retained rather than erased:

- Run `50858967041` genuinely timed out in the browser after API success; no root cause is claimed for that timeout.
- Run `50861881883` later passed API and native Chromium delivery through Generic extraction: 4,669,911 bytes, 1138×640, SHA-256 `577fbbfa9d0a0ef64fe0edb0289c025c5fd5ff6cd14a1d3ac074c8c7b5b79b5d`.
- Run `50862928266` also recorded that Generic API success, but annotation truncation removed its browser result and totals.
- Run `50864334146` exposed a real intermittent download-phase Generic `Unsupported URL` failure after metadata success.
- The native-routing fix at `ab15fb8` passed isolated run `50865715777` with `require_success=true`, then passed the complete final run `50866116201` with identical 5,752,345-byte/hash evidence in both runs.

The final native LinkedIn rendition differs from the earlier Generic rendition. The table above deliberately uses the final run's measured 1280×720 file and hash; the older values are history, not the current result.

## Regression and evidence integrity

- Final local regression pass: **285/285 Python tests** and **163/163 Vitest tests**, plus ESLint, strict TypeScript, diff checks, and the production Next.js build. The LinkedIn change adds a parameterized exact-URL case and a dedicated native-matcher regression.
- Hosted CI at `ab15fb8` passed the complete Engine and Web suites, production build, Docker image smoke test, and deterministic production-SQLite/Chromium E2E. These checks supplement, but do not replace, the real-media matrix.
- Final compact matrix payload SHA-256: `0fc3b6d4e565e844ffa1ad3aa65d80939350647d8342ec70c33129c07011b7a3`.
- Reconstructed local evidence is under `.runtime/acceptance/50866116201/`; isolated LinkedIn evidence is under `.runtime/acceptance/50865715777/`. These are ignored generated artifacts.
- GitHub artifact and raw-log downloads repeatedly failed with blob-storage EOF, including the final artifact attempt. No unretrieved artifact content is claimed. The portable evidence references are the hosted run/check-run and the complete compact annotations reconstructed above.

## Remaining limitations

Six original URLs still have no verified delivered file. Their provider/access responses must be resolved by the provider or by a publicly accessible source; this project will not bypass sign-in, verification, cookies, CAPTCHA, or other access controls. Provider responses can vary between runs, so the final table is an observation at `ab15fb8`, not a guarantee of future availability.
