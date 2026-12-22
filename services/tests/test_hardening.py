"""Phase 2 hardening tests: output verification, storage guards, merge fallback,
adapter isolation and extractor health."""
from __future__ import annotations

import copy
import dataclasses
import shutil
import subprocess
from pathlib import Path

import pytest
from yt_dlp import YoutubeDL

from media_core import extractors, ffmpeg, pipeline
from media_core.config import Settings
from media_core.errors import ErrorCode, MediaError, map_extractor_error
from media_core.extractors import (
    FacebookAdapter,
    GenericAdapter,
    InstagramAdapter,
    LinkedInAdapter,
    PinterestAdapter,
    TikTokAdapter,
    YouTubeAdapter,
    _expected_streams,
    _impersonate_target,
    _enforce_transfer_size,
    _mime_for,
    _require_disk_space,
    _verify_output,
    get_adapter,
    supported_platforms,
    ytdlp_base_options,
)
from media_core.pipeline import capabilities, download_media, platform_extractor_health
from media_core.formats import build_formats
from media_core.platforms import Platform


# --------------------------------------------------------------------------- helpers


@pytest.fixture
def synthetic_av(tmp_path):
    """Real FFmpeg-generated video and audio streams (skips without FFmpeg)."""
    base = Settings.from_env()
    if not base.has_ffmpeg:
        pytest.skip("FFmpeg binaries are not installed in this environment")
    video = tmp_path / "v.mp4"
    audio = tmp_path / "a.m4a"
    subprocess.run(
        [base.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=160x120:rate=10",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video)],
        check=True,
    )
    subprocess.run(
        [base.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
         "-c:a", "aac", str(audio)],
        check=True,
    )
    return base, video, audio


def _merged_entry(duration: float = 2.0) -> dict:
    return {
        "title": "Fallback Test",
        "duration": duration,
        "formats": [
            {"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 240, "width": 320},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128},
        ],
    }


def _merged_option() -> dict:
    return {
        "id": "v240",
        "label": "240p · MP4 · video + audio merged",
        "kind": "video",
        "container": "mp4",
        "selector": "137+140",
        "requiresMerge": True,
        "requiresTranscode": False,
        "height": 240,
        "width": 320,
        "labelKind": "source",
    }


def _fake_fetch_factory(video_src: Path, audio_src: Path, *, swap: bool = False):
    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None, entry=None):
        # Format id 140 is the audio stream in these fixtures.
        is_video = str(fmt) != "140"
        if swap:
            is_video = not is_video
        ext = "mp4" if is_video else "m4a"
        target = Path(str(dest).replace("%(ext)s", ext))
        shutil.copy(video_src if is_video else audio_src, target)
        return target

    return fake_fetch


# --------------------------------------------------------------------------- disk guard


def test_disk_guard_rejects_when_space_is_low(monkeypatch, settings, tmp_path):
    monkeypatch.setattr(extractors, "free_space_bytes", lambda path: 1024)
    with pytest.raises(MediaError) as excinfo:
        _require_disk_space(tmp_path, settings)
    assert excinfo.value.code == ErrorCode.STORAGE_LIMIT


def test_disk_guard_allows_when_space_is_available(monkeypatch, settings, tmp_path):
    monkeypatch.setattr(extractors, "free_space_bytes", lambda path: 50 * 1024**3)
    _require_disk_space(tmp_path, settings)  # must not raise


# --------------------------------------------------------------------------- output verification


def test_verify_output_rejects_truncated_media():
    info = {"verified": True, "hasVideo": True, "hasAudio": True, "durationSeconds": 3.0}
    with pytest.raises(MediaError) as excinfo:
        _verify_output(info, kind="video", expects_video=True, expects_audio=True, expected_duration=600)
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert excinfo.value.retryable is True
    assert excinfo.value.to_public_dict()["message"]


def test_verify_output_ignores_short_items_and_unknown_durations():
    short = {"verified": True, "hasVideo": True, "hasAudio": False, "durationSeconds": 2.0}
    _verify_output(short, kind="video", expects_video=True, expects_audio=False, expected_duration=2.0)
    unknown = {"verified": True, "hasVideo": True, "hasAudio": False, "durationSeconds": 10.0}
    _verify_output(unknown, kind="video", expects_video=True, expects_audio=False, expected_duration=None)
    close = {"verified": True, "hasVideo": True, "hasAudio": False, "durationSeconds": 61.0}
    _verify_output(close, kind="video", expects_video=True, expects_audio=False, expected_duration=62.0)


def test_verify_output_requires_expected_streams():
    with pytest.raises(MediaError) as video_error:
        _verify_output(
            {"verified": True, "hasVideo": False, "hasAudio": True, "durationSeconds": 30.0},
            kind="video", expects_video=True, expects_audio=False, expected_duration=30.0,
        )
    assert video_error.value.code == ErrorCode.FFMPEG_FAILURE

    with pytest.raises(MediaError) as audio_error:
        _verify_output(
            {"verified": True, "hasVideo": True, "hasAudio": False, "durationSeconds": 30.0},
            kind="audio", expects_video=False, expects_audio=True, expected_duration=30.0,
        )
    assert audio_error.value.code == ErrorCode.FFMPEG_FAILURE


def test_verify_output_requires_image_dimensions():
    with pytest.raises(MediaError) as excinfo:
        _verify_output({"verified": True, "width": None, "height": None}, kind="image", expects_video=False, expects_audio=False, expected_duration=None)
    assert excinfo.value.code == ErrorCode.FFMPEG_FAILURE


def test_verify_output_rejects_when_ffprobe_is_unavailable():
    for output_info in ({"verified": False, "sizeBytes": 10}, {"sizeBytes": 10}):
        with pytest.raises(MediaError) as excinfo:
            _verify_output(
                output_info,
                kind="video", expects_video=True, expects_audio=True, expected_duration=600.0,
            )
        assert excinfo.value.code == ErrorCode.EXTRACTOR_UNAVAILABLE


def test_expected_streams_for_merged_audio_and_video_options():
    entry = _merged_entry()
    assert _expected_streams(_merged_option(), entry) == (True, True)
    assert _expected_streams({"kind": "audio", "selector": "140"}, entry) == (False, True)
    assert _expected_streams({"kind": "video", "selector": "137"}, entry) == (True, False)
    # A selector the parser cannot resolve must not invent an audio requirement.
    assert _expected_streams({"kind": "video", "selector": "bestvideo+bestaudio/best"}, entry) == (True, False)


# --------------------------------------------------------------------------- download execution


def test_gallery_download_uses_original_index_after_unavailable_entry(monkeypatch, settings, validated, tmp_path):
    settings = dataclasses.replace(settings, ffmpeg="/test/ffmpeg", ffprobe="/test/ffprobe")
    info = {
        "title": "Gallery with an unavailable first item",
        "entries": [
            None,
            {
                "title": "Selected item",
                "duration": 2,
                "formats": [
                    {"format_id": "v", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 720, "width": 1280}
                ],
            },
        ],
    }
    adapter = YouTubeAdapter()
    monkeypatch.setattr(adapter, "probe_info", lambda *args, **kwargs: info)
    option = next(
        option
        for option in build_formats(info["entries"][1], settings, item_index=1)
        if option["id"] == "e1-pv"
    )
    seen_indexes: list[int | None] = []

    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None, entry=None):
        seen_indexes.append(item_index)
        target = Path(str(dest).replace("%(ext)s", "mp4"))
        target.write_bytes(b"deterministic-gallery-media")
        return target

    monkeypatch.setattr(YouTubeAdapter, "_fetch", fake_fetch)
    monkeypatch.setattr(
        extractors,
        "describe",
        lambda path, settings: {
            "verified": True,
            "sizeBytes": path.stat().st_size,
            "durationSeconds": 2,
            "hasVideo": True,
            "hasAudio": True,
        },
    )
    job_dir = tmp_path / "gallery-job"
    job_dir.mkdir()
    outcome = adapter.download(validated, option["id"], 1, job_dir, settings, lambda event: None)
    assert seen_indexes == [1]
    assert option["itemIndex"] == 1
    assert outcome.stored_path.read_bytes() == b"deterministic-gallery-media"


