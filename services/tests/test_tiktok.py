"""Deterministic TikTok routing regressions; not live-provider evidence."""
from __future__ import annotations

import pytest

from media_core.errors import ErrorCode, MediaError
from media_core.extractors import TikTokAdapter, get_adapter
from media_core.pipeline import platform_extractor_health
from media_core.platforms import Platform, detect_platform, normalize_url

ORIGINAL = "https://www.tiktok.com/@tiktok/video/7509169947533184287"
CANONICAL = "https://www.tiktok.com/@tiktok/video/7509169947533184287/"


@pytest.mark.parametrize(
    "raw",
    [
        ORIGINAL,
        f"{ORIGINAL}/",
        f"{ORIGINAL}?is_from_webapp=1&sender_device=pc",
        ORIGINAL.replace("www.tiktok.com", "m.tiktok.com"),
    ],
)
def test_public_tiktok_video_urls_are_normalized(settings, raw):
    result = normalize_url(raw, settings)
    assert result.platform is Platform.TIKTOK
    assert result.kind == "video"
    assert result.url == CANONICAL
    assert result.original == raw


@pytest.mark.parametrize(
    "raw",
    [
        "https://www.tiktok.com/@tiktok",
        "https://www.tiktok.com/@tiktok/live",
        "https://www.tiktok.com/@tiktok/photo/7509169947533184287",
        "https://www.tiktok.com/@tiktok/video/not-a-number",
        "https://vm.tiktok.com/ZMRshort/",
        "https://www.tiktok.com/t/ZTRshort/",
    ],
)
def test_non_single_video_tiktok_urls_stay_rejected(settings, raw):
    with pytest.raises(MediaError) as caught:
        normalize_url(raw, settings)
    assert caught.value.code == ErrorCode.UNSUPPORTED_CONTENT


def test_tiktok_lookalike_hosts_are_not_allowlisted(settings):
    host = "www.tiktok.com.evil.example"
    assert detect_platform(host, settings) is None
    with pytest.raises(MediaError) as caught:
        normalize_url(ORIGINAL.replace("www.tiktok.com", host), settings)
    assert caught.value.code == ErrorCode.UNSUPPORTED_PLATFORM


def test_tiktok_uses_its_maintained_adapter_and_health_entry():
    adapter = get_adapter(Platform.TIKTOK)
    assert isinstance(adapter, TikTokAdapter)
    assert adapter.platform is Platform.TIKTOK
    health = platform_extractor_health()["tiktok"]
    assert health["available"] is True
    assert health["resolvedKeys"] == ["TikTok"]
