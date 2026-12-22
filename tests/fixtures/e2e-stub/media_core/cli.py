"""Small, deterministic implementation of the media_core subprocess protocol.

This fixture never accesses the network and needs no media tools at test runtime.
Static real-media samples let integration tests exercise the real Next.js routes,
SQLite queue, worker and file streaming with deterministic bytes.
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
FIXTURE_DIR = Path(__file__).resolve().parents[2] / "media"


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


def _make_payload(kind: str) -> bytes:
    name = "audio.m4a" if kind == "audio" else "video.mp4"
    payload = (FIXTURE_DIR / name).read_bytes()
    if not payload or len(payload) > FILE_SIZE:
        raise ValueError("FILE_TOO_LARGE")
    return payload + b"\0" * (FILE_SIZE - len(payload))


def _output_info(kind: str, size: int) -> dict[str, Any]:
    # This envelope describes the checked-in sample for the production worker's
    # trust-boundary tests. It is not independent decodability evidence; the
    # local audit probes the actual native download separately with ffprobe.
    audio = kind == "audio"
    return {
        "verified": True,
        "container": "mov,mp4,m4a,3gp,3g2,mj2",
        "detectedContainer": "m4a" if audio else "mp4",
        "majorBrand": "M4A " if audio else "isom",
        "compatibleBrands": ["isom", "iso2"] if audio else ["isom", "iso2", "avc1", "mp41"],
        "ebmlDocType": None,
        "sizeBytes": size,
        "durationSeconds": 2,
        "hasVideo": not audio,
        "hasAudio": True,
        "videoCodec": None if audio else "h264",
        "audioCodec": "aac",
        "width": None if audio else 1280,
        "height": None if audio else 720,
    }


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
    if url == "https://www.youtube.com/watch?v=abcdefghijk":
        media.update(platform="youtube", platformLabel="YouTube", urlKind="video", title="YouTube integration fixture")
    if url == "https://www.tiktok.com/@fixture/video/1234567890123456789/":
        media.update(platform="tiktok", platformLabel="TikTok", urlKind="video", title="TikTok integration fixture")
    if "telemetry-pinned" in url:
        media.update(kind="image", formats=[{
            **format_option(None), "id": "img-og-0", "label": "Source image",
            "kind": "image", "container": "gif", "selector": "og-0",
            "directSource": {"source": "opengraph", "url": "https://example.com/image?fixture=1",
                             "title": None, "creator": None, "durationSeconds": None, "extIsGuess": False},
        }])
    if "playlist" in url:
        media.update(
            {
                "kind": None,
                "isPlaylist": True,
                "itemCount": 250,
                "unavailableItemCount": 247,
                "title": "Stub bounded playlist",
                "formats": [],
                "items": [
                    {
                        **gallery_item(index, "video"),
                        "title": f"Stub playlist entry {index}",
                        "entryUrl": f"https://example.com/watch/stub-entry-{index}",
                        "formats": [],
                    }
                    for index in range(3)
                ],
            }
        )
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
    payload = _make_payload("audio" if is_audio else "video")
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
        "outputInfo": _output_info("audio" if is_audio else "video", len(payload)),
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
            command.add_argument("--direct-option-file", type=Path)
            command.add_argument("--job-dir", required=True, type=Path)
            command.add_argument("--progress-file", type=Path)
    return result


def main() -> int:
    args = parser().parse_args()
    try:
        if getattr(args, "url", "") in {"https://www.youtube.com/watch?v=orTONwA-PuI", "https://media.example.com/video.mp4"}:
            from .owner_copy_control import configure

            configure()
            from .errors import MediaError
            from .pipeline import download_media, extract_media

            try:
                if args.command == "extract":
                    data = extract_media(args.url)
                else:
                    data = download_media(args.url, args.option_id, args.job_dir, item_index=args.item_index,
                                          progress=lambda event: progress(args.progress_file, event))
            except MediaError as error:
                write_json(args.result_file, {"ok": False, "error": {"code": error.code,
                           "message": error.message, "detail": error.detail, "retryable": error.retryable}})
                return 2
            write_json(args.result_file, {"ok": True, "data": data})
            return 0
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
        if args.option_id == "img-og-0":
            request = args.direct_option_file
            if request is None or request.parent != job_dir or request.stat().st_mode & 0o777 != 0o600:
                raise ValueError("FORMAT_UNAVAILABLE")
            option = json.loads(request.read_text())
            if option["id"] != args.option_id or option["directSource"]["url"] != "https://example.com/image?fixture=1":
                raise ValueError("FORMAT_UNAVAILABLE")
            payload = bytes.fromhex("47494638396101000100800000000000ffffff21f90401000000002c00000000010001000002024401003b")
            output = job_dir / "fixture.gif"
            output.write_bytes(payload)
            data = {"storedPath": str(output), "fileName": "fixture.gif", "mimeType": "image/gif",
                    "sizeBytes": len(payload), "container": "gif", "outputInfo": {
                        "verified": True, "container": "gif", "detectedContainer": "gif", "sizeBytes": len(payload),
                        "hasVideo": True, "hasAudio": False, "videoCodec": "gif", "width": 1, "height": 1,
                    }}
        else:
            if args.direct_option_file is not None:
                raise ValueError("FORMAT_UNAVAILABLE")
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
