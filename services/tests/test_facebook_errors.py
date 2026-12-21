"""Deterministic Facebook diagnostics and short-link resolver regressions."""
from __future__ import annotations

import pytest

from media_core import extractors, pipeline
from media_core.errors import ErrorCode, MediaError, map_extractor_error
from media_core.extractors import FacebookAdapter, YtDlpAdapter
from media_core.platforms import Platform, ValidatedUrl

POST_URL = "https://www.facebook.com/nasa/posts/pfbid0AbCdEf12345/"
PHOTO_URL = "https://www.facebook.com/photo/?fbid=1580109494162175&set=a.123"
VIDEO_URL = "https://www.facebook.com/watch/?v=10153231379946729"


def validated(url: str = POST_URL, kind: str = "post") -> ValidatedUrl:
    return ValidatedUrl(Platform.FACEBOOK, url, kind, url)


@pytest.mark.parametrize(
    ("raw", "url", "kind", "expected", "retryable"),
    [
        ("ERROR: [facebook] This post was deleted.", POST_URL, "post", ErrorCode.FACEBOOK_POST_DELETED, False),
        ("ERROR: [facebook] This content is private.", POST_URL, "post", ErrorCode.FACEBOOK_CONTENT_PRIVATE, False),
        ("ERROR: [facebook] Login required to continue.", POST_URL, "post", ErrorCode.FACEBOOK_LOGIN_REQUIRED, False),
        ("ERROR: [facebook] HTTP Error 429: Too Many Requests", POST_URL, "post", ErrorCode.FACEBOOK_RATE_LIMITED, True),
        ("ERROR: [facebook] Unable to download webpage: TLS connection closed", POST_URL, "post", ErrorCode.FACEBOOK_TEMPORARY_ERROR, True),
        ("ERROR: [facebook] HTTP Error 404: Not Found", POST_URL, "post", ErrorCode.FACEBOOK_MEDIA_NOT_FOUND, False),
        ("ERROR: [facebook] Video unavailable", VIDEO_URL, "video", ErrorCode.FACEBOOK_MEDIA_NOT_FOUND, False),
        ("ERROR: [facebook] No video formats found!", PHOTO_URL, "post", ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED, False),
        ("ERROR: [facebook] No video formats found!", VIDEO_URL, "video", ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED, False),
        ("ERROR: [facebook] No video formats found!", POST_URL, "post", ErrorCode.UNSUPPORTED_MEDIA_TYPE, False),
        ("ERROR: [facebook] completely unexpected engine failure", POST_URL, "post", ErrorCode.EXTRACTION_ENGINE_ERROR, False),
    ],
)
def test_facebook_error_classification(raw, url, kind, expected, retryable):
    original = map_extractor_error(raw)
    mapped = FacebookAdapter()._classify_error(original, validated(url, kind))
    assert mapped.code == expected
    assert mapped.retryable is retryable
    assert raw in (mapped.detail or "")
    assert "detail" not in mapped.to_public_dict()


def test_extractor_login_redirect_is_not_misclassified_as_photo_failure():
    raw = (
        "ERROR: [facebook] No video formats found!\n"
        "--- extractor log ---\n"
        "[debug] GET https://www.facebook.com/login/?next=%2Fphoto.php%3Ffbid%3D1587644152730955"
    )
    mapped = FacebookAdapter()._classify_error(
        MediaError(ErrorCode.EXTRACTOR_FAILURE, detail=raw),
        validated(PHOTO_URL, "post"),
    )
    assert mapped.code == ErrorCode.FACEBOOK_LOGIN_REQUIRED
    assert mapped.retryable is False
    assert "detail" not in mapped.to_public_dict()


def test_login_url_in_photo_query_is_not_a_redirect_wall():
    raw = "No video formats found; source=https://www.facebook.com/photo/?next=https://www.facebook.com/login/"
    mapped = FacebookAdapter()._classify_error(
        MediaError(ErrorCode.EXTRACTOR_FAILURE, detail=raw),
        validated(PHOTO_URL, "post"),
    )
    assert mapped.code == ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED


def test_numeric_id_containing_404_is_not_http_evidence():
    error = MediaError(ErrorCode.EXTRACTOR_FAILURE, detail="GET /nasa/posts/pfbid404AbCdEf failed unexpectedly")
    mapped = FacebookAdapter()._classify_error(error, validated())
    assert mapped.code == ErrorCode.EXTRACTION_ENGINE_ERROR


