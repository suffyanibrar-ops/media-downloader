"""FFmpeg / ffprobe integration using the real binaries and argument arrays.

Nothing here ever goes through a shell. Callers pass filesystem paths that were
generated server-side inside a per-job directory.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, Sequence

from .config import Settings
from .errors import ErrorCode, MediaError


def _binary(settings: Settings, which: str) -> str:
    path = settings.ffmpeg if which == "ffmpeg" else settings.ffprobe
    if not path:
        raise MediaError(
            ErrorCode.FFMPEG_FAILURE,
            message="FFmpeg is not installed on this server, so this format cannot be processed.",
            detail=f"{which} binary not found",
        )
    return path


def run(args: Sequence[str], *, timeout: int, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            list(args),
            capture_output=True,
            text=True,
            timeout=timeout,
            cwd=str(cwd) if cwd else None,
            shell=False,
            check=False,
        )
    except FileNotFoundError as exc:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, detail=f"binary not found: {args[0]}") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaError(ErrorCode.TIMEOUT, message="Media processing timed out.", detail=f"ffmpeg timeout after {timeout}s") from exc


def probe(path: Path, settings: Settings) -> dict[str, Any] | None:
    """Real ffprobe output for a file, or None when it cannot be parsed."""
    if not path.is_file():
        return None
    result = run(
        [
            _binary(settings, "ffprobe"),
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        timeout=60,
    )
    if result.returncode != 0:
        return None
    try:
        return json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return None


def merge_streams(video_path: Path, audio_path: Path | None, out_path: Path, container: str, settings: Settings) -> None:
    """Merge separate streams. Stream copy only — never re-encode by default."""
    args = [_binary(settings, "ffmpeg"), "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video_path)]
    if audio_path is not None:
        args += ["-i", str(audio_path), "-map", "0:v:0", "-map", "1:a:0"]
    args += ["-c", "copy"]
    if container == "mp4":
        args += ["-movflags", "+faststart"]
    args += [str(out_path)]
    result = run(args, timeout=settings.merge_timeout_seconds)
    if result.returncode != 0 or not out_path.is_file() or out_path.stat().st_size == 0:
        raise MediaError(
            ErrorCode.FFMPEG_FAILURE,
            detail=f"merge failed: {result.stderr[-1200:] if result.stderr else 'unknown error'}",
        )


def convert_audio_to_mp3(source: Path, out_path: Path, settings: Settings) -> None:
    args = [
        _binary(settings, "ffmpeg"),
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-vn",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        str(out_path),
    ]
    result = run(args, timeout=settings.merge_timeout_seconds)
    if result.returncode != 0 or not out_path.is_file() or out_path.stat().st_size == 0:
        raise MediaError(
            ErrorCode.FFMPEG_FAILURE,
            detail=f"mp3 conversion failed: {result.stderr[-1200:] if result.stderr else 'unknown error'}",
        )


def remux_to_mp4(source: Path, out_path: Path, settings: Settings) -> None:
    args = [
        _binary(settings, "ffmpeg"),
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        str(out_path),
    ]
    result = run(args, timeout=settings.merge_timeout_seconds)
    if result.returncode != 0 or not out_path.is_file() or out_path.stat().st_size == 0:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, detail=f"remux failed: {result.stderr[-1200:] if result.stderr else 'unknown error'}")


def describe(path: Path, settings: Settings) -> dict[str, Any]:
    """ffprobe-verify the produced file and return a compact description."""
    info = probe(path, settings)
    if not info:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The produced file could not be verified.", detail="ffprobe returned no data")
    streams = info.get("streams") or []
    fmt = info.get("format") or {}
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not video and not audio:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The produced file contains no audio or video stream.", detail="ffprobe found no streams")
    duration = fmt.get("duration") or (video or audio or {}).get("duration")
    try:
        duration_seconds = round(float(duration), 2)
    except (TypeError, ValueError):
        duration_seconds = None
    return {
        "verified": True,
        "container": fmt.get("format_name"),
        "durationSeconds": duration_seconds,
        "sizeBytes": int(fmt.get("size") or path.stat().st_size),
        "hasVideo": bool(video),
        "hasAudio": bool(audio),
        "videoCodec": video.get("codec_name") if video else None,
        "audioCodec": audio.get("codec_name") if audio else None,
        "width": video.get("width") if video else None,
        "height": video.get("height") if video else None,
        "fps": _fps(video) if video else None,
        "bitrate": int(fmt.get("bit_rate")) if str(fmt.get("bit_rate") or "").isdigit() else None,
    }


def _fps(video: dict[str, Any]) -> float | None:
    raw = video.get("avg_frame_rate") or video.get("r_frame_rate")
    if not isinstance(raw, str) or "/" not in raw:
        return None
    num, _, den = raw.partition("/")
    try:
        numerator, denominator = float(num), float(den)
    except ValueError:
        return None
    if denominator == 0:
        return None
    value = round(numerator / denominator, 2)
    return value or None


def probe_image(path: Path, settings: Settings) -> dict[str, Any]:
    """Images are also validated with ffprobe (codec + dimensions)."""
    info = probe(path, settings)
    if not info:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The downloaded image could not be verified.", detail="ffprobe returned no data")
    video = next((s for s in (info.get("streams") or []) if s.get("codec_type") == "video"), None)
    if video is None:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The downloaded image could not be decoded.", detail="no image stream")
    return {
        "verified": True,
        "container": (info.get("format") or {}).get("format_name"),
        "width": video.get("width"),
        "height": video.get("height"),
        "videoCodec": video.get("codec_name"),
        "sizeBytes": path.stat().st_size,
        "hasVideo": True,
        "hasAudio": False,
    }


def free_space_bytes(path: Path) -> int:
    """Free bytes on the filesystem holding `path` (walks up to an existing dir)."""
    target = path
    while not target.exists() and target != target.parent:
        target = target.parent
    return shutil.disk_usage(target).free


def duration_is_plausible(
    actual: float | None,
    expected: float | None,
    *,
    tolerance: float = 0.12,
    min_expected: float = 8.0,
) -> bool:
    """True when a produced file is not obviously truncated.

    Short items are ignored (containers round durations), as are cases where the
    extractor did not report a duration. A file that is materially shorter than
    the source is treated as a failed download, never as a success.
    """
    if not expected or expected < min_expected:
        return True
    # For longer media with a known source duration, missing probe duration is
    # not evidence of completeness; fail closed instead of accepting truncation.
    if actual is None or actual <= 0:
        return False
    return actual >= expected * (1.0 - tolerance)


# Prefixes that indicate a web/JSON error document rather than media. Signed
# CDN URLs that expire are a common source of these, so they are treated as a
# retryable extraction failure instead of being verified as "media".
_ERROR_DOCUMENT_PREFIXES = (
    b"<!doctype html",
    b"<html",
    b"<head",
    b"<body",
    b"<?xml",
    b"<svg",
    b'{"error',
    b'{"errors',
    b'{"status',
    b"{\"error",
)


def looks_like_error_document(path: Path, limit: int = 512) -> bool:
    """True when a downloaded payload is an HTML/JSON document, not media."""
    try:
        with path.open("rb") as handle:
            head = handle.read(limit).lstrip().lower()
    except OSError:
        return False
    if not head:
        return False
    return any(head.startswith(prefix) for prefix in _ERROR_DOCUMENT_PREFIXES)
