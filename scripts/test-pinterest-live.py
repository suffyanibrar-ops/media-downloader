#!/usr/bin/env python3
"""Manual, metadata-only acceptance test for one public Pinterest short link.

This never supplies cookies, accounts or proxies and never attempts to bypass a
login, CAPTCHA, regional block or rate limit. It resolves pin.it, extracts the
canonical Pin's metadata and reports whether usable formats were discovered.
It does NOT download a media file and must not be presented as a download test.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from media_core.config import get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import extract_media
from media_core.platforms import Platform, normalize_url


def _format_count(media: dict) -> int:
    total = len(media.get("formats") or [])
    for item in media.get("items") or []:
        total += len(item.get("formats") or [])
    return total


def _safe_detail(value: str | None) -> str:
    # Logs and artifacts must not retain signed media URLs or query tokens.
    return re.sub(r"https?://\S+", "<redacted-url>", value or "")[:800]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json-out", type=Path, default=None)
    args = parser.parse_args()

    report: dict = {"checkedAt": datetime.now(timezone.utc).isoformat(), "ok": False}
    if os.environ.get("CONFIRM_PUBLIC", "").lower() != "true":
        report.update(code="CONFIRMATION_REQUIRED", message="Set CONFIRM_PUBLIC=true only for a public or owner-authorized Pin.")
        print(json.dumps(report), file=sys.stderr)
        return 2

    raw = os.environ.get("PINTEREST_SHORT_URL", "").strip()
    candidate = raw if "://" in raw else f"https://{raw}"
    try:
        hostname = (urlsplit(candidate).hostname or "").lower()
    except ValueError:
        hostname = ""
    if hostname != "pin.it":
        report.update(code=ErrorCode.INVALID_URL, message="PINTEREST_SHORT_URL must be a pin.it short link.")
        print(json.dumps(report), file=sys.stderr)
        return 2

    settings = get_settings()
    started = time.monotonic()
    try:
        validated = normalize_url(raw, settings)
        if validated.platform is not Platform.PINTEREST:
            raise MediaError(ErrorCode.INVALID_URL, message="The resolved URL is not a Pinterest Pin.")
        report["resolvedUrl"] = validated.url
        # Extract the canonical URL so the short link is resolved exactly once.
        media = extract_media(validated.url, settings)
        formats = _format_count(media)
        report.update(
            ok=formats > 0,
            title=media.get("title"),
            kind=media.get("kind"),
            itemCount=media.get("itemCount"),
            formatCount=formats,
            durationMs=int((time.monotonic() - started) * 1000),
        )
        if not formats:
            report.update(code=ErrorCode.UNSUPPORTED_CONTENT, message="The Pin exposed no downloadable formats.")
    except MediaError as exc:
        report.update(
            code=exc.code,
            message=exc.message,
            retryable=exc.retryable,
            detail=_safe_detail(exc.detail),
            durationMs=int((time.monotonic() - started) * 1000),
        )
    except Exception as exc:  # noqa: BLE001 - manual diagnostic must stay structured
        report.update(
            code=ErrorCode.INTERNAL_ERROR,
            message="Unexpected live-check failure.",
            detail=_safe_detail(f"{type(exc).__name__}: {exc}"),
            durationMs=int((time.monotonic() - started) * 1000),
        )

    encoded = json.dumps(report, ensure_ascii=False)
    print(encoded)
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(encoded + "\n", encoding="utf-8")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
