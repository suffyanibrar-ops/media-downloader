import assert from "node:assert/strict";
import test from "node:test";
import { contentDispositionFilename, containerHints, magicType, mimeMatchesInspected } from "./browser-media-checks.mjs";
import { comparePlaylistMetadata } from "./browser-playlist-checks.mjs";
import {
  classifyCaughtError, classifyFailedChecks, classifyTerminalCode, displayedErrorCode, itemErrorCode,
  isBrowserAdmissionRateLimited,
} from "./browser-case-classification.mjs";

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const image = (magicType, codec) => ({
  kind: "media",
  magicType,
  streams: [{ codec_type: "video", codec_name: codec, width: 1400, height: 800 }],
});

test("PNG bytes served as JPEG fail closed in Chromium evidence", () => {
  const inspected = image(magicType(png), "png");
  assert.equal(inspected.magicType, "png");
  assert.equal(mimeMatchesInspected("image/png", inspected, "image"), true);
  assert.equal(mimeMatchesInspected("image/jpeg", inspected, "image"), false);
});

test("JPEG and generic movie containers cannot be relabeled as each other", () => {
  const jpegInspected = image(magicType(jpeg), "mjpeg");
  assert.equal(mimeMatchesInspected("image/jpeg; charset=binary", jpegInspected, "image"), true);
  assert.equal(mimeMatchesInspected("image/png", jpegInspected, "image"), false);
  const movie = {
    ...image("iso-base-media", "mjpeg"),
    containerHints: { isoBaseMedia: true, majorBrand: "isom", compatibleBrands: [], ebmlHeader: false, ebmlDocType: null },
    format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
  };
  assert.equal(mimeMatchesInspected("image/jpeg", movie, "image"), false);
  assert.equal(mimeMatchesInspected("video/mp4", movie, "video"), true);
});

test("unknown signatures require one exact inspected image codec", () => {
  const inspected = image("unknown", "png");
  assert.equal(mimeMatchesInspected("image/png", inspected, "image"), true);
  assert.equal(mimeMatchesInspected("image/jpeg", inspected, "image"), false);
  assert.equal(mimeMatchesInspected("image/png", image("unknown", "h264"), "image"), false);
});

test("same-job filename checks parse basic and extended Content-Disposition", () => {
  assert.equal(contentDispositionFilename("attachment; filename=\"pixel.png\""), "pixel.png");
  assert.equal(
    contentDispositionFilename("attachment; filename=\"fallback.jpg\"; filename*=UTF-8''Document%20%E2%9C%93.png"),
    "Document ✓.png",
  );
  assert.equal(contentDispositionFilename("attachment"), null);
});

test("AVIF brands retain their exact image MIME", () => {
  const bytes = Buffer.alloc(24);
  bytes.write("ftyp", 4, "binary");
  bytes.write("mif1", 8, "binary");
  bytes.write("avif", 16, "binary");
  const inspected = {
    ...image(magicType(bytes), "av1"),
    containerHints: containerHints(bytes),
    format: {
      format_name: "mov,mp4,m4a,3gp,3g2,mj2",
      tags: { major_brand: "mif1" },
    },
  };
  assert.equal(inspected.magicType, "avif");
  assert.equal(mimeMatchesInspected("image/avif", inspected, "image"), true);
  assert.equal(mimeMatchesInspected("video/mp4", inspected, "image"), false);
  assert.equal(mimeMatchesInspected("image/avif", {
    ...inspected,
    format: { ...inspected.format, tags: { major_brand: "qt" } },
  }, "image"), false);
  assert.equal(mimeMatchesInspected("image/avif", {
    ...inspected,
    containerHints: null,
  }, "image"), false);
  const lateBrand = Buffer.alloc(1024);
  lateBrand.writeUInt32BE(32, 0); // avif at byte 300 is outside this ftyp box
  lateBrand.write("ftyp", 4, "binary");
  lateBrand.write("mif1", 8, "binary");
  lateBrand.write("avif", 300, "binary");
  assert.equal(magicType(lateBrand), "iso-base-media");
});

