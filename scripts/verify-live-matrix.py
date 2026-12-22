#!/usr/bin/env python3
"""Run signed-out public-media cases through a real MediaLift HTTP deployment.

This is a manual integration harness, not a fixture test. Every accepted case is
extracted through POST /api/v1/extract. When extraction yields a format, one
server-offered format is downloaded through the production download endpoint.
A valid bounded playlist is reported as playlist_metadata/not_applicable, never
as a file delivery. The manual loopback workflow sets MEDIA_MATRIX_CLIENT_IP to
separate API/browser admission identities; normal runs send no forwarding header.
A successful download requires all of the following:

* the stored artifact exists, is a nonempty regular file, and is not HTML;
* the file endpoint returns the same bytes (size and SHA-256 are compared);
* ffprobe independently opens both the stored and delivered bytes;
* the delivered response has a non-HTML body and an appropriate MIME type.

No credentials, cookies, proxies, CAPTCHA solving, or access-control bypasses
are used. Set CONFIRM_PUBLIC=true and CONFIRM_DOWNLOAD=true to opt in. Job tokens
and signed media URLs are never written to the report. Temporary downloaded
bytes are deleted after inspection; the isolated job store retains its normal
TTL cleanup behavior.

Exit status: 0 = harness completed (individual media failures are reported),
1 = --require-success was supplied and at least one case did not fully pass,
2 = the harness itself could not run or complete a case.
"""
from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

DEFAULT_CASES: list[dict[str, Any]] = [
    {
        "id": "facebook_photo",
        "url": "https://www.facebook.com/photo.php?fbid=1587644152730955",
        "expectedPlatform": "facebook",
        "reference": "Public NASA photo candidate; media type is established only by extractor output.",
    },
    {
        "id": "facebook_multi_photo",
        "url": "https://www.facebook.com/NASA/posts/pfbid0zJ6mq7LDUr5ZxqeqrrPDCWnv87PJXe1qg9YoKpQNyULieuLXMdJjXJ2DEUAcTwfyl",
        "expectedPlatform": "facebook",
        "reference": "Public NASA post candidate discovered as a possible four-photo post; not assumed.",
    },
    {
        "id": "facebook_video",
        "url": "https://www.facebook.com/NASA/videos/890067148162282/",
        "expectedPlatform": "facebook",
        "reference": "Public NASA video candidate; media type is established only by extractor output.",
    },
    {
        "id": "facebook_reel",
        "url": "https://www.facebook.com/reel/1943984979901727",
        "expectedPlatform": "facebook",
        "reference": "Existing maintained public Reel candidate.",
    },
    {
        "id": "facebook_required_share",
        "url": "https://www.facebook.com/share/p/1Mgke8vaG8/",
        "expectedPlatform": "facebook",
        "reference": "Required exact share URL. Do not infer its media type when access fails.",
    },
    {
        "id": "instagram_post",
        "url": "https://www.instagram.com/p/DE3I3_Vyg6X/",
        "expectedPlatform": "instagram",
        "reference": "Public NASA photo-post candidate reported by a secondary source; not assumed accessible.",
    },
    {
        "id": "instagram_reel",
        "url": "https://www.instagram.com/reel/DeTUk4sDSp-/",
        "expectedPlatform": "instagram",
        "reference": "Public NASA Reel candidate; accessibility is established only by this run.",
    },
    {
        "id": "instagram_carousel",
        "url": "https://www.instagram.com/p/DfkkknjD6vm/",
        "expectedPlatform": "instagram",
        "reference": "Public NASA carousel candidate reported by secondary indexed metadata; direct metadata fetch was unavailable during audit. Media type and item count are established only by extractor output.",
    },
    {
        "id": "tiktok_video",
        "url": "https://www.tiktok.com/@tiktok/video/7509169947533184287",
        "expectedPlatform": "tiktok",
        "reference": "Official TikTok public-video candidate; current allowlist support is under test.",
    },
    {
        "id": "youtube_video",
        "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
        "expectedPlatform": "youtube",
        "reference": "Me at the zoo, stable public reference video.",
    },
    {
        "id": "youtube_required_short",
        "url": "https://youtube.com/shorts/MLKV4qrwCBA",
        "expectedPlatform": "youtube",
        "reference": "Required exact Shorts URL. Provider verification challenges remain non-deliveries; no bypass is attempted.",
    },
    {
        "id": "youtube_playlist",
        "url": "https://www.youtube.com/playlist?list=PL2aBZuCeDwlRbJhDIkKXilZRz9ur4VVAA",
        "expectedPlatform": "youtube",
        "reference": "Public NASA #AskNASA playlist; direct page inspection listed 22 videos during audit. Bounded metadata and individual-item behavior are established only by this run.",
    },
    {
        "id": "pinterest_pin",
        "url": "https://www.pinterest.com/pin/10825381462809760/",
        "expectedPlatform": "pinterest",
        "reference": "Existing maintained public Pin candidate.",
    },
    {
        "id": "linkedin_post",
        "url": "https://www.linkedin.com/posts/nasa_the-universe-is-calling-apply-to-be-a-nasa-activity-7170837163293532160-KxO-",
        "expectedPlatform": "linkedin",
        "reference": "Public NASA post candidate; signed-out availability is under test.",
    },
    {
        "id": "linkedin_required_short",
        "url": "https://lnkd.in/p/dgg5W8Af",
        "expectedPlatform": "linkedin",
        "reference": "Required exact LinkedIn short URL; canonical destination and media type are established only by guarded resolution and extractor output.",
    },
]

SAFE_QUERY_KEYS = {
    "v", "fbid", "id", "set", "type", "story_fbid", "substory_index", "list",
}
HTML_PREFIXES = (b"<!doctype html", b"<html", b"<?xml version=\"1.0\" encoding=\"utf-8\"?><html")


def safe_url(value: object) -> str | None:
    """Retain a public permalink while removing tracking and signed query data."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parts = urlsplit(value)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return "<invalid-url>"
        query = urlencode([(key, item) for key, item in parse_qsl(parts.query) if key in SAFE_QUERY_KEYS])
        return urlunsplit((parts.scheme, parts.hostname, parts.path, query, ""))
    except ValueError:
        return "<invalid-url>"


def safe_detail(value: object, limit: int = 1600) -> str:
    text = str(value or "")
    text = re.sub(r"https?://[^\s\"'<>]+", "<redacted-url>", text)
    text = re.sub(r"[A-Za-z0-9_=-]{40,}", "<redacted-token>", text)
    return text[:limit]


def canonical_url_truncated(value: object) -> bool | None:
    """Flag logger ellipsis without presenting a shortened URL as complete."""
    if not isinstance(value, str) or not value:
        return None
    return "..." in value or "…" in value


def extractor_log_evidence(value: object) -> tuple[str | None, str | None]:
    """Read provider/canonical evidence from yt-dlp's own sanitized log fields."""
    text = str(value or "")
    provider_match = re.search(r"ERROR:\s*\[([A-Za-z0-9_-]+)\]", text)
    if provider_match is None:
        provider_match = re.search(r"\[([A-Za-z0-9_-]+)\]\s+Extracting URL:", text)
    url_match = re.search(r"Extracting URL:\s*(https?://[^\s]+)", text)
    provider = provider_match.group(1) if provider_match else None
    canonical = safe_url(url_match.group(1)) if url_match else None
    return provider, canonical


