"""Open Graph fallback: parsing, sign-in wall detection and direct downloads.

All tests are fixture-based: no network access.
"""
from __future__ import annotations

import base64
import dataclasses
import json
import shutil
import subprocess

import pytest

from media_core import cli, extractors, ffmpeg, opengraph
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import LinkedInAdapter
from media_core.formats import build_formats
from media_core.normalize import normalize_media
from media_core.opengraph import (
    PageFetchError,
    build_info,
    download_direct,
    fetch_public_page,
    looks_like_login_wall,
    parse_page_metadata,
)
from media_core.platforms import Platform, ValidatedUrl

LINKEDIN_HTML = """
<!doctype html><html><head>
<title>FDA approves a new blood test | Bill Gates | 354 comments</title>
<meta property="og:title" content="FDA approves a new blood test to detect signs of Alzheimer\u2019s | Bill Gates | 354 comments" />
<meta property="og:description" content="A new blood test can detect early signs." />
<meta property="og:site_name" content="LinkedIn" />
<meta property="og:url" content="https://www.linkedin.com/feed/update/urn:li:activity:7501466755261820928" />
<meta property="og:image" content="https://media.licdn.com/dms/image/sync/v2/photo.jpg?e=1&amp;v=beta" />
<meta property="og:image:width" content="800" />
<meta property="og:image:height" content="464" />
<meta name="twitter:image" content="https://media.licdn.com/dms/image/sync/v2/twitter.jpg" />
</head><body></body></html>
"""

FACEBOOK_HTML = """
<!doctype html><html><head>
<meta property="og:type" content="video.other" />
<meta property="og:title" content="How to share with just friends. | Facebook" />
<meta property="og:description" content="How to share with just friends." />
<meta property="og:url" content="https://www.facebook.com/reel/10153231379946729/" />
<meta property="og:image" content="https://scontent.xx.fbcdn.net/v/t15/thumb.jpg" />
<meta property="og:video:url" content="https://video.xx.fbcdn.net/v/clip.mp4" />
<meta property="og:video:width" content="720" />
<meta property="og:video:height" content="1280" />
</head><body></body></html>
"""

JSON_LD_HTML = """
<!doctype html><html><head>
<title>Article</title>
<script type="application/ld+json">
{"@context": "https://schema.org", "@type": "NewsArticle",
 "image": [{"@type": "ImageObject", "contentUrl": "https://cdn.example.com/a.jpg", "width": 1200, "height": 630}],
 "video": {"@type": "VideoObject", "contentUrl": "https://cdn.example.com/v.mp4", "width": 1920, "height": 1080}}
</script>
</head><body></body></html>
"""

LOGIN_WALL_LINKEDIN = """
<!doctype html><html><head>
<title>Sign Up | LinkedIn</title>
<meta property="og:title" content="Sign Up | LinkedIn" />
<meta property="og:image" content="https://static.licdn.com/sc/h/logo" />
</head><body></body></html>
"""

LOGIN_WALL_FACEBOOK = """
<!doctype html><html><head><title>Log in or sign up to view</title></head>
<body><form id="loginform" action="/login/device-based/regular/login/"></form></body></html>
"""


# --------------------------------------------------------------------------- parsing


def test_parse_linkedin_like_metadata():
    metadata = parse_page_metadata(LINKEDIN_HTML, "https://www.linkedin.com/feed/update/urn:li:activity:1/")
    assert metadata.title and "FDA approves" in metadata.title
    assert metadata.description == "A new blood test can detect early signs."
    assert metadata.site_name == "LinkedIn"
    assert [image["url"] for image in metadata.images] == [
        "https://media.licdn.com/dms/image/sync/v2/photo.jpg?e=1&v=beta",
        "https://media.licdn.com/dms/image/sync/v2/twitter.jpg",
    ]
    assert metadata.images[0]["width"] == 800 and metadata.images[0]["height"] == 464
    assert metadata.usable is True


