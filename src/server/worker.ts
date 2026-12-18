import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";

import { closeDatabase, db, isDatabaseConfigured } from "@/db";
import { mediaJobs } from "@/db/schema";

import { config } from "./config";
import { downloadMedia, extractMedia, killAllChildren, type ProgressEvent } from "./engine";
import { AppError, ErrorCode } from "./errors";
import {
  getJobRow,
  jobDir,
  recordHealthEvent,
  removeJobFiles,
  updateJob,
  type HealthOperation,
  type FormatOption,
  type JobStatus,
  type MediaPayload,
  type ProgressSnapshot,
} from "./jobs";

const WORKER_ID = `local-${process.pid}-${randomUUID().slice(0, 8)}`;

/**
 * Jobs currently being processed by this worker process.
 *
 * Tracked so a graceful shutdown (Cloud Run / Docker send SIGTERM) can stop
 * claiming, abort the engine subprocesses and put the jobs straight back on the
 * queue instead of leaving them stuck until the stale-job window elapses.
 */
const inFlight = new Map<string, { controller: AbortController; operation: "extract" | "download" }>();
let shuttingDown = false;

type ClaimedJob = {
  id: string;
  status: JobStatus;
  normalizedUrl: string;
  platform: string;
  attempts: number;
  createdAt: Date | string;
  startedAt: Date | string | null;
};

