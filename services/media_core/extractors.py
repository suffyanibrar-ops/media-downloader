"""Platform adapters over the maintained yt-dlp extraction engine.

Design rules
------------
* yt-dlp is the only extraction engine; we never re-implement platform APIs.
* Adapter-specific behaviour is isolated so one platform breaking cannot affect
  another (each adapter maps its own failures to structured errors).
* yt-dlp options come from a controlled allowlist built here. No user input
  reaches option values except the validated URL and server-generated format
  selectors.
* Never: cookies, browser cookie extraction, credentials, plugins, external
  downloaders, exec hooks, user-controlled output templates or paths.
* A produced file is verified (streams + duration) before it can be reported as
  a success. A truncated or stream-less result is an error, never a download.
"""
from __future__ import annotations

import copy
import importlib.util
import logging
import re
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Protocol
from urllib.parse import urlsplit

from .config import Settings
from .diagnostics import sanitize_diagnostic
from .errors import ErrorCode, MediaError, map_extractor_error
from .ffmpeg import (
    _container_hints,
    convert_audio_to_mp3,
    describe,
    duration_is_plausible,
    free_space_bytes,
    looks_like_error_document,
    merge_streams,
    probe_image,
    remux_to_mp4,
)
from .formats import IMAGE_EXTS, build_formats, find_option
from .normalize import normalize_media, safe_https_url, safe_text
from .opengraph import (
    PageFetchError,
    build_info as build_open_graph_info,
    download_direct,
    fetch_public_page,
    looks_like_login_wall,
)
from .owner_copy import OPTION_ID as OWNER_COPY_OPTION, fetch_copy, is_owner_copy
from .platforms import Platform, ValidatedUrl, detect_platform, normalize_url
from .urlguard import resolve_redirects

ProgressCallback = Callable[[dict[str, Any]], None]

log = logging.getLogger("media_core.extractors")

# Guard for the merge fallback: Matroska accepts almost any codec combination
# without re-encoding, so it is the safe container when MP4/WebM copy muxing
# fails for an exotic stream pair.
FALLBACK_CONTAINER = "mkv"


class _CaptureLogger:
    """Collects yt-dlp diagnostics for server logs instead of stderr."""

    def __init__(self) -> None:
        self.messages: list[str] = []
        self.errors: list[str] = []

    def debug(self, msg: str) -> None:
        self._push(msg)

    def info(self, msg: str) -> None:
        self._push(msg)

    def warning(self, msg: str) -> None:
        self._push(msg)

    def error(self, msg: str) -> None:
        self._push(msg)
        self.errors.append(sanitize_diagnostic(msg, 2000))

    def _push(self, msg: str) -> None:
        text = sanitize_diagnostic(msg, 500).strip()
        if not text:
            return
        self.messages.append(text)
        del self.messages[:-40]


def _ytdlp():
    try:
        from yt_dlp import YoutubeDL
        from yt_dlp.utils import DownloadError, ExtractorError, UnsupportedError
    except ImportError as exc:  # pragma: no cover - environment issue
        raise MediaError(
            ErrorCode.EXTRACTOR_UNAVAILABLE,
            detail=f"yt-dlp is not importable: {exc}",
        ) from exc
    return YoutubeDL, (DownloadError, ExtractorError, UnsupportedError)


def _impersonate_target(name: str | None):
    """Return an ``ImpersonateTarget`` only when curl_cffi is installed.

    This is a TLS/browser-fingerprint setting for *public* requests. It never
    supplies credentials, cookies or a session, and it is skipped entirely when
    the optional dependency is missing.

    yt-dlp's Python API requires an ``ImpersonateTarget`` instance: passing the
    CLI-style string (``"chrome"``) raises AssertionError inside YoutubeDL.
    """
    if not name:
        return None
    if importlib.util.find_spec("curl_cffi") is None:
        return None
    try:
        from yt_dlp.networking.impersonate import ImpersonateTarget
    except Exception:  # pragma: no cover - engine API change
        return None
    try:
        target = ImpersonateTarget.from_str(name)
    except ValueError:
        return None
    if not target.client:
        return None
    return target