def test_parse_facebook_like_metadata_includes_video():
    metadata = parse_page_metadata(FACEBOOK_HTML, "https://www.facebook.com/reel/10153231379946729/")
    assert metadata.images[0]["url"].endswith("thumb.jpg")
    assert metadata.videos[0]["url"].endswith("clip.mp4")
    assert metadata.videos[0]["width"] == 720 and metadata.videos[0]["height"] == 1280
    assert metadata.canonical == "https://www.facebook.com/reel/10153231379946729/"


def test_parse_json_ld_images_and_videos():
    metadata = parse_page_metadata(JSON_LD_HTML, "https://example.com/article")
    assert metadata.images and metadata.images[0]["url"] == "https://cdn.example.com/a.jpg"
    assert metadata.videos and metadata.videos[0]["url"] == "https://cdn.example.com/v.mp4"


def test_parse_rejects_unsafe_or_relative_urls():
    html = """<html><head>
    <meta property="og:image" content="javascript:alert(1)" />
    <meta property="og:image" content="data:image/png;base64,AAAA" />
    <meta property="og:image" content="/relative/path.jpg" />
    </head></html>"""
    metadata = parse_page_metadata(html, "https://www.linkedin.com/post/1")
    assert [image["url"] for image in metadata.images] == ["https://www.linkedin.com/relative/path.jpg"]


def test_structured_opengraph_properties_stay_with_their_preceding_media_item():
    html = """<html><head>
      <meta property="og:image" content="https://cdn.example.com/first-animation">
      <meta property="og:image:width" content="800">
      <meta property="og:image:height" content="800">
      <meta property="og:image:type" content="image/gif">
      <meta property="og:image" content="https://cdn.example.com/second.jpg">
      <meta property="og:image:width" content="1200">
      <meta property="og:image:height" content="600">
      <meta property="og:image:type" content="image/jpeg">
      <meta property="og:video" content="https://cdn.example.com/first-movie">
      <meta property="og:video:width" content="640">
      <meta property="og:video:height" content="360">
      <meta property="og:video:type" content="video/webm">
      <meta property="og:video" content="https://cdn.example.com/second.mp4">
      <meta property="og:video:width" content="1280">
      <meta property="og:video:height" content="720">
      <meta property="og:video:type" content="video/mp4">
    </head></html>"""

    metadata = parse_page_metadata(html, "https://www.linkedin.com/posts/example")

    assert [(image["width"], image["height"], image["ext"]) for image in metadata.images] == [
        (800, 800, "gif"),
        (1200, 600, "jpg"),
    ]
    assert [(video["width"], video["height"], video["ext"]) for video in metadata.videos] == [
        (640, 360, "webm"),
        (1280, 720, "mp4"),
    ]


def test_extensionless_image_label_does_not_claim_jpg_before_byte_inspection(settings):
    html = '<meta property="og:image" content="https://media.licdn.com/animation-without-extension">'
    info = build_info(html, "https://www.linkedin.com/posts/example", platform="linkedin", source_url="x")

    option = build_formats(info, settings)[0]

    assert "JPG" not in option["label"]
    assert "verified after download" in option["label"]
    assert "verified from the downloaded bytes" in option["note"]


def test_parse_survives_malformed_html():
    metadata = parse_page_metadata("<html><head><meta property='og:title' content='Broken", "https://x.example/")
    assert isinstance(metadata.title, str | None)


def test_parse_ignores_non_http_scheme_hosts():
    metadata = parse_page_metadata('<meta property="og:image" content="ftp://example.com/a.jpg">', "https://x.example/")
    assert metadata.images == []


# --------------------------------------------------------------------------- build_info


def test_build_info_shapes_formats_for_images_and_video():
    info = build_info(FACEBOOK_HTML, "https://www.facebook.com/reel/10153231379946729/", platform="facebook", source_url="x")
    assert info["_source"] == "opengraph"
    assert info["extractor_key"] == "OpenGraph"
    assert info["title"] == "How to share with just friends."
    ids = [fmt["format_id"] for fmt in info["formats"]]
    assert ids == ["og-0", "og-1"]
    assert info["formats"][0]["ext"] == "jpg"
    assert info["formats"][1]["ext"] == "mp4"
    assert info["thumbnail"] == info["formats"][0]["url"]