const toMillis = (value: Date | string | null): number | null => {
  if (!value) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Claim the oldest runnable job atomically (queued extraction or requested download). */
async function claimNextJob(): Promise<ClaimedJob | null> {
  const result = await db.execute<ClaimedJob>(sql`
    UPDATE media_jobs AS j
    SET status = CASE WHEN j.status = 'queued' THEN 'extracting' ELSE 'downloading' END,
        stage = CASE WHEN j.status = 'queued' THEN 'Reading page metadata' ELSE 'Preparing download' END,
        worker_id = ${WORKER_ID},
        started_at = COALESCE(j.started_at, now()),
        attempts = j.attempts + 1,
        updated_at = now()
    WHERE j.id = (
      SELECT id FROM media_jobs
      WHERE (status = 'queued' OR status = 'downloading')
        AND worker_id IS NULL
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING j.id,
              j.status AS "status",
              j.normalized_url AS "normalizedUrl",
              j.platform AS "platform",
              j.attempts AS "attempts",
              j.created_at AS "createdAt",
              j.started_at AS "startedAt"
  `);
  const rows = (result as unknown as { rows?: ClaimedJob[] }).rows ?? [];
  return rows[0] ?? null;
}

/**
 * Watch for cancellation while the engine runs: polls the job row, aborts the
 * subprocess when the client cancelled, and keeps the row's heartbeat fresh so
 * stale-job recovery never mistakes a running job for a crashed one.
 */
function watchCancellation(jobId: string, controller: AbortController): () => void {
  let ticks = 0;
  const timer = setInterval(() => {
    void (async () => {
      ticks += 1;
      try {
        const row = await getJobRow(jobId);
        if (!row) {
          controller.abort();
          return;
        }
        if (row.status === "cancelled" || row.status === "expired") {
          controller.abort();
          return;
        }
        if (ticks % 4 === 0) {
          await db
            .update(mediaJobs)
            .set({ updatedAt: new Date() })
            .where(and(eq(mediaJobs.id, jobId), eq(mediaJobs.workerId, WORKER_ID)));
        }
      } catch {
        /* transient DB error: keep waiting */
      }
    })();
  }, 1500);
  return () => clearInterval(timer);
}

async function recordFailure(
  job: ClaimedJob,
  error: unknown,
  requeueStatus: JobStatus,
  operation: HealthOperation,
  queueDelayMs: number | null,
): Promise<void> {
  const appError =
    error instanceof AppError
      ? error
      : new AppError(ErrorCode.INTERNAL_ERROR, { detail: String(error) });

  if (appError.code === ErrorCode.JOB_CANCELLED) {
    return; // the DELETE route already persisted the cancelled state
  }

  await recordHealthEvent({
    platform: job.platform,
    operation,
    outcome: "failure",
    errorCode: appError.code,
    queueDelayMs,
  });

  // Only transient failures are retried, and only up to maxAttempts. Permanent
  // failures (private content, login walls, unsupported media) fail immediately.
  if (appError.retryable && job.attempts < config.maxAttempts) {
    await updateJob(job.id, {
      status: requeueStatus,
      stage: "Retrying after a temporary failure",
      workerId: null,
      errorCode: null,
      errorMessage: null,
      errorDetail: null,
      progress: {
        stage: "queued",
        indeterminate: true,
        detail: "Retrying after a temporary failure",
        updatedAt: new Date().toISOString(),
      },
    });
    await sleep(2000);
    return;
  }

  await updateJob(job.id, {
    status: "failed",
    stage: null,
    workerId: null,
    errorCode: appError.code,
    errorMessage: appError.userMessage,
    errorDetail: appError.detail?.slice(0, 4000) ?? null,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    progress: null,
  });
  await removeJobFiles(job.id);
}

async function processExtraction(job: ClaimedJob): Promise<void> {
  const dir = jobDir(job.id);
  await fs.mkdir(dir, { recursive: true });
  const controller = new AbortController();
  inFlight.set(job.id, { controller, operation: "extract" });
  const stopWatch = watchCancellation(job.id, controller);
  const started = Date.now();
  const startedAt = toMillis(job.startedAt);
  const createdAt = toMillis(job.createdAt);
  const queueDelayMs = startedAt !== null && createdAt !== null ? Math.max(0, startedAt - createdAt) : null;
  try {
    const media = await extractMedia(job.normalizedUrl, {
      resultFile: path.join(dir, "extract.json"),
      signal: controller.signal,
      timeoutMs: config.extractTimeoutMs,
    });
    const fresh = await getJobRow(job.id);
    if (!fresh || fresh.status === "cancelled") {
      await removeJobFiles(job.id);
      return;
    }
    await updateJob(job.id, {
      status: "ready",
      stage: null,
      media: media as unknown as MediaPayload,
      progress: {
        stage: "ready",
        percent: 100,
        indeterminate: false,
        detail: "Metadata extracted",
        updatedAt: new Date().toISOString(),
      },
      expiresAt: new Date(Date.now() + config.jobTtlMs),
      durationMs: Date.now() - started,
      errorCode: null,
      errorMessage: null,
      errorDetail: null,
    });
    await recordHealthEvent({
      platform: job.platform,
      operation: "extract",
      outcome: "success",
      durationMs: Date.now() - started,
      queueDelayMs,
      extractorVersion: typeof media.extractor === "string" ? media.extractor : null,
    });
  } catch (error) {
    await recordFailure(job, error, "queued", "extract", queueDelayMs);
  } finally {
    inFlight.delete(job.id);
    stopWatch();
  }
}

function sanitizeDisplayName(name: string, fallbackExt: string): string {
  const base = name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/:*?"<>|]/g, "_").trim();
  const safe = base.replace(/^\.+/, "").slice(0, 120) || `media.${fallbackExt}`;
  return safe.includes(".") ? safe : `${safe}.${fallbackExt}`;
}

async function processDownload(job: ClaimedJob): Promise<void> {
  const row = await getJobRow(job.id);
  if (!row) return;
  const dir = jobDir(job.id);
  await fs.mkdir(dir, { recursive: true });

  const startedAt = toMillis(job.startedAt);
  const createdAt = toMillis(job.createdAt);
  const queueDelayMs = startedAt !== null && createdAt !== null ? Math.max(0, startedAt - createdAt) : null;

  const selected = (row.selectedFormat ?? null) as FormatOption | null;
  if (!selected || typeof selected.id !== "string") {
    await recordFailure(
      job,
      new AppError(ErrorCode.FORMAT_UNAVAILABLE, { detail: "no selected format on job row" }),
      "downloading",
      "download",
      queueDelayMs,
    );
    return;
  }

  const controller = new AbortController();
  inFlight.set(job.id, { controller, operation: "download" });
  const stopWatch = watchCancellation(job.id, controller);
  const started = Date.now();

  let pending: ProgressSnapshot | null = null;
  let flushing = false;
  let lastWrite = 0;
  let switchedToProcessing = false;

  const flush = async (force = false) => {
    if (!pending || flushing) return;
    if (!force && Date.now() - lastWrite < 600) return;
    flushing = true;
    const snapshot = pending;
    pending = null;
    lastWrite = Date.now();
    try {
      const patch: Parameters<typeof updateJob>[1] = { progress: snapshot };
      if (snapshot.stage === "processing" && !switchedToProcessing) {
        switchedToProcessing = true;
        patch.status = "processing";
        patch.stage = "Processing media";
      }
      await updateJob(job.id, patch);
    } catch {
      /* progress is best-effort */
    } finally {
      flushing = false;
    }
  };

  const onProgress = (event: ProgressEvent) => {
    pending = {
      stage: event.stage,
      percent: typeof event.percent === "number" ? event.percent : null,
      downloadedBytes: event.downloadedBytes,
      totalBytes: event.totalBytes ?? null,
      indeterminate: event.indeterminate ?? event.percent == null,
      detail: event.detail,
      updatedAt: new Date().toISOString(),
    };
    void flush(event.stage !== "downloading");
  };

  const flushTimer = setInterval(() => void flush(), 600);

  try {
    const result = await downloadMedia({
      url: job.normalizedUrl,
      optionId: selected.id,
      itemIndex:
        typeof selected.itemIndex === "number" && Number.isInteger(selected.itemIndex)
          ? selected.itemIndex
          : null,
      jobDir: dir,
      resultFile: path.join(dir, "download.json"),
      progressFile: path.join(dir, "progress.jsonl"),
      signal: controller.signal,
      timeoutMs: config.downloadTimeoutMs,
      onProgress,
    });

    const fresh = await getJobRow(job.id);
    if (!fresh || fresh.status === "cancelled") {
      await removeJobFiles(job.id);
      return;
    }

    const resolvedStored = path.resolve(result.storedPath);
    const resolvedDir = path.resolve(dir);
    if (!resolvedStored.startsWith(resolvedDir + path.sep)) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "engine returned a path outside the job directory" });
    }

    const ext = path.extname(resolvedStored).replace(".", "").toLowerCase() || selected.container || "bin";
    await updateJob(job.id, {
      status: "completed",
      stage: null,
      storedPath: resolvedStored,
      fileName: sanitizeDisplayName(result.fileName ?? "", ext),
      fileSize: result.sizeBytes,
      mimeType: result.mimeType,
      outputInfo: result.outputInfo ?? null,
      progress: {
        stage: "completed",
        percent: 100,
        indeterminate: false,
        detail: "File ready",
        updatedAt: new Date().toISOString(),
      },
      completedAt: new Date(),
      durationMs: Date.now() - started,
      expiresAt: new Date(Date.now() + config.jobTtlMs),
      errorCode: null,
      errorMessage: null,
      errorDetail: null,
    });
    await recordHealthEvent({
      platform: job.platform,
      operation: "download",
      outcome: "success",
      durationMs: Date.now() - started,
      queueDelayMs,
    });
  } catch (error) {
    await recordFailure(job, error, "downloading", "download", queueDelayMs);
  } finally {
    inFlight.delete(job.id);
    clearInterval(flushTimer);
    stopWatch();
  }
}

