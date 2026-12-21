# Real public-media support matrix

## Verdict

**Partial support was verified; this is not a universal platform-support claim.** The maintained 11-case matrix produced **3 successful extractions with fully verified downloads, 8 failed extractions, 0 completed-but-unverified downloads, and 0 harness errors**. TikTok remains outside the current allowlist. Failed candidates have undetermined media types unless the application actually returned metadata.

The evidence comes from an isolated production build in hosted GitHub Actions, not from a Render deployment. Render remains undeployed and unverified. Workflow completion is reported separately from media success.

## Evidence sources and success definition

| Evidence | Run / SHA | Use and limitation |
| --- | --- | --- |
| [Baseline matrix run 50835460978](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50835460978) | `f27f2e5b7350a6641b647e14d38b66d18f398c0d` | Earlier independent observation. Its derived local baseline is explicitly `complete=false`; invalid escapes were repaired with a repair record and Facebook Reel was truncated. It is not untouched complete raw evidence. |
| [Repeat matrix run 50837869897](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50837869897) | `5a68fbb7c48145ad235c6954a789c204d3f7ec90` | Complete chunked Checks annotations for all 11 cases plus totals. All payloads parsed without escape repairs; recomputed totals matched and validation errors were empty. |
| [Dedicated exact-share check 50833959617](https://github.com/suffyanibrar-ops/media-downloader/actions/runs/50833959617) | Earlier dedicated resolver evidence | Supplies the full resolved canonical URL for the required share link. The later matrix log value is ellipsized and is not presented as complete. |

A download is counted as successful only when the API completed and the stored file and authenticated endpoint bytes were nonempty, non-HTML, SHA-256-identical, independently readable by ffprobe at both locations, and consistent with reported size, MIME, and verification metadata. Metadata-only results and workflow status do not count as media success.

Repeat raw annotations: 15 chunks forming 12 JSON payloads; SHA-256 `79e0f92095a94daf8b74cef9ec653a38cbf4abdbe5c72db39c815d7c593b0cff`. Reconstructed report SHA-256: `0335dfa9fef9774e8a83c515e729e88882542a72ba3dd240042ac853b3fc4a52`. Baseline raw annotations SHA-256: `07c2af3f22cf64aec7cdea023121532e07134a40c832b37985e9b30c476f19bb`; derived baseline SHA-256: `a24cc87604312171467c00c43630a5d9f16940188528474c5bae06c089889b1d`. Dedicated exact-share annotations SHA-256: `66a883c1c91358208663f3c53f9da6119c9394ceed403c208686856f1ad96f1f`.

The uploaded ZIP artifact could not be retrieved: both the direct artifact API and `gh run download` failed with blob-storage EOF. No artifact content is claimed as retrieved evidence. The complete Checks annotations are the repeat evidence used here.

## Repeat totals and failure categories

- Cases: **11**; successful extractions: **3**; verified downloads: **3**; failed extractions: **8**.
- Failed downloads among successful extractions: **0**; completed but unverified: **0**; harness errors: **0**.
- Unsupported media types: **0**; unsupported platforms: **1**; unsupported-content cases: **1**; known-restriction cases: **6**.
- Repeat extraction failure categories: `FACEBOOK_LOGIN_REQUIRED=2`, `FACEBOOK_MEDIA_NOT_FOUND=2`, `CONTENT_UNAVAILABLE=2`, `UNSUPPORTED_CONTENT=1`, `UNSUPPORTED_PLATFORM=1`. Download, verification, and harness category maps are empty.
- Known restrictions: Facebook photo, multi-photo candidate, video, and required share; YouTube bot verification; Pinterest content unavailable. Instagram post is counted separately as unsupported content; TikTok as unsupported platform.

## Summary matrix

| Case | Detected | Provider / extraction | Media type | Qualities returned | Download | Actual file | Bytes | Seconds | Failure category |
| --- | --- | --- | --- | ---: | --- | --- | ---: | ---: | --- |
| Facebook single-photo candidate | facebook | generic / failed | undetermined | 0 | not_attempted | — | — | — | FACEBOOK_LOGIN_REQUIRED |
| Facebook multiple-photo candidate | facebook | facebook / failed | undetermined | 0 | not_attempted | — | — | — | FACEBOOK_MEDIA_NOT_FOUND |
| Facebook video candidate | facebook | facebook / failed | undetermined | 0 | not_attempted | — | — | — | FACEBOOK_LOGIN_REQUIRED |
| Facebook Reel | facebook | Facebook / success | video | 5 | success | MP4/MOV; AAC+AV1; 1080×1920 | 25272247 | 87.893 | — |
| Facebook required exact share URL | facebook | facebook / failed | undetermined | 0 | not_attempted | — | — | — | FACEBOOK_MEDIA_NOT_FOUND |
| Instagram post candidate | instagram | Instagram / failed | undetermined | 0 | not_attempted | — | — | — | UNSUPPORTED_CONTENT |
| Instagram Reel | instagram | Instagram / success | video | 5 | success | MP4/MOV; AAC+VP9; 1074×1908 | 8052811 | 43.766667 | — |
| TikTok video — current allowlist boundary | none — allowlist reject | none / rejected | undetermined | 0 | not_attempted | — | — | — | UNSUPPORTED_PLATFORM |
| YouTube reference video | youtube | youtube / failed | undetermined | 0 | not_attempted | — | — | — | CONTENT_UNAVAILABLE |
| Pinterest Pin candidate | pinterest | Pinterest / failed | undetermined | 0 | not_attempted | — | — | — | CONTENT_UNAVAILABLE |
| LinkedIn post candidate | linkedin | Generic / success | video | 1 | success | MP4/MOV; AAC+H264; 1138×640 | 4669911 | 79.466009 | — |

‘Qualities returned’ means options returned by this application, not the total offered by the upstream platform. ‘Undetermined’ is deliberate where extraction failed.

## Case-by-case evidence

Candidate notes below are pre-test provenance and hypotheses, not findings. For failed cases, labels such as ‘photo’, ‘multi-photo’, ‘video’, creator, and ‘public’ remain unverified; only the recorded application result is evidence.

### 1. Facebook single-photo candidate

- **Case ID:** `facebook_photo`
- **Input URL:** `https://www.facebook.com/photo.php?fbid=1587644152730955`
- **Pre-test candidate note (unverified):** Public NASA photo candidate; media type is established only by extractor output.
- **Detected platform:** facebook.
- **Canonical URL:** `https://www.facebook.com/login/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.facebook.com/photo/?fbid=1587644152730955`
- **Extraction:** provider `generic`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:FACEBOOK_LOGIN_REQUIRED`.
- **Failure reason:** FACEBOOK_LOGIN_REQUIRED: Facebook did not serve this post to a signed-out request. Only public videos, Reels and posts are accessible — we never use accounts or cookies.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 2. Facebook multiple-photo candidate

- **Case ID:** `facebook_multi_photo`
- **Input URL:** `https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl`
- **Pre-test candidate note (unverified):** Public NASA post candidate discovered as a possible four-photo post; not assumed.
- **Detected platform:** facebook.
- **Canonical URL:** `https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl/`
- **Extraction:** provider `facebook`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:FACEBOOK_MEDIA_NOT_FOUND`.
- **Failure reason:** FACEBOOK_MEDIA_NOT_FOUND: Facebook could not find the requested media. The post's availability remains unknown.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 3. Facebook video candidate

- **Case ID:** `facebook_video`
- **Input URL:** `https://www.facebook.com/NASA/videos/890067148162282/`
- **Pre-test candidate note (unverified):** Public NASA video candidate; media type is established only by extractor output.
- **Detected platform:** facebook.
- **Canonical URL:** `https://www.facebook.com/NASA/videos/890067148162282/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.facebook.com/NASA/videos/890067148162282/`
- **Extraction:** provider `facebook`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:FACEBOOK_LOGIN_REQUIRED`.
- **Failure reason:** FACEBOOK_LOGIN_REQUIRED: Facebook did not serve this post to a signed-out request. Only public videos, Reels and posts are accessible — we never use accounts or cookies.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 4. Facebook Reel

- **Case ID:** `facebook_reel`
- **Input URL:** `https://www.facebook.com/reel/1943984979901727`
- **Pre-test candidate note (unverified):** Existing maintained public Reel candidate.
- **Detected platform:** facebook.
- **Canonical URL:** `https://www.facebook.com/reel/1943984979901727/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.facebook.com/reel/1943984979901727/`
- **Extraction:** provider `Facebook`; result `success`; metadata received `true`.
- **Metadata / media type:** `video`; item count `1`; extracted duration `87 seconds`; title `1.3M views · 64K reactions | Where they came from 🆚 where they went! How many did you get right, Madridistas? 🤔 ¿Sabrías decirnos de qué equipo vinieron y a cuál se fueron? 🎬 Parte 1/2 BMW España | #BMWiX5 | Real Madrid C.F.`.
- **Available qualities returned by the app:**
  - `best` — video; Best available quality · up to 1920p; container `mp4`; 1080×1920; merge=`true`; transcode=`false`.
  - `v1920` — video; 1920p · MP4 · video + audio merged; container `mp4`; 1080×1920; merge=`true`; transcode=`false`.
  - `v1280` — video; 1280p · MP4 · video + audio merged; container `mp4`; 720×1280; merge=`true`; transcode=`false`.
  - `a-m4a` — audio; Audio only · M4A · AAC ~46 kbps; container `m4a`; merge=`false`; transcode=`false`.
  - `a-mp3` — audio; Audio only · MP3 192 kbps (converted); container `mp3`; merge=`false`; transcode=`true`.
- **Download result:** `success`; selected `best` (Best available quality · up to 1920p).
- **Actual file type:** magic `iso-base-media`; container `mov,mp4,m4a,3gp,3g2,mj2`; streams `audio, video`; codecs `aac, av1`; declared MIME `video/mp4`; ffprobe dimensions `1080×1920`.
- **Byte size / duration:** **25272247 bytes**; **87.893 seconds** from independent ffprobe.
- **Stored evidence:** 25272247 bytes; SHA-256 `0ba3a133c327a7c34cda436b4ec158e8473adaab1afae7682f166224171359ba`; non-HTML=`true`; ffprobe readable=`true`.
- **Endpoint evidence:** HTTP 200; 25272247 bytes; SHA-256 `0ba3a133c327a7c34cda436b4ec158e8473adaab1afae7682f166224171359ba`; Content-Type `video/mp4`; non-HTML=`true`; ffprobe readable=`true`.
- **Verification:** stored/endpoint hashes and sizes match; all **14** recorded checks are true (`true`), including API output verification and reported-size/MIME consistency.

### 5. Facebook required exact share URL

- **Case ID:** `facebook_required_share`
- **Input URL:** `https://www.facebook.com/share/p/1Mgke8vaG8/`
- **Pre-test candidate note (unverified):** Required exact share URL. Do not infer its media type when access fails.
- **Detected platform:** facebook.
- **Canonical URL — full dedicated resolver output:** `https://www.facebook.com/goldcoastphysicaltherapy/posts/pfbid02rbB55SGHKfEjjSDWVWTAwJytXQyQzP5n6RVdiNJdq5MsvGFRxaG23aG7BBXGf3aCl`
- **Matrix log canonical value:** `https://www.facebook.com/goldcoastphysicaltherapy/posts/pfbid02rbB55SGHKfEjjSDWVWTAwJytXQyQzP5n6R...FRxaG23aG7BBXGf3aCl/`
- **Canonical limitation:** `canonicalUrlTruncated=true`. The matrix value contains logger ellipsis and is not treated as a complete canonical URL; the full value above comes only from dedicated run 50833959617.
- **Normalized URL:** `https://www.facebook.com/share/p/1Mgke8vaG8/`
- **Extraction:** provider `facebook`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:FACEBOOK_MEDIA_NOT_FOUND`.
- **Failure reason:** FACEBOOK_MEDIA_NOT_FOUND: Facebook could not find the requested media. The post's availability remains unknown.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 6. Instagram post candidate

- **Case ID:** `instagram_post`
- **Input URL:** `https://www.instagram.com/p/DE3I3_Vyg6X/`
- **Pre-test candidate note (unverified):** Public NASA photo-post candidate reported by a secondary source; not assumed accessible.
- **Detected platform:** instagram.
- **Canonical URL:** `https://www.instagram.com/p/DE3I3_Vyg6X/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.instagram.com/p/DE3I3_Vyg6X/`
- **Extraction:** provider `Instagram`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:UNSUPPORTED_CONTENT`.
- **Failure reason:** UNSUPPORTED_CONTENT: Instagram did not return accessible media for this link. It may be private, deleted, or require a signed-in session.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 7. Instagram Reel

- **Case ID:** `instagram_reel`
- **Input URL:** `https://www.instagram.com/reel/DeTUk4sDSp-/`
- **Pre-test candidate note (unverified):** Public NASA Reel candidate; accessibility is established only by this run.
- **Detected platform:** instagram.
- **Canonical URL:** `https://www.instagram.com/reel/DeTUk4sDSp-/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.instagram.com/reel/DeTUk4sDSp-/`
- **Extraction:** provider `Instagram`; result `success`; metadata received `true`.
- **Metadata / media type:** `video`; item count `1`; extracted duration `not supplied`; title `Video by nasa`.
- **Available qualities returned by the app:**
  - `best` — video; Best available quality · up to 1908p; container `mp4`; 1074×1908; merge=`true`; transcode=`false`.
  - `v1908` — video; 1908p · MP4 · video + audio merged; container `mp4`; 1074×1908; merge=`true`; transcode=`false`.
  - `v1276` — video; 1276p · MP4 · video + audio merged; container `mp4`; 718×1276; merge=`true`; transcode=`false`.
  - `a-m4a` — audio; Audio only · M4A · AAC ~71 kbps; container `m4a`; merge=`false`; transcode=`false`.
  - `a-mp3` — audio; Audio only · MP3 192 kbps (converted); container `mp3`; merge=`false`; transcode=`true`.
- **Download result:** `success`; selected `best` (Best available quality · up to 1908p).
- **Actual file type:** magic `iso-base-media`; container `mov,mp4,m4a,3gp,3g2,mj2`; streams `audio, video`; codecs `aac, vp9`; declared MIME `video/mp4`; ffprobe dimensions `1074×1908`.
- **Byte size / duration:** **8052811 bytes**; **43.766667 seconds** from independent ffprobe.
- **Stored evidence:** 8052811 bytes; SHA-256 `ab978f3b7eaa6b2032715b19d7241e86683f73004e50d8e03f403ec2fdd8f2ea`; non-HTML=`true`; ffprobe readable=`true`.
- **Endpoint evidence:** HTTP 200; 8052811 bytes; SHA-256 `ab978f3b7eaa6b2032715b19d7241e86683f73004e50d8e03f403ec2fdd8f2ea`; Content-Type `video/mp4`; non-HTML=`true`; ffprobe readable=`true`.
- **Verification:** stored/endpoint hashes and sizes match; all **14** recorded checks are true (`true`), including API output verification and reported-size/MIME consistency.

### 8. TikTok video — current allowlist boundary

- **Case ID:** `tiktok_video`
- **Input URL:** `https://www.tiktok.com/@tiktok/video/7509169947533184287`
- **Pre-test candidate note (unverified):** Official TikTok public-video candidate; current allowlist support is under test.
- **Detected platform:** None — rejected before a job was created.
- **Canonical URL:** Unavailable (`canonicalUrlTruncated=unavailable`).
- **Normalized URL:** Unavailable
- **Extraction:** provider `none`; result `rejected`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because platform rejected before extraction.
- **Failure category:** `extraction:UNSUPPORTED_PLATFORM`.
- **Failure reason:** HTTP 422 UNSUPPORTED_PLATFORM: This platform is not supported. We currently support YouTube, Instagram, Pinterest, Facebook and LinkedIn links.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 9. YouTube reference video

- **Case ID:** `youtube_video`
- **Input URL:** `https://www.youtube.com/watch?v=jNQXAC9IVRw`
- **Pre-test candidate note (unverified):** Me at the zoo, stable public reference video.
- **Detected platform:** youtube.
- **Canonical URL:** `https://www.youtube.com/watch?v=jNQXAC9IVRw` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.youtube.com/watch?v=jNQXAC9IVRw`
- **Extraction:** provider `youtube`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:CONTENT_UNAVAILABLE`.
- **Failure reason:** CONTENT_UNAVAILABLE: The platform asked for a signed-in verification challenge, which we do not bypass.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 10. Pinterest Pin candidate

- **Case ID:** `pinterest_pin`
- **Input URL:** `https://www.pinterest.com/pin/10825381462809760/`
- **Pre-test candidate note (unverified):** Existing maintained public Pin candidate.
- **Detected platform:** pinterest.
- **Canonical URL:** `https://www.pinterest.com/pin/10825381462809760/` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.pinterest.com/pin/10825381462809760/`
- **Extraction:** provider `Pinterest`; result `failed`; metadata received `false`.
- **Metadata / media type:** `undetermined`; item count `unavailable`; extracted duration `not supplied`; title `not returned`.
- **Available qualities:** none returned by the app. This does not establish that the upstream source has no qualities.
- **Download result:** `not_attempted`.
- **Actual file type / bytes / duration:** unavailable; no media file was downloaded.
- **Download attempt:** not attempted because extraction offered no downloadable format.
- **Failure category:** `extraction:CONTENT_UNAVAILABLE`.
- **Failure reason:** CONTENT_UNAVAILABLE: The content is unavailable. It may have been deleted, region-blocked or age-restricted.
- **Interpretation limit:** this error does not by itself prove deletion, privacy, upstream media type, or general accessibility.

### 11. LinkedIn post candidate

- **Case ID:** `linkedin_post`
- **Input URL:** `https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-`
- **Pre-test candidate note (unverified):** Public NASA post candidate; signed-out availability is under test.
- **Detected platform:** linkedin.
- **Canonical URL:** `https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-` (`canonicalUrlTruncated=false`).
- **Normalized URL:** `https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-`
- **Extraction:** provider `Generic`; result `success`; metadata received `true`.
- **Metadata / media type:** `video`; item count `1`; extracted duration `79 seconds`; title `The Universe is Calling: Apply to Be a NASA Astronaut`.
- **Available qualities returned by the app:**
  - `best` — video; Best available quality; container `mp4`; merge=`false`; transcode=`false`.
- **Download result:** `success`; selected `best` (Best available quality).
- **Actual file type:** magic `iso-base-media`; container `mov,mp4,m4a,3gp,3g2,mj2`; streams `audio, video`; codecs `aac, h264`; declared MIME `video/mp4`; ffprobe dimensions `1138×640`.
- **Byte size / duration:** **4669911 bytes**; **79.466009 seconds** from independent ffprobe.
- **Stored evidence:** 4669911 bytes; SHA-256 `577fbbfa9d0a0ef64fe0edb0289c025c5fd5ff6cd14a1d3ac074c8c7b5b79b5d`; non-HTML=`true`; ffprobe readable=`true`.
- **Endpoint evidence:** HTTP 200; 4669911 bytes; SHA-256 `577fbbfa9d0a0ef64fe0edb0289c025c5fd5ff6cd14a1d3ac074c8c7b5b79b5d`; Content-Type `video/mp4`; non-HTML=`true`; ffprobe readable=`true`.
- **Verification:** stored/endpoint hashes and sizes match; all **14** recorded checks are true (`true`), including API output verification and reported-size/MIME consistency.

## Independent-run comparison and reproducibility

The baseline and repeat both reported 11 cases, 3 successful extractions/downloads, 8 failed extractions, 0 completed-but-unverified downloads, and 0 harness errors. All eight cases failed again. Six unaffected cases retained exactly the same failure category. The two targeted cases retained their underlying provider evidence but received corrected categories after the verified fixes. All three successful downloads repeated with identical byte sizes and SHA-256 hashes.

| Case | Baseline | Repeat | Assessment |
| --- | --- | --- | --- |
| Facebook single-photo candidate | failed — FACEBOOK_PHOTO_EXTRACTION_FAILED | failed — FACEBOOK_LOGIN_REQUIRED | Failed again at the Facebook login URL. The category changed from the old generic photo-extraction failure to FACEBOOK_LOGIN_REQUIRED; no media type was established. |
| Facebook multiple-photo candidate | failed — FACEBOOK_MEDIA_NOT_FOUND | failed — FACEBOOK_MEDIA_NOT_FOUND | Same FACEBOOK_MEDIA_NOT_FOUND result in both matrix runs. |
| Facebook video candidate | failed — FACEBOOK_LOGIN_REQUIRED | failed — FACEBOOK_LOGIN_REQUIRED | Same FACEBOOK_LOGIN_REQUIRED result in both matrix runs. |
| Facebook Reel | verified download; 25272247 bytes (partial annotation) | verified download; 25272247 bytes | Verified download repeated with identical bytes and SHA-256. The baseline annotation was partial; the repeat record is complete. |
| Facebook required exact share URL | failed — FACEBOOK_MEDIA_NOT_FOUND | failed — FACEBOOK_MEDIA_NOT_FOUND | Same FACEBOOK_MEDIA_NOT_FOUND result. Both matrix log values are ellipsized; the full resolver output comes from dedicated run 50833959617. |
| Instagram post candidate | failed — EXTRACTOR_FAILURE | failed — UNSUPPORTED_CONTENT | The same ‘There is no video in this post’ engine evidence appeared again. Fallback handling changed the category to UNSUPPORTED_CONTENT, but no accessible media or format was returned. |
| Instagram Reel | verified download; 8052811 bytes | verified download; 8052811 bytes | Verified download repeated with identical bytes and SHA-256. |
| TikTok video — current allowlist boundary | rejected — UNSUPPORTED_PLATFORM | rejected — UNSUPPORTED_PLATFORM | Same HTTP 422 UNSUPPORTED_PLATFORM boundary; no extraction job or download was created. |
| YouTube reference video | failed — CONTENT_UNAVAILABLE | failed — CONTENT_UNAVAILABLE | Same signed-in bot-verification challenge and CONTENT_UNAVAILABLE category. |
| Pinterest Pin candidate | failed — CONTENT_UNAVAILABLE | failed — CONTENT_UNAVAILABLE | Same extractor HTTP 404 JSON-metadata failure and CONTENT_UNAVAILABLE category. |
| LinkedIn post candidate | verified download; 4669911 bytes | verified download; 4669911 bytes | Verified download repeated with identical bytes and SHA-256. |

This supports reproducibility **for these candidates in these two hosted observations only**. It does not guarantee future availability, bypass rate limits, or establish universal platform support. The baseline comparison inherits its documented derived/partial-evidence limitation; the repeat itself is complete at the annotation-payload level.

## Verification and remaining limitations

- Code under test: `5a68fbb7c48145ad235c6954a789c204d3f7ec90` (`5a68fbb`).
- Local regression evidence: **260/260 Python services tests**, **153/153 Vitest tests**, lint and strict TypeScript passed; production Next.js build passed; embedded-SQLite lifecycle **56/56** passed.
- Hosted FFmpeg/ffprobe were installed as a matched apt pair. Historical mismatched local npm binaries were not used as provider evidence.
- Instagram image fallback and Facebook login-redirect classification have deterministic regressions. The repeat shows their new categories, but neither candidate yielded a download.
- TikTok returned HTTP 422 `UNSUPPORTED_PLATFORM` before extraction. No TikTok extraction, media type, or download success is claimed.
- No cookies, accounts, CAPTCHA solving, proxy rotation, or access-control bypass was used. Sign-in and verification boundaries remain restrictions, not defects to work around.
- Workspace evidence is under `.runtime/hosted/50835460978/`, `.runtime/hosted/50837869897/`, `.runtime/hosted/50833959617/`, and `.runtime/hosted/comparison-50835460978-50837869897.json`. These local reconstruction files are ignored generated artifacts; the hosted run links above are the portable source references.