def test_build_info_image_only_post():
    info = build_info(LINKEDIN_HTML, "https://www.linkedin.com/feed/update/urn:li:activity:1/", platform="linkedin", source_url="x")
    assert info["title"] == "FDA approves a new blood test to detect signs of Alzheimer\u2019s"
    assert [fmt["ext"] for fmt in info["formats"]] == ["jpg", "jpg"]
    assert info["uploader"] == "LinkedIn"


def test_build_info_without_media_is_not_usable():
    info = build_info("<html><head><title>Nothing</title></head></html>", "https://www.linkedin.com/posts/x", platform="linkedin", source_url="x")
    assert info["formats"] == []


def test_linkedin_static_preview_asset_is_not_accepted_as_post_media():
    placeholder = "https://static.licdn.com/aero-v1/sc/h/c45fy346jw096z9pbphyyhdz7"
    real = "https://media.licdn.com/dms/image/v2/post-image.jpg"
    html = f"""<html><head>
        <meta property="og:title" content="Public post">
        <meta property="og:image" content="{placeholder}">
        <meta property="og:image" content="{real}">
    </head></html>"""
    info = build_info(html, "https://www.linkedin.com/posts/x", platform="linkedin", source_url="x")
    assert [fmt["url"] for fmt in info["formats"]] == [real]
    assert info["thumbnail"] == real

    placeholder_only = build_info(
        f'<meta property="og:image" content="{placeholder}">',
        "https://www.linkedin.com/posts/x",
        platform="linkedin",
        source_url="x",
    )
    assert placeholder_only["formats"] == []
    assert placeholder_only["thumbnail"] is None


def test_placeholder_only_linkedin_fallback_has_an_accurate_public_message(monkeypatch, settings):
    url = "https://www.linkedin.com/posts/example_public-post-activity-1"
    validated = ValidatedUrl(Platform.LINKEDIN, url, "post", url)
    placeholder = "https://static.licdn.com/aero-v1/sc/h/c45fy346jw096z9pbphyyhdz7"
    monkeypatch.setattr(
        extractors,
        "fetch_public_page",
        lambda *args, **kwargs: (url, f'<meta property="og:image" content="{placeholder}">'),
    )
    original = MediaError(
        ErrorCode.UNSUPPORTED_CONTENT,
        message="No native video was found in that LinkedIn post.",
        detail="engine could not extract a native video",
    )

    with pytest.raises(MediaError) as excinfo:
        LinkedInAdapter()._open_graph_info(validated, settings, original)

    error = excinfo.value
    assert error.code == ErrorCode.UNSUPPORTED_CONTENT
    assert error.message == (
        "We could not find accessible public media in this post's metadata. "
        "The post may contain only an unsupported format, or the provider may "
        "have changed or restricted access."
    )
    assert "No native video" not in error.message
    assert "engine could not extract a native video" in (error.detail or "")
    assert "no usable Open Graph" in (error.detail or "")


# --------------------------------------------------------------------------- login walls


def test_detects_linkedin_sign_in_wall():
    assert looks_like_login_wall(LOGIN_WALL_LINKEDIN, "https://www.linkedin.com/posts/x", "linkedin") is True
    assert looks_like_login_wall(LINKEDIN_HTML, "https://www.linkedin.com/feed/update/urn:li:activity:1/", "linkedin") is False


def test_detects_facebook_login_wall():
    assert looks_like_login_wall(LOGIN_WALL_FACEBOOK, "https://www.facebook.com/photo/?fbid=1", "facebook") is True
    assert looks_like_login_wall(FACEBOOK_HTML, "https://www.facebook.com/reel/1/", "facebook") is False


def test_detects_wall_from_redirect_target():
    assert looks_like_login_wall(FACEBOOK_HTML, "https://www.facebook.com/login/?next=/photo/", "facebook") is True
    assert looks_like_login_wall(LINKEDIN_HTML, "https://www.linkedin.com/authwall?trk=1", "linkedin") is True


# --------------------------------------------------------------------------- fetch + direct download