def error_body(body: object) -> dict[str, Any]:
    if not isinstance(body, dict):
        return {"code": "HTTP_ERROR", "message": safe_detail(body, 300)}
    error = body.get("error")
    if isinstance(error, dict):
        return {
            "code": error.get("code") or "HTTP_ERROR",
            "message": error.get("message") or "The request failed.",
            "detail": safe_detail(error.get("detail")),
        }
    return {"code": "HTTP_ERROR", "message": safe_detail(body, 500)}


def looks_like_html(blob: bytes) -> bool:
    prefix = blob[:256].lstrip().lower()
    return prefix.startswith(HTML_PREFIXES) or b"<html" in prefix[:128]


ISO_FAMILIES = {"mov", "mp4", "m4a", "3gp", "3g2", "mj2"}
EBML_FAMILIES = {"matroska", "webm"}
AVIF_BRANDS = {"avif", "avis"}
HEIC_BRANDS = {"heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"}
CONTAINER_PREFIX_BYTES = 64 * 1024


def _clean_brand(value: bytes) -> str:
    return value.decode("latin-1").replace("\x00", "").strip().lower()


def _ebml_vint(data: bytes, offset: int, *, strip_marker: bool) -> tuple[int, int] | None:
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
        value = value * 256 + byte
    if value > 2**53 - 1:
        return None
    if strip_marker and value == (1 << (7 * length)) - 1:
        return None
    return value, end


def _ebml_doc_type(prefix: bytes) -> str | None:
    if not prefix.startswith(b"\x1aE\xdf\xa3"):
        return None
    header = _ebml_vint(prefix, 4, strip_marker=True)
    if header is None:
        return None
    size, offset = header
    header_end = offset + size
    if header_end > len(prefix):
        return None
    while offset < header_end:
        identity = _ebml_vint(prefix, offset, strip_marker=False)
        if identity is None:
            return None
        element_id, offset = identity
        element_size = _ebml_vint(prefix, offset, strip_marker=True)
        if element_size is None:
            return None
        size, offset = element_size
        end = offset + size
        if end > header_end:
            return None
        if element_id == 0x4282:
            raw = prefix[offset:end]
            if not 1 <= len(raw) <= 16 or any(byte != 0 and not 0x20 <= byte <= 0x7E for byte in raw):
                return None
            value = raw.decode("ascii").replace("\x00", "").strip().lower()
            return value or None
        offset = end
    return None


def _iso_brands(prefix: bytes) -> tuple[str | None, list[str]] | None:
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
            if size > 2**53 - 1:
                return None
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
            major = _clean_brand(prefix[brand_start:brand_start + 4]) or None
            compatible: list[str] = []
            for cursor in range(brand_start + 8, box_end - 3, 4):
                if len(compatible) >= 64:
                    break
                brand = _clean_brand(prefix[cursor:cursor + 4])
                if brand:
                    compatible.append(brand)
            return major, compatible
        offset += size
    return None


def container_hints(blob: bytes) -> dict[str, Any]:
    """Read independent identity evidence only from bounded ISO/EBML boxes."""
    prefix = blob[:CONTAINER_PREFIX_BYTES]
    iso = _iso_brands(prefix)
    return {
        "isoBaseMedia": iso is not None,
        "majorBrand": iso[0] if iso else None,
        "compatibleBrands": iso[1] if iso else [],
        "ebmlHeader": prefix.startswith(b"\x1aE\xdf\xa3"),
        "ebmlDocType": _ebml_doc_type(prefix),
    }


def magic_type(blob: bytes, hints: dict[str, Any] | None = None) -> str:
    if blob.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if blob.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if blob.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if blob.startswith(b"RIFF") and blob[8:12] == b"WEBP":
        return "webp"
    if blob.startswith(b"BM"):
        return "bmp"
    if blob.startswith((b"II*\x00", b"MM\x00*")):
        return "tiff"
    hints = hints or container_hints(blob)
    if hints["isoBaseMedia"]:
        if hints.get("majorBrand") == "qt" or str(hints.get("majorBrand") or "").startswith("3gp"):
            return "iso-base-media"
        brands = {hints.get("majorBrand"), *(hints.get("compatibleBrands") or [])}
        if brands & AVIF_BRANDS:
            return "avif"
        if brands & HEIC_BRANDS:
            return "heic"
        return "iso-base-media"
    if hints["ebmlHeader"]:
        return "matroska/webm"
    if blob.startswith(b"OggS"):
        return "ogg"
    if blob.startswith(b"ID3") or (len(blob) > 2 and blob[:2] == b"\xff\xfb"):
        return "mpeg-audio"
    if blob.startswith(b"%PDF-"):
        return "pdf"
    return "unknown"


def _probe_families(probe: dict[str, Any]) -> set[str]:
    return {part.strip() for part in str(probe.get("container") or "").split(",") if part.strip()}


