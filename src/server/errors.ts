/**
 * Structured error codes shared with the Python core (services/media_core/errors.py).
 * Internal diagnostics live in `detail` (server logs only); the API returns
 * `code` and a safe `message`.
 */
export const ErrorCode = {
  INVALID_URL: "INVALID_URL",
  BLOCKED_HOST: "BLOCKED_HOST",
  UNSUPPORTED_PLATFORM: "UNSUPPORTED_PLATFORM",
  UNSUPPORTED_CONTENT: "UNSUPPORTED_CONTENT",
  PRIVATE_CONTENT: "PRIVATE_CONTENT",
  LOGIN_REQUIRED: "LOGIN_REQUIRED",
  CONTENT_UNAVAILABLE: "CONTENT_UNAVAILABLE",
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
    "This platform is not supported. We currently support YouTube, Instagram and Pinterest links.",
  UNSUPPORTED_CONTENT: "This link does not contain downloadable media we can access.",
  PRIVATE_CONTENT:
    "This content is private. Only public or owner-authorized media can be processed.",
  LOGIN_REQUIRED:
    "This content requires a signed-in session, which we never collect or reuse.",
  CONTENT_UNAVAILABLE:
    "The content is unavailable. It may have been deleted, region-blocked or age-restricted.",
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
    this.detail = options.detail;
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

/** Postgres/pg error codes that mean "the database is not reachable right now". */
const DATABASE_DOWN_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ECONNRESET",
  "EHOSTUNREACH",
  "EPIPE",
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "08000", // connection_exception
  "08003", // connection_does_not_exist
  "08006", // connection_failure
]);

function isDatabaseUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // src/db is dependency-light on purpose: match by name so this module does not
  // pull the pg driver into places that only need error types.
  if (error.name === "DatabaseNotConfiguredError") return true;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && DATABASE_DOWN_CODES.has(code)) return true;
  const message = error.message.toLowerCase();
  return (
    message.includes("timeout exceeded when trying to connect") ||
    message.includes("connection terminated unexpectedly") ||
    message.includes("terminating connection due to administrator command") ||
    message.includes("password authentication failed")
  );
}

/**
 * Normalise anything thrown by a route handler into a safe, structured error.
 * Keeps unexpected failures at 500, but reports configuration/connectivity
 * problems for what they are (503) instead of a generic server error.
 */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (isDatabaseUnavailable(error)) {
    const detail =
      error instanceof Error && error.name === "DatabaseNotConfiguredError"
        ? "DATABASE_URL is not configured on this deployment"
        : `database unreachable: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
    return new AppError(ErrorCode.SERVICE_UNAVAILABLE, { detail, retryable: true });
  }
  if (error instanceof Error) {
    return new AppError(ErrorCode.INTERNAL_ERROR, { detail: `${error.name}: ${error.message}` });
  }
  return new AppError(ErrorCode.INTERNAL_ERROR, { detail: String(error) });
}
