from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from media_core import ffmpeg
from media_core.config import REPO_ROOT
from media_core.errors import ErrorCode, MediaError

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
