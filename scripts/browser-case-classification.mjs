const PROVIDER_CONTENT_CODES = new Set([
  "UNSUPPORTED_CONTENT", "CONTENT_UNAVAILABLE", "PRIVATE_CONTENT", "LOGIN_REQUIRED",
  "FACEBOOK_MEDIA_NOT_FOUND", "FACEBOOK_LOGIN_REQUIRED", "FACEBOOK_CONTENT_PRIVATE",
  "FACEBOOK_POST_DELETED", "FACEBOOK_RATE_LIMITED",
]);
const TRANSIENT_PROVIDER_CODES = new Set([
  "FACEBOOK_TEMPORARY_ERROR", "SERVICE_UNAVAILABLE", "TIMEOUT", "LINK_RESOLUTION_FAILED",
]);
const APPLICATION_DELIVERY_CHECKS = new Set([
  "fileEndpointMatchesNativeDownload", "fileEndpointHttpSuccess", "fileEndpointLengthsConsistent",
  "suggestedFilenameMatched", "browserNotHtml", "browserNotAuthDocument",
  "mimeMatchesInspectedMedia", "inspectorReadable", "ffprobeReadable", "pdfReadable", "zipReadable",
]);
const APPLICATION_ERROR_STAGES = new Set([
  "waitingForUiCompletion", "savingNativeDownload", "validatingNativeDownload", "verifyingFileEndpoint",
]);
const DISPLAYED_ERROR_CODES = new Set([
  ...PROVIDER_CONTENT_CODES, ...TRANSIENT_PROVIDER_CODES,
  "RATE_LIMITED", "INVALID_URL", "BLOCKED_HOST", "UNSUPPORTED_PLATFORM", "UNSUPPORTED_MEDIA_TYPE",
  "EXTRACTOR_FAILURE", "EXTRACTOR_UNAVAILABLE", "EXTRACTION_ENGINE_ERROR",
  "FACEBOOK_PHOTO_EXTRACTION_FAILED", "FACEBOOK_VIDEO_EXTRACTION_FAILED",
  "FORMAT_UNAVAILABLE", "FFMPEG_FAILURE", "QUEUE_OVERLOAD", "STORAGE_LIMIT",
  "DURATION_LIMIT", "FILE_TOO_LARGE", "JOB_NOT_FOUND", "JOB_UNAUTHORIZED",
  "JOB_STATE_CONFLICT", "JOB_EXPIRED", "JOB_CANCELLED", "INTERNAL_ERROR",
]);

export function displayedErrorCode(text) {
  const matches = String(text ?? "").toUpperCase().match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? [];
  return matches.find((code) => DISPLAYED_ERROR_CODES.has(code)) ?? null;
}

export function itemErrorCode(item) {
  const category = String(item.failureCategory ?? "");
  return category.includes(":") ? category.slice(category.lastIndexOf(":") + 1) : null;
}

export function classifyTerminalCode(...candidates) {
  const code = candidates.find(Boolean) ?? null;
  if (PROVIDER_CONTENT_CODES.has(code)) {
    return { code, result: "not_deliverable", classification: "content_or_provider_unavailable" };
  }
  // The app uses this generic code for its own admission limit and the engine
  // uses it for upstream throttling. A code alone cannot establish the origin.
  if (code === "RATE_LIMITED") {
    return { code, result: "not_deliverable", classification: "rate_limited_origin_unresolved" };
  }
  if (TRANSIENT_PROVIDER_CODES.has(code)) {
    return { code, result: "failed", classification: "transient_provider_or_service_failure" };
  }
  if (code) return { code, result: "failed", classification: "application_defect" };
  return null;
}

export function classifyFailedChecks(checks) {
  const applicationCheckFailed = Object.entries(checks).some(
    ([name, passed]) => !passed && APPLICATION_DELIVERY_CHECKS.has(name),
  );
  return applicationCheckFailed ? "application_defect" : "harness_defect";
}

export function classifyCaughtError(stage, current = "unclassified") {
  if (current !== "unclassified") return current;
  return APPLICATION_ERROR_STAGES.has(stage) ? "unclassified" : "harness_defect";
}
