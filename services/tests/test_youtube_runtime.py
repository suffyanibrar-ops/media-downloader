from __future__ import annotations

import dataclasses
import subprocess

import pytest
from yt_dlp_ejs.yt import solver

from media_core import pipeline


@pytest.mark.parametrize(("name", "banner", "version", "supported"), [
    ("node", b"v22.22.3\n", "22.22.3", True),
    ("node", b"v20.1.0\n", "20.1.0", False),
    ("deno", b"deno 2.3.0 (stable)\n", "2.3.0", True),
    ("node", b"arbitrary secret or executable path\n", None, False),
])
def test_capabilities_check_runtime_banner_and_read_both_solver_resources(settings, monkeypatch, name, banner, version, supported):
    settings = dataclasses.replace(settings, js_runtime=name, js_runtime_path="/engine/test-runtime")
    def run(args, **options):
        assert args == ["/engine/test-runtime", "--version"]
        assert options == {"capture_output": True, "check": True, "timeout": 2}
        return subprocess.CompletedProcess(args, 0, stdout=banner)
    monkeypatch.setattr(pipeline.subprocess, "run", run)
    monkeypatch.setattr(solver, "core", lambda: "core")
    monkeypatch.setattr(solver, "lib", lambda: "lib")
    assert pipeline.youtube_runtime_health(settings) == {
        "runtimeVersion": version, "runtimeSupported": supported, "ejsResourcesReadable": True,
    }


def test_unlaunchable_runtime_or_partial_solver_does_not_leak_diagnostics(settings, monkeypatch):
    settings = dataclasses.replace(settings, js_runtime="node", js_runtime_path="/engine/test-runtime")
    def fail(*args, **kwargs):
        raise subprocess.TimeoutExpired("secret binary path", 2)
    def missing():
        raise FileNotFoundError("secret solver path")
    monkeypatch.setattr(pipeline.subprocess, "run", fail)
    monkeypatch.setattr(solver, "core", lambda: "core")
    monkeypatch.setattr(solver, "lib", missing)
    assert pipeline.youtube_runtime_health(settings) == {
        "runtimeVersion": None, "runtimeSupported": False, "ejsResourcesReadable": False,
    }
