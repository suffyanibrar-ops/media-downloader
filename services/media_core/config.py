"""Central runtime configuration. Everything is env-driven and allowlisted.

No user input ever reaches these values: the API/worker only passes URLs,
job directories and server-generated format selectors to the core.
"""
from __future__ import annotations

import os
import re
import shutil
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _env_int(name: str, default: int, minimum: int = 1, maximum: int = 2**31 - 1) -> int:
    """Read a bounded decimal integer; malformed values never disable safeguards."""
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        value = int(raw.strip(), 10)
    except ValueError:
        return default
    return min(max(value, minimum), maximum)


def _owner_copy_authorities() -> tuple[str, ...]:
    authorities = []
    for entry in os.environ.get("MEDIA_OWNER_COPY_HOSTS", "").split(","):
        match = re.fullmatch(r"([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?", entry.strip().lower())
        if not match:
            continue
        host = match[1].rstrip(".")
        port = int(match[2] or 443)
        if "." not in host or host.startswith(".") or ".." in host or port > 65535:
            continue
        if re.search(r"(?:^|\.)(?:youtube\.com|youtu\.be|googlevideo\.com|google[^.]*\.com)$", host):
            continue
        authorities.append(host if port == 443 else f"{host}:{port}")
    return tuple(dict.fromkeys(authorities))


def _find_binary(name: str, env_var: str) -> str | None:
    explicit = os.environ.get(env_var)
    if explicit:
        path = Path(explicit)
        if path.is_file() and os.access(path, os.X_OK):
            return str(path)
    runtime_dir = Path(os.environ.get("MEDIA_RUNTIME_DIR", str(REPO_ROOT / ".runtime")))
    candidate = runtime_dir / "bin" / name
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return str(candidate)
    return shutil.which(name)


def _find_js_runtime(preferred: str, explicit: str | None) -> tuple[str | None, str | None]:
    """Return (runtime_name, executable_path)."""
    order = [preferred] + [rt for rt in ("node", "deno") if rt != preferred]
    for runtime in order:
        if runtime not in ("node", "deno"):
            continue
        env_path = explicit if runtime == preferred and explicit else os.environ.get(f"MEDIA_{runtime.upper()}_PATH")
        if env_path and Path(env_path).is_file() and os.access(env_path, os.X_OK):
            return runtime, env_path
        found = shutil.which(runtime)
        if found:
            return runtime, found
    return None, None


@dataclass(frozen=True)
class Settings:
    storage_root: Path
    ffmpeg: str | None
    ffprobe: str | None
    js_runtime: str | None
    js_runtime_path: str | None
    max_height: int
    max_duration_seconds: int
    max_filesize_bytes: int
    max_playlist_items: int
    extract_timeout_seconds: int
    download_timeout_seconds: int
    merge_timeout_seconds: int
    job_ttl_seconds: int
    socket_timeout_seconds: int
    retries: int
    extractor_retries: int
    fragment_retries: int
    extra_hosts: tuple[str, ...]
    owner_copy_hosts: tuple[str, ...] = ()

    @property
    def has_ffmpeg(self) -> bool:
        return bool(self.ffmpeg and self.ffprobe)

    @property
    def has_js_runtime(self) -> bool:
        return bool(self.js_runtime)

    @classmethod
    def from_env(cls) -> "Settings":
        preferred_runtime = os.environ.get("MEDIA_JS_RUNTIME", "node").strip().lower() or "node"
        runtime_name, runtime_path = _find_js_runtime(preferred_runtime, os.environ.get("MEDIA_JS_RUNTIME_PATH"))
        extra_hosts = tuple(
            host.strip().lower()
            for host in os.environ.get("MEDIA_EXTRA_HOSTS", "").split(",")
            if host.strip()
        )
        return cls(
            storage_root=Path(os.environ.get("MEDIA_STORAGE_DIR", str(REPO_ROOT / ".runtime" / "tmp" / "jobs"))),
            ffmpeg=_find_binary("ffmpeg", "MEDIA_FFMPEG_PATH"),
            ffprobe=_find_binary("ffprobe", "MEDIA_FFPROBE_PATH"),
            js_runtime=runtime_name,
            js_runtime_path=runtime_path,
            max_height=_env_int("MEDIA_MAX_HEIGHT", 2160, 1, 10_000),
            max_duration_seconds=_env_int("MEDIA_MAX_DURATION_SECONDS", 3600, 1, 604_800),
            max_filesize_bytes=_env_int("MEDIA_MAX_FILESIZE_BYTES", 1024 * 1024 * 1500, 1024, 100 * 1024**3),
            max_playlist_items=_env_int("MEDIA_MAX_PLAYLIST_ITEMS", 12, 1, 100),
            extract_timeout_seconds=_env_int("MEDIA_EXTRACT_TIMEOUT_SECONDS", 60, 1, 3_600),
            download_timeout_seconds=_env_int("MEDIA_DOWNLOAD_TIMEOUT_SECONDS", 900, 1, 86_400),
            merge_timeout_seconds=_env_int("MEDIA_MERGE_TIMEOUT_SECONDS", 300, 1, 86_400),
            job_ttl_seconds=_env_int("MEDIA_JOB_TTL_SECONDS", 900, 1, 604_800),
            socket_timeout_seconds=_env_int("MEDIA_SOCKET_TIMEOUT_SECONDS", 20, 1, 120),
            retries=_env_int("MEDIA_YTDLP_RETRIES", 2, 0, 10),
            extractor_retries=_env_int("MEDIA_YTDLP_EXTRACTOR_RETRIES", 1, 0, 5),
            fragment_retries=_env_int("MEDIA_YTDLP_FRAGMENT_RETRIES", 3, 0, 10),
            extra_hosts=extra_hosts,
            owner_copy_hosts=_owner_copy_authorities(),
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_env()
