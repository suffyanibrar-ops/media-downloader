import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import type { MediaJobRow, NewMediaJobRow } from "@/db/schema";

const TOKEN = "cleanup-route-token";
const ENV_KEYS = [
  "SQLITE_DATABASE_PATH",
  "MEDIA_STORAGE_DIR",
  "MEDIA_RUNTIME_DIR",
  "MEDIA_SERVICES_DIR",
  "MEDIA_PYDEPS_DIR",
  "MEDIA_PYTHON_BIN",
  "MEDIA_WORKER_DISABLED",
] as const;
const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

let tempDir = "";
let database: typeof import("@/db");
let schema: typeof import("@/db/schema");
let jobs: typeof import("@/server/jobs");
let worker: typeof import("@/server/worker");
let errors: typeof import("@/server/errors");
let route: typeof import("@/app/api/v1/jobs/[jobId]/route");

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-cleanup-route-"));
  process.env.SQLITE_DATABASE_PATH = path.join(tempDir, "medialift.sqlite");
  process.env.MEDIA_STORAGE_DIR = path.join(tempDir, "jobs");
  process.env.MEDIA_RUNTIME_DIR = path.join(tempDir, "runtime");
  process.env.MEDIA_SERVICES_DIR = path.resolve("tests/fixtures/e2e-stub");
  process.env.MEDIA_PYDEPS_DIR = path.resolve("tests/fixtures/e2e-stub");
  const localPython = path.resolve(".venv/bin/python");
  process.env.MEDIA_PYTHON_BIN = fs.existsSync(localPython) ? localPython : "python3";
  process.env.MEDIA_WORKER_DISABLED = "1";
  vi.resetModules();
  database = await import("@/db");
  schema = await import("@/db/schema");
  jobs = await import("@/server/jobs");
  worker = await import("@/server/worker");
  errors = await import("@/server/errors");
  route = await import("@/app/api/v1/jobs/[jobId]/route");
  database.initializeDatabase();
});

