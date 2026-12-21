/**
 * Structured error codes shared with the Python core (services/media_core/errors.py).
 * Internal diagnostics live in `detail` (server logs only); the API returns
 * `code` and a safe `message`.
 */
import { sanitizeDiagnostic } from "./diagnostics";

export const ErrorCode = {
  INVALID_URL: "INVALID_URL",
  BLOCKED_HOST: "BLOCKED_HOST",
  UNSUPPORTED_PLATFORM: "UNSUPPORTED_PLATFORM",
  UNSUPPORTED_CONTENT: "UNSUPPORTED_CONTENT",
  PRIVATE_CONTENT: "PRIVATE_CONTENT",
  LOGIN_REQUIRED: "LOGIN_REQUIRED",
  CONTENT_UNAVAILABLE: "CONTENT_UNAVAILABLE",
  LINK_RESOLUTION_FAILED: "LINK_RESOLUTION_FAILED",
  FACEBOOK_LOGIN_REQUIRED: "FACEBOOK_LOGIN_REQUIRED",
  FACEBOOK_CONTENT_PRIVATE: "FACEBOOK_CONTENT_PRIVATE",
  FACEBOOK_POST_DELETED: "FACEBOOK_POST_DELETED",
  FACEBOOK_MEDIA_NOT_FOUND: "FACEBOOK_MEDIA_NOT_FOUND",
  FACEBOOK_PHOTO_EXTRACTION_FAILED: "FACEBOOK_PHOTO_EXTRACTION_FAILED",
  FACEBOOK_VIDEO_EXTRACTION_FAILED: "FACEBOOK_VIDEO_EXTRACTION_FAILED",
  FACEBOOK_RATE_LIMITED: "FACEBOOK_RATE_LIMITED",
  FACEBOOK_TEMPORARY_ERROR: "FACEBOOK_TEMPORARY_ERROR",
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  EXTRACTION_ENGINE_ERROR: "EXTRACTION_ENGINE_ERROR",
  EXTRACTOR_FAILURE: "EXTRACTOR_FAILURE",
  EXTRACTOR_UNAVAILABLE: "EXTRACTOR_UNAVAILABLE",
  SERVICE_UNAVAILABLE: "SERVICE_UNAVAILABLE",
  RATE_LIMITED: "RATE_LIMITED",
  TIMEOUT: "TIMEOUT",
  FORMAT_UNAVAILABLE: "FORMAT_UNAVAILABLE",
  FFMPEG_FAILURE: "FFMPEG_FAILURE",
  QUEUE_OVERLOAD: "QUEUE_OVERLOAD",
  STORAGE_LIMIT: "STORAGE_LIMIT",
  DURATION_LIMIT: "DURATION_LIMIT",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  JOB_NOT_FOUND: "JOB_NOT_FOUND",
  JOB_UNAUTHORIZED: "JOB_UNAUTHORIZED",
  JOB_STATE_CONFLICT: "JOB_STATE_CONFLICT",
  JOB_EXPIRED: "JOB_EXPIRED",
  JOB_CANCELLED: "JOB_CANCELLED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

export const ERROR_MESSAGES: Record<ErrorCodeValue, string> = {
  INVALID_URL:
    "That does not look like a valid link. Paste a full https:// link to a supported post or video.",
  BLOCKED_HOST: "This address points to a private or internal destination and cannot be fetched.",
  UNSUPPORTED_PLATFORM:
    "This platform is not supported. We currently support YouTube, Instagram, Pinterest, Facebook, LinkedIn and TikTok links.",
  UNSUPPORTED_CONTENT: "This link does not contain downloadable media we can access.",
  PRIVATE_CONTENT:
    "This content is private. Only public or owner-authorized media can be processed.",
  LOGIN_REQUIRED:
    "This content requires a signed-in session, which we never collect or reuse.",
  CONTENT_UNAVAILABLE:
    "The content is unavailable. It may have been deleted, region-blocked or age-restricted.",
  LINK_RESOLUTION_FAILED:
    "We could not resolve this short link to a supported public post. Try again or use the full canonical URL.",
  FACEBOOK_LOGIN_REQUIRED:
    "Facebook requires a signed-in session for this post. We never collect or reuse accounts or cookies.",
  FACEBOOK_CONTENT_PRIVATE:
    "Facebook refused signed-out access. This post may be private or restricted to a specific audience.",
  FACEBOOK_POST_DELETED:
    "Facebook explicitly reported that this post was deleted or removed by its owner.",
  FACEBOOK_MEDIA_NOT_FOUND:
    "Facebook could not find the requested media. The post's availability remains unknown.",
  FACEBOOK_PHOTO_EXTRACTION_FAILED:
    "We could not extract a downloadable photo from this Facebook post. It may be text-only, restricted, or temporarily unavailable.",
  FACEBOOK_VIDEO_EXTRACTION_FAILED:
    "We could not extract a downloadable video from this Facebook link. It may be restricted or temporarily unavailable.",
  FACEBOOK_RATE_LIMITED:
    "Facebook rate-limited this request. Wait before trying again; we do not bypass rate limits.",
  FACEBOOK_TEMPORARY_ERROR:
    "Facebook or the connection to it is temporarily unavailable. Try again shortly.",
  UNSUPPORTED_MEDIA_TYPE:
    "No supported downloadable media was found. The post may be text-only, or its media availability could not be determined.",
  EXTRACTION_ENGINE_ERROR:
    "The extraction engine could not read Facebook's response. This does not establish why the media is unavailable.",
  EXTRACTOR_FAILURE:
    "The extractor could not read this page. Platform changes can break extraction temporarily.",
  EXTRACTOR_UNAVAILABLE: "The media engine is not available on this server yet. Try again shortly.",
  SERVICE_UNAVAILABLE:
    "The job service is not available on this deployment. Check the server configuration or try again shortly.",
  RATE_LIMITED: "Too many requests. Please wait a moment before trying again.",
  TIMEOUT: "The request took too long and was stopped.",
  FORMAT_UNAVAILABLE:
    "That format is no longer offered for this media. Re-check the available formats.",
  FFMPEG_FAILURE: "Media processing failed while merging or converting the streams.",
  QUEUE_OVERLOAD: "The service is busy right now. Please try again in a little while.",
  STORAGE_LIMIT: "Temporary storage is full. Please try again later.",
  DURATION_LIMIT: "This media is longer than the configured duration limit.",
  FILE_TOO_LARGE: "The resulting file would exceed the configured size limit.",
  JOB_NOT_FOUND: "We could not find that job. It may have expired and been removed.",
  JOB_UNAUTHORIZED: "This job belongs to a different session.",
  JOB_STATE_CONFLICT: "That action is not valid for the current job state.",
  JOB_EXPIRED: "This job expired and its temporary files were removed.",
  JOB_CANCELLED: "This job was cancelled.",
  INTERNAL_ERROR: "Something went wrong on our side. The request was logged with a correlation ID.",
};

const HTTP_STATUS: Partial<Record<ErrorCodeValue, number>> = {
  INVALID_URL: 400,
  BLOCKED_HOST: 422,
  UNSUPPORTED_PLATFORM: 422,
  UNSUPPORTED_CONTENT: 422,
  FORMAT_UNAVAILABLE: 422,
  PRIVATE_CONTENT: 403,
  LOGIN_REQUIRED: 403,
  CONTENT_UNAVAILABLE: 404,
  LINK_RESOLUTION_FAILED: 502,
  FACEBOOK_LOGIN_REQUIRED: 403,
  FACEBOOK_CONTENT_PRIVATE: 403,
  FACEBOOK_POST_DELETED: 410,
  FACEBOOK_MEDIA_NOT_FOUND: 404,
  FACEBOOK_PHOTO_EXTRACTION_FAILED: 502,
  FACEBOOK_VIDEO_EXTRACTION_FAILED: 502,
  FACEBOOK_RATE_LIMITED: 429,
  FACEBOOK_TEMPORARY_ERROR: 503,
  UNSUPPORTED_MEDIA_TYPE: 422,
  EXTRACTION_ENGINE_ERROR: 502,
  RATE_LIMITED: 429,
  QUEUE_OVERLOAD: 503,
  JOB_NOT_FOUND: 404,
  JOB_UNAUTHORIZED: 403,
  JOB_STATE_CONFLICT: 409,
  JOB_EXPIRED: 410,
  JOB_CANCELLED: 409,
  STORAGE_LIMIT: 507,
  DURATION_LIMIT: 422,
  FILE_TOO_LARGE: 413,
  TIMEOUT: 504,
  EXTRACTOR_FAILURE: 502,
  EXTRACTOR_UNAVAILABLE: 503,
  SERVICE_UNAVAILABLE: 503,
  FFMPEG_FAILURE: 500,
  INTERNAL_ERROR: 500,
};

export class AppError extends Error {
  readonly code: ErrorCodeValue;
  readonly userMessage: string;
  readonly detail?: string;
  readonly retryable: boolean;

  constructor(
    code: ErrorCodeValue,
    options: { message?: string; detail?: string; retryable?: boolean } = {},
  ) {
    const message = options.message ?? ERROR_MESSAGES[code] ?? ERROR_MESSAGES.INTERNAL_ERROR;
    super(message);
    this.name = "AppError";
    this.code = code;
    this.userMessage = message;
    this.detail = options.detail === undefined ? undefined : sanitizeDiagnostic(options.detail);
    this.retryable = options.retryable ?? false;
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code] ?? 500;
  }

  toPublic() {
    return {
      code: this.code,
      message: this.userMessage,
      retryable: this.retryable,
      httpStatus: this.httpStatus,
    };
  }
}

