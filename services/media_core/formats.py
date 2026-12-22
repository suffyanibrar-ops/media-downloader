"""Format discovery: only formats the extractor actually reported.

A "format option" is what the UI shows and what the download step executes.
Options are regenerated from a fresh extraction at download time, so the ID
must be deterministic (it is: derived from height / source format id / audio
codec), and the selector string is always server-generated.
"""
from __future__ import annotations

import re
from typing import Any

from .config import Settings

IMAGE_EXTS = {"jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "bmp", "tiff"}
VIDEO_EXTS = {"mp4", "webm", "mkv", "mov", "m4v", "flv", "3gp", "ts", "avi"}
AUDIO_EXTS = {"m4a", "mp3", "opus", "ogg", "wav", "flac", "aac", "weba"}

SELECTOR_RE = re.compile(r"^[A-Za-z0-9_.+\[\]=<>!*:,/-]{1,160}$")

OPTION_CONTAINERS = {
    "image": IMAGE_EXTS,
    "audio": {"mp4", "m4a", "webm", "weba", "mkv", "ogg", "opus", "mp3", "wav", "flac", "aac"},
    "video": {"mp4", "m4v", "webm", "mkv", "mov", "flv", "3gp", "ts", "avi", "ogg"},
}

MIME_BY_EXT = {
    "mp4": "video/mp4",
    "m4v": "video/mp4",
    "webm": "video/webm",
    "mkv": "video/x-matroska",
    "mov": "video/quicktime",
    "flv": "video/x-flv",
    "3gp": "video/3gpp",
    "ts": "video/mp2t",
    "avi": "video/x-msvideo",
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "opus": "audio/ogg",
    "ogg": "audio/ogg",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "aac": "audio/aac",
    "weba": "audio/webm",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "gif": "image/gif",
    "avif": "image/avif",
    "heic": "image/heic",
    "bmp": "image/bmp",
    "tiff": "image/tiff",
}


def is_valid_selector(selector: str) -> bool:
    return bool(selector) and bool(SELECTOR_RE.match(selector))


def human_size(size_bytes: float | None) -> str:
    if not size_bytes or size_bytes <= 0:
        return ""
    units = ["B", "KB", "MB", "GB"]
    value = float(size_bytes)
    index = 0
    while value >= 1024 and index < len(units) - 1:
        value /= 1024
        index += 1
    return f"{value:.0f} {units[index]}" if index == 0 else f"{value:.1f} {units[index]}"


def classify_format(fmt: dict[str, Any]) -> str:
    """Return image | audio | video | muxed | ignore."""
    ext = str(fmt.get("ext") or "").lower()
    vcodec = fmt.get("vcodec")
    acodec = fmt.get("acodec")
    if vcodec == "none" and acodec == "none":
        return "ignore"
    if ext in ("mhtml", "vtt", "srt", "json"):
        return "ignore"
    if ext in IMAGE_EXTS and vcodec in (None, "none") and acodec in (None, "none"):
        return "image"
    if vcodec == "none":
        return "audio"
    if acodec == "none":
        return "video"
    if acodec is None and vcodec is None:
        if ext in IMAGE_EXTS:
            return "image"
        return "muxed"
    return "muxed"


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _size(fmt: dict[str, Any]) -> tuple[int | None, bool]:
    exact = _int(fmt.get("filesize"))
    if exact and exact > 0:
        return exact, False
    approx = _int(fmt.get("filesize_approx"))
    if approx and approx > 0:
        return approx, True
    return None, False


def _tbr(fmt: dict[str, Any]) -> float:
    for key in ("tbr", "vbr", "abr"):
        value = fmt.get(key)
        if isinstance(value, (int, float)) and value > 0:
            return float(value)
    return 0.0


def _merge_container(video_ext: str, audio_ext: str | None) -> str:
    v = video_ext.lower()
    a = (audio_ext or "").lower()
    if v in ("mp4", "m4v") and a in ("m4a", "mp4", "", "aac"):
        return "mp4"
    if v == "webm" and a in ("webm", "weba", "opus", "ogg", ""):
        return "webm"
    return "mkv"


def _codec_label(fmt: dict[str, Any] | None) -> str:
    if not fmt:
        return ""
    vcodec = str(fmt.get("vcodec") or "")
    acodec = str(fmt.get("acodec") or "")
    for prefix, name in (("avc1", "H.264"), ("h264", "H.264"), ("hev1", "H.265"), ("hvc1", "H.265"), ("vp09", "VP9"), ("vp9", "VP9"), ("av01", "AV1")):
        if vcodec.startswith(prefix):
            vcodec = name
            break
    for prefix, name in (("mp4a", "AAC"), ("opus", "Opus"), ("vorbis", "Vorbis"), ("mp3", "MP3"), ("ec-3", "E-AC3")):
        if acodec.startswith(prefix):
            acodec = name
            break
    parts = [p for p in (vcodec if vcodec and vcodec != "none" else "", acodec if acodec and acodec != "none" else "") if p]
    return " / ".join(parts)


def _source_container_label(fmt: dict[str, Any], container: str) -> str:
    return "type verified after download" if fmt.get("extIsGuess") else container.upper()


def _source_note(fmt: dict[str, Any], note: str) -> str:
    if fmt.get("extIsGuess"):
        return note + " Container and MIME are verified from the downloaded bytes."
    return note


def _best_audio(audios: list[dict[str, Any]], family: str) -> dict[str, Any] | None:
    def score(fmt: dict[str, Any]) -> tuple[int, float]:
        ext = str(fmt.get("ext") or "").lower()
        acodec = str(fmt.get("acodec") or "").lower()
        if family == "m4a":
            preferred = 1 if ext in ("m4a", "mp4") or acodec.startswith("mp4a") else 0
        elif family == "opus":
            preferred = 1 if ext in ("webm", "weba") or acodec.startswith("opus") else 0
        else:
            preferred = 1
        return preferred, _tbr(fmt)

    candidates = [fmt for fmt in audios if not family or score(fmt)[0] == 1]
    if not candidates:
        return None
    return sorted(candidates, key=score, reverse=True)[0]


def build_formats(info: dict[str, Any], settings: Settings, *, item_index: int | None = None) -> list[dict[str, Any]]:
    """Build the UI-facing format options for a single media item."""
    prefix = f"e{item_index}-" if item_index is not None else ""
    raw_formats = [fmt for fmt in (info.get("formats") or []) if isinstance(fmt, dict)]
    if not raw_formats:
        # Fallback for extractors that hand back a single direct media URL.
        # A flat playlist entry's "url" is a page id, not media, so it must look
        # like an absolute http(s) URL and carry media hints.
        direct_url = info.get("url")
        if (
            isinstance(direct_url, str)
            and direct_url.startswith(("http://", "https://"))
            and (info.get("ext") or info.get("vcodec") or info.get("acodec"))
        ):
            direct = {
                k: info.get(k)
                for k in ("ext", "vcodec", "acodec", "width", "height", "filesize", "filesize_approx", "url")
                if k in info
            }
            direct["format_id"] = "direct"
            raw_formats = [direct]

    classified = [(fmt, classify_format(fmt)) for fmt in raw_formats]
    images = [fmt for fmt, kind in classified if kind == "image"]
    audios = [fmt for fmt, kind in classified if kind == "audio"]
    videos = [fmt for fmt, kind in classified if kind == "video"]
    muxed = [fmt for fmt, kind in classified if kind == "muxed"]
    options: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(option: dict[str, Any]) -> None:
        if option["id"] in seen:
            return
        selector = option.get("selector")
        if not isinstance(selector, str) or not is_valid_selector(selector):
            return
        container = str(option.get("container") or "").lower()
        kind = str(option.get("kind") or "")
        if container not in MIME_BY_EXT or container not in OPTION_CONTAINERS.get(kind, set()):
            return
        option["container"] = container
        seen.add(option["id"])
        option.setdefault("itemIndex", item_index)
        options.append(option)

    if not (images or audios or videos or muxed):
        return []

    if images and not videos and not muxed:
        ranked = sorted(images, key=lambda f: ((_int(f.get("width")) or 0) * (_int(f.get("height")) or 0), _size(f)[0] or 0), reverse=True)
        for fmt in ranked[:4]:
            fmt_id = str(fmt.get("format_id") or "direct")
            width, height = _int(fmt.get("width")), _int(fmt.get("height"))
            size, approx = _size(fmt)
            resolution = f"{width} × {height}" if width and height else "Source resolution"
            ext = str(fmt.get("ext") or "jpg").lower()
            ext_is_guess = bool(fmt.get("extIsGuess"))
            container_label = "type verified after download" if ext_is_guess else ext.upper()
            label = f"{resolution} · {container_label}" + (f" · {human_size(size)}" if size else "")
            note = "Original image bytes as published by the source."
            if ext_is_guess:
                note += " Container and MIME are verified from the downloaded bytes."
            add(
                {
                    "id": f"{prefix}img-{fmt_id}",
                    "label": label,
                    "kind": "image",
                    "container": ext,
                    "selector": fmt_id,
                    "width": width,
                    "height": height,
                    "fps": None,
                    "codecs": _codec_label(fmt),
                    "sizeBytes": size,
                    "sizeIsEstimate": approx,
                    "requiresMerge": False,
                    "requiresTranscode": False,
                    "convertTo": None,
                    "note": note,
                    "labelKind": "source",
                }
            )
        return options

    has_ffmpeg = settings.has_ffmpeg
    audio_m4a = _best_audio(audios, "m4a")
    audio_opus = _best_audio(audios, "opus")
    audio_any = _best_audio(audios, "any") or audio_m4a or audio_opus
    max_height = settings.max_height

    def by_height(fmts: list[dict[str, Any]]) -> list[dict[str, Any]]:
        best: dict[int, dict[str, Any]] = {}
        for fmt in fmts:
            height = _int(fmt.get("height"))
            if not height or height > max_height:
                continue
            current = best.get(height)
            score = (1 if str(fmt.get("ext")) == "mp4" else 0, _tbr(fmt), _size(fmt)[0] or 0)
            if current is None:
                best[height] = fmt
                continue
            current_score = (1 if str(current.get("ext")) == "mp4" else 0, _tbr(current), _size(current)[0] or 0)
            if score > current_score:
                best[height] = fmt
        return [best[h] for h in sorted(best, reverse=True)]

    video_by_height = by_height(videos)
    muxed_by_height = by_height(muxed)

    # Prefer AAC/MP4 for compatibility, but never pretend an Opus-only source
    # has an M4A stream. Every selector below names the exact formats used for
    # the option's metadata; a dynamic ``bestvideo+bestaudio`` can select a
    # different codec, container and size than the UI displayed.
    merge_audio = audio_m4a or audio_opus or audio_any
    top_video = video_by_height[0] if video_by_height else None
    top_muxed = muxed_by_height[0] if muxed_by_height else None

    # 1. Best available quality, resolved to concrete extractor format IDs.
    best_video = None
    best_audio = None
    if top_video is not None and (
        top_muxed is None
        or (_int(top_video.get("height")) or 0) >= (_int(top_muxed.get("height")) or 0)
    ):
        best_video = top_video
        best_audio = merge_audio
    elif top_muxed is not None:
        # A progressive file already contains its audio; do not add a second
        # audio stream or report the separate-audio size for this option.
        best_video = top_muxed

    if best_video is None:
        # Some providers (notably Facebook) omit dimensions entirely. Keep a
        # truthful dimensionless best option for those sources, but never use
        # this fallback to bypass a known height that exceeds the configured cap.
        dimensionless = [
            fmt for fmt in [*videos, *muxed] if _int(fmt.get("height")) is None
        ]
        if dimensionless:
            best_video = sorted(
                dimensionless,
                key=lambda fmt: (
                    _tbr(fmt),
                    1 if str(fmt.get("ext")) == "mp4" else 0,
                    _size(fmt)[0] or 0,
                ),
                reverse=True,
            )[0]
            if best_video in videos:
                best_audio = merge_audio

    if best_video is not None:
        video_id = str(best_video.get("format_id") or "")
        audio_id = str(best_audio.get("format_id") or "") if best_audio else ""
        best_selector = f"{video_id}+{audio_id}" if best_audio else video_id
        video_ext = str(best_video.get("ext") or "mp4")
        best_container = (
            _merge_container(video_ext, str(best_audio.get("ext") or ""))
            if best_audio
            else video_ext
        )
        selected_formats = [best_video, *([best_audio] if best_audio else [])]
        selected_sizes = [_size(fmt) for fmt in selected_formats]
        best_size = (
            sum(size for size, _approx in selected_sizes if size is not None)
            if all(size is not None for size, _approx in selected_sizes)
            else None
        )
        codec_parts = [_codec_label(fmt) for fmt in selected_formats]
        top_height = _int(best_video.get("height"))
        add(
            {
                "id": f"{prefix}best",
                "label": "Best available quality" + (f" · up to {top_height}p" if top_height else ""),
                "kind": "video",
                "container": best_container,
                "selector": best_selector,
                "width": _int(best_video.get("width")),
                "height": top_height,
                "fps": _int(best_video.get("fps")),
                "codecs": " + ".join(part for part in codec_parts if part),
                "sizeBytes": best_size,
                "sizeIsEstimate": bool(best_audio) or any(approx for _size_value, approx in selected_sizes),
                "requiresMerge": best_audio is not None,
                "requiresTranscode": False,
                "convertTo": None,
                "labelKind": "source",
                "note": _source_note(
                    best_video,
                    "Selected video and audio streams merged with FFmpeg using stream copy (no re-encode)."
                    if best_audio
                    else "Single pre-muxed file — no merging or conversion needed."
                    if best_video in muxed
                    else "Video-only stream as provided by the source.",
                ),
            }
        )

    # 2. Resolution-pinned merged options.
    for fmt in video_by_height[:6]:
        height = _int(fmt.get("height")) or 0
        fps = _int(fmt.get("fps"))
        video_ext = str(fmt.get("ext") or "mp4")
        paired_audio = merge_audio
        container = (
            _merge_container(video_ext, str(paired_audio.get("ext") or ""))
            if paired_audio
            else video_ext
        )
        size_v = _size(fmt)[0]
        size_a = _size(paired_audio)[0] if paired_audio else None
        total = (
            size_v + size_a
            if size_v is not None and (size_a is not None or paired_audio is None)
            else None
        )
        video_id = str(fmt.get("format_id") or "")
        audio_id = str(paired_audio.get("format_id") or "") if paired_audio else ""
        selector = f"{video_id}+{audio_id}" if paired_audio else video_id
        codec_parts = [_codec_label(fmt), _codec_label(paired_audio)]
        add(
            {
                "id": f"{prefix}v{height}",
                "label": f"{height}p{f' {fps}fps' if fps and fps > 30 else ''} · {_source_container_label(fmt, container)}" + (" · video + audio merged" if paired_audio else " · video only"),
                "kind": "video",
                "container": container,
                "selector": selector,
                "width": _int(fmt.get("width")),
                "height": height,
                "fps": fps,
                "codecs": " + ".join(part for part in codec_parts if part),
                "sizeBytes": total,
                "sizeIsEstimate": True,
                "requiresMerge": paired_audio is not None,
                "requiresTranscode": False,
                "convertTo": None,
                "labelKind": "source",
                "note": _source_note(
                    fmt,
                    "Separate video and audio streams merged with FFmpeg using stream copy (no re-encode)."
                    if paired_audio
                    else "Video-only stream as provided by the source.",
                ),
            }
        )

    # 3. Progressive (single-file) formats need no FFmpeg at all.
    for fmt in muxed_by_height[:3]:
        height = _int(fmt.get("height"))
        fmt_id = str(fmt.get("format_id"))
        ext = str(fmt.get("ext") or "mp4")
        size, approx = _size(fmt)
        container_label = _source_container_label(fmt, ext)
        add(
            {
                "id": f"{prefix}p{fmt_id}",
                "label": f"{height}p · {container_label} · one file" if height else f"{container_label} · one file",
                "kind": "video",
                "container": ext,
                "selector": fmt_id,
                "width": _int(fmt.get("width")),
                "height": height,
                "fps": _int(fmt.get("fps")),
                "codecs": _codec_label(fmt),
                "sizeBytes": size,
                "sizeIsEstimate": approx,
                "requiresMerge": False,
                "requiresTranscode": False,
                "convertTo": None,
                "labelKind": "source",
                "note": _source_note(fmt, "Single pre-muxed file — no merging or conversion needed."),
            }
        )

    # 4. Audio-only options (source formats, then an explicit converted option).
    if audio_m4a is not None and str(audio_m4a.get("ext") or "").lower() in ("m4a", "mp4"):
        size, approx = _size(audio_m4a)
        abr = _int(audio_m4a.get("abr"))
        audio_ext = str(audio_m4a.get("ext") or "m4a").lower()
        add(
            {
                "id": f"{prefix}a-m4a",
                "label": f"Audio only · {audio_ext.upper()}" + (f" · AAC ~{abr} kbps" if abr else " · AAC"),
                "kind": "audio",
                "container": audio_ext,
                "selector": str(audio_m4a.get("format_id")),
                "codecs": _codec_label(audio_m4a),
                "sizeBytes": size,
                "sizeIsEstimate": approx,
                "requiresMerge": False,
                "requiresTranscode": False,
                "convertTo": None,
                "labelKind": "source",
                "note": "Audio stream exactly as offered by the source.",
            }
        )
    if (
        audio_opus is not None
        and (audio_m4a is None or audio_opus is not audio_m4a)
        and str(audio_opus.get("ext") or "").lower() in ("webm", "weba", "ogg", "opus")
    ):
        size, approx = _size(audio_opus)
        audio_ext = str(audio_opus.get("ext") or "webm").lower()
        add(
            {
                "id": f"{prefix}a-opus",
                "label": f"Audio only · Opus ({audio_ext.upper()})",
                "kind": "audio",
                "container": audio_ext,
                "selector": str(audio_opus.get("format_id")),
                "codecs": _codec_label(audio_opus),
                "sizeBytes": size,
                "sizeIsEstimate": approx,
                "requiresMerge": False,
                "requiresTranscode": False,
                "convertTo": None,
                "labelKind": "source",
                "note": "Opus audio stream as offered by the source.",
            }
        )
    if has_ffmpeg and audio_any is not None:
        add(
            {
                "id": f"{prefix}a-mp3",
                "label": "Audio only · MP3 192 kbps (converted)",
                "kind": "audio",
                "container": "mp3",
                "selector": str(audio_any.get("format_id")),
                "codecs": "MP3 / 192 kbps",
                "sizeBytes": None,
                "sizeIsEstimate": False,
                "requiresMerge": False,
                "requiresTranscode": True,
                "convertTo": "mp3",
                "labelKind": "converted",
                "note": "Converted with FFmpeg from the best source audio (lossy re-encode). The source does not publish MP3.",
            }
        )

    # With no video stream at all there is nothing to offer as "best video".
    if not (videos or muxed):
        options = [option for option in options if option["id"] != f"{prefix}best"]

    # Never offer a job the current runtime cannot perform. Progressive files
    # and source audio remain available without FFmpeg; merges and MP3 conversion
    # do not. Filter before applying the display cap so audio options are not lost.
    runnable = [option for option in options if has_ffmpeg or not option.get("requiresMerge")]
    if len(runnable) <= 12:
        return runnable
    # Reserve room for every source/converted audio choice before truncating the
    # video ladder. A plain slice used to silently drop MP3 on large ladders.
    audio_options = [option for option in runnable if option["kind"] == "audio"]
    video_options = [option for option in runnable if option["kind"] != "audio"]
    video_budget = max(0, 12 - len(audio_options))
    return [*video_options[:video_budget], *audio_options][:12]


def find_option(options: list[dict[str, Any]], option_id: str) -> dict[str, Any] | None:
    for option in options:
        if option.get("id") == option_id:
            return option
    return None
