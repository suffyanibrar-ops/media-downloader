#!/usr/bin/env bash
# Bootstraps the local media runtime used by the Next.js local worker:
#   .runtime/bin/{ffmpeg,ffprobe}   real FFmpeg binaries (static build)
#   .runtime/pydeps                 Python dependencies for media_core (yt-dlp[default])
#
# This script is idempotent and safe to re-run. It is NOT used inside the Docker
# images (those install FFmpeg from Debian packages and Python deps from
# requirements files). See README.md > "Runtime bootstrap".
set -euo pipefail

# Usage: bootstrap-runtime.sh [--python-only]
#   --python-only  install the pinned Python deps only; skip the FFmpeg download
#                  (used by CI jobs that only need the engine importable).
PYTHON_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --python-only) PYTHON_ONLY=1 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="${MEDIA_RUNTIME_DIR:-$ROOT/.runtime}"
PY_DEPS="$RUNTIME_DIR/pydeps"
BIN_DIR="$RUNTIME_DIR/bin"
FFMPEG_URL="${FFMPEG_STATIC_URL:-https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz}"

mkdir -p "$PY_DEPS" "$BIN_DIR"

if [ "$PYTHON_ONLY" -eq 0 ] && { [ ! -x "$BIN_DIR/ffmpeg" ] || [ ! -x "$BIN_DIR/ffprobe" ]; }; then
  echo "[bootstrap] downloading FFmpeg static build"
  TMP_FF="$(mktemp -d)"
  curl -fsSL --retry 3 -o "$TMP_FF/ffmpeg.tar.xz" "$FFMPEG_URL"
  tar -xJf "$TMP_FF/ffmpeg.tar.xz" -C "$TMP_FF"
  # Static builds ship ffmpeg + ffprobe in <dir>/bin/
  find "$TMP_FF" -type f -name ffmpeg -exec cp {} "$BIN_DIR/ffmpeg" \;
  find "$TMP_FF" -type f -name ffprobe -exec cp {} "$BIN_DIR/ffprobe" \;
  chmod +x "$BIN_DIR/ffmpeg" "$BIN_DIR/ffprobe"
  rm -rf "$TMP_FF"
fi
if [ -x "$BIN_DIR/ffmpeg" ]; then
  "$BIN_DIR/ffmpeg" -version | head -1
  "$BIN_DIR/ffprobe" -version | head -1
else
  echo "[bootstrap] FFmpeg not installed (--python-only or not yet downloaded)"
fi

# Always sync the pinned requirement set. pip is idempotent, and this is what
# makes an extractor upgrade (new pin in requirements-runtime.txt) take effect
# on an existing install instead of being silently skipped.
echo "[bootstrap] syncing pinned Python runtime dependencies into $PY_DEPS"
python3 -m pip install --disable-pip-version-check -q --upgrade \
  --target "$PY_DEPS" -r "$ROOT/services/requirements-runtime.txt"
PYTHONPATH="$PY_DEPS" python3 -m yt_dlp --version

echo "[bootstrap] runtime ready at $RUNTIME_DIR"
