#!/usr/bin/env python3
"""Manual acceptance test for one public Pinterest short link.

By default this resolves pin.it and extracts metadata only. An additional explicit
CONFIRM_DOWNLOAD=true together with --download permits exactly one selected-format
download. It never supplies cookies, accounts or proxies and never attempts to
bypass a login, CAPTCHA, regional block or rate limit. Downloaded media is hashed
and deleted with its temporary directory; only the JSON report is retained.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from media_core.config import Settings, get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import download_media, extract_media
from media_core.platforms import Platform, ValidatedUrl, normalize_url


def _format_count(media: dict) -> int:
    total = len(media.get("formats") or [])
    for item in media.get("items") or []:
        total += len(item.get("formats") or [])
    return total


def _safe_detail(value: str | None) -> str:
    # Logs and artifacts must not retain signed media URLs or query tokens.
    return re.sub(r"https?://\S+", "<redacted-url>", value or "")[:800]


def _write_report(report: dict, path: Path | None, *, error: bool = False) -> None:
    encoded = json.dumps(report, ensure_ascii=False)
    print(encoded, file=sys.stderr if error else sys.stdout)
    if path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(encoded + "\n", encoding="utf-8")


def _select_download(media: dict, option_id: str | None, item_index: int | None) -> tuple[str, int | None]:
    """Choose one server-offered format without parsing IDs or downloading a gallery.

    Public ``items`` is compacted, but ``item.index`` and ``format.itemIndex``
    retain the original extractor position required by the download adapter.
    """
    items = [item for item in (media.get("items") or []) if isinstance(item, dict)]
    selected_item_index: int | None = None
    if items:
        if item_index is None:
            if len(items) != 1:
                raise MediaError(
                    ErrorCode.FORMAT_UNAVAILABLE,
                    message="This Pin has multiple items. Choose one item for this one-file live check.",
                    detail="original source item index required for a multi-item Pin",
                )
            selected_item = items[0]
        else:
            selected_item = next((item for item in items if item.get("index") == item_index), None)
            if selected_item is None:
                raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=f"source item {item_index} not present")
        selected_item_index = selected_item.get("index")
        if (
            not isinstance(selected_item_index, int)
            or isinstance(selected_item_index, bool)
            or selected_item_index < 0
        ):
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="gallery item has no valid original index")
        formats = [fmt for fmt in (selected_item.get("formats") or []) if isinstance(fmt, dict)]
    else:
        if item_index is not None:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="item index supplied for a single-item Pin")
        formats = [fmt for fmt in (media.get("formats") or []) if isinstance(fmt, dict)]

    if option_id:
        selected = next((fmt for fmt in formats if str(fmt.get("id")) == option_id), None)
        if selected is None:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=f"option {option_id} was not offered")
    elif formats:
        selected = formats[0]
    else:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="the selected item exposed no formats")
    selected_id = str(selected.get("id") or "")
    if not selected_id:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="the selected format has no ID")
    if selected_item_index is not None and selected.get("itemIndex") != selected_item_index:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="selected format has a mismatched original item index")
    return selected_id, selected_item_index


def _download_one(
    validated: ValidatedUrl,
    media: dict,
    settings: Settings,
    option_id: str | None,
    item_index: int | None,
) -> dict:
    selected_id, selected_item = _select_download(media, option_id, item_index)
    settings.storage_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pinterest-live-", dir=settings.storage_root) as directory:
        job_dir = Path(directory).resolve()
        result = download_media(
            validated.url,
            selected_id,
            job_dir,
            item_index=selected_item,
            settings=settings,
        )
        stored_path = Path(result["storedPath"]).resolve()
        if job_dir not in stored_path.parents or not stored_path.is_file():
            raise MediaError(ErrorCode.INTERNAL_ERROR, detail="download result escaped its temporary directory")

        digest = hashlib.sha256()
        with stored_path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        size = stored_path.stat().st_size
        if size <= 0 or size != result.get("sizeBytes"):
            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="downloaded size changed during verification")
        output = result.get("outputInfo") or {}
        return {
            "optionId": selected_id,
            "itemIndex": selected_item,
            "fileName": result.get("fileName"),
            "mimeType": result.get("mimeType"),
            "container": result.get("container"),
            "sizeBytes": size,
            "sha256": digest.hexdigest(),
            "width": output.get("width"),
            "height": output.get("height"),
            "durationSeconds": output.get("durationSeconds"),
            "hasVideo": output.get("hasVideo"),
            "hasAudio": output.get("hasAudio"),
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--download", action="store_true", help="Download one selected format after explicit confirmation")
    parser.add_argument("--option-id", default=None, help="Server-returned format ID; defaults to the first offered format")
    parser.add_argument("--item-index", type=int, default=None, help="Original zero-based source index for a multi-item Pin")
    args = parser.parse_args()
    if not args.download and (args.option_id or args.item_index is not None):
        parser.error("--option-id and --item-index require --download")

    report: dict = {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "ok": False,
        "mode": "download" if args.download else "metadata",
    }
    if os.environ.get("CONFIRM_PUBLIC", "").lower() != "true":
        report.update(code="CONFIRMATION_REQUIRED", message="Set CONFIRM_PUBLIC=true only for a public or owner-authorized Pin.")
        _write_report(report, args.json_out, error=True)
        return 2
    if args.download and os.environ.get("CONFIRM_DOWNLOAD", "").lower() != "true":
        report.update(
            code="CONFIRMATION_REQUIRED",
            message="Set CONFIRM_DOWNLOAD=true and pass --download only when one file download is explicitly authorized.",
        )
        _write_report(report, args.json_out, error=True)
        return 2

    raw = os.environ.get("PINTEREST_SHORT_URL", "").strip()
    candidate = raw if "://" in raw else f"https://{raw}"
    try:
        hostname = (urlsplit(candidate).hostname or "").lower()
    except ValueError:
        hostname = ""
    if hostname != "pin.it":
        report.update(code=ErrorCode.INVALID_URL, message="PINTEREST_SHORT_URL must be a pin.it short link.")
        _write_report(report, args.json_out, error=True)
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
        )
        if not formats:
            raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message="The Pin exposed no downloadable formats.")
        if args.download:
            report["download"] = _download_one(
                validated,
                media,
                settings,
                args.option_id,
                args.item_index,
            )
            report["ok"] = True
        report["durationMs"] = int((time.monotonic() - started) * 1000)
    except MediaError as exc:
        report.update(
            ok=False,
            code=exc.code,
            message=exc.message,
            retryable=exc.retryable,
            detail=_safe_detail(exc.detail),
            durationMs=int((time.monotonic() - started) * 1000),
        )
    except Exception as exc:  # noqa: BLE001 - manual diagnostic must stay structured
        report.update(
            ok=False,
            code=ErrorCode.INTERNAL_ERROR,
            message="Unexpected live-check failure.",
            detail=_safe_detail(f"{type(exc).__name__}: {exc}"),
            durationMs=int((time.monotonic() - started) * 1000),
        )

    _write_report(report, args.json_out)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