function isoFixture(majorBrand, compatibleBrands = []) {
  const brands = [majorBrand, ...compatibleBrands].map((brand) => Buffer.from(brand.padEnd(4, " "), "binary"));
  const payload = Buffer.concat([brands[0], Buffer.alloc(4), ...brands.slice(1)]);
  const bytes = Buffer.alloc(8 + payload.length);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.write("ftyp", 4, "binary");
  payload.copy(bytes, 8);
  return bytes;
}

function ebmlFixture(child, trailing = Buffer.alloc(0)) {
  const header = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | child.length]), child]);
  return Buffer.concat([header, trailing]);
}

const ISO_FAMILY = "mov,mp4,m4a,3gp,3g2,mj2";
const EBML_FAMILY = "matroska,webm";
const hints = (majorBrand, ebmlDocType) => ({
  isoBaseMedia: majorBrand !== null,
  majorBrand,
  compatibleBrands: [],
  ebmlHeader: ebmlDocType !== null,
  ebmlDocType,
});
const movieFixture = (magicTypeValue, containerHintsValue, formatName, codec, type = "video") => ({
  kind: "media",
  magicType: magicTypeValue,
  containerHints: containerHintsValue,
  format: { format_name: formatName },
  streams: [{ codec_type: type, codec_name: codec }],
});

test("container hints come from structured ISO and EBML boxes", () => {
  assert.equal(containerHints(isoFixture("isom")).majorBrand, "isom");
  assert.equal(containerHints(isoFixture("qt")).majorBrand, "qt");
  assert.equal(containerHints(ebmlFixture(Buffer.from([0x42, 0x82, 0x84, ...Buffer.from("webm")]))).ebmlDocType, "webm");
  assert.equal(containerHints(ebmlFixture(Buffer.from([0x42, 0x82, 0x88, ...Buffer.from("matroska")]))).ebmlDocType, "matroska");
  const markerOutsideHeader = ebmlFixture(
    Buffer.from([0x42, 0x86, 0x81, 0x01]),
    Buffer.from([0x42, 0x82, 0x84, ...Buffer.from("webm")]),
  );
  assert.equal(containerHints(markerOutsideHeader).ebmlDocType, null);
  const truncated = Buffer.alloc(20);
  truncated.writeUInt32BE(64, 0);
  truncated.write("ftyp", 4, "binary");
  truncated.write("mif1", 8, "binary");
  truncated.write("avif", 16, "binary");
  const truncatedHints = containerHints(truncated);
  assert.equal(truncatedHints.isoBaseMedia, false);
  assert.equal(truncatedHints.majorBrand, null);
  assert.deepEqual(truncatedHints.compatibleBrands, []);
  assert.equal(magicType(truncated, truncatedHints), "unknown");
});

test("structured terminal errors distinguish content, transient, and application failures", () => {
  assert.deepEqual(classifyTerminalCode("UNSUPPORTED_CONTENT"), {
    code: "UNSUPPORTED_CONTENT",
    result: "not_deliverable",
    classification: "content_or_provider_unavailable",
  });
  assert.deepEqual(classifyTerminalCode("SERVICE_UNAVAILABLE"), {
    code: "SERVICE_UNAVAILABLE",
    result: "failed",
    classification: "transient_provider_or_service_failure",
  });
  assert.deepEqual(classifyTerminalCode("INTERNAL_ERROR"), {
    code: "INTERNAL_ERROR",
    result: "failed",
    classification: "application_defect",
  });
  assert.equal(classifyTerminalCode(null), null);
  assert.equal(itemErrorCode({ failureCategory: "extraction:CONTENT_UNAVAILABLE" }), "CONTENT_UNAVAILABLE");
});

