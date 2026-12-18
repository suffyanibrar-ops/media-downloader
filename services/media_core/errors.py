"""Structured error codes and safe, user-facing messages.

Internal diagnostics stay in `detail` (server logs only); the public API returns
`code` and `message`.
"""
from __future__ import annotations


class ErrorCode:
    INVALID_URL = "INVALID_URL"
    BLOCKED_HOST = "BLOCKED_HOST"
    UNSUPPORTED_PLATFORM = "UNSUPPORTED_PLATFORM"
    UNSUPPORTED_CONTENT = "UNSUPPORTED_CONTENT"
    PRIVATE_CONTENT = "PRIVATE_CONTENT"
    LOGIN_REQUIRED = "LOGIN_REQUIRED"
    CONTENT_UNAVAILABLE = "CONTENT_UNAVAILABLE"
    EXTRACTOR_FAILURE = "EXTRACTOR_FAILURE"
    EXTRACTOR_UNAVAILABLE = "EXTRACTOR_UNAVAILABLE"
    SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE"
    RATE_LIMITED = "RATE_LIMITED"
    TIMEOUT = "TIMEOUT"
    FORMAT_UNAVAILABLE = "FORMAT_UNAVAILABLE"
    FFMPEG_FAILURE = "FFMPEG_FAILURE"
    QUEUE_OVERLOAD = "QUEUE_OVERLOAD"
    STORAGE_LIMIT = "STORAGE_LIMIT"
    DURATION_LIMIT = "DURATION_LIMIT"
    FILE_TOO_LARGE = "FILE_TOO_LARGE"
    JOB_NOT_FOUND = "JOB_NOT_FOUND"
    JOB_UNAUTHORIZED = "JOB_UNAUTHORIZED"
    JOB_STATE_CONFLICT = "JOB_STATE_CONFLICT"
    JOB_EXPIRED = "JOB_EXPIRED"
    JOB_CANCELLED = "JOB_CANCELLED"
    INTERNAL_ERROR = "INTERNAL_ERROR"


HTTP_STATUS = {
    ErrorCode.INVALID_URL: 400,
    ErrorCode.BLOCKED_HOST: 422,
    ErrorCode.UNSUPPORTED_PLATFORM: 422,
    ErrorCode.UNSUPPORTED_CONTENT: 422,
    ErrorCode.FORMAT_UNAVAILABLE: 422,
    ErrorCode.PRIVATE_CONTENT: 403,
    ErrorCode.LOGIN_REQUIRED: 403,
    ErrorCode.CONTENT_UNAVAILABLE: 404,
    ErrorCode.CONTENT_UNAVAILABLE + "_GONE": 410,
    ErrorCode.RATE_LIMITED: 429,
    ErrorCode.QUEUE_OVERLOAD: 503,
    ErrorCode.JOB_NOT_FOUND: 404,
    ErrorCode.JOB_UNAUTHORIZED: 403,
    ErrorCode.JOB_STATE_CONFLICT: 409,
    ErrorCode.JOB_EXPIRED: 410,
    ErrorCode.JOB_CANCELLED: 409,
    ErrorCode.STORAGE_LIMIT: 507,
    ErrorCode.DURATION_LIMIT: 422,
    ErrorCode.FILE_TOO_LARGE: 413,
    ErrorCode.TIMEOUT: 504,
    ErrorCode.EXTRACTOR_FAILURE: 502,
    ErrorCode.EXTRACTOR_UNAVAILABLE: 503,
    ErrorCode.SERVICE_UNAVAILABLE: 503,
    ErrorCode.FFMPEG_FAILURE: 500,
    ErrorCode.INTERNAL_ERROR: 500,
}

