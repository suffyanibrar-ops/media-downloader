import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closeDatabase, db } from "@/db";
import { mediaJobs, type MediaJobRow, type NewMediaJobRow } from "@/db/schema";
import { sha256 } from "@/server/http";
import {
  cancelJob,
  createJob,
  getAuthorizedJob,
  getJobRow,
  requestDownload,
  type FormatOption,
} from "@/server/jobs";
import { claimNextJob } from "@/server/worker";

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
    expect(cancelled.workerId).toBeNull();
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
        detail: expect.stringContaining("in-memory window: 20/20"),
      }),
    });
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
    expect(claim).toMatchObject({ id: row.id, status: "downloading", attempts: 1 });
    expect(await claimNextJob()).toBeNull();
  });
});
