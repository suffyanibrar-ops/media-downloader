"""Tests for the opt-in Pinterest live acceptance script; no external network."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from media_core.config import REPO_ROOT
from media_core.errors import ErrorCode, MediaError
from media_core.platforms import Platform, ValidatedUrl

SCRIPT = REPO_ROOT / "scripts" / "test-pinterest-live.py"
SPEC = importlib.util.spec_from_file_location("pinterest_live_script", SCRIPT)
assert SPEC and SPEC.loader
live = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(live)

PIN_URL = "https://www.pinterest.com/pin/397301998357859651/"


def test_select_download_uses_server_offered_format():
    media = {"formats": [{"id": "img-og-0"}, {"id": "img-og-1"}], "items": []}
    assert live._select_download(media, None, None) == ("img-og-0", None)
    assert live._select_download(media, "img-og-1", None) == ("img-og-1", None)
    with pytest.raises(MediaError) as excinfo:
        live._select_download(media, "invented", None)
    assert excinfo.value.code == ErrorCode.FORMAT_UNAVAILABLE


def test_select_download_requires_an_explicit_gallery_item():
    media = {
        "formats": [],
        "items": [
            {"index": 0, "formats": [{"id": "e0-img-0", "itemIndex": 0}]},
            {"index": 1, "formats": [{"id": "e1-img-0", "itemIndex": 1}]},
        ],
    }
    with pytest.raises(MediaError) as excinfo:
        live._select_download(media, None, None)
    assert excinfo.value.code == ErrorCode.FORMAT_UNAVAILABLE
    assert live._select_download(media, "e1-img-0", 1) == ("e1-img-0", 1)
    with pytest.raises(MediaError):
        live._select_download(media, None, 2)


def test_select_download_uses_original_index_for_compacted_gallery_items():
    media = {
        "formats": [],
        "items": [
            {"index": 1, "formats": [{"id": "e1-img", "itemIndex": 1}]},
            {"index": 3, "formats": [{"id": "e3-img", "itemIndex": 3}]},
        ],
    }

    assert live._select_download(media, "e1-img", 1) == ("e1-img", 1)
    assert live._select_download(media, "e3-img", 3) == ("e3-img", 3)
    assert live._select_download({"formats": [], "items": [media["items"][1]]}, None, None) == ("e3-img", 3)
    with pytest.raises(MediaError) as excinfo:
        live._select_download(media, "e3-img", 1)
    assert excinfo.value.code == ErrorCode.FORMAT_UNAVAILABLE


def test_download_requires_separate_confirmation_before_any_network(tmp_path):
    report_path = tmp_path / "report.json"
    env = dict(
        os.environ,
        CONFIRM_PUBLIC="true",
        CONFIRM_DOWNLOAD="false",
        PINTEREST_SHORT_URL="https://pin.it/AbCdEf123",
        PYTHONPATH=str(REPO_ROOT / "services"),
    )
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--download", "--json-out", str(report_path)],
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert result.returncode == 2
    report = json.loads(report_path.read_text())
    assert report["ok"] is False and report["mode"] == "download"
    assert report["code"] == "CONFIRMATION_REQUIRED"


def _mock_live_main(monkeypatch, settings, tmp_path, download_impl, *extra_args):
    report_path = tmp_path / "live-report.json"
    validated = ValidatedUrl(Platform.PINTEREST, PIN_URL, "pin", "https://pin.it/AbCdEf123")
    monkeypatch.setattr(
        sys,
        "argv",
        [str(SCRIPT), "--download", "--json-out", str(report_path), *extra_args],
    )
    monkeypatch.setenv("CONFIRM_PUBLIC", "true")
    monkeypatch.setenv("CONFIRM_DOWNLOAD", "true")
    monkeypatch.setenv("PINTEREST_SHORT_URL", "https://pin.it/AbCdEf123")
    monkeypatch.setattr(live, "get_settings", lambda: settings)
    monkeypatch.setattr(live, "normalize_url", lambda raw, st: validated)
    monkeypatch.setattr(
        live,
        "extract_media",
        lambda url, st: {
            "title": "Example image Pin",
            "kind": "image",
            "itemCount": 1,
            "formats": [{"id": "img-og-0", "kind": "image"}],
            "items": [],
        },
    )
    monkeypatch.setattr(live, "download_media", download_impl)
    return report_path


def test_successful_download_report_hashes_bytes_and_cleans_tempdir(monkeypatch, settings, tmp_path):
    payload = b"\xff\xd8\xff\xe0" + b"live-script-test" * 64
    job_dirs: list[Path] = []

    def fake_download(url, option_id, job_dir, *, item_index, settings):
        job_dirs.append(job_dir)
        assert url == PIN_URL and option_id == "img-og-0" and item_index is None
        path = job_dir / "image.jpg"
        path.write_bytes(payload)
        return {
            "storedPath": str(path),
            "fileName": "example.jpg",
            "mimeType": "image/jpeg",
            "container": "jpg",
            "sizeBytes": len(payload),
            "outputInfo": {"width": 1200, "height": 1600, "hasVideo": True, "hasAudio": False},
        }

    report_path = _mock_live_main(monkeypatch, settings, tmp_path, fake_download)
    assert live.main() == 0
    report = json.loads(report_path.read_text())
    assert report["ok"] is True and report["mode"] == "download"
    assert report["download"]["sizeBytes"] == len(payload)
    assert report["download"]["sha256"] == hashlib.sha256(payload).hexdigest()
    assert report["download"]["width"] == 1200 and report["download"]["height"] == 1600
    assert "storedPath" not in report["download"]
    assert job_dirs and not job_dirs[0].exists()


def test_failed_download_cannot_remain_marked_successful(monkeypatch, settings, tmp_path):
    def fail_download(*args, **kwargs):
        raise MediaError(ErrorCode.SERVICE_UNAVAILABLE, retryable=True)

    report_path = _mock_live_main(monkeypatch, settings, tmp_path, fail_download)
    assert live.main() == 1
    report = json.loads(report_path.read_text())
    assert report["ok"] is False
    assert report["code"] == ErrorCode.SERVICE_UNAVAILABLE
    assert report["retryable"] is True
    assert "download" not in report
