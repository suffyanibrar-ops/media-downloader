"""Deterministic Instagram adapter regressions; not live-provider evidence."""
from __future__ import annotations

import pytest

from media_core import extractors
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import InstagramAdapter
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