def test_combined_streams_are_capped_before_merge(monkeypatch, settings, validated, tmp_path):
    settings = dataclasses.replace(settings, max_filesize_bytes=100)
    job_dir = tmp_path / "job"
    job_dir.mkdir()

    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None, entry=None):
        target = Path(str(dest).replace("%(ext)s", "mp4" if str(fmt) != "140" else "m4a"))
        target.write_bytes(b"x" * 60)
        return target

    merge_called = False

    def fail_merge(*args, **kwargs):
        nonlocal merge_called
        merge_called = True
        raise AssertionError("merge must not start over the byte ceiling")

    monkeypatch.setattr(YouTubeAdapter, "_fetch", fake_fetch)
    monkeypatch.setattr(extractors, "merge_streams", fail_merge)
    with pytest.raises(MediaError) as excinfo:
        YouTubeAdapter()._execute_download(
            validated, _merged_option(), _merged_entry(), None, job_dir, settings, lambda event: None
        )
    assert excinfo.value.code == ErrorCode.FILE_TOO_LARGE
    assert merge_called is False
    assert not any((job_dir / "src").iterdir())


def test_merge_falls_back_to_matroska(monkeypatch, settings, validated, synthetic_av, tmp_path):
    base, video_src, audio_src = synthetic_av
    settings = dataclasses.replace(settings, ffmpeg=base.ffmpeg, ffprobe=base.ffprobe)
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    monkeypatch.setattr(YouTubeAdapter, "_fetch", _fake_fetch_factory(video_src, audio_src))

    real_merge = ffmpeg.merge_streams
    containers: list[str] = []

    def fake_merge(video, audio, out, container, st):
        containers.append(container)
        if container == "mp4":
            raise MediaError(ErrorCode.FFMPEG_FAILURE, detail="Could not find tag for codec in stream")
        return real_merge(video, audio, out, container, st)

    monkeypatch.setattr(extractors, "merge_streams", fake_merge)

    adapter = YouTubeAdapter()
    outcome = adapter._execute_download(
        validated, _merged_option(), _merged_entry(), None, job_dir, settings, lambda event: None
    )

    assert containers == ["mp4", "mkv"]
    assert outcome.container == "mkv"
    assert outcome.stored_path.suffix == ".mkv"
    assert outcome.output_info["hasVideo"] and outcome.output_info["hasAudio"]
    assert "Matroska" in str(outcome.output_info.get("note", ""))
    assert outcome.mime_type == "video/x-matroska"
    # Intermediate streams are cleaned up.
    assert not any((job_dir / "src").iterdir())


