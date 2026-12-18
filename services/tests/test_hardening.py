"""Phase 2 hardening tests: output verification, storage guards, merge fallback,
adapter isolation and extractor health."""
from __future__ import annotations

import dataclasses
import shutil
import subprocess
from pathlib import Path

import pytest

from media_core import extractors, ffmpeg
from media_core.config import Settings
from media_core.errors import ErrorCode, MediaError, map_extractor_error
from media_core.extractors import (
    FacebookAdapter,
    GenericAdapter,
    InstagramAdapter,
    LinkedInAdapter,
    PinterestAdapter,
    YouTubeAdapter,
    _expected_streams,
    _impersonate_target,
    _require_disk_space,
    _verify_output,
    get_adapter,
    supported_platforms,
    ytdlp_base_options,
)
from media_core.pipeline import capabilities, platform_extractor_health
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
    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None):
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
    info = {"hasVideo": True, "hasAudio": True, "durationSeconds": 3.0}
    with pytest.raises(MediaError) as excinfo:
        _verify_output(info, kind="video", expects_video=True, expects_audio=True, expected_duration=600)
    assert excinfo.value.code == ErrorCode.EXTRACTOR_FAILURE
    assert excinfo.value.retryable is True
    assert excinfo.value.to_public_dict()["message"]


def test_verify_output_ignores_short_items_and_unknown_durations():
    short = {"hasVideo": True, "hasAudio": False, "durationSeconds": 2.0}
    _verify_output(short, kind="video", expects_video=True, expects_audio=False, expected_duration=2.0)
    unknown = {"hasVideo": True, "hasAudio": False, "durationSeconds": 10.0}
    _verify_output(unknown, kind="video", expects_video=True, expects_audio=False, expected_duration=None)
    close = {"hasVideo": True, "hasAudio": False, "durationSeconds": 61.0}
    _verify_output(close, kind="video", expects_video=True, expects_audio=False, expected_duration=62.0)


def test_verify_output_requires_expected_streams():
    with pytest.raises(MediaError) as video_error:
        _verify_output(
            {"hasVideo": False, "hasAudio": True, "durationSeconds": 30.0},
            kind="video", expects_video=True, expects_audio=False, expected_duration=30.0,
        )
    assert video_error.value.code == ErrorCode.FFMPEG_FAILURE

    with pytest.raises(MediaError) as audio_error:
        _verify_output(
            {"hasVideo": True, "hasAudio": False, "durationSeconds": 30.0},
            kind="audio", expects_video=False, expects_audio=True, expected_duration=30.0,
        )
    assert audio_error.value.code == ErrorCode.FFMPEG_FAILURE


def test_verify_output_requires_image_dimensions():
    with pytest.raises(MediaError) as excinfo:
        _verify_output({"width": None, "height": None}, kind="image", expects_video=False, expects_audio=False, expected_duration=None)
    assert excinfo.value.code == ErrorCode.FFMPEG_FAILURE


def test_verify_output_skips_when_ffprobe_is_unavailable():
    _verify_output(
        {"verified": False, "sizeBytes": 10},
        kind="video", expects_video=True, expects_audio=True, expected_duration=600.0,
    )


def test_expected_streams_for_merged_audio_and_video_options():
    entry = _merged_entry()
    assert _expected_streams(_merged_option(), entry) == (True, True)
    assert _expected_streams({"kind": "audio", "selector": "140"}, entry) == (False, True)
    assert _expected_streams({"kind": "video", "selector": "137"}, entry) == (True, False)
    # A selector the parser cannot resolve must not invent an audio requirement.
    assert _expected_streams({"kind": "video", "selector": "bestvideo+bestaudio/best"}, entry) == (True, False)


# --------------------------------------------------------------------------- download execution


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
        "generic",
    ]
    adapters = {platform: get_adapter(platform) for platform in Platform}
    assert isinstance(adapters[Platform.YOUTUBE], YouTubeAdapter)
    assert isinstance(adapters[Platform.INSTAGRAM], InstagramAdapter)
    assert isinstance(adapters[Platform.PINTEREST], PinterestAdapter)
    assert isinstance(adapters[Platform.FACEBOOK], FacebookAdapter)
    assert isinstance(adapters[Platform.LINKEDIN], LinkedInAdapter)
    assert isinstance(adapters[Platform.GENERIC], GenericAdapter)
    assert len({id(adapter) for adapter in adapters.values()}) == 6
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
    assert set(health) == {"youtube", "instagram", "pinterest", "facebook", "linkedin", "generic"}
    for platform in ("youtube", "instagram", "pinterest", "facebook", "linkedin"):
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
