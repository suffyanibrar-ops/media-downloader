#!/usr/bin/env python3
"""Manual signed-out Facebook integration check with resolver diagnostics.

Metadata is the default. --download plus CONFIRM_DOWNLOAD=true permits one
server-selected format download. No accounts, cookies, proxies or access-control
bypasses are used. Temporary media is verified, hashed and deleted; only a
sanitized JSON report is retained.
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
from importlib.metadata import version
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from media_core import extractors
from media_core.config import Settings, get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import download_media, extract_media
from media_core.platforms import Platform, detect_platform, normalize_url


def _safe_url(value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parts = urlsplit(value)
        safe_keys = {"v", "fbid", "id", "set", "type", "story_fbid", "substory_index"}
        query = urlencode([(key, item) for key, item in parse_qsl(parts.query) if key in safe_keys])
        return urlunsplit((parts.scheme, parts.hostname or "", parts.path, query, ""))
    except ValueError:
        return "<invalid-url>"


def _safe_detail(value: str | None) -> str:
    return re.sub(r"https?://\S+", "<redacted-url>", value or "")[:1600]


def _write_report(report: dict, path: Path | None, *, error: bool = False) -> None:
    encoded = json.dumps(report, ensure_ascii=False)
    print(encoded, file=sys.stderr if error else sys.stdout)
    if path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(encoded + "\n", encoding="utf-8")


def _format_count(media: dict) -> int:
    return len(media.get("formats") or []) + sum(len(item.get("formats") or []) for item in media.get("items") or [])


def _format_summaries(media: dict) -> list[dict]:
    rows: list[dict] = []

    def append(formats: object, item_index: int | None) -> None:
        for option in formats or []:
            if not isinstance(option, dict):
                continue
            rows.append({
                "id": option.get("id"),
                "itemIndex": item_index,
                "kind": option.get("kind"),
                "label": option.get("label"),
                "container": option.get("container"),
                "width": option.get("width"),
                "height": option.get("height"),
            })

    append(media.get("formats"), None)
    for item in media.get("items") or []:
        if isinstance(item, dict):
            index = item.get("index")
            append(item.get("formats"), index if isinstance(index, int) and not isinstance(index, bool) else None)
    return rows


def _select_option(media: dict, option_id: str | None, item_index: int | None) -> tuple[str, int | None]:
    items = [item for item in (media.get("items") or []) if isinstance(item, dict)]
    selected_item_index: int | None = None
    if items:
        if item_index is None:
            if len(items) != 1:
                raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, message="Choose one item for this multi-media post.")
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
        formats = selected_item.get("formats") or []
    else:
        if item_index is not None:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="item index supplied for single media")
        formats = media.get("formats") or []
    if option_id:
        selected = next((option for option in formats if str(option.get("id")) == option_id), None)
        if selected is None:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=f"option {option_id} was not returned")
    elif formats:
        selected = formats[0]
    else:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="no formats returned")
    selected_id = str(selected.get("id") or "")
    if not selected_id:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="selected option has no ID")
    return selected_id, selected_item_index


def _download_one(raw_url: str, media: dict, settings: Settings, option_id: str | None, item_index: int | None) -> dict:
    selected_id, selected_item = _select_option(media, option_id, item_index)
    settings.storage_root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="facebook-live-", dir=settings.storage_root) as directory:
        job_dir = Path(directory).resolve()
        result = download_media(raw_url, selected_id, job_dir, item_index=selected_item, settings=settings)
        stored = Path(result["storedPath"]).resolve()
        if job_dir not in stored.parents or not stored.is_file():
            raise MediaError(ErrorCode.INTERNAL_ERROR, detail="download escaped its temporary directory")
        digest = hashlib.sha256()
        with stored.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        size = stored.stat().st_size
        if size <= 0 or size != result.get("sizeBytes"):
            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="downloaded size changed during verification")
        output = result.get("outputInfo") or {}
        if output.get("verified") is not True:
            raise MediaError(
                ErrorCode.EXTRACTOR_UNAVAILABLE,
                detail="manual download refused output without literal ffprobe verification",
            )
        if output.get("sizeBytes") != size:
            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="probe and downloaded sizes differ")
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
            "verification": "ffprobe + envelope/probe/disk size + SHA-256",
        }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json-out", type=Path)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--option-id")
    parser.add_argument("--item-index", type=int)
    args = parser.parse_args()
    if not args.download and (args.option_id or args.item_index is not None):
        parser.error("--option-id and --item-index require --download")

    report: dict = {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "ok": False,
        "mode": "download" if args.download else "metadata",
        "engine": {"ytDlp": version("yt-dlp")},
        "trace": [],
    }
    if os.environ.get("CONFIRM_PUBLIC", "").lower() != "true":
        report.update(code="CONFIRMATION_REQUIRED", message="Set CONFIRM_PUBLIC=true for a public/owner-authorized URL.")
        _write_report(report, args.json_out, error=True)
        return 2
    if args.download and os.environ.get("CONFIRM_DOWNLOAD", "").lower() != "true":
        report.update(code="CONFIRMATION_REQUIRED", message="Separate CONFIRM_DOWNLOAD=true is required for one file download.")
        _write_report(report, args.json_out, error=True)
        return 2

    raw = os.environ.get("FACEBOOK_URL", "").strip()
    candidate = raw if "://" in raw else f"https://{raw}"
    try:
        hostname = (urlsplit(candidate).hostname or "").lower()
    except ValueError:
        hostname = ""
    settings = get_settings()
    if detect_platform(hostname, settings) is not Platform.FACEBOOK:
        report.update(code=ErrorCode.INVALID_URL, message="FACEBOOK_URL must be a supported Facebook URL.")
        _write_report(report, args.json_out, error=True)
        return 2
    report["originalUrl"] = _safe_url(raw)
    report["engine"].update(ffmpeg=settings.has_ffmpeg, ffprobe=bool(settings.ffprobe))

    operation = "extract"
    original_resolve = extractors.resolve_redirects

    def traced_resolve(url, **kwargs):
        try:
            resolved = original_resolve(url, **kwargs)
        except Exception as exc:
            report["trace"].append({"operation": operation, "stage": "resolve", "input": _safe_url(url), "ok": False, "errorType": type(exc).__name__})
            raise
        report["trace"].append({"operation": operation, "stage": "resolve", "input": _safe_url(url), "output": _safe_url(resolved), "ok": True})
        return resolved

    extractors.resolve_redirects = traced_resolve
    started = time.monotonic()
    try:
        validated = normalize_url(raw, settings)
        report["normalizedUrl"] = _safe_url(validated.url)
        report["urlKind"] = validated.kind
        media = extract_media(raw, settings)
        resolutions = [row for row in report["trace"] if row.get("operation") == "extract" and row.get("output")]
        report["resolvedUrl"] = _safe_url(resolutions[-1]["output"] if resolutions else media.get("resolvedUrl") or media.get("webpageUrl") or validated.url)
        formats = _format_count(media)
        report.update(
            ok=formats > 0,
            title=media.get("title"),
            kind=media.get("kind"),
            itemCount=media.get("itemCount"),
            formatCount=formats,
            extractor=media.get("extractor"),
            extractorVersion=media.get("extractorVersion"),
            sourceUrl=_safe_url(media.get("sourceUrl")),
            webpageUrl=_safe_url(media.get("webpageUrl")),
            formats=_format_summaries(media),
        )
        if not formats:
            raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, message="The extraction providers returned no usable media formats; availability is unknown.")
        if args.download:
            operation = "download"
            report["download"] = _download_one(raw, media, settings, args.option_id, args.item_index)
            report["ok"] = True
    except MediaError as exc:
        report.update(ok=False, failureStage=operation, code=exc.code, message=exc.message, retryable=exc.retryable, detail=_safe_detail(exc.detail))
    except Exception as exc:  # noqa: BLE001 - retain a structured diagnostic
        report.update(ok=False, failureStage=operation, code=ErrorCode.INTERNAL_ERROR, message="Unexpected live-check failure.", detail=_safe_detail(f"{type(exc).__name__}: {exc}"))
    finally:
        extractors.resolve_redirects = original_resolve
        report["durationMs"] = int((time.monotonic() - started) * 1000)

    _write_report(report, args.json_out)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