def ytdlp_base_options(
    settings: Settings,
    logger: _CaptureLogger,
    *,
    impersonate: str | None = None,
    policy: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Allowlisted yt-dlp settings shared by extraction and downloading.

    Adapter policies may override only bounded network retry/timeout keys; no
    provider metadata or user input is accepted here.
    """
    options: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "color": "never",
        "logger": logger,
        "cachedir": False,
        "socket_timeout": settings.socket_timeout_seconds,
        "retries": settings.retries,
        "extractor_retries": settings.extractor_retries,
        "fragment_retries": settings.fragment_retries,
        "consoletitle": False,
        "restrictfilenames": True,
        "windowsfilenames": False,
        # Output names are service-generated; yt-dlp's trim_file_name limits the
        # entire absolute path and can truncate deep job directories.
        "trim_file_name": False,
        "nopart": False,
        "overwrites": True,
        "concurrent_fragment_downloads": 1,
        "ignoreerrors": False,
        "geo_bypass": False,
        "allow_unplayable_formats": False,
    }
    if policy:
        bounds = {
            "socket_timeout": (1, 120),
            "retries": (0, 10),
            "extractor_retries": (0, 5),
            "fragment_retries": (0, 10),
        }
        for key, (minimum, maximum) in bounds.items():
            value = policy.get(key)
            # Bool is an int subclass in Python; never accept it as a number.
            if isinstance(value, int) and not isinstance(value, bool):
                options[key] = min(max(value, minimum), maximum)
    if settings.has_js_runtime and settings.js_runtime:
        options["js_runtimes"] = {settings.js_runtime: {"path": settings.js_runtime_path}}
    if settings.ffmpeg:
        options["ffmpeg_location"] = settings.ffmpeg
    target = _impersonate_target(impersonate)
    if target is not None:
        # An ImpersonateTarget object, never the CLI string (see _impersonate_target).
        options["impersonate"] = target
    return options


def _playlist_options(validated: ValidatedUrl, settings: Settings) -> dict[str, Any]:
    """Playlist handling: single media stays single, lists stay bounded."""
    if validated.platform is Platform.YOUTUBE and validated.kind in ("video", "short"):
        return {"noplaylist": True}
    if validated.platform is Platform.YOUTUBE and validated.kind == "playlist":
        return {"noplaylist": False, "playlistend": settings.max_playlist_items, "extract_flat": True}
    # Instagram carousels and multi-image Pins are represented as playlists by
    # the extractor, so they must stay enabled but bounded.
    return {"noplaylist": False, "playlistend": settings.max_playlist_items}


def _format_by_id(entry: dict[str, Any], format_id: str) -> dict[str, Any] | None:
    for fmt in entry.get("formats") or []:
        if isinstance(fmt, dict) and str(fmt.get("format_id")) == str(format_id):
            return fmt
    return None


def _expected_streams(option: dict[str, Any], entry: dict[str, Any]) -> tuple[bool, bool]:
    """Which streams a correctly produced file must contain for this option."""
    kind = option.get("kind")
    expects_video = kind == "video"
    expects_audio = (
        kind == "audio" or bool(option.get("requiresTranscode")) or bool(option.get("requiresMerge"))
    )
    for token in re.findall(r"[A-Za-z0-9_-]+", str(option.get("selector") or "")):
        fmt = _format_by_id(entry, token)
        if fmt is None:
            continue
        acodec = str(fmt.get("acodec") or "")
        if acodec and acodec != "none":
            expects_audio = True
    return expects_video, expects_audio


def _require_disk_space(job_dir: Path, settings: Settings) -> None:
    """Refuse to start a download that cannot fit in temporary storage."""
    needed = min(settings.max_filesize_bytes, 2 * 1024**3)
    try:
        free = free_space_bytes(job_dir)
    except OSError:  # pragma: no cover - platform specific
        return
    if free < needed:
        raise MediaError(
            ErrorCode.STORAGE_LIMIT,
            detail=f"free space {free} bytes is below the required {needed} bytes",
        )


def _enforce_transfer_size(
    downloaded: Any,
    total: Any,
    settings: Settings,
) -> None:
    """Hard byte ceiling for both announced and actually streamed payloads."""
    limit = settings.max_filesize_bytes
    for label, value in (("announced", total), ("downloaded", downloaded)):
        if isinstance(value, (int, float)) and value > limit:
            raise MediaError(
                ErrorCode.FILE_TOO_LARGE,
                detail=f"{label} size {int(value)} exceeds limit {limit}",
            )


def _verify_output(
    output_info: dict[str, Any],
    *,
    kind: str,
    expects_video: bool,
    expects_audio: bool,
    expected_duration: float | None,
) -> None:
    """Never report a file as ready when it is truncated or missing streams."""
    if output_info.get("verified") is not True:
        raise MediaError(
            ErrorCode.EXTRACTOR_UNAVAILABLE,
            message="Media verification is unavailable or did not succeed.",
            detail="refusing to report an unverified download as successful",
        )

    if kind == "image":
        if not output_info.get("width") or not output_info.get("height"):
            raise MediaError(
                ErrorCode.FFMPEG_FAILURE,
                message="The downloaded image could not be decoded.",
                detail=f"image probe returned no dimensions: {output_info}",
            )
        return

    if expects_video and not output_info.get("hasVideo"):
        raise MediaError(
            ErrorCode.FFMPEG_FAILURE,
            message="The requested format produced a file without a video stream.",
            detail=f"expected video, probe={output_info}",
        )
    if expects_audio and not output_info.get("hasAudio"):
        raise MediaError(
            ErrorCode.FFMPEG_FAILURE,
            message="The requested format produced a file without an audio stream.",
            detail=f"expected audio, probe={output_info}",
        )
    if not duration_is_plausible(output_info.get("durationSeconds"), expected_duration):
        raise MediaError(
            ErrorCode.EXTRACTOR_FAILURE,
            message="The downloaded file appears incomplete and was discarded.",
            detail=(
                f"duration mismatch: produced {output_info.get('durationSeconds')}s, "
                f"source reports {expected_duration}s"
            ),
            retryable=True,
        )


@dataclass
class DownloadOutcome:
    stored_path: Path
    display_name: str
    mime_type: str
    size_bytes: int
    output_info: dict[str, Any]
    container: str

    source_sha256: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            **({"sourceSha256": self.source_sha256} if self.source_sha256 else {}),
            "storedPath": str(self.stored_path),
            "fileName": self.display_name,
            "mimeType": self.mime_type,
            "sizeBytes": self.size_bytes,
            "outputInfo": self.output_info,
            "container": self.container,
        }


class ExtractorAdapter(Protocol):
    platform: Platform

    def extract(self, validated: ValidatedUrl, settings: Settings) -> dict[str, Any]: ...

    def download(
        self,
        validated: ValidatedUrl,
        option_id: str,
        item_index: int | None,
        job_dir: Path,
        settings: Settings,
        progress: ProgressCallback,
        direct_option: dict[str, Any] | None = None,
    ) -> DownloadOutcome: ...


class YtDlpAdapter:
    """Generic adapter: yt-dlp extraction + downloading for one platform."""

    platform: Platform = Platform.GENERIC
    display_name = "Supported site"
    #: Optional TLS-fingerprint impersonation target (only used when curl_cffi
    #: is installed). Enabled per platform where the extractor needs it.
    impersonate: str | None = None
    #: When yt-dlp finds no downloadable media, fall back to the public page's
    #: link-preview metadata (Open Graph / Twitter cards / JSON-LD). Used only
    #: where the platform publishes media that way (Pinterest image Pins,
    #: Facebook photo posts, LinkedIn image/article posts).
    open_graph_fallback: bool = False
    #: Platform-specific message when a sign-in wall is encountered.
    login_wall_message: str | None = None
    #: Bounded provider network policy. Social adapters avoid amplifying rate limits.
    network_policy: dict[str, Any] = {}

    def _network_options(self, settings: Settings, logger: _CaptureLogger) -> dict[str, Any]:
        return ytdlp_base_options(
            settings,
            logger,
            impersonate=self.impersonate,
            policy=self.network_policy,
        )

    def _configure_ytdlp(self, ydl: Any) -> None:
        """Install adapter-specific extractor behavior before probing/downloading."""

    # --- extraction -------------------------------------------------------
    def _probe_raw(self, validated: ValidatedUrl, settings: Settings, *, extra: dict[str, Any] | None) -> dict[str, Any]:
        YoutubeDL, errors = _ytdlp()
        logger = _CaptureLogger()
        options = self._network_options(settings, logger)
        options.update(_playlist_options(validated, settings))
        options["skip_download"] = True
        options["extract_flat"] = options.get("extract_flat", False)
        if extra:
            options.update(extra)
        try:
            with YoutubeDL(options) as ydl:
                self._configure_ytdlp(ydl)
                info = ydl.extract_info(validated.url, download=False)
        except errors as exc:
            raise self._map_error(str(exc), logger) from exc
        except MediaError:
            raise
        except Exception as exc:  # noqa: BLE001 - defensive: never leak raw errors
            raise MediaError(
                ErrorCode.EXTRACTOR_FAILURE,
                detail=f"{type(exc).__name__}: {exc}\n{logger.messages[-1] if logger.messages else ''}",
            ) from exc
        if not isinstance(info, dict):
            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="extractor returned no metadata")
        return info

    def probe_info(self, validated: ValidatedUrl, settings: Settings, *, extra: dict[str, Any] | None = None) -> dict[str, Any]:
        """Extract metadata. Impersonation is attempted once, then dropped.

        The fallback only triggers on client-configuration failures (missing
        impersonation target), never on extraction errors — a permanent platform
        failure is never retried against a second strategy.
        """
        try:
            return self._probe_raw(validated, settings, extra=extra)
        except MediaError as exc:
            detail = (exc.detail or "").lower()
            impersonation_failure = (
                "impersonate" in detail
                or "curl_cffi" in detail
                or "curl-cffi" in detail
                or detail.startswith("assertionerror")
            )
            if self.impersonate and impersonation_failure:
                log.warning("impersonation unavailable for %s; retrying as the default client", self.platform.value)
                seen = self.impersonate
                self.impersonate = None
                try:
                    return self._probe_raw(validated, settings, extra=extra)
                finally:
                    self.impersonate = seen
            raise

    def _map_error(self, raw: str, logger: _CaptureLogger) -> MediaError:
        safe_raw = sanitize_diagnostic(raw, 2000)
        detail = "\n".join(logger.messages[-12:]) or safe_raw
        mapped = map_extractor_error(raw)
        mapped.detail = f"{mapped.detail or safe_raw}\n--- extractor log ---\n{detail}"
        return mapped

    def extract(self, validated: ValidatedUrl, settings: Settings) -> dict[str, Any]:
        info = self._extract_info_with_fallback(validated, settings)
        return normalize_media(info, self.platform, validated, settings)

    def _extract_info_with_fallback(self, validated: ValidatedUrl, settings: Settings) -> dict[str, Any]:
        """yt-dlp first; Open Graph metadata only when the engine found no media.

        Shared by extraction and download, so a format chosen from Open Graph
        metadata can be downloaded again later.
        """
        try:
            return self.probe_info(validated, settings)
        except MediaError as exc:
            if not self.open_graph_fallback or not self._should_try_open_graph(exc):
                raise
            return self._open_graph_info(validated, settings, exc)

    #: Engine errors that mean "yt-dlp has no extractor for this media shape",
    #: as opposed to a transient failure or a definitive platform refusal.
    _OPEN_GRAPH_FALLBACK_CODES = (
        ErrorCode.UNSUPPORTED_CONTENT,
        ErrorCode.CONTENT_UNAVAILABLE,
        ErrorCode.EXTRACTOR_FAILURE,
    )

    def _should_try_open_graph(self, error: MediaError) -> bool:
        if error.code not in self._OPEN_GRAPH_FALLBACK_CODES:
            return False
        detail = (error.detail or "").lower()
        # Rate limits, timeouts and auth problems are definitive: do not fetch the
        # page again for those.
        return not any(
            token in detail
            for token in ("429", "too many requests", "timed out", "timeout", "rate-limit")
        )

    def _open_graph_info(
        self, validated: ValidatedUrl, settings: Settings, original_error: MediaError
    ) -> dict[str, Any]:
        """Fallback for public pages that publish media only in link-preview metadata."""
        try:
            final_url, html = fetch_public_page(
                validated.url,
                timeout=20.0,
                is_allowed_host=lambda host: detect_platform(host, settings) is self.platform,
            )
        except PageFetchError as fetch_error:
            status = fetch_error.status
            detail = f"public page fetch failed ({fetch_error}); engine said: {original_error.code}"
            if status == 401:
                raise MediaError(
                    ErrorCode.LOGIN_REQUIRED,
                    message=self.login_wall_message or "This content requires a signed-in session.",
                    detail=detail,
                ) from fetch_error
            if status == 403:
                raise MediaError(
                    ErrorCode.CONTENT_UNAVAILABLE,
                    message=self.login_wall_message
                    or "The platform refused this signed-out request. The content may be private, login-gated or unavailable.",
                    detail=f"{detail}; no access-control bypass attempted",
                ) from fetch_error
            if status in (404, 410):
                raise MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail=detail) from fetch_error
            if status == 429:
                raise MediaError(ErrorCode.RATE_LIMITED, detail=detail, retryable=True) from fetch_error
            if status is not None and status >= 500:
                raise MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail=detail, retryable=True) from fetch_error
            # Network errors and less common HTTP statuses must not erase the
            # fallback evidence: the original extractor error alone cannot
            # distinguish a provider refusal from a secondary fetch failure.
            original_error.detail = (
                f"{original_error.detail or original_error.message}\n"
                f"--- public metadata fallback ---\n{detail}"
            )
            raise original_error

        if looks_like_login_wall(html, final_url, self.platform.value):
            raise MediaError(
                ErrorCode.LOGIN_REQUIRED,
                message=self.login_wall_message
                or "This content requires a signed-in session, which we never collect or reuse.",
                detail="public page returned a sign-in wall",
            )

        info = build_open_graph_info(
            html, final_url, platform=self.platform.value, source_url=validated.url
        )
        if not info.get("formats"):
            # Preserve both sides of the diagnostic. Without this, a successful
            # public-page fetch with no media metadata is indistinguishable from
            # the original extractor failure in hosted acceptance reports.
            fallback_host = urlsplit(final_url).hostname or "unknown host"
            original_error.detail = (
                f"{original_error.detail or original_error.message}\n"
                "--- public metadata fallback ---\n"
                f"public page fetch succeeded for {fallback_host}; "
                "no usable Open Graph, Twitter-card or JSON-LD media URL was published"
            )
            if original_error.code == ErrorCode.UNSUPPORTED_CONTENT:
                original_error.message = (
                    "We could not find accessible public media in this post's metadata. "
                    "The post may contain only an unsupported format, or the provider may "
                    "have changed or restricted access."
                )
            raise original_error
        return info

    # --- downloading ------------------------------------------------------
    def _pinned_direct_option(
        self,
        direct_option: dict[str, Any],
        option_id: str,
        item_index: int | None,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Validate a server-persisted Open Graph image without refreshing it."""
        invalid = MediaError(
            ErrorCode.FORMAT_UNAVAILABLE,
            message="The selected direct image is invalid. Re-check the available formats.",
            detail="persisted direct option failed validation",
        )
        if not isinstance(direct_option, dict):
            raise invalid
        if direct_option.get("id") != option_id or direct_option.get("itemIndex") != item_index:
            raise invalid
        kind = direct_option.get("kind")
        container = str(direct_option.get("container") or "").lower()
        selector = direct_option.get("selector")
        if (
            kind != "image"
            or container not in IMAGE_EXTS
            or not isinstance(selector, str)
            or not selector
            or direct_option.get("requiresMerge")
            or direct_option.get("requiresTranscode")
            or direct_option.get("convertTo")
        ):
            raise invalid
        source = direct_option.get("directSource")
        if not isinstance(source, dict):
            raise invalid
        url = safe_https_url(source.get("url"))
        ext_is_guess = source.get("extIsGuess", False)
        duration = source.get("durationSeconds")
        if (
            source.get("source") != "opengraph"
            or not url
            or not isinstance(ext_is_guess, bool)
            or (
                duration is not None
                and (
                    isinstance(duration, bool)
                    or not isinstance(duration, (int, float))
                    or duration <= 0
                )
            )
        ):
            raise invalid
        option = dict(direct_option)
        option.pop("directSource", None)
        entry = {
            "_source": "opengraph",
            "title": safe_text(source.get("title"), 300)
            or safe_text(option.get("label"), 300)
            or "media",
            "uploader": safe_text(source.get("creator"), 120),
            "duration": duration,
            "formats": [
                {
                    "format_id": selector,
                    "url": url,
                    "ext": container,
                    "extIsGuess": ext_is_guess,
                    "width": option.get("width"),
                    "height": option.get("height"),
                    "vcodec": None,
                    "acodec": None,
                    "protocol": "https",
                }
            ],
        }
        return option, entry

    def download(
        self,
        validated: ValidatedUrl,
        option_id: str,
        item_index: int | None,
        job_dir: Path,
        settings: Settings,
        progress: ProgressCallback,
        direct_option: dict[str, Any] | None = None,
    ) -> DownloadOutcome:
        if not job_dir.is_dir():
            raise MediaError(ErrorCode.INTERNAL_ERROR, detail="job directory missing")
        _require_disk_space(job_dir, settings)
        if direct_option is not None:
            option, entry = self._pinned_direct_option(direct_option, option_id, item_index)
            return self._execute_direct_download(option, entry, job_dir, settings, progress)
        progress({"stage": "extracting", "indeterminate": True, "detail": "Refreshing media URLs"})
        info = self._extract_info_with_fallback(validated, settings)

        entry = info
        if item_index is not None:
            entries = info.get("entries") or []
            if not isinstance(entries, list) or item_index < 0 or item_index >= len(entries):
                raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=f"gallery item {item_index} not present")
            entry = entries[item_index]
            if not isinstance(entry, dict):
                raise MediaError(
                    ErrorCode.FORMAT_UNAVAILABLE,
                    detail=f"gallery item {item_index} is unavailable",
                )

        options = build_formats(entry, settings, item_index=item_index)
        option = find_option(options, option_id)
        if option is None:
            raise MediaError(
                ErrorCode.FORMAT_UNAVAILABLE,
                message="That format is no longer offered for this media. Re-check the available formats.",
                detail=f"option {option_id} not in regenerated options: {[o['id'] for o in options]}",
            )

        if str(entry.get("_source") or "") in ("opengraph", "extractor-image"):
            return self._execute_direct_download(option, entry, job_dir, settings, progress)
        return self._execute_download(validated, option, entry, item_index, job_dir, settings, progress)

    def _resolve_direct_format(self, entry: dict[str, Any], option: dict[str, Any]) -> dict[str, Any]:
        """Pick the concrete media URL behind an Open Graph sourced format option."""
        formats = [fmt for fmt in (entry.get("formats") or []) if isinstance(fmt, dict) and fmt.get("url")]
        if not formats:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="open graph entry has no media urls")
        by_id = {str(fmt.get("format_id")): fmt for fmt in formats}
        selector = str(option.get("selector") or "")
        if selector in by_id:
            return by_id[selector]
        is_image = option.get("kind") == "image"
        pool = [fmt for fmt in formats if (str(fmt.get("ext") or "").lower() in IMAGE_EXTS) == is_image] or formats

        def score(fmt: dict[str, Any]) -> tuple[int, int, int]:
            return (
                int(fmt.get("height") or 0),
                int(fmt.get("width") or 0),
                int(fmt.get("filesize") or 0),
            )

        return sorted(pool, key=score, reverse=True)[0]

    def _execute_direct_download(
        self,
        option: dict[str, Any],
        entry: dict[str, Any],
        job_dir: Path,
        settings: Settings,
        progress: ProgressCallback,
    ) -> DownloadOutcome:
        """Download a single media URL taken from public page metadata."""
        fmt = self._resolve_direct_format(entry, option)
        kind = option.get("kind") or "image"
        ext = str(fmt.get("ext") or ("jpg" if kind == "image" else "mp4")).lower()
        src_dir = job_dir / "src"
        src_dir.mkdir(parents=True, exist_ok=True)
        token = secrets.token_hex(4)
        _require_disk_space(job_dir, settings)

        progress({"stage": "downloading", "indeterminate": True, "detail": "Media file"})
        produced = download_direct(
            str(fmt["url"]),
            src_dir,
            stem=f"og-{token}",
            expected_ext=ext,
            settings=settings,
            progress=progress,
        )
        final_path = job_dir / f"media-{token}.{ext}"
        produced.replace(final_path)

        progress({"stage": "processing", "indeterminate": True, "detail": "Verifying the output file"})
        if kind == "image":
            output_info = probe_image(final_path, settings) if settings.has_ffmpeg else _image_fallback(final_path)
            detected_ext = _detected_image_ext(final_path, output_info)
            if detected_ext is None:
                final_path.unlink(missing_ok=True)
                raise MediaError(
                    ErrorCode.FFMPEG_FAILURE,
                    message="The downloaded image format could not be verified.",
                    detail=f"unrecognized image codec {output_info.get('videoCodec')!r}",
                )
            if detected_ext != ext:
                corrected_path = final_path.with_suffix(f".{detected_ext}")
                final_path.replace(corrected_path)
                final_path = corrected_path
                ext = detected_ext
        elif settings.has_ffmpeg:
            output_info = describe(final_path, settings)
            detected_ext = output_info.get("detectedContainer")
            if not isinstance(detected_ext, str) or not detected_ext:
                final_path.unlink(missing_ok=True)
                raise MediaError(
                    ErrorCode.FFMPEG_FAILURE,
                    message="The downloaded media container could not be verified.",
                    detail=f"unrecognized container {output_info.get('container')!r}",
                )
            if detected_ext != ext:
                corrected_path = final_path.with_suffix(f".{detected_ext}")
                final_path.replace(corrected_path)
                final_path = corrected_path
                ext = detected_ext
        else:
            output_info = _basic_file_info(final_path)

        expects_video, expects_audio = _expected_streams(option, entry)
        _verify_output(
            output_info,
            kind="video" if kind != "image" else "image",
            expects_video=expects_video if kind != "image" else False,
            expects_audio=expects_audio if kind != "image" else False,
            expected_duration=entry.get("duration"),
        )

        size_bytes = final_path.stat().st_size
        if size_bytes > settings.max_filesize_bytes:
            final_path.unlink(missing_ok=True)
            raise MediaError(ErrorCode.FILE_TOO_LARGE, detail=f"file size {size_bytes} exceeds limit")
        progress({"stage": "completed", "percent": 100.0, "indeterminate": False, "detail": "File ready"})
        return DownloadOutcome(
            stored_path=final_path,
            display_name=self._display_name(option, entry, ext),
            mime_type=_mime_for(ext, kind),
            size_bytes=size_bytes,
            output_info=output_info,
            container=ext,
        )

    def _execute_download(
        self,
        validated: ValidatedUrl,
        option: dict[str, Any],
        entry: dict[str, Any],
        item_index: int | None,
        job_dir: Path,
        settings: Settings,
        progress: ProgressCallback,
    ) -> DownloadOutcome:
        selector: str = option["selector"]
        requires_merge = bool(option.get("requiresMerge"))
        container = option.get("container") or "mp4"
        kind = option.get("kind") or "video"
        src_dir = job_dir / "src"
        src_dir.mkdir(parents=True, exist_ok=True)
        token = secrets.token_hex(4)
        duration = entry.get("duration") or None
        expects_video, expects_audio = _expected_streams(option, entry)
        container_note: str | None = None

        pair = None
        if requires_merge and "+" in selector and "[" not in selector and "/" not in selector:
            video_id, _, audio_id = selector.partition("+")
            if video_id and audio_id:
                pair = (video_id.strip(), audio_id.strip())

        if pair is not None:
            video_id, audio_id = pair
            video_path = self._fetch(validated, settings, fmt=video_id, dest=src_dir / f"v-{token}.%(ext)s", item_index=item_index, progress=progress, label="video stream", weight=(0.0, 0.85), entry=entry)
            audio_path = self._fetch(validated, settings, fmt=audio_id, dest=src_dir / f"a-{token}.%(ext)s", item_index=item_index, progress=progress, label="audio stream", weight=(0.85, 0.97), entry=entry)
            # Each response has its own streaming ceiling; also cap their sum
            # before FFmpeg can create a merged file larger than the job limit.
            try:
                _enforce_transfer_size(
                    video_path.stat().st_size + (audio_path.stat().st_size if audio_path else 0),
                    None,
                    settings,
                )
            except MediaError:
                for leftover in (video_path, audio_path):
                    if leftover is not None:
                        leftover.unlink(missing_ok=True)
                raise
            progress({"stage": "processing", "indeterminate": True, "detail": "Merging video and audio streams with FFmpeg"})
            final_path = job_dir / f"media-{token}.{container}"
            try:
                merge_streams(video_path, audio_path, final_path, container, settings)
            except MediaError as primary:
                if container == FALLBACK_CONTAINER:
                    raise
                # Codec/container incompatibility: remux (still stream copy, no
                # re-encode) into Matroska, which accepts the same streams.
                log.warning("merge into %s failed (%s); retrying as %s", container, primary.detail, FALLBACK_CONTAINER)
                fallback_path = job_dir / f"media-{token}.{FALLBACK_CONTAINER}"
                try:
                    merge_streams(video_path, audio_path, fallback_path, FALLBACK_CONTAINER, settings)
                except MediaError:
                    raise primary
                final_path = fallback_path
                container = FALLBACK_CONTAINER
                container_note = (
                    f"Streams were muxed into Matroska because {option.get('container', 'mp4').upper()} "
                    "cannot hold this codec pair without re-encoding."
                )
                progress({"stage": "processing", "indeterminate": True, "detail": container_note})
            for leftover in (video_path, audio_path):
                leftover.unlink(missing_ok=True)
        else:
            produced = self._fetch(
                validated,
                settings,
                fmt=selector,
                dest=src_dir / f"raw-{token}.%(ext)s",
                item_index=item_index,
                progress=progress,
                label="media",
                weight=(0.0, 0.97),
                merge_container=container if requires_merge else None,
                entry=entry,
            )
            if option.get("requiresTranscode") and option.get("convertTo") == "mp3":
                progress({"stage": "processing", "indeterminate": True, "detail": "Converting audio to MP3 with FFmpeg"})
                final_path = job_dir / f"media-{token}.mp3"
                convert_audio_to_mp3(produced, final_path, settings)
                produced.unlink(missing_ok=True)
            else:
                actual_ext = produced.suffix.lstrip(".").lower() or container
                final_path = job_dir / f"media-{token}.{actual_ext}"
                produced.replace(final_path)

        # Validate (and opportunistically remux to MP4 when requested but not delivered).
        # First: make sure the payload is media at all. A signed CDN URL that has
        # expired returns an HTML/JSON error page with HTTP 200, which would
        # otherwise be probed (and could be mistaken for an image).
        if looks_like_error_document(final_path):
            final_path.unlink(missing_ok=True)
            raise MediaError(
                ErrorCode.EXTRACTOR_FAILURE,
                message="The platform returned a web page instead of media.",
                detail="downloaded payload starts with an HTML/JSON document prefix",
                retryable=True,
            )

        progress({"stage": "processing", "indeterminate": True, "detail": "Verifying the output file"})
        if kind == "image":
            output_info = probe_image(final_path, settings) if settings.has_ffmpeg else _image_fallback(final_path)
        else:
            if settings.has_ffmpeg:
                output_info = describe(final_path, settings)
                if container == "mp4" and final_path.suffix.lower() != ".mp4" and not option.get("requiresTranscode") and not container_note:
                    remux_target = final_path.with_suffix(".mp4")
                    try:
                        remux_to_mp4(final_path, remux_target, settings)
                        final_path.unlink(missing_ok=True)
                        final_path = remux_target
                        output_info = describe(final_path, settings)
                    except MediaError:
                        log.warning("remux to mp4 failed for %s; keeping original container", final_path.name)
            else:
                output_info = _basic_file_info(final_path)

        if container_note and isinstance(output_info, dict):
            output_info = {**output_info, "note": container_note}

        _verify_output(
            output_info,
            kind=kind,
            expects_video=expects_video,
            expects_audio=expects_audio,
            expected_duration=duration,
        )

        size_bytes = final_path.stat().st_size
        if size_bytes > settings.max_filesize_bytes:
            final_path.unlink(missing_ok=True)
            raise MediaError(
                ErrorCode.FILE_TOO_LARGE,
                detail=f"file size {size_bytes} exceeds limit {settings.max_filesize_bytes}",
            )
        ext = final_path.suffix.lstrip(".").lower()
        mime = _mime_for(ext, kind)
        display = self._display_name(option, entry, ext)
        progress({"stage": "completed", "percent": 100.0, "indeterminate": False, "detail": "File ready"})
        return DownloadOutcome(
            stored_path=final_path,
            display_name=display,
            mime_type=mime,
            size_bytes=size_bytes,
            output_info=output_info,
            container=ext,
        )

    def _display_name(self, option: dict[str, Any], entry: dict[str, Any], ext: str) -> str:
        """User-visible filename: derived from the title, never used as a path."""
        title = safe_text(entry.get("title") or "", 120) or "media"
        slug = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in title)
        slug = "_".join(part for part in slug.split("_") if part)[:60].strip("_") or "media"
        suffix = ""
        if option.get("height"):
            suffix = f"_{option['height']}p"
        elif option.get("kind") == "audio":
            suffix = "_audio"
        return f"{slug}{suffix}.{ext}"

    def _fetch(
        self,
        validated: ValidatedUrl,
        settings: Settings,
        *,
        fmt: str,
        dest: Path,
        item_index: int | None,
        progress: ProgressCallback,
        label: str,
        weight: tuple[float, float],
        merge_container: str | None = None,
        entry: dict[str, Any] | None = None,
    ) -> Path:
        """Download refreshed media info without a second page extraction."""
        YoutubeDL, errors = _ytdlp()
        logger = _CaptureLogger()
        options = self._network_options(settings, logger)
        options.update(_playlist_options(validated, settings))
        options.update(
            {
                "skip_download": False,
                "format": fmt,
                "outtmpl": {"default": str(dest)},
                "max_filesize": settings.max_filesize_bytes,
                "noplaylist": item_index is None and options.get("noplaylist", False),
            }
        )
        if item_index is not None:
            options["playlist_items"] = str(item_index + 1)
            options["noplaylist"] = False
        if merge_container:
            options["merge_output_format"] = merge_container

        low, high = weight
        span = max(high - low, 0.01)
        size_error: MediaError | None = None

        def hook(status: dict[str, Any]) -> None:
            nonlocal size_error
            downloaded = status.get("downloaded_bytes") or 0
            total = status.get("total_bytes") or status.get("total_bytes_estimate")
            try:
                _enforce_transfer_size(downloaded, total, settings)
            except MediaError as exc:
                size_error = exc
                raise
            if status.get("status") != "downloading":
                return
            percent = None
            if total:
                percent = round((downloaded / total) * 100, 1)
            overall = round((low + (percent / 100.0) * span) * 100, 1) if percent is not None else None
            progress(
                {
                    "stage": "downloading",
                    "percent": overall,
                    "downloadedBytes": downloaded,
                    "totalBytes": total,
                    "indeterminate": overall is None,
                    "detail": label.capitalize(),
                }
            )

        finalized: list[str] = []
        options["progress_hooks"] = [hook]
        # Unlike a finished transfer event, this runs after merging, fixups,
        # and the final filename move. A fragment is not a deliverable.
        options["post_hooks"] = [finalized.append]
        started = time.time()
        try:
            with YoutubeDL(options) as ydl:
                self._configure_ytdlp(ydl)
                if entry is None:
                    # Compatibility for direct adapter callers. Production passes
                    # the freshly resolved entry from download() above.
                    ydl.download([validated.url])
                else:
                    # extract_info(download=False) may already have selected a
                    # default pair. Reusing its requested_formats while selecting
                    # one explicit stream makes yt-dlp concatenate both URLs.
                    # Re-select from the preserved formats with fresh state; keep
                    # every format URL, header, cookie and fragment intact.
                    download_entry = copy.deepcopy(entry)
                    if download_entry.get("formats") is not None:
                        download_entry.pop("requested_formats", None)
                        download_entry.pop("requested_downloads", None)
                    ydl.process_ie_result(download_entry, download=True)
        except errors as exc:
            if size_error is not None:
                raise size_error from exc
            raise self._map_error(str(exc), logger) from exc
        except MediaError:
            raise
        except Exception as exc:  # noqa: BLE001
            if size_error is not None:
                raise size_error from exc
            raise MediaError(ErrorCode.EXTRACTOR_FAILURE, detail=f"{type(exc).__name__}: {exc}") from exc
        log.info("download finished in %.1fs (fmt=%s)", time.time() - started, fmt)

        produced = _finalized_media_file(dest, finalized)
        if produced is None:
            raise MediaError(
                ErrorCode.EXTRACTOR_FAILURE,
                message="The download finished but no file was produced.",
                detail="\n".join(logger.messages[-8:]) or "no output file",
                # The worker's default two-attempt budget gives this ambiguous
                # transport outcome one fresh, isolated retry. A second empty
                # result still fails; it is never treated as a successful file.
                retryable=True,
            )
        try:
            _enforce_transfer_size(produced.stat().st_size, None, settings)
        except MediaError:
            produced.unlink(missing_ok=True)
            raise
        return produced