export function isErrorCode(value: unknown): value is ErrorCodeValue {
  return typeof value === "string" && value in ERROR_MESSAGES;
}

const RETRYABLE_SQLITE_CODES = new Set(["SQLITE_BUSY", "SQLITE_LOCKED"]);
const SQLITE_CODES = new Set([
  ...RETRYABLE_SQLITE_CODES,
  "SQLITE_CANTOPEN",
  "SQLITE_IOERR",
  "SQLITE_READONLY",
  "SQLITE_CORRUPT",
  "SQLITE_NOTADB",
  "SQLITE_FULL",
]);

function sqliteErrorCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string" && SQLITE_CODES.has(direct)) return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === "string" && SQLITE_CODES.has(nested)) return nested;
  }
  return error.name === "DatabaseInitializationError" ? "SQLITE_INIT" : null;
}

/** Normalise route failures into safe errors; SQLite outages are 503, not 500. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const databaseCode = sqliteErrorCode(error);
  if (databaseCode) {
    return new AppError(ErrorCode.SERVICE_UNAVAILABLE, {
      detail: `SQLite job store unavailable (${databaseCode}): ${error instanceof Error ? error.message : String(error)}`,
      retryable: RETRYABLE_SQLITE_CODES.has(databaseCode),
    });
  }
  if (error instanceof Error) {
    return new AppError(ErrorCode.INTERNAL_ERROR, { detail: `${error.name}: ${error.message}` });
  }
  return new AppError(ErrorCode.INTERNAL_ERROR, { detail: String(error) });
}
