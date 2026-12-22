"""Public-page Open Graph fallback extractor.

Some platforms do not publish a maintained yt-dlp extractor for *image* posts
(Facebook photo posts, LinkedIn image/article posts). yt-dlp is still used first
for every URL; this module is only consulted when yt-dlp reports that it found no
downloadable media.

What it does — and does not do:

* Fetches the public page HTML as a signed-out visitor would: no cookies, no
  credentials, no login, no attempts to defeat an access wall.
* Re-validates the URL and every redirect with the same SSRF guard used for
  user input (scheme, host, DNS → public address only).
* Reads standard metadata the page publishes for link previews: Open Graph
  (`og:image`, `og:video`, `og:title`, `og:description`), Twitter cards,
  `<link rel="image_src">` and schema.org JSON-LD images.
* Detects sign-in walls and reports them honestly (`LOGIN_REQUIRED`) instead of
  pretending the content is downloadable.

Media URLs found this way are downloaded directly with a bounded, streaming
fetch (size cap, timeout, redirect re-validation, HTML/JSON payload rejection).
"""
from __future__ import annotations

import http.client
import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urljoin, urlsplit

from .config import Settings
from .errors import ErrorCode, MediaError
from .ffmpeg import looks_like_error_document
from .urlguard import check_url

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
MAX_REDIRECTS = 5
# LinkedIn feed/update variants measured 3.71 MB in hosted signed-out probes.
# Allow normal public-HTML variation without removing the firm memory bound.
MAX_PAGE_BYTES = 8 * 1024 * 1024
MAX_MEDIA_BYTES_CAP = 512 * 1024 * 1024  # absolute ceiling for direct downloads
CHUNK = 256 * 1024

IMAGE_EXTS = ("jpg", "jpeg", "png", "webp", "avif", "gif")
VIDEO_EXTS = ("mp4", "webm", "mov", "m4v")
MIME_EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/gif": "gif",
    "image/heic": "heic",
    "image/bmp": "bmp",
    "image/tiff": "tiff",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/x-matroska": "mkv",
    "video/x-flv": "flv",
    "video/3gpp": "3gp",
    "video/mp2t": "ts",
    "video/x-msvideo": "avi",
    "video/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/flac": "flac",
    "audio/wav": "wav",
    "audio/aac": "aac",
}

ProgressCallback = Callable[[dict[str, Any]], None]


class PageFetchError(Exception):
    """A public page could not be fetched (status, network, size)."""

    def __init__(self, message: str, *, status: int | None = None):
        super().__init__(message)
        self.status = status


@dataclass
class PageMetadata:
    title: str | None = None
    description: str | None = None
    site_name: str | None = None
    canonical: str | None = None
    images: list[dict[str, Any]] = field(default_factory=list)
    videos: list[dict[str, Any]] = field(default_factory=list)
    page_title: str | None = None

    @property
    def usable(self) -> bool:
        return bool(self.images or self.videos)


# --------------------------------------------------------------------------- fetch


def _open(url: str, timeout: float) -> tuple[http.client.HTTPConnection, int, Any]:
    parts = urlsplit(url)
    connection_cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
    connection = connection_cls(parts.hostname or "", parts.port, timeout=timeout)
    target = parts.path or "/"
    if parts.query:
        target = f"{target}?{parts.query}"
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "identity",
    }
    connection.request("GET", target, headers=headers)
    response = connection.getresponse()
    return connection, response.status, response


def _check_page_url(url: str, is_allowed_host: Callable[[str], bool] | None) -> str:
    """Apply the host allowlist before DNS, then validate the public address."""
    checked = check_url(url, resolve_dns=False)
    if is_allowed_host is not None and not is_allowed_host(checked.host):
        raise MediaError(ErrorCode.BLOCKED_HOST, detail=f"public-page host not allowlisted: {checked.host}")
    return check_url(checked.url).url


