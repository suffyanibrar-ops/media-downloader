"""PostgreSQL job store for the FastAPI service (same table as the Next.js layer)."""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5432/app_db")
JOB_TTL_SECONDS = int(os.environ.get("MEDIA_JOB_TTL_SECONDS", "900"))

pool = ConnectionPool(DATABASE_URL, min_size=1, max_size=int(os.environ.get("MEDIA_DB_POOL", "8")), open=True)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def insert_job(*, job_id: str, token_hash: str, client_hash: str, source_url: str, normalized_url: str, platform: str) -> dict[str, Any]:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            INSERT INTO media_jobs (id, access_token_hash, client_hash, source_url, normalized_url, platform,
                                    status, stage, expires_at)
            VALUES (%s, %s, %s, %s, %s, %s, 'queued', 'Waiting for an extraction slot', %s)
            RETURNING *
            """,
            (job_id, token_hash, client_hash, source_url, normalized_url, platform, _now() + timedelta(seconds=JOB_TTL_SECONDS)),
        )
        return cur.fetchone()


def get_job(job_id: str) -> dict[str, Any] | None:
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute("SELECT * FROM media_jobs WHERE id = %s", (job_id,))
        return cur.fetchone()


def update_job(job_id: str, **fields: Any) -> dict[str, Any] | None:
    if not fields:
        return get_job(job_id)
    assignments = ", ".join(f"{key} = %s" for key in fields)
    values = [json.dumps(value) if isinstance(value, (dict, list)) else value for value in fields.values()]
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            f"UPDATE media_jobs SET {assignments}, updated_at = now() WHERE id = %s RETURNING *",
            (*values, job_id),
        )
        return cur.fetchone()


def count_active(client_hash: str) -> tuple[int, int]:
    with pool.connection() as conn, conn.cursor() as cur:
        cur.execute(
            "SELECT count(*) FROM media_jobs WHERE client_hash = %s AND status IN ('queued','extracting','downloading','processing')",
            (client_hash,),
        )
        client_active = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM media_jobs WHERE status IN ('queued','extracting','downloading','processing')")
        global_active = cur.fetchone()[0]
    return client_active, global_active


def cleanup_expired() -> int:
    """Delete files of terminal jobs and redact stored metadata."""
    import shutil
    from pathlib import Path

    storage_root = Path(os.environ.get("MEDIA_STORAGE_DIR", "/tmp/media-downloader/jobs"))
    removed = 0
    with pool.connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            UPDATE media_jobs SET status = 'expired', updated_at = now()
            WHERE status IN ('queued','ready','completed','failed','cancelled')
              AND expires_at IS NOT NULL AND expires_at < now()
            RETURNING id
            """
        )
        cur.execute(
            """
            SELECT id FROM media_jobs
            WHERE cleaned_at IS NULL AND status IN ('expired','failed','cancelled')
            LIMIT 200
            """
        )
        rows = cur.fetchall()
        for row in rows:
            shutil.rmtree(storage_root / str(row["id"]), ignore_errors=True)
            removed += 1
        if rows:
            cur.execute(
                """
                UPDATE media_jobs
                SET cleaned_at = now(), updated_at = now(), media = NULL, selected_format = NULL,
                    progress = NULL, stored_path = NULL, file_name = NULL, output_info = NULL,
                    source_url = '(removed)', normalized_url = '(removed)'
                WHERE id = ANY(%s)
                """,
                ([str(row["id"]) for row in rows],),
            )
    return removed