def mime_matches(
    actual: str,
    declared: str,
    *,
    probe: dict[str, Any] | None = None,
    hints: dict[str, Any] | None = None,
    media_type: str | None = None,
) -> bool:
    """Require coherent independent container, codec, MIME and selected-kind evidence."""
    actual = actual.lower()
    declared = declared.split(";", 1)[0].strip().lower()
    if not declared or declared == "application/octet-stream" or not probe or not media_type:
        return False
    stream_types = set(probe.get("streamTypes") or [])
    codecs = set(probe.get("codecs") or [])
    families = _probe_families(probe)
    image_mimes = {
        "png": "image/png", "jpeg": "image/jpeg", "gif": "image/gif",
        "webp": "image/webp", "bmp": "image/bmp", "tiff": "image/tiff",
        "avif": "image/avif", "heic": "image/heic",
    }
    if actual in image_mimes:
        if media_type != "image" or declared != image_mimes[actual] or "video" not in stream_types or "audio" in stream_types:
            return False
        if actual in ("avif", "heic"):
            if not hints or not hints.get("isoBaseMedia") or not hints.get("majorBrand") or not families & ISO_FAMILIES:
                return False
            brand = str(hints["majorBrand"]).lower()
            if brand == "qt" or brand.startswith("3gp"):
                return False
            probe_brand = str(probe.get("majorBrand") or "").lower()
            if probe_brand and probe_brand != brand:
                return False
            brands = {brand, *(str(value).lower() for value in hints.get("compatibleBrands") or [])}
            if not brands & (AVIF_BRANDS if actual == "avif" else HEIC_BRANDS):
                return False
        expected_codec = {
            "png": "png", "jpeg": "mjpeg", "gif": "gif", "webp": "webp",
            "bmp": "bmp", "tiff": "tiff", "avif": "av1", "heic": "hevc",
        }[actual]
        if expected_codec not in codecs:
            return False
        allowed = {
            "avif": ISO_FAMILIES, "heic": ISO_FAMILIES,
            "png": {"png_pipe", "image2", "image2pipe"},
            "jpeg": {"mjpeg", "jpeg_pipe", "image2", "image2pipe"},
            "gif": {"gif", "image2", "image2pipe"},
            "webp": {"webp_pipe", "image2", "image2pipe"},
            "bmp": {"bmp_pipe", "image2", "image2pipe"},
            "tiff": {"tiff_pipe", "image2", "image2pipe"},
        }[actual]
        return bool(families & allowed)
    if media_type == "image" or actual in image_mimes:
        return False
    if media_type == "video":
        kind_matches = "video" in stream_types and (declared.startswith("video/") or declared == "application/mp4")
    elif media_type == "audio":
        kind_matches = "audio" in stream_types and "video" not in stream_types and declared.startswith("audio/")
    else:
        return False
    if not kind_matches:
        return False

    if actual == "iso-base-media":
        if not hints or not hints.get("isoBaseMedia") or not hints.get("majorBrand") or not families & ISO_FAMILIES:
            return False
        brand = str(hints["majorBrand"]).lower()
        probe_brand = str(probe.get("majorBrand") or "").lower()
        if probe_brand and probe_brand != brand:
            return False
        if brand == "qt":
            return declared == "video/quicktime"
        if brand.startswith("3gp"):
            return declared == "video/3gpp"
        brands = {brand, *(hints.get("compatibleBrands") or [])}
        if brands & AVIF_BRANDS or brands & HEIC_BRANDS:
            return False
        return declared in ("video/mp4", "audio/mp4", "application/mp4")
    if actual == "matroska/webm":
        if not hints or not hints.get("ebmlHeader") or not hints.get("ebmlDocType") or not families & EBML_FAMILIES:
            return False
        doc_type = str(hints["ebmlDocType"]).lower()
        if doc_type == "webm":
            return declared in ("video/webm", "audio/webm")
        if doc_type == "matroska":
            return declared in ("video/x-matroska", "audio/x-matroska")
        return False
    if actual == "ogg":
        return "ogg" in families and declared in ("video/ogg", "audio/ogg")
    if actual == "mpeg-audio":
        return "mp3" in families and declared == "audio/mpeg"
    if actual != "unknown" or len(families) != 1:
        return False
    probe_only_mimes = {
        "flv": "video/x-flv", "mpegts": "video/mp2t", "avi": "video/x-msvideo",
        "mp3": "audio/mpeg", "wav": "audio/wav", "flac": "audio/flac", "aac": "audio/aac",
    }
    return declared == probe_only_mimes.get(next(iter(families)))


def inspected_mime_matches(
    declared: str,
    probe: dict[str, Any],
    *,
    actual: str = "unknown",
    hints: dict[str, Any] | None = None,
    media_type: str | None = None,
) -> bool:
    return mime_matches(actual, declared, probe=probe, hints=hints, media_type=media_type)


def probe_file(ffprobe: str, path: Path) -> dict[str, Any]:
    completed = subprocess.run(
        [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    if completed.returncode != 0:
        return {"ok": False, "error": safe_detail(completed.stderr, 600)}
    try:
        parsed = json.loads(completed.stdout or "{}")
    except json.JSONDecodeError as exc:
        return {"ok": False, "error": f"ffprobe returned invalid JSON: {exc}"}
    fmt = parsed.get("format") or {}
    streams = parsed.get("streams") or []
    kinds = sorted({str(stream.get("codec_type")) for stream in streams if stream.get("codec_type")})
    codecs = sorted({str(stream.get("codec_name")) for stream in streams if stream.get("codec_name")})
    duration = fmt.get("duration")
    try:
        duration_seconds = float(duration) if duration not in (None, "N/A") else None
    except (TypeError, ValueError):
        duration_seconds = None
    return {
        "ok": bool(fmt.get("format_name")) and bool(streams),
        "container": fmt.get("format_name"),
        "majorBrand": (fmt.get("tags") or {}).get("major_brand"),
        "formatLongName": fmt.get("format_long_name"),
        "durationSeconds": duration_seconds,
        "sizeBytes": int(fmt.get("size") or path.stat().st_size),
        "streamTypes": kinds,
        "codecs": codecs,
        "width": next((s.get("width") for s in streams if s.get("width")), None),
        "height": next((s.get("height") for s in streams if s.get("height")), None),
        "error": None if fmt.get("format_name") and streams else "ffprobe returned no usable format/stream",
    }


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class Client:
    def __init__(self, base_url: str):
        self.base = base_url.rstrip("/")
        configured_ip = os.environ.get("MEDIA_MATRIX_CLIENT_IP", "").strip()
        # Opt-in harness identity for a loopback server with TRUST_PROXY=1.
        # Strict parsing prevents header injection; normal local runs send nothing.
        self.client_ip = str(ipaddress.ip_address(configured_ip)) if configured_ip else None

    def call(
        self,
        method: str,
        path: str,
        body: object = None,
        token: str | None = None,
        timeout: float = 60,
    ) -> tuple[int, dict[str, str], bytes]:
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + path, data=data, method=method)
        if self.client_ip:
            request.add_header("X-Forwarded-For", self.client_ip)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if token:
            request.add_header("X-Job-Token", token)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read()

    def json(
        self,
        method: str,
        path: str,
        body: object = None,
        token: str | None = None,
        timeout: float = 60,
    ) -> tuple[int, Any]:
        status, _, payload = self.call(method, path, body, token, timeout)
        try:
            return status, json.loads(payload or b"{}")
        except json.JSONDecodeError:
            return status, {"raw": safe_detail(payload[:500].decode("utf-8", "replace"), 500)}


def wait_for_job(client: Client, job_id: str, token: str, wanted: set[str], timeout: float) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    latest: dict[str, Any] = {}
    while time.monotonic() < deadline:
        status, body = client.json("GET", f"/api/v1/jobs/{job_id}/progress", token=token, timeout=30)
        if isinstance(body, dict):
            latest = body
            if body.get("status") in wanted:
                return body
            if status >= 400 and status != 409:
                return body
        time.sleep(1.0)
    latest["waitError"] = f"Timed out after {timeout}s waiting for {sorted(wanted)}"
    return latest


def format_rows(media: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []

    def append(formats: object, item_index: int | None) -> None:
        if not isinstance(formats, list):
            return
        for option in formats:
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
                "fps": option.get("fps"),
                "sizeBytes": option.get("sizeBytes"),
                "requiresMerge": option.get("requiresMerge"),
                "requiresTranscode": option.get("requiresTranscode"),
            })

    append(media.get("formats"), None)
    items = media.get("items") if isinstance(media.get("items"), list) else []
    for position, item in enumerate(items):
        if isinstance(item, dict):
            index = item.get("index")
            append(item.get("formats"), index if isinstance(index, int) and not isinstance(index, bool) else position)
    return rows