def test_truncated_download_is_rejected_not_reported(monkeypatch, settings, validated, synthetic_av, tmp_path):
    base, video_src, audio_src = synthetic_av
    settings = dataclasses.replace(settings, ffmpeg=base.ffmpeg, ffprobe=base.ffprobe)
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    monkeypatch.setattr(YouTubeAdapter, "_fetch", _fake_fetch_factory(video_src, audio_src))

    adapter = YouTubeAdapter()
    option = {"id": "v240", "kind": "video", "container": "mp4", "selector": "137", "requiresMerge": False, "requiresTranscode": False, "height": 240}
    entry = {"title": "Truncated", "duration": 600, "formats": [{"format_id": "137", "ext": "mp4", "vcodec": "avc1", "acodec": "none", "height": 240}]}

    with pytest.raises(MediaError) as excinfo:
        adapter._execute_download(validated, option, entry, None, job_dir, settings, lambda event: None)
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert excinfo.value.retryable is True


def test_audio_option_without_audio_stream_fails(monkeypatch, settings, validated, synthetic_av, tmp_path):
    base, video_src, audio_src = synthetic_av
    settings = dataclasses.replace(settings, ffmpeg=base.ffmpeg, ffprobe=base.ffprobe)
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    # Every fetch returns the video-only file, so the audio stream is missing.
    monkeypatch.setattr(YouTubeAdapter, "_fetch", _fake_fetch_factory(video_src, audio_src, swap=True))

    adapter = YouTubeAdapter()
    option = {"id": "a-m4a", "kind": "audio", "container": "m4a", "selector": "140", "requiresMerge": False, "requiresTranscode": False}
    entry = {"title": "Audio expected", "duration": 2, "formats": [{"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a"}]}

    with pytest.raises(MediaError) as excinfo:
        adapter._execute_download(validated, option, entry, None, job_dir, settings, lambda event: None)
    assert excinfo.value.code == ErrorCode.FFMPEG_FAILURE


