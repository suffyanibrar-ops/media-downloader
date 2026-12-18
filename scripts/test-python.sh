#!/usr/bin/env bash
# Run the engine tests with the same interpreter/dependencies as local development.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -n "${PYTHON_BIN:-}" ]; then
  PYTHON="$PYTHON_BIN"
elif [ -x "$ROOT/.venv/bin/python" ]; then
  PYTHON="$ROOT/.venv/bin/python"
else
  PYTHON=python3
fi

abspath() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$ROOT" "$1" ;;
  esac
}

DEPS="$(abspath "${MEDIA_PYDEPS_DIR:-.runtime/pydeps}")"
DEVDEPS="$(abspath "${MEDIA_DEVDEPS_DIR:-.runtime/devdeps}")"
export PYTHONPATH="$DEVDEPS:$ROOT/services:$DEPS:${PYTHONPATH:-}"

if [ "$#" -eq 0 ]; then
  set -- services/tests
fi
"$PYTHON" -m pytest -c services/pytest.ini "$@"