def choose_format(media: dict[str, Any]) -> dict[str, Any] | None:
    """Choose only an ID returned by the server; prefer one file with audio."""
    items = [item for item in media.get("items") or [] if isinstance(item, dict)] if isinstance(media.get("items"), list) else []
    if items:
        item = items[0]
        formats = [option for option in item.get("formats") or [] if isinstance(option, dict)]
    else:
        formats = [option for option in media.get("formats") or [] if isinstance(option, dict)]
    if not formats:
        return None
    selected = next((option for option in formats if option.get("id") == "best"), None)
    if selected is None:
        selected = next((option for option in formats if option.get("kind") in ("video", "image")), formats[0])
    return selected


def database_row(database: Path, job_id: str) -> dict[str, Any]:
    uri = f"file:{database.resolve()}?mode=ro"
    with sqlite3.connect(uri, uri=True, timeout=10) as connection:
        connection.row_factory = sqlite3.Row
        row = connection.execute(
            "SELECT status, media, error_code, error_message, error_detail, stored_path, "
            "file_size, mime_type, output_info, attempts, download_attempts FROM media_jobs WHERE id = ?",
            (job_id,),
        ).fetchone()
    return dict(row) if row else {}


def verify_download(
    client: Client,
    job_id: str,
    token: str,
    full_job: dict[str, Any],
    database: Path,
    storage_root: Path,
    ffprobe: str,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "result": "failed_verification",
        "checks": {},
        "failureReason": None,
    }
    row = database_row(database, job_id)
    stored_value = row.get("stored_path")
    if not stored_value:
        result["failureReason"] = "Completed job has no stored path"
        return result
    stored = Path(str(stored_value)).resolve()
    job_root = (storage_root / job_id).resolve()
    if job_root not in stored.parents:
        result["failureReason"] = "Stored path is outside the isolated job directory"
        return result
    if not stored.is_file() or stored.is_symlink():
        result["failureReason"] = "Stored artifact is missing, not regular, or a symlink"
        return result

    stored_size = stored.stat().st_size
    with stored.open("rb") as handle:
        stored_prefix = handle.read(CONTAINER_PREFIX_BYTES)
    stored_hints = container_hints(stored_prefix)
    stored_hash = sha256_file(stored)
    result["stored"] = {
        "exists": True,
        "byteSize": stored_size,
        "sha256": stored_hash,
        "magicType": magic_type(stored_prefix, stored_hints),
        "containerHints": stored_hints,
        "isHtml": looks_like_html(stored_prefix),
    }
    result["checks"]["storedNonempty"] = stored_size > 0
    result["checks"]["storedNotHtml"] = not looks_like_html(stored_prefix)
    result["checks"]["reportedSizeMatches"] = row.get("file_size") == stored_size

    status, headers, delivered = client.call("GET", f"/api/v1/jobs/{job_id}/file", token=token, timeout=180)
    delivered_hash = hashlib.sha256(delivered).hexdigest()
    delivered_hints = container_hints(delivered)
    result["endpoint"] = {
        "httpStatus": status,
        "byteSize": len(delivered),
        "sha256": delivered_hash,
        "contentType": headers.get("content-type"),
        "contentDispositionPresent": bool(headers.get("content-disposition")),
        "magicType": magic_type(delivered, delivered_hints),
        "containerHints": delivered_hints,
        "isHtml": looks_like_html(delivered),
    }
    result["checks"]["endpointHttp200"] = status == 200
    result["checks"]["endpointNonempty"] = len(delivered) > 0
    result["checks"]["endpointNotHtml"] = not looks_like_html(delivered)
    result["checks"]["endpointMatchesStored"] = len(delivered) == stored_size and delivered_hash == stored_hash
    result["checks"]["contentDisposition"] = bool(headers.get("content-disposition"))

    with tempfile.TemporaryDirectory(prefix="medialift-live-matrix-") as directory:
        delivered_path = Path(directory) / "delivered.bin"
        delivered_path.write_bytes(delivered)
        stored_probe = probe_file(ffprobe, stored)
        delivered_probe = probe_file(ffprobe, delivered_path)
    result["stored"]["ffprobe"] = stored_probe
    result["endpoint"]["ffprobe"] = delivered_probe
    result["checks"]["storedFfprobe"] = stored_probe.get("ok") is True
    result["checks"]["endpointFfprobe"] = delivered_probe.get("ok") is True
    result["checks"]["probeSizesMatch"] = (
        stored_probe.get("sizeBytes") == stored_size and delivered_probe.get("sizeBytes") == len(delivered)
    )
    result["actualFileType"] = {
        "magic": result["endpoint"]["magicType"],
        "container": delivered_probe.get("container"),
        "containerHints": delivered_hints,
        "codecs": delivered_probe.get("codecs"),
        "streamTypes": delivered_probe.get("streamTypes"),
    }
    result["byteSize"] = len(delivered)
    result["durationSeconds"] = delivered_probe.get("durationSeconds")
    declared_mime = headers.get("content-type") or str(row.get("mime_type") or "")
    magic = str(result["endpoint"]["magicType"])
    job = full_job.get("job") if isinstance(full_job, dict) else None
    job = job if isinstance(job, dict) else {}
    selected = job.get("selectedFormat") if isinstance(job.get("selectedFormat"), dict) else {}
    media = job.get("media") if isinstance(job.get("media"), dict) else {}
    media_type = selected.get("kind") or media.get("kind")
    # Magic, ffprobe family, independent brand/DocType, codecs, MIME and the
    # selected kind must agree. Unknown containers never fall back to broad
    # audio/* or video/* acceptance.
    result["checks"]["mimeMatchesInspectedMedia"] = mime_matches(
        magic,
        declared_mime,
        probe=delivered_probe,
        hints=delivered_hints,
        media_type=media_type,
    )
    result["declaredMimeType"] = declared_mime
    result["apiFile"] = job.get("file")
    api_file = result["apiFile"] if isinstance(result["apiFile"], dict) else {}
    api_info = api_file.get("info") if isinstance(api_file.get("info"), dict) else {}
    result["checks"]["apiOutputVerified"] = api_info.get("verified") is True
    result["checks"]["apiReportedSizeMatches"] = api_file.get("sizeBytes") == len(delivered)

    failed = [name for name, passed in result["checks"].items() if not passed]
    if failed:
        result["failureReason"] = "Failed checks: " + ", ".join(failed)
        return result
    result["result"] = "success"
    return result