class _FakeResponse:
    def __init__(self, *, status: int, body: bytes = b"", headers: dict[str, str] | None = None):
        self.status = status
        self._body = body
        self._offset = 0
        self._headers = headers or {}

    def getheader(self, name: str, default: str | None = None):
        return self._headers.get(name.lower(), default)

    def read(self, amount: int = -1) -> bytes:
        if self._offset >= len(self._body):
            return b""
        if amount is None or amount < 0:
            chunk = self._body[self._offset :]
            self._offset = len(self._body)
            return chunk
        chunk = self._body[self._offset : self._offset + amount]
        self._offset += len(chunk)
        return chunk


class _FakeConnection:
    def __init__(self, response: _FakeResponse):
        self._response = response

    def close(self) -> None:  # pragma: no cover - trivial
        return None


def _stub_open(monkeypatch, responses):
    queue = list(responses)

    def fake_open(url: str, timeout: float):
        status, body, headers = queue.pop(0)
        return _FakeConnection(_FakeResponse(status=status, body=body, headers=headers)), status, _FakeResponse(
            status=status, body=body, headers=headers
        )

    monkeypatch.setattr(opengraph, "_open", fake_open)


def test_fetch_public_page_returns_html(monkeypatch):
    _stub_open(monkeypatch, [(200, LINKEDIN_HTML.encode(), {"content-type": "text/html; charset=utf-8"})])
    url, html = fetch_public_page("https://www.linkedin.com/feed/update/urn:li:activity:1/")
    assert url.startswith("https://www.linkedin.com/")
    assert "FDA approves" in html


def test_fetch_public_page_raises_with_status(monkeypatch):
    _stub_open(monkeypatch, [(403, b"forbidden", {"content-type": "text/html"})])
    with pytest.raises(PageFetchError) as excinfo:
        fetch_public_page("https://www.linkedin.com/foo")
    assert excinfo.value.status == 403


def test_fetch_public_page_follows_and_revalidates_redirects(monkeypatch):
    # A redirect to a non-allowlisted/unsafe scheme must be rejected by the URL guard.
    _stub_open(monkeypatch, [(302, b"", {"location": "file:///etc/passwd"})])
    with pytest.raises(MediaError) as excinfo:
        fetch_public_page("https://www.linkedin.com/foo")
    assert excinfo.value.code in (ErrorCode.INVALID_URL, ErrorCode.BLOCKED_HOST)


def test_fetch_public_page_rejects_off_platform_redirect_before_dns(monkeypatch):
    _stub_open(monkeypatch, [(302, b"", {"location": "https://evil.example/redirect"})])
    with pytest.raises(MediaError) as excinfo:
        fetch_public_page(
            "https://www.linkedin.com/foo",
            is_allowed_host=lambda host: host == "www.linkedin.com",
        )
    # The deterministic DNS fixture would return INVALID_URL for evil.example;
    # BLOCKED_HOST proves the allowlist ran before that lookup.
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_fetch_public_page_rejects_initial_off_platform_host_before_dns():
    with pytest.raises(MediaError) as excinfo:
        fetch_public_page(
            "https://evil.example/redirect",
            is_allowed_host=lambda host: host == "www.linkedin.com",
        )
    assert excinfo.value.code == ErrorCode.BLOCKED_HOST


def test_fetch_public_page_bounds_redirect_loops(monkeypatch):
    _stub_open(
        monkeypatch,
        [(302, b"", {"location": "https://www.linkedin.com/loop"})] * (opengraph.MAX_REDIRECTS + 1),
    )
    with pytest.raises(PageFetchError, match="too many redirects"):
        fetch_public_page(
            "https://www.linkedin.com/loop",
            is_allowed_host=lambda host: host == "www.linkedin.com",
        )


def test_direct_download_writes_file_and_reports_progress(monkeypatch, settings, tmp_path):
    payload = b"\xff\xd8\xff\xe0" + b"JFIF-data" * 200
    _stub_open(monkeypatch, [(200, payload, {"content-type": "image/jpeg", "content-length": str(len(payload))})])
    events: list[dict] = []
    path = download_direct(
        "https://media.licdn.com/image.jpg", tmp_path, stem="og-test", expected_ext="jpg", settings=settings, progress=events.append
    )
    assert path.name == "og-test.jpg" and path.stat().st_size == len(payload)
    assert events and events[-1]["percent"] == 100.0 and events[-1]["stage"] == "downloading"


