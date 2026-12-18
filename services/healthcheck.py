"""Opt-in platform health check.

Runs real extraction against a small matrix of maintained test media and
reports per-platform capability, duration and failure reasons. This is the
scheduled probe referenced by the "continuous platform health" section of the
README; it contacts external platforms, so it never runs as part of unit tests.

    PYTHONPATH=services:.runtime/pydeps python3 services/healthcheck.py --require

Exit codes: 0 = every *required* platform extracted, 1 = a required platform
failed, 2 = engine/runtime misconfigured. Optional platforms are reported
honestly but never fail the run (their test media is a best-effort candidate).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from media_core.config import get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import capabilities, extract_media

# Maintained matrix. `required` entries are public, stable reference media whose
# extraction is expected to work; optional entries may legitimately fail because
# of platform rate limiting, sessions or removed content.
TEST_MEDIA: list[dict[str, Any]] = [
    {
        "platform": "youtube",
        "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        "required": True,
        "note": "Me at the zoo — public, 19 s, stable reference video",
    },
    {
        "platform": "instagram",
        "url": "https://www.instagram.com/reel/CqLMk7oJ4mZ/",
        "required": False,
        "note": "unverified candidate; Instagram may rate-limit or require a session",
    },
    {
        "platform": "pinterest",
        "url": "https://www.pinterest.com/pin/10825381462809760/",
        "required": False,
        "note": "unverified candidate; the Pin may 404",
    },
    {
        "platform": "facebook",
        "url": "https://www.facebook.com/reel/1943984979901727",
        "required": False,
        "note": "public Reel; verified 2026-12-18. Facebook may rate-limit or gate from some networks",
    },
    {
        "platform": "linkedin",
        "url": "https://www.linkedin.com/feed/update/urn:li:activity:7501466755261820928",
        "required": False,
        "note": "public post; resolves through link-preview metadata. Login-gated posts will fail honestly",
    },
]


def _format_count(media: dict[str, Any]) -> int:
    total = len(media.get("formats") or [])
    for item in media.get("items") or []:
        total += len(item.get("formats") or [])
    return total


def main() -> int:
    parser = argparse.ArgumentParser(description="MediaLift platform health check")
    parser.add_argument("--json-out", type=Path, default=None, help="append the report as JSON lines")
    parser.add_argument("--require", action="store_true", help="exit non-zero when a required platform fails")
    args = parser.parse_args()

    settings = get_settings()
    caps = capabilities(settings)
    if not caps.get("engineVersion"):
        print("[health] the extraction engine is not installed (run scripts/bootstrap-runtime.sh)")
        return 2

    report: dict[str, Any] = {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "engine": {
            "ytDlp": caps["engineVersion"],
            "ejs": caps["ejsVersion"],
            "ffmpeg": caps["ffmpeg"],
            "jsRuntime": caps["jsRuntime"],
            "impersonation": caps["impersonation"],
        },
        "results": [],
    }

    failures = 0
    for entry in TEST_MEDIA:
        started = time.time()
        result: dict[str, Any] = {
            "platform": entry["platform"],
            "url": entry["url"],
            "required": entry["required"],
            "note": entry["note"],
        }
        try:
            media = extract_media(entry["url"], settings)
            result.update(
                {
                    "ok": True,
                    "title": media.get("title"),
                    "kind": media.get("kind"),
                    "isPlaylist": bool(media.get("isPlaylist")),
                    "itemCount": media.get("itemCount"),
                    "formatCount": _format_count(media),
                    "durationMs": int((time.time() - started) * 1000),
                }
            )
            print(f"[health] {entry['platform']:<10} OK   formats={result['formatCount']} title={result['title']!r}")
        except MediaError as exc:
            result.update(
                {
                    "ok": False,
                    "code": exc.code,
                    "message": exc.message,
                    "retryable": exc.retryable,
                    "detail": (exc.detail or "")[:400],
                    "durationMs": int((time.time() - started) * 1000),
                }
            )
            tag = "FAIL" if entry["required"] else "FAIL(optional)"
            print(f"[health] {entry['platform']:<10} {tag} {exc.code}: {exc.message}")
            if entry["required"] and exc.code not in (ErrorCode.RATE_LIMITED, ErrorCode.TIMEOUT):
                failures += 1
        report["results"].append(result)

    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        with args.json_out.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(report) + "\n")

    required_ok = sum(1 for r in report["results"] if r["required"] and r["ok"])
    required_total = sum(1 for r in report["results"] if r["required"])
    print(f"[health] required platforms extracted: {required_ok}/{required_total}")
    return 1 if (args.require and failures) else 0


if __name__ == "__main__":
    sys.exit(main())
