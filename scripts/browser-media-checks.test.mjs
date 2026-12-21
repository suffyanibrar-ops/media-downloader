import assert from "node:assert/strict";
import test from "node:test";
import { contentDispositionFilename, magicType, mimeMatchesInspected } from "./browser-media-checks.mjs";
import {
  classifyCaughtError, classifyFailedChecks, classifyTerminalCode, displayedErrorCode, itemErrorCode,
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
  const movie = image("iso-base-media", "mjpeg");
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
  const inspected = image(magicType(bytes), "av1");
  assert.equal(inspected.magicType, "avif");
  assert.equal(mimeMatchesInspected("image/avif", inspected, "image"), true);
  assert.equal(mimeMatchesInspected("video/mp4", inspected, "image"), false);
  const lateBrand = Buffer.alloc(1024);
  lateBrand.write("ftyp", 4, "binary");
  lateBrand.write("mif1", 8, "binary");
  lateBrand.write("avif", 300, "binary");
  assert.equal(magicType(lateBrand), "iso-base-media");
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

test("failed evidence checks and caught errors retain their failure owner", () => {
  assert.equal(classifyFailedChecks({ fileEndpointMatchesNativeDownload: false }), "application_defect");
  assert.equal(classifyFailedChecks({ mimeMatchesInspectedMedia: false }), "application_defect");
  assert.equal(classifyFailedChecks({ selectedFormatMatched: false }), "harness_defect");
  assert.equal(classifyCaughtError("waitingForUiCompletion"), "unclassified");
  assert.equal(classifyCaughtError("selectingFormat"), "harness_defect");
  assert.equal(classifyCaughtError("selectingFormat", "application_defect"), "application_defect");
});