class LocalWorker {
  private running = false;
  private active = 0;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private loopPromise: Promise<void> | null = null;

  start(): void {
    if (this.running || !config.workerEnabled) return;
    if (!isDatabaseConfigured()) {
      // No job store on this host (for example a frontend-only deployment):
      // idling silently is better than a loop of failed claims every poll tick.
      console.warn("[media] local worker not started: DATABASE_URL is not configured on this deployment");
      return;
    }
    this.running = true;
    this.loopPromise = this.loop();
    this.cleanupTimer = setInterval(() => {
      void runCleanup().catch((error) => console.error("[media] cleanup failed", error));
    }, config.cleanupIntervalMs);
    void runCleanup().catch(() => undefined);
    console.log(`[media] local worker ${WORKER_ID} started (concurrency=${config.workerConcurrency})`);

    installShutdownHandlers();
  }

  stop(): void {
    this.running = false;
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
  }

  private async loop(): Promise<void> {
    while (this.running && !shuttingDown) {
      if (this.active >= config.workerConcurrency) {
        await sleep(150);
        continue;
      }
      let job: ClaimedJob | null = null;
      try {
        job = await claimNextJob();
      } catch (error) {
        console.error("[media] claim failed", error);
        await sleep(3000);
        continue;
      }
      if (!job) {
        await sleep(config.pollIntervalMs);
        continue;
      }
      this.active += 1;
      const claimed = job;
      void (claimed.status === "extracting" ? processExtraction(claimed) : processDownload(claimed))
        .catch((error) => console.error("[media] job processing crashed", error))
        .finally(() => {
          this.active -= 1;
        });
    }
  }
}

