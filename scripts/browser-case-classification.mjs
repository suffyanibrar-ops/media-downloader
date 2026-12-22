const PROVIDER_CONTENT_CODES = new Set([
  "UNSUPPORTED_CONTENT", "CONTENT_UNAVAILABLE", "PRIVATE_CONTENT", "LOGIN_REQUIRED",
  "FACEBOOK_MEDIA_NOT_FOUND", "FACEBOOK_LOGIN_REQUIRED", "FACEBOOK_CONTENT_PRIVATE",
  "FACEBOOK_POST_DELETED", "FACEBOOK_RATE_LIMITED",
]);
const TRANSIENT_PROVIDER_CODES = new Set([
  "FACEBOOK_TEMPORARY_ERROR", "SERVICE_UNAVAILABLE", "TIMEOUT", "LINK_RESOLUTION_FAILED",
]);
const UNRESOLVED_ENGINE_CODES = new Set([
  "EXTRACTOR_FAILURE", "EXTRACTION_ENGINE_ERROR", "FACEBOOK_PHOTO_EXTRACTION_FAILED",
  "FACEBOOK_VIDEO_EXTRACTION_FAILED", "FORMAT_UNAVAILABLE", "FFMPEG_FAILURE",
]);
const INPUT_POLICY_CODES = new Set([
  "INVALID_URL", "BLOCKED_HOST", "UNSUPPORTED_PLATFORM", "UNSUPPORTED_MEDIA_TYPE",
  "DURATION_LIMIT", "FILE_TOO_LARGE",
]);
const CAPACITY_LIMIT_CODES = new Set(["QUEUE_OVERLOAD", "STORAGE_LIMIT"]);
const JOB_LIFECYCLE_CODES = new Set([
  "JOB_NOT_FOUND", "JOB_UNAUTHORIZED", "JOB_STATE_CONFLICT", "JOB_EXPIRED", "JOB_CANCELLED",
]);
const APPLICATION_DEFECT_CODES = new Set(["INTERNAL_ERROR", "EXTRACTOR_UNAVAILABLE"]);
const APPLICATION_DELIVERY_CHECKS = new Set([
  "fileEndpointMatchesNativeDownload", "fileEndpointHttpSuccess", "fileEndpointLengthsConsistent",
  "suggestedFilenameMatched", "browserNonempty", "browserNotHtml", "browserNotAuthDocument",
  "mimeMatchesInspectedMedia", "inspectorReadable", "ffprobeReadable", "pdfReadable", "zipReadable",
]);
const APPLICATION_ERROR_STAGES = new Set([
  "waitingForUiCompletion", "savingNativeDownload", "validatingNativeDownload", "verifyingFileEndpoint",
]);
const UI_OUTCOME_STAGES = new Set([
  "extractingInUi", "uiExtractionTerminal", "waitingForUiCompletion", "uiDownloadTerminal",
]);
const DISPLAYED_ERROR_CODES = new Set([
  ...PROVIDER_CONTENT_CODES, ...TRANSIENT_PROVIDER_CODES, ...UNRESOLVED_ENGINE_CODES,
  ...INPUT_POLICY_CODES, ...CAPACITY_LIMIT_CODES, ...JOB_LIFECYCLE_CODES, ...APPLICATION_DEFECT_CODES,
  "RATE_LIMITED",
]);

export function displayedErrorCode(text) {
  const matches = String(text ?? "").toUpperCase().match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? [];
  return matches.find((code) => DISPLAYED_ERROR_CODES.has(code)) ?? null;
}

export function itemErrorCode(item) {
  const category = String(item.failureCategory ?? "");
  return category.includes(":") ? category.slice(category.lastIndexOf(":") + 1) : null;
}

/** Distinguish the browser harness's own admission rejection from provider throttling. */
export function isBrowserAdmissionRateLimited(calls, baseUrl = "http://matrix.local") {
  if (!Array.isArray(calls)) return false;
  let admission;
  try { admission = new URL("/api/v1/extract", baseUrl); } catch { return false; }
  return calls.some((call) => {
    if (call?.method !== "POST" || call?.status !== 429 || call?.responseBody?.error?.code !== "RATE_LIMITED") return false;
    try {
      const url = new URL(String(call.url ?? ""), baseUrl);
      return url.origin === admission.origin && url.pathname === admission.pathname;
    } catch {
      return false;
    }
  });
}

export function classifyTerminalCode(code, context = {}) {
  const stage = String(context.stage ?? "");
  // Independent success in the separate API job prevents a UI/provider code,
  // or a codeless UI timeout, from being presented as proof of ownership.
  if (context.apiDelivered === true) {
    return { code: code ?? null, result: "failed", classification: "api_ui_outcome_conflict" };
  }
  if (!code) return null;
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
  if (INPUT_POLICY_CODES.has(code)) {
    return { code, result: "not_deliverable", classification: "input_or_policy_rejection" };
  }
  if (CAPACITY_LIMIT_CODES.has(code)) {
    return { code, result: "not_deliverable", classification: "application_capacity_limit" };
  }
  if (JOB_LIFECYCLE_CODES.has(code)) {
    return { code, result: "not_deliverable", classification: "job_lifecycle_non_delivery" };
  }
  if (APPLICATION_DEFECT_CODES.has(code)) {
    return { code, result: "failed", classification: "application_defect" };
  }
  if (UNRESOLVED_ENGINE_CODES.has(code)) {
    const operation = /download|waitingForUiCompletion/i.test(stage)
      ? "download"
      : /extract|submit/i.test(stage)
        ? "extraction"
        : "terminal";
    return { code, result: "failed", classification: `${operation}_failure_origin_unresolved` };
  }
  // A new code is evidence of a non-delivery, not proof of who owns it.
  return { code, result: "failed", classification: "unclassified" };
}

export function classifyFailedChecks(checks) {
  const applicationCheckFailed = Object.entries(checks).some(
    ([name, passed]) => !passed && APPLICATION_DELIVERY_CHECKS.has(name),
  );
  return applicationCheckFailed ? "application_defect" : "harness_defect";
}

export function classifyCaughtError(stage, current = "unclassified", context = {}) {
  if (current !== "unclassified") return current;
  if (context.apiDelivered === true && context.uiCompleted !== true && UI_OUTCOME_STAGES.has(stage)) {
    return "api_ui_outcome_conflict";
  }
  return APPLICATION_ERROR_STAGES.has(stage) ? "unclassified" : "harness_defect";
}
