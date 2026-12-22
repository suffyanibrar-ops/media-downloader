"""Structured error codes and safe, user-facing messages.

Internal diagnostics stay in `detail` (server logs only); the public API returns
`code` and `message`.
"""
from __future__ import annotations

import re

from .diagnostics import sanitize_diagnostic


class ErrorCode:
    INVALID_URL = "INVALID_URL"
    BLOCKED_HOST = "BLOCKED_HOST"
    UNSUPPORTED_PLATFORM = "UNSUPPORTED_PLATFORM"
    UNSUPPORTED_CONTENT = "UNSUPPORTED_CONTENT"
    PRIVATE_CONTENT = "PRIVATE_CONTENT"
    LOGIN_REQUIRED = "LOGIN_REQUIRED"
    CONTENT_UNAVAILABLE = "CONTENT_UNAVAILABLE"
    LINK_RESOLUTION_FAILED = "LINK_RESOLUTION_FAILED"
    FACEBOOK_LOGIN_REQUIRED = "FACEBOOK_LOGIN_REQUIRED"
    FACEBOOK_CONTENT_PRIVATE = "FACEBOOK_CONTENT_PRIVATE"
    FACEBOOK_POST_DELETED = "FACEBOOK_POST_DELETED"
    FACEBOOK_MEDIA_NOT_FOUND = "FACEBOOK_MEDIA_NOT_FOUND"
    FACEBOOK_PHOTO_EXTRACTION_FAILED = "FACEBOOK_PHOTO_EXTRACTION_FAILED"
    FACEBOOK_VIDEO_EXTRACTION_FAILED = "FACEBOOK_VIDEO_EXTRACTION_FAILED"
    FACEBOOK_RATE_LIMITED = "FACEBOOK_RATE_LIMITED"
    FACEBOOK_TEMPORARY_ERROR = "FACEBOOK_TEMPORARY_ERROR"
    UNSUPPORTED_MEDIA_TYPE = "UNSUPPORTED_MEDIA_TYPE"
    EXTRACTION_ENGINE_ERROR = "EXTRACTION_ENGINE_ERROR"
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
    ErrorCode.LINK_RESOLUTION_FAILED: 502,
    ErrorCode.FACEBOOK_LOGIN_REQUIRED: 403,
    ErrorCode.FACEBOOK_CONTENT_PRIVATE: 403,
    ErrorCode.FACEBOOK_POST_DELETED: 410,
    ErrorCode.FACEBOOK_MEDIA_NOT_FOUND: 404,
    ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED: 502,
    ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED: 502,
    ErrorCode.FACEBOOK_RATE_LIMITED: 429,
    ErrorCode.FACEBOOK_TEMPORARY_ERROR: 503,
    ErrorCode.UNSUPPORTED_MEDIA_TYPE: 422,
    ErrorCode.EXTRACTION_ENGINE_ERROR: 502,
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
    ErrorCode.UNSUPPORTED_PLATFORM: "This platform is not supported. We currently support YouTube, Instagram, Pinterest, Facebook, LinkedIn and TikTok links.",
    ErrorCode.UNSUPPORTED_CONTENT: "This link does not contain downloadable media we can access.",
    ErrorCode.PRIVATE_CONTENT: "This content is private. Only public or owner-authorized media can be processed.",
    ErrorCode.LOGIN_REQUIRED: "This content requires a signed-in session, which we never collect or reuse.",
    ErrorCode.CONTENT_UNAVAILABLE: "The content is unavailable. It may have been deleted, region-blocked or age-restricted.",
    ErrorCode.LINK_RESOLUTION_FAILED: "We could not resolve this short link to a supported public post. Try again or use the full canonical URL.",
    ErrorCode.FACEBOOK_LOGIN_REQUIRED: "Facebook requires a signed-in session for this post. We never collect or reuse accounts or cookies.",
    ErrorCode.FACEBOOK_CONTENT_PRIVATE: "Facebook refused signed-out access. This post may be private or restricted to a specific audience.",
    ErrorCode.FACEBOOK_POST_DELETED: "Facebook explicitly reported that this post was deleted or removed by its owner.",
    ErrorCode.FACEBOOK_MEDIA_NOT_FOUND: "Facebook could not find the requested media. The post's availability remains unknown.",
    ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED: "We could not extract a downloadable photo from this Facebook post. It may be text-only, restricted, or temporarily unavailable.",
    ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED: "We could not extract a downloadable video from this Facebook link. It may be restricted or temporarily unavailable.",
    ErrorCode.FACEBOOK_RATE_LIMITED: "Facebook rate-limited this request. Wait before trying again; we do not bypass rate limits.",
    ErrorCode.FACEBOOK_TEMPORARY_ERROR: "Facebook or the connection to it is temporarily unavailable. Try again shortly.",
    ErrorCode.UNSUPPORTED_MEDIA_TYPE: "No supported downloadable media was found. The post may be text-only, or its media availability could not be determined.",
    ErrorCode.EXTRACTION_ENGINE_ERROR: "The extraction engine could not read Facebook's response. This does not establish why the media is unavailable.",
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
    def detail(self) -> str | None:
        return self._detail

    @detail.setter
    def detail(self, value: str | None) -> None:
        # Also sanitize later assignments made while appending Open Graph or
        # extractor context; constructor-only redaction would leave a leak path.
        self._detail = sanitize_diagnostic(value) if value is not None else None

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
    detail = sanitize_diagnostic(raw, 2000)

    # Bot/verification challenges are not login requirements: we never bypass them.
    if any(k in text for k in ("not a bot", "confirm you’re not a bot", "confirm you're not a bot")):
        return MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message=(
                "The platform asked this server to verify its signed-out request. "
                "The link may still work in your browser, but this server cannot download it "
                "while verification is required. Changing the link format will not help."
            ),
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
    if re.search(r"\bhttp(?:\s+error)?\s+5\d\d\b", text) or any(
        k in text for k in ("connection reset", "connection closed", "connection aborted", "tls", "ssl")
    ):
        return MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail=detail, retryable=True)
    if any(k in text for k in ("timed out", "timeout", "read operation timed out")):
        return MediaError(ErrorCode.TIMEOUT, detail=detail, retryable=True)
    if any(k in text for k in ("unsupported url", "no suitable extractor", "is not a valid url")):
        return MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail=detail)
    if any(k in text for k in ("requested format is not available", "format is not available")):
        return MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=detail)
    return MediaError(ErrorCode.EXTRACTOR_FAILURE, detail=detail)
