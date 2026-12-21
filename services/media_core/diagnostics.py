"""Bounded, credential-safe diagnostics shared by the engine and its adapters.

Provider errors can contain expiring CDN URLs, cookies and tokens. Redaction must
happen before diagnostics reach SQLite, server logs or acceptance artifacts;
redacting only a test reporter is too late.
"""
from __future__ import annotations

import re
from typing import Any

_URL = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)
_FACEBOOK_AUTH_URL = re.compile(
    r"(?i)^https?://(?:[a-z0-9-]+\.)*facebook\.com/"
    r"(login(?:\.php)?|checkpoint|authwall)(?:[/?]|$)"
)
_SENSITIVE_LINE = re.compile(
    r"(?i)\b(cookie|set-cookie|authorization|proxy-authorization|x-api-key)"
    r"([\"']?\s*[:=]\s*[\"']?)[^\r\n]*"
)
_SENSITIVE_VALUE = re.compile(
    r"(?i)\b(po_?token|access_token|refresh_token|visitor_?data|signature|sig|pot|session|token)"
    r"([\"']?\s*[:=]\s*[\"']?)[^\s,;}\"']+"
)
_LONG_TOKEN = re.compile(r"[A-Za-z0-9_=-]{40,}")
_CONTROLS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _redact_url(match: re.Match[str]) -> str:
    """Keep only a generic auth-path marker needed by Facebook's classifier."""
    value = match.group(0)
    auth = _FACEBOOK_AUTH_URL.match(value)
    if auth:
        return f"https://facebook.com/{auth.group(1).lower()}/"
    return "<redacted-url>"


def sanitize_diagnostic(value: Any, limit: int = 4000) -> str:
    """Return bounded text with URLs, credentials and token-like values removed."""
    text = str(value or "")
    text = _URL.sub(_redact_url, text)
    # Header-style values can contain several cookies. Redact the rest of that
    # line rather than leaving a second cookie behind after the first semicolon.
    text = _SENSITIVE_LINE.sub(lambda match: f"{match.group(1)}{match.group(2)}<redacted>", text)
    text = _SENSITIVE_VALUE.sub(lambda match: f"{match.group(1)}{match.group(2)}<redacted>", text)
    text = _LONG_TOKEN.sub("<redacted-token>", text)
    text = _CONTROLS.sub("", text)
    return text[: max(0, limit)]
