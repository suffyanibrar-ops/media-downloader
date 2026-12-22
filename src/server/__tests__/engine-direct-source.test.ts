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
  "MEDIA_WORKER_DISABLED",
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

async function fixtureEngine() {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-direct-source-"));
  const services = path.join(tempDir, "services");
  const packageDir = path.join(services, "media_core");
  const jobDir = path.join(tempDir, "jobs", "attempt");
  fs.mkdirSync(packageDir, { recursive: true });
  fs.mkdirSync(jobDir, { recursive: true });
  fs.writeFileSync(path.join(packageDir, "__init__.py"), "");
  fs.writeFileSync(
    path.join(packageDir, "cli.py"),
    `import json, stat, sys
from pathlib import Path
args = sys.argv[1:]
job_dir = Path(args[args.index("--job-dir") + 1])
result = Path(args[args.index("--result-file") + 1])
request = job_dir / "direct-option.json"
capture = {"args": args, "requestExists": request.exists()}
if request.exists():
    capture["mode"] = stat.S_IMODE(request.stat().st_mode)
    capture["option"] = json.loads(request.read_text(encoding="utf-8"))
(job_dir / "capture.json").write_text(json.dumps(capture), encoding="utf-8")
data = {
  "storedPath": str(job_dir / "media.jpg"), "fileName": "media.jpg",
  "mimeType": "image/jpeg", "sizeBytes": 3, "container": "jpg",
  "outputInfo": {
    "verified": True, "sizeBytes": 3, "hasVideo": True, "hasAudio": False,
    "width": 1, "height": 1, "videoCodec": "mjpeg", "detectedContainer": "jpg"
  }
}
result.write_text(json.dumps({"ok": True, "data": data}), encoding="utf-8")
`,
  );

  const localPython = path.resolve(".venv/bin/python");
  process.env.MEDIA_RUNTIME_DIR = path.join(tempDir, "runtime");
  process.env.MEDIA_STORAGE_DIR = path.join(tempDir, "jobs");
  process.env.MEDIA_SERVICES_DIR = services;
  process.env.MEDIA_PYDEPS_DIR = services;
  process.env.MEDIA_PYTHON_BIN = fs.existsSync(localPython) ? localPython : "python3";
  process.env.MEDIA_WORKER_DISABLED = "1";
  vi.resetModules();
  const engine = await import("@/server/engine");
  return { engine, jobDir };
}

function options(jobDir: string, selectedOption: unknown) {
  return {
    url: "https://www.linkedin.com/posts/example",
    optionId: "img-og-0",
    selectedOption,
    itemIndex: null,
    jobDir,
    resultFile: path.join(jobDir, "download.json"),
    progressFile: path.join(jobDir, "progress.jsonl"),
    timeoutMs: 10_000,
  };
}

describe("private direct-source engine transport", () => {
  it("uses a mode-0600 allowlisted file, keeps the URL out of argv, and deletes it", async () => {
    const { engine, jobDir } = await fixtureEngine();
    const signedUrl = "https://media.licdn.com/image.jpg?e=1&v=beta&token=private";
    try {
      await engine.downloadMedia(options(jobDir, {
        id: "img-og-0",
        label: "Source image",
        kind: "image",
        container: "jpg",
        selector: "og-0",
        itemIndex: null,
        requiresMerge: false,
        requiresTranscode: false,
        directSource: {
          source: "opengraph",
          url: signedUrl,
          title: "Private title",
          creator: null,
          durationSeconds: null,
          extIsGuess: true,
        },
        unexpected: "discard me",
      }));

      const capture = JSON.parse(fs.readFileSync(path.join(jobDir, "capture.json"), "utf8"));
      expect(capture.mode).toBe(0o600);
      expect(capture.option.directSource.url).toBe(signedUrl);
      expect(capture.option).not.toHaveProperty("unexpected");
      expect(capture.args).toContain("--direct-option-file");
      expect(capture.args.join(" ")).not.toContain(signedUrl);
      expect(fs.existsSync(path.join(jobDir, "direct-option.json"))).toBe(false);
    } finally {
      engine.killAllChildren();
    }
  }, 15_000);

  it("rejects a tampered source before spawning and leaves no private file", async () => {
    const { engine, jobDir } = await fixtureEngine();
    try {
      await expect(engine.downloadMedia(options(jobDir, {
        id: "img-og-0",
        label: "Source image",
        kind: "image",
        container: "jpg",
        selector: "og-0",
        itemIndex: null,
        directSource: {
          source: "opengraph",
          url: "https://user:secret@media.licdn.com/image.jpg",
          extIsGuess: true,
        },
      }))).rejects.toThrow("invalid result");
      expect(fs.existsSync(path.join(jobDir, "capture.json"))).toBe(false);
      expect(fs.existsSync(path.join(jobDir, "direct-option.json"))).toBe(false);
    } finally {
      engine.killAllChildren();
    }
  }, 15_000);
});