class YouTubeAdapter(YtDlpAdapter):
    platform = Platform.YOUTUBE
    display_name = "YouTube"
    network_policy = {
        "socket_timeout": 30,
        "retries": 2,
        "extractor_retries": 1,
        "fragment_retries": 3,
    }


def _instagram_image_formats(thumbnails: Any) -> list[dict[str, Any]]:
    """Turn explicitly identified Instagram photo candidates into direct formats."""
    if not isinstance(thumbnails, list):
        return []
    formats: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, thumbnail in enumerate(thumbnails):
        if not isinstance(thumbnail, dict):
            continue
        url = safe_https_url(thumbnail.get("url"))
        if not url or url in seen:
            continue
        seen.add(url)
        suffix = Path(urlsplit(url).path).suffix.lower().lstrip(".")
        ext = "jpg" if suffix == "jpeg" else suffix
        if ext not in IMAGE_EXTS:
            # Instagram candidate URLs commonly have no filename extension. The
            # downloaded bytes are still independently decoded before delivery.
            ext = "jpg"
        formats.append(
            {
                "format_id": f"image-{index}",
                "url": url,
                "ext": ext,
                "width": thumbnail.get("width"),
                "height": thumbnail.get("height"),
                "vcodec": None,
                "acodec": None,
                "protocol": "https",
            }
        )
    return formats