def playlist_summary(media: dict[str, Any]) -> dict[str, Any] | None:
    """Return sanitized, independently checkable bounded-playlist metadata."""
    if media.get("isPlaylist") is not True:
        return None
    raw_items = media.get("items")
    item_count = media.get("itemCount")
    unavailable = media.get("unavailableItemCount")
    if (
        not isinstance(raw_items, list)
        or not 0 < len(raw_items) <= 100
        or not isinstance(item_count, int)
        or isinstance(item_count, bool)
        or item_count < len(raw_items)
        or not isinstance(unavailable, int)
        or isinstance(unavailable, bool)
        or unavailable != item_count - len(raw_items)
        or media.get("formats") != []
    ):
        return None
    entries = []
    seen_indexes = set()
    for item in raw_items:
        if not isinstance(item, dict):
            return None
        index = item.get("index")
        entry_url = safe_url(item.get("entryUrl"))
        if (
            not isinstance(index, int)
            or isinstance(index, bool)
            or not 0 <= index <= 99
            or index in seen_indexes
            or not entry_url
            or entry_url == "<invalid-url>"
            or item.get("formats") != []
        ):
            return None
        seen_indexes.add(index)
        entries.append({"index": index, "entryUrl": entry_url})
    return {
        "isPlaylist": True,
        "itemCount": item_count,
        "returnedItemCount": len(entries),
        "unavailableItemCount": unavailable,
        "entries": entries,
    }


def blank_case(case: dict[str, Any]) -> dict[str, Any]:
    return {
        "caseId": case["id"],
        "inputUrl": case["url"],
        "expectedPlatform": case.get("expectedPlatform"),
        "reference": case.get("reference"),
        "detectedPlatform": None,
        "canonicalUrl": None,
        "canonicalUrlTruncated": None,
        "normalizedUrl": None,
        "extractionProvider": None,
        "extractionResult": "not_run",
        "metadataReceived": False,
        "mediaType": None,
        "extractedDurationSeconds": None,
        "mediaItemTypes": [],
        "playlist": None,
        "availableQualities": [],
        "downloadResult": "not_attempted",
        "actualFileType": None,
        "byteSize": None,
        "durationSeconds": None,
        "failureReason": None,
        "failureCategory": None,
        "jobId": None,
        "attempts": None,
        "download": None,
    }


