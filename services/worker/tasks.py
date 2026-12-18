"""Celery tasks: real extraction and download jobs, one job per task.

State transitions are validated against the job row so a cancelled or expired
job is never resurrected by a late-arriving task.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from celery import Task

from media_core.config import get_settings
from media_core.errors import ErrorCode, MediaError
from media_core.pipeline import download_media, extract_media
from services.api import store
from services.worker.celery_app import celery_app

TTL_SECONDS = int(os.environ.get("MEDIA_JOB_TTL_SECONDS", "900"))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _fail(job_id: str, exc: MediaError, task: Task, requeue_status: str) -> None:
    job = store.get_job(job_id)
    if job is None or job["status"] == "cancelled":
        return
    if exc.retryable and task.request.retries < (task.max_retries or 0):
        store.update_job(
            job_id,
            status=requeue_status,
            stage="Retrying after a temporary failure",
            worker_id=None,
            error_code=None,
            error_message=None,
            progress={"stage": "queued", "indeterminate": True, "detail": "Retrying after a temporary failure"},
        )
        raise task.retry(exc=exc, countdown=5)
    store.update_job(
        job_id,
        status="failed",
        stage=None,
        worker_id=None,
        error_code=exc.code,
        error_message=exc.message,
        error_detail=(exc.detail or "")[:4000],
        progress=None,
        expires_at=_now() + timedelta(minutes=5),
    )


@celery_app.task(bind=True, name="media.extract", max_retries=2)
def extract_task(self: Task, job_id: str) -> dict[str, Any]:
    job = store.get_job(job_id)
    if job is None or job["status"] in ("cancelled", "expired"):
        return {"ok": False, "reason": "job no longer runnable"}
    store.update_job(job_id, status="extracting", stage="Reading page metadata", worker_id=f"celery-{self.request.id}")
    settings = get_settings()
    try:
        media = extract_media(job["normalized_url"], settings)
    except MediaError as exc:
        _fail(job_id, exc, self, "queued")
        return {"ok": False, "code": exc.code}
    except Exception as exc:  # noqa: BLE001
        _fail(job_id, MediaError(ErrorCode.INTERNAL_ERROR, detail=str(exc)), self, "queued")
        return {"ok": False, "code": ErrorCode.INTERNAL_ERROR}
    fresh = store.get_job(job_id)
    if fresh is None or fresh["status"] == "cancelled":
        return {"ok": False, "reason": "cancelled"}
    store.update_job(
        job_id,
        status="ready",
        stage=None,
        media=media,
        progress={"stage": "ready", "percent": 100, "indeterminate": False, "detail": "Metadata extracted"},
        expires_at=_now() + timedelta(seconds=TTL_SECONDS),
        error_code=None,
        error_message=None,
        error_detail=None,
    )
    return {"ok": True}


@celery_app.task(bind=True, name="media.download", max_retries=1)
def download_task(self: Task, job_id: str) -> dict[str, Any]:
    job = store.get_job(job_id)
    if job is None or job["status"] != "downloading":
        return {"ok": False, "reason": f"job not downloadable ({job['status'] if job else 'missing'})"}
    selected = job.get("selected_format") or {}
    job_dir = Path(os.environ.get("MEDIA_STORAGE_DIR", "/tmp/media-downloader/jobs")) / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    settings = get_settings()
    last: dict[str, Any] = {}

    def progress(event: dict[str, Any]) -> None:
        nonlocal last
        last = event
        snapshot = {
            "stage": event.get("stage"),
            "percent": event.get("percent"),
            "downloadedBytes": event.get("downloadedBytes"),
            "totalBytes": event.get("totalBytes"),
            "indeterminate": event.get("indeterminate", event.get("percent") is None),
            "detail": event.get("detail"),
        }
        patch: dict[str, Any] = {"progress": snapshot}
        if event.get("stage") == "processing":
            patch["status"] = "processing"
            patch["stage"] = "Processing media"
        store.update_job(job_id, **patch)

    try:
        outcome = download_media(
            job["normalized_url"],
            selected.get("id", ""),
            job_dir,
            item_index=selected.get("itemIndex"),
            settings=settings,
            progress=progress,
        )
    except MediaError as exc:
        _fail(job_id, exc, self, "downloading")
        return {"ok": False, "code": exc.code}
    except Exception as exc:  # noqa: BLE001
        _fail(job_id, MediaError(ErrorCode.INTERNAL_ERROR, detail=str(exc)), self, "downloading")
        return {"ok": False, "code": ErrorCode.INTERNAL_ERROR}

    fresh = store.get_job(job_id)
    if fresh is None or fresh["status"] == "cancelled":
        return {"ok": False, "reason": "cancelled"}
    store.update_job(
        job_id,
        status="completed",
        stage=None,
        stored_path=outcome["storedPath"],
        file_name=outcome["fileName"],
        file_size=outcome["sizeBytes"],
        mime_type=outcome["mimeType"],
        output_info=outcome["outputInfo"],
        progress={"stage": "completed", "percent": 100, "indeterminate": False, "detail": "File ready"},
        completed_at=_now(),
        expires_at=_now() + timedelta(seconds=TTL_SECONDS),
        error_code=None,
        error_message=None,
        error_detail=None,
    )
    return {"ok": True, "last": last}
