"""Celery dispatch helpers (Redis broker). Task names are shared with the worker."""
from __future__ import annotations

import os

from celery import Celery

BROKER_URL = os.environ.get("CELERY_BROKER_URL", "redis://redis:6379/0")
RESULT_BACKEND = os.environ.get("CELERY_RESULT_BACKEND", "redis://redis:6379/1")

celery_app = Celery("medialift-api", broker=BROKER_URL, backend=RESULT_BACKEND)
celery_app.conf.task_default_queue = "media"
celery_app.conf.task_routes = {"media.extract": {"queue": "media"}, "media.download": {"queue": "media"}}


def enqueue_extract(job_id: str) -> str:
    result = celery_app.send_task("media.extract", args=[job_id], task_id=f"extract-{job_id}")
    return result.id


def enqueue_download(job_id: str) -> str:
    result = celery_app.send_task("media.download", args=[job_id], task_id=f"download-{job_id}")
    return result.id


def revoke(job_id: str) -> None:
    """Revoke pending extract/download tasks for this job (best effort)."""
    for prefix in ("extract", "download"):
        celery_app.control.revoke(f"{prefix}-{job_id}", terminate=True, signal="SIGTERM")
