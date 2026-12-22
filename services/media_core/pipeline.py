"""High-level extraction and download operations used by the CLI."""
from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Any, Callable

from .config import Settings, get_settings
from .errors import ErrorCode, MediaError
from .extractors import get_adapter
from .platforms import normalize_url

ProgressCallback = Callable[[dict[str, Any]], None]


def extract_media(raw_url: str, settings: Settings | None = None) -> dict[str, Any]:
    """Validate + extract a URL, returning the normalized media payload."""
    settings = settings or get_settings()
    validated = normalize_url(raw_url, settings)
    adapter = get_adapter(validated.platform)
    media = adapter.extract(validated, settings)
    media["sourceUrl"] = validated.url
    media["urlKind"] = validated.kind
    return media


def download_media(
    url: str,
    option_id: str,
    job_dir: Path,
    *,
    item_index: int | None = None,
    settings: Settings | None = None,
    progress: ProgressCallback | None = None,
    direct_option: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Produce the selected file, refreshing only when no direct source was stored."""
    settings = settings or get_settings()
    if not option_id or len(option_id) > 64:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail="invalid option id")
    if not settings.has_ffmpeg:
        raise MediaError(
            ErrorCode.EXTRACTOR_UNAVAILABLE,
            message="Media downloads require FFmpeg and ffprobe for output verification.",
            detail="refusing to start a download that cannot be verified",
        )
    validated = normalize_url(url, settings)
    adapter = get_adapter(validated.platform)
    download_args: dict[str, Any] = {}
    if direct_option is not None:
        download_args["direct_option"] = direct_option
    outcome = adapter.download(
        validated,
        option_id,
        item_index,
        job_dir,
        settings,
        progress or (lambda _event: None),
        **download_args,
    )
    return outcome.to_dict()


# Expected yt-dlp extractor keys per platform. Used for health reporting, not for
# dispatching: yt-dlp chooses the extractor from the URL itself.
PLATFORM_EXTRACTORS: dict[str, tuple[str, ...]] = {
    "youtube": ("Youtube", "YoutubeTab"),
    "instagram": ("Instagram",),
    "pinterest": ("Pinterest",),
    "facebook": ("Facebook", "FacebookReel", "FacebookPluginsVideo"),
    "linkedin": ("LinkedIn",),
    "tiktok": ("TikTok",),
    "generic": (),
}


def _curl_cffi_available() -> bool:
    import importlib.util

    return importlib.util.find_spec("curl_cffi") is not None


def platform_extractor_health() -> dict[str, dict[str, Any]]:
    """Report which registered platforms have a maintained extractor available."""
    try:
        from yt_dlp.extractor import gen_extractor_classes

        keys = {ie.ie_key() for ie in gen_extractor_classes()}
    except Exception:  # pragma: no cover - engine missing or API changed
        keys = set()
    health: dict[str, dict[str, Any]] = {}
    for platform, expected in PLATFORM_EXTRACTORS.items():
        found = [key for key in expected if key in keys]
        health[platform] = {
            "extractorKeys": list(expected),
            "available": bool(found) if expected else None,
            "resolvedKeys": found,
        }
    return health


def youtube_runtime_health(settings: Settings) -> dict[str, Any]:
    """Check local prerequisites only; never infer provider access from this."""
    runtime_version = None
    minimum = {"node": (22, 0, 0), "deno": (2, 3, 0)}.get(settings.js_runtime)
    runtime_supported = False
    if minimum and settings.js_runtime_path:
        try:
            version_result = subprocess.run(
                [settings.js_runtime_path, "--version"], capture_output=True,
                check=True, timeout=2,
            )
            # Accept only known banner shapes. Never return executable paths,
            # arbitrary stdout or error details in the capabilities payload.
            pattern = rb"v(\d{1,4}\.\d{1,4}\.\d{1,4})" if settings.js_runtime == "node" else rb"deno (\d{1,4}\.\d{1,4}\.\d{1,4})"
            match = re.match(pattern + rb"(?:\s|$)", version_result.stdout)
            if match:
                runtime_version = match[1].decode("ascii")
                runtime_supported = tuple(map(int, runtime_version.split("."))) >= minimum
        except (OSError, subprocess.SubprocessError):
            pass
    try:
        # Load the same packaged resources used by yt-dlp, not merely dist-info.
        from yt_dlp_ejs.yt import solver

        ejs_resources_readable = bool(solver.core() and solver.lib())
    except Exception:  # A missing or broken optional package is diagnostic only.
        ejs_resources_readable = False
    return {
        "runtimeVersion": runtime_version,
        "runtimeSupported": runtime_supported,
        "ejsResourcesReadable": ejs_resources_readable,
    }


def capabilities(settings: Settings | None = None) -> dict[str, Any]:
    """Engine diagnostics for /api/v1/capabilities and /api/health."""
    settings = settings or get_settings()
    try:
        from yt_dlp.version import __version__ as ytdlp_version
    except Exception:  # pragma: no cover
        ytdlp_version = None
    ejs_version = None
    try:
        from importlib.metadata import version

        ejs_version = version("yt-dlp-ejs")
    except Exception:  # pragma: no cover
        ejs_version = None
    return {
        "engine": "yt-dlp",
        "engineVersion": ytdlp_version,
        "ejsVersion": ejs_version,
        "ffmpeg": bool(settings.ffmpeg),
        "ffprobe": bool(settings.ffprobe),
        "jsRuntime": settings.js_runtime,
        "youtubeRuntime": youtube_runtime_health(settings),
        "maxHeight": settings.max_height,
        "maxDurationSeconds": settings.max_duration_seconds,
        "maxFilesizeBytes": settings.max_filesize_bytes,
        "maxPlaylistItems": settings.max_playlist_items,
        "extraHostsEnabled": len(settings.extra_hosts),
        # Enables TLS-fingerprint impersonation for extractors that need it
        # (Instagram signed-out access). Purely a client-fingerprint setting.
        "impersonation": _curl_cffi_available(),
        "platformExtractors": platform_extractor_health(),
    }