# --------------------------------------------------------------------------- adapter architecture


def test_adapter_registry_is_isolated_per_platform():
    assert supported_platforms() == [
        "youtube",
        "instagram",
        "pinterest",
        "facebook",
        "linkedin",
        "tiktok",
        "generic",
    ]
    adapters = {platform: get_adapter(platform) for platform in Platform}
    assert isinstance(adapters[Platform.YOUTUBE], YouTubeAdapter)
    assert isinstance(adapters[Platform.INSTAGRAM], InstagramAdapter)
    assert isinstance(adapters[Platform.PINTEREST], PinterestAdapter)
    assert isinstance(adapters[Platform.FACEBOOK], FacebookAdapter)
    assert isinstance(adapters[Platform.LINKEDIN], LinkedInAdapter)
    assert isinstance(adapters[Platform.TIKTOK], TikTokAdapter)
    assert isinstance(adapters[Platform.GENERIC], GenericAdapter)
    assert len({id(adapter) for adapter in adapters.values()}) == 7
    for platform, adapter in adapters.items():
        assert adapter.platform is platform


def test_permanent_errors_are_not_marked_retryable():
    cases = {
        "ERROR: [youtube] x: Private video. Sign in if you've been granted access": ErrorCode.PRIVATE_CONTENT,
        "ERROR: [instagram] x: login required": ErrorCode.LOGIN_REQUIRED,
        "ERROR: [youtube] x: Video unavailable": ErrorCode.CONTENT_UNAVAILABLE,
        "ERROR: Requested format is not available": ErrorCode.FORMAT_UNAVAILABLE,
    }
    for raw, code in cases.items():
        mapped = map_extractor_error(raw)
        assert mapped.code == code
        assert mapped.retryable is False, raw

    retryable = map_extractor_error("ERROR: Unable to download webpage: HTTP Error 429: Too Many Requests")
    assert retryable.code == ErrorCode.RATE_LIMITED and retryable.retryable is True


def test_transient_transport_errors_are_retryable_without_retrying_permanent_refusals():
    for raw in (
        "ERROR: Unable to download webpage: HTTP Error 503: Service Unavailable",
        "ERROR: TLS connection closed",
        "ERROR: Connection reset by peer",
    ):
        mapped = map_extractor_error(raw)
        assert mapped.code == ErrorCode.SERVICE_UNAVAILABLE
        assert mapped.retryable is True

    challenge = map_extractor_error("Sign in to confirm you're not a bot")
    assert challenge.code == ErrorCode.CONTENT_UNAVAILABLE
    assert challenge.retryable is False


def test_display_name_is_filesystem_safe():
    adapter = YouTubeAdapter()
    name = adapter._display_name(
        {"height": 1080, "kind": "video"},
        {"title": "../../etc/passwd <script>alert(1)</script> \x00"},
        "mp4",
    )
    assert name.endswith(".mp4")
    assert "/" not in name and "\\" not in name and "<" not in name and "\x00" not in name
    assert ".." not in name
    assert len(name) <= 80


# --------------------------------------------------------------------------- impersonation + health


def test_impersonation_requires_curl_cffi(monkeypatch, settings):
    logger = extractors._CaptureLogger()
    monkeypatch.setattr(extractors.importlib.util, "find_spec", lambda name: None)
    assert _impersonate_target("chrome") is None
    assert "impersonate" not in ytdlp_base_options(settings, logger, impersonate="chrome")

    monkeypatch.setattr(extractors.importlib.util, "find_spec", lambda name: object() if name == "curl_cffi" else None)
    target = _impersonate_target("chrome")
    assert target is not None and target.client == "chrome"
    options = ytdlp_base_options(settings, logger, impersonate="chrome")
    assert options["impersonate"] == target
    # yt-dlp's Python API asserts on CLI-style strings; the params must carry an object.
    assert not isinstance(options["impersonate"], str)


def test_impersonate_target_is_accepted_by_ytdlp(settings):
    """Regression: a bare string target raised AssertionError inside YoutubeDL."""
    from yt_dlp import YoutubeDL
    from yt_dlp.networking.impersonate import ImpersonateTarget

    options = ytdlp_base_options(settings, extractors._CaptureLogger(), impersonate="chrome")
    if options.get("impersonate") is None:
        pytest.skip("curl_cffi is not installed in this environment")
    assert isinstance(options["impersonate"], ImpersonateTarget)
    # Constructing YoutubeDL validates the target; this must not raise.
    with YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "impersonate": options["impersonate"]}):
        pass


