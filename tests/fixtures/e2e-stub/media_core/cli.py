"""Small, deterministic implementation of the media_core subprocess protocol.

This fixture never accesses the network and never needs FFmpeg. It lets integration
tests exercise the real Next.js routes, SQLite queue, worker and file streaming.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

FILE_SIZE = 69_632


def write_json(path: Path | None, payload: dict[str, Any]) -> None:
    if path is None:
        print(json.dumps(payload))
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(payload), encoding="utf-8")
    temporary.replace(path)


def progress(path: Path | None, event: dict[str, Any]) -> None:
    if path is None:
        return
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(event) + "\n")
        handle.flush()


def capabilities() -> dict[str, Any]:
    return {
        "engine": "yt-dlp",
        "engineVersion": "0.0.0-test",
        "ejsVersion": None,
        "ffmpeg": True,
        "ffprobe": True,
        "jsRuntime": "node",
        "maxHeight": 720,
        "maxDurationSeconds": 60,
        "maxFilesizeBytes": FILE_SIZE,
        "maxPlaylistItems": 3,
        "extraHostsEnabled": 1,
        "impersonation": False,
        "platformExtractors": None,
    }


def format_option(item_index: int | None, kind: str = "video") -> dict[str, Any]:
    prefix = f"e{item_index}-" if item_index is not None else ""
    if kind == "audio":
        return {
            "id": f"{prefix}a128",
            "label": "Audio only · M4A · integration fixture",
            "kind": "audio",
            "container": "m4a",
            "selector": "a128",
            "width": None,
            "height": None,
            "fps": None,
            "codecs": "AAC",
            "sizeBytes": FILE_SIZE,
            "sizeIsEstimate": False,
            "requiresMerge": False,
            "requiresTranscode": False,
            "convertTo": None,
            "note": "Deterministic test bytes; not a real recording.",
            "labelKind": "source",
            "itemIndex": item_index,
        }
    return {
        "id": f"{prefix}f720",
        "label": "720p · MP4 · integration fixture",
        "kind": "video",
        "container": "mp4",
        "selector": "f720",
        "width": 1280,
        "height": 720,
        "fps": 30,
        "codecs": "H.264 / AAC",
        "sizeBytes": FILE_SIZE,
        "sizeIsEstimate": False,
        "requiresMerge": False,
        "requiresTranscode": False,
        "convertTo": None,
        "note": "Deterministic test bytes; not a real movie.",
        "labelKind": "source",
        "itemIndex": item_index,
    }


def gallery_item(index: int, kind: str) -> dict[str, Any]:
    return {
        "index": index,
        "kind": kind,
        "title": f"Stub {kind} at source position {index}",
        "creator": "MediaLift tests",
        "durationSeconds": 2,
        "thumbnailUrl": None,
        "entryUrl": None,
        "formats": [format_option(index, kind)],
    }


def extract(url: str) -> dict[str, Any]:
    # Leave enough time for the cancellation integration path to win the race.
    time.sleep(10 if "cancel-me" in url else 0.15)
    if "fail-extract" in url:
        raise ValueError("CONTENT_UNAVAILABLE")
    media = {
        "platform": "generic",
        "platformLabel": "Supported site",
        "sourceUrl": url,
        "webpageUrl": url,
        "extractor": "IntegrationStub",
        "extractorVersion": "1.0.0",
        "urlKind": "media",
        "kind": "video",
        "isPlaylist": False,
        "itemCount": 1,
        "unavailableItemCount": 0,
        "title": "Stub test video",
        "description": "Deterministic network-free integration fixture",
        "creator": "MediaLift tests",
        "durationSeconds": 2,
        "thumbnailUrl": None,
        "formats": [format_option(None)],
        "items": [],
    }
    if "gallery" in url:
        # Source position zero is unavailable. Returned array positions therefore
        # differ from the original indexes required by the download protocol.
        media.update(
            {
                "kind": "gallery",
                "itemCount": 3,
                "unavailableItemCount": 1,
                "title": "Stub gallery with an unavailable first item",
                "formats": [],
                "items": [gallery_item(1, "audio"), gallery_item(2, "video")],
            }
        )
    return media


def download(
    url: str,
    option_id: str,
    item_index: int | None,
    job_dir: Path,
    progress_file: Path | None,
) -> dict[str, Any]:
    expected_indexes = {"f720": None, "e1-a128": 1, "e2-f720": 2}
    if option_id not in expected_indexes or item_index != expected_indexes[option_id]:
        raise ValueError("FORMAT_UNAVAILABLE")
    if "fail-download" in url:
        raise ValueError("EXTRACTOR_FAILURE")

    is_audio = option_id == "e1-a128"
    extension = "m4a" if is_audio else "mp4"
    output = job_dir / f"stub-{'audio' if is_audio else 'video'}.{extension}"
    payload = bytes(range(256)) * (FILE_SIZE // 256)
    chunk_size = 16_384
    with output.open("wb") as handle:
        for offset in range(0, len(payload), chunk_size):
            chunk = payload[offset : offset + chunk_size]
            handle.write(chunk)
            handle.flush()
            progress(
                progress_file,
                {
                    "stage": "downloading",
                    "percent": round((offset + len(chunk)) / len(payload) * 100, 2),
                    "downloadedBytes": offset + len(chunk),
                    "totalBytes": len(payload),
                    "indeterminate": False,
                    "detail": "Integration fixture",
                },
            )
            time.sleep(0.04)
    progress(progress_file, {"stage": "processing", "indeterminate": True, "detail": "Verifying fixture"})
    return {
        "storedPath": str(output.resolve()),
        "fileName": f"Stub test {'audio' if is_audio else 'video'}.{extension}",
        "mimeType": "audio/mp4" if is_audio else "video/mp4",
        "sizeBytes": len(payload),
        "outputInfo": {
            "verified": True,
            "container": extension,
            "sizeBytes": len(payload),
            "durationSeconds": 2,
            "hasVideo": not is_audio,
            "hasAudio": True,
        },
        "container": extension,
    }


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(prog="media_core.cli")
    commands = result.add_subparsers(dest="command", required=True)
    for name in ("extract", "download", "capabilities"):
        command = commands.add_parser(name)
        command.add_argument("--result-file", type=Path)
        if name in ("extract", "download"):
            command.add_argument("--url", required=True)
        if name == "download":
            command.add_argument("--option-id", required=True)
            command.add_argument("--item-index", type=int)
            command.add_argument("--job-dir", required=True, type=Path)
            command.add_argument("--progress-file", type=Path)
    return result


def main() -> int:
    args = parser().parse_args()
    try:
        if args.command == "capabilities":
            write_json(args.result_file, {"ok": True, "data": capabilities()})
            return 0
        if args.command == "extract":
            write_json(args.result_file, {"ok": True, "data": extract(args.url)})
            return 0

        storage = Path(os.environ.get("MEDIA_STORAGE_DIR", ".")).resolve()
        job_dir = args.job_dir.resolve()
        if job_dir != storage and storage not in job_dir.parents:
            raise ValueError("INTERNAL_ERROR")
        data = download(args.url, args.option_id, args.item_index, job_dir, args.progress_file)
        write_json(args.result_file, {"ok": True, "data": data})
        return 0
    except ValueError as error:
        code = str(error) if str(error).isupper() else "INTERNAL_ERROR"
        write_json(
            args.result_file,
            {"ok": False, "error": {"code": code, "message": "Integration fixture failure", "detail": code, "retryable": False}},
        )
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
