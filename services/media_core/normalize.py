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
from .platforms import PLATFORM_LABELS, Platform, ValidatedUrl

_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")
_TAG_RE = re.compile(r"<[^>]{0,300}>")
_WS_RE = re.compile(r"\s+")


def safe_text(value: Any, limit: int = 300) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = _TAG_RE.sub("", _CONTROL_RE.sub(" ", value))
    cleaned = _WS_RE.sub(" ", cleaned).strip()
    if not cleaned:
        return None
    return cleaned[:limit]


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


def _entries(info: dict[str, Any]) -> list[dict[str, Any]]:
    entries = info.get("entries")
    if entries is None:
        return []
    result: list[dict[str, Any]] = []
    for entry in entries:
        if isinstance(entry, dict):
            result.append(entry)
    return result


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
        "extractorVersion": safe_text(info.get("extractor") or "", 60),
    }

    entries = _entries(info)
    # A list of entries that carry their own formats is a multi-item post
    # (Instagram carousel, multi-image Pin), not a playlist.
    has_entry_media = False
    for entry in entries[:3]:
        if build_formats(entry, settings, item_index=0):
            has_entry_media = True
            break
    is_playlist = bool(entries) and not has_entry_media

    if is_playlist:
        # Playlist: bounded entry list, each entry links back to its own page so the
        # user can extract a single item (no multi-gigabyte archive downloads).
        items = []
        for index, entry in enumerate(entries[: settings.max_playlist_items]):
            entry_url = None
            for key in ("webpage_url", "url"):
                candidate = entry.get(key)
                if platform is Platform.YOUTUBE and isinstance(candidate, str) and re.fullmatch(r"[A-Za-z0-9_-]{11}", candidate):
                    entry_url = f"https://www.youtube.com/watch?v={candidate}"
                    break
                entry_url = safe_https_url(candidate)
                if entry_url:
                    break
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
        base.update(
            {
                "isPlaylist": True,
                "itemCount": _int(info.get("playlist_count")) or len(items),
                "items": items,
                "title": safe_text(info.get("title"), 300) or "Playlist",
            }
        )
        return base

    if entries:
        # Multi-item post (e.g. Instagram carousel, multi-image Pin).
        items = []
        for index, entry in enumerate(entries[: settings.max_playlist_items]):
            item_formats = build_formats(entry, settings, item_index=index)
            item_kind = "image" if item_formats and all(opt["kind"] == "image" for opt in item_formats) else "video"
            items.append(
                {
                    "index": index,
                    "kind": item_kind,
                    "title": safe_text(entry.get("title"), 200) or ("Image" if item_kind == "image" else "Video") + f" {index + 1}",
                    "creator": _creator(entry) or base["creator"],
                    "durationSeconds": _int(entry.get("duration")),
                    "thumbnailUrl": _thumbnail(entry),
                    "entryUrl": None,
                    "formats": item_formats,
                }
            )
        base.update({"kind": "gallery", "itemCount": len(items), "items": items, "formats": []})
        return base

    formats = build_formats(info, settings)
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