def test_no_cookie_or_credential_options_are_ever_set(settings):
    """The option allowlist must never grow credential-bearing keys."""
    options = ytdlp_base_options(settings, extractors._CaptureLogger(), impersonate="chrome")
    forbidden = {
        "cookiefile", "cookiesfrombrowser", "cookies", "username", "password", "videopassword",
        "netrc", "download_archive", "exec_cmd", "external_downloader", "external_downloader_args",
        "plugin_dirs", "load_info_filename", "config_locations", "outtmpl_na_placeholder",
    }
    assert forbidden.isdisjoint(options.keys())
    assert options["ignoreerrors"] is False
    assert options["allow_unplayable_formats"] is False
    assert options["geo_bypass"] is False


def test_platform_extractor_health_reports_maintained_extractors():
    health = platform_extractor_health()
    assert set(health) == {"youtube", "instagram", "pinterest", "facebook", "linkedin", "tiktok", "generic"}
    for platform in ("youtube", "instagram", "pinterest", "facebook", "linkedin", "tiktok"):
        assert health[platform]["available"] is True, health
        assert health[platform]["resolvedKeys"], health
    assert "FacebookReel" in health["facebook"]["resolvedKeys"]
    assert health["linkedin"]["resolvedKeys"] == ["LinkedIn"]
    assert health["generic"]["available"] is None  # opt-in hosts have no fixed extractor


def test_capabilities_expose_engine_and_extractor_state():
    caps = capabilities()
    assert caps["engine"] == "yt-dlp"
    assert caps["engineVersion"]
    assert isinstance(caps["impersonation"], bool)
    assert caps["platformExtractors"]["youtube"]["available"] is True
    assert caps["maxHeight"] > 0 and caps["maxDurationSeconds"] > 0


# --------------------------------------------------------------------------- overhaul regressions


def test_transfer_size_rejects_announced_and_streamed_overflow(settings):
    small = dataclasses.replace(settings, max_filesize_bytes=100)
    for downloaded, total in ((101, None), (0, 101), (1_000, 1_000)):
        with pytest.raises(MediaError) as excinfo:
            _enforce_transfer_size(downloaded, total, small)
        assert excinfo.value.code == ErrorCode.FILE_TOO_LARGE
    _enforce_transfer_size(100, 100, small)


def test_native_download_uses_refreshed_entry_without_extracting_page_twice(monkeypatch, settings, validated, tmp_path):
    class FakeErrors(Exception):
        pass

    processed: list[dict] = []

    class FakeYtdlp:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def download(self, urls):
            raise FakeErrors(f"unexpected second page extraction: {urls}")

        def process_ie_result(self, entry, download=True):
            processed.append(entry)
            entry["title"] = "mutated copy"
            target = Path(self.options["outtmpl"]["default"].replace("%(ext)s", "mp4"))
            target.write_bytes(b"deterministic-video")
            # A larger piece left by a multi-stream download must never win.
            target.with_suffix(".f137.mp4").write_bytes(b"unfinished" * 10)
            self.options["post_hooks"][0](str(target))
            return entry

    monkeypatch.setattr(extractors, "_ytdlp", lambda: (FakeYtdlp, FakeErrors))
    monkeypatch.setattr(
        extractors,
        "describe",
        lambda path, settings: {
            "verified": True,
            "sizeBytes": path.stat().st_size,
            "durationSeconds": 2,
            "hasVideo": True,
            "hasAudio": True,
        },
    )
    settings = dataclasses.replace(settings, ffmpeg="/test/ffmpeg", ffprobe="/test/ffprobe")
    entry = {
        "_type": "video",
        "id": "123",
        "title": "Refreshed entry",
        "webpage_url": validated.url,
        "extractor": "youtube",
        "extractor_key": "Youtube",
        "duration": 2,
        "formats": [
            {
                "format_id": "18",
                "url": "https://media.example/video.mp4",
                "ext": "mp4",
                "vcodec": "avc1",
                "acodec": "mp4a",
                "width": 1280,
                "height": 720,
                "http_headers": {"Referer": "https://www.youtube.com/"},
            }
        ],
        "requested_formats": [{"format_id": "stale", "url": "https://stale.example/video"}],
        "requested_downloads": [{"filepath": "/stale/output.mp4"}],
    }
    option = {
        "id": "best",
        "selector": "18",
        "kind": "video",
        "container": "mp4",
        "requiresMerge": False,
        "requiresTranscode": False,
        "height": 720,
    }
    job_dir = tmp_path / "job"
    job_dir.mkdir()

    outcome = YouTubeAdapter()._execute_download(
        validated, option, entry, None, job_dir, settings, lambda event: None
    )

    assert outcome.stored_path.read_bytes() == b"deterministic-video"
    assert len(processed) == 1
    assert processed[0] is not entry
    assert processed[0]["title"] == "mutated copy"
    assert entry["title"] == "Refreshed entry"
    assert "requested_formats" not in processed[0]
    assert "requested_downloads" not in processed[0]
    assert processed[0]["formats"][0]["http_headers"] == {"Referer": "https://www.youtube.com/"}
    assert entry["requested_formats"][0]["format_id"] == "stale"