afterEach(async () => {
  await database.closeDatabase();
  for (const key of ENV_KEYS) {
    const previous = originalEnv.get(key);
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
  vi.resetModules();
});

async function insertJob(overrides: Partial<NewMediaJobRow> = {}) {
  const [row] = await database.db
    .insert(schema.mediaJobs)
    .values({
      accessTokenHash: createHash("sha256").update(TOKEN).digest("hex"),
      clientHash: "cleanup-client",
      sourceUrl: "https://example.com/private-source",
      normalizedUrl: "https://example.com/private-normalized",
      platform: "generic",
      expiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("test insert returned no row");
  return row;
}

async function attachResidualFile(jobId: string) {
  const root = jobs.jobDir(jobId);
  const attempt = path.join(root, "download-1");
  fs.mkdirSync(attempt, { recursive: true });
  const stored = path.join(attempt, "private.mp4");
  fs.writeFileSync(stored, "temporary media bytes");
  await database.db
    .update(schema.mediaJobs)
    .set({ storedPath: stored })
    .where(eq(schema.mediaJobs.id, jobId));
  return { root, stored };
}

async function insertResidualJob(status: string, overrides: Partial<NewMediaJobRow> = {}) {
  const row = await insertJob({
    status,
    media: { title: "private metadata", formats: [], items: [] },
    selectedFormat: { id: "private-format", kind: "video", container: "mp4", label: "private" },
    progress: { stage: "downloading", percent: 50, updatedAt: new Date().toISOString() },
    errorCode: "EXTRACTOR_FAILURE",
    errorMessage: "Brief sanitized failure",
    errorDetail: "detailed diagnostic that must be redacted",
    fileName: "private.mp4",
    fileSize: 21,
    mimeType: "video/mp4",
    outputInfo: { verified: true, sizeBytes: 21 },
    ...overrides,
  });
  const files = await attachResidualFile(row.id);
  return { row: (await jobs.getJobRow(row.id))!, ...files };
}

async function deleteJob(jobId: string): Promise<Response> {
  return route.DELETE(
    new Request(`http://local.test/api/v1/jobs/${jobId}`, {
      method: "DELETE",
      headers: { "X-Job-Token": TOKEN },
    }),
    { params: Promise.resolve({ jobId }) },
  );
}

function expectRedacted(row: MediaJobRow | null) {
  expect(row).toMatchObject({
    media: null,
    selectedFormat: null,
    progress: null,
    errorDetail: null,
    fileName: null,
    storedPath: null,
    fileSize: null,
    mimeType: null,
    outputInfo: null,
    sourceUrl: "(removed)",
    normalizedUrl: "(removed)",
    workerId: null,
  });
  expect(row?.cleanedAt).not.toBeNull();
}

describe("DELETE and scheduled terminal cleanup", () => {
  it("redacts a ready job immediately and remains idempotent", async () => {
    const { row, root } = await insertResidualJob("ready");

    expect((await deleteJob(row.id)).status).toBe(200);
    expectRedacted(await jobs.getJobRow(row.id));
    expect(fs.existsSync(root)).toBe(false);

    expect((await deleteJob(row.id)).status).toBe(200);
    expectRedacted(await jobs.getJobRow(row.id));
  });

  it("allows explicit failed-job cleanup without erasing the brief error summary", async () => {
    const { row, root } = await insertResidualJob("failed");

    expect((await deleteJob(row.id)).status).toBe(200);
    const fresh = await jobs.getJobRow(row.id);
    expectRedacted(fresh);
    expect(fresh).toMatchObject({ status: "failed", errorCode: "EXTRACTOR_FAILURE", errorMessage: "Brief sanitized failure" });
    expect(fs.existsSync(root)).toBe(false);
  });

  it("fences active-worker files until cancellation is acknowledged", async () => {
    const inserted = await insertJob({
      status: "queued",
      media: { title: "active metadata", formats: [], items: [] },
      errorDetail: "active diagnostic",
    });
    const claimed = await worker.claimNextJob();
    expect(claimed).toMatchObject({ id: inserted.id, operation: "extract" });
    const { root } = await attachResidualFile(inserted.id);

    expect((await deleteJob(inserted.id)).status).toBe(200);
    expect((await jobs.getJobRow(inserted.id))?.workerId).not.toBeNull();
    await worker.runCleanup();
    expect(fs.existsSync(root)).toBe(true);

    await worker.recordFailure(
      claimed!,
      new errors.AppError(errors.ErrorCode.JOB_CANCELLED),
      "queued",
      "extract",
      null,
    );
    expectRedacted(await jobs.getJobRow(inserted.id));
    expect(fs.existsSync(root)).toBe(false);
  });

  it("releases the owner when cancellation wins before an extraction result commits", async () => {
    const { row, root } = await insertResidualJob("queued");
    const claimed = await worker.claimNextJob();
    expect(claimed).toMatchObject({ id: row.id, operation: "extract" });

    expect((await deleteJob(row.id)).status).toBe(200);
    expect((await jobs.getJobRow(row.id))?.workerId).not.toBeNull();
    await worker.processExtraction(claimed!);

    expectRedacted(await jobs.getJobRow(row.id));
    expect(fs.existsSync(root)).toBe(false);
  });

  it("releases the owner when cancellation precedes the download row check", async () => {
    const { row, root } = await insertResidualJob("ready");
    const requested = await jobs.requestDownload(row, {
      id: "private-format", kind: "video", container: "mp4", label: "private",
    });
    const claimed = await worker.claimNextJob();
    expect(claimed).toMatchObject({ id: row.id, operation: "download" });

    expect((await deleteJob(requested.id)).status).toBe(200);
    expect((await jobs.getJobRow(row.id))?.workerId).not.toBeNull();
    await worker.processDownload(claimed!);

    expectRedacted(await jobs.getJobRow(row.id));
    expect(fs.existsSync(root)).toBe(false);
  });

  it("repairs legacy rows already marked cleaned but still holding residuals", async () => {
    const { row, root } = await insertResidualJob("cancelled", { cleanedAt: new Date() });

    await expect(worker.runCleanup()).resolves.toMatchObject({ cleaned: 1 });

    expectRedacted(await jobs.getJobRow(row.id));
    expect(fs.existsSync(root)).toBe(false);
    await expect(worker.runCleanup()).resolves.toMatchObject({ cleaned: 0 });
  });

  it("repairs a legacy cleaned row whose only residual is its retry gate", async () => {
    const row = await insertJob({
      status: "cancelled",
      cleanedAt: new Date(),
      nextAttemptAt: new Date(Date.now() + 60_000),
      sourceUrl: "(removed)",
      normalizedUrl: "(removed)",
    });

    await expect(worker.runCleanup()).resolves.toMatchObject({ cleaned: 1 });

    expect((await jobs.getJobRow(row.id))?.nextAttemptAt).toBeNull();
    await expect(worker.runCleanup()).resolves.toMatchObject({ cleaned: 0 });
  });

  it("recovers a stale cancellation owner without weakening the fresh-worker fence", async () => {
    const { row, root } = await insertResidualJob("cancelled", {
      workerId: "crashed-worker",
      updatedAt: new Date(Date.now() - 60 * 60 * 1000),
    });

    await expect(worker.runCleanup()).resolves.toMatchObject({ cleaned: 1 });

    expectRedacted(await jobs.getJobRow(row.id));
    expect(fs.existsSync(root)).toBe(false);
  });

  it("does not delete completed files before expiry and fully cleans them afterwards", async () => {
    const { row, root } = await insertResidualJob("completed");

    await worker.runCleanup();
    expect((await jobs.getJobRow(row.id))?.status).toBe("completed");
    expect(fs.existsSync(root)).toBe(true);

    await database.db
      .update(schema.mediaJobs)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(schema.mediaJobs.id, row.id));
    await expect(worker.runCleanup()).resolves.toMatchObject({ expired: 1, cleaned: 1 });
    expectRedacted(await jobs.getJobRow(row.id));
    expect((await jobs.getJobRow(row.id))?.status).toBe("expired");
    expect(fs.existsSync(root)).toBe(false);
  });
});