@pytest.mark.parametrize(
    ("actual_ext", "declared_ext", "codec", "expected_mime"),
    [
        ("mp4", "webm", "libx264", "video/mp4"),
        ("webm", "mp4", "libvpx-vp9", "video/webm"),
        ("mkv", "mp4", "libx264", "video/x-matroska"),
    ],
)
def test_direct_video_reconciles_suffix_mime_and_probe_container(
    monkeypatch, settings, tmp_path, actual_ext, declared_ext, codec, expected_mime
):
    if not settings.has_ffmpeg:
        pytest.skip("FFmpeg binaries are not installed in this environment")
    source = tmp_path / f"source.{actual_ext}"
    subprocess.run(
        [
            settings.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i",
            "testsrc=duration=0.2:size=32x32:rate=5", "-frames:v", "1", "-c:v", codec, str(source),
        ],
        check=True,
    )

    def fake_download(_url, directory, *, stem, expected_ext, settings, progress):
        target = directory / f"{stem}.{expected_ext}"
        shutil.copyfile(source, target)
        return target

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    entry = {
        "_source": "opengraph",
        "title": "Direct container regression",
        "formats": [{
            "format_id": "og-0",
            "url": "https://media.licdn.com/extensionless-video",
            "ext": declared_ext,
            "vcodec": "unknown",
            "acodec": None,
            "width": 32,
            "height": 32,
        }],
    }
    option = {
        "id": "best", "kind": "video", "container": declared_ext, "selector": "og-0",
        "requiresMerge": False, "requiresTranscode": False,
    }
    job_dir = tmp_path / f"job-{actual_ext}"
    job_dir.mkdir()

    outcome = LinkedInAdapter()._execute_direct_download(option, entry, job_dir, settings, lambda _event: None)

    assert outcome.stored_path.suffix == f".{actual_ext}"
    assert outcome.container == actual_ext
    assert outcome.mime_type == expected_mime
    assert outcome.display_name.endswith(f".{actual_ext}")
    assert outcome.output_info["detectedContainer"] == actual_ext
    if actual_ext == "mp4":
        assert outcome.output_info["majorBrand"]
        assert outcome.output_info["ebmlDocType"] is None
    else:
        assert outcome.output_info["majorBrand"] is None
        assert outcome.output_info["ebmlDocType"] == ("webm" if actual_ext == "webm" else "matroska")


def test_direct_image_reconciles_guessed_jpg_to_the_real_gif(
    monkeypatch, settings, tmp_path
):
    if not settings.has_ffmpeg:
        pytest.skip("FFmpeg binaries are not installed in this environment")
    payload = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")

    def fake_download(_url, directory, *, stem, expected_ext, settings, progress):
        assert expected_ext == "jpg"
        target = directory / f"{stem}.{expected_ext}"
        target.write_bytes(payload)
        return target

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    entry = {
        "_source": "opengraph",
        "title": "Extensionless animation",
        "formats": [{
            "format_id": "og-0",
            "url": "https://media.licdn.com/animation-without-extension",
            "ext": "jpg",
            "extIsGuess": True,
        }],
    }
    option = {
        "id": "img-og-0",
        "kind": "image",
        "container": "jpg",
        "selector": "og-0",
        "requiresMerge": False,
        "requiresTranscode": False,
    }
    job_dir = tmp_path / "gif-job"
    job_dir.mkdir()

    outcome = LinkedInAdapter()._execute_direct_download(
        option, entry, job_dir, settings, lambda _event: None
    )

    assert outcome.stored_path.suffix == ".gif"
    assert outcome.stored_path.read_bytes() == payload
    assert outcome.container == "gif"
    assert outcome.mime_type == "image/gif"
    assert outcome.display_name.endswith(".gif")
    assert outcome.output_info["detectedContainer"] == "gif"
    assert outcome.output_info["videoCodec"] == "gif"
    assert (outcome.output_info["width"], outcome.output_info["height"]) == (1, 1)