def test_best_option_selector_resolves_to_its_advertised_streams(settings):
    entry = {
        "_type": "video",
        "id": "abcdefghijk",
        "title": "Selector consistency",
        "extractor": "youtube",
        "extractor_key": "Youtube",
        "webpage_url": "https://www.youtube.com/watch?v=abcdefghijk",
        "duration": 2,
        "formats": [
            {
                "format_id": "137", "url": "http://127.0.0.1/avc.mp4", "ext": "mp4",
                "protocol": "http", "vcodec": "avc1", "acodec": "none",
                "width": 1280, "height": 720, "tbr": 1000, "filesize": 1_000_000,
            },
            {
                "format_id": "248", "url": "http://127.0.0.1/vp9.webm", "ext": "webm",
                "protocol": "http", "vcodec": "vp09", "acodec": "none",
                "width": 1280, "height": 720, "tbr": 4000, "filesize": 4_000_000,
            },
            {
                "format_id": "140", "url": "http://127.0.0.1/aac.m4a", "ext": "m4a",
                "protocol": "http", "vcodec": "none", "acodec": "mp4a",
                "abr": 64, "tbr": 64, "filesize": 100_000,
            },
            {
                "format_id": "251", "url": "http://127.0.0.1/opus.webm", "ext": "webm",
                "protocol": "http", "vcodec": "none", "acodec": "opus",
                "abr": 160, "tbr": 160, "filesize": 200_000,
            },
        ],
    }
    option = next(option for option in build_formats(entry, settings) if option["id"] == "best")
    assert option["selector"] == "137+140"
    assert option["container"] == "mp4"
    assert option["sizeBytes"] == 1_100_000
    assert "H.264" in option["codecs"] and "AAC" in option["codecs"]

    options = YouTubeAdapter()._network_options(settings, extractors._CaptureLogger())
    options.update(
        skip_download=True,
        format=option["selector"],
        merge_output_format=option["container"],
    )
    with YoutubeDL(options) as ydl:
        processed = ydl.process_ie_result(copy.deepcopy(entry), download=False)
    selected = processed.get("requested_formats") or [processed]

    # The higher-bitrate VP9/Opus formats must not silently replace the H.264/AAC
    # streams whose codec, container and size were shown to the user.
    assert [fmt["format_id"] for fmt in selected] == ["137", "140"]
    assert processed["vcodec"] == "avc1" and processed["acodec"] == "mp4a"
    assert option["sizeBytes"] == sum(fmt["filesize"] for fmt in selected)


