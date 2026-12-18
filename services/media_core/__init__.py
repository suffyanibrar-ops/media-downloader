"""MediaLift's extraction, validation and processing core.

The Next.js worker spawns this package through ``media_core.cli`` with an
argument array and a structured JSON result envelope.
"""

__all__ = ["config", "errors", "urlguard", "platforms", "formats", "normalize", "ffmpeg", "extractors", "pipeline"]
