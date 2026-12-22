import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type { MediaPayload } from "@/server/jobs";

const ENV_KEYS = [
  "SQLITE_DATABASE_PATH",
  "MEDIA_STORAGE_DIR",
  "MEDIA_RUNTIME_DIR",
  "MEDIA_SERVICES_DIR",
  "MEDIA_PYDEPS_DIR",
  "MEDIA_PYTHON_BIN",
  "MEDIA_WORKER_DISABLED",
  "CLIENT_HASH_SALT",
] as const;

describe("post-commit telemetry failures", () => {
  it.each([false, true])("preserves ready and completed jobs when health-event inserts fail (pinned=%s)", async (pinned) => {
    vi.resetModules();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-telemetry-test-"));
    const previousEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
    const localPython = path.resolve(".venv/bin/python");
    // Web CI installs Node only. Respect a configured interpreter, use a
    // developer virtualenv when present, and otherwise use the system Python.
    const pythonBin =
      process.env.MEDIA_PYTHON_BIN?.trim() ||
      (fs.existsSync(localPython) ? localPython : process.platform === "win32" ? "python" : "python3");
    const values: Record<(typeof ENV_KEYS)[number], string> = {
      SQLITE_DATABASE_PATH: path.join(tempDir, "medialift.sqlite"),
      MEDIA_STORAGE_DIR: path.join(tempDir, "jobs"),
      MEDIA_RUNTIME_DIR: path.join(tempDir, "runtime"),
      MEDIA_SERVICES_DIR: path.resolve("tests/fixtures/e2e-stub"),
      MEDIA_PYDEPS_DIR: path.resolve("tests/fixtures/e2e-stub"),
      MEDIA_PYTHON_BIN: pythonBin,
      MEDIA_WORKER_DISABLED: "1",
      CLIENT_HASH_SALT: "telemetry-test-salt",
    };
    for (const key of ENV_KEYS) process.env[key] = values[key];

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let database: typeof import("@/db") | null = null;
    try {
      // Import application modules only after the isolated paths are configured;
      // server config is intentionally read once per process.
      database = await import("@/db");
      const jobs = await import("@/server/jobs");
      const worker = await import("@/server/worker");
      const schema = await import("@/db/schema");
      database.initializeDatabase();
      const client = database.sqliteClient();
      if (!client) throw new Error("test database did not open");
      client.prepare(
        `CREATE TRIGGER reject_health_telemetry
         BEFORE INSERT ON platform_health_events
         BEGIN
           SELECT RAISE(ABORT, 'deterministic telemetry failure');
         END`,
      ).run();

      const url = `https://example.com/watch/telemetry-${pinned ? "pinned" : "success"}`;
      const inserted = await jobs.createJob({
        sourceUrl: url,
        normalizedUrl: url,
        platform: "generic",
        clientHash: "telemetry-client",
        tokenHash: randomUUID(),
      });
      const extraction = await worker.claimNextJob();
      expect(extraction).toMatchObject({ id: inserted.id, operation: "extract", attempts: 1 });
      await worker.processExtraction(extraction!);

      const ready = await jobs.getJobRow(inserted.id);
      expect(ready).toMatchObject({ status: "ready", workerId: null });
      expect(ready?.media).not.toBeNull();
      const healthEventErrors = () =>
        consoleError.mock.calls.filter((call) => String(call[0]).includes("failed to record health event"));
      expect(healthEventErrors()).toHaveLength(1);

      const media = ready!.media as MediaPayload;
      const format = media.formats[0];
      expect(format.id).toBe(pinned ? "img-og-0" : "f720");
      expect(format).toBeDefined();
      await jobs.requestDownload(ready!, format);
      const download = await worker.claimNextJob();
      expect(download).toMatchObject({ id: inserted.id, operation: "download", attempts: 1 });
      await worker.processDownload(download!);

      const completed = await jobs.getJobRow(inserted.id);
      expect(completed).toMatchObject({
        status: "completed",
        workerId: null,
        fileSize: pinned ? 43 : 69_632,
        mimeType: pinned ? "image/gif" : "video/mp4",
      });
      expect(completed?.storedPath).toBeTruthy();
      expect(fs.statSync(completed!.storedPath!).size).toBe(pinned ? 43 : 69_632);
      expect(fs.existsSync(path.join(path.dirname(completed!.storedPath!), "direct-option.json"))).toBe(false);
      expect(healthEventErrors()).toHaveLength(2);
      expect(await database.db.select().from(schema.platformHealthEvents)).toHaveLength(0);
    } finally {
      consoleError.mockRestore();
      if (database) await database.closeDatabase();
      for (const key of ENV_KEYS) {
        const previous = previousEnv.get(key);
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }, 15_000);
});
