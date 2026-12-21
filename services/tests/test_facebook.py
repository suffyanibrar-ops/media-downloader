"""Facebook public-share regressions; all network boundaries are deterministic."""
from __future__ import annotations

import copy
import dataclasses
from pathlib import Path

import pytest

from media_core import extractors
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import FacebookAdapter, YtDlpAdapter
from media_core.formats import build_formats
from media_core.platforms import Platform, ValidatedUrl

SHARE_URL = "https://www.facebook.com/share/p/1Mgke8vaG8/"
POST_URL = (
    "https://www.facebook.com/nasa/posts/"
    "pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl/"
)
LOGIN_URL = "https://www.facebook.com/login/?next=%2Fshare%2Fp%2F1Mgke8vaG8%2F"


@pytest.fixture
def share_url() -> ValidatedUrl:
    return ValidatedUrl(Platform.FACEBOOK, SHARE_URL, "post", SHARE_URL)


def _info() -> dict:
    return {
        "id": "pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl",
        "title": "Public Facebook post",
        "webpage_url": POST_URL,
        "formats": [
            {
                "format_id": "hd",
                "url": "https://video.xx.fbcdn.net/public-post.mp4",
                "ext": "mp4",
                "vcodec": "avc1",
                "acodec": "mp4a",
                "width": 640,
                "height": 360,
            }
        ],
    }


def _canonical_redirect(monkeypatch, target: str = POST_URL) -> None:
    def resolve(url, is_allowed_host, max_hops=5, stop_when=None):
        assert url == SHARE_URL
        assert is_allowed_host("www.facebook.com")
        assert not is_allowed_host("www.pinterest.com")
        assert not is_allowed_host("evil.example")
        if stop_when is not None:
            stop_when(target)
        return target

    monkeypatch.setattr(extractors, "resolve_redirects", resolve, raising=False)


def test_public_share_redirect_is_used_for_extraction(monkeypatch, settings, share_url):
    _canonical_redirect(monkeypatch)
    seen: list[str] = []

    def fake_probe(self, validated, settings, *, extra=None):
        seen.append(validated.url)
        return copy.deepcopy(_info())

    monkeypatch.setattr(YtDlpAdapter, "probe_info", fake_probe)
    media = FacebookAdapter().extract(share_url, settings)

    assert seen == [POST_URL]
    assert media["title"] == "Public Facebook post"


def test_login_redirect_remains_a_refusal(monkeypatch, settings, share_url):
    _canonical_redirect(monkeypatch, LOGIN_URL)
    monkeypatch.setattr(
        YtDlpAdapter,
        "probe_info",
        lambda *args, **kwargs: pytest.fail("a login redirect must not reach media extraction"),
    )

    with pytest.raises(MediaError) as excinfo:
        FacebookAdapter().extract(share_url, settings)
    assert excinfo.value.code == ErrorCode.FACEBOOK_LOGIN_REQUIRED


def test_selected_download_uses_the_same_canonical_post(monkeypatch, settings_no_ffmpeg, share_url, tmp_path):
    _canonical_redirect(monkeypatch)
    monkeypatch.setattr(
        YtDlpAdapter,
        "probe_info",
        lambda self, validated, settings, *, extra=None: copy.deepcopy(_info()),
    )
    seen: list[str] = []

    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None, entry=None):
        seen.append(validated.url)
        path = Path(str(dest).replace("%(ext)s", "mp4"))
        path.write_bytes(b"deterministic-video")
        return path

    monkeypatch.setattr(FacebookAdapter, "_fetch", fake_fetch)
    monkeypatch.setattr(
        extractors,
        "describe",
        lambda path, settings: {
            "verified": True,
            "sizeBytes": path.stat().st_size,
            "hasVideo": True,
            "hasAudio": True,
            "durationSeconds": None,
        },
    )
    verified_settings = dataclasses.replace(
        settings_no_ffmpeg,
        ffmpeg="/test/ffmpeg",
        ffprobe="/test/ffprobe",
    )
    option_id = build_formats(_info(), verified_settings)[0]["id"]
    job_dir = tmp_path / "facebook-job"
    job_dir.mkdir()

    outcome = FacebookAdapter().download(
        share_url,
        option_id,
        None,
        job_dir,
        verified_settings,
        lambda event: None,
    )

    assert seen == [POST_URL]
    assert outcome.stored_path.read_bytes() == b"deterministic-video"


def test_share_without_redirect_keeps_public_metadata_fallback(monkeypatch, settings, share_url):
    _canonical_redirect(monkeypatch, SHARE_URL)

    def no_video(self, validated, settings, *, extra=None):
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="no supported video extractor")

    monkeypatch.setattr(YtDlpAdapter, "probe_info", no_video)
    fetched: list[str] = []

    def public_page(url, timeout, *, is_allowed_host):
        assert is_allowed_host("www.facebook.com")
        assert not is_allowed_host("evil.example")
        fetched.append(url)
        return url, """<html><head>
            <meta property="og:title" content="Public shared image">
            <meta property="og:image" content="https://scontent.xx.fbcdn.net/shared-image.jpg">
            <meta property="og:image:width" content="1200">
            <meta property="og:image:height" content="800">
            </head></html>"""

    monkeypatch.setattr(extractors, "fetch_public_page", public_page)
    media = FacebookAdapter().extract(share_url, settings)

    assert fetched == [SHARE_URL]
    assert media["kind"] == "image"
    assert media["formats"][0]["width"] == 1200


def test_canonical_post_does_not_trigger_share_resolution(monkeypatch, settings):
    validated = ValidatedUrl(Platform.FACEBOOK, POST_URL, "post", POST_URL)
    monkeypatch.setattr(
        extractors,
        "resolve_redirects",
        lambda *args, **kwargs: pytest.fail("canonical posts must not be probed as share links"),
        raising=False,
    )
    monkeypatch.setattr(
        YtDlpAdapter,
        "probe_info",
        lambda self, item, settings, *, extra=None: copy.deepcopy(_info()),
    )

    media = FacebookAdapter().extract(validated, settings)
    assert media["title"] == "Public Facebook post"
