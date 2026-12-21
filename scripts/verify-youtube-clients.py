#!/usr/bin/env python3
"""Compare explicit YouTube clients through MediaLift's real adapter.

This is an opt-in diagnostic, not a production client selector. Each requested
client is tested independently with complete verbose logs, fresh extraction at
download time, and independent file/ffprobe verification. URLs, tokens, cookies,
and authorization values are redacted before anything is written to a report.

No PO Token provider, cookies, proxy, CAPTCHA solver, or verification bypass is
installed or enabled. A workflow/client success is counted only when the real
adapter produces a non-empty media file and independent ffprobe checks pass.
"""
from __future__ import annotations

import argparse
import dataclasses
import hashlib
import importlib.metadata
import json
import os
import re
import shutil
import subprocess
import sys
import time
import types
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from media_core import extractors as extractor_module
from media_core.config import Settings
from media_core.errors import ErrorCode, MediaError
from media_core.extractors import YouTubeAdapter, _expected_streams
from media_core.ffmpeg import duration_is_plausible, looks_like_error_document
from media_core.formats import build_formats
from media_core.platforms import normalize_url

ALLOWED_CLIENTS = (
    "default",
    "tv_samsung",
    "visionos",
    "mweb",
    "web_safari",
    "android_vr",
    "web_embedded",
    "tv",
)
PROVIDER_RESTRICTION_CODES = {
    ErrorCode.CONTENT_UNAVAILABLE,
    ErrorCode.LOGIN_REQUIRED,
    ErrorCode.PRIVATE_CONTENT,
    ErrorCode.RATE_LIMITED,
}
APPLICATION_FAILURE_CODES = {
    ErrorCode.FFMPEG_FAILURE,
    ErrorCode.INTERNAL_ERROR,
    ErrorCode.STORAGE_LIMIT,
    ErrorCode.FILE_TOO_LARGE,
    ErrorCode.DURATION_LIMIT,
}
FORMAT_KEYS = (
    "format_id",
    "ext",
    "format_note",
    "vcodec",
    "acodec",
    "width",
    "height",
    "fps",
    "abr",
    "vbr",
    "tbr",
    "filesize",
    "filesize_approx",
    "protocol",
    "quality",
    "source_preference",
    "has_drm",
    "client",
    "player_client",
)


def sanitize_diagnostic(value: Any, limit: int = 12_000) -> str:
    """Remove URLs and credential/token material before logs leave the process."""
    text = str(value or "")
    text = re.sub(r"https?://[^\s\"'<>]+", "<redacted-url>", text)
    text = re.sub(
        r"(?i)(authorization|cookie|set-cookie|po_?token|access_token|refresh_token|visitor_?data|signature|sig|pot)([\"']?\s*[:=]\s*[\"']?)[^\s,\"']+",
        r"\1\2<redacted>",
        text,
    )
    text = re.sub(r"[A-Za-z0-9_=-]{40,}", "<redacted-token>", text)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    return text[:limit]


def parse_clients(raw: str) -> list[str]:
    clients = [item.strip().lower() for item in raw.split(",") if item.strip()]
    if not clients:
        raise ValueError("at least one YouTube client is required")
    if len(clients) > 4:
        raise ValueError("compare at most four clients in one diagnostic run")
    if len(set(clients)) != len(clients):
        raise ValueError("YouTube clients must be unique")
    unknown = [client for client in clients if client not in ALLOWED_CLIENTS]
    if unknown:
        raise ValueError(f"unsupported diagnostic client(s): {', '.join(unknown)}")
    return clients


