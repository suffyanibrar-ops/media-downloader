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


def test_client_isolates_matrix_identity_with_an_opt_in_validated_header(monkeypatch):
    requests = []

    class Response:
        status = 200
        headers = {}

        def read(self):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

    def fake_urlopen(request, timeout):
        requests.append(request)
        return Response()

    monkeypatch.setattr(live.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setenv("MEDIA_MATRIX_CLIENT_IP", "192.0.2.10")
    live.Client("http://127.0.0.1:3100").call("GET", "/api/health")
    monkeypatch.delenv("MEDIA_MATRIX_CLIENT_IP")
    live.Client("http://127.0.0.1:3100").call("GET", "/api/health")

    assert requests[0].get_header("X-forwarded-for") == "192.0.2.10"
    assert requests[1].get_header("X-forwarded-for") is None
    monkeypatch.setenv("MEDIA_MATRIX_CLIENT_IP", "not-an-ip\r\nX-Evil: true")
    with pytest.raises(ValueError):
        live.Client("http://127.0.0.1:3100")


ISO_FAMILY = "mov,mp4,m4a,3gp,3g2,mj2"
EBML_FAMILY = "matroska,webm"


def container_hints(major_brand=None, doc_type=None):
    return {
        "isoBaseMedia": major_brand is not None,
        "majorBrand": major_brand,
        "compatibleBrands": [],
        "ebmlHeader": doc_type is not None,
        "ebmlDocType": doc_type,
    }


def probe(family, codec, stream_type="video"):
    return {"container": family, "streamTypes": [stream_type], "codecs": [codec]}


def test_container_hints_use_structured_boxes_not_payload_markers():
    def iso(major):
        payload = major.encode("latin-1").ljust(4, b" ") + b"\0" * 4
        return (8 + len(payload)).to_bytes(4, "big") + b"ftyp" + payload

    def ebml(child, trailing=b""):
        return b"\x1aE\xdf\xa3" + bytes([0x80 | len(child)]) + child + trailing

    assert live.container_hints(iso("isom"))["majorBrand"] == "isom"
    assert live.container_hints(iso("qt"))["majorBrand"] == "qt"
    assert live.container_hints(ebml(b"\x42\x82\x84webm"))["ebmlDocType"] == "webm"
    assert live.container_hints(ebml(b"\x42\x82\x88matroska"))["ebmlDocType"] == "matroska"
    marker_outside = ebml(b"\x42\x86\x81\x01", b"\x42\x82\x84webm")
    assert live.container_hints(marker_outside)["ebmlDocType"] is None
    truncated = (64).to_bytes(4, "big") + b"ftyp" + b"mif1" + b"\0" * 4 + b"avif"
    truncated_hints = live.container_hints(truncated)
    assert truncated_hints["isoBaseMedia"] is False
    assert truncated_hints["majorBrand"] is None
    assert truncated_hints["compatibleBrands"] == []
    assert live.magic_type(truncated, truncated_hints) == "unknown"


def test_known_movie_signatures_reject_cross_container_mime_labels():
    mp4 = container_hints("isom")
    quicktime = container_hints("qt")
    webm = container_hints(doc_type="webm")
    matroska = container_hints(doc_type="matroska")
    video_mp4 = probe(ISO_FAMILY, "h264")
    video_ebml = probe(EBML_FAMILY, "vp9")

    assert not live.mime_matches("iso-base-media", "video/webm", probe=video_mp4, hints=mp4, media_type="video")
    assert not live.mime_matches("matroska/webm", "video/mp4", probe=video_ebml, hints=webm, media_type="video")
    assert live.mime_matches("iso-base-media", "video/mp4", probe=video_mp4, hints=mp4, media_type="video")
    assert not live.mime_matches("iso-base-media", "video/quicktime", probe=video_mp4, hints=mp4, media_type="video")
    assert live.mime_matches("iso-base-media", "video/quicktime", probe=video_mp4, hints=quicktime, media_type="video")
    assert not live.mime_matches("iso-base-media", "video/mp4", probe=video_mp4, hints=quicktime, media_type="video")
    assert live.mime_matches("matroska/webm", "video/webm", probe=video_ebml, hints=webm, media_type="video")
    assert not live.mime_matches("matroska/webm", "video/x-matroska", probe=video_ebml, hints=webm, media_type="video")
    assert live.mime_matches("matroska/webm", "video/x-matroska", probe=video_ebml, hints=matroska, media_type="video")
    assert not live.mime_matches("matroska/webm", "video/webm", probe=video_ebml, hints=matroska, media_type="video")


def test_iso_image_mime_requires_matching_brand_and_probe_context():
    hints = container_hints("mif1")
    hints["compatibleBrands"] = ["avif"]
    avif_probe = probe(ISO_FAMILY, "av1")
    avif_probe["majorBrand"] = "mif1"

    assert live.mime_matches(
        "avif", "image/avif", probe=avif_probe, hints=hints, media_type="image"
    )
    assert not live.mime_matches(
        "avif", "image/avif", probe={**avif_probe, "majorBrand": "qt"},
        hints=hints, media_type="image",
    )
    assert not live.mime_matches(
        "avif", "image/avif", probe=avif_probe, hints=None, media_type="image"
    )
    assert not live.mime_matches(
        "avif", "image/avif", probe=avif_probe,
        hints=container_hints("isom"), media_type="image",
    )


def test_audio_only_and_unknown_container_mime_checks_fail_closed():
    mp4_audio = probe(ISO_FAMILY, "aac", "audio")
    webm_audio = probe(EBML_FAMILY, "opus", "audio")
    assert live.mime_matches(
        "iso-base-media", "audio/mp4", probe=mp4_audio,
        hints=container_hints("isom"), media_type="audio",
    )
    assert not live.mime_matches(
        "iso-base-media", "video/mp4", probe=mp4_audio,
        hints=container_hints("isom"), media_type="audio",
    )
    assert live.mime_matches(
        "matroska/webm", "audio/webm", probe=webm_audio,
        hints=container_hints(doc_type="webm"), media_type="audio",
    )
    assert not live.mime_matches(
        "matroska/webm", "audio/x-matroska", probe=webm_audio,
        hints=container_hints(doc_type="webm"), media_type="audio",
    )
    assert not live.mime_matches(
        "unknown", "video/mp4", probe=probe("nut", "ffv1"),
        hints=container_hints(), media_type="video",
    )
    assert not live.mime_matches(
        "iso-base-media", "video/mp4", probe=probe(ISO_FAMILY, "h264"),
        hints=None, media_type="video",
    )


def test_summary_separates_metadata_extraction_from_verified_download():
    cases = [
        {"caseId": "playlist", "extractionResult": "playlist_metadata", "downloadResult": "not_applicable"},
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
    assert totals["cases"] == 5
    assert totals["successfulExtractions"] == 3
    assert totals["downloadEligibleExtractions"] == 2
    assert totals["playlistMetadata"] == 1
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


def test_oversize_acceptance_report_keeps_outcomes_and_artifact_pointer():
    case = {"caseId": "sample", "extractionResult": "success", "downloadResult": "success", "detail": "x" * 40_000}
    lines = live.acceptance_annotation_lines("notice", {"totals": {"successfulDownloads": 1}, "cases": [case]})
    assert len(lines) <= 10
    evidence = json.loads("".join(unquote(line.split("::", 2)[2]) for line in lines))
    assert evidence["annotationBudgetTruncated"] is True
    assert evidence["fullEvidenceArtifact"] == "real-media-matrix-report"
    assert evidence["totals"] == {"successfulDownloads": 1}
    assert evidence["cases"] == [{key: value for key, value in case.items() if key != "detail"}]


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
    full = {"job": {"selectedFormat": {"kind": "image"}, "file": {"sizeBytes": len(payload), "info": {"verified": True}}}}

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
    full = {"job": {"selectedFormat": {"kind": "image"}, "file": {"sizeBytes": len(payload), "info": {"verified": True}}}}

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


def _playlist_media():
    return {
        "kind": None,
        "isPlaylist": True,
        "itemCount": 4,
        "unavailableItemCount": 2,
        "formats": [],
        "sourceUrl": "https://www.youtube.com/playlist?list=PLtest",
        "items": [
            {
                "index": index,
                "kind": "video",
                "title": f"Entry {index}",
                "entryUrl": f"https://www.youtube.com/watch?v=video{index}&utm_source=tracking",
                "formats": [],
            }
            for index in (0, 2)
        ],
    }


def test_playlist_summary_preserves_bounded_counts_and_sanitized_exact_entries():
    summary = live.playlist_summary(_playlist_media())
    assert summary == {
        "isPlaylist": True,
        "itemCount": 4,
        "returnedItemCount": 2,
        "unavailableItemCount": 2,
        "entries": [
            {"index": 0, "entryUrl": "https://www.youtube.com/watch?v=video0"},
            {"index": 2, "entryUrl": "https://www.youtube.com/watch?v=video2"},
        ],
    }
    malformed = _playlist_media()
    malformed["unavailableItemCount"] = 3
    assert live.playlist_summary(malformed) is None
    malformed = _playlist_media()
    malformed["items"][1]["entryUrl"] = None
    assert live.playlist_summary(malformed) is None
    malformed = _playlist_media()
    malformed["items"][1]["formats"] = [{"id": "unexpected"}]
    assert live.playlist_summary(malformed) is None


def test_ready_playlist_is_metadata_success_not_no_usable_formats_and_is_cancelled(tmp_path, monkeypatch):
    job_id = "12345678-1234-4234-8234-123456789abc"

    class PlaylistClient:
        def __init__(self):
            self.calls = []

        def json(self, method, path, body=None, token=None, timeout=60):
            self.calls.append((method, path, body))
            if method == "POST" and path == "/api/v1/extract":
                return 202, {"job": {"id": job_id, "platform": "youtube", "sourceUrl": body["url"]}, "jobToken": "token"}
            if method == "GET":
                return 200, {"job": {"id": job_id, "status": "ready", "media": _playlist_media()}}
            if method == "DELETE":
                return 200, {"job": {"id": job_id, "status": "cancelled"}}
            raise AssertionError((method, path, body))

    monkeypatch.setattr(live, "wait_for_job", lambda *_args, **_kwargs: {"status": "ready"})
    monkeypatch.setattr(live, "database_row", lambda *_args: {"attempts": 1})
    client = PlaylistClient()
    result = live.run_case(
        {"id": "playlist", "url": "https://www.youtube.com/playlist?list=PLtest"},
        client,
        tmp_path / "unused.sqlite",
        tmp_path / "jobs",
        "ffprobe",
        1,
        1,
    )

    assert result["extractionResult"] == "playlist_metadata"
    assert result["downloadResult"] == "not_applicable"
    assert result["failureCategory"] is None
    assert not result.get("harnessError", False)
    assert result["playlist"]["entries"][1] == {"index": 2, "entryUrl": "https://www.youtube.com/watch?v=video2"}
    assert result["cleanup"] == "cancelled ready job through API"
    assert not any(method == "POST" and path.endswith("/download") for method, path, _ in client.calls)
    assert ("DELETE", f"/api/v1/jobs/{job_id}", None) in client.calls


def test_default_matrix_covers_required_and_currently_supported_platforms():
    ids = {case["id"] for case in live.DEFAULT_CASES}
    assert {
        "facebook_photo", "facebook_multi_photo", "facebook_video", "facebook_reel", "facebook_required_share",
        "instagram_post", "instagram_reel", "tiktok_video", "youtube_video", "pinterest_pin", "linkedin_post",
    } <= ids
    share = next(case for case in live.DEFAULT_CASES if case["id"] == "facebook_required_share")
    assert share["url"] == "https://www.facebook.com/share/p/1Mgke8vaG8/"
    expected_required = {
        "pinterest_pin": "https://www.pinterest.com/pin/10825381462809760/",
        "linkedin_required_short": "https://lnkd.in/p/dgg5W8Af",
        "youtube_required_short": "https://youtube.com/shorts/MLKV4qrwCBA",
    }
    for case_id, url in expected_required.items():
        assert next(case for case in live.DEFAULT_CASES if case["id"] == case_id)["url"] == url
    assert "youtube_playlist" in ids
    assert "instagram_carousel" in ids
