#!/usr/bin/env bash
# Runs the Python test suite with the vendored runtime on PYTHONPATH.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../services"
DEPS="${MEDIA_PYDEPS_DIR:-../.runtime/pydeps}"
DEVDEPS="${MEDIA_DEVDEPS_DIR:-../.runtime/devdeps}"
PYTHONPATH="$DEVDEPS:.:$DEPS:${PYTHONPATH:-}" python3 -m pytest "$@"