test("displayed terminal codes recover rate limits without guessing their origin", () => {
  const text = "We could not process that link\n\nToo many requests. Please wait a moment.\n\nRATE_LIMITED\n\nRetry";
  assert.equal(displayedErrorCode(text), "RATE_LIMITED");
  assert.deepEqual(classifyTerminalCode(displayedErrorCode(text)), {
    code: "RATE_LIMITED",
    result: "not_deliverable",
    classification: "rate_limited_origin_unresolved",
  });
  assert.deepEqual(classifyTerminalCode("FACEBOOK_RATE_LIMITED"), {
    code: "FACEBOOK_RATE_LIMITED",
    result: "not_deliverable",
    classification: "content_or_provider_unavailable",
  });
  assert.equal(displayedErrorCode("Sign-in required\n\nFACEBOOK_LOGIN_REQUIRED"), "FACEBOOK_LOGIN_REQUIRED");
  assert.equal(displayedErrorCode("no structured error code is visible"), null);
  assert.equal(displayedErrorCode("SOME_UNRECOGNIZED_CODE"), null);
});

test("known movie signatures cannot be relabeled across container families", () => {
  const mp4 = movieFixture("iso-base-media", hints("isom", null), ISO_FAMILY, "h264");
  mp4.format.tags = { major_brand: "isom" };
  const webm = movieFixture("matroska/webm", hints(null, "webm"), EBML_FAMILY, "vp9");
  assert.equal(mimeMatchesInspected("video/webm", mp4, "video"), false);
  assert.equal(mimeMatchesInspected("video/mp4", webm, "video"), false);
  assert.equal(mimeMatchesInspected("video/mp4", mp4, "video"), true);
  assert.equal(mimeMatchesInspected("video/webm", webm, "video"), true);
});

test("ISO brands, EBML DocTypes, stream kinds and unknown containers fail closed", () => {
  const mp4 = movieFixture("iso-base-media", hints("isom", null), ISO_FAMILY, "h264");
  const quicktime = movieFixture("iso-base-media", hints("qt", null), ISO_FAMILY, "h264");
  const webm = movieFixture("matroska/webm", hints(null, "webm"), EBML_FAMILY, "vp9");
  const matroska = movieFixture("matroska/webm", hints(null, "matroska"), EBML_FAMILY, "h264");
  const mp4Audio = movieFixture("iso-base-media", hints("isom", null), ISO_FAMILY, "aac", "audio");
  const webmAudio = movieFixture("matroska/webm", hints(null, "webm"), EBML_FAMILY, "opus", "audio");
  const unknown = movieFixture("unknown", hints(null, null), "nut", "ffv1");

  assert.equal(mimeMatchesInspected("video/quicktime", mp4, "video"), false);
  assert.equal(mimeMatchesInspected("video/mp4", quicktime, "video"), false);
  assert.equal(mimeMatchesInspected("video/quicktime", quicktime, "video"), true);
  assert.equal(mimeMatchesInspected("video/x-matroska", webm, "video"), false);
  assert.equal(mimeMatchesInspected("video/webm", matroska, "video"), false);
  assert.equal(mimeMatchesInspected("video/x-matroska", matroska, "video"), true);
  assert.equal(mimeMatchesInspected("audio/mp4", mp4Audio, "audio"), true);
  assert.equal(mimeMatchesInspected("video/mp4", mp4Audio, "audio"), false);
  assert.equal(mimeMatchesInspected("audio/webm", webmAudio, "audio"), true);
  assert.equal(mimeMatchesInspected("audio/x-matroska", webmAudio, "audio"), false);
  assert.equal(mimeMatchesInspected("video/mp4", unknown, "video"), false);
  assert.equal(mimeMatchesInspected("video/mp4", { ...mp4, containerHints: null }, "video"), false);
  assert.equal(mimeMatchesInspected("video/webm", { ...webm, containerHints: null }, "video"), false);
});

