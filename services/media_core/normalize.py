"""Metadata normalization: turn extractor output into a small, safe, typed payload.

Only plain text fields are kept (no platform-supplied HTML), control characters
are stripped and every value is length-capped before it reaches the UI or DB.
"""
from __future__ import annotations

import ipaddress
import re
from typing import Any
from urllib.parse import urlsplit

from .config import Settings
from .errors import ErrorCode, MediaError
from .formats import build_formats
from .platforms import PLATFORM_LABELS, Platform, ValidatedUrl, detect_platform

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_SURROGATE_RE = re.compile(r"[\ud800-\udfff]")
_TAG_RE = re.compile(r"<[^>]{0,300}>")
_WS_RE = re.compile(r"\s+")


def _utf16_prefix(value: str, limit: int) -> str:
    """Match JavaScript's UTF-16 length limits without splitting a code point."""
    encoded = value.encode("utf-16-le")
    if len(encoded) <= limit * 2:
        return value
    prefix = encoded[: limit * 2]
    # Do not leave a high surrogate when the limit falls inside a non-BMP char.
    if len(prefix) >= 2 and 0xD800 <= int.from_bytes(prefix[-2:], "little") <= 0xDBFF:
        prefix = prefix[:-2]
    return prefix.decode("utf-16-le")


def safe_text(value: Any, limit: int = 300) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = _TAG_RE.sub("", _CONTROL_RE.sub(" ", value))
    # Python/JSON can hold lone surrogates that JavaScript cannot faithfully
    # transport. Remove those before applying the cross-runtime length limit.
    cleaned = _SURROGATE_RE.sub("", cleaned)
    cleaned = _WS_RE.sub(" ", cleaned).strip()
    if not cleaned:
        return None
    return _utf16_prefix(cleaned, limit)


