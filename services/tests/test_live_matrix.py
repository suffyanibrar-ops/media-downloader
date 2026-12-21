"""Unit tests for the manual live-matrix reporter, not provider evidence.

Real provider acceptance is established only by scripts/verify-live-matrix.py
against a running deployment. These tests use synthetic bytes solely to check
report bookkeeping, redaction, format selection and byte-comparison logic.
"""
from __future__ import annotations

import importlib.util
import json
import sqlite3
from pathlib import Path
from urllib.parse import unquote

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("verify_live_matrix", ROOT / "scripts" / "verify-live-matrix.py")
assert SPEC and SPEC.loader
live = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(live)


def test_safe_url_removes_tracking_and_signed_parameters():
    assert live.safe_url("https://www.youtube.com/watch?v=jNQXAC9IVRw&utm_source=x") == (
        "https://www.youtube.com/watch?v=jNQXAC9IVRw"
    )
    assert live.safe_url("https://cdn.example/video.mp4?sig=secret&exp=999") == "https://cdn.example/video.mp4"
    assert live.safe_url("file:///etc/passwd") == "<invalid-url>"


def test_safe_detail_redacts_urls_and_long_tokens():
    detail = live.safe_detail("GET https://cdn.example/x?sig=abcdef failed token " + "A" * 60)
    assert "https://" not in detail
    assert "A" * 60 not in detail
    assert "<redacted-url>" in detail
    assert "<redacted-token>" in detail


def test_extractor_log_evidence_preserves_provider_and_safe_canonical_url():
    provider, canonical = live.extractor_log_evidence(
        "ERROR: [facebook] post: Unable to download webpage: HTTP Error 404\n"
        "[facebook] Extracting URL: https://www.facebook.com/NASA/posts/pfbid02abc?__tn__=secret"
    )
    assert provider == "facebook"
    assert canonical == "https://www.facebook.com/NASA/posts/pfbid02abc"
    assert live.canonical_url_truncated(canonical) is False
    assert live.canonical_url_truncated("https://www.facebook.com/posts/pfbid02...Cl/") is True
    assert live.canonical_url_truncated(None) is None


def test_magic_and_html_detection_do_not_use_filename():
    assert live.magic_type(b"\x89PNG\r\n\x1a\n" + b"x" * 20) == "png"
    assert live.magic_type(b"\xff\xd8\xff\xe0" + b"x" * 20) == "jpeg"
    assert live.magic_type(b"RIFF\x00\x00\x00\x00WEBP" + b"x" * 20) == "webp"
    assert live.looks_like_html(b"  <!DOCTYPE html><title>error</title>")
    assert not live.looks_like_html(b"\x89PNG\r\n\x1a\n" + b"x" * 20)


def test_choose_format_uses_only_server_options_and_prefers_best():
    media = {
        "formats": [{"id": "p18", "kind": "video"}, {"id": "best", "kind": "video"}],
        "items": [],
    }
    assert live.choose_format(media)["id"] == "best"
    gallery = {
        "formats": [{"id": "wrong-top-level", "kind": "image"}],
        "items": [
            {"index": 4, "formats": [{"id": "image-4", "kind": "image", "itemIndex": 4}]},
            {"index": 8, "formats": [{"id": "image-8", "kind": "image", "itemIndex": 8}]},
        ],
    }
    assert live.choose_format(gallery)["id"] == "image-4"
    assert live.choose_format({"formats": [], "items": []}) is None


def test_format_rows_keep_original_gallery_index():
    media = {"formats": [], "items": [{"index": 7, "formats": [{"id": "image", "label": "Original"}]}]}
    assert live.format_rows(media)[0]["itemIndex"] == 7


def test_summary_separates_metadata_extraction_from_verified_download():
    cases = [
        {"caseId": "ok", "extractionResult": "success", "downloadResult": "success"},
        {"caseId": "metadata", "extractionResult": "success", "downloadResult": "failed", "failureCategory": "download:TIMEOUT"},
        {
            "caseId": "unsupported",
            "extractionResult": "rejected",
            "downloadResult": "not_attempted",
            "failureCategory": "extraction:UNSUPPORTED_PLATFORM",
            "extractionError": {"code": "UNSUPPORTED_PLATFORM"},
        },
        {
            "caseId": "restricted",
            "extractionResult": "failed",
            "downloadResult": "not_attempted",
            "failureCategory": "extraction:FACEBOOK_MEDIA_NOT_FOUND",
            "extractionError": {"code": "FACEBOOK_MEDIA_NOT_FOUND"},
        },
    ]
    totals = live.summarize(cases)
    assert totals["cases"] == 4
    assert totals["successfulExtractions"] == 2
    assert totals["successfulDownloads"] == 1
    assert totals["failedExtractions"] == 2
    assert totals["failedDownloadsAmongSuccessfulExtractions"] == 1
    assert totals["unsupportedMediaTypes"] == 0
    assert totals["unsupportedPlatforms"] == 1
    assert totals["knownRestrictionCases"] == 1
    assert totals["reproducibleFailures"] is None
    assert totals["failureCategories"]["download"] == {"TIMEOUT": 1}
    assert [row["caseId"] for row in totals["knownRestrictions"]] == ["restricted"]


