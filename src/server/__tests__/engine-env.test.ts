import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ENV_KEYS = [
  "MEDIA_RUNTIME_DIR",
  "MEDIA_STORAGE_DIR",
  "MEDIA_SERVICES_DIR",
  "MEDIA_PYDEPS_DIR",
  "MEDIA_PYTHON_BIN",
  "MEDIA_MERGE_TIMEOUT_SECONDS",
  "MEDIA_WORKER_DISABLED",
  // Egress-proxy variables, forwarded to the engine subprocess.
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
] as const;

const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
let tempDir = "";

afterEach(() => {
  for (const key of ENV_KEYS) {
    const previous = originalEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = "";
  vi.resetModules();
});

describe("Node to Python engine environment", () => {
  it("propagates the configured merge timeout through a real spawned CLI", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-engine-env-"));
    const services = path.join(tempDir, "services");
    const packageDir = path.join(services, "media_core");
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, "__init__.py"), "");
    fs.writeFileSync(
      path.join(packageDir, "cli.py"),
      `import json, os, sys
args = sys.argv[1:]
result = args[args.index("--result-file") + 1]
media = {
  "platform": "generic", "platformLabel": "Supported site",
  "sourceUrl": "https://media.example.com/watch/1",
  "resolvedUrl": "https://media.example.com/watch/1",
  "webpageUrl": "https://media.example.com/watch/1",
  "extractor": "EnvironmentFixture", "urlKind": "media", "kind": "video",
  "isPlaylist": False, "itemCount": 1,
  "title": os.environ.get("MEDIA_MERGE_TIMEOUT_SECONDS", "missing"),
  "description": None, "creator": None, "durationSeconds": 2, "thumbnailUrl": None,
  "formats": [{
    "id": "f", "label": "MP4", "kind": "video", "container": "mp4", "selector": "f",
    "width": 64, "height": 64, "fps": 5, "codecs": None, "sizeBytes": 1,
    "sizeIsEstimate": False, "requiresMerge": False, "requiresTranscode": False,
    "convertTo": None, "note": None, "labelKind": "source", "itemIndex": None
  }],
  "items": []
}
with open(result, "w", encoding="utf-8") as handle:
  json.dump({"ok": True, "data": media}, handle)
`,
    );

    const localPython = path.resolve(".venv/bin/python");
    process.env.MEDIA_RUNTIME_DIR = path.join(tempDir, "runtime");
    process.env.MEDIA_STORAGE_DIR = path.join(tempDir, "jobs");
    process.env.MEDIA_SERVICES_DIR = services;
    process.env.MEDIA_PYDEPS_DIR = services;
    process.env.MEDIA_PYTHON_BIN = fs.existsSync(localPython) ? localPython : "python3";
    process.env.MEDIA_MERGE_TIMEOUT_SECONDS = "47";
    process.env.MEDIA_WORKER_DISABLED = "1";
    vi.resetModules();
    const { extractMedia, killAllChildren } = await import("@/server/engine");

    try {
      const media = await extractMedia("https://media.example.com/watch/1", {
        resultFile: path.join(tempDir, "result.json"),
        timeoutMs: 10_000,
      });
      expect(media.title).toBe("47");
    } finally {
      killAllChildren();
    }
  }, 15_000);

  it("forwards egress-proxy variables to the engine subprocess", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-engine-proxy-"));
    const services = path.join(tempDir, "services");
    const packageDir = path.join(services, "media_core");
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(path.join(packageDir, "__init__.py"), "");
    fs.writeFileSync(
      path.join(packageDir, "cli.py"),
      `import json, os, sys
args = sys.argv[1:]
result = args[args.index("--result-file") + 1]
media = {
  "platform": "generic", "platformLabel": "Supported site",
  "sourceUrl": "https://media.example.com/watch/1",
  "resolvedUrl": "https://media.example.com/watch/1",
  "webpageUrl": "https://media.example.com/watch/1",
  "extractor": "EnvironmentFixture", "urlKind": "media", "kind": "video",
  "isPlaylist": False, "itemCount": 1,
  "title": os.environ.get("HTTPS_PROXY", "missing"),
  "description": os.environ.get("NO_PROXY", "missing"),
  "creator": None, "durationSeconds": 2, "thumbnailUrl": None,
  "formats": [{
    "id": "f", "label": "MP4", "kind": "video", "container": "mp4", "selector": "f",
    "width": 64, "height": 64, "fps": 5, "codecs": None, "sizeBytes": 1,
    "sizeIsEstimate": False, "requiresMerge": False, "requiresTranscode": False,
    "convertTo": None, "note": None, "labelKind": "source", "itemIndex": None
  }],
  "items": []
}
with open(result, "w", encoding="utf-8") as handle:
  json.dump({"ok": True, "data": media}, handle)
`,
    );

    const localPython = path.resolve(".venv/bin/python");
    process.env.MEDIA_RUNTIME_DIR = path.join(tempDir, "runtime");
    process.env.MEDIA_STORAGE_DIR = path.join(tempDir, "jobs");
    process.env.MEDIA_SERVICES_DIR = services;
    process.env.MEDIA_PYDEPS_DIR = services;
    process.env.MEDIA_PYTHON_BIN = fs.existsSync(localPython) ? localPython : "python3";
    process.env.MEDIA_WORKER_DISABLED = "1";
    process.env.HTTPS_PROXY = "http://proxy.internal:3128";
    process.env.NO_PROXY = "localhost,127.0.0.1";
    delete process.env.ALL_PROXY;
    vi.resetModules();
    const { extractMedia, killAllChildren } = await import("@/server/engine");

    try {
      const media = await extractMedia("https://media.example.com/watch/1", {
        resultFile: path.join(tempDir, "result.json"),
        timeoutMs: 10_000,
      });
      expect(media.title).toBe("http://proxy.internal:3128");
      expect(media.description).toBe("localhost,127.0.0.1");
    } finally {
      killAllChildren();
    }
  }, 15_000);
});
