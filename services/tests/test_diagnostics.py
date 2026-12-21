"""Regression tests for credential-safe engine diagnostics."""
from __future__ import annotations

from media_core.diagnostics import sanitize_diagnostic
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import YtDlpAdapter, _CaptureLogger


def test_sanitizer_removes_signed_urls_cookies_authorization_and_tokens():
    raw = (
        "GET https://cdn.example/video?sig=short&exp=999 failed\n"
        "Cookie: session=short; other=also-secret\n"
        "Authorization: Bearer short-token\n"
        "po_token=token-value signature=abc123 " + "A" * 60 + "\x07"
    )
    safe = sanitize_diagnostic(raw)
    assert "https://" not in safe
    assert "short-token" not in safe
    assert "also-secret" not in safe
    assert "token-value" not in safe
    assert "abc123" not in safe
    assert "A" * 60 not in safe
    assert "\x07" not in safe
    assert "<redacted-url>" in safe
    assert "<redacted-token>" in safe


def test_facebook_auth_marker_preserves_classification_without_private_query():
    safe = sanitize_diagnostic(
        "redirect https://www.facebook.com/login/?next=%2Fphoto.php%3Ffbid%3Dsecret&sig=do-not-retain"
    )
    assert safe == "redirect https://facebook.com/login/"
    assert "photo.php" not in safe
    assert "do-not-retain" not in safe


def test_media_error_sanitizes_initial_and_later_detail_assignments():
    error = MediaError(
        ErrorCode.EXTRACTOR_FAILURE,
        detail="initial https://cdn.example/signed?sig=secret",
    )
    assert "https://" not in (error.detail or "")
    error.detail = "fallback Cookie: session=do-not-retain\n" + "B" * 70
    assert "do-not-retain" not in (error.detail or "")
    assert "B" * 70 not in (error.detail or "")
    assert "detail" not in error.to_public_dict()


def test_capture_logger_and_adapter_mapping_never_reintroduce_raw_urls():
    logger = _CaptureLogger()
    logger.debug("Downloading https://cdn.example/video?sig=secret with Cookie: session=do-not-retain")
    raw = (
        "ERROR: [youtube] abc: Sign in to confirm you're not a bot; "
        "https://cdn.example/player?pot=secret Cookie: session=do-not-retain"
    )
    mapped = YtDlpAdapter()._map_error(raw, logger)
    serialized = "\n".join([*logger.messages, *logger.errors, mapped.detail or ""])
    assert mapped.code == ErrorCode.CONTENT_UNAVAILABLE
    assert "not a bot" in serialized
    assert "https://" not in serialized
    assert "do-not-retain" not in serialized
    assert "pot=secret" not in serialized