def fetch_public_page(
    url: str,
    *,
    timeout: float = 20.0,
    max_bytes: int = MAX_PAGE_BYTES,
    is_allowed_host: Callable[[str], bool] | None = None,
) -> tuple[str, str]:
    """Fetch a public HTML page. Returns (final_url, html_text).

    Every hop is re-validated; the response is size-capped and decoded with the
    declared charset (defaulting to UTF-8 with replacement). Production adapters
    supply their platform allowlist, which is checked before every DNS lookup.
    """
    current = _check_page_url(url, is_allowed_host)
    for _ in range(MAX_REDIRECTS + 1):
        try:
            connection, status, response = _open(current, timeout)
        except (OSError, http.client.HTTPException) as exc:
            raise PageFetchError(f"network error: {exc}") from exc
        try:
            location = response.getheader("location")
            if status in (301, 302, 303, 307, 308) and location:
                current = _check_page_url(urljoin(current, location), is_allowed_host)
                continue
            if status >= 400:
                raise PageFetchError(f"HTTP {status}", status=status)
            charset = "utf-8"
            content_type = response.getheader("content-type") or ""
            match = re.search(r"charset=([\w-]+)", content_type, re.I)
            if match:
                charset = match.group(1)
            raw = response.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise PageFetchError(f"public page exceeded {max_bytes} bytes")
            try:
                html = raw.decode(charset, "replace")
            except LookupError:
                html = raw.decode("utf-8", "replace")
            return current, html
        finally:
            connection.close()
    raise PageFetchError("too many redirects")


# --------------------------------------------------------------------------- parse


class _MetadataParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: list[tuple[str, str, str]] = []  # (kind, key, content)
        self.title = ""
        self._in_title = False
        self.json_ld: list[str] = []
        self._in_ld = False
        self._ld_buffer: list[str] = []
        self.links: list[tuple[str, str]] = []  # (rel, href)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {key.lower(): (value or "") for key, value in attrs}
        if tag == "meta":
            key = values.get("property") or values.get("name") or values.get("itemprop") or ""
            content = values.get("content") or ""
            if key and content:
                self.meta.append((tag, key.lower(), content))
        elif tag == "title":
            self._in_title = True
        elif tag == "link":
            rel = (values.get("rel") or "").lower()
            href = values.get("href") or ""
            if rel and href:
                self.links.append((rel, href))
        elif tag == "script":
            if (values.get("type") or "").lower() == "application/ld+json":
                self._in_ld = True
                self._ld_buffer = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        elif tag == "script" and self._in_ld:
            self._in_ld = False
            self.json_ld.append("".join(self._ld_buffer))

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        if self._in_ld:
            self._ld_buffer.append(data)


def _absolute(url: str | None, base: str) -> str | None:
    if not url:
        return None
    candidate = url.strip()
    if not candidate or candidate.startswith(("data:", "javascript:", "blob:")):
        return None
    absolute = urljoin(base, candidate)
    try:
        parts = urlsplit(absolute)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return absolute


def _path_ext(url: str) -> str | None:
    path = urlsplit(url).path.lower()
    for ext in (*IMAGE_EXTS, *VIDEO_EXTS, "mkv", "flv", "3gp", "ts", "avi", "ogg", "m4a", "mp3", "wav", "flac", "aac"):
        if path.endswith(f".{ext}"):
            return "jpg" if ext == "jpeg" else ext
    return None


def _normalized_mime(value: Any) -> str:
    return str(value or "").split(";", 1)[0].strip().lower()


def _guess_ext(url: str, default: str, mime_type: Any = None) -> str:
    declared = MIME_EXTENSIONS.get(_normalized_mime(mime_type))
    return declared or _path_ext(url) or default


def _ext_is_guess(url: str, mime_type: Any = None) -> bool:
    return _path_ext(url) is None and _normalized_mime(mime_type) not in MIME_EXTENSIONS