def _instagram_entry_is_image(entry: dict[str, Any]) -> bool:
    """Require positive photo evidence; never reinterpret a video thumbnail."""
    media_type = entry.get("sourceMediaType")
    if isinstance(media_type, int) and not isinstance(media_type, bool):
        return media_type == 1
    if str(media_type or "").lower() in ("1", "image", "photo"):
        return True
    if str(media_type or "").lower() in ("2", "video"):
        return False
    typename = str(entry.get("sourceTypename") or "").lower()
    if "image" in typename or "photo" in typename:
        return True
    if "video" in typename or "clip" in typename:
        return False
    product_type = str(entry.get("sourceProductType") or "").lower()
    return product_type in ("image", "photo", "graphimage")


def _instagram_has_formats(info: dict[str, Any]) -> bool:
    if info.get("formats") or info.get("url"):
        return True
    entries = info.get("entries")
    return isinstance(entries, list) and any(
        isinstance(entry, dict) and bool(entry.get("formats") or entry.get("url"))
        for entry in entries
    )


def _install_instagram_extractor(ydl: Any) -> None:
    """Preserve Instagram's raw media type and expose actual photo candidates.

    yt-dlp intentionally raises ``There is no video in this post`` for photos.
    Its parsed response nevertheless contains the original image candidates.
    We retain the raw type fields so only positive photo evidence can use them;
    a video thumbnail is never promoted to a downloadable image.
    """
    from yt_dlp.extractor.instagram import InstagramIE

    class MediaLiftInstagramIE(InstagramIE):
        @classmethod
        def ie_key(cls) -> str:
            return "Instagram"

        def _extract_product_media(self, product_media: dict[str, Any]) -> dict[str, Any]:
            info = super()._extract_product_media(product_media)
            info.update(
                {
                    "sourceMediaType": product_media.get("media_type"),
                    "sourceProductType": product_media.get("product_type"),
                    "sourceTypename": product_media.get("__typename"),
                }
            )
            if not info.get("formats") and _instagram_entry_is_image(info):
                versions = product_media.get("image_versions2")
                candidates = versions.get("candidates") if isinstance(versions, dict) else None
                # Keep Instagram's original candidate order and raw dimensions.
                # yt-dlp reverses its thumbnail list; when current responses omit
                # dimensions, reusing that reversed list can select the smallest
                # image first. The original array is the source preference order.
                formats = _instagram_image_formats(
                    candidates if isinstance(candidates, list) else info.get("thumbnails")
                )
                if formats:
                    info["formats"] = formats
                    info["_source"] = "extractor-image"
            return info

    ydl.add_info_extractor(MediaLiftInstagramIE(ydl))


