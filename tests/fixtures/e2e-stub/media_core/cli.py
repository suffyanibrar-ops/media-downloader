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
        "maxPlaylistItems": 2,
        "extraHostsEnabled": 1,
        "impersonation": False,
        "platformExtractors": None,
    }


def extract(url: str) -> dict[str, Any]:
    # Leave enough time for the cancellation integration path to win the race.
    time.sleep(10 if "cancel-me" in url else 0.15)
    if "fail-extract" in url:
        raise ValueError("CONTENT_UNAVAILABLE")
    return {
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
        "title": "Stub test video",
        "description": "Deterministic network-free integration fixture",
        "creator": "MediaLift tests",
        "durationSeconds": 2,
        "thumbnailUrl": None,
        "formats": [
            {
                "id": "f720",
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
                "itemIndex": None,
            }
        ],
        "items": [],
    }


def download(url: str, option_id: str, job_dir: Path, progress_file: Path | None) -> dict[str, Any]:
    if option_id != "f720":
        raise ValueError("FORMAT_UNAVAILABLE")
    if "fail-download" in url:
        raise ValueError("EXTRACTOR_FAILURE")
    output = job_dir / "stub-video.mp4"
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
        "fileName": "Stub test video.mp4",
        "mimeType": "video/mp4",
        "sizeBytes": len(payload),
        "outputInfo": {"verified": True, "container": "mp4", "hasVideo": True, "hasAudio": True},
        "container": "mp4",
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
        data = download(args.url, args.option_id, job_dir, args.progress_file)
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
