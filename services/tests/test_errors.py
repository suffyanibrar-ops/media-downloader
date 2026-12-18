from __future__ import annotations

from media_core.errors import ErrorCode, MediaError, map_extractor_error


def test_error_mapping_is_specific():
    cases = {
        "ERROR: [youtube] abc: Sign in to confirm you're not a bot": ErrorCode.CONTENT_UNAVAILABLE,
        "ERROR: [youtube] abc: Private video. Sign in if you've been granted access": ErrorCode.PRIVATE_CONTENT,
        "ERROR: [instagram] abc: Requested content is not available, rate-limit reached or login required": ErrorCode.LOGIN_REQUIRED,
        "ERROR: [youtube] abc: Video unavailable": ErrorCode.CONTENT_UNAVAILABLE,
        "ERROR: Unable to download webpage: HTTP Error 429: Too Many Requests": ErrorCode.RATE_LIMITED,
        "ERROR: Read timed out": ErrorCode.TIMEOUT,
        "ERROR: Requested format is not available": ErrorCode.FORMAT_UNAVAILABLE,
        "ERROR: Unsupported URL: https://example.com/x": ErrorCode.UNSUPPORTED_CONTENT,
        "ERROR: something completely unexpected": ErrorCode.EXTRACTOR_FAILURE,
    }
    for raw, expected in cases.items():
        mapped = map_extractor_error(raw)
        assert mapped.code == expected, (raw, mapped.code)
        assert mapped.to_public_dict()["message"]
        assert "httpStatus" in mapped.to_public_dict()


def test_public_error_dict_never_contains_detail():
    error = MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="secret internal stack trace")
    assert "detail" not in error.to_public_dict()
    assert "secret" not in error.to_public_dict()["message"]
    assert error.to_dict()["detail"] == "secret internal stack trace"


def test_http_statuses_are_sensible():
    assert MediaError(ErrorCode.INVALID_URL).http_status == 400
    assert MediaError(ErrorCode.RATE_LIMITED).http_status == 429
    assert MediaError(ErrorCode.JOB_NOT_FOUND).http_status == 404
    assert MediaError(ErrorCode.JOB_EXPIRED).http_status == 410
    assert MediaError(ErrorCode.QUEUE_OVERLOAD).http_status == 503