class InstagramAdapter(YtDlpAdapter):
    platform = Platform.INSTAGRAM
    display_name = "Instagram"
    # Public posts/reels: browser-fingerprint parity for signed-out requests.
    impersonate = "chrome"
    # Image posts and carousels can expose their original media only in the
    # public link-preview metadata when yt-dlp reports that there is no video.
    open_graph_fallback = True
    login_wall_message = (
        "Instagram did not serve this post to a signed-out request. Only public posts are "
        "accessible — we never use accounts, cookies or access-control bypasses."
    )
    network_policy = {
        "socket_timeout": 25,
        "retries": 1,
        "extractor_retries": 0,
        "fragment_retries": 1,
    }

    def _configure_ytdlp(self, ydl: Any) -> None:
        _install_instagram_extractor(ydl)

    def probe_info(self, validated: ValidatedUrl, settings: Settings, *, extra: dict[str, Any] | None = None) -> dict[str, Any]:
        options = dict(extra or {})
        # Let the adapter inspect photo metadata instead of losing it to
        # yt-dlp's intentional no-video exception. Other errors still raise.
        options["ignore_no_formats_error"] = True
        info = super().probe_info(validated, settings, extra=options)
        if not _instagram_has_formats(info):
            raise MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message="Instagram did not return accessible media for this link. It may be private, deleted, or require a signed-in session.",
                detail="yt-dlp returned no video formats or explicitly typed Instagram photo candidates",
            )
        return info

    def _map_error(self, raw: str, logger: _CaptureLogger) -> MediaError:
        mapped = super()._map_error(raw, logger)
        lowered = raw.lower()
        if any(
            token in lowered
            for token in (
                "empty media response",
                "no media found",
                "no video in this post",
                "unable to extract",
                "shareddata",
            )
        ):
            return MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message="Instagram did not return accessible media for this link. It may be private, deleted, or require a signed-in session.",
                detail=mapped.detail,
            )
        return mapped


