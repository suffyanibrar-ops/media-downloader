"""Deterministic tests for the manual Facebook integration diagnostic."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from media_core import extractors
from media_core.config import REPO_ROOT
from media_core.errors import ErrorCode, MediaError
from media_core.platforms import Platform, ValidatedUrl

SCRIPT = REPO_ROOT / "scripts" / "test-facebook-live.py"
SPEC = importlib.util.spec_from_file_location("facebook_live_script", SCRIPT)
assert SPEC and SPEC.loader
live = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(live)

SHARE_URL = "https://www.facebook.com/share/p/1Mgke8vaG8/"
POST_URL = "https://www.facebook.com/nasa/posts/pfbid0MW5S6ETQoHH2i63SNLUwdG7SoeKyrQvvHz1zh4MyGKxzgR3RwHepLS43wVPeS49Rl/"


def test_report_urls_keep_meaningful_params_and_drop_tracking_or_secrets():
    assert live._safe_url("https://www.facebook.com/watch/?v=10153231379946729&ref=share&secret=do-not-copy") == (
        "https://www.facebook.com/watch/?v=10153231379946729"
    )
    assert live._safe_url("https://www.facebook.com/photo/?fbid=1580109494162175&set=a.123&id=100000000000000&type=3") == (
        "https://www.facebook.com/photo/?fbid=1580109494162175&set=a.123&id=100000000000000&type=3"
    )


def test_download_requires_separate_confirmation(tmp_path):
    report_path = tmp_path / "report.json"
    env = dict(os.environ, CONFIRM_PUBLIC="true", CONFIRM_DOWNLOAD="false", FACEBOOK_URL=SHARE_URL, PYTHONPATH=str(REPO_ROOT / "services"))
    result = subprocess.run(
        [sys.executable, str(SCRIPT), "--download", "--json-out", str(report_path)],
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert result.returncode == 2
    assert json.loads(report_path.read_text())["code"] == "CONFIRMATION_REQUIRED"


def test_select_option_supports_single_and_multiple_media():
    single = {"formats": [{"id": "image-0"}, {"id": "image-1"}], "items": []}
    assert live._select_option(single, None, None) == ("image-0", None)
    assert live._select_option(single, "image-1", None) == ("image-1", None)
    multiple = {
        "formats": [],
        "items": [
            {"index": 0, "formats": [{"id": "e0-image"}]},
            {"index": 1, "formats": [{"id": "e1-image"}]},
        ],
    }
    with pytest.raises(MediaError):
        live._select_option(multiple, None, None)
    assert live._select_option(multiple, "e1-image", 1) == ("e1-image", 1)

    noncontiguous = {
        "formats": [],
        "items": [
            {"index": 1, "formats": [{"id": "e1-audio", "kind": "audio"}]},
            {"index": 3, "formats": [{"id": "e3-image", "kind": "image"}]},
        ],
    }
    assert live._select_option(noncontiguous, "e3-image", 3) == ("e3-image", 3)
    with pytest.raises(MediaError):
        live._select_option(noncontiguous, "e3-image", 1)
    assert [row["itemIndex"] for row in live._format_summaries(noncontiguous)] == [1, 3]
    assert live._select_option({"formats": [], "items": [noncontiguous["items"][1]]}, None, None) == (
        "e3-image",
        3,
    )


def _mock_main(monkeypatch, settings, tmp_path, media, download_impl):
    report_path = tmp_path / "facebook-report.json"
    validated = ValidatedUrl(Platform.FACEBOOK, SHARE_URL, "post", SHARE_URL)
    monkeypatch.setattr(sys, "argv", [str(SCRIPT), "--download", "--json-out", str(report_path)])
    monkeypatch.setenv("CONFIRM_PUBLIC", "true")
    monkeypatch.setenv("CONFIRM_DOWNLOAD", "true")
    monkeypatch.setenv("FACEBOOK_URL", SHARE_URL)
    monkeypatch.setattr(live, "get_settings", lambda: settings)
    monkeypatch.setattr(live, "normalize_url", lambda raw, st: validated)
    monkeypatch.setattr(extractors, "resolve_redirects", lambda url, **kwargs: POST_URL)

    def fake_extract(raw, st):
        # The real pipeline reaches the resolver through FacebookAdapter.
        extractors.resolve_redirects(SHARE_URL)
        return media

    monkeypatch.setattr(live, "extract_media", fake_extract)
    monkeypatch.setattr(live, "download_media", download_impl)
    return report_path


def test_report_traces_resolution_and_verifies_downloaded_bytes(monkeypatch, settings, tmp_path):
    payload = b"\xff\xd8\xff\xe0" + b"facebook-live-test" * 32
    media = {
        "title": "Public photo",
        "kind": "image",
        "itemCount": 1,
        "formats": [{"id": "img-0", "kind": "image", "label": "Source", "container": "jpg"}],
        "items": [],
        "sourceUrl": SHARE_URL,
        "webpageUrl": POST_URL,
    }
    job_dirs: list[Path] = []

    def fake_download(raw, option_id, job_dir, *, item_index, settings):
        job_dirs.append(job_dir)
        path = job_dir / "photo.jpg"
        path.write_bytes(payload)
        return {
            "storedPath": str(path),
            "fileName": "photo.jpg",
            "mimeType": "image/jpeg",
            "container": "jpg",
            "sizeBytes": len(payload),
            "outputInfo": {
                "verified": True,
                "sizeBytes": len(payload),
                "width": 1200,
                "height": 800,
                "hasVideo": False,
                "hasAudio": False,
            },
        }

    report_path = _mock_main(monkeypatch, settings, tmp_path, media, fake_download)
    assert live.main() == 0
    report = json.loads(report_path.read_text())
    assert report["ok"] is True
    assert report["normalizedUrl"] == SHARE_URL
    assert report["resolvedUrl"] == POST_URL
    assert report["trace"][0]["output"] == POST_URL
    assert report["download"]["sha256"] == hashlib.sha256(payload).hexdigest()
    assert report["download"]["width"] == 1200
    assert job_dirs and not job_dirs[0].exists()


@pytest.mark.parametrize(
    ("output_info", "expected_code"),
    [
        ({"verified": False, "sizeBytes": 4}, ErrorCode.EXTRACTOR_UNAVAILABLE),
        ({"verified": True, "sizeBytes": 999}, ErrorCode.EXTRACTOR_FAILURE),
    ],
)
def test_manual_download_rejects_unverified_or_inconsistent_output(
    monkeypatch, settings, output_info, expected_code
):
    media = {"formats": [{"id": "img-0"}], "items": []}

    def fake_download(raw, option_id, job_dir, *, item_index, settings):
        path = job_dir / "photo.jpg"
        path.write_bytes(b"test")
        return {
            "storedPath": str(path),
            "fileName": "photo.jpg",
            "mimeType": "image/jpeg",
            "container": "jpg",
            "sizeBytes": 4,
            "outputInfo": output_info,
        }

    monkeypatch.setattr(live, "download_media", fake_download)
    with pytest.raises(MediaError) as excinfo:
        live._download_one(SHARE_URL, media, settings, None, None)
    assert excinfo.value.code == expected_code


def test_empty_extraction_does_not_claim_post_is_deleted(monkeypatch, settings, tmp_path):
    media = {"formats": [], "items": [], "webpageUrl": POST_URL}
    report_path = _mock_main(monkeypatch, settings, tmp_path, media, lambda *args, **kwargs: None)
    monkeypatch.setattr(sys, "argv", [str(SCRIPT), "--json-out", str(report_path)])
    assert live.main() == 1
    report = json.loads(report_path.read_text())
    assert report["ok"] is False
    assert report["code"] == ErrorCode.UNSUPPORTED_CONTENT
    assert "availability is unknown" in report["message"]
    assert "deleted" not in report["message"].lower()