def test_annotation_escapes_workflow_command_data():
    encoded = live.annotation("error", "case", {"detail": "100%\n::error::forged"})
    assert encoded.count("\n") == 0
    assert "%25" in encoded
    assert "\\n" in encoded
    assert json.loads(unquote(encoded.split("::", 2)[2]))["detail"] == "100%\n::error::forged"


def test_annotation_chunks_reconstruct_direct_unicode_within_complete_line_budget():
    payload = {"text": "%·¿í🤹" * 200, "nested": {"ok": True}}
    lines = live.annotation_lines("notice", "Live matrix case: encoding · ¿", payload, chunk_size=256)
    assert len(lines) > 9  # Also exercises the change from one to two title digits.
    parts = []
    titles = []
    for line in lines:
        assert len(line.encode("utf-8")) <= 256, len(line.encode("utf-8"))
        command, message = line.split("::", 2)[1:]
        assert command.startswith("notice title=Live matrix case%3A encoding · ¿ [")
        titles.append(command.removeprefix("notice title="))
        parts.append(unquote(message))
    assert [title.rsplit(" [", 1)[-1] for title in titles] == [
        f"{index}/{len(lines)}]" for index in range(1, len(lines) + 1)
    ]
    reconstructed = "".join(parts)
    assert "\\u00b7" not in reconstructed
    assert "\\ud83e" not in reconstructed
    assert json.loads(reconstructed) == payload


def test_compact_acceptance_report_preserves_download_proof_and_round_trips():
    case = {
        "caseId": "photo",
        "inputUrl": "https://www.instagram.com/p/AbCdEf12345/",
        "extractionResult": "success",
        "downloadResult": "success",
        "mediaType": "image",
        "availableQualities": [{"id": "large", "label": "omitted duplicate ladder"}],
        "selectedFormat": {"id": "img-image-0", "kind": "image"},
        "actualFileType": {"magic": "jpeg"},
        "byteSize": 1234,
        "download": {
            "result": "success",
            "checks": {"endpointMatchesStored": True, "endpointFfprobe": True},
            "stored": {
                "byteSize": 1234,
                "sha256": "a" * 64,
                "ffprobe": {"ok": True, "width": 1080, "height": 1350},
                "signedPath": "/private/must-not-be-copied",
            },
            "endpoint": {
                "httpStatus": 200,
                "byteSize": 1234,
                "sha256": "a" * 64,
                "ffprobe": {"ok": True, "width": 1080, "height": 1350},
            },
            "apiFile": {"name": "photo.jpg", "sizeBytes": 1234, "mimeType": "image/jpeg", "info": {"duplicate": True}},
        },
    }
    compact = live.compact_case(case)
    assert "availableQualities" not in compact
    assert compact["selectedFormat"] == {"id": "img-image-0", "kind": "image"}
    assert compact["download"]["stored"]["sha256"] == "a" * 64
    assert compact["download"]["stored"]["ffprobe"]["width"] == 1080
    assert compact["download"]["endpoint"]["ffprobe"]["height"] == 1350
    assert "signedPath" not in compact["download"]["stored"]
    assert "info" not in compact["download"]["apiFile"]

    payload = live.compact_acceptance_report([case], live.summarize([case]))
    lines = live.annotation_lines("notice", "Live matrix acceptance report", payload, chunk_size=3500)
    assert len(lines) <= 10
    reconstructed = "".join(unquote(line.split("::", 2)[2]) for line in lines)
    assert json.loads(reconstructed) == payload


def test_acceptance_annotations_fail_loudly_instead_of_exceeding_github_quota():
    with pytest.raises(RuntimeError, match="GitHub allows 10 per step"):
        live.acceptance_annotation_lines("notice", {"text": "x" * 40_000})


def test_annotation_rejects_a_title_that_cannot_fit_the_complete_line_budget():
    with pytest.raises(ValueError, match="title leaves too little room"):
        live.annotation_lines("notice", "x" * 300, {"ok": True}, chunk_size=256)


def _verification_db(path: Path, stored: Path, size: int) -> None:
    with sqlite3.connect(path) as connection:
        connection.execute(
            "CREATE TABLE media_jobs (id TEXT, status TEXT, media TEXT, error_code TEXT, error_message TEXT, "
            "error_detail TEXT, stored_path TEXT, file_size INTEGER, mime_type TEXT, output_info TEXT, "
            "attempts INTEGER, download_attempts INTEGER)"
        )
        connection.execute(
            "INSERT INTO media_jobs (id, status, stored_path, file_size, mime_type, attempts, download_attempts) "
            "VALUES (?, 'completed', ?, ?, 'image/png', 1, 1)",
            (stored.parent.parent.name, str(stored), size),
        )