def _dedupe(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: set[str] = set()
    result = []
    for item in items:
        url = item.get("url")
        if not url or url in seen:
            continue
        seen.add(url)
        result.append(item)
    return result


def parse_page_metadata(html: str, base_url: str) -> PageMetadata:
    """Extract link-preview metadata a public page publishes."""
    parser = _MetadataParser()
    try:
        parser.feed(html)
    except Exception:  # noqa: BLE001 - malformed HTML must not crash extraction
        pass
    meta = parser.meta

    def first(*keys: str) -> str | None:
        for _, key, content in meta:
            if key in keys and content.strip():
                return content.strip()
        return None

    def all_of(*keys: str) -> list[str]:
        return [content.strip() for _, key, content in meta if key in keys and content.strip()]

    images: list[dict[str, Any]] = []
    videos: list[dict[str, Any]] = []
    current_image: dict[str, Any] | None = None
    current_video: dict[str, Any] | None = None

    def append_media(collection: list[dict[str, Any]], url: str, default_ext: str) -> dict[str, Any] | None:
        absolute = _absolute(url, base_url)
        if not absolute:
            return None
        item = {
            "url": absolute,
            "ext": _guess_ext(absolute, default_ext),
            "extIsGuess": _ext_is_guess(absolute),
            "width": None,
            "height": None,
            "mimeType": None,
        }
        collection.append(item)
        return item

    def update_type(item: dict[str, Any] | None, value: str, default_ext: str) -> None:
        if item is None:
            return
        item["mimeType"] = value
        item["ext"] = _guess_ext(item["url"], default_ext, value)
        item["extIsGuess"] = _ext_is_guess(item["url"], value)

    # Open Graph structured properties belong to the preceding root URL. Do not
    # apply the first image/video dimensions or type to every later item.
    for _, key, content in meta:
        value = content.strip()
        if key in ("og:image", "twitter:image", "twitter:image:src", "image"):
            current_image = append_media(images, value, "jpg")
        elif key in ("og:image:url", "og:image:secure_url"):
            absolute = _absolute(value, base_url)
            if absolute and (current_image is None or current_image.get("url") != absolute):
                current_image = append_media(images, value, "jpg")
        elif key in ("og:image:width", "twitter:image:width") and current_image is not None:
            current_image["width"] = _int(value)
        elif key in ("og:image:height", "twitter:image:height") and current_image is not None:
            current_image["height"] = _int(value)
        elif key in ("og:image:type", "twitter:image:type"):
            update_type(current_image, value, "jpg")
        elif key in ("og:video", "twitter:player:stream"):
            current_video = append_media(videos, value, "mp4")
        elif key in ("og:video:url", "og:video:secure_url"):
            absolute = _absolute(value, base_url)
            if absolute and (current_video is None or current_video.get("url") != absolute):
                current_video = append_media(videos, value, "mp4")
        elif key == "og:video:width" and current_video is not None:
            current_video["width"] = _int(value)
        elif key == "og:video:height" and current_video is not None:
            current_video["height"] = _int(value)
        elif key == "og:video:type":
            update_type(current_video, value, "mp4")

    for rel, href in parser.links:
        if rel == "image_src":
            append_media(images, href, "jpg")

    # schema.org VideoObject / ImageObject blocks carry direct content URLs.
    for block in parser.json_ld:
        for node in _json_ld_nodes(block):
            content_url = node.get("contentUrl") or node.get("thumbnailUrl")
            absolute = _absolute(content_url if isinstance(content_url, str) else None, base_url)
            if not absolute:
                continue
            is_video = str(node.get("@type", "")).lower() in ("videoobject", "video")
            target = videos if is_video else images
            mime_type = node.get("encodingFormat") or node.get("mimeType")
            default_ext = "mp4" if is_video else "jpg"
            target.append(
                {
                    "url": absolute,
                    "ext": _guess_ext(absolute, default_ext, mime_type),
                    "extIsGuess": _ext_is_guess(absolute, mime_type),
                    "width": _int(node.get("width")),
                    "height": _int(node.get("height")),
                    "mimeType": mime_type,
                }
            )

    title = first("og:title", "twitter:title", "title") or (parser.title.strip() or None)
    return PageMetadata(
        title=title,
        description=first("og:description", "twitter:description", "description"),
        site_name=first("og:site_name"),
        canonical=_absolute(first("og:url"), base_url),
        images=_dedupe(images)[:8],
        videos=_dedupe(videos)[:4],
        page_title=(parser.title.strip() or None),
    )


def _int(value: Any) -> int | None:
    try:
        number = int(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if number > 0 else None


def _json_ld_nodes(block: str) -> list[dict[str, Any]]:
    try:
        parsed = json.loads(block.strip())
    except (json.JSONDecodeError, ValueError):
        return []
    nodes: list[dict[str, Any]] = []
    stack = [parsed]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            nodes.append(item)
            for value in item.values():
                if isinstance(value, (dict, list)):
                    stack.append(value)
        elif isinstance(item, list):
            stack.extend(item)
    return nodes


# --------------------------------------------------------------------------- walls


_LOGIN_URL_MARKERS = ("/login", "/authwall", "/checkpoint", "/signup", "/sign-up")
_LOGIN_TITLE_MARKERS = (
    "log in or sign up",
    "log into facebook",
    "facebook – log in",
    "sign up | linkedin",
    "linkedin login",
    "sign in | linkedin",
)


def looks_like_login_wall(html: str, final_url: str, platform: str) -> bool:
    """True when the platform served a sign-in page instead of the content."""
    lowered_url = final_url.lower()
    if any(marker in lowered_url for marker in _LOGIN_URL_MARKERS):
        return True
    metadata = parse_page_metadata(html, final_url)
    titles = [t.lower() for t in (metadata.title, metadata.page_title) if t]
    if any(marker in title for title in titles for marker in _LOGIN_TITLE_MARKERS):
        return True
    if platform == "instagram" and any(
        title.strip()
        in {
            "login • instagram",
            "log in • instagram",
            "login | instagram",
            "log in | instagram",
            "sign in | instagram",
        }
        for title in titles
    ):
        return True
    head = html[:4000].lower()
    if platform == "facebook" and ('id="loginform"' in head or "name=\"login_form\"" in head):
        return True
    if platform == "linkedin" and ("authwall" in head or "session_redirect" in head):
        return True
    return False


# --------------------------------------------------------------------------- info dict


def _is_linkedin_static_preview_asset(url: str) -> bool:
    """Generic LinkedIn UI assets are not media published by the post author."""
    parts = urlsplit(url)
    return parts.hostname == "static.licdn.com" and parts.path.startswith("/aero-v1/sc/h/")


def build_info(html: str, final_url: str, *, platform: str, source_url: str) -> dict[str, Any]:
    """Convert page metadata into the yt-dlp-shaped info dict used downstream."""
    metadata = parse_page_metadata(html, final_url)
    images = [
        image for image in metadata.images
        if platform != "linkedin" or not _is_linkedin_static_preview_asset(image["url"])
    ]
    formats: list[dict[str, Any]] = []
    for index, image in enumerate(images):
        formats.append(
            {
                "format_id": f"og-{index}",
                "url": image["url"],
                "ext": image["ext"],
                "extIsGuess": image.get("extIsGuess", False),
                "mime_type": image.get("mimeType"),
                "width": image.get("width"),
                "height": image.get("height"),
                "vcodec": None,
                "acodec": None,
                "filesize": None,
                "protocol": "https",
            }
        )
    offset = len(formats)
    for index, video in enumerate(metadata.videos):
        formats.append(
            {
                "format_id": f"og-{offset + index}",
                "url": video["url"],
                "ext": video["ext"],
                "extIsGuess": video.get("extIsGuess", False),
                "mime_type": video.get("mimeType"),
                "width": video.get("width"),
                "height": video.get("height"),
                "vcodec": "unknown",
                "acodec": None,
                "filesize": None,
                "protocol": "https",
            }
        )

    title = metadata.title
    if title:
        # Article/post titles on social platforms are often "Headline | Author".
        cleaned = title.split(" | ")[0].strip() if title.count(" | ") >= 1 else title
        title = cleaned or title
    return {
        "_type": "video",
        "_source": "opengraph",
        "id": urlsplit(final_url).path.strip("/") or "page",
        "title": title or final_url,
        "description": metadata.description,
        "uploader": metadata.site_name,
        "webpage_url": metadata.canonical or final_url,
        "thumbnail": images[0]["url"] if images else None,
        "formats": formats,
        "extractor_key": "OpenGraph",
        "extractor": platform,
    }


# --------------------------------------------------------------------------- direct download


def _direct_status_error(status: int, url: str) -> MediaError:
    """Preserve refusal/retry semantics without exposing signed media URLs."""
    host = urlsplit(url).hostname or "media host"
    detail = f"direct download HTTP {status} for host {host}"
    if status == 401:
        return MediaError(ErrorCode.LOGIN_REQUIRED, detail=detail)
    if status == 403:
        return MediaError(
            ErrorCode.CONTENT_UNAVAILABLE,
            message="The platform refused signed-out access to this media file.",
            detail=detail + "; no access-control bypass attempted",
        )
    if status in (404, 410):
        return MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail=detail)
    if status == 429:
        return MediaError(ErrorCode.RATE_LIMITED, detail=detail, retryable=True)
    if status >= 500:
        return MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail=detail, retryable=True)
    return MediaError(
        ErrorCode.EXTRACTOR_FAILURE,
        message="The platform refused to serve this media file.",
        detail=detail,
    )