/**
 * Graceful shutdown.
 *
 * Cloud Run, Kubernetes and `docker stop` send SIGTERM and then SIGKILL after a
 * short grace period. The work here must therefore be fast and must not be cut
 * short by another SIGTERM listener calling process.exit (Next.js does exactly
 * that, which is why an exit guard is installed — see below):
 *
 * 1. stop the claim loop so no new work is taken,
 * 2. abort the engine processes and kill their process groups (FFmpeg included),
 * 3. put in-flight jobs back on the queue so the next instance continues
 *    immediately instead of waiting for the stale-job sweep,
 * 4. close the database pool.
 */
async function performShutdown(reason: string): Promise<void> {
  shuttingDown = true;
  getWorker().stop();

  const jobs = [...inFlight.entries()];
  if (jobs.length > 0) {
    console.log(`[media] shutdown (${reason}): returning ${jobs.length} in-flight job(s) to the queue`);
  }

  // Fast, synchronous part first: abort + kill, so no CPU/disk work continues.
  for (const [, entry] of jobs) entry.controller.abort();
  killAllChildren();

  for (const [jobId] of jobs) {
    try {
      await db.execute(sql`
        UPDATE media_jobs
        SET status = CASE WHEN status = 'extracting' THEN 'queued'
                          WHEN status = 'processing' THEN 'downloading'
                          ELSE status END,
            stage = 'Recovering after a worker stopped',
            worker_id = NULL,
            progress = NULL,
            updated_at = now()
        WHERE id = ${jobId}
          AND worker_id = ${WORKER_ID}
          AND status IN ('extracting', 'downloading', 'processing')
      `);
    } catch (error) {
      // The stale-job recovery sweep is the safety net if this update fails.
      console.error(`[media] shutdown could not requeue job ${jobId}`, error);
    }
  }

  try {
    await closeDatabase();
  } catch {
    /* best effort */
  }
  console.log(`[media] worker ${WORKER_ID} stopped (${reason})`);
}

let shutdownPromise: Promise<void> | null = null;
let exitGuardInstalled = false;
let realExit: ((code?: number) => void) | null = null;
const SHUTDOWN_GRACE_MS = 6000;

/** Start (or join) the shutdown sequence once. */
export function shutdownWorker(reason: string): Promise<void> {
  if (!shutdownPromise) shutdownPromise = performShutdown(reason);
  return shutdownPromise;
}

/**
 * Make sure the requeue actually commits.
 *
 * Next.js registers its own SIGTERM handler that closes the HTTP server and
 * calls process.exit almost immediately; without this guard the pool would be
 * closed before the UPDATE in performShutdown reaches PostgreSQL and the job
 * would be stranded until the stale-job sweep. We therefore defer any exit that
 * happens during shutdown until the cleanup finishes (or the grace cap expires).
 */
function installShutdownHandlers(): void {
  if (exitGuardInstalled) return;
  exitGuardInstalled = true;

  const originalExit = process.exit.bind(process);
  realExit = originalExit as (code?: number) => void;

  process.exit = ((code?: number) => {
    if (!shutdownPromise && !shuttingDown) {
      originalExit(code);
      return;
    }
    const capped = Promise.race([
      shutdownWorker("process.exit"),
      sleep(SHUTDOWN_GRACE_MS),
    ]);
    void capped.finally(() => originalExit(code));
  }) as typeof process.exit;

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void shutdownWorker(signal).then(() => {
        // Normally Next exits on its own (and the guard above waits for us). If
        // nothing else terminates the process, do it after a short grace period.
        const timer = setTimeout(() => (realExit ?? originalExit)(0), 1500);
        timer.unref?.();
      });
    });
  }
}

const globalForWorker = globalThis as typeof globalThis & {
  __mediaLifterWorker?: LocalWorker;
};

export function getWorker(): LocalWorker {
  if (!globalForWorker.__mediaLifterWorker) {
    globalForWorker.__mediaLifterWorker = new LocalWorker();
  }
  return globalForWorker.__mediaLifterWorker;
}

/**
 * Cleanup:
 *  1. stale active jobs whose worker vanished → failed (crash recovery)
 *  2. jobs past their expiry in a resting state → expired
 *  3. terminal jobs → delete files, redact stored metadata
 *  4. orphan directories with no job row → delete
 */