MESSAGES = {
    ErrorCode.INVALID_URL: "That does not look like a valid link. Paste a full https:// link to a supported post or video.",
    ErrorCode.BLOCKED_HOST: "This address points to a private or internal destination and cannot be fetched.",
    ErrorCode.UNSUPPORTED_PLATFORM: "This platform is not supported. We currently support YouTube, Instagram, Pinterest, Facebook and LinkedIn links.",
    ErrorCode.UNSUPPORTED_CONTENT: "This link does not contain downloadable media we can access.",
    ErrorCode.PRIVATE_CONTENT: "This content is private. Only public or owner-authorized media can be processed.",
    ErrorCode.LOGIN_REQUIRED: "This content requires a signed-in session, which we never collect or reuse.",
    ErrorCode.CONTENT_UNAVAILABLE: "The content is unavailable. It may have been deleted, region-blocked or age-restricted.",
    ErrorCode.EXTRACTOR_FAILURE: "The extractor could not read this page. Platform changes can break extraction temporarily.",
    ErrorCode.EXTRACTOR_UNAVAILABLE: "The media engine is not available on this server yet. Try again shortly.",
    ErrorCode.SERVICE_UNAVAILABLE: "The media service is temporarily unavailable. Try again shortly.",
    ErrorCode.RATE_LIMITED: "Too many requests. Please wait a moment before trying again.",
    ErrorCode.TIMEOUT: "The request took too long and was stopped.",
    ErrorCode.FORMAT_UNAVAILABLE: "That format is no longer offered for this media. Re-check the available formats.",
    ErrorCode.FFMPEG_FAILURE: "Media processing failed while merging or converting the streams.",
    ErrorCode.QUEUE_OVERLOAD: "The service is busy right now. Please try again in a little while.",
    ErrorCode.STORAGE_LIMIT: "Temporary storage is full. Please try again later.",
    ErrorCode.DURATION_LIMIT: "This media is longer than the configured duration limit.",
    ErrorCode.FILE_TOO_LARGE: "The resulting file would exceed the configured size limit.",
    ErrorCode.JOB_NOT_FOUND: "We could not find that job. It may have expired and been removed.",
    ErrorCode.JOB_UNAUTHORIZED: "This job belongs to a different session.",
    ErrorCode.JOB_STATE_CONFLICT: "That action is not valid for the current job state.",
    ErrorCode.JOB_EXPIRED: "This job expired and its temporary files were removed.",
    ErrorCode.JOB_CANCELLED: "This job was cancelled.",
    ErrorCode.INTERNAL_ERROR: "Something went wrong on our side. The request was logged with a correlation ID.",
}


class MediaError(Exception):
    def __init__(self, code: str, message: str | None = None, *, detail: str | None = None, retryable: bool = False):
        self.code = code
        self.message = message or MESSAGES.get(code, MESSAGES[ErrorCode.INTERNAL_ERROR])
        self.detail = detail
        self.retryable = retryable
        super().__init__(f"{code}: {self.message}")

    @property
    def http_status(self) -> int:
        return HTTP_STATUS.get(self.code, 500)

    def to_public_dict(self) -> dict:
        return {
            "code": self.code,
            "message": self.message,
            "retryable": self.retryable,
            "httpStatus": self.http_status,
        }

    def to_dict(self) -> dict:
        return {**self.to_public_dict(), "detail": self.detail}


def map_extractor_error(raw: str) -> MediaError:
    """Translate yt-dlp / platform error text into a structured MediaError."""
    text = (raw or "").lower()
    detail = (raw or "")[:2000]

    # Bot/verification challenges are not login requirements: we never bypass them.
    if any(k in text for k in ("not a bot", "confirm you’re not a bot", "confirm you're not a bot")):
        return MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message="The platform asked for a signed-in verification challenge, which we do not bypass.",
            detail=detail,
        )
    if any(k in text for k in ("login required", "requires authentication", "sign in to", "cookies", "you need to log in", "login_required")):
        return MediaError(ErrorCode.LOGIN_REQUIRED, detail=detail)
    if any(k in text for k in ("private video", "this video is private", "is private", "private account", "not authorized", "you don't have permission")):
        return MediaError(ErrorCode.PRIVATE_CONTENT, detail=detail)
    if any(k in text for k in ("video unavailable", "has been removed", "does not exist", "404", "not found", "no video formats found", "missing url", "removed by the uploader")):
        return MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail=detail)
    if any(k in text for k in ("age-restricted", "age restricted", "confirm your age", "inappropriate for some users")):
        return MediaError(ErrorCode.CONTENT_UNAVAILABLE, message="This content is age-restricted and cannot be processed without a signed-in session.", detail=detail)
    if any(k in text for k in ("not available in your country", "geo restricted", "blocked it in your country", "region")):
        return MediaError(ErrorCode.CONTENT_UNAVAILABLE, message="This content is region-restricted from our servers.", detail=detail)
    if any(k in text for k in ("http error 429", "too many requests", "rate limit", "rate-limit")):
        return MediaError(ErrorCode.RATE_LIMITED, detail=detail, retryable=True)
    if any(k in text for k in ("timed out", "timeout", "read operation timed out")):
        return MediaError(ErrorCode.TIMEOUT, detail=detail, retryable=True)
    if any(k in text for k in ("unsupported url", "no suitable extractor", "is not a valid url")):
        return MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail=detail)
    if any(k in text for k in ("requested format is not available", "format is not available")):
        return MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=detail)
    return MediaError(ErrorCode.EXTRACTOR_FAILURE, detail=detail)
