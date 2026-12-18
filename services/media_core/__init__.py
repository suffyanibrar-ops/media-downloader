"""media_core — shared extraction, validation and processing core.

Used by both the FastAPI/Celery stack (services/api, services/worker) and the
Next.js local worker (spawned through media_core.cli). Single implementation,
so the two execution paths cannot drift apart.
"""

__all__ = ["config", "errors", "urlguard", "platforms", "formats", "normalize", "ffmpeg", "extractors", "pipeline"]
