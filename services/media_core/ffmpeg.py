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


def probe(path: Path, settings: Settings, *, owner_mp4: bool = False) -> dict[str, Any] | None:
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
            *(["-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0"] if owner_mp4 else []),
            str(path),
        ],
        timeout=15 if owner_mp4 else 60,
    )
    if result.returncode != 0:
        return None
    try:
        return json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return None


def _ebml_vint(data: bytes, offset: int, *, strip_marker: bool) -> tuple[int, int] | None:
    """Read one bounded EBML ID/size; unknown sizes are not accepted."""
    if offset >= len(data):
        return None
    first = data[offset]
    marker = 0x80
    length = 1
    while length <= 8 and not first & marker:
        marker >>= 1
        length += 1
    end = offset + length
    if length > 8 or marker == 0 or end > len(data):
        return None
    value = first & (marker - 1) if strip_marker else first
    for byte in data[offset + 1:end]:
        value = (value << 8) | byte
    if strip_marker and value == (1 << (7 * length)) - 1:
        return None  # unknown-sized elements cannot be bounded here
    return value, end


def _ebml_doc_type(prefix: bytes) -> str | None:
    """Parse DocType (0x4282) only from the bounded EBML header children."""
    if not prefix.startswith(b"\x1aE\xdf\xa3"):
        return None
    header_size = _ebml_vint(prefix, 4, strip_marker=True)
    if header_size is None:
        return None
    size, offset = header_size
    header_end = offset + size
    if header_end > len(prefix):
        return None
    while offset < header_end:
        element_id = _ebml_vint(prefix, offset, strip_marker=False)
        if element_id is None:
            return None
        identity, offset = element_id
        element_size = _ebml_vint(prefix, offset, strip_marker=True)
        if element_size is None:
            return None
        size, offset = element_size
        end = offset + size
        if end > header_end:
            return None
        if identity == 0x4282:
            try:
                value = prefix[offset:end].decode("ascii").strip("\x00 ").lower()
            except UnicodeDecodeError:
                return None
            return value if 1 <= len(value) <= 16 and value.isprintable() else None
        offset = end
    return None


def _iso_brands(prefix: bytes) -> tuple[str | None, list[str]] | None:
    """Walk bounded ISO-BMFF boxes and return major/compatible ftyp brands."""
    offset = 0
    for _ in range(32):
        if offset + 8 > len(prefix):
            return None
        size = int.from_bytes(prefix[offset:offset + 4], "big")
        box_type = prefix[offset + 4:offset + 8]
        header_size = 8
        if size == 1:
            if offset + 16 > len(prefix):
                return None
            size = int.from_bytes(prefix[offset + 8:offset + 16], "big")
            header_size = 16
        elif size == 0:
            if box_type != b"ftyp":
                return None
            size = len(prefix) - offset
        if size < header_size or offset + size > len(prefix):
            return None
        if box_type == b"ftyp":
            brand_start = offset + header_size
            box_end = offset + size
            if size < header_size + 8 or brand_start + 8 > box_end:
                return None
            major = prefix[brand_start:brand_start + 4].decode("latin-1").strip("\x00 ").lower() or None
            compatible: list[str] = []
            for cursor in range(brand_start + 8, box_end - 3, 4):
                if len(compatible) >= 64:
                    break
                brand = prefix[cursor:cursor + 4].decode("latin-1").strip("\x00 ").lower()
                if brand:
                    compatible.append(brand)
            return major, compatible
        offset += size
    return None


def _container_hints(path: Path) -> dict[str, Any]:
    """Read bounded, independent container identity hints from file boxes."""
    try:
        with path.open("rb") as handle:
            prefix = handle.read(64 * 1024)
    except OSError:
        prefix = b""
    iso = _iso_brands(prefix)
    return {
        "majorBrand": iso[0] if iso else None,
        "compatibleBrands": iso[1] if iso else [],
        "ebmlDocType": _ebml_doc_type(prefix),
    }