class PinterestAdapter(YtDlpAdapter):
    platform = Platform.PINTEREST
    display_name = "Pinterest"
    network_policy = {
        "socket_timeout": 20,
        "retries": 1,
        "extractor_retries": 0,
        "fragment_retries": 1,
    }
    # yt-dlp's Pinterest extractor currently returns video formats only. Image
    # Pins publish their original image in public link-preview metadata instead.
    open_graph_fallback = True
    login_wall_message = (
        "Pinterest did not serve this Pin to a signed-out request. Only public Pins "
        "are accessible — we never use accounts, cookies or access-control bypasses."
    )

    def _map_error(self, raw: str, logger: _CaptureLogger) -> MediaError:
        mapped = super()._map_error(raw, logger)
        lowered = raw.lower()
        if any(token in lowered for token in ("no video could be found", "no video formats found", "no formats")):
            return MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message=(
                    "This Pin did not expose a downloadable image or video in its public metadata. "
                    "It may only link to an external page or be unavailable."
                ),
                detail=mapped.detail,
            )
        return mapped


class FacebookAdapter(YtDlpAdapter):
    """Facebook videos, Reels, photos, albums and public text+media posts.

    Maintained yt-dlp extractors remain the primary engine. Public Open Graph
    metadata is a bounded fallback for photos and other media yt-dlp does not
    expose. Short links are resolved with the same guarded redirect policy for
    extraction and download; no credentials or access-control bypass are used.
    """

    platform = Platform.FACEBOOK
    display_name = "Facebook"
    network_policy = {
        "socket_timeout": 25,
        "retries": 1,
        "extractor_retries": 0,
        "fragment_retries": 1,
    }
    open_graph_fallback = True
    login_wall_message = (
        "Facebook did not serve this post to a signed-out request. Only public videos, Reels "
        "and posts are accessible — we never use accounts or cookies."
    )

    _FACEBOOK_ERROR_CODES = frozenset(
        {
            ErrorCode.LINK_RESOLUTION_FAILED,
            ErrorCode.FACEBOOK_LOGIN_REQUIRED,
            ErrorCode.FACEBOOK_CONTENT_PRIVATE,
            ErrorCode.FACEBOOK_POST_DELETED,
            ErrorCode.FACEBOOK_MEDIA_NOT_FOUND,
            ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED,
            ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED,
            ErrorCode.FACEBOOK_RATE_LIMITED,
            ErrorCode.FACEBOOK_TEMPORARY_ERROR,
            ErrorCode.UNSUPPORTED_MEDIA_TYPE,
            ErrorCode.EXTRACTION_ENGINE_ERROR,
        }
    )

    @staticmethod
    def _is_photo_url(validated: ValidatedUrl) -> bool:
        path = (urlsplit(validated.url).path or "").lower()
        return path.startswith(("/photo/", "/photo.php")) or "/photo/" in path

    @staticmethod
    def _is_video_url(validated: ValidatedUrl) -> bool:
        path = (urlsplit(validated.url).path or "").lower()
        return validated.kind in ("video", "short") or path.startswith(("/watch", "/reel/", "/reel.php"))

    def _classify_error(self, error: MediaError, validated: ValidatedUrl) -> MediaError:
        """Add Facebook diagnostics without turning uncertainty into deletion.

        Classification happens after the Open Graph fallback so "no video
        formats" from yt-dlp does not prevent a public photo fallback. Details
        remain server-side; only the structured code and safe message cross the
        API boundary.
        """
        if error.code in self._FACEBOOK_ERROR_CODES:
            return error
        # Format, storage, FFmpeg, cancellation and queue errors retain their
        # existing meaning rather than being mislabeled as Facebook failures.
        if error.code not in (
            ErrorCode.LOGIN_REQUIRED,
            ErrorCode.PRIVATE_CONTENT,
            ErrorCode.CONTENT_UNAVAILABLE,
            ErrorCode.UNSUPPORTED_CONTENT,
            ErrorCode.EXTRACTOR_FAILURE,
            ErrorCode.SERVICE_UNAVAILABLE,
            ErrorCode.RATE_LIMITED,
            ErrorCode.TIMEOUT,
        ):
            return error

        detail = error.detail or ""
        text = f"{error.message}\n{detail}".lower()

        def mapped(code: str, *, retryable: bool | None = None, message: str | None = None) -> MediaError:
            return MediaError(
                code,
                message=message,
                detail=detail or error.message,
                retryable=error.retryable if retryable is None else retryable,
            )

        # Only explicit deletion/removal evidence may use the deleted code.
        if re.search(
            r"(?:was|has been|is)\s+deleted|deleted\s+by\s+(?:the\s+)?(?:user|owner|uploader)|removed\s+by\s+(?:the\s+)?(?:user|owner|uploader)",
            text,
        ):
            return mapped(ErrorCode.FACEBOOK_POST_DELETED, retryable=False)
        if error.code == ErrorCode.PRIVATE_CONTENT or any(
            token in text for token in ("private video", "private post", "private photo", "this content is private", "private account")
        ):
            return mapped(ErrorCode.FACEBOOK_CONTENT_PRIVATE, retryable=False)
        login_redirect = re.search(
            r"(?<![\w=])https?://(?:[a-z0-9-]+\.)*facebook\.com/"
            r"(?:login(?:\.php)?|checkpoint|authwall)(?:[/?\s]|$)",
            text,
        )
        if error.code == ErrorCode.LOGIN_REQUIRED or login_redirect or any(
            token in text for token in ("login required", "log in", "log into", "sign in to", "signed in", "logged in", "requires authentication", "login wall")
        ):
            return mapped(ErrorCode.FACEBOOK_LOGIN_REQUIRED, message=self.login_wall_message, retryable=False)
        if error.code == ErrorCode.RATE_LIMITED or any(
            token in text for token in ("http error 429", "http 429", "too many requests", "rate limit", "rate-limit")
        ):
            return mapped(ErrorCode.FACEBOOK_RATE_LIMITED, retryable=True)
        if error.code in (ErrorCode.SERVICE_UNAVAILABLE, ErrorCode.TIMEOUT) or any(
            token in text
            for token in ("ssl", "tls", "connection closed", "connection reset", "http error 5", "http 5", "timed out", "timeout")
        ):
            return mapped(ErrorCode.FACEBOOK_TEMPORARY_ERROR, retryable=True)
        if "cannot parse data" in text or "page structure" in text:
            return mapped(ErrorCode.FACEBOOK_TEMPORARY_ERROR, retryable=True)

        no_formats = any(
            token in text
            for token in ("no video formats found", "no formats found", "no usable formats", "no video found", "no video could be found", "no media found")
        )
        if no_formats:
            if self._is_photo_url(validated):
                return mapped(ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED, retryable=False)
            if self._is_video_url(validated):
                return mapped(ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED, retryable=False)
            return mapped(ErrorCode.UNSUPPORTED_MEDIA_TYPE, retryable=False)
        http_404 = re.search(r"\bhttp(?:\s+error)?\s*404\b|\bstatus(?:\s+code)?\s*404\b", text)
        if http_404 or any(token in text for token in ("not found", "does not exist", "video unavailable", "content unavailable")):
            return mapped(ErrorCode.FACEBOOK_MEDIA_NOT_FOUND, retryable=False)
        if error.code in (ErrorCode.UNSUPPORTED_CONTENT, ErrorCode.CONTENT_UNAVAILABLE):
            if self._is_photo_url(validated):
                return mapped(ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED, retryable=False)
            if self._is_video_url(validated):
                return mapped(ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED, retryable=False)
            return mapped(ErrorCode.UNSUPPORTED_MEDIA_TYPE, retryable=False)
        if error.code == ErrorCode.EXTRACTOR_FAILURE:
            return mapped(ErrorCode.EXTRACTION_ENGINE_ERROR, retryable=error.retryable)
        return error

    def _resolve_public_url(self, validated: ValidatedUrl, settings: Settings) -> ValidatedUrl:
        """Resolve `/share/` and `fb.watch` with bounded, revalidated redirects."""
        parts = urlsplit(validated.url)
        host = (parts.hostname or "").lower()
        segments = [segment for segment in (parts.path or "/").split("/") if segment]
        is_share = segments[:1] == ["share"] and len(segments) >= 3
        is_short_host = host == "fb.watch" or host.endswith(".fb.watch") or host == "fb.me"
        if not is_share and not is_short_host:
            return validated

        def stop_at_canonical(candidate: str) -> bool:
            candidate_parts = urlsplit(candidate)
            candidate_host = (candidate_parts.hostname or "").lower()
            candidate_path = (candidate_parts.path or "").lower()
            if any(marker in candidate_path for marker in ("/login", "/checkpoint", "/authwall")):
                raise MediaError(
                    ErrorCode.FACEBOOK_LOGIN_REQUIRED,
                    message=self.login_wall_message,
                    detail="Facebook short-link redirect returned a sign-in wall; no bypass attempted",
                )
            candidate_segments = [segment for segment in candidate_path.split("/") if segment]
            still_short = (
                candidate_segments[:1] == ["share"]
                or candidate_host == "fb.watch"
                or candidate_host.endswith(".fb.watch")
                or candidate_host == "fb.me"
            )
            return not still_short

        try:
            resolved = resolve_redirects(
                validated.url,
                is_allowed_host=lambda candidate_host: detect_platform(candidate_host, settings) is Platform.FACEBOOK,
                stop_when=stop_at_canonical,
            )
            if resolved == validated.url:
                # Keep the existing public-page fallback when no redirect is supplied.
                return validated
            canonical = normalize_url(resolved, settings)
            if canonical.platform is not Platform.FACEBOOK:
                raise MediaError(ErrorCode.BLOCKED_HOST, detail="Facebook short link redirected to another platform")
            return ValidatedUrl(Platform.FACEBOOK, canonical.url, canonical.kind, validated.original)
        except MediaError as exc:
            if exc.code in (ErrorCode.BLOCKED_HOST, ErrorCode.FACEBOOK_LOGIN_REQUIRED):
                raise
            if exc.code == ErrorCode.LOGIN_REQUIRED:
                raise self._classify_error(exc, validated) from exc
            raise MediaError(
                ErrorCode.LINK_RESOLUTION_FAILED,
                detail=exc.detail or str(exc),
                retryable=exc.retryable or exc.code in (ErrorCode.SERVICE_UNAVAILABLE, ErrorCode.TIMEOUT),
            ) from exc

    def extract(self, validated: ValidatedUrl, settings: Settings) -> dict[str, Any]:
        resolved = self._resolve_public_url(validated, settings)
        try:
            return super().extract(resolved, settings)
        except MediaError as exc:
            raise self._classify_error(exc, resolved) from exc

    def download(
        self,
        validated: ValidatedUrl,
        option_id: str,
        item_index: int | None,
        job_dir: Path,
        settings: Settings,
        progress: ProgressCallback,
        direct_option: dict[str, Any] | None = None,
    ) -> DownloadOutcome:
        # A persisted direct image needs no short-link resolution or page probe.
        resolved = validated if direct_option is not None else self._resolve_public_url(validated, settings)
        try:
            return super().download(
                resolved, option_id, item_index, job_dir, settings, progress, direct_option=direct_option
            )
        except MediaError as exc:
            raise self._classify_error(exc, resolved) from exc