def run_case(
    case: dict[str, Any],
    client: Client,
    database: Path,
    storage_root: Path,
    ffprobe: str,
    extract_timeout: float,
    download_timeout: float,
) -> dict[str, Any]:
    report = blank_case(case)
    started = time.monotonic()
    job_id: str | None = None
    token: str | None = None
    try:
        status, created = client.json("POST", "/api/v1/extract", {"url": case["url"]}, timeout=45)
        if status != 202 or not isinstance(created, dict) or not isinstance(created.get("job"), dict):
            error = error_body(created)
            report.update(
                extractionResult="rejected",
                downloadResult="not_attempted",
                failureReason=f"HTTP {status} {error.get('code')}: {error.get('message')}",
                failureCategory=f"extraction:{error.get('code')}",
                extractionError=error,
            )
            return report
        job = created["job"]
        job_id = str(job["id"])
        token = str(created["jobToken"])
        report["jobId"] = job_id
        report["detectedPlatform"] = job.get("platform")
        report["normalizedUrl"] = safe_url(job.get("sourceUrl"))
        progress = wait_for_job(client, job_id, token, {"ready", "failed", "cancelled", "expired"}, extract_timeout)
        if progress.get("waitError"):
            report.update(
                extractionResult="harness_timeout",
                downloadResult="not_attempted",
                failureReason=str(progress["waitError"]),
                failureCategory="harness:WAIT_TIMEOUT",
                extractionError={"code": "HARNESS_WAIT_TIMEOUT", "message": str(progress["waitError"])},
                harnessError=True,
            )
            return report
        status, full = client.json("GET", f"/api/v1/jobs/{job_id}", token=token, timeout=30)
        current = (full.get("job") or {}) if isinstance(full, dict) else {}
        media = current.get("media") if isinstance(current.get("media"), dict) else {}
        row = database_row(database, job_id)
        report["attempts"] = row.get("attempts")
        log_provider, log_canonical = extractor_log_evidence(row.get("error_detail"))
        report["extractionProvider"] = log_provider
        report["canonicalUrl"] = log_canonical
        report["canonicalUrlTruncated"] = canonical_url_truncated(log_canonical)
        report["metadataReceived"] = bool(media)
        playlist = playlist_summary(media) if media else None
        if media and media.get("isPlaylist") is True:
            report["playlist"] = playlist
        if media:
            canonical = safe_url(media.get("resolvedUrl") or media.get("webpageUrl") or media.get("sourceUrl")) or log_canonical
            report.update(
                canonicalUrl=canonical,
                canonicalUrlTruncated=canonical_url_truncated(canonical),
                normalizedUrl=safe_url(media.get("sourceUrl") or report["normalizedUrl"]),
                extractionProvider=media.get("extractor") or log_provider,
                mediaType=media.get("kind"),
                extractedDurationSeconds=media.get("durationSeconds"),
                mediaItemTypes=[item.get("kind") for item in media.get("items") or [] if isinstance(item, dict)],
                availableQualities=format_rows(media),
                title=media.get("title"),
                itemCount=media.get("itemCount"),
            )
        job_status = current.get("status") or progress.get("status")
        qualities = report["availableQualities"]
        if job_status == "ready" and media and media.get("isPlaylist") is True and playlist is None:
            report.update(
                extractionResult="harness_error",
                failureReason="Ready playlist metadata failed independent bounds/count/entry validation.",
                failureCategory="harness:INVALID_PLAYLIST",
                harnessError=True,
            )
            return report
        if job_status == "ready" and playlist is not None:
            report.update(
                extractionResult="playlist_metadata",
                downloadResult="not_applicable",
                failureReason=None,
                failureCategory=None,
            )
            return report
        if job_status == "ready" and media and qualities:
            report["extractionResult"] = "success"
        elif job_status == "ready":
            error = {"code": "NO_USABLE_FORMATS", "message": "Metadata returned without a downloadable format."}
            report.update(
                extractionResult="no_usable_formats",
                failureReason=error["message"],
                failureCategory="extraction:NO_USABLE_FORMATS",
                extractionError=error,
            )
        else:
            error = current.get("error") if isinstance(current.get("error"), dict) else error_body(full)
            if row.get("error_code"):
                error = {
                    "code": row.get("error_code"),
                    "message": row.get("error_message"),
                    "detail": safe_detail(row.get("error_detail")),
                }
            report.update(
                extractionResult=str(job_status or "failed"),
                failureReason=f"{error.get('code')}: {error.get('message')}",
                failureCategory=f"extraction:{error.get('code')}",
                extractionError=error,
            )
            report["downloadResult"] = "not_attempted"
            return report

        selected = choose_format(media)
        if not selected or not selected.get("id"):
            report["downloadResult"] = "not_attempted"
            return report
        report["selectedFormat"] = {
            "id": selected.get("id"),
            "label": selected.get("label"),
            "kind": selected.get("kind"),
            "itemIndex": selected.get("itemIndex"),
        }
        status, download = client.json(
            "POST", f"/api/v1/jobs/{job_id}/download", {"formatId": str(selected["id"])}, token=token, timeout=45,
        )
        if status != 202:
            error = error_body(download)
            report.update(
                downloadResult="rejected",
                failureReason=f"Download HTTP {status} {error.get('code')}: {error.get('message')}",
                failureCategory=f"download:{error.get('code')}",
                downloadError=error,
            )
            return report
        report["downloadResult"] = "running"
        progress = wait_for_job(client, job_id, token, {"completed", "failed", "cancelled", "expired"}, download_timeout)
        if progress.get("waitError"):
            report.update(
                downloadResult="harness_timeout",
                failureReason=str(progress["waitError"]),
                failureCategory="harness:WAIT_TIMEOUT",
                downloadError={"code": "HARNESS_WAIT_TIMEOUT", "message": str(progress["waitError"])},
                harnessError=True,
            )
            return report
        status, full = client.json("GET", f"/api/v1/jobs/{job_id}", token=token, timeout=30)
        current = (full.get("job") or {}) if isinstance(full, dict) else {}
        row = database_row(database, job_id)
        report["downloadAttempts"] = row.get("download_attempts")
        job_status = current.get("status") or progress.get("status")
        if job_status != "completed":
            error = current.get("error") if isinstance(current.get("error"), dict) else error_body(full)
            if row.get("error_code"):
                error = {
                    "code": row.get("error_code"),
                    "message": row.get("error_message"),
                    "detail": safe_detail(row.get("error_detail")),
                }
            report.update(
                downloadResult=str(job_status or "failed"),
                failureReason=f"Download {error.get('code')}: {error.get('message')}",
                failureCategory=f"download:{error.get('code')}",
                downloadError=error,
            )
            return report
        report["downloadResult"] = "completed_unverified"
        verification = verify_download(client, job_id, token, full, database, storage_root, ffprobe)
        report["download"] = verification
        report["downloadResult"] = verification["result"]
        report["actualFileType"] = verification.get("actualFileType")
        report["byteSize"] = verification.get("byteSize")
        report["durationSeconds"] = verification.get("durationSeconds")
        if verification["result"] != "success":
            report["failureReason"] = verification.get("failureReason")
            report["failureCategory"] = "verification:FAILED_CHECK"
        else:
            report["failureReason"] = None
            report["failureCategory"] = None
        return report
    except Exception as exc:  # noqa: BLE001 - a case must not erase earlier results
        report["extractionResult"] = report["extractionResult"] if report["extractionResult"] != "not_run" else "harness_error"
        report["downloadResult"] = "harness_error" if report["downloadResult"] == "running" else report["downloadResult"]
        report["failureReason"] = f"Harness {type(exc).__name__}: {safe_detail(exc, 800)}"
        report["failureCategory"] = "harness:EXCEPTION"
        report["harnessError"] = True
        return report
    finally:
        report["durationMs"] = int((time.monotonic() - started) * 1000)
        # Ready jobs count as active. If no download reached a terminal state,
        # cancel through the real API so later cases are not blocked by our own
        # abandoned metadata jobs. Never alter provider results to do this.
        if (
            job_id
            and token
            and (report.get("metadataReceived") or report.get("harnessError"))
            and report.get("downloadResult") in ("not_attempted", "not_applicable", "rejected", "harness_error", "harness_timeout")
        ):
            try:
                _, full = client.json("GET", f"/api/v1/jobs/{job_id}", token=token, timeout=30)
                current_status = (full.get("job") or {}).get("status") if isinstance(full, dict) else None
                if current_status in ("queued", "extracting", "ready", "downloading", "processing"):
                    client.json("DELETE", f"/api/v1/jobs/{job_id}", token=token, timeout=30)
                    report["cleanup"] = f"cancelled {current_status} job through API"
                else:
                    report["cleanup"] = f"no active job to cancel (status={current_status})"
            except Exception as exc:  # noqa: BLE001
                report["cleanup"] = f"failed: {type(exc).__name__}"


def summarize(cases: list[dict[str, Any]]) -> dict[str, Any]:
    download_eligible = [case for case in cases if case.get("extractionResult") == "success"]
    playlist_metadata = [case for case in cases if case.get("extractionResult") == "playlist_metadata"]
    extraction_successes = download_eligible + playlist_metadata
    download_successes = [case for case in cases if case.get("downloadResult") == "success"]
    extraction_failures = [
        case for case in cases if case.get("extractionResult") not in ("success", "playlist_metadata")
    ]
    categories: dict[str, Counter[str]] = {"extraction": Counter(), "download": Counter(), "verification": Counter(), "harness": Counter()}
    for case in cases:
        category = str(case.get("failureCategory") or "")
        stage, _, code = category.partition(":")
        if stage in categories:
            categories[stage][code or "UNSPECIFIED"] += 1
    unsupported_codes = {"UNSUPPORTED_PLATFORM", "UNSUPPORTED_CONTENT", "UNSUPPORTED_MEDIA_TYPE", "NO_USABLE_FORMATS"}
    unsupported = []
    restrictions = []
    for case in cases:
        error = case.get("extractionError") or case.get("downloadError") or {}
        code = str(error.get("code") or "")
        if code in unsupported_codes:
            unsupported.append({"caseId": case["caseId"], "code": code, "reason": case.get("failureReason")})
        if code in {
            "LOGIN_REQUIRED", "RATE_LIMITED", "CONTENT_UNAVAILABLE", "FACEBOOK_MEDIA_NOT_FOUND",
            "FACEBOOK_LOGIN_REQUIRED", "FACEBOOK_CONTENT_PRIVATE", "FACEBOOK_RATE_LIMITED",
            "MEDIA_NOT_FOUND", "GEO_BLOCKED", "AGE_RESTRICTED", "PRIVATE_CONTENT",
        }:
            restrictions.append({"caseId": case["caseId"], "code": code, "observed": case.get("failureReason")})
    return {
        "cases": len(cases),
        "successfulExtractions": len(extraction_successes),
        "downloadEligibleExtractions": len(download_eligible),
        "playlistMetadata": len(playlist_metadata),
        "successfulDownloads": len(download_successes),
        "completedButUnverifiedDownloads": sum(
            case.get("downloadResult") in ("completed_unverified", "failed_verification") for case in cases
        ),
        "failedExtractions": len(extraction_failures),
        "failedDownloadsAmongSuccessfulExtractions": len(download_eligible) - len(download_successes),
        "failureCategories": {stage: dict(counts) for stage, counts in categories.items()},
        "unsupportedMediaTypes": sum(row["code"] == "UNSUPPORTED_MEDIA_TYPE" for row in unsupported),
        "unsupportedPlatforms": sum(row["code"] == "UNSUPPORTED_PLATFORM" for row in unsupported),
        "unsupportedContentCases": sum(row["code"] in ("UNSUPPORTED_CONTENT", "NO_USABLE_FORMATS") for row in unsupported),
        "unsupportedCases": unsupported,
        "knownRestrictionCases": len(restrictions),
        "knownRestrictions": restrictions,
        "harnessErrors": sum(bool(case.get("harnessError")) for case in cases),
        "reproducibleFailures": None,
        "reproducibilityStatus": "Not inferred within one run; compare independent repeat reports.",
    }