def scalar(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return sanitize_diagnostic(value, 500) if isinstance(value, str) else value
    return sanitize_diagnostic(value, 500)


def format_rows(info: dict[str, Any]) -> list[dict[str, Any]]:
    """Record format evidence while deliberately omitting every media URL/header."""
    rows = []
    for fmt in info.get("formats") or []:
        if not isinstance(fmt, dict):
            continue
        rows.append({key: scalar(fmt.get(key)) for key in FORMAT_KEYS if key in fmt})
    return rows


def option_row(option: dict[str, Any] | None) -> dict[str, Any] | None:
    if not option:
        return None
    keys = (
        "id", "label", "kind", "container", "selector", "width", "height", "fps",
        "codecs", "sizeBytes", "sizeIsEstimate", "requiresMerge", "requiresTranscode",
        "convertTo", "note", "itemIndex",
    )
    return {key: scalar(option.get(key)) for key in keys if key in option}


def choose_option(options: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Exercise the real best/merge path first, then truthful fallback options."""
    for option in options:
        if option.get("id") == "best" and option.get("kind") == "video":
            return option
    for option in options:
        if option.get("kind") == "video" and not option.get("requiresMerge"):
            return option
    for option in options:
        if option.get("kind") == "video":
            return option
    return options[0] if options else None


def classify_failure(code: str, detail: str) -> str:
    lowered = detail.lower()
    if "not a bot" in lowered or "verification challenge" in lowered:
        return "provider_verification_challenge"
    if code in (ErrorCode.LOGIN_REQUIRED, ErrorCode.PRIVATE_CONTENT):
        return "provider_access_restriction"
    if code == ErrorCode.RATE_LIMITED:
        return "provider_rate_limit"
    if code == ErrorCode.CONTENT_UNAVAILABLE:
        return "provider_content_unavailable"
    if code in (ErrorCode.TIMEOUT, ErrorCode.SERVICE_UNAVAILABLE):
        return "transient_network_or_provider_failure"
    if code in APPLICATION_FAILURE_CODES:
        return "application_processing_failure"
    if code == ErrorCode.FORMAT_UNAVAILABLE:
        return "format_refresh_or_provider_failure"
    return "unclassified_extraction_or_network_failure"


class FullLogger:
    """Unbounded only within one opt-in diagnostic operation; sanitized on output."""

    def __init__(self) -> None:
        self.messages: list[str] = []
        self.errors: list[str] = []

    def _push(self, message: str) -> None:
        text = str(message).strip()
        if text:
            self.messages.append(text)

    def debug(self, message: str) -> None:
        self._push(message)

    def info(self, message: str) -> None:
        self._push(message)

    def warning(self, message: str) -> None:
        self._push(message)

    def error(self, message: str) -> None:
        self._push(message)
        self.errors.append(str(message))


def runtime_evidence(settings: Settings) -> dict[str, Any]:
    from yt_dlp.utils._jsruntime import DenoJsRuntime, NodeJsRuntime
    from yt_dlp.version import __version__ as ytdlp_version

    runtime_info = None
    if settings.js_runtime == "node":
        runtime_info = NodeJsRuntime(settings.js_runtime_path).info
    elif settings.js_runtime == "deno":
        runtime_info = DenoJsRuntime(settings.js_runtime_path).info
    serialized_runtime = None
    if runtime_info is not None:
        serialized_runtime = dataclasses.asdict(runtime_info)
        serialized_runtime["version_tuple"] = list(runtime_info.version_tuple)
        serialized_runtime["path"] = sanitize_diagnostic(runtime_info.path, 500)
    try:
        ejs_version = importlib.metadata.version("yt-dlp-ejs")
    except importlib.metadata.PackageNotFoundError:
        ejs_version = None
    return {
        "ytDlp": ytdlp_version,
        "ejs": ejs_version,
        "curlCffi": _package_version("curl-cffi"),
        "python": sys.version.split()[0],
        "jsRuntime": serialized_runtime,
        "ffmpeg": sanitize_diagnostic(settings.ffmpeg),
        "ffprobe": sanitize_diagnostic(settings.ffprobe),
        "poTokenProviderAddedByHarness": False,
        "cookiesAddedByHarness": False,
        "verificationBypassAddedByHarness": False,
    }


def _package_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def magic_type(path: Path) -> str:
    with path.open("rb") as handle:
        prefix = handle.read(32)
    if len(prefix) >= 12 and prefix[4:8] == b"ftyp":
        return "mp4"
    if prefix.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm-or-matroska"
    if prefix.startswith(b"OggS"):
        return "ogg"
    if prefix.startswith(b"ID3") or prefix.startswith(b"\xff\xfb"):
        return "mpeg-audio"
    if prefix.lstrip().lower().startswith((b"<!doctype html", b"<html", b"{", b"[")):
        return "html-or-json"
    return "unknown"


def independent_probe(
    path: Path,
    settings: Settings,
    option: dict[str, Any],
    refreshed_info: dict[str, Any],
    outcome: Any,
) -> dict[str, Any]:
    """Hash and ffprobe the actual output; never trust the adapter's metadata alone."""
    stat = path.stat()
    completed = subprocess.run(
        [
            settings.ffprobe or "ffprobe", "-v", "error", "-show_streams", "-show_format",
            "-of", "json", str(path),
        ],
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    try:
        probe = json.loads(completed.stdout) if completed.returncode == 0 else {}
    except json.JSONDecodeError:
        probe = {}
    streams = [
        {
            key: stream.get(key)
            for key in (
                "index", "codec_name", "codec_long_name", "codec_type", "width", "height",
                "pix_fmt", "r_frame_rate", "sample_rate", "channels", "duration", "bit_rate",
            )
            if key in stream
        }
        for stream in probe.get("streams") or []
        if isinstance(stream, dict)
    ]
    format_info = {
        key: probe.get("format", {}).get(key)
        for key in ("format_name", "format_long_name", "duration", "size", "bit_rate")
        if isinstance(probe.get("format"), dict) and key in probe["format"]
    }
    expects_video, expects_audio = _expected_streams(option, refreshed_info)
    has_video = any(stream.get("codec_type") == "video" for stream in streams)
    has_audio = any(stream.get("codec_type") == "audio" for stream in streams)
    probe_duration = _float(format_info.get("duration"))
    if probe_duration is None:
        durations = [_float(stream.get("duration")) for stream in streams]
        present = [value for value in durations if value is not None]
        probe_duration = max(present) if present else None
    probe_size = _int(format_info.get("size"))
    is_error_document = looks_like_error_document(path)
    checks = {
        "nonEmptyRegularFile": path.is_file() and stat.st_size > 0,
        "notHtmlOrJson": not is_error_document and magic_type(path) != "html-or-json",
        "ffprobeSucceeded": completed.returncode == 0 and bool(streams),
        "expectedVideoStream": has_video if expects_video else True,
        "expectedAudioStream": has_audio if expects_audio else True,
        "plausibleDuration": duration_is_plausible(probe_duration, refreshed_info.get("duration")),
        "adapterSizeMatchesDisk": outcome.size_bytes == stat.st_size,
        "probeSizeMatchesDisk": probe_size is None or probe_size == stat.st_size,
        "adapterVerifiedFlag": outcome.output_info.get("verified") is True,
    }
    return {
        "result": "success" if all(checks.values()) else "failed_verification",
        "checks": checks,
        "byteSize": stat.st_size,
        "sha256": sha256_file(path),
        "magicType": magic_type(path),
        "ffprobe": {"streams": streams, "format": format_info},
        "ffprobeStderr": sanitize_diagnostic(completed.stderr, 1000),
        "failureReason": None if all(checks.values()) else "One or more independent file checks failed",
    }


def _float(value: Any) -> float | None:
    try:
        parsed = float(value)
        return parsed if parsed >= 0 else None
    except (TypeError, ValueError):
        return None


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def observed_client_evidence(logs: list[dict[str, Any]]) -> list[str]:
    evidence = []
    for entry in logs:
        for message in entry["logger"].messages:
            if (
                ("client" in message.lower() or "player api" in message.lower() or "po token provider" in message.lower())
                and len(evidence) < 80
            ):
                evidence.append(sanitize_diagnostic(message, 1000))
    return evidence


def run_client(
    client: str,
    validated: Any,
    settings: Settings,
    work_root: Path,
    confirm_download: bool,
) -> dict[str, Any]:
    started = time.monotonic()
    result: dict[str, Any] = {
        "requestedClient": client,
        "extractionResult": "not_run",
        "downloadResult": "not_attempted",
        "verifiedDelivery": False,
        "classification": None,
        "logs": [],
    }
    logs: list[dict[str, Any]] = []
    phase = "extract"
    raw_info: dict[str, Any] = {}
    adapter = YouTubeAdapter()
    original_network_options = adapter._network_options
    original_probe_info = adapter.probe_info

    def network_options(_self: Any, current_settings: Settings, _logger: Any) -> dict[str, Any]:
        logger = FullLogger()
        options = original_network_options(current_settings, logger)
        if client != "default":
            extractor_args = dict(options.get("extractor_args") or {})
            youtube_args = dict(extractor_args.get("youtube") or {})
            youtube_args["player_client"] = [client]
            extractor_args["youtube"] = youtube_args
            options["extractor_args"] = extractor_args
        options.update({"verbose": True, "quiet": False, "no_warnings": False, "noprogress": True})
        logs.append({"phase": phase, "logger": logger})
        return options

    def probe_info(_self: Any, current_validated: Any, current_settings: Settings, *, extra: Any = None) -> dict[str, Any]:
        nonlocal raw_info
        info = original_probe_info(current_validated, current_settings, extra=extra)
        raw_info = info
        return info

    adapter._network_options = types.MethodType(network_options, adapter)
    adapter.probe_info = types.MethodType(probe_info, adapter)
    job_dir = work_root / client.replace("/", "_")
    try:
        media = adapter.extract(validated, settings)
        initial_info = raw_info
        initial_formats = format_rows(initial_info)
        options = build_formats(initial_info, settings)
        selected = choose_option(options)
        result.update(
            {
                "extractionResult": "success" if selected else "no_usable_formats",
                "id": scalar(initial_info.get("id")),
                "title": scalar(initial_info.get("title")),
                "extractor": scalar(initial_info.get("extractor_key")),
                "durationSeconds": scalar(initial_info.get("duration")),
                "formatCount": len(initial_formats),
                "formats": initial_formats,
                "availableOptions": [option_row(option) for option in options],
                "selectedFormat": option_row(selected),
                "normalizedKind": scalar(media.get("kind")),
                "normalizedItemCount": scalar(media.get("itemCount")),
            }
        )
        if not selected:
            result["classification"] = "no_downloadable_format_returned"
            return result
        if not confirm_download:
            result["downloadResult"] = "not_authorized"
            return result

        phase = "download-refresh-and-file"
        job_dir.mkdir(parents=True, exist_ok=True)
        outcome = adapter.download(
            validated,
            str(selected["id"]),
            selected.get("itemIndex") if isinstance(selected.get("itemIndex"), int) else None,
            job_dir,
            settings,
            lambda _event: None,
        )
        refreshed_info = raw_info
        result["refreshedFormatCount"] = len(format_rows(refreshed_info))
        result["refreshedSelectedOptionPresent"] = any(
            option.get("id") == selected.get("id") for option in build_formats(refreshed_info, settings)
        )
        stored_path = Path(outcome.stored_path)
        verification = independent_probe(stored_path, settings, selected, refreshed_info, outcome)
        result.update(
            {
                "downloadResult": verification["result"],
                "verifiedDelivery": verification["result"] == "success",
                "file": verification,
                "adapterOutputInfo": outcome.output_info,
                "declaredMimeType": scalar(outcome.mime_type),
                "declaredContainer": scalar(outcome.container),
                "declaredFileName": scalar(outcome.display_name),
                "classification": None if verification["result"] == "success" else "application_verification_failure",
            }
        )
        return result
    except MediaError as exc:
        detail = sanitize_diagnostic(exc.detail)
        stage = "extraction" if result["extractionResult"] == "not_run" else "download"
        result.update(
            {
                "extractionResult": "failed" if stage == "extraction" else result["extractionResult"],
                "downloadResult": "failed" if stage == "download" else result["downloadResult"],
                "error": {
                    "code": exc.code,
                    "message": sanitize_diagnostic(exc.message, 1000),
                    "retryable": exc.retryable,
                    "detail": detail,
                },
                "classification": classify_failure(exc.code, detail),
            }
        )
        return result
    except Exception as exc:  # noqa: BLE001 - report unexpected diagnostic failures distinctly
        result.update(
            {
                "extractionResult": "harness_error" if result["extractionResult"] == "not_run" else result["extractionResult"],
                "downloadResult": "harness_error" if phase.startswith("download") else result["downloadResult"],
                "error": {
                    "code": "HARNESS_EXCEPTION",
                    "message": sanitize_diagnostic(f"{type(exc).__name__}: {exc}", 1500),
                },
                "classification": "diagnostic_harness_error",
                "harnessError": True,
            }
        )
        return result
    finally:
        result["durationMs"] = int((time.monotonic() - started) * 1000)
        result["observedClientEvidence"] = observed_client_evidence(logs)
        result["logs"] = [
            {
                "phase": entry["phase"],
                "messages": [sanitize_diagnostic(message, 4000) for message in entry["logger"].messages],
            }
            for entry in logs
        ]
        shutil.rmtree(job_dir, ignore_errors=True)


def summarize(cases: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "cases": len(cases),
        "successfulExtractions": sum(case.get("extractionResult") == "success" for case in cases),
        "successfulDownloads": sum(case.get("downloadResult") == "success" for case in cases),
        "verifiedDeliveries": sum(case.get("verifiedDelivery") is True for case in cases),
        "failedExtractions": sum(case.get("extractionResult") not in ("success", "not_run") for case in cases),
        "harnessErrors": sum(case.get("harnessError") is True for case in cases),
        "classifications": {
            classification: sum(case.get("classification") == classification for case in cases)
            for classification in sorted({str(case.get("classification")) for case in cases if case.get("classification")})
        },
    }


def compact_case(case: dict[str, Any]) -> dict[str, Any]:
    keys = (
        "requestedClient", "extractionResult", "downloadResult", "verifiedDelivery", "classification",
        "id", "formatCount", "refreshedFormatCount", "refreshedSelectedOptionPresent", "selectedFormat",
        "file", "error", "durationMs", "harnessError",
    )
    compact = {key: case.get(key) for key in keys if key in case}
    compact["formatIds"] = [row.get("format_id") for row in case.get("formats") or []]
    compact["observedClientEvidence"] = (case.get("observedClientEvidence") or [])[-12:]
    if isinstance(compact.get("error"), dict) and compact["error"].get("detail"):
        compact["error"]["detail"] = sanitize_diagnostic(compact["error"]["detail"], 1800)
    return compact


def workflow_annotation(level: str, title: str, payload: Any) -> str:
    encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    encoded = encoded.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    safe_title = title.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A").replace(":", "%3A").replace(",", "%2C")
    return f"::{level} title={safe_title}::{encoded}"


def write_summary(path: Path, report: dict[str, Any]) -> None:
    totals = report["totals"]
    lines = [
        "### YouTube client diagnostics",
        "",
        "Each client ran independently through the production adapter. Success requires a real file and independent ffprobe checks; workflow status alone is not delivery evidence.",
        "",
        f"Cases: **{totals['cases']}** · extractions: **{totals['successfulExtractions']}** · verified files: **{totals['verifiedDeliveries']}** · harness errors: **{totals['harnessErrors']}**",
        "",
        "| Client | Extraction | Download | Verified | Formats | Selected | Bytes | Classification |",
        "| --- | --- | --- | --- | ---: | --- | ---: | --- |",
    ]
    for case in report["cases"]:
        selected = case.get("selectedFormat") or {}
        file_info = case.get("file") or {}
        values = [
            case["requestedClient"], case.get("extractionResult"), case.get("downloadResult"),
            str(case.get("verifiedDelivery")), str(case.get("formatCount", 0)),
            str(selected.get("id") or "—"), str(file_info.get("byteSize") or "—"),
            str(case.get("classification") or case.get("error", {}).get("code") or "—"),
        ]
        lines.append("| " + " | ".join(value.replace("|", "/").replace("\n", " ") for value in values) + " |")
    lines.extend(["", "No cookies, PO Token provider, proxy rotation, CAPTCHA solving, or verification bypass was enabled.", ""])
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="https://youtube.com/shorts/MLKV4qrwCBA")
    parser.add_argument("--clients", default="mweb,web_safari,android_vr")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--summary-out", type=Path, required=True)
    parser.add_argument("--annotations", action="store_true")
    parser.add_argument("--require-success", action="store_true")
    args = parser.parse_args()
    try:
        clients = parse_clients(args.clients)
    except ValueError as exc:
        parser.error(str(exc))
    confirm_public = os.environ.get("CONFIRM_PUBLIC", "").lower() == "true"
    confirm_download = os.environ.get("CONFIRM_DOWNLOAD", "").lower() == "true"
    if not confirm_public or not confirm_download:
        parser.error("Set CONFIRM_PUBLIC=true and CONFIRM_DOWNLOAD=true for this real-media diagnostic")

    settings = Settings.from_env()
    if not settings.has_ffmpeg:
        parser.error("Real FFmpeg and ffprobe are required")
    validated = normalize_url(args.url, settings)
    if validated.platform.value != "youtube":
        parser.error("The diagnostic URL must normalize to YouTube")
    report: dict[str, Any] = {
        "schemaVersion": 1,
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "inputUrl": args.url,
        "normalizedUrl": validated.url,
        "urlKind": validated.kind,
        "mode": "isolated production-adapter client comparison; not browser delivery",
        "successDefinition": "real adapter extraction + refreshed download + nonempty non-HTML file + independent SHA-256/ffprobe stream, size and duration checks",
        "runtime": runtime_evidence(settings),
        "cases": [],
    }
    work_root = args.output.parent / "temporary-media"
    work_root.mkdir(parents=True, exist_ok=True)
    for client in clients:
        print(f"[youtube-diagnostic] {client}: extraction and refreshed download", flush=True)
        case = run_client(client, validated, settings, work_root, confirm_download)
        report["cases"].append(case)
        report["totals"] = summarize(report["cases"])
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(
            f"[youtube-diagnostic] {client}: extraction={case['extractionResult']} "
            f"download={case['downloadResult']} class={case.get('classification')}",
            flush=True,
        )
    shutil.rmtree(work_root, ignore_errors=True)
    report["totals"] = summarize(report["cases"])
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_summary(args.summary_out, report)
    if args.annotations:
        annotations = [workflow_annotation("notice", "YouTube diagnostic runtime", report["runtime"])]
        for case in report["cases"]:
            level = "notice" if case.get("verifiedDelivery") else "error"
            annotations.append(workflow_annotation(level, f"YouTube client {case['requestedClient']}", compact_case(case)))
        annotations.append(workflow_annotation("notice", "YouTube diagnostic totals", report["totals"]))
        if len(annotations) > 10:
            raise RuntimeError("diagnostic annotations exceed GitHub's per-step quota")
        for line in annotations:
            if len(line.encode("utf-8")) > 60_000:
                raise RuntimeError("diagnostic annotation exceeds transport budget")
            print(line, flush=True)
    print(json.dumps(report["totals"], indent=2), flush=True)
    fully_passed = report["totals"]["verifiedDeliveries"] == len(clients) and not report["totals"]["harnessErrors"]
    if report["totals"]["harnessErrors"]:
        return 2
    return 0 if fully_passed or not args.require_success else 1


if __name__ == "__main__":
    raise SystemExit(main())