def _detected_container(path: Path, fmt: dict[str, Any], streams: list[dict[str, Any]]) -> tuple[str | None, dict[str, Any]]:
    """Map ffprobe's container family and independent byte hints to a suffix."""
    hints = _container_hints(path)
    names = {name for name in str(fmt.get("format_name") or "").split(",") if name}
    tags = fmt.get("tags") if isinstance(fmt.get("tags"), dict) else {}
    tag_brand = str(tags.get("major_brand") or "").strip().lower() or None
    brand = hints["majorBrand"]
    brands = {brand, *hints["compatibleBrands"]}
    # Contradictory producer metadata and file bytes are not identity evidence.
    if tag_brand and brand and tag_brand != brand:
        return None, hints
    has_video = any(stream.get("codec_type") == "video" for stream in streams)
    has_audio = any(stream.get("codec_type") == "audio" for stream in streams)
    detected: str | None = None

    if "matroska" in names or "webm" in names:
        detected = {"webm": "webm", "matroska": "mkv"}.get(str(hints["ebmlDocType"]))
    elif names & {"mov", "mp4", "m4a", "3gp", "3g2", "mj2"}:
        if not brand:
            detected = None
        elif brand == "qt":
            detected = "mov"
        elif brand.startswith("3gp"):
            detected = "3gp"
        elif brands & {"avif", "avis"}:
            detected = "avif"
        elif brands & {"heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"}:
            detected = "heic"
        elif has_video:
            detected = "mp4"
        elif has_audio:
            detected = "m4a"
    elif len(names) == 1:
        name = next(iter(names))
        video_codec = next(
            (str(stream.get("codec_name") or "").lower() for stream in streams if stream.get("codec_type") == "video"),
            "",
        )
        if name in ("image2", "image2pipe"):
            detected = {
                "mjpeg": "jpg", "png": "png", "gif": "gif", "webp": "webp",
                "bmp": "bmp", "tiff": "tiff",
            }.get(video_codec)
        else:
            detected = {
                "gif": "gif",
                "png_pipe": "png",
                "mjpeg": "jpg",
                "jpeg_pipe": "jpg",
                "webp_pipe": "webp",
                "bmp_pipe": "bmp",
                "tiff_pipe": "tiff",
                "ogg": "ogg",
                "mp3": "mp3",
                "flac": "flac",
                "wav": "wav",
                "aac": "aac",
                "flv": "flv",
                "mpegts": "ts",
                "avi": "avi",
            }.get(name)
    return detected, hints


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


def describe(path: Path, settings: Settings, *, owner_mp4: bool = False) -> dict[str, Any]:
    """ffprobe-verify the produced file and return a compact description."""
    if owner_mp4:
        hints = _container_hints(path)
        brands = {hints["majorBrand"], *hints["compatibleBrands"]}
        if not brands.intersection({"isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "dash", "msdh", "m4v"}):
            raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="owner-copy file has no recognized MP4 signature")
    info = probe(path, settings, owner_mp4=True) if owner_mp4 else probe(path, settings)
    if not info:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The produced file could not be verified.", detail="ffprobe returned no data")
    streams = info.get("streams") or []
    fmt = info.get("format") or {}
    if owner_mp4:
        if any(stream.get("codec_tag_string") in {"encv", "enca"} for stream in streams):
            raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="owner-copy media is protected")
        streams = [stream for stream in streams if not (stream.get("disposition") or {}).get("attached_pic")]
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not video and not audio:
        raise MediaError(ErrorCode.FFMPEG_FAILURE, message="The produced file contains no audio or video stream.", detail="ffprobe found no streams")
    duration = fmt.get("duration") or (video or audio or {}).get("duration")
    try:
        duration_seconds = round(float(duration), 2)
    except (TypeError, ValueError):
        duration_seconds = None
    detected_container, container_hints = _detected_container(path, fmt, streams)
    return {
        "verified": True,
        "container": fmt.get("format_name"),
        "detectedContainer": detected_container,
        **container_hints,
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
    fmt = info.get("format") or {}
    streams = info.get("streams") or []
    detected_container, container_hints = _detected_container(path, fmt, streams)
    return {
        "verified": True,
        "container": fmt.get("format_name"),
        "detectedContainer": detected_container,
        **container_hints,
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
