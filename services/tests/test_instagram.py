"""Deterministic Instagram adapter regressions; not live-provider evidence."""
from __future__ import annotations

import dataclasses

import pytest
from yt_dlp import YoutubeDL

from media_core import extractors
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import InstagramAdapter, _install_instagram_extractor
from media_core.opengraph import looks_like_login_wall
from media_core.platforms import Platform, ValidatedUrl

POST_URL = "https://www.instagram.com/p/DE3I3_Vyg6X/"


def validated() -> ValidatedUrl:
    return ValidatedUrl(Platform.INSTAGRAM, POST_URL, "post", POST_URL)


def no_video_error(adapter: InstagramAdapter) -> MediaError:
    return adapter._map_error(
        "ERROR: [Instagram] DE3I3_Vyg6X: There is no video in this post",
        extractors._CaptureLogger(),
    )


def test_photo_post_uses_public_open_graph_image_when_ytdlp_reports_no_video(monkeypatch, settings):
    adapter = InstagramAdapter()

    def no_video(*_args, **_kwargs):
        raise no_video_error(adapter)

    monkeypatch.setattr(adapter, "probe_info", no_video)
    calls: list[str] = []

    def public_page(url, **_kwargs):
        calls.append(url)
        return POST_URL, """
            <html><head>
              <title>Public photo post</title>
              <meta property="og:title" content="A public photo">
              <meta property="og:image" content="https://scontent.cdninstagram.com/public-photo.jpg">
              <meta property="og:image:width" content="1080">
              <meta property="og:image:height" content="1350">
            </head></html>
        """

    monkeypatch.setattr(extractors, "fetch_public_page", public_page)
    media = adapter.extract(validated(), settings)

    assert calls == [POST_URL]
    assert media["kind"] == "image"
    assert media["extractor"] == "OpenGraph"
    assert media["formats"][0]["kind"] == "image"
    assert media["formats"][0]["width"] == 1080
    assert media["formats"][0]["height"] == 1350


def test_instagram_login_title_is_a_wall_even_without_a_login_url():
    html = """
        <html><head>
          <title>Login • Instagram</title>
          <meta property="og:image" content="https://scontent.cdninstagram.com/login-image.jpg">
        </head></html>
    """
    assert looks_like_login_wall(html, POST_URL, "instagram")


def test_no_video_photo_error_has_accessible_media_message():
    adapter = InstagramAdapter()
    error = no_video_error(adapter)
    assert error.code == ErrorCode.UNSUPPORTED_CONTENT
    assert "accessible media" in error.message
    assert adapter._should_try_open_graph(error)


def test_instagram_fallback_never_treats_a_login_page_image_as_post_media(monkeypatch, settings):
    adapter = InstagramAdapter()

    def no_video(*_args, **_kwargs):
        raise no_video_error(adapter)

    monkeypatch.setattr(adapter, "probe_info", no_video)
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda *_args, **_kwargs: (
            POST_URL,
            """<html><head><title>Login • Instagram</title>
            <meta property="og:image" content="https://scontent.cdninstagram.com/login-image.jpg">
            </head></html>""",
        ),
    )

    with pytest.raises(MediaError) as excinfo:
        adapter.extract(validated(), settings)
    assert excinfo.value.code == ErrorCode.LOGIN_REQUIRED
    assert "never use accounts" in excinfo.value.message


def _parsed_instagram_product(media_type: int, typename: str) -> dict:
    """Exercise the pinned extractor parser without making a network request."""
    from yt_dlp import YoutubeDL

    product = {
        "pk": 123456789,
        "media_type": media_type,
        "product_type": "feed",
        "__typename": typename,
        "image_versions2": {
            "candidates": [
                {
                    "url": "https://scontent.cdninstagram.com/public-photo.jpg",
                    "width": 1080,
                    "height": 1350,
                }
            ]
        },
    }
    with YoutubeDL({"quiet": True}) as ydl:
        _install_instagram_extractor(ydl)
        extractor = ydl.get_info_extractor("Instagram")
        return extractor._extract_product_media(product)


def test_instagram_photo_candidate_becomes_a_real_image_format():
    info = _parsed_instagram_product(1, "GraphImage")

    assert info["sourceMediaType"] == 1
    assert info["_source"] == "extractor-image"
    assert info["formats"] == [
        {
            "format_id": "image-0",
            "url": "https://scontent.cdninstagram.com/public-photo.jpg",
            "ext": "jpg",
            "width": 1080,
            "height": 1350,
            "vcodec": None,
            "acodec": None,
            "protocol": "https",
        }
    ]


