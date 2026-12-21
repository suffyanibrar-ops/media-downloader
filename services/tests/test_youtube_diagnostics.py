"""Mocked checks for the opt-in YouTube diagnostic harness, not live proof."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("verify_youtube_clients", ROOT / "scripts" / "verify-youtube-clients.py")
assert SPEC and SPEC.loader
diagnostic = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(diagnostic)


def test_parse_clients_is_bounded_and_allowlisted():
    assert diagnostic.parse_clients("mweb, web_safari,android_vr") == ["mweb", "web_safari", "android_vr"]
    with pytest.raises(ValueError, match="unsupported diagnostic client"):
        diagnostic.parse_clients("mweb,all")
    with pytest.raises(ValueError, match="unique"):
        diagnostic.parse_clients("mweb,mweb")
    with pytest.raises(ValueError, match="at most four"):
        diagnostic.parse_clients("default,tv_samsung,visionos,mweb,web_safari")


def test_diagnostic_redaction_removes_urls_credentials_and_long_tokens():
    raw = (
        "GET https://cdn.example/video?sig=secret&exp=999 failed; "
        "cookie=session-secret authorization: Bearer abcdef po_token=token-value\n"
        + "A" * 80
        + "\x07"
    )
    safe = diagnostic.sanitize_diagnostic(raw)
    assert "https://" not in safe
    assert "session-secret" not in safe
    assert "Bearer abcdef" not in safe
    assert "token-value" not in safe
    assert "A" * 80 not in safe
    assert "\x07" not in safe
    assert "<redacted-url>" in safe
    assert "<redacted-token>" in safe


def test_format_evidence_never_contains_media_urls_or_headers(sample_info):
    sample_info["formats"][0].update(
        {
            "url": "https://cdn.example/signed-video?sig=secret",
            "http_headers": {"Cookie": "secret", "Authorization": "Bearer secret"},
        }
    )
    rows = diagnostic.format_rows(sample_info)
    assert rows[0]["format_id"] == "137"
    assert rows[0]["vcodec"] == "avc1.640028"
    assert "url" not in rows[0]
    assert "http_headers" not in rows[0]
    assert "secret" not in json.dumps(rows)


def test_option_choice_exercises_best_then_progressive(sample_info, settings):
    options = diagnostic.build_formats(sample_info, settings)
    assert diagnostic.choose_option(options)["id"] == "best"
    progressive_only = [option for option in options if option["id"].startswith("p")]
    assert diagnostic.choose_option(progressive_only)["kind"] == "video"
    assert diagnostic.choose_option([]) is None


def test_failure_classification_does_not_call_provider_blocks_app_bugs():
    assert diagnostic.classify_failure(
        "CONTENT_UNAVAILABLE", "Sign in to confirm you’re not a bot"
    ) == "provider_verification_challenge"
    assert diagnostic.classify_failure("FFMPEG_FAILURE", "muxer failed") == "application_processing_failure"
    assert diagnostic.classify_failure("EXTRACTOR_FAILURE", "TLS EOF") == "unclassified_extraction_or_network_failure"


def test_independent_probe_checks_real_bytes_and_mocked_ffprobe(tmp_path, settings, sample_info, monkeypatch):
    media = tmp_path / "media.mp4"
    payload = b"\x00\x00\x00\x18ftypmp42" + b"real-test-bytes" * 20
    media.write_bytes(payload)
    option = {"id": "best", "kind": "video", "selector": "137+140", "requiresMerge": True}
    outcome = SimpleNamespace(size_bytes=len(payload), output_info={"verified": True})

    def fake_run(*_args, **_kwargs):
        return SimpleNamespace(
            returncode=0,
            stderr="",
            stdout=json.dumps(
                {
                    "streams": [
                        {"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "duration": "10"},
                        {"codec_type": "audio", "codec_name": "aac", "sample_rate": "44100", "duration": "10"},
                    ],
                    "format": {"format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "10", "size": str(len(payload))},
                }
            ),
        )

    monkeypatch.setattr(diagnostic.subprocess, "run", fake_run)
    sample_info["duration"] = 10
    result = diagnostic.independent_probe(media, settings, option, sample_info, outcome)
    assert result["result"] == "success"
    assert all(result["checks"].values())
    assert result["byteSize"] == len(payload)
    assert len(result["sha256"]) == 64
    assert [stream["codec_type"] for stream in result["ffprobe"]["streams"]] == ["video", "audio"]


def test_independent_probe_rejects_missing_required_audio(tmp_path, settings, sample_info, monkeypatch):
    media = tmp_path / "media.mp4"
    payload = b"\x00\x00\x00\x18ftypmp42" + b"video-only"
    media.write_bytes(payload)
    option = {"id": "best", "kind": "video", "selector": "137+140", "requiresMerge": True}
    outcome = SimpleNamespace(size_bytes=len(payload), output_info={"verified": True})
    monkeypatch.setattr(
        diagnostic.subprocess,
        "run",
        lambda *_args, **_kwargs: SimpleNamespace(
            returncode=0,
            stderr="",
            stdout=json.dumps(
                {
                    "streams": [{"codec_type": "video", "codec_name": "h264", "duration": "212"}],
                    "format": {"duration": "212", "size": str(len(payload))},
                }
            ),
        ),
    )
    result = diagnostic.independent_probe(media, settings, option, sample_info, outcome)
    assert result["result"] == "failed_verification"
    assert result["checks"]["expectedAudioStream"] is False


def test_mocked_adapter_flow_propagates_one_client_to_extract_and_download(
    tmp_path, settings, validated, sample_info, monkeypatch
):
    captured_options = []

    class FakeAdapter:
        def _network_options(self, _settings, logger):
            logger.debug("Downloading https://cdn.example/signed?sig=secret with cookie=do-not-retain")
            return {}

        def probe_info(self, _validated, current_settings, *, extra=None):
            self._network_options(current_settings, None)
            return sample_info

        def extract(self, current_validated, current_settings):
            self.probe_info(current_validated, current_settings)
            return {"kind": "video", "itemCount": 1}

        def download(self, current_validated, option_id, item_index, job_dir, current_settings, _progress):
            self.probe_info(current_validated, current_settings)
            self._network_options(current_settings, None)
            assert option_id == "best"
            assert item_index is None
            output = job_dir / "media.mp4"
            output.write_bytes(b"\x00\x00\x00\x18ftypmp42mocked")
            return SimpleNamespace(
                stored_path=output,
                size_bytes=output.stat().st_size,
                output_info={"verified": True},
                mime_type="video/mp4",
                container="mp4",
                display_name="mocked.mp4",
            )

    monkeypatch.setattr(diagnostic, "YouTubeAdapter", FakeAdapter)
    monkeypatch.setattr(
        diagnostic,
        "independent_probe",
        lambda *_args: {"result": "success", "byteSize": 23, "sha256": "abc", "checks": {"mocked": True}},
    )
    original_network = FakeAdapter._network_options

    def capture_network(self, current_settings, logger):
        options = original_network(self, current_settings, logger)
        captured_options.append(options)
        return options

    monkeypatch.setattr(FakeAdapter, "_network_options", capture_network)
    result = diagnostic.run_client("mweb", validated, settings, tmp_path, confirm_download=True)
    assert result["extractionResult"] == "success"
    assert result["downloadResult"] == "success"
    assert result["verifiedDelivery"] is True
    assert result["formatCount"] == len(sample_info["formats"])
    assert captured_options
    assert len(captured_options) == 3  # extract, download refresh, explicit fetch
    for options in captured_options:
        # The wrapper mutates the same options dictionary after the fake returns.
        assert options["verbose"] is True
        assert options["quiet"] is False
        assert options["extractor_args"]["youtube"]["player_client"] == ["mweb"]
    serialized = json.dumps(result)
    assert "do-not-retain" not in serialized
    assert "https://cdn.example" not in serialized
    assert result["requestedClient"] == "mweb"
