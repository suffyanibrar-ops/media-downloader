"""Pinterest image-Pin regressions using deterministic public-page metadata."""
from __future__ import annotations

import dataclasses

import pytest

from media_core import extractors
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import PinterestAdapter
from media_core.opengraph import PageFetchError
from media_core.platforms import Platform, ValidatedUrl

PIN_URL = "https://www.pinterest.com/pin/397301998357859651/"
IMAGE_URL = "https://i.pinimg.com/originals/12/34/56/example.jpg"
PIN_HTML = f"""<!doctype html>
<html><head>
  <meta property="og:title" content="Example public image Pin">
  <meta property="og:description" content="A deterministic image-Pin fixture">
  <meta property="og:image" content="{IMAGE_URL}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="1600">
</head><body></body></html>"""


@pytest.fixture
def pinterest_url() -> ValidatedUrl:
    return ValidatedUrl(Platform.PINTEREST, PIN_URL, "pin", PIN_URL)


def _no_video_formats(*args, **kwargs):
    raise MediaError(
        ErrorCode.CONTENT_UNAVAILABLE,
        detail="ERROR: [Pinterest] 397301998357859651: No video formats found!",
    )


def _public_pin_page(monkeypatch, html: str = PIN_HTML) -> None:
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda url, timeout, **kwargs: (url, html),
    )


def test_image_pin_falls_back_to_public_page_metadata(monkeypatch, settings, pinterest_url):
    """A video-only yt-dlp result must not hide an image published by the Pin."""
    adapter = PinterestAdapter()
    monkeypatch.setattr(adapter, "probe_info", _no_video_formats)
    _public_pin_page(monkeypatch)

    media = adapter.extract(pinterest_url, settings)

    assert media["kind"] == "image"
    assert media["title"] == "Example public image Pin"
    assert len(media["formats"]) == 1
    option = media["formats"][0]
    assert option["kind"] == "image"
    assert option["selector"] == "og-0"
    assert option["width"] == 1200 and option["height"] == 1600


def test_selected_image_option_downloads_its_public_metadata_url(
    monkeypatch, settings_no_ffmpeg, pinterest_url, tmp_path
):
    """The format chosen in extraction must drive the later direct download."""
    adapter = PinterestAdapter()
    monkeypatch.setattr(adapter, "probe_info", _no_video_formats)
    _public_pin_page(monkeypatch)
    calls: list[str] = []
    payload = b"\xff\xd8\xff\xe0" + b"deterministic-jpeg" * 32

    def fake_download(url, job_dir, *, stem, expected_ext, settings, progress):
        calls.append(url)
        path = job_dir / f"{stem}.{expected_ext}"
        path.write_bytes(payload)
        progress({"stage": "downloading", "percent": 100.0, "downloadedBytes": len(payload)})
        return path

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    monkeypatch.setattr(
        extractors,
        "probe_image",
        lambda path, settings: {
            "verified": True,
            "width": 1200,
            "height": 1600,
            "sizeBytes": path.stat().st_size,
            "hasVideo": True,
            "hasAudio": False,
        },
    )
    verified_settings = dataclasses.replace(
        settings_no_ffmpeg,
        ffmpeg="/test/ffmpeg",
        ffprobe="/test/ffprobe",
    )
    job_dir = tmp_path / "pinterest-job"
    job_dir.mkdir()

    outcome = adapter.download(
        pinterest_url,
        "img-og-0",
        None,
        job_dir,
        verified_settings,
        lambda event: None,
    )

    assert calls == [IMAGE_URL]
    assert outcome.stored_path.read_bytes() == payload
    assert outcome.mime_type == "image/jpeg"
    assert outcome.container == "jpg"
    assert outcome.size_bytes == len(payload)


@pytest.mark.parametrize(
    "code",
    [ErrorCode.LOGIN_REQUIRED, ErrorCode.PRIVATE_CONTENT, ErrorCode.RATE_LIMITED, ErrorCode.TIMEOUT],
)
def test_definitive_or_transient_failures_do_not_fetch_page_again(
    monkeypatch, settings, pinterest_url, code
):
    adapter = PinterestAdapter()

    def fail(*args, **kwargs):
        raise MediaError(code, retryable=code in (ErrorCode.RATE_LIMITED, ErrorCode.TIMEOUT))

    monkeypatch.setattr(adapter, "probe_info", fail)
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda *args, **kwargs: pytest.fail("public-page fallback must not retry this failure"),
    )

    with pytest.raises(MediaError) as excinfo:
        adapter.extract(pinterest_url, settings)
    assert excinfo.value.code == code


@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [
        (401, ErrorCode.LOGIN_REQUIRED, False),
        (403, ErrorCode.CONTENT_UNAVAILABLE, False),
        (404, ErrorCode.CONTENT_UNAVAILABLE, False),
        (410, ErrorCode.CONTENT_UNAVAILABLE, False),
        (429, ErrorCode.RATE_LIMITED, True),
        (503, ErrorCode.SERVICE_UNAVAILABLE, True),
    ],
)
def test_public_page_http_failures_keep_their_meaning(
    monkeypatch, settings, pinterest_url, status, code, retryable
):
    adapter = PinterestAdapter()
    monkeypatch.setattr(adapter, "probe_info", _no_video_formats)

    def refuse(url, timeout, **kwargs):
        raise PageFetchError(f"HTTP {status}", status=status)

    monkeypatch.setattr(extractors, "fetch_public_page", refuse)
    with pytest.raises(MediaError) as excinfo:
        adapter.extract(pinterest_url, settings)

    assert excinfo.value.code == code
    assert excinfo.value.retryable is retryable


def test_public_page_unclassified_fetch_failure_preserves_diagnostic(monkeypatch, settings, pinterest_url):
    adapter = PinterestAdapter()
    monkeypatch.setattr(adapter, "probe_info", _no_video_formats)

    def refuse(url, timeout, **kwargs):
        raise PageFetchError("HTTP 400", status=400)

    monkeypatch.setattr(extractors, "fetch_public_page", refuse)
    with pytest.raises(MediaError) as excinfo:
        adapter.extract(pinterest_url, settings)

    assert excinfo.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert "public metadata fallback" in (excinfo.value.detail or "")
    assert "public page fetch failed (HTTP 400)" in (excinfo.value.detail or "")


def test_public_page_without_media_records_both_failure_stages(monkeypatch, settings, pinterest_url):
    adapter = PinterestAdapter()
    monkeypatch.setattr(adapter, "probe_info", _no_video_formats)
    _public_pin_page(
        monkeypatch,
        "<html><head><title>Public page without media</title></head><body></body></html>",
    )

    with pytest.raises(MediaError) as excinfo:
        adapter.extract(pinterest_url, settings)

    assert excinfo.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert "No video formats found" in (excinfo.value.detail or "")
    assert "public metadata fallback" in (excinfo.value.detail or "")
    assert "public page fetch succeeded for www.pinterest.com" in (excinfo.value.detail or "")
    assert "no usable Open Graph" in (excinfo.value.detail or "")


def test_no_video_error_has_an_accurate_pinterest_message(settings):
    adapter = PinterestAdapter()
    logger = extractors._CaptureLogger()
    error = adapter._map_error(
        "ERROR: [Pinterest] 397301998357859651: No video formats found!",
        logger,
    )
    assert error.code == ErrorCode.UNSUPPORTED_CONTENT
    assert "public metadata" in error.message
    assert adapter._should_try_open_graph(error)
