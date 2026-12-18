"""Subprocess protocol used by the Next.js local worker.

    python3 -m media_core.cli extract  --url URL --result-file PATH
    python3 -m media_core.cli download --url URL --option-id ID --item-index N \
        --job-dir DIR --result-file PATH --progress-file PATH
    python3 -m media_core.cli capabilities

The result file always contains {"ok": bool, "data": ..., "error": {...}}.
Progress events are appended to the progress file as JSON lines. Nothing is
passed through a shell: arguments are parsed with argparse and validated here.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from .config import Settings, get_settings
from .errors import ErrorCode, MediaError
from .pipeline import capabilities, download_media, extract_media


def _write_result(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)


def _progress_writer(path: Path | None):
    def write(event: dict[str, Any]) -> None:
        if path is None:
            return
        try:
            with path.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(event, ensure_ascii=False) + "\n")
                handle.flush()
        except OSError:
            pass

    return write


def _cmd_extract(args: argparse.Namespace, settings: Settings) -> None:
    media = extract_media(args.url, settings)
    _write_result(args.result_file, {"ok": True, "data": media})


def _cmd_download(args: argparse.Namespace, settings: Settings) -> None:
    job_dir = Path(args.job_dir)
    # The job directory must live under the configured storage root.
    resolved = job_dir.resolve()
    storage_root = settings.storage_root.resolve()
    if storage_root not in resolved.parents and resolved != storage_root:
        raise MediaError(ErrorCode.INTERNAL_ERROR, detail="job directory escapes storage root")
    if not resolved.is_dir():
        raise MediaError(ErrorCode.INTERNAL_ERROR, detail="job directory does not exist")
    item_index = args.item_index if args.item_index is None or args.item_index >= 0 else None
    data = download_media(
        args.url,
        args.option_id,
        resolved,
        item_index=item_index,
        settings=settings,
        progress=_progress_writer(args.progress_file),
    )
    _write_result(args.result_file, {"ok": True, "data": data})


def _cmd_capabilities(args: argparse.Namespace, settings: Settings) -> None:
    _write_result(args.result_file, {"ok": True, "data": capabilities(settings)}) if args.result_file else print(
        json.dumps(capabilities(settings), indent=2)
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="media_core.cli", description="Media extraction and download worker protocol")
    sub = parser.add_subparsers(dest="command", required=True)

    extract = sub.add_parser("extract", help="Extract normalized metadata and formats")
    extract.add_argument("--url", required=True)
    extract.add_argument("--result-file", required=True, type=Path)

    download = sub.add_parser("download", help="Download and process the selected format")
    download.add_argument("--url", required=True)
    download.add_argument("--option-id", required=True)
    download.add_argument("--item-index", type=int, default=None)
    download.add_argument("--job-dir", required=True, type=Path)
    download.add_argument("--result-file", required=True, type=Path)
    download.add_argument("--progress-file", type=Path, default=None)

    caps = sub.add_parser("capabilities", help="Print engine diagnostics")
    caps.add_argument("--result-file", type=Path, default=None)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    settings = get_settings()
    result_file: Path | None = getattr(args, "result_file", None)
    try:
        if args.command == "extract":
            _cmd_extract(args, settings)
        elif args.command == "download":
            _cmd_download(args, settings)
        elif args.command == "capabilities":
            _cmd_capabilities(args, settings)
        else:  # pragma: no cover - argparse enforces this
            parser.error("unknown command")
    except MediaError as exc:
        payload = {"ok": False, "error": exc.to_dict()}
        if result_file is not None:
            _write_result(result_file, payload)
        else:
            print(json.dumps(payload), file=sys.stderr)
        return 2
    except Exception as exc:  # noqa: BLE001 - last-resort guard, keeps protocol intact
        payload = {
            "ok": False,
            "error": {"code": ErrorCode.INTERNAL_ERROR, "message": "Unexpected extractor failure.", "detail": f"{type(exc).__name__}: {exc}"},
        }
        if result_file is not None:
            _write_result(result_file, payload)
        else:
            print(json.dumps(payload), file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":  # pragma: no cover
    os.environ.setdefault("PYTHONUNBUFFERED", "1")
    raise SystemExit(main())