class LinkedInAdapter(YtDlpAdapter):
    """Public LinkedIn posts (native video) with link-preview metadata fallback."""

    platform = Platform.LINKEDIN
    display_name = "LinkedIn"
    network_policy = {
        "socket_timeout": 20,
        "retries": 1,
        "extractor_retries": 0,
        "fragment_retries": 1,
    }
    open_graph_fallback = True
    login_wall_message = (
        "LinkedIn shows this post only to signed-in visitors. Only public posts can be processed, "
        "and we never collect accounts or session cookies."
    )

    def _map_error(self, raw: str, logger: _CaptureLogger) -> MediaError:
        mapped = super()._map_error(raw, logger)
        lowered = raw.lower()
        if "unable to extract video" in lowered or "no video formats found" in lowered:
            return MediaError(
                ErrorCode.UNSUPPORTED_CONTENT,
                message="No native video was found in that LinkedIn post. Public image and article posts are checked separately.",
                detail=mapped.detail,
            )
        return mapped


class TikTokAdapter(YtDlpAdapter):
    """Single public TikTok videos through the maintained extractor."""

    platform = Platform.TIKTOK
    display_name = "TikTok"
    impersonate = "chrome"
    network_policy = {
        "socket_timeout": 20,
        "retries": 1,
        "extractor_retries": 0,
        "fragment_retries": 1,
    }