def compact_case(case: dict[str, Any]) -> dict[str, Any]:
    """Keep acceptance evidence while fitting GitHub's per-step annotation quota.

    The full report remains in the uploaded artifact. This compact form drops
    duplicated format ladders and API/probe metadata but retains the selected
    media, independent byte/hash checks, probe results, and technical errors.
    """
    keys = (
        "caseId", "inputUrl", "expectedPlatform", "detectedPlatform", "canonicalUrl",
        "canonicalUrlTruncated", "normalizedUrl", "extractionProvider", "extractionResult",
        "metadataReceived", "mediaType", "extractedDurationSeconds", "mediaItemTypes", "playlist",
        "downloadResult", "actualFileType", "byteSize", "durationSeconds", "failureReason",
        "failureCategory", "jobId", "attempts", "title", "itemCount", "selectedFormat",
        "downloadAttempts", "durationMs", "extractionError", "downloadError", "harnessError",
        "cleanup",
    )
    compact = {key: case.get(key) for key in keys if key in case}
    if "title" in compact:
        compact["title"] = safe_detail(compact["title"], 240)
    download = case.get("download")
    if isinstance(download, dict):
        stored = download.get("stored") if isinstance(download.get("stored"), dict) else {}
        endpoint = download.get("endpoint") if isinstance(download.get("endpoint"), dict) else {}
        api_file = download.get("apiFile") if isinstance(download.get("apiFile"), dict) else {}
        compact["download"] = {
            "result": download.get("result"),
            "checks": download.get("checks"),
            "failureReason": download.get("failureReason"),
            "stored": {
                key: stored.get(key)
                for key in ("byteSize", "sha256", "magicType", "isHtml", "ffprobe")
                if key in stored
            },
            "endpoint": {
                key: endpoint.get(key)
                for key in (
                    "httpStatus", "byteSize", "sha256", "contentType",
                    "contentDispositionPresent", "magicType", "isHtml", "ffprobe",
                )
                if key in endpoint
            },
            "declaredMimeType": download.get("declaredMimeType"),
            "apiFile": {
                key: api_file.get(key) for key in ("name", "sizeBytes", "mimeType") if key in api_file
            },
        }
    else:
        compact["download"] = None
    return compact


def compact_acceptance_report(cases: list[dict[str, Any]], totals: dict[str, Any]) -> dict[str, Any]:
    """Build one chunkable report instead of one or more annotations per case."""
    total_keys = (
        "cases", "successfulExtractions", "downloadEligibleExtractions", "playlistMetadata", "successfulDownloads",
        "completedButUnverifiedDownloads", "failedExtractions",
        "failedDownloadsAmongSuccessfulExtractions", "failureCategories", "harnessErrors",
    )
    return {
        "schemaVersion": 1,
        "evidenceScope": "Compact annotation evidence; full case JSON is in the workflow artifact",
        "totals": {key: totals.get(key) for key in total_keys},
        "cases": [compact_case(case) for case in cases],
    }


def acceptance_annotation_lines(level: str, payload: dict[str, Any]) -> list[str]:
    """Keep evidence transport within quota without changing test outcomes."""
    title = "Live matrix acceptance report"
    lines = annotation_lines(level, title, payload, chunk_size=3500)
    if len(lines) <= 10:
        return lines

    case_keys = ("caseId", "detectedPlatform", "extractionResult", "downloadResult", "failureCategory", "byteSize")
    totals = payload.get("totals", {})
    fallback = {
        "schemaVersion": 1,
        "annotationBudgetTruncated": True,
        "fullEvidenceArtifact": "real-media-matrix-report",
        "totals": {key: value for key, value in totals.items() if type(value) is int},
    }
    cases = [{key: case[key] for key in case_keys if key in case} for case in payload.get("cases", [])]
    lines = annotation_lines(level, title, {**fallback, "cases": cases}, chunk_size=3500)
    return lines if len(lines) <= 10 else annotation_lines(level, title, fallback, chunk_size=3500)


def workflow_annotation(level: str, title: str, encoded: str) -> str:
    encoded = encoded.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    safe_title = (
        title.replace("%", "%25")
        .replace("\r", "%0D")
        .replace("\n", "%0A")
        .replace(":", "%3A")
        .replace(",", "%2C")
    )
    return f"::{level} title={safe_title}::{encoded}"


def annotation(level: str, title: str, payload: object) -> str:
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return workflow_annotation(level, title, encoded)