export async function runCleanup(): Promise<{ requeued: number; failed: number; expired: number; cleaned: number; pruned: number }> {
  // 1a. Crash recovery: an active job whose worker vanished is requeued while it
  //     still has attempts left, so a lost worker does not lose the job.
  const requeuedResult = await db.execute(sql`
    UPDATE media_jobs
    SET status = CASE WHEN status = 'extracting' THEN 'queued' ELSE 'downloading' END,
        stage = 'Recovering after a worker stopped',
        worker_id = NULL,
        progress = NULL,
        updated_at = now()
    WHERE status IN ('extracting', 'downloading', 'processing')
      AND worker_id IS NOT NULL
      AND updated_at < now() - (${config.staleJobMs} * interval '1 millisecond')
      AND attempts < ${config.maxAttempts}
  `);

  // 1b. Jobs that exhausted their attempts are failed honestly.
  const failedResult = await db.execute(sql`
    UPDATE media_jobs
    SET status = 'failed',
        error_code = 'TIMEOUT',
        error_message = 'The worker processing this job stopped unexpectedly.',
        stage = NULL,
        worker_id = NULL,
        progress = NULL,
        expires_at = now() + interval '5 minutes',
        updated_at = now()
    WHERE status IN ('extracting', 'downloading', 'processing')
      AND worker_id IS NOT NULL
      AND updated_at < now() - (${config.staleJobMs} * interval '1 millisecond')
      AND attempts >= ${config.maxAttempts}
  `);

  const expiredResult = await db.execute(sql`
    UPDATE media_jobs
    SET status = 'expired', updated_at = now()
    WHERE status IN ('queued', 'ready', 'completed', 'failed', 'cancelled')
      AND expires_at IS NOT NULL
      AND expires_at < now()
  `);

  const cleanupCandidates = await db
    .select({ id: mediaJobs.id })
    .from(mediaJobs)
    .where(
      and(
        isNull(mediaJobs.cleanedAt),
        inArray(mediaJobs.status, ["expired", "failed", "cancelled"]),
      ),
    )
    .limit(200);

  const cleanedIds: string[] = [];
  for (const candidate of cleanupCandidates) {
    await removeJobFiles(candidate.id);
    cleanedIds.push(candidate.id);
  }

  if (cleanedIds.length > 0) {
    await db
      .update(mediaJobs)
      .set({
        cleanedAt: new Date(),
        updatedAt: new Date(),
        media: null,
        selectedFormat: null,
        progress: null,
        storedPath: null,
        fileName: null,
        outputInfo: null,
        sourceUrl: "(removed)",
        normalizedUrl: "(removed)",
      })
      .where(inArray(mediaJobs.id, cleanedIds));
  }

  // 5. Retention: prune cleaned terminal rows and old telemetry so the tables
  //    stay bounded on long-running deployments.
  const pruned = await db.execute(sql`
    DELETE FROM media_jobs
    WHERE cleaned_at IS NOT NULL
      AND status IN ('expired', 'failed', 'cancelled')
      AND cleaned_at < now() - (${config.rowRetentionDays} * interval '1 day')
  `);
  await db.execute(sql`
    DELETE FROM platform_health_events
    WHERE created_at < now() - (${config.healthRetentionDays} * interval '1 day')
  `);

  // Orphan directories: no row, or a terminal row that was already cleaned.
  try {
    const entries = await fs.readdir(config.storageDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(entry.name)) continue;
      const row = await getJobRow(entry.name);
      if (!row) {
        await fs.rm(path.join(config.storageDir, entry.name), { recursive: true, force: true });
        continue;
      }
      if (row.cleanedAt && ["expired", "failed", "cancelled"].includes(row.status)) {
        await fs.rm(path.join(config.storageDir, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    /* storage dir may not exist yet */
  }

  const count = (result: unknown): number => {
    const rows = (result as { rowCount?: number; rows?: unknown[] }).rowCount;
    if (typeof rows === "number") return rows;
    return (result as { rows?: unknown[] }).rows?.length ?? 0;
  };

  return {
    requeued: count(requeuedResult),
    failed: count(failedResult),
    expired: count(expiredResult),
    cleaned: cleanedIds.length,
    pruned: count(pruned),
  };
}
