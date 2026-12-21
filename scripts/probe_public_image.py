"""Inspect one public metadata image without retaining the media payload."""
from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from media_core.config import Settings
from media_core.ffmpeg import probe_image
from media_core.opengraph import download_direct


def _safe_url(value: str) -> str:
    parts = urlsplit(value)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, "", ""))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _ascii_preview(path: Path, settings: Settings) -> str:
    width, height = 32, 16
    completed = subprocess.run(
        [
            settings.ffmpeg,
            "-v", "error",
            "-i", str(path),
            "-vf", f"scale={width}:{height}:flags=area",
            "-frames:v", "1",
            "-f", "rawvideo",
            "-pix_fmt", "gray",
            "-",
        ],
        capture_output=True,
        check=True,
        timeout=60,
    )
    pixels = completed.stdout
    if len(pixels) != width * height:
        raise ValueError(f"unexpected grayscale preview length {len(pixels)}")
    shades = " .:-=+*#%@"
    rows = []
    for y in range(height):
        row = pixels[y * width:(y + 1) * width]
        rows.append("".join(shades[round((255 - value) / 255 * (len(shades) - 1))] for value in row))
    return "\n".join(rows)


def _ocr_text(path: Path) -> tuple[bool, str | None]:
    executable = shutil.which("tesseract")
    if not executable:
        return False, None
    completed = subprocess.run(
        [executable, str(path), "stdout"],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )
    text = re.sub(r"https?://[^\s\"'<>]+", "<redacted-url>", completed.stdout)
    return True, text.strip()[:400] or None


def inspect_public_image(image: dict[str, Any], settings: Settings) -> dict[str, Any]:
    """Download, decode and summarize an image; temporary bytes are always removed."""
    with tempfile.TemporaryDirectory(prefix="public-image-inspection-") as directory:
        path = download_direct(
            str(image["url"]),
            Path(directory),
            stem="image",
            expected_ext=str(image.get("ext") or "jpg"),
            settings=settings,
            progress=lambda event: None,
        )
        probe = probe_image(path, settings)
        report = {
            "ok": True,
            "scope": "raw public metadata diagnostic; not application acceptance",
            "source": {
                "url": _safe_url(str(image["url"])),
                "declaredExt": image.get("ext"),
                "declaredWidth": image.get("width"),
                "declaredHeight": image.get("height"),
            },
            "byteSize": path.stat().st_size,
            "sha256": _sha256(path),
            "inspected": {
                "container": probe.get("container"),
                "codec": probe.get("videoCodec"),
                "width": probe.get("width"),
                "height": probe.get("height"),
            },
        }
        try:
            report["asciiPreview"] = _ascii_preview(path, settings)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            report["asciiPreviewError"] = type(exc).__name__
        try:
            available, text = _ocr_text(path)
            report["ocrAvailable"] = available
            report["ocrText"] = text
        except (OSError, subprocess.SubprocessError) as exc:
            report["ocrAvailable"] = True
            report["ocrError"] = type(exc).__name__
        return report