def annotation_lines(level: str, title: str, payload: object, chunk_size: int = 3000) -> list[str]:
    """Return ordered JSON chunks within a complete workflow-command byte budget.

    The budget includes the command prefix and the escaped, numbered title—not
    just the message. The default stays below the observed 4096-byte boundary.
    A collector concatenates the decoded messages in title order to recover the
    exact direct-Unicode JSON payload.
    """
    if chunk_size < 256 or chunk_size > 3500:
        raise ValueError("annotation chunk_size must be between 256 and 3500")
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))

    def split(payload_budget: int) -> list[str]:
        if payload_budget < 4:
            raise ValueError("annotation title leaves too little room for a UTF-8 payload chunk")
        chunks: list[str] = []
        current = ""
        current_bytes = 0
        for character in encoded:
            # Workflow data escaping expands these characters to three ASCII bytes.
            character_bytes = 3 if character in ("%", "\r", "\n") else len(character.encode("utf-8"))
            if current and current_bytes + character_bytes > payload_budget:
                chunks.append(current)
                current = ""
                current_bytes = 0
            current += character
            current_bytes += character_bytes
        if current or not chunks:
            chunks.append(current)
        return chunks

    # Reserve enough digits for both the chunk index and total. Increasing the
    # reserve can only reduce the payload budget, so this reaches a fixed point.
    digits = 1
    while True:
        placeholder = "9" * digits
        overhead = len(
            workflow_annotation(level, f"{title} [{placeholder}/{placeholder}]", "").encode("utf-8")
        )
        chunks = split(chunk_size - overhead)
        required_digits = len(str(len(chunks)))
        if required_digits <= digits:
            break
        digits = required_digits

    lines = [
        workflow_annotation(level, f"{title} [{index}/{len(chunks)}]", chunk)
        for index, chunk in enumerate(chunks, start=1)
    ]
    if any(len(line.encode("utf-8")) > chunk_size for line in lines):  # pragma: no cover - defensive
        raise ValueError("annotation chunk exceeded its complete workflow-command budget")
    return lines


def write_summary(path: Path, report: dict[str, Any]) -> None:
    totals = report["totals"]
    lines = [
        "### Real public-media matrix",
        "",
        "Workflow completion is not media success. Counts below come from real API jobs and independent file inspection.",
        "",
        f"Cases: **{totals['cases']}** · successful extractions: **{totals['successfulExtractions']}** · "
        f"verified downloads: **{totals['successfulDownloads']}** · failed extractions: **{totals['failedExtractions']}**",
        "",
        "| Case | Detected platform | Extraction | Media type | Download | Bytes | Actual type | Failure |",
        "| --- | --- | --- | --- | --- | ---: | --- | --- |",
    ]
    for case in report["cases"]:
        actual = case.get("actualFileType") or {}
        actual_text = actual.get("container") or actual.get("magic") or "—" if isinstance(actual, dict) else "—"
        values = [
            case["caseId"], case.get("detectedPlatform") or "—", case.get("extractionResult"),
            case.get("mediaType") or "—", case.get("downloadResult"), case.get("byteSize") or "—",
            actual_text, case.get("failureReason") or "—",
        ]
        lines.append("| " + " | ".join(str(value).replace("|", "/").replace("\n", " ")[:240] for value in values) + " |")
    lines.extend(["", "```json", json.dumps(totals, indent=2, ensure_ascii=True), "```"])
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.environ.get("MEDIALIFT_BASE_URL", "http://127.0.0.1:3000"))
    parser.add_argument("--database", type=Path, default=os.environ.get("SQLITE_DATABASE_PATH") or None)
    parser.add_argument("--storage-root", type=Path, default=os.environ.get("MEDIA_STORAGE_DIR") or None)
    parser.add_argument("--ffprobe", default=os.environ.get("MEDIA_FFPROBE_PATH") or shutil.which("ffprobe") or "")
    parser.add_argument("--cases", type=Path, help="JSON array overriding DEFAULT_CASES; each needs id, url, expectedPlatform")
    parser.add_argument("--output", type=Path, default=Path("live-matrix.json"))
    parser.add_argument("--summary-out", type=Path, default=Path("live-matrix-summary.md"))
    parser.add_argument("--extract-timeout", type=float, default=240)
    parser.add_argument("--download-timeout", type=float, default=600)
    parser.add_argument("--annotations", action="store_true", help="Emit bounded, ordered Checks API annotation chunks")
    parser.add_argument("--require-success", action="store_true")
    args = parser.parse_args()

    if os.environ.get("CONFIRM_PUBLIC", "").lower() != "true":
        parser.error("Set CONFIRM_PUBLIC=true to authorize signed-out public URL testing")
    if os.environ.get("CONFIRM_DOWNLOAD", "").lower() != "true":
        parser.error("Set CONFIRM_DOWNLOAD=true to authorize real public-media downloads")
    if not args.database or not args.storage_root or not args.ffprobe:
        parser.error("--database, --storage-root and --ffprobe are required for independent artifact verification")
    if not Path(args.ffprobe).is_file():
        parser.error(f"ffprobe is not executable at {args.ffprobe}")

    cases = DEFAULT_CASES
    if args.cases:
        loaded = json.loads(args.cases.read_text(encoding="utf-8"))
        if not isinstance(loaded, list) or not loaded:
            parser.error("--cases must contain a nonempty JSON array")
        cases = loaded
    ids = [case.get("id") for case in cases]
    if any(not isinstance(case.get("id"), str) or not isinstance(case.get("url"), str) for case in cases) or len(set(ids)) != len(ids):
        parser.error("Every case needs a unique string id and a string url")

    report: dict[str, Any] = {
        "schemaVersion": 1,
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "baseUrl": args.base_url,
        "mode": "real signed-out public HTTP API extraction and download",
        "successDefinition": "API completed + stored/endpoint SHA-256 match + nonempty non-HTML + independent ffprobe on both",
        "cases": [],
    }
    client = Client(args.base_url)
    status, health = client.json("GET", "/api/health", timeout=30)
    report["health"] = {"httpStatus": status, "ok": bool(isinstance(health, dict) and health.get("ok"))}
    if status != 200 or not report["health"]["ok"]:
        print(f"Deployment is not healthy: HTTP {status} {safe_detail(health, 500)}", file=sys.stderr)
        return 2

    for case in cases:
        print(f"[live] {case['id']}: extracting {case['url']}", flush=True)
        result = run_case(case, client, args.database, args.storage_root, args.ffprobe, args.extract_timeout, args.download_timeout)
        report["cases"].append(result)
        print(
            f"[live] {case['id']}: extraction={result['extractionResult']} download={result['downloadResult']} "
            f"failure={result.get('failureReason') or 'none'}",
            flush=True,
        )
        # Persist after every case so a later timeout cannot erase earlier evidence.
        report["totals"] = summarize(report["cases"])
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    report["totals"] = summarize(report["cases"])
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_summary(args.summary_out, report)
    if args.annotations:
        payload = compact_acceptance_report(report["cases"], report["totals"])
        level = (
            "error"
            if report["totals"]["harnessErrors"]
            or report["totals"]["successfulDownloads"] != len(report["cases"])
            else "notice"
        )
        lines = acceptance_annotation_lines(level, payload)
        for line in lines:
            print(line, flush=True)
    print(json.dumps(report["totals"], indent=2), flush=True)
    fully_passed = report["totals"]["successfulDownloads"] == len(cases) and not report["totals"]["harnessErrors"]
    if report["totals"]["harnessErrors"]:
        return 2
    return 0 if fully_passed or not args.require_success else 1


if __name__ == "__main__":
    sys.exit(main())