class GenericAdapter(YtDlpAdapter):
    """Adapter for additional hosts explicitly enabled via MEDIA_EXTRA_HOSTS."""

    platform = Platform.GENERIC
    display_name = "Supported site"

    def extract(self, validated: ValidatedUrl, settings: Settings) -> dict[str, Any]:
        if not is_owner_copy(validated.url, settings):
            return super().extract(validated, settings)
        size = fetch_copy(validated.url, settings)
        return {
            "platform": "generic", "platformLabel": "Approved media host", "extractor": "Owner copy",
            "sourceUrl": validated.url, "webpageUrl": validated.url, "urlKind": "media",
            "title": "Owner-supplied video", "kind": "video", "isPlaylist": False, "itemCount": 1, "items": [],
            "formats": [{"id": OWNER_COPY_OPTION, "selector": OWNER_COPY_OPTION, "kind": "video", "container": "mp4",
                         "label": "Source MP4", "sizeBytes": size, "sizeIsEstimate": False, "labelKind": "source",
                         "note": "Original file from the approved host. Container and streams checked after transfer."}],
        }

    def download(
        self, validated: ValidatedUrl, option_id: str, item_index: int | None,
        job_dir: Path, settings: Settings, progress: ProgressCallback,
        direct_option: dict[str, Any] | None = None,
    ) -> DownloadOutcome:
        if not is_owner_copy(validated.url, settings):
            if option_id == OWNER_COPY_OPTION:
                raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="owner-copy destination is no longer approved")
            return super().download(validated, option_id, item_index, job_dir, settings, progress, direct_option)
        if option_id != OWNER_COPY_OPTION or item_index is not None or direct_option is not None:
            raise MediaError(ErrorCode.FORMAT_UNAVAILABLE)
        _require_disk_space(job_dir, settings)
        target = job_dir / f"owner-copy-{secrets.token_hex(8)}.mp4"
        try:
            size, source_sha256 = fetch_copy(validated.url, settings, destination=target, progress=progress)
            progress({"stage": "processing", "indeterminate": True, "detail": "Verifying owner copy"})
            info = describe(target, settings, owner_mp4=True)
            _verify_output(info, kind="video", expects_video=True, expects_audio=False, expected_duration=None)
            if info.get("detectedContainer") != "mp4" or info.get("sizeBytes") != size:
                raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="owner copy did not verify as an MP4")
            duration = info.get("durationSeconds")
            if not isinstance(duration, (int, float)) or not 0 < duration <= settings.max_duration_seconds:
                raise MediaError(ErrorCode.DURATION_LIMIT, detail="owner copy has missing or excessive duration")
            height = info.get("height")
            if not isinstance(height, int) or not 0 < height <= settings.max_height:
                raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="owner copy has missing or excessive height")
            return DownloadOutcome(target, "owner-supplied-video.mp4", "video/mp4", size, info, "mp4", source_sha256=source_sha256)
        except Exception:
            target.unlink(missing_ok=True)
            raise


_ADAPTERS: dict[Platform, ExtractorAdapter] = {
    Platform.YOUTUBE: YouTubeAdapter(),
    Platform.INSTAGRAM: InstagramAdapter(),
    Platform.PINTEREST: PinterestAdapter(),
    Platform.FACEBOOK: FacebookAdapter(),
    Platform.LINKEDIN: LinkedInAdapter(),
    Platform.TIKTOK: TikTokAdapter(),
    Platform.GENERIC: GenericAdapter(),
}


def get_adapter(platform: Platform) -> ExtractorAdapter:
    adapter = _ADAPTERS.get(platform)
    if adapter is None:
        raise MediaError(ErrorCode.UNSUPPORTED_PLATFORM, detail=f"no adapter registered for {platform}")
    return adapter


def supported_platforms() -> list[str]:
    return [platform.value for platform in _ADAPTERS]


def _finalized_media_file(dest: Path, finalized: list[str]) -> Path | None:
    """Accept exactly one nonempty final file in this isolated download directory."""
    if len(finalized) != 1:
        return None
    candidate = Path(finalized[0])
    prefix = dest.name.split("%(", 1)[0]
    if (
        not candidate.is_absolute()
        or candidate.parent.resolve() != dest.parent.resolve()
        or not candidate.name.startswith(prefix)
        or candidate.name.endswith((".part", ".ytdl", ".temp"))
        or candidate.is_symlink()
        or not candidate.is_file()
        or candidate.stat().st_size == 0
    ):
        return None
    return candidate


def _detected_image_ext(path: Path, output_info: dict[str, Any]) -> str | None:
    """Return the real still-image extension, never the URL's guessed suffix."""
    try:
        with path.open("rb") as handle:
            head = handle.read(64)
    except OSError:
        return None
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if head.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    if head.startswith(b"RIFF") and head[8:12] == b"WEBP":
        return "webp"
    if head.startswith(b"BM"):
        return "bmp"
    if head.startswith((b"II*\x00", b"MM\x00*")):
        return "tiff"
    hints = _container_hints(path)
    if hints["majorBrand"]:
        brands = {str(hints["majorBrand"]).lower(), *(str(brand).lower() for brand in hints["compatibleBrands"])}
        if brands & {"avif", "avis"}:
            return "avif"
        if brands & {"heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"}:
            return "heic"
        return None
    codec = str(output_info.get("videoCodec") or "").lower()
    return {
        "png": "png",
        "mjpeg": "jpg",
        "gif": "gif",
        "webp": "webp",
        "bmp": "bmp",
        "tiff": "tiff",
    }.get(codec)


def _mime_for(ext: str, kind: str) -> str:
    from .formats import MIME_BY_EXT

    # Container extensions are not sufficient for audio-only WebM/MP4/Matroska.
    # Honour the verified media kind before applying the generic extension map.
    if kind == "audio":
        if ext in ("mp4", "m4a"):
            return "audio/mp4"
        if ext in ("webm", "weba"):
            return "audio/webm"
        if ext in ("opus", "ogg"):
            return "audio/ogg"
        if ext == "mkv":
            return "audio/x-matroska"
    if kind == "video" and ext == "mkv":
        return "video/x-matroska"
    if kind == "video" and ext == "ogg":
        return "video/ogg"
    if ext in MIME_BY_EXT:
        return MIME_BY_EXT[ext]
    return "application/octet-stream"


def _basic_file_info(path: Path) -> dict[str, Any]:
    return {"sizeBytes": path.stat().st_size, "verified": False}


def _image_fallback(path: Path) -> dict[str, Any]:
    return {"sizeBytes": path.stat().st_size, "verified": False}