def test_direct_image_delivery_uses_inspected_format_not_url_extension(monkeypatch, settings, tmp_path):
    payload = b"\x89PNG\r\n\x1a\n" + b"deterministic_png" * 8

    def fake_download(url, job_dir, *, stem, expected_ext, settings, progress):
        path = job_dir / f"{stem}.{expected_ext}"
        path.write_bytes(payload)
        return path

    monkeypatch.setattr(extractors, "download_direct", fake_download)
    monkeypatch.setattr(
        extractors,
        "probe_image",
        lambda path, settings: {
            "verified": True,
            "container": "png_pipe",
            "videoCodec": "png",
            "width": 1400,
            "height": 800,
            "sizeBytes": path.stat().st_size,
            "hasVideo": True,
            "hasAudio": False,
        },
    )
    settings = dataclasses.replace(settings, ffmpeg="/test/ffmpeg", ffprobe="/test/ffprobe")
    entry = {
        "title": "Document post",
        "formats": [
            {
                "format_id": "og-0",
                "url": "https://media.example/document-without-extension",
                "ext": "jpg",
                "width": 1400,
                "height": 800,
            }
        ],
    }
    option = {"selector": "og-0", "kind": "image"}
    job_dir = tmp_path / "job"
    job_dir.mkdir()

    outcome = YouTubeAdapter()._execute_direct_download(
        option, entry, job_dir, settings, lambda event: None
    )

    assert outcome.stored_path.read_bytes() == payload
    assert outcome.stored_path.suffix == ".png"
    assert outcome.display_name.endswith(".png")
    assert outcome.mime_type == "image/png"
    assert outcome.container == "png"


def test_fetch_preserves_streaming_size_error_through_ytdlp_wrapping(monkeypatch, settings, validated, tmp_path):
    class FakeErrors(Exception):
        pass

    class FakeYtdlp:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def download(self, urls):
            try:
                self.options["progress_hooks"][0](
                    {"status": "downloading", "downloaded_bytes": 101, "total_bytes": None}
                )
            except MediaError as exc:
                raise FakeErrors("wrapped hook failure") from exc

    monkeypatch.setattr(extractors, "_ytdlp", lambda: (FakeYtdlp, FakeErrors))
    small = dataclasses.replace(settings, max_filesize_bytes=100)
    with pytest.raises(MediaError) as excinfo:
        YouTubeAdapter()._fetch(
            validated,
            small,
            fmt="18",
            dest=tmp_path / "raw.%(ext)s",
            item_index=None,
            progress=lambda event: None,
            label="media",
            weight=(0.0, 1.0),
        )
    assert excinfo.value.code == ErrorCode.FILE_TOO_LARGE


def test_no_output_file_is_retryable_but_never_a_successful_download(monkeypatch, settings, validated, tmp_path):
    class FakeErrors(Exception):
        pass

    class FakeYtdlp:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def download(self, urls):
            return None

    monkeypatch.setattr(extractors, "_ytdlp", lambda: (FakeYtdlp, FakeErrors))
    with pytest.raises(MediaError) as excinfo:
        YouTubeAdapter()._fetch(
            validated,
            settings,
            fmt="18",
            dest=tmp_path / "raw.%(ext)s",
            item_index=None,
            progress=lambda event: None,
            label="media",
            weight=(0.0, 1.0),
        )
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert excinfo.value.retryable is True
    assert list(tmp_path.iterdir()) == []


def test_missing_probe_duration_is_not_accepted_for_long_media():
    assert ffmpeg.duration_is_plausible(None, 600) is False
    assert ffmpeg.duration_is_plausible(None, None) is True
    assert ffmpeg.duration_is_plausible(2.0, 2.0) is True


def test_pipeline_refuses_unverifiable_download_before_network(settings_no_ffmpeg, tmp_path):
    with pytest.raises(MediaError) as excinfo:
        download_media(
            "https://www.youtube.com/watch?v=abcdefghijk",
            "best",
            tmp_path,
            settings=settings_no_ffmpeg,
        )
    assert excinfo.value.code == ErrorCode.EXTRACTOR_UNAVAILABLE


def test_pipeline_forwards_only_an_explicit_pinned_direct_option(
    monkeypatch, settings, validated, tmp_path
):
    verified_settings = dataclasses.replace(settings, ffmpeg="/test/ffmpeg", ffprobe="/test/ffprobe")
    calls = []

    class Outcome:
        def to_dict(self):
            return {"storedPath": "unused"}

    class Adapter:
        def download(self, *args, **kwargs):
            calls.append(kwargs)
            return Outcome()

    monkeypatch.setattr(pipeline, "normalize_url", lambda *_args: validated)
    monkeypatch.setattr(pipeline, "get_adapter", lambda *_args: Adapter())
    download_media(validated.url, "best", tmp_path, settings=verified_settings)
    direct_option = {"id": "best", "directSource": {"url": "https://media.example.com/image.jpg"}}
    download_media(
        validated.url,
        "best",
        tmp_path,
        settings=verified_settings,
        direct_option=direct_option,
    )

    assert "direct_option" not in calls[0]
    assert calls[1]["direct_option"] is direct_option