test("terminal classification retains stage and independent delivery evidence", async (t) => {
  const cases = [
    {
      name: "generic extraction failure remains origin-unresolved",
      code: "EXTRACTOR_FAILURE", context: { stage: "uiExtractionTerminal", apiDelivered: false },
      expected: { code: "EXTRACTOR_FAILURE", result: "failed", classification: "extraction_failure_origin_unresolved" },
    },
    {
      name: "the same engine code is download-scoped at a download terminal",
      code: "EXTRACTOR_FAILURE", context: { stage: "uiDownloadTerminal", apiDelivered: false },
      expected: { code: "EXTRACTOR_FAILURE", result: "failed", classification: "download_failure_origin_unresolved" },
    },
    {
      name: "FFmpeg failure is not automatically blamed on the application",
      code: "FFMPEG_FAILURE", context: { stage: "uiDownloadTerminal", apiDelivered: false },
      expected: { code: "FFMPEG_FAILURE", result: "failed", classification: "download_failure_origin_unresolved" },
    },
    {
      name: "internal errors remain application defects",
      code: "INTERNAL_ERROR", context: { stage: "waitingForUiCompletion", apiDelivered: false },
      expected: { code: "INTERNAL_ERROR", result: "failed", classification: "application_defect" },
    },
    {
      name: "a missing engine remains an application defect",
      code: "EXTRACTOR_UNAVAILABLE", context: { stage: "uiExtractionTerminal", apiDelivered: false },
      expected: { code: "EXTRACTOR_UNAVAILABLE", result: "failed", classification: "application_defect" },
    },
    {
      name: "a configured size limit is a policy non-delivery",
      code: "FILE_TOO_LARGE", context: { stage: "uiDownloadTerminal", apiDelivered: false },
      expected: { code: "FILE_TOO_LARGE", result: "not_deliverable", classification: "input_or_policy_rejection" },
    },
    {
      name: "capacity exhaustion is not called a code defect",
      code: "QUEUE_OVERLOAD", context: { stage: "uiExtractionTerminal", apiDelivered: false },
      expected: { code: "QUEUE_OVERLOAD", result: "not_deliverable", classification: "application_capacity_limit" },
    },
    {
      name: "job expiry is a lifecycle non-delivery",
      code: "JOB_EXPIRED", context: { stage: "waitingForUiCompletion", apiDelivered: false },
      expected: { code: "JOB_EXPIRED", result: "not_deliverable", classification: "job_lifecycle_non_delivery" },
    },
    {
      name: "an unknown future code remains unclassified",
      code: "FUTURE_ENGINE_CODE", context: { stage: "uiDownloadTerminal", apiDelivered: false },
      expected: { code: "FUTURE_ENGINE_CODE", result: "failed", classification: "unclassified" },
    },
    {
      name: "independent API delivery overrides a provider-looking UI error",
      code: "CONTENT_UNAVAILABLE", context: { stage: "uiExtractionTerminal", apiDelivered: true },
      expected: { code: "CONTENT_UNAVAILABLE", result: "failed", classification: "api_ui_outcome_conflict" },
    },
    {
      name: "independent API delivery also classifies a UI timeout without a code",
      code: null, context: { stage: "waitingForUiCompletion", apiDelivered: true },
      expected: { code: null, result: "failed", classification: "api_ui_outcome_conflict" },
    },
  ];
  for (const item of cases) {
    await t.test(item.name, () => {
      assert.deepEqual(classifyTerminalCode(item.code, item.context), item.expected);
    });
  }
});