def test_selected_opengraph_image_survives_a_failed_download_refresh(
    monkeypatch, settings_no_ffmpeg, tmp_path
):
    """The server-selected direct image must not depend on a second page probe."""
    verified_settings = dataclasses.replace(
        settings_no_ffmpeg,
        ffmpeg="/test/ffmpeg",
        ffprobe="/test/ffprobe",
    )
    source_url = "https://www.linkedin.com/posts/example"
    validated = ValidatedUrl(Platform.LINKEDIN, source_url, "post", source_url)
    info = build_info(LINKEDIN_HTML, source_url, platform="linkedin", source_url=source_url)
    media = normalize_media(info, Platform.LINKEDIN, validated, verified_settings)
    option = media["formats"][0]
    adapter = LinkedInAdapter()
    refresh_calls = []

    def fail_refresh(*_args, **_kwargs):
        refresh_calls.append(True)
        raise MediaError(ErrorCode.UNSUPPORTED_CONTENT, detail="download re-probe failed")

    monkeypatch.setattr(adapter, "_extract_info_with_fallback", fail_refresh)
    payload = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
    calls = []

    def fake_download(url, directory, *, stem, expected_ext, settings, progress):
        calls.append((url, expected_ext))
        target = directory / f"{stem}.{expected_ext}"
        target.write_bytes(payload)
        return target

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    monkeypatch.setattr(
        extractors,
        "probe_image",
        lambda path, settings: {
            "verified": True,
            "width": 1,
            "height": 1,
            "sizeBytes": path.stat().st_size,
            "videoCodec": "gif",
            "detectedContainer": "gif",
            "hasVideo": True,
            "hasAudio": False,
        },
    )
    job_dir = tmp_path / "persisted-direct-image"
    job_dir.mkdir()

    # Control: the legacy path really does re-probe and fail for this fixture.
    with pytest.raises(MediaError) as excinfo:
        adapter.download(
            validated,
            option["id"],
            None,
            job_dir,
            verified_settings,
            lambda _event: None,
        )
    assert excinfo.value.code == ErrorCode.UNSUPPORTED_CONTENT
    assert len(refresh_calls) == 1

    outcome = adapter.download(
        validated,
        option["id"],
        None,
        job_dir,
        verified_settings,
        lambda _event: None,
        direct_option=option,
    )

    assert len(refresh_calls) == 1
    assert calls == [(option["directSource"]["url"], "jpg")]
    assert outcome.stored_path.suffix == ".gif"
    assert outcome.stored_path.read_bytes() == payload
    assert outcome.mime_type == "image/gif"
    assert outcome.display_name.endswith(".gif")


def test_direct_option_file_is_mode_0600_and_deleted_after_reading(tmp_path):
    request = tmp_path / "direct-option.json"
    payload = {"id": "img-og-0", "directSource": {"url": "https://media.licdn.com/image.jpg"}}
    request.write_text(json.dumps(payload), encoding="utf-8")
    request.chmod(0o600)
    assert cli._read_direct_option(request, tmp_path) == payload
    assert not request.exists()

    request.write_text(json.dumps(payload), encoding="utf-8")
    request.chmod(0o644)
    with pytest.raises(MediaError) as excinfo:
        cli._read_direct_option(request, tmp_path)
    assert excinfo.value.code == ErrorCode.INTERNAL_ERROR
    assert not request.exists()


def test_ebml_doctype_is_parsed_from_the_header_not_payload_bytes(tmp_path):
    header_id = b"\x1aE\xdf\xa3"

    def ebml_file(child: bytes, trailing: bytes = b"") -> Path:
        assert len(child) < 127
        path = tmp_path / f"ebml-{len(list(tmp_path.iterdir()))}.bin"
        path.write_bytes(header_id + bytes([0x80 | len(child)]) + child + trailing)
        return path

    webm = ebml_file(b"\x42\x82\x84webm")
    matroska = ebml_file(b"\x42\x82\x88matroska")
    # This marker is outside the EBML header and must not become identity evidence.
    marker_in_payload = ebml_file(b"\x42\x86\x81\x01", b"\x42\x82\x84webm")

    assert ffmpeg._container_hints(webm)["ebmlDocType"] == "webm"
    assert ffmpeg._container_hints(matroska)["ebmlDocType"] == "matroska"
    assert ffmpeg._container_hints(marker_in_payload)["ebmlDocType"] is None


