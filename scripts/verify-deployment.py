#!/usr/bin/env python3
"""End-to-end verification of a running MediaLift deployment.

    python3 scripts/verify-deployment.py --base-url http://127.0.0.1:3000
    python3 scripts/verify-deployment.py --base-url https://medialift.fly.dev \
        --maintenance-token "$MEDIA_MAINTENANCE_TOKEN" --ffprobe /usr/bin/ffprobe

Contacts YouTube for a real public reference video by default. Use
--skip-real-media on hosts that must not reach external platforms; that mode
checks only health, validation and CORS, not provider availability or downloads.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

REFERENCE_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"

results: list[tuple[str, bool, str]] = []


def record(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""), flush=True)


class Client:
    def __init__(self, base_url: str):
        self.base = base_url.rstrip("/")

    def call(self, method: str, path: str, body=None, token=None, headers=None, raw=False, timeout=240):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if data:
            req.add_header("Content-Type", "application/json")
        if token:
            req.add_header("X-Job-Token", token)
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                payload = res.read()
                head = {k.lower(): v for k, v in res.headers.items()}
                return res.status, (head, payload) if raw else json.loads(payload)
        except urllib.error.HTTPError as exc:
            payload = exc.read()
            head = {k.lower(): v for k, v in exc.headers.items()}
            if raw:
                return exc.code, (head, payload)
            try:
                return exc.code, json.loads(payload)
            except Exception:
                return exc.code, {"raw": payload[:200].decode("utf-8", "replace")}


def wait_for_status(client: Client, job_id: str, token: str, wanted: set[str], timeout: float = 240) -> dict:
    deadline = time.time() + timeout
    last: dict = {}
    while time.time() < deadline:
        _, last = client.call("GET", f"/api/v1/jobs/{job_id}/progress", token=token)
        if last.get("status") in wanted:
            return last
        time.sleep(1.2)
    return last


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify a running MediaLift deployment")
    parser.add_argument("--base-url", default=os.environ.get("MEDIALIFT_BASE_URL", "http://127.0.0.1:3000"))
    parser.add_argument("--maintenance-token", default=os.environ.get("MEDIA_MAINTENANCE_TOKEN", ""))
    parser.add_argument("--ffprobe", default=os.environ.get("MEDIA_FFPROBE_PATH") or shutil.which("ffprobe") or "")
    parser.add_argument("--skip-real-media", action="store_true")
    parser.add_argument("--expect-cors-origin", default="", help="UI origin that should be allowed by CORS")
    args = parser.parse_args()

    client = Client(args.base_url)
    print(f"Target: {client.base}\n")

    # ---- A. service health
    status, health = client.call("GET", "/api/health", timeout=30)
    record("GET /api/health", status == 200 and bool(health.get("ok")),
           f"database={health.get('database')} engine={health.get('engine')} worker={health.get('worker')}")
    status, caps = client.call("GET", "/api/capabilities", timeout=60)
    engine = (caps or {}).get("engine") or {}
    record("GET /api/capabilities", status == 200 and bool(caps.get("engineReady")),
           f"yt-dlp={engine.get('engineVersion')} ejs={engine.get('ejsVersion')} ffmpeg={engine.get('ffmpeg')} "
           f"js={engine.get('jsRuntime')} impersonation={engine.get('impersonation')} worker={caps.get('worker')}")
    status, health_platforms = client.call("GET", "/api/v1/health/platforms", timeout=30)
    record("GET /api/v1/health/platforms", status == 200 and "platforms" in health_platforms,
           f"rows={len(health_platforms.get('platforms', []))}")

    # ---- B. error taxonomy (no platform contact)
    for url, expected_status, expected_code, label in [
        ("not a url", 400, "INVALID_URL", "malformed URL"),
        ("file:///etc/passwd", 400, "INVALID_URL", "non-http scheme"),
        ("http://127.0.0.1:3000/internal", 422, "BLOCKED_HOST", "loopback target"),
        ("http://169.254.169.254/latest/meta-data/", 422, "BLOCKED_HOST", "cloud metadata target"),
        ("https://vimeo.com/123456", 422, "UNSUPPORTED_PLATFORM", "unsupported platform"),
        ("https://www.youtube.com/channel/UCabcdefghijk", 422, "UNSUPPORTED_CONTENT", "non-media page"),
    ]:
        status, body = client.call("POST", "/api/v1/extract", {"url": url}, timeout=30)
        code = (body.get("error") or {}).get("code") if isinstance(body, dict) else None
        record(f"rejects {label}", status == expected_status and code == expected_code, f"HTTP {status} {code}")

    # ---- C. CORS defaults
    if args.expect_cors_origin:
        status, (head, _) = client.call("OPTIONS", "/api/v1/extract", raw=True, timeout=30, headers={
            "Origin": args.expect_cors_origin, "Access-Control-Request-Method": "POST"})
        record("CORS allows the configured UI origin",
               status in (200, 204) and head.get("access-control-allow-origin") == args.expect_cors_origin,
               f"HTTP {status} acao={head.get('access-control-allow-origin')}")
        status, (head, _) = client.call("OPTIONS", "/api/v1/extract", raw=True, timeout=30, headers={
            "Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
        record("CORS rejects an unknown origin", "access-control-allow-origin" not in head, f"HTTP {status}")
    else:
        status, (head, _) = client.call("OPTIONS", "/api/v1/extract", raw=True, timeout=30, headers={
            "Origin": "https://app.example.com", "Access-Control-Request-Method": "POST"})
        record("no CORS headers when MEDIA_CORS_ORIGINS is unset",
               "access-control-allow-origin" not in head, f"HTTP {status}")

    if args.skip_real_media:
        print("\n(skipping real media verification)")
        return summarise()

    # ---- D. real extraction
    status, created = client.call("POST", "/api/v1/extract", {"url": REFERENCE_URL})
    if status != 202:
        record("extraction accepted", False, f"HTTP {status} {(created or {}).get('error')}")
        return summarise()
    job_id, token = created["job"]["id"], created["jobToken"]
    record("extraction job accepted", status == 202 and created["job"]["status"] == "queued")

    progress = wait_for_status(client, job_id, token, {"ready", "failed"})
    status, full = client.call("GET", f"/api/v1/jobs/{job_id}", token=token)
    media = (full.get("job") or {}).get("media") or {}
    formats = [f["id"] for f in media.get("formats", [])]
    record("worker extracted real metadata", progress.get("status") == "ready" and bool(media.get("title")),
           f"title={media.get('title')!r} creator={media.get('creator')!r} duration={media.get('durationSeconds')}s")
    record("real format list returned", {"best", "p18"} <= set(formats), f"{formats}")

    # ---- E. authorization
    status, body = client.call("GET", f"/api/v1/jobs/{job_id}/progress?token={token}")
    record("query-string token rejected on /progress", status == 403, f"HTTP {status}")
    status, body = client.call("POST", f"/api/v1/jobs/{job_id}/download", {"formatId": "bestvideo+bestaudio/../../etc"}, token=token)
    record("arbitrary format selector rejected",
           status in (409, 422) and (body.get("error") or {}).get("code") in ("FORMAT_UNAVAILABLE", "JOB_STATE_CONFLICT"),
           f"HTTP {status}")

    # ---- F. real download (merged video+audio)
    status, dl = client.call("POST", f"/api/v1/jobs/{job_id}/download", {"formatId": "best"}, token=token)
    record("download job accepted", status == 202 and dl["job"]["status"] == "downloading")
    progress = wait_for_status(client, job_id, token, {"completed", "failed"}, timeout=300)
    status, full = client.call("GET", f"/api/v1/jobs/{job_id}", token=token)
    file_info = ((full.get("job") or {}).get("file") or {})
    info = file_info.get("info") or {}
    record("download completed", progress.get("status") == "completed",
           f"file={file_info.get('name')} size={file_info.get('sizeBytes')} mime={file_info.get('mimeType')} "
           f"streams=video:{info.get('hasVideo')},audio:{info.get('hasAudio')} duration={info.get('durationSeconds')}")
    record("output verified with both streams",
           info.get("verified") is True and info.get("hasVideo") is True
           and info.get("hasAudio") is True and info.get("durationSeconds"))

    # ---- G. file delivery
    status, (head, blob) = client.call("GET", f"/api/v1/jobs/{job_id}/file?token={token}", raw=True)
    record("file delivered", status == 200 and len(blob) > 50_000 and head.get("content-type", "").startswith(("video/", "audio/")),
           f"HTTP {status} {head.get('content-type')} {len(blob)} bytes disposition={head.get('content-disposition')}")
    looks_like_html = blob[:64].lstrip().lower().startswith((b"<!doctype html", b"<html"))
    record("file is not an HTML error page", not looks_like_html, f"first bytes={blob[:12]!r}")
    if blob:
        if not args.ffprobe:
            record("ffprobe validates the delivered file", False,
                   "ffprobe is required for independent output verification; pass --ffprobe PATH")
        else:
            with tempfile.NamedTemporaryFile(prefix="medialift-verify-", suffix=".bin", delete=False) as handle:
                tmp_path = handle.name
                handle.write(blob)
            try:
                probe = subprocess.run([args.ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", tmp_path],
                                       capture_output=True, text=True)
            finally:
                os.unlink(tmp_path)
            if probe.returncode == 0:
                parsed = json.loads(probe.stdout or "{}")
                fmt = parsed.get("format") or {}
                kinds = {s.get("codec_type") for s in parsed.get("streams", [])}
                record("ffprobe validates the delivered file",
                       int(fmt.get("size", 0)) == len(blob) and {"video", "audio"} <= kinds,
                       f"container={fmt.get('format_name')} duration={fmt.get('duration')} streams={sorted(kinds)}")
            else:
                record("ffprobe validates the delivered file", False, probe.stderr[:120])

    status, (head, chunk) = client.call("GET", f"/api/v1/jobs/{job_id}/file?token={token}",
                                        headers={"Range": "bytes=0-99"}, raw=True)
    record("range request returns 206", status == 206 and len(chunk) == 100
           and head.get("content-range", "").endswith(f"/{len(blob)}"), f"HTTP {status} {head.get('content-range')}")
    status, (head, _) = client.call("GET", f"/api/v1/jobs/{job_id}/file?token={token}",
                                    headers={"Range": "bytes=999999999-"}, raw=True)
    record("unsatisfiable range returns 416", status == 416, f"HTTP {status}")
    status, (head, _) = client.call("HEAD", f"/api/v1/jobs/{job_id}/file?token={token}", raw=True)
    record("HEAD reports Accept-Ranges", status == 200 and head.get("accept-ranges") == "bytes",
           f"HTTP {status} accept-ranges={head.get('accept-ranges')}")

    # ---- H. cancellation and cleanup
    status, created2 = client.call("POST", "/api/v1/extract", {"url": REFERENCE_URL})
    if status == 202:
        job2, token2 = created2["job"]["id"], created2["jobToken"]
        wait_for_status(client, job2, token2, {"ready", "failed"})
        status, cancelled = client.call("DELETE", f"/api/v1/jobs/{job2}", token=token2)
        record("cancellation accepted", status == 200 and cancelled["job"]["status"] == "cancelled", f"HTTP {status}")

    # ---- I. maintenance endpoint (optional)
    status, body = client.call("POST", "/api/internal/maintenance", timeout=60)
    if args.maintenance_token:
        record("maintenance endpoint requires a token", status in (401, 403), f"HTTP {status}")
        status, body = client.call("POST", "/api/internal/maintenance", timeout=120,
                                   headers={"x-maintenance-token": args.maintenance_token})
        record("maintenance tick runs", status == 200 and "maintenance" in body, json.dumps(body.get("maintenance")))
    else:
        record("maintenance endpoint is disabled without MEDIA_MAINTENANCE_TOKEN", status in (404, 403), f"HTTP {status}")

    return summarise()


def summarise() -> int:
    failed = [row for row in results if not row[1]]
    print(f"\nSUMMARY: {len(results) - len(failed)}/{len(results)} checks passed")
    for name, _, detail in failed:
        print(f"  FAILED: {name} :: {detail}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
