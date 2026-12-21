from __future__ import annotations

import dataclasses
from datetime import datetime, timezone

import pytest

from media_core import urlguard
from media_core.config import Settings
from media_core.errors import ErrorCode, MediaError
from media_core.platforms import ValidatedUrl, normalize_url
from media_core.platforms import Platform


PUBLIC_DNS = {
    "youtube.com": "142.250.72.14",
    "www.youtube.com": "142.250.72.14",
    "m.youtube.com": "142.250.72.14",
    "youtu.be": "142.250.72.14",
    "instagram.com": "157.240.22.63",
    "www.instagram.com": "157.240.22.63",
    "pinterest.com": "151.101.0.84",
    "www.pinterest.com": "151.101.0.84",
    "pin.it": "151.101.0.84",
    "api.pinterest.com": "151.101.0.84",
    "de.pinterest.com": "151.101.0.84",
    "pinterest.co.uk": "151.101.0.84",
    "facebook.com": "157.240.22.35",
    "www.facebook.com": "157.240.22.35",
    "m.facebook.com": "157.240.22.35",
    "web.facebook.com": "157.240.22.35",
    "fb.watch": "157.240.22.35",
    "scontent.xx.fbcdn.net": "157.240.22.35",
    "video.xx.fbcdn.net": "157.240.22.35",
    "linkedin.com": "108.174.10.10",
    "www.linkedin.com": "108.174.10.10",
    "media.licdn.com": "108.174.10.10",
    "static.licdn.com": "108.174.10.10",
    "lnkd.in": "108.174.10.10",
    "tiktok.com": "23.40.24.17",
    "www.tiktok.com": "23.40.24.17",
    "m.tiktok.com": "23.40.24.17",
    "vm.tiktok.com": "23.40.24.17",
    "media.example.com": "93.184.216.34",
    # Hosts that answer with a non-public address (DNS rebinding style).
    "intranet.youtube.com": "10.0.0.7",
    "metadata.pinterest.com": "169.254.169.254",
    "loopback.instagram.com": "127.0.0.1",
}


@pytest.fixture(autouse=True)
def deterministic_dns(monkeypatch):
    """Never touch the network in unit tests: resolve from a fixed table."""

    def fake_resolve(host: str, port: int):
        if host in PUBLIC_DNS:
            return [PUBLIC_DNS[host]]
        raise MediaError(ErrorCode.INVALID_URL, detail=f"dns failure for {host} (test)")

    monkeypatch.setattr(urlguard, "_resolve", fake_resolve)
    return fake_resolve


@pytest.fixture
def settings(tmp_path) -> Settings:
    base = Settings.from_env()
    return dataclasses.replace(base, storage_root=tmp_path / "jobs", extra_hosts=("media.example.com",))


@pytest.fixture
def settings_no_ffmpeg(settings: Settings) -> Settings:
    return dataclasses.replace(settings, ffmpeg=None, ffprobe=None)


@pytest.fixture
def validated(settings):
    return ValidatedUrl(
        platform=Platform.YOUTUBE,
        url="https://www.youtube.com/watch?v=abcdefghijk",
        kind="video",
        original="https://www.youtube.com/watch?v=abcdefghijk",
    )


@pytest.fixture
def job_dir(tmp_path, settings):
    directory = settings.storage_root / "job-test"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


SAMPLE_INFO = {
    "id": "abcdefghijk",
    "title": "Test Video <script>alert(1)</script> \x07control",
    "uploader": "Test Channel",
    "duration": 212,
    "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk",
    "thumbnail": "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg",
    "extractor_key": "Youtube",
    "_type": "video",
    "formats": [
        {"format_id": "137", "ext": "mp4", "vcodec": "avc1.640028", "acodec": "none", "height": 1080, "width": 1920, "fps": 30, "filesize": 40_000_000, "tbr": 4000},
        {"format_id": "248", "ext": "webm", "vcodec": "vp9", "acodec": "none", "height": 1080, "width": 1920, "fps": 30, "filesize_approx": 30_000_000, "tbr": 3000},
        {"format_id": "136", "ext": "mp4", "vcodec": "avc1.4d401f", "acodec": "none", "height": 720, "width": 1280, "fps": 30, "filesize": 20_000_000, "tbr": 2000},
        {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 128, "filesize": 3_000_000},
        {"format_id": "251", "ext": "webm", "vcodec": "none", "acodec": "opus", "abr": 160, "filesize_approx": 4_000_000},
        {"format_id": "18", "ext": "mp4", "vcodec": "avc1.42001E", "acodec": "mp4a.40.2", "height": 360, "width": 640, "fps": 30, "filesize": 6_000_000},
        {"format_id": "sb0", "ext": "mhtml", "vcodec": "none", "acodec": "none"},
    ],
}


@pytest.fixture
def sample_info():
    import copy

    return copy.deepcopy(SAMPLE_INFO)