def safe_https_url(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    if not candidate or len(candidate) > 1024:
        return None
    try:
        parts = urlsplit(candidate)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    try:
        ipaddress.ip_address(parts.hostname)
    except ValueError:
        pass
    else:
        return None
    if parts.username or parts.password:
        return None
    return candidate


def _int(value: Any) -> int | None:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number


def _thumbnail(info: dict[str, Any]) -> str | None:
    direct = safe_https_url(info.get("thumbnail"))
    if direct:
        return direct
    best: tuple[int, str] | None = None
    for thumb in info.get("thumbnails") or []:
        if not isinstance(thumb, dict):
            continue
        url = safe_https_url(thumb.get("url"))
        if not url:
            continue
        score = (_int(thumb.get("width")) or 0) * (_int(thumb.get("height")) or 0)
        if score == 0:
            score = _int(thumb.get("preference")) or 0
        if best is None or score > best[0]:
            best = (score, url)
    return best[1] if best else None


def _creator(info: dict[str, Any]) -> str | None:
    for key in ("uploader", "channel", "creator", "artist", "uploader_id", "channel_id"):
        value = safe_text(info.get(key), 120)
        if value:
            return value
    return None


def _entries(info: dict[str, Any]) -> list[Any]:
    """Return raw entries without compacting unavailable source positions.

    yt-dlp can represent an unavailable playlist/gallery item as ``None``. Its
    position is part of the download protocol (`playlist_items` is one-based),
    so filtering it here would shift every later item index.
    """
    entries = info.get("entries")
    return entries if isinstance(entries, list) else []


def _playlist_entry_url(entry: dict[str, Any], platform: Platform, settings: Settings) -> str | None:
    """Return an actionable public page URL for a flat playlist entry.

    A direct CDN object is not a page a user can re-submit to the downloader.
    Built-in platforms therefore require their own public page host; generic
    opt-in adapters retain the existing safe-HTTP(S) behavior.
    """
    for key in ("webpage_url", "url"):
        candidate = entry.get(key)
        if platform is Platform.YOUTUBE and isinstance(candidate, str) and re.fullmatch(r"[A-Za-z0-9_-]{11}", candidate):
            return f"https://www.youtube.com/watch?v={candidate}"
        entry_url = safe_https_url(candidate)
        if not entry_url:
            continue
        if platform is not Platform.GENERIC:
            host = urlsplit(entry_url).hostname
            if not host or detect_platform(host, settings) is not platform:
                continue
        return entry_url
    return None


def _pin_opengraph_image_sources(
    options: list[dict[str, Any]], info: dict[str, Any]
) -> list[dict[str, Any]]:
    """Retain the exact server-selected image URL for the private download phase.

    This field is stripped by the Node DTO serializer. It is deliberately limited
    to normalized Open Graph images: native formats and legacy jobs still refresh
    their provider URLs at download time.
    """
    if info.get("_source") != "opengraph":
        return options
    raw_formats = {
        str(fmt.get("format_id")): fmt
        for fmt in (info.get("formats") or [])
        if isinstance(fmt, dict) and fmt.get("format_id") is not None
    }
    duration = _int(info.get("duration"))
    for option in options:
        if option.get("kind") != "image":
            continue
        fmt = raw_formats.get(str(option.get("selector") or ""))
        url = safe_https_url(fmt.get("url")) if fmt else None
        if not url:
            continue
        option["directSource"] = {
            "source": "opengraph",
            "url": url,
            "title": safe_text(info.get("title"), 300) or "Untitled media",
            "creator": _creator(info),
            "durationSeconds": duration if duration is not None and duration > 0 else None,
            "extIsGuess": bool(fmt.get("extIsGuess")),
        }
    return options


def normalize_media(
    info: dict[str, Any],
    platform: Platform,
    validated: ValidatedUrl,
    settings: Settings,
) -> dict[str, Any]:
    """Normalize extractor info into the public media payload."""
    if info.get("live_status") in ("is_live", "is_upcoming"):
        raise MediaError(
            ErrorCode.UNSUPPORTED_CONTENT,
            message="Live streams and premieres are not supported.",
            detail=f"live_status={info.get('live_status')}",
        )

    duration = _int(info.get("duration"))
    if duration and duration > settings.max_duration_seconds:
        raise MediaError(
            ErrorCode.DURATION_LIMIT,
            message=f"This media is longer than the {settings.max_duration_seconds // 60}-minute limit.",
            detail=f"duration {duration}s exceeds limit {settings.max_duration_seconds}s",
        )

    base: dict[str, Any] = {
        "platform": platform.value,
        "platformLabel": PLATFORM_LABELS.get(platform, "Supported site"),
        "sourceUrl": validated.url,
        "resolvedUrl": validated.url,
        "webpageUrl": safe_https_url(info.get("webpage_url")) or validated.url,
        "extractor": safe_text(info.get("extractor_key"), 60),
        "urlKind": validated.kind,
        "isPlaylist": False,
        "itemCount": 1,
        "title": safe_text(info.get("title"), 300) or "Untitled media",
        "description": safe_text(info.get("description"), 600),
        "creator": _creator(info),
        "durationSeconds": duration,
        "thumbnailUrl": _thumbnail(info),
        "formats": [],
        "items": [],
    }

    entries = _entries(info)
    bounded_entries = entries[: settings.max_playlist_items]
    # Build each bounded entry once. Flat playlist entries have no media formats;
    # gallery entries do. Looking beyond the first three avoids misclassifying a
    # gallery whose initial entries are unavailable.
    entry_formats = [
        _pin_opengraph_image_sources(build_formats(entry, settings, item_index=index), entry)
        if isinstance(entry, dict)
        else []
        for index, entry in enumerate(bounded_entries)
    ]
    has_entry_media = any(entry_formats)
    playlist_links = [
        _playlist_entry_url(entry, platform, settings) if isinstance(entry, dict) else None
        for entry in bounded_entries
    ]
    is_playlist = bool(entries) and not has_entry_media and any(playlist_links)

    if is_playlist:
        # Playlist: bounded entry list, each entry links back to its own page so the
        # user can extract a single item (no multi-gigabyte archive downloads).
        items = []
        for index, (entry, entry_url) in enumerate(zip(bounded_entries, playlist_links)):
            if not isinstance(entry, dict) or not entry_url:
                continue
            items.append(
                {
                    "index": index,
                    "kind": "video",
                    "title": safe_text(entry.get("title"), 200) or f"Item {index + 1}",
                    "creator": _creator(entry),
                    "durationSeconds": _int(entry.get("duration")),
                    "thumbnailUrl": _thumbnail(entry) if entry.get("thumbnails") or entry.get("thumbnail") else None,
                    "entryUrl": entry_url,
                    "formats": [],
                }
            )
        item_count = _int(info.get("playlist_count")) or len(entries)
        base.update(
            {
                "isPlaylist": True,
                "itemCount": item_count,
                "unavailableItemCount": max(0, item_count - len(items)),
                "items": items,
                "title": safe_text(info.get("title"), 300) or "Playlist",
            }
        )
        return base

    if entries:
        # Multi-item post. Preserve original indexes for download selection, but
        # never label an entry with no usable formats as a downloadable video.
        items = []
        for index, (entry, item_formats) in enumerate(zip(bounded_entries, entry_formats)):
            if not isinstance(entry, dict) or not item_formats:
                continue
            kinds = {opt["kind"] for opt in item_formats}
            item_kind = "image" if kinds == {"image"} else "audio" if kinds == {"audio"} else "video"
            items.append(
                {
                    "index": index,
                    "kind": item_kind,
                    "title": safe_text(entry.get("title"), 200) or f"{item_kind.title()} {index + 1}",
                    "creator": _creator(entry) or base["creator"],
                    "durationSeconds": _int(entry.get("duration")),
                    "thumbnailUrl": _thumbnail(entry),
                    "entryUrl": None,
                    "formats": item_formats,
                }
            )
        if not items:
            raise MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message="This post did not contain any downloadable media we can access.",
                detail="all gallery entries lacked usable formats",
            )
        item_count = max(_int(info.get("playlist_count")) or len(entries), len(items))
        base.update(
            {
                "kind": "gallery",
                "itemCount": item_count,
                "unavailableItemCount": max(0, item_count - len(items)),
                "items": items,
                "formats": [],
            }
        )
        return base

    formats = _pin_opengraph_image_sources(build_formats(info, settings), info)
    if not formats:
        raise MediaError(
            ErrorCode.UNSUPPORTED_CONTENT,
            message="This link did not contain any downloadable media we can access.",
            detail=f"no usable formats (extractor={info.get('extractor_key')})",
        )
    only_images = all(opt["kind"] == "image" for opt in formats)
    audio_only = all(opt["kind"] == "audio" for opt in formats)
    media_kind = "image" if only_images else "audio" if audio_only else "video"
    base.update({"kind": media_kind, "formats": formats, "itemCount": 1})
    return base
