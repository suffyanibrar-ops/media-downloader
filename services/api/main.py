"""FastAPI job API — the Docker/production topology.

The Next.js route handlers under src/app/api/v1 implement the same contract so
the app is fully functional without Redis; this service is the scalable path:
long-running downloads run in Celery workers, never in a request handler.
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from media_core.config import get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.formats import find_option
from media_core.pipeline import capabilities
from media_core.platforms import normalize_url

from . import store
from .queue import enqueue_download, enqueue_extract, revoke

app = FastAPI(title="MediaLift API", version="1.0.0", docs_url="/api/docs", openapi_url="/api/openapi.json")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in os.environ.get("MEDIA_CORS_ORIGINS", "").split(",") if origin.strip()],
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Content-Type", "X-Job-Token"],
    max_age=600,
)

MAX_BODY = int(os.environ.get("MEDIA_MAX_BODY_BYTES", "8192"))
MAX_ACTIVE_PER_CLIENT = int(os.environ.get("MEDIA_MAX_ACTIVE_JOBS_PER_CLIENT", "3"))
MAX_ACTIVE_GLOBAL = int(os.environ.get("MEDIA_MAX_ACTIVE_JOBS", "40"))


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _client_hash(request: Request) -> str:
    salt = os.environ.get("CLIENT_HASH_SALT", "media-lifter-ip-hash-v1")
    forwarded = request.headers.get("x-forwarded-for", "")
    ip = forwarded.split(",")[0].strip() if os.environ.get("TRUST_PROXY") == "1" and forwarded else (
        request.client.host if request.client else "local"
    )
    return _sha256(f"{salt}:{ip}")


def _public(job: dict[str, Any]) -> dict[str, Any]:
    completed = job["status"] == "completed" and job.get("stored_path")
    return {
        "id": str(job["id"]),
        "status": job["status"],
        "stage": job.get("stage"),
        "platform": job["platform"],
        "sourceUrl": job["normalized_url"],
        "createdAt": job["created_at"].isoformat() if job.get("created_at") else None,
        "updatedAt": job["updated_at"].isoformat() if job.get("updated_at") else None,
        "expiresAt": job["expires_at"].isoformat() if job.get("expires_at") else None,
        "progress": job.get("progress"),
        "media": job.get("media"),
        "selectedFormat": job.get("selected_format"),
        "error": {"code": job["error_code"], "message": job.get("error_message")} if job.get("error_code") else None,
        "file": {
            "name": job.get("file_name"),
            "sizeBytes": job.get("file_size"),
            "mimeType": job.get("mime_type"),
            "info": job.get("output_info"),
        }
        if completed
        else None,
    }


def _error(exc: MediaError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.http_status,
        content={"ok": False, "error": {"code": exc.code, "message": exc.message, "retryable": exc.retryable}},
    )


async def _read_body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if len(raw) > MAX_BODY:
        raise HTTPException(status_code=413, detail="Request body is too large.")
    try:
        body = json.loads(raw or b"{}")
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=400, detail="Request body must be valid JSON.") from exc
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
    return body


async def _authorized_job(job_id: str, token: str | None) -> dict[str, Any]:
    job = await run_in_threadpool(store.get_job, job_id)
    if job is None:
        raise MediaError(ErrorCode.JOB_NOT_FOUND)
    if not token or not secrets.compare_digest(_sha256(token), job["access_token_hash"]):
        raise MediaError(ErrorCode.JOB_UNAUTHORIZED)
    if job["status"] == "expired":
        raise MediaError(ErrorCode.JOB_EXPIRED)
    return job


@app.exception_handler(MediaError)
async def media_error_handler(_: Request, exc: MediaError):
    return _error(exc)


@app.get("/health")
def health() -> dict[str, Any]:
    try:
        store.count_active("health-probe")
    except Exception as exc:  # pragma: no cover
        return JSONResponse(status_code=500, content={"ok": False, "database": False, "detail": str(exc)})
    return {"ok": True, "database": True, "engine": capabilities()}


@app.get("/api/capabilities")
def get_capabilities() -> dict[str, Any]:
    """Same shape as the Next.js /api/capabilities route (engine + limits)."""
    caps = capabilities()
    settings = get_settings()
    return {
        "ok": True,
        "platforms": [
            {"key": "youtube", "label": "YouTube", "urlHosts": ["youtube.com", "youtu.be"]},
            {"key": "instagram", "label": "Instagram", "urlHosts": ["instagram.com"]},
            {"key": "pinterest", "label": "Pinterest", "urlHosts": ["pinterest.com", "pin.it"]},
            {"key": "facebook", "label": "Facebook", "urlHosts": ["facebook.com", "fb.watch"]},
            {"key": "linkedin", "label": "LinkedIn", "urlHosts": ["linkedin.com"]},
        ],
        "engine": caps,
        "engineReady": bool(caps.get("engineVersion")),
        "limits": {
            "maxHeight": settings.max_height,
            "maxDurationSeconds": settings.max_duration_seconds,
            "maxFilesizeBytes": settings.max_filesize_bytes,
            "jobTtlSeconds": settings.job_ttl_seconds,
            "workerConcurrency": int(os.environ.get("MEDIA_WORKER_CONCURRENCY", "2")),
        },
        "worker": {"mode": "celery", "enabled": True},
        "extractors": caps.get("platformExtractors"),
        "impersonation": caps.get("impersonation"),
        "health": [],
    }


@app.post("/api/v1/extract", status_code=202)
async def create_extraction(request: Request) -> JSONResponse:
    body = await _read_body(request)
    raw_url = str(body.get("url") or "")
    settings = get_settings()
    validated = await run_in_threadpool(normalize_url, raw_url, settings)

    client = _client_hash(request)
    active, global_active = await run_in_threadpool(store.count_active, client)
    if active >= MAX_ACTIVE_PER_CLIENT or global_active >= MAX_ACTIVE_GLOBAL:
        raise MediaError(ErrorCode.QUEUE_OVERLOAD, detail=f"active jobs: client={active} global={global_active}")

    token = secrets.token_urlsafe(32)
    job_id = secrets.token_hex(16)
    job = await run_in_threadpool(
        store.insert_job,
        job_id=job_id,
        token_hash=_sha256(token),
        client_hash=client,
        source_url=raw_url.strip()[:2048],
        normalized_url=validated.url,
        platform=validated.platform.value,
    )
    await run_in_threadpool(enqueue_extract, job_id)
    return JSONResponse(status_code=202, content={"ok": True, "job": _public(job), "jobToken": token})


@app.get("/api/v1/jobs/{job_id}")
async def get_job(job_id: str, x_job_token: str | None = Header(default=None)) -> JSONResponse:
    job = await _authorized_job(job_id, x_job_token)
    return JSONResponse({"ok": True, "job": _public(job)})


@app.get("/api/v1/jobs/{job_id}/progress")
async def get_progress(job_id: str, x_job_token: str | None = Header(default=None)) -> JSONResponse:
    job = await _authorized_job(job_id, x_job_token)
    public = _public(job)
    return JSONResponse(
        {
            "ok": True,
            "id": public["id"],
            "status": public["status"],
            "stage": public["stage"],
            "progress": public["progress"],
            "error": public["error"],
            "file": public["file"],
            "expiresAt": public["expiresAt"],
            "updatedAt": public["updatedAt"],
        }
    )


@app.post("/api/v1/jobs/{job_id}/download", status_code=202)
async def start_download(job_id: str, request: Request, x_job_token: str | None = Header(default=None)) -> JSONResponse:
    job = await _authorized_job(job_id, x_job_token)
    if job["status"] != "ready":
        raise MediaError(ErrorCode.JOB_STATE_CONFLICT, message=f"The job is {job['status']}; a download needs a ready job.")
    body = await _read_body(request)
    format_id = str(body.get("formatId") or "")
    media = job.get("media") or {}
    options = list(media.get("formats") or [])
    for item in media.get("items") or []:
        options.extend(item.get("formats") or [])
    option = find_option(options, format_id)
    if option is None:
        raise MediaError(ErrorCode.FORMAT_UNAVAILABLE, detail=f"formatId {format_id!r} not in stored formats")
    updated = await run_in_threadpool(
        store.update_job,
        job_id,
        status="downloading",
        stage="Queued for download",
        selected_format=option,
        worker_id=None,
        error_code=None,
        error_message=None,
        progress={"stage": "queued", "indeterminate": True, "detail": "Waiting for a download slot"},
    )
    await run_in_threadpool(enqueue_download, job_id)
    return JSONResponse(status_code=202, content={"ok": True, "job": _public(updated)})


@app.delete("/api/v1/jobs/{job_id}")
async def cancel_job(job_id: str, x_job_token: str | None = Header(default=None)) -> JSONResponse:
    job = await _authorized_job(job_id, x_job_token)
    if job["status"] in ("completed", "failed", "cancelled", "expired"):
        raise MediaError(ErrorCode.JOB_STATE_CONFLICT, message=f"A {job['status']} job cannot be cancelled.")
    await run_in_threadpool(revoke, job_id)
    updated = await run_in_threadpool(
        store.update_job,
        job_id,
        status="cancelled",
        stage=None,
        cancelled_at=store._now(),
        error_code=ErrorCode.JOB_CANCELLED,
        error_message="This job was cancelled.",
    )
    return JSONResponse({"ok": True, "job": _public(updated)})


@app.get("/api/v1/jobs/{job_id}/file")
async def download_file(job_id: str, x_job_token: str | None = Header(default=None), token: str | None = None):
    job = await _authorized_job(job_id, x_job_token or token)
    if job["status"] != "completed" or not job.get("stored_path"):
        raise MediaError(ErrorCode.JOB_STATE_CONFLICT, message="This file is not available yet.")
    storage_root = Path(os.environ.get("MEDIA_STORAGE_DIR", "/tmp/media-downloader/jobs")).resolve()
    path = Path(job["stored_path"]).resolve()
    if storage_root not in path.parents or not path.is_file():
        raise MediaError(ErrorCode.JOB_EXPIRED, message="The temporary file has already been removed.")
    name = job.get("file_name") or f"media-{job_id[:8]}"

    def iterator():
        with path.open("rb") as handle:
            while chunk := handle.read(1024 * 256):
                yield chunk

    return StreamingResponse(
        iterator(),
        media_type=job.get("mime_type") or "application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{name.encode("ascii", "ignore").decode() or "media"}"',
            "Content-Length": str(path.stat().st_size),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