def download_direct(
    url: str,
    job_dir: Path,
    *,
    stem: str,
    expected_ext: str,
    settings: Settings,
    progress: ProgressCallback,
) -> Path:
    """Download a single media URL found in page metadata.

    Streaming, size-capped, redirect-revalidated, and the payload is rejected if
    it looks like an HTML/JSON error document.
    """
    checked = check_url(url)
    current = checked.url
    max_bytes = min(settings.max_filesize_bytes, MAX_MEDIA_BYTES_CAP)
    dest = job_dir / f"{stem}.{expected_ext}"
    temp = dest.with_suffix(dest.suffix + ".part")
    written = 0

    for _ in range(MAX_REDIRECTS + 1):
        try:
            connection, status, response = _open(current, timeout=30.0)
        except (OSError, http.client.HTTPException) as exc:
            raise MediaError(
                ErrorCode.SERVICE_UNAVAILABLE,
                message="The media host could not be reached. Try again shortly.",
                detail=f"direct download network error for host {urlsplit(current).hostname}",
                retryable=True,
            ) from exc
        try:
            location = response.getheader("location")
            if status in (301, 302, 303, 307, 308) and location:
                current = check_url(urljoin(current, location)).url
                continue
            if status >= 400:
                raise _direct_status_error(status, current)
            content_type = (response.getheader("content-type") or "").split(";", 1)[0].strip().lower()
            if (
                content_type.startswith("text/")
                or content_type in ("application/json", "application/xml")
                or content_type.endswith("+json")
                or content_type.endswith("+xml")
            ):
                raise MediaError(
                    ErrorCode.EXTRACTOR_FAILURE,
                    message="The platform returned a web page instead of media.",
                    detail=f"direct download declared non-media Content-Type {content_type}",
                    retryable=True,
                )
            total_header = response.getheader("content-length")
            total = _int(total_header)
            if total and total > max_bytes:
                raise MediaError(
                    ErrorCode.FILE_TOO_LARGE,
                    detail=f"announced size {total} exceeds limit {max_bytes}",
                )
            with temp.open("wb") as handle:
                while True:
                    chunk = response.read(CHUNK)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > max_bytes:
                        handle.close()
                        temp.unlink(missing_ok=True)
                        raise MediaError(
                            ErrorCode.FILE_TOO_LARGE,
                            detail=f"download exceeded limit {max_bytes} bytes",
                        )
                    handle.write(chunk)
                    percent = round((written / total) * 100, 1) if total else None
                    progress(
                        {
                            "stage": "downloading",
                            "percent": percent,
                            "downloadedBytes": written,
                            "totalBytes": total,
                            "indeterminate": percent is None,
                            "detail": "Media file",
                        }
                    )
            break
        finally:
            connection.close()
    else:
        raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="too many redirects while fetching media")

    if written == 0 or not temp.is_file():
        temp.unlink(missing_ok=True)
        raise MediaError(ErrorCode.EXTRACTOR_FAILURE, message="The media file was empty.", detail="0 bytes written")
    if looks_like_error_document(temp):
        temp.unlink(missing_ok=True)
        raise MediaError(
            ErrorCode.EXTRACTOR_FAILURE,
            message="The platform returned a web page instead of media.",
            detail="direct download payload starts with an HTML/JSON document prefix",
            retryable=True,
        )
    temp.replace(dest)
    return dest