def test_instagram_photo_preserves_source_order_when_dimensions_are_missing():
    product = {
        "pk": "123",
        "media_type": 1,
        "image_versions2": {
            "candidates": [
                {"url": "https://scontent.cdninstagram.com/full.jpg"},
                {"url": "https://scontent.cdninstagram.com/medium.jpg"},
                {"url": "https://scontent.cdninstagram.com/small.jpg"},
            ]
        },
    }
    with YoutubeDL({"quiet": True}) as ydl:
        _install_instagram_extractor(ydl)
        info = ydl.get_info_extractor("Instagram")._extract_product_media(product)

    assert info["formats"] == [
        {
            "format_id": "image-0",
            "url": "https://scontent.cdninstagram.com/full.jpg",
            "ext": "jpg",
            "width": None,
            "height": None,
            "vcodec": None,
            "acodec": None,
            "protocol": "https",
        },
        {
            "format_id": "image-1",
            "url": "https://scontent.cdninstagram.com/medium.jpg",
            "ext": "jpg",
            "width": None,
            "height": None,
            "vcodec": None,
            "acodec": None,
            "protocol": "https",
        },
        {
            "format_id": "image-2",
            "url": "https://scontent.cdninstagram.com/small.jpg",
            "ext": "jpg",
            "width": None,
            "height": None,
            "vcodec": None,
            "acodec": None,
            "protocol": "https",
        },
    ]
    assert info["thumbnails"][0]["url"].endswith("small.jpg")


def test_instagram_video_thumbnail_is_never_promoted_to_an_image_format():
    info = _parsed_instagram_product(2, "GraphVideo")

    assert info["sourceMediaType"] == 2
    assert info["formats"] == []
    assert "_source" not in info
    assert info["thumbnails"][0]["url"].endswith("public-photo.jpg")


def test_instagram_photo_extraction_uses_candidate_not_open_graph(monkeypatch, settings):
    adapter = InstagramAdapter()
    info = {
        **_parsed_instagram_product(1, "GraphImage"),
        "title": "Public photo",
        "webpage_url": POST_URL,
        "extractor_key": "Instagram",
    }

    def probe(_item, _settings, *, extra):
        assert extra["ignore_no_formats_error"] is True
        return info

    monkeypatch.setattr(adapter, "_probe_raw", probe)
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda *_args, **_kwargs: pytest.fail("typed photo candidates must not need Open Graph"),
    )

    media = adapter.extract(validated(), settings)

    assert media["kind"] == "image"
    assert media["extractor"] == "Instagram"
    assert media["formats"][0]["kind"] == "image"
    assert media["formats"][0]["width"] == 1080
    assert media["formats"][0]["height"] == 1350


def test_instagram_unavailable_video_uses_fallback_not_its_thumbnail(monkeypatch, settings):
    adapter = InstagramAdapter()
    info = {
        **_parsed_instagram_product(2, "GraphVideo"),
        "title": "Unavailable video",
        "webpage_url": POST_URL,
        "extractor_key": "Instagram",
    }
    monkeypatch.setattr(adapter, "_probe_raw", lambda *_args, **_kwargs: info)
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda url, **_kwargs: (
            url,
            """<html><head><meta property="og:image"
            content="https://scontent.cdninstagram.com/public-page-image.jpg">
            </head></html>""",
        ),
    )

    media = adapter.extract(validated(), settings)

    assert media["extractor"] == "OpenGraph"
    assert media["formats"][0]["selector"] == "og-0"
    assert media["formats"][0]["selector"] != "image-0"


def test_instagram_selected_photo_candidate_is_downloaded_and_verified(
    monkeypatch, settings_no_ffmpeg, tmp_path
):
    adapter = InstagramAdapter()
    info = {
        **_parsed_instagram_product(1, "GraphImage"),
        "title": "Public photo",
        "webpage_url": POST_URL,
        "extractor_key": "Instagram",
    }
    monkeypatch.setattr(adapter, "_probe_raw", lambda *_args, **_kwargs: info)
    calls: list[str] = []
    payload = b"\xff\xd8\xff\xe0" + b"deterministic-instagram-photo" * 32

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
            "width": 1080,
            "height": 1350,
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
    job_dir = tmp_path / "instagram-job"
    job_dir.mkdir()
    media = adapter.extract(validated(), verified_settings)
    option = media["formats"][0]

    outcome = adapter.download(
        validated(),
        option["id"],
        None,
        job_dir,
        verified_settings,
        lambda event: None,
    )

    assert calls == ["https://scontent.cdninstagram.com/public-photo.jpg"]
    assert outcome.stored_path.read_bytes() == payload
    assert outcome.mime_type == "image/jpeg"
    assert outcome.output_info["verified"] is True
    assert outcome.size_bytes == len(payload)