def test_iso_compatible_brands_identify_avif_without_relabeling_it_as_mp4(tmp_path):
    payload = b"mif1" + b"\0" * 4 + b"avif"
    path = tmp_path / "compatible-brand.avif"
    path.write_bytes((8 + len(payload)).to_bytes(4, "big") + b"ftyp" + payload)
    fmt = {
        "format_name": "mov,mp4,m4a,3gp,3g2,mj2",
        "tags": {"major_brand": "mif1"},
    }
    streams = [{"codec_type": "video", "codec_name": "av1"}]

    detected, hints = ffmpeg._detected_container(path, fmt, streams)

    assert detected == "avif"
    assert hints["majorBrand"] == "mif1"
    assert hints["compatibleBrands"] == ["avif"]
    assert extractors._detected_image_ext(path, {}) == "avif"


def test_image_suffix_ignores_brand_markers_outside_the_ftyp_box(tmp_path):
    path = tmp_path / "marker-in-payload.bin"
    path.write_bytes((16).to_bytes(4, "big") + b"ftyp" + b"isom" + b"\0" * 4 + b"avif")

    assert ffmpeg._container_hints(path)["compatibleBrands"] == []
    assert extractors._detected_image_ext(path, {}) is None


def test_truncated_ftyp_box_does_not_establish_iso_or_image_identity(tmp_path):
    path = tmp_path / "truncated-ftyp.bin"
    path.write_bytes((64).to_bytes(4, "big") + b"ftyp" + b"mif1" + b"\0" * 4 + b"avif")

    hints = ffmpeg._container_hints(path)
    assert hints["majorBrand"] is None
    assert hints["compatibleBrands"] == []
    assert extractors._detected_image_ext(path, {}) is None


def test_direct_video_rejects_an_unidentified_container(monkeypatch, settings, tmp_path):
    if not settings.has_ffmpeg:
        pytest.skip("FFmpeg binaries are not installed in this environment")
    source = tmp_path / "source.nut"
    subprocess.run(
        [
            settings.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i",
            "testsrc=duration=0.2:size=32x32:rate=5", "-frames:v", "1", "-c:v", "ffv1", str(source),
        ],
        check=True,
    )

    def fake_download(_url, directory, *, stem, expected_ext, settings, progress):
        target = directory / f"{stem}.{expected_ext}"
        shutil.copyfile(source, target)
        return target

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    entry = {
        "_source": "opengraph",
        "title": "Unknown container regression",
        "formats": [{
            "format_id": "og-0", "url": "https://media.licdn.com/extensionless-video",
            "ext": "mp4", "vcodec": "unknown", "acodec": None,
        }],
    }
    option = {
        "id": "best", "kind": "video", "container": "mp4", "selector": "og-0",
        "requiresMerge": False, "requiresTranscode": False,
    }
    job_dir = tmp_path / "unknown-container-job"
    job_dir.mkdir()

    with pytest.raises(MediaError) as excinfo:
        LinkedInAdapter()._execute_direct_download(option, entry, job_dir, settings, lambda _event: None)

    assert excinfo.value.code == ErrorCode.FFMPEG_FAILURE
    assert not list(job_dir.glob("media-*"))


def test_direct_download_rejects_html_payload(monkeypatch, settings, tmp_path):
    _stub_open(monkeypatch, [(200, b"<!DOCTYPE html><html>403</html>", {"content-type": "text/html"})])
    with pytest.raises(MediaError) as excinfo:
        download_direct(
            "https://media.licdn.com/image.jpg", tmp_path, stem="og-test", expected_ext="jpg", settings=settings, progress=lambda _e: None
        )
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert "web page instead of media" in excinfo.value.to_public_dict()["message"]
    assert not list(tmp_path.glob("og-test*"))


