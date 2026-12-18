"""Celery worker application (Redis broker, concurrency bounded)."""
from __future__ import annotations

import os

from celery import Celery

BROKER_URL = os.environ.get("CELERY_BROKER_URL", "redis://redis:6379/0")
RESULT_BACKEND = os.environ.get("CELERY_RESULT_BACKEND", "redis://redis:6379/1")

celery_app = Celery("medialift-worker", broker=BROKER_URL, backend=RESULT_BACKEND, include=["services.worker.tasks"])
celery_app.conf.update(
    task_default_queue="media",
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    worker_concurrency=int(os.environ.get("MEDIA_WORKER_CONCURRENCY", "2")),
    task_soft_time_limit=int(os.environ.get("MEDIA_TASK_SOFT_LIMIT", "900")),
    task_time_limit=int(os.environ.get("MEDIA_TASK_TIME_LIMIT", "960")),
    broker_connection_retry_on_startup=True,
    task_always_eager=os.environ.get("CELERY_TASK_ALWAYS_EAGER") == "1",
)
