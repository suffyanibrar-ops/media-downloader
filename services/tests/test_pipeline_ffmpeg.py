from __future__ import annotations

import copy
import functools
import http.server
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from yt_dlp import YoutubeDL

from media_core import ffmpeg
from media_core.config import REPO_ROOT
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import InstagramAdapter, YouTubeAdapter
from media_core.formats import build_formats
from media_core.platforms import Platform, ValidatedUrl

pytestmark = pytest.mark.skipif(
    not __import__("media_core.config", fromlist=["get_settings"]).get_settings().has_ffmpeg,
    reason="FFmpeg binaries are not installed in this environment",
)


@pytest.fixture(scope="module")
def synthetic_media(tmp_path_factory):
    settings = __import__("media_core.config", fromlist=["get_settings"]).get_settings()
    directory = tmp_path_factory.mktemp("synthetic")
    video = directory / "video.mp4"
    audio = directory / "audio.m4a"
    subprocess.run(
        [settings.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(video)],
        check=True,
    )
    subprocess.run(
        [settings.ffmpeg, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
         "-c:a", "aac", str(audio)],
        check=True,
    )
    return video, audio


def test_merge_streams_produces_a_verified_mp4(synthetic_media, tmp_path, settings):
    video, audio = synthetic_media
    out = tmp_path / "merged.mp4"
    ffmpeg.merge_streams(video, audio, out, "mp4", settings)
    info = ffmpeg.describe(out, settings)
    assert info["hasVideo"] and info["hasAudio"]
    assert info["videoCodec"] == "h264"
    assert info["audioCodec"] == "aac"
    assert 1.5 <= (info["durationSeconds"] or 0) <= 2.6
    assert out.stat().st_size > 0


def test_instagram_shaped_single_file_download_survives_deep_job_path(
    synthetic_media, tmp_path, settings, monkeypatch
):
    """A long absolute output path must not be truncated by yt-dlp."""
    video, audio = synthetic_media
    single = video.parent / "instagram-single.mp4"
    ffmpeg.merge_streams(video, audio, single, "mp4", settings)

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, _format, *_args):
            return

    handler = functools.partial(QuietHandler, directory=str(video.parent))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    url = "https://www.instagram.com/reel/ABCDEFGHIJK/"
    validated = ValidatedUrl(
        platform=Platform.INSTAGRAM, url=url, kind="reel", original=url
    )
    entry = {
        "_type": "video",
        "id": "ABCDEFGHIJK",
        "title": "Instagram-shaped single file",
        "webpage_url": url,
        "extractor": "instagram",
        "extractor_key": "Instagram",
        "duration": 2,
        "formats": [
            {
                "format_id": "hd",
                "url": f"http://127.0.0.1:{port}/instagram-single.mp4",
                "ext": "mp4",
                "protocol": "http",
                "vcodec": "avc1",
                "acodec": "mp4a",
                "width": 320,
                "height": 240,
                "filesize": single.stat().st_size,
            },
        ],
    }
    with YoutubeDL({"quiet": True, "skip_download": True}) as ydl:
        processed_entry = ydl.process_ie_result(copy.deepcopy(entry), download=False)
    option = next(option for option in build_formats(processed_entry, settings) if option["id"] == "best")
    assert option["selector"] == "hd"
    assert option["requiresMerge"] is False
    job_dir = tmp_path / "a-deeply-nested-instagram-job-directory-that-exceeds-the-old-path-limit" / "job"
    job_dir.mkdir(parents=True)
    assert len(str(job_dir / "src" / "raw-00000000.mp4")) > 60

    adapter = InstagramAdapter()
    monkeypatch.setattr(
        adapter, "_extract_info_with_fallback", lambda _validated, _settings: processed_entry
    )
    try:
        outcome = adapter.download(
            validated, option["id"], None, job_dir, settings, lambda _event: None
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    assert outcome.stored_path.read_bytes() == single.read_bytes()
    assert outcome.stored_path.parent == job_dir
    assert outcome.container == "mp4"
    assert outcome.mime_type == "video/mp4"
    assert outcome.output_info["verified"] is True
    assert outcome.output_info["hasVideo"] is True
    assert outcome.output_info["hasAudio"] is True
    assert outcome.output_info["videoCodec"] == "h264"
    assert outcome.output_info["audioCodec"] == "aac"


def test_separate_h264_and_opus_streams_download_and_merge_with_real_ytdlp(
    synthetic_media, tmp_path, settings, validated, monkeypatch
):
    """Real local HTTP + yt-dlp + FFmpeg; no provider or mocked downloader."""
    video, audio = synthetic_media

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, _format, *_args):
            return

    opus = video.parent / "audio-opus.webm"
    subprocess.run(
        [
            settings.ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
            "-i", str(audio), "-c:a", "libopus", "-b:a", "128k", str(opus),
        ],
        check=True,
    )
    handler = functools.partial(QuietHandler, directory=str(video.parent))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    entry = {
        "_type": "video",
        "id": "abcdefghijk",
        "title": "Real separate-stream merge",
        "webpage_url": validated.url,
        "extractor": "youtube",
        "extractor_key": "Youtube",
        "duration": 2,
        "formats": [
            {
                "format_id": "137",
                "url": f"http://127.0.0.1:{port}/video.mp4",
                "ext": "mp4",
                "protocol": "http",
                "vcodec": "avc1",
                "acodec": "none",
                "width": 320,
                "height": 240,
            },
            {
                "format_id": "251",
                "url": f"http://127.0.0.1:{port}/audio-opus.webm",
                "ext": "webm",
                "protocol": "http",
                "vcodec": "none",
                "acodec": "opus",
                "abr": 128,
            },
        ],
    }
    # Production passes extract_info(download=False)'s processed result back to
    # _fetch(), including its default requested_formats selection.
    with YoutubeDL({"quiet": True, "skip_download": True}) as ydl:
        processed_entry = ydl.process_ie_result(copy.deepcopy(entry), download=False)
    assert [item["format_id"] for item in processed_entry["requested_formats"]] == ["137", "251"]
    option = next(option for option in build_formats(processed_entry, settings) if option["id"] == "best")
    assert option["selector"] == "137+251"
    assert option["container"] == "mkv"
    job_dir = tmp_path / "real-merge-job"
    job_dir.mkdir()

    adapter = YouTubeAdapter()
    monkeypatch.setattr(
        adapter, "_extract_info_with_fallback", lambda _validated, _settings: processed_entry
    )
    try:
        outcome = adapter.download(
            validated, option["id"], None, job_dir, settings, lambda _event: None
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)

    payload = outcome.stored_path.read_bytes()
    assert payload.startswith(b"\x1aE\xdf\xa3")
    assert outcome.stored_path.suffix == ".mkv"
    assert outcome.container == "mkv"
    assert outcome.mime_type == "video/x-matroska"
    assert outcome.size_bytes == len(payload) > 0
    assert outcome.output_info["verified"] is True
    assert outcome.output_info["hasVideo"] is True
    assert outcome.output_info["hasAudio"] is True
    assert outcome.output_info["videoCodec"] == "h264"
    assert outcome.output_info["audioCodec"] == "opus"


