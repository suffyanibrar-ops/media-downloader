import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closeDatabase, db } from "@/db";
import {
  clientRequestEvents,
  mediaJobs,
  platformHealthEvents,
  type MediaJobRow,
  type NewMediaJobRow,
} from "@/db/schema";
import { sha256 } from "@/server/http";
import {
  cancelJob,
  createJob,
  getAuthorizedJob,
  getJobRow,
  removeJobFiles,
  requestDownload,
  toJobDto,
  type FormatOption,
} from "@/server/jobs";
import { AppError, ErrorCode } from "@/server/errors";
import { claimNextJob, recordFailure, releaseInterruptedJobs, runCleanup } from "@/server/worker";

const TOKEN = "correct-test-token";
const FORMAT: FormatOption = {
  id: "f720",
  label: "720p",
  kind: "video",
  container: "mp4",
};

let tempDir = "";
let previousDatabase: string | undefined;

beforeEach(async () => {
  await closeDatabase();
  previousDatabase = process.env.SQLITE_DATABASE_PATH;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-jobs-test-"));
  process.env.SQLITE_DATABASE_PATH = path.join(tempDir, "medialift.sqlite");
});

afterEach(async () => {
  await closeDatabase();
  if (previousDatabase === undefined) delete process.env.SQLITE_DATABASE_PATH;
  else process.env.SQLITE_DATABASE_PATH = previousDatabase;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function insertJob(overrides: Partial<NewMediaJobRow> = {}): Promise<MediaJobRow> {
  const [row] = await db
    .insert(mediaJobs)
    .values({
      accessTokenHash: sha256(TOKEN),
      clientHash: "client-a",
      sourceUrl: "https://example.com/watch/video",
      normalizedUrl: "https://example.com/watch/video",
      platform: "generic",
      expiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("test insert returned no row");
  return row;
}

describe("job DTO serialization", () => {
  it("keeps direct source URLs private in storage but strips them from every DTO", async () => {
    const signedUrl = "https://media.licdn.com/image.jpg?e=1&v=beta&token=private";
    const privateOption = {
      id: "img-og-0",
      label: "Source image",
      kind: "image",
      container: "jpg",
      selector: "og-0",
      itemIndex: null,
      directSource: { source: "opengraph", url: signedUrl, title: "Private title", extIsGuess: true },
    };
    const row = await insertJob({
      status: "downloading",
      media: {
        title: "Private title",
        formats: [privateOption],
        items: [{ index: 2, kind: "image", title: "Gallery", formats: [{ ...privateOption, id: "e2-img-og-0", itemIndex: 2 }] }],
      },
      selectedFormat: privateOption,
    });

    const stored = await getJobRow(row.id);
    expect(JSON.stringify(stored?.media)).toContain(signedUrl);
    const dto = toJobDto(stored!);
    expect(JSON.stringify(dto)).not.toContain(signedUrl);
    expect(dto.media?.formats[0]).not.toHaveProperty("directSource");
    expect(dto.media?.items[0].formats[0]).not.toHaveProperty("directSource");
    expect(dto.selectedFormat).not.toHaveProperty("directSource");
  });

  it("reads outputInfo from a legacy raw JSON-text SQLite row", async () => {
    const row = await insertJob({
      status: "completed",
      storedPath: "/tmp/legacy-media.mp4",
      fileName: "legacy-media.mp4",
      fileSize: 1024,
      mimeType: "video/mp4",
    });
    const legacyInfo = { verified: true, sizeBytes: 1024, bitrate: 0 };
    await db.run(sql`UPDATE media_jobs SET output_info = ${JSON.stringify(legacyInfo)} WHERE id = ${row.id}`);

    const fresh = await getJobRow(row.id);
    expect(fresh?.outputInfo).toEqual(legacyInfo);
    expect(toJobDto(fresh!).file).toMatchObject({
      name: "legacy-media.mp4",
      sizeBytes: 1024,
      mimeType: "video/mp4",
      info: legacyInfo,
    });
  });
});

describe("job authorization and state transitions", () => {
  it("requires the per-job token and rejects malformed ids", async () => {
    const row = await insertJob({ status: "ready" });
    await expect(getAuthorizedJob(row.id, TOKEN)).resolves.toMatchObject({ id: row.id });
    await expect(getAuthorizedJob(row.id, "wrong")).rejects.toMatchObject({ code: "JOB_UNAUTHORIZED" });
    await expect(getAuthorizedJob("not-a-uuid", TOKEN)).rejects.toMatchObject({ code: "JOB_NOT_FOUND" });
  });

  it("does not revive an expired ready job but allows a heartbeating active job", async () => {
    const expired = await insertJob({ status: "ready", expiresAt: new Date(Date.now() - 1_000) });
    await expect(getAuthorizedJob(expired.id, TOKEN)).rejects.toMatchObject({ code: "JOB_EXPIRED" });
    await expect(requestDownload(expired, FORMAT)).rejects.toMatchObject({ code: "JOB_EXPIRED" });
    expect((await getJobRow(expired.id))?.status).toBe("ready");

    const running = await insertJob({
      status: "downloading",
      workerId: "worker-a",
      expiresAt: new Date(Date.now() - 1_000),
    });
    await expect(getAuthorizedJob(running.id, TOKEN)).resolves.toMatchObject({ id: running.id });
  });

  it("allows only one download transition from the same ready row", async () => {
    const row = await insertJob({ status: "ready", media: { formats: [FORMAT], items: [] } });
    const results = await Promise.allSettled([requestDownload(row, FORMAT), requestDownload(row, FORMAT)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const fresh = await getJobRow(row.id);
    expect(fresh?.status).toBe("downloading");
    expect(fresh?.selectedFormat).toMatchObject({ id: "f720" });
  });

  it("never lets a stale cancellation overwrite a completed job", async () => {
    const stale = await insertJob({ status: "extracting", workerId: "worker-a" });
    await db.update(mediaJobs).set({ status: "completed", workerId: null }).where(eq(mediaJobs.id, stale.id));
    await expect(cancelJob(stale)).rejects.toMatchObject({ code: "JOB_STATE_CONFLICT" });
    expect((await getJobRow(stale.id))?.status).toBe("completed");
  });

  it("cancels active work atomically and is idempotent", async () => {
    const row = await insertJob({ status: "extracting", workerId: "worker-a" });
    const cancelled = await cancelJob(row);
    expect(cancelled.status).toBe("cancelled");
    // Ownership is retained until the worker acknowledges cancellation so
    // scheduled cleanup cannot delete files under the exiting engine.
    expect(cancelled.workerId).toBe("worker-a");
    expect((await cancelJob(cancelled)).status).toBe("cancelled");
  });
});

describe("atomic extraction admission", () => {
  function admission(clientHash: string, normalizedUrl: string) {
    return createJob({
      sourceUrl: normalizedUrl,
      normalizedUrl,
      platform: "generic",
      clientHash,
      tokenHash: randomUUID(),
    });
  }

  it("admits only one of many concurrent requests for the same client and URL", async () => {
    const clientHash = randomUUID();
    const url = "https://example.com/watch/concurrent";
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => admission(clientHash, url)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(11);
    expect(rejected.every((result) =>
      result.status === "rejected" &&
      result.reason instanceof Error &&
      "code" in result.reason &&
      result.reason.code === "RATE_LIMITED"
    )).toBe(true);
    expect(await db.select().from(mediaJobs)).toHaveLength(1);
  });

  it("enforces the per-client active-job ceiling during admission", async () => {
    const clientHash = randomUUID();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        admission(clientHash, `https://example.com/watch/${index}`),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(3);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(3);
    expect(await db.select().from(mediaJobs)).toHaveLength(3);
  });

  it("counts rejected admission attempts toward the fail-closed request window", async () => {
    const clientHash = randomUUID();
    const results = await Promise.allSettled(
      Array.from({ length: 21 }, (_, index) =>
        admission(clientHash, `https://example.com/watch/window-${index}`),
      ),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(3);
    expect(results[20]).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({
        code: "RATE_LIMITED",
        detail: expect.stringContaining("durable window: 20/20"),
      }),
    });
  });
});

describe("durable admission regressions", () => {
  function admission(clientHash: string, normalizedUrl: string) {
    return createJob({
      sourceUrl: normalizedUrl,
      normalizedUrl,
      platform: "generic",
      clientHash,
      tokenHash: randomUUID(),
    });
  }

  it("treats a ready job as a duplicate and records the rejected attempt", async () => {
    const clientHash = randomUUID();
    const url = "https://example.com/watch/ready-duplicate";
    await insertJob({ status: "ready", clientHash, normalizedUrl: url, sourceUrl: url });

    await expect(admission(clientHash, url)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await db.select().from(mediaJobs)).toHaveLength(1);
    expect(await db.select().from(clientRequestEvents)).toHaveLength(1);
  });

  it("counts ready jobs toward the per-client active ceiling", async () => {
    const clientHash = randomUUID();
    for (let index = 0; index < 3; index += 1) {
      await insertJob({
        status: "ready",
        clientHash,
        normalizedUrl: `https://example.com/watch/ready-${index}`,
      });
    }
    await expect(admission(clientHash, "https://example.com/watch/over-ready-limit")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      detail: "active jobs for client: 3",
    });
  });

  it("preserves rejected request-window events across a database reopen", async () => {
    const clientHash = randomUUID();
    for (let index = 0; index < 21; index += 1) {
      await admission(clientHash, `https://example.com/watch/durable-${index}`).catch(() => undefined);
    }
    expect(await db.select().from(clientRequestEvents)).toHaveLength(21);

    await closeDatabase();
    await expect(admission(clientHash, "https://example.com/watch/after-reopen")).rejects.toMatchObject({
      code: "RATE_LIMITED",
      detail: "durable window: 21/20",
    });
    expect(await db.select().from(clientRequestEvents)).toHaveLength(22);
  });
});

describe("atomic worker claims", () => {
  it("claims each runnable job once, oldest first, and skips expired rows", async () => {
    const now = Date.now();
    const older = await insertJob({ status: "queued", createdAt: new Date(now - 2_000) });
    const newer = await insertJob({ status: "queued", createdAt: new Date(now - 1_000) });
    const expired = await insertJob({ status: "queued", expiresAt: new Date(now - 1_000) });

    const claims = await Promise.all(Array.from({ length: 8 }, () => claimNextJob()));
    const claimed = claims.filter((claim) => claim !== null);
    expect(claimed).toHaveLength(2);
    expect(claimed[0].id).toBe(older.id);
    expect(claimed[1].id).toBe(newer.id);
    expect(new Set(claimed.map((claim) => claim.id)).size).toBe(2);
    expect(claimed.every((claim) => claim.attempts === 1 && claim.status === "extracting")).toBe(true);
    expect((await getJobRow(expired.id))?.status).toBe("queued");
    expect((await getJobRow(expired.id))?.attempts).toBe(0);
  });

  it("claims a requested download without changing its operation", async () => {
    const row = await insertJob({ status: "downloading", selectedFormat: FORMAT });
    const claim = await claimNextJob();
    expect(claim).toMatchObject({ id: row.id, status: "downloading", operation: "download", attempts: 1 });
    expect(await claimNextJob()).toBeNull();
  });

  it("does not claim a job before its durable retry gate", async () => {
    const row = await insertJob({
      status: "queued",
      nextAttemptAt: new Date(Date.now() + 60_000),
    });
    expect(await claimNextJob()).toBeNull();

    await db.update(mediaJobs).set({ nextAttemptAt: new Date(Date.now() - 1) }).where(eq(mediaJobs.id, row.id));
    expect(await claimNextJob()).toMatchObject({ id: row.id, operation: "extract", attempts: 1 });
  });

  it("gives downloads an independent attempt budget and identity", async () => {
    const row = await insertJob({
      status: "ready",
      attempts: 2,
      downloadAttempts: 0,
      media: { formats: [FORMAT], items: [] },
    });
    const requested = await requestDownload(row, FORMAT);
    expect(requested.downloadAttempts).toBe(0);

    const claim = await claimNextJob();
    expect(claim).toMatchObject({ id: row.id, operation: "download", attempts: 1 });
    const fresh = await getJobRow(row.id);
    expect(fresh?.attempts).toBe(2);
    expect(fresh?.downloadAttempts).toBe(1);
  });

  it("recovers only stale owned work and respects each phase's attempt ceiling", async () => {
    const staleDate = new Date(Date.now() - 60 * 60 * 1000);
    const staleExtract = await insertJob({
      status: "extracting",
      workerId: "crashed-worker",
      attempts: 1,
      updatedAt: staleDate,
    });
    const staleDownload = await insertJob({
      status: "processing",
      workerId: "crashed-worker",
      downloadAttempts: 1,
      updatedAt: staleDate,
    });
    const exhaustedExtract = await insertJob({
      status: "extracting",
      workerId: "crashed-worker",
      attempts: 2,
      updatedAt: staleDate,
    });
    const exhaustedDownload = await insertJob({
      status: "downloading",
      workerId: "crashed-worker",
      downloadAttempts: 2,
      updatedAt: staleDate,
    });
    const fresh = await insertJob({ status: "extracting", workerId: "live-worker", attempts: 1 });

    await expect(runCleanup()).resolves.toMatchObject({ requeued: 2, failed: 2 });
    expect(await getJobRow(staleExtract.id)).toMatchObject({
      status: "queued",
      workerId: null,
      attempts: 1,
      nextAttemptAt: null,
    });
    expect(await getJobRow(staleDownload.id)).toMatchObject({
      status: "downloading",
      workerId: null,
      downloadAttempts: 1,
      nextAttemptAt: null,
    });
    expect(await getJobRow(exhaustedExtract.id)).toMatchObject({
      status: "failed",
      workerId: null,
      errorCode: "TIMEOUT",
    });
    expect(await getJobRow(exhaustedDownload.id)).toMatchObject({
      status: "failed",
      workerId: null,
      errorCode: "TIMEOUT",
    });
    expect(await getJobRow(fresh.id)).toMatchObject({ status: "extracting", workerId: "live-worker" });
  });

  it("requeues interrupted extraction immediately without exceeding its budget", async () => {
    const inserted = await insertJob({ status: "queued" });
    const claimed = await claimNextJob();
    expect(claimed).toMatchObject({ operation: "extract", attempts: 1 });

    await expect(releaseInterruptedJobs([{ id: inserted.id, operation: "extract" }])).resolves.toEqual({
      requeued: 1,
      failed: 0,
    });
    expect(await getJobRow(inserted.id)).toMatchObject({ status: "queued", workerId: null, attempts: 1 });
    expect(await claimNextJob()).toMatchObject({ id: inserted.id, operation: "extract", attempts: 2 });

    await expect(releaseInterruptedJobs([{ id: inserted.id, operation: "extract" }])).resolves.toEqual({
      requeued: 0,
      failed: 1,
    });
    expect(await getJobRow(inserted.id)).toMatchObject({
      status: "failed",
      workerId: null,
      errorCode: ErrorCode.SERVICE_UNAVAILABLE,
      attempts: 2,
    });
  });

  it("uses the independent download budget during shutdown recovery", async () => {
    const inserted = await insertJob({
      status: "ready",
      attempts: 2,
      downloadAttempts: 0,
      media: { formats: [FORMAT], items: [] },
    });
    await requestDownload(inserted, FORMAT);
    expect(await claimNextJob()).toMatchObject({ operation: "download", attempts: 1 });
    await db.update(mediaJobs).set({ status: "processing" }).where(eq(mediaJobs.id, inserted.id));

    await expect(releaseInterruptedJobs([{ id: inserted.id, operation: "download" }])).resolves.toEqual({
      requeued: 1,
      failed: 0,
    });
    expect(await getJobRow(inserted.id)).toMatchObject({
      status: "downloading",
      workerId: null,
      attempts: 2,
      downloadAttempts: 1,
    });
  });

  it("does not let shutdown recovery overwrite cancellation or a new owner", async () => {
    const cancelled = await insertJob({ status: "queued" });
    expect(await claimNextJob()).toMatchObject({ id: cancelled.id, operation: "extract" });
    await cancelJob((await getJobRow(cancelled.id))!);
    await expect(releaseInterruptedJobs([{ id: cancelled.id, operation: "extract" }])).resolves.toEqual({
      requeued: 0,
      failed: 0,
    });
    expect(await getJobRow(cancelled.id)).toMatchObject({
      status: "cancelled",
      workerId: expect.stringMatching(/^local-/),
    });

    const recovered = await insertJob({ status: "queued" });
    expect(await claimNextJob()).toMatchObject({ id: recovered.id, operation: "extract" });
    await db
      .update(mediaJobs)
      .set({ workerId: "replacement-worker", status: "extracting" })
      .where(eq(mediaJobs.id, recovered.id));
    await expect(releaseInterruptedJobs([{ id: recovered.id, operation: "extract" }])).resolves.toEqual({
      requeued: 0,
      failed: 0,
    });
    expect(await getJobRow(recovered.id)).toMatchObject({
      status: "extracting",
      workerId: "replacement-worker",
    });
  });

  it("redacts later-mutated diagnostics before SQLite persistence", async () => {
    const inserted = await insertJob({ status: "queued" });
    const claimed = await claimNextJob();
    const error = new AppError(ErrorCode.EXTRACTOR_FAILURE);
    Object.assign(error, {
      detail: "GET https://cdn.example/signed?sig=do-not-retain\nAuthorization: Bearer do-not-retain",
    });
    await recordFailure(claimed!, error, "queued", "extract", null);

    const stored = await getJobRow(inserted.id);
    expect(stored?.errorDetail).toContain("<redacted-url>");
    expect(stored?.errorDetail).toContain("Authorization:");
    expect(stored?.errorDetail).not.toContain("do-not-retain");
    expect(stored?.errorDetail).not.toContain("cdn.example");
    await removeJobFiles(inserted.id);
  });

  it("persists backoff, records duration, and dead-letters the final failure", async () => {
    const inserted = await insertJob({ status: "queued" });
    const first = await claimNextJob();
    expect(first).not.toBeNull();
    await recordFailure(
      first!,
      new AppError(ErrorCode.TIMEOUT, { retryable: true }),
      "queued",
      "extract",
      null,
      123,
    );

    const retrying = await getJobRow(inserted.id);
    expect(retrying).toMatchObject({ status: "queued", workerId: null, attempts: 1 });
    expect(retrying?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now() + 1_000);
    expect(await claimNextJob()).toBeNull();
    const events = await db.select().from(platformHealthEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: "failure", durationMs: 123, errorCode: "TIMEOUT" });

    await db.update(mediaJobs).set({ nextAttemptAt: new Date(Date.now() - 1) }).where(eq(mediaJobs.id, inserted.id));
    const second = await claimNextJob();
    expect(second).toMatchObject({ operation: "extract", attempts: 2 });
    await recordFailure(
      second!,
      new AppError(ErrorCode.TIMEOUT, { retryable: true }),
      "queued",
      "extract",
      null,
      456,
    );
    expect(await getJobRow(inserted.id)).toMatchObject({
      status: "failed",
      workerId: null,
      nextAttemptAt: null,
      errorCode: "TIMEOUT",
      durationMs: 456,
    });
    expect(await db.select().from(platformHealthEvents)).toHaveLength(2);
    await removeJobFiles(inserted.id);
  });
});