def test_direct_download_enforces_size_limit(monkeypatch, settings, tmp_path):
    small = dataclasses.replace(settings, max_filesize_bytes=16)
    _stub_open(monkeypatch, [(200, b"x" * 64, {"content-type": "image/jpeg", "content-length": "64"})])
    with pytest.raises(MediaError) as excinfo:
        download_direct(
            "https://media.licdn.com/image.jpg", tmp_path, stem="og-big", expected_ext="jpg", settings=small, progress=lambda _e: None
        )
    assert excinfo.value.code == ErrorCode.FILE_TOO_LARGE


def test_direct_download_reports_refused_status(monkeypatch, settings, tmp_path):
    _stub_open(monkeypatch, [(403, b"", {"content-type": "text/html"})])
    with pytest.raises(MediaError) as excinfo:
        download_direct(
            "https://media.licdn.com/image.jpg", tmp_path, stem="og-deny", expected_ext="jpg", settings=settings, progress=lambda _e: None
        )
    assert excinfo.value.code == ErrorCode.CONTENT_UNAVAILABLE
    assert excinfo.value.retryable is False


@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [
        (401, ErrorCode.LOGIN_REQUIRED, False),
        (404, ErrorCode.CONTENT_UNAVAILABLE, False),
        (429, ErrorCode.RATE_LIMITED, True),
        (503, ErrorCode.SERVICE_UNAVAILABLE, True),
    ],
)
def test_direct_download_preserves_http_error_semantics(monkeypatch, settings, tmp_path, status, code, retryable):
    _stub_open(monkeypatch, [(status, b"", {"content-type": "text/html"})])
    with pytest.raises(MediaError) as excinfo:
        download_direct(
            "https://media.licdn.com/image.jpg",
            tmp_path,
            stem="og-status",
            expected_ext="jpg",
            settings=settings,
            progress=lambda _event: None,
        )
    assert excinfo.value.code == code
    assert excinfo.value.retryable is retryable
    assert "https://" not in (excinfo.value.detail or "")


def test_direct_download_rejects_html_content_type_even_with_media_prefix(monkeypatch, settings, tmp_path):
    _stub_open(
        monkeypatch,
        [(200, b"\xff\xd8\xff\xe0" + b"payload", {"content-type": "text/html; charset=utf-8"})],
    )
    with pytest.raises(MediaError) as excinfo:
        download_direct(
            "https://media.licdn.com/image.jpg",
            tmp_path,
            stem="og-mime",
            expected_ext="jpg",
            settings=settings,
            progress=lambda _event: None,
        )
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert not list(tmp_path.glob("og-mime*"))


def test_public_page_over_size_is_rejected_not_silently_truncated(monkeypatch):
    _stub_open(monkeypatch, [(200, b"x" * 33, {"content-type": "text/html"})])
    with pytest.raises(PageFetchError, match="exceeded 32 bytes"):
        fetch_public_page("https://www.linkedin.com/foo", max_bytes=32)


def test_public_page_default_limit_accepts_measured_linkedin_feed_variant(monkeypatch):
    """Hosted measurement: activity-6755227034584170496 returned 3,712,946 bytes."""
    prefix = (
        b'<!doctype html><html><head><meta property="og:image" '
        b'content="https://media.licdn.com/image.jpg"></head><body>'
    )
    suffix = b"</body></html>"
    measured_size = 3_712_946
    body = prefix + b"x" * (measured_size - len(prefix) - len(suffix)) + suffix
    assert len(body) == measured_size
    _stub_open(monkeypatch, [(200, body, {"content-type": "text/html; charset=utf-8"})])

    _url, html = fetch_public_page("https://www.linkedin.com/feed/update/urn:li:activity:6755227034584170496/")

    assert len(html.encode("utf-8")) == measured_size
    metadata = parse_page_metadata(html, "https://www.linkedin.com/feed/update/urn:li:activity:6755227034584170496/")
    assert [image["url"] for image in metadata.images] == ["https://media.licdn.com/image.jpg"]