def test_audio_conversion_to_mp3(synthetic_media, tmp_path, settings):
    _, audio = synthetic_media
    out = tmp_path / "converted.mp3"
    ffmpeg.convert_audio_to_mp3(audio, out, settings)
    info = ffmpeg.describe(out, settings)
    assert info["audioCodec"] == "mp3"
    assert info["hasVideo"] is False


def test_missing_binary_reports_ffmpeg_failure(settings_no_ffmpeg, tmp_path, synthetic_media):
    video, audio = synthetic_media
    with pytest.raises(MediaError) as excinfo:
        ffmpeg.merge_streams(video, audio, tmp_path / "x.mp4", "mp4", settings_no_ffmpeg)
    assert excinfo.value.code == ErrorCode.FFMPEG_FAILURE


def test_cli_protocol_returns_structured_errors(tmp_path):
    """The subprocess protocol used by the Next.js worker stays machine-readable."""
    result_file = tmp_path / "result.json"
    env_pythonpath = f"{REPO_ROOT / 'services'}:{REPO_ROOT / '.runtime' / 'pydeps'}"
    completed = subprocess.run(
        [sys.executable, "-m", "media_core.cli", "extract", "--url", "file:///etc/passwd", "--result-file", str(result_file)],
        capture_output=True,
        text=True,
        env={"PATH": "/usr/bin:/bin", "PYTHONPATH": env_pythonpath, "MEDIA_STORAGE_DIR": str(tmp_path)},
        timeout=60,
    )
    assert completed.returncode == 2
    import json

    payload = json.loads(result_file.read_text())
    assert payload["ok"] is False
    assert payload["error"]["code"] == "INVALID_URL"


def test_cli_download_rejects_job_dir_outside_storage_root(tmp_path):
    import json

    job_dir = tmp_path / "outside"
    job_dir.mkdir()
    result_file = tmp_path / "result.json"
    env_pythonpath = f"{REPO_ROOT / 'services'}:{REPO_ROOT / '.runtime' / 'pydeps'}"
    storage = tmp_path / "storage"
    storage.mkdir()
    completed = subprocess.run(
        [
            sys.executable, "-m", "media_core.cli", "download",
            "--url", "https://www.youtube.com/watch?v=abcdefghijk",
            "--option-id", "best", "--job-dir", str(job_dir), "--result-file", str(result_file),
        ],
        capture_output=True,
        text=True,
        env={"PATH": "/usr/bin:/bin", "PYTHONPATH": env_pythonpath, "MEDIA_STORAGE_DIR": str(storage)},
        timeout=60,
    )
    assert completed.returncode == 2
    payload = json.loads(result_file.read_text())
    assert payload["error"]["code"] == "INTERNAL_ERROR"
    assert "escapes storage root" in payload["error"]["detail"]


def test_cli_capabilities_reports_engine():
    import json

    env_pythonpath = f"{REPO_ROOT / 'services'}:{REPO_ROOT / '.runtime' / 'pydeps'}"
    completed = subprocess.run(
        [sys.executable, "-m", "media_core.cli", "capabilities"],
        capture_output=True,
        text=True,
        env={"PATH": "/usr/bin:/bin", "PYTHONPATH": env_pythonpath},
        timeout=60,
    )
    assert completed.returncode == 0, completed.stderr
    payload = json.loads(completed.stdout)
    assert payload["engine"] == "yt-dlp"
    assert payload["engineVersion"]
    assert payload["ejsVersion"]