def test_provider_network_policies_are_bounded_and_isolated(settings):
    logger = extractors._CaptureLogger()
    youtube = YouTubeAdapter()._network_options(settings, logger)
    instagram = InstagramAdapter()._network_options(settings, logger)
    pinterest = PinterestAdapter()._network_options(settings, logger)
    assert youtube["socket_timeout"] == 30 and youtube["fragment_retries"] == 3
    assert youtube["trim_file_name"] is False
    assert instagram["retries"] == 1 and instagram["extractor_retries"] == 0
    assert pinterest["retries"] == 1 and pinterest["fragment_retries"] == 1

    filtered = ytdlp_base_options(
        settings,
        logger,
        policy={"retries": 0, "format": "user-controlled", "cookiefile": "secret"},
    )
    assert filtered["retries"] == 0
    assert "format" not in filtered and "cookiefile" not in filtered

    bounded = ytdlp_base_options(
        settings,
        logger,
        policy={"socket_timeout": 0, "retries": 999, "extractor_retries": -2, "fragment_retries": True},
    )
    assert bounded["socket_timeout"] == 1
    assert bounded["retries"] == 10
    assert bounded["extractor_retries"] == 0
    assert bounded["fragment_retries"] == settings.fragment_retries


def test_audio_mime_uses_media_kind_not_only_container_extension():
    assert _mime_for("webm", "audio") == "audio/webm"
    assert _mime_for("webm", "video") == "video/webm"
    assert _mime_for("mp4", "audio") == "audio/mp4"
    assert _mime_for("mp4", "video") == "video/mp4"
    assert _mime_for("mkv", "audio") == "audio/x-matroska"
    assert _mime_for("aac", "audio") == "audio/aac"
    assert _mime_for("flv", "video") == "video/x-flv"
    assert _mime_for("3gp", "video") == "video/3gpp"
    assert _mime_for("ts", "video") == "video/mp2t"
    assert _mime_for("avi", "video") == "video/x-msvideo"
    assert _mime_for("heic", "image") == "image/heic"
    assert _mime_for("bmp", "image") == "image/bmp"
    assert _mime_for("tiff", "image") == "image/tiff"
    assert _mime_for("ogg", "video") == "video/ogg"


def test_format_options_omit_unknown_containers_and_keep_actual_audio_container(settings):
    settings = dataclasses.replace(settings, ffmpeg=None, ffprobe=None)
    unknown = {
        "formats": [
            {"format_id": "x", "ext": "xyz", "vcodec": "avc1", "acodec": "mp4a", "height": 720}
        ]
    }
    assert build_formats(unknown, settings) == []

    audio = {
        "formats": [
            {"format_id": "ogg-a", "ext": "ogg", "vcodec": "none", "acodec": "opus", "abr": 128},
            {"format_id": "mov-a", "ext": "mov", "vcodec": "none", "acodec": "mp4a", "abr": 128},
        ]
    }
    options = build_formats(audio, settings)
    assert [(option["id"], option["container"]) for option in options] == [("a-opus", "ogg")]
    assert "OGG" in options[0]["label"]
    assert "WebM" not in options[0]["label"]


def test_finalized_media_file_rejects_partial_empty_ambiguous_and_foreign_outputs(tmp_path):
    source = tmp_path / "src"
    source.mkdir()
    template = source / "raw.%(ext)s"
    final = source / "raw.webm"
    final.write_bytes(b"media")
    partial = source / "raw.mp4.part"
    partial.write_bytes(b"partial download")
    empty = source / "raw.mp4"
    empty.touch()
    foreign = tmp_path / "raw.webm"
    foreign.write_bytes(b"foreign")
    symlink = source / "raw.mkv"
    symlink.symlink_to(foreign)

    assert extractors._finalized_media_file(template, [str(final)]) == final
    for outputs in ([], [str(partial)], [str(empty)], [str(foreign)], [str(symlink)], [str(final), str(empty)]):
        assert extractors._finalized_media_file(template, outputs) is None
