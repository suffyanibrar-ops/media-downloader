"""Payload integrity: a web page must never be accepted as media."""
from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from media_core import extractors
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import YouTubeAdapter, _verify_output
from media_core.ffmpeg import looks_like_error_document


@pytest.mark.parametrize(
    "payload",
    [
        b"<!DOCTYPE html><html><head><title>403</title></head></html>",
        b"  \n<html lang=en><body>Error</body></html>",
        b"<?xml version='1.0'?><Error><Code>AccessDenied</Code></Error>",
        b'{"error": "expired token"}',
        b'{"errors":[]}',
    ],
)
def test_error_documents_are_detected(tmp_path, payload):
    path = tmp_path / "payload.bin"
    path.write_bytes(payload)
    assert looks_like_error_document(path) is True


@pytest.mark.parametrize(
    "payload",
    [
        b"\x00\x00\x00\x18ftypmp42",  # mp4
        b"ID3\x04\x00\x00\x00\x00\x00\x00",  # mp3 with ID3 tag
        b"OggS\x00\x02",  # ogg
        b"\x1aE\xdf\xa3",  # matroska
        b"\xff\xd8\xff\xe0\x00\x10JFIF",  # jpeg
        b"RIFF\x24\x00\x00\x00WEBPVP8 ",  # webp
        b"",  # empty file: not classified as a document
    ],
)
def test_real_media_is_not_flagged(tmp_path, payload):
    path = tmp_path / "payload.bin"
    path.write_bytes(payload)
    assert looks_like_error_document(path) is False


def test_missing_file_is_not_flagged(tmp_path):
    assert looks_like_error_document(tmp_path / "nope.bin") is False


def _fake_fetch_returning(payload: bytes):
    def fake_fetch(self, validated, settings, *, fmt, dest, item_index, progress, label, weight, merge_container=None):
        target = Path(str(dest).replace("%(ext)s", "mp4"))
        target.write_bytes(payload)
        return target

    return fake_fetch


def test_download_rejects_html_masquerading_as_media(monkeypatch, settings, validated, tmp_path):
    """A signed CDN URL that returns an error page must fail the job, not 'succeed'."""
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    monkeypatch.setattr(
        YouTubeAdapter,
        "_fetch",
        _fake_fetch_returning(b"<!DOCTYPE html><html><body>403 Forbidden</body></html>"),
    )
    option = {
        "id": "p18",
        "kind": "video",
        "container": "mp4",
        "selector": "18",
        "requiresMerge": False,
        "requiresTranscode": False,
        "height": 360,
        "width": 640,
    }
    entry = {
        "title": "HTML Error Page",
        "duration": 30,
        "formats": [{"format_id": "18", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 360}],
    }

    with pytest.raises(MediaError) as excinfo:
        YouTubeAdapter()._execute_download(validated, option, entry, None, job_dir, settings, lambda _e: None)

    error = excinfo.value
    assert error.code == ErrorCode.EXTRACTOR_FAILURE
    assert error.retryable is True
    assert "web page instead of media" in error.to_public_dict()["message"]
    # The bad payload must not be left behind.
    leftovers = [p for p in job_dir.rglob("*") if p.is_file()]
    assert leftovers == [], leftovers


def test_download_accepts_binary_payload_past_the_guard(monkeypatch, settings, validated, tmp_path):
    """A binary payload passes the HTML guard; the next gate (ffprobe) is what fails here."""
    job_dir = tmp_path / "job"
    job_dir.mkdir()
    real = Path(__file__).parent / "fixtures" / "tiny.mp4"
    real.parent.mkdir(parents=True, exist_ok=True)
    if not real.exists():
        real.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64)
    monkeypatch.setattr(
        YouTubeAdapter, "_fetch", _fake_fetch_returning(real.read_bytes())
    )
    option = {
        "id": "p18",
        "kind": "video",
        "container": "mp4",
        "selector": "18",
        "requiresMerge": False,
        "requiresTranscode": False,
    }
    entry = {
        "title": "Binary payload",
        "duration": 1,
        "formats": [{"format_id": "18", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"}],
    }
    if not settings.has_ffmpeg:
        pytest.skip("ffprobe not installed")
    with pytest.raises(MediaError) as excinfo:
        YouTubeAdapter()._execute_download(validated, option, entry, None, job_dir, settings, lambda _e: None)
    # Reached the ffprobe/verification stage rather than the HTML guard.
    assert "web page instead of media" not in excinfo.value.to_public_dict()["message"]


def test_verify_output_still_rejects_missing_streams():
    with pytest.raises(MediaError):
        _verify_output(
            {"hasVideo": False, "hasAudio": False, "durationSeconds": 10.0},
            kind="video",
            expects_video=True,
            expects_audio=True,
            expected_duration=10.0,
        )