def test_unknown_404_is_not_reported_as_deleted():
    mapped = FacebookAdapter()._classify_error(
        MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail="short-link HTTP 404"),
        validated(),
    )
    assert mapped.code == ErrorCode.FACEBOOK_MEDIA_NOT_FOUND
    assert mapped.code != ErrorCode.FACEBOOK_POST_DELETED
    assert "availability remains unknown" in mapped.message
    assert "deleted" not in mapped.message.lower()


def test_generic_unavailable_message_does_not_trigger_deleted_classification():
    # The generic public message contains "may have been deleted"; that is not
    # evidence and must not activate the explicit-deletion branch.
    error = MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail="upstream response was ambiguous")
    mapped = FacebookAdapter()._classify_error(error, validated())
    assert mapped.code != ErrorCode.FACEBOOK_POST_DELETED


def test_non_facebook_failures_keep_their_existing_codes():
    adapter = FacebookAdapter()
    for code in (ErrorCode.FORMAT_UNAVAILABLE, ErrorCode.FFMPEG_FAILURE, ErrorCode.STORAGE_LIMIT, ErrorCode.JOB_CANCELLED):
        error = MediaError(code, detail="deterministic")
        assert adapter._classify_error(error, validated(VIDEO_URL, "video")) is error


def test_share_tls_failure_is_retryable_link_resolution_failure(monkeypatch, settings):
    url = validated("https://www.facebook.com/share/p/1Mgke8vaG8/")

    def fail_resolve(*args, **kwargs):
        raise MediaError(ErrorCode.SERVICE_UNAVAILABLE, detail="GET: SSLZeroReturnError: TLS EOF", retryable=True)

    monkeypatch.setattr(extractors, "resolve_redirects", fail_resolve)
    with pytest.raises(MediaError) as excinfo:
        FacebookAdapter().extract(url, settings)
    assert excinfo.value.code == ErrorCode.LINK_RESOLUTION_FAILED
    assert excinfo.value.retryable is True
    assert excinfo.value.http_status == 502


def test_short_link_404_does_not_claim_the_facebook_post_was_deleted(monkeypatch, settings):
    url = validated("https://fb.watch/abc123XYZ/", "video")
    monkeypatch.setattr(
        extractors,
        "resolve_redirects",
        lambda *args, **kwargs: (_ for _ in ()).throw(MediaError(ErrorCode.CONTENT_UNAVAILABLE, detail="short-link HTTP 404")),
    )
    with pytest.raises(MediaError) as excinfo:
        FacebookAdapter().extract(url, settings)
    assert excinfo.value.code == ErrorCode.LINK_RESOLUTION_FAILED
    assert excinfo.value.code != ErrorCode.FACEBOOK_POST_DELETED


def test_fb_watch_uses_canonical_url_for_extraction_and_download_resolution(monkeypatch, settings):
    short = validated("https://fb.watch/abc123XYZ/", "video")
    watch = validated(VIDEO_URL, "video")
    calls: list[str] = []

    def resolve(url, **kwargs):
        calls.append(url)
        return VIDEO_URL

    monkeypatch.setattr(extractors, "resolve_redirects", resolve)
    monkeypatch.setattr(
        YtDlpAdapter,
        "probe_info",
        lambda self, item, st, *, extra=None: {
            "id": "10153231379946729",
            "title": "Public Watch video",
            "webpage_url": VIDEO_URL,
            "formats": [{"format_id": "hd", "url": "https://video.xx.fbcdn.net/public.mp4", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"}],
        },
    )
    adapter = FacebookAdapter()
    media = adapter.extract(short, settings)
    assert media["resolvedUrl"] == VIDEO_URL
    assert media["webpageUrl"] == VIDEO_URL
    assert adapter._resolve_public_url(short, settings).url == watch.url
    assert calls == [short.url, short.url]


def test_canonical_resolution_is_exposed_without_replacing_original_source(monkeypatch, settings):
    share = validated("https://www.facebook.com/share/p/1Mgke8vaG8/")
    monkeypatch.setattr(extractors, "resolve_redirects", lambda url, **kwargs: POST_URL)
    monkeypatch.setattr(
        YtDlpAdapter,
        "probe_info",
        lambda self, item, st, *, extra=None: {
            "title": "Public post",
            "webpage_url": POST_URL,
            "formats": [{"format_id": "image", "url": "https://scontent.xx.fbcdn.net/public.jpg", "ext": "jpg"}],
        },
    )
    adapter = FacebookAdapter()
    monkeypatch.setattr(pipeline, "normalize_url", lambda raw, st: share)
    monkeypatch.setattr(pipeline, "get_adapter", lambda platform: adapter)
    media = pipeline.extract_media(share.url, settings)
    assert media["resolvedUrl"] == POST_URL
    assert media["sourceUrl"] == share.url