test("playlist metadata comparison requires matching bounds, indexes and exact safe entries", () => {
  const api = {
    isPlaylist: true,
    itemCount: 4,
    returnedItemCount: 2,
    unavailableItemCount: 2,
    entries: [
      { index: 0, entryUrl: "https://www.youtube.com/watch?v=video0" },
      { index: 2, entryUrl: "https://www.youtube.com/watch?v=video2" },
    ],
  };
  const media = {
    isPlaylist: true,
    itemCount: 4,
    unavailableItemCount: 2,
    formats: [],
    items: [
      { index: 0, entryUrl: "https://www.youtube.com/watch?v=video0&utm_source=ui", formats: [] },
      { index: 2, entryUrl: "https://www.youtube.com/watch?v=video2", formats: [] },
    ],
  };
  const normalize = (value) => {
    const url = new URL(value);
    url.search = url.searchParams.has("v") ? `?v=${url.searchParams.get("v")}` : "";
    return url.toString();
  };
  const matching = comparePlaylistMetadata(api, media, normalize);
  assert.equal(matching.ok, true);
  assert.equal(matching.comparison.entryUrlsMatch, true);
  assert.equal(comparePlaylistMetadata(api, { ...media, itemCount: 5 }, normalize).checks.playlistCountsMatch, false);
  assert.equal(comparePlaylistMetadata(api, { ...media, unavailableItemCount: 1 }, normalize).checks.playlistCountsMatch, false);
  const wrongIndex = structuredClone(media);
  wrongIndex.items[1].index = 1;
  assert.equal(comparePlaylistMetadata(api, wrongIndex, normalize).checks.playlistEntryIndexesMatch, false);
  const wrongUrl = structuredClone(media);
  wrongUrl.items[1].entryUrl = "https://www.youtube.com/watch?v=other";
  assert.equal(comparePlaylistMetadata(api, wrongUrl, normalize).checks.playlistEntryUrlsMatch, false);
  const withFormats = structuredClone(media);
  withFormats.items[0].formats = [{ id: "unexpected" }];
  assert.equal(comparePlaylistMetadata(api, withFormats, normalize).checks.playlistEntriesBounded, false);
  assert.equal(comparePlaylistMetadata(null, media, normalize).ok, false);
  assert.equal(comparePlaylistMetadata(api, media, () => { throw new Error("bad URL"); }).checks.playlistEntryUrlsMatch, false);
});

test("browser admission rate limits are harness evidence, not provider throttling", () => {
  const base = "http://127.0.0.1:3100";
  const call = (url, status = 429, code = "RATE_LIMITED", method = "POST") => ({
    method, url, status, responseBody: { error: { code } },
  });
  assert.equal(isBrowserAdmissionRateLimited([call("/api/v1/extract")], base), true);
  assert.equal(isBrowserAdmissionRateLimited([call(`${base}/api/v1/extract`)], base), true);
  assert.equal(isBrowserAdmissionRateLimited([call("/api/v1/extract", 202, "RATE_LIMITED")], base), false);
  assert.equal(isBrowserAdmissionRateLimited([call("/api/v1/extract", 429, "QUEUE_OVERLOAD")], base), false);
  assert.equal(isBrowserAdmissionRateLimited([call("/api/v1/jobs/job/progress")], base), false);
  assert.equal(isBrowserAdmissionRateLimited([call("https://evil.test/api/v1/extract")], base), false);
  assert.equal(isBrowserAdmissionRateLimited([call("/api/v1/extract", 429, "RATE_LIMITED", "GET")], base), false);
  assert.equal(isBrowserAdmissionRateLimited(null, base), false);
});

test("failed evidence checks and caught errors retain their failure owner", () => {
  assert.equal(classifyFailedChecks({ fileEndpointMatchesNativeDownload: false }), "application_defect");
  assert.equal(classifyFailedChecks({ mimeMatchesInspectedMedia: false }), "application_defect");
  assert.equal(classifyFailedChecks({ selectedFormatMatched: false }), "harness_defect");
  assert.equal(classifyCaughtError("waitingForUiCompletion"), "unclassified");
  assert.equal(classifyCaughtError("selectingFormat"), "harness_defect");
  assert.equal(classifyCaughtError("selectingFormat", "application_defect"), "application_defect");
  assert.equal(
    classifyCaughtError("extractingInUi", "unclassified", { apiDelivered: true, uiCompleted: false }),
    "api_ui_outcome_conflict",
  );
  assert.equal(
    classifyCaughtError("waitingForUiCompletion", "unclassified", { apiDelivered: true, uiCompleted: false }),
    "api_ui_outcome_conflict",
  );
  assert.equal(
    classifyCaughtError("selectingFormat", "unclassified", { apiDelivered: true, uiCompleted: false }),
    "harness_defect",
  );
});