def _probe_ok(_ffprobe: str, path: Path):
    return {
        "ok": True,
        "container": "png_pipe",
        "durationSeconds": None,
        "sizeBytes": path.stat().st_size,
        "streamTypes": ["video"],
        "codecs": ["png"],
        "width": 1,
        "height": 1,
        "error": None,
    }


class _FakeClient:
    def __init__(self, payload: bytes, content_type: str = "image/png"):
        self.payload = payload
        self.content_type = content_type

    def call(self, *_args, **_kwargs):
        return 200, {"content-type": self.content_type, "content-disposition": "attachment; filename=\"x.png\""}, self.payload


def test_verify_download_requires_matching_stored_and_endpoint_bytes(tmp_path, monkeypatch):
    monkeypatch.setattr(live, "probe_file", _probe_ok)
    job_id = "12345678-1234-4234-8234-123456789abc"
    root = tmp_path / "jobs"
    stored = root / job_id / "download-1" / "image.png"
    stored.parent.mkdir(parents=True)
    payload = b"\x89PNG\r\n\x1a\n" + b"synthetic-harness-test"
    stored.write_bytes(payload)
    database = tmp_path / "jobs.sqlite"
    _verification_db(database, stored, len(payload))
    full = {"job": {"file": {"sizeBytes": len(payload), "info": {"verified": True}}}}

    matched = live.verify_download(_FakeClient(payload), job_id, "token", full, database, root, "ffprobe")
    assert matched["result"] == "success", matched
    assert all(matched["checks"].values())
    assert matched["stored"]["sha256"] == matched["endpoint"]["sha256"]

    changed = live.verify_download(_FakeClient(payload + b"changed"), job_id, "token", full, database, root, "ffprobe")
    assert changed["result"] == "failed_verification"
    assert changed["checks"]["endpointMatchesStored"] is False
    assert changed["checks"]["apiReportedSizeMatches"] is False


def test_verify_download_rejects_png_bytes_mislabeled_as_jpeg(tmp_path, monkeypatch):
    monkeypatch.setattr(live, "probe_file", _probe_ok)
    job_id = "12345678-1234-4234-8234-123456789abc"
    root = tmp_path / "jobs"
    stored = root / job_id / "download-1" / "image.png"
    stored.parent.mkdir(parents=True)
    payload = b"\x89PNG\r\n\x1a\n" + b"synthetic-harness-test"
    stored.write_bytes(payload)
    database = tmp_path / "jobs.sqlite"
    _verification_db(database, stored, len(payload))
    full = {"job": {"file": {"sizeBytes": len(payload), "info": {"verified": True}}}}

    mislabeled = live.verify_download(
        _FakeClient(payload, "image/jpeg"), job_id, "token", full, database, root, "ffprobe"
    )

    assert mislabeled["result"] == "failed_verification"
    assert mislabeled["checks"]["mimeMatchesInspectedMedia"] is False


def test_extraction_wait_timeout_is_harness_error_and_cancels_active_job(tmp_path, monkeypatch):
    job_id = "12345678-1234-4234-8234-123456789abc"

    class TimeoutClient:
        def __init__(self):
            self.calls = []

        def json(self, method, path, body=None, token=None, timeout=60):
            self.calls.append((method, path))
            if method == "POST" and path == "/api/v1/extract":
                return 202, {"job": {"id": job_id, "platform": "youtube", "sourceUrl": body["url"]}, "jobToken": "token"}
            if method == "GET":
                return 200, {"job": {"id": job_id, "status": "extracting"}}
            if method == "DELETE":
                return 200, {"job": {"id": job_id, "status": "cancelled"}}
            raise AssertionError((method, path))

    monkeypatch.setattr(live, "wait_for_job", lambda *_args, **_kwargs: {"waitError": "client wait expired"})
    client = TimeoutClient()
    result = live.run_case(
        {"id": "timeout", "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"},
        client,
        tmp_path / "unused.sqlite",
        tmp_path / "jobs",
        "ffprobe",
        1,
        1,
    )
    assert result["extractionResult"] == "harness_timeout"
    assert result["failureCategory"] == "harness:WAIT_TIMEOUT"
    assert result["harnessError"] is True
    assert result["cleanup"] == "cancelled extracting job through API"
    assert ("DELETE", f"/api/v1/jobs/{job_id}") in client.calls


def test_default_matrix_covers_required_and_currently_supported_platforms():
    ids = {case["id"] for case in live.DEFAULT_CASES}
    assert {
        "facebook_photo", "facebook_multi_photo", "facebook_video", "facebook_reel", "facebook_required_share",
        "instagram_post", "instagram_reel", "tiktok_video", "youtube_video", "pinterest_pin", "linkedin_post",
    } <= ids
    share = next(case for case in live.DEFAULT_CASES if case["id"] == "facebook_required_share")
    assert share["url"] == "https://www.facebook.com/share/p/1Mgke8vaG8/"
