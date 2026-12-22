import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { closeDatabase, db, initializeDatabase } from "@/db";
import { clientRequestEvents, mediaJobs, platformHealthEvents } from "@/db/schema";

import { config } from "./config";
import { sanitizeDiagnostic } from "./diagnostics";
import { downloadMedia, engineCapabilities, extractMedia, killAllChildren, type ProgressEvent } from "./engine";
import { AppError, ErrorCode } from "./errors";
import { assertDownloadConsistency } from "./media-validation";
import { ownerCopyAuthorities } from "./owner-copy";
import { retryDelayMs } from "./retry";
import {
  cleanupTerminalJob,
  getJobRow,
  isJobId,
  jobDir,
  recordHealthEvent,
  updateJob,
  type HealthOperation,
  type PrivateFormatOption,
  type JobStatus,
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

export type ClaimedJob = {
  id: string;
  status: JobStatus;
  normalizedUrl: string;
  platform: string;
  operation: "extract" | "download";
  /** Attempt number within this operation, not a shared cross-phase budget. */
  attempts: number;
  createdAt: Date | string;
  startedAt: Date | string | null;
};

type JobPatch = Parameters<typeof updateJob>[1];
const EXTRACTION_STATES: JobStatus[] = ["extracting"];
const DOWNLOAD_STATES: JobStatus[] = ["downloading", "processing"];

/** Every phase/attempt gets isolated files, so fenced cleanup cannot touch another phase. */
function attemptDir(job: Pick<ClaimedJob, "id" | "attempts" | "operation">): string {
  return path.join(jobDir(job.id), `${job.operation}-${Math.max(1, job.attempts)}`);
}

async function removeAttemptFiles(job: Pick<ClaimedJob, "id" | "attempts" | "operation">): Promise<void> {
  await fs.rm(attemptDir(job), { recursive: true, force: true });
  // Remove only an empty parent; never race a new attempt by deleting its files.
  await fs.rmdir(jobDir(job.id)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
  });
}

/**
 * Fence worker writes by ownership *and* expected state. A cancelled job or a
 * job recovered by another worker can therefore never be overwritten by this
 * process, even if its engine subprocess finishes at the same time.
 */
async function updateOwnedJob(jobId: string, patch: JobPatch, states: JobStatus[]) {
  const [row] = await db
    .update(mediaJobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(
      and(
        eq(mediaJobs.id, jobId),
        eq(mediaJobs.workerId, WORKER_ID),
        inArray(mediaJobs.status, states),
      ),
    )
    .returning();
  return row ?? null;
}

/** Release a cancelled attempt only after its engine path has exited. */
async function releaseCancelledOwner(jobId: string): Promise<void> {
  const [released] = await db
    .update(mediaJobs)
    .set({ workerId: null, stage: null, progress: null, updatedAt: new Date() })
    .where(
      and(
        eq(mediaJobs.id, jobId),
        eq(mediaJobs.workerId, WORKER_ID),
        eq(mediaJobs.status, "cancelled"),
      ),
    )
    .returning({ id: mediaJobs.id });
  if (released) await cleanupTerminalJob(jobId);
}

const toMillis = (value: Date | string | null): number | null => {
  if (!value) return null;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function logDiagnostic(error: unknown): string {
  const value = error instanceof Error ? error.stack || error.message : String(error);
  return sanitizeDiagnostic(value);
}

/**
 * Claim the oldest runnable job atomically (queued extraction or requested download).
 *
 * PostgreSQL used a single `UPDATE ... WHERE id = (SELECT ... FOR UPDATE SKIP
 * LOCKED) RETURNING ...`. SQLite has neither FOR UPDATE nor SKIP LOCKED, so the
 * claim is a synchronous IMMEDIATE transaction (drizzle better-sqlite3) with a
 * guard-checked conditional UPDATE:
 *
 *  1. BEGIN IMMEDIATE takes the database's single writer lock up front, so no
 *     other write (another claim, an API-route state change) can interleave
 *     between the candidate selection and the state transition.
 *  2. The UPDATE itself re-checks every claim guard (status, worker_id IS NULL,
 *     expiry) in its WHERE clause, so even a concurrent writer can never
 *     double-claim a job — the loser updates zero rows.
 *  3. The transaction callback is fully synchronous, which means the event loop
 *     cannot interleave another DB write mid-claim on this connection.
 *
 * Because better-sqlite3 runs against the same process (and the same database
 * file) as the API routes, jobs are never silently lost: an unclaimed job stays
 * `queued`/`downloading` with `worker_id = NULL` and remains visible to the
 * stale-job recovery sweep in runCleanup().
 */
/** Exported for tests: the atomic claim is the heart of the queue. */
export async function claimNextJob(): Promise<ClaimedJob | null> {
  const now = new Date();
  const claim = db.transaction(
    (tx) => {
      const candidates = tx
        .select({
          id: mediaJobs.id,
          status: mediaJobs.status,
          normalizedUrl: mediaJobs.normalizedUrl,
          platform: mediaJobs.platform,
          attempts: mediaJobs.attempts,
          downloadAttempts: mediaJobs.downloadAttempts,
          createdAt: mediaJobs.createdAt,
          startedAt: mediaJobs.startedAt,
        })
        .from(mediaJobs)
        .where(
          and(
            inArray(mediaJobs.status, ["queued", "downloading"]),
            isNull(mediaJobs.workerId),
            // Durable backoff: delayed rows stay queued but are not runnable.
            sql`(${mediaJobs.nextAttemptAt} is null or ${mediaJobs.nextAttemptAt} <= ${now.getTime()})`,
            // Expiry guard: expired-but-not-yet-swept rows are never claimed.
            sql`(${mediaJobs.expiresAt} is null or ${mediaJobs.expiresAt} > ${now.getTime()})`,
          ),
        )
        .orderBy(asc(mediaJobs.createdAt))
        .limit(1)
        .all();

      const candidate = candidates[0];
      if (!candidate) return null;

      const extracting = candidate.status === "queued";
      const updated = tx
        .update(mediaJobs)
        .set({
          status: extracting ? "extracting" : "downloading",
          stage: extracting ? "Reading page metadata" : "Preparing download",
          workerId: WORKER_ID,
          startedAt: candidate.startedAt ?? now,
          ...(extracting
            ? { attempts: sql`${mediaJobs.attempts} + 1` }
            : { downloadAttempts: sql`${mediaJobs.downloadAttempts} + 1` }),
          nextAttemptAt: null,
          updatedAt: now,
        })
        // Re-check all guards so the transition stays atomic even if another
        // writer touched the row after the SELECT above.
        .where(
          and(
            eq(mediaJobs.id, candidate.id),
            inArray(mediaJobs.status, ["queued", "downloading"]),
            isNull(mediaJobs.workerId),
            sql`(${mediaJobs.nextAttemptAt} is null or ${mediaJobs.nextAttemptAt} <= ${now.getTime()})`,
            sql`(${mediaJobs.expiresAt} is null or ${mediaJobs.expiresAt} > ${now.getTime()})`,
          ),
        )
        .returning({
          id: mediaJobs.id,
          status: mediaJobs.status,
          normalizedUrl: mediaJobs.normalizedUrl,
          platform: mediaJobs.platform,
          attempts: mediaJobs.attempts,
          downloadAttempts: mediaJobs.downloadAttempts,
          createdAt: mediaJobs.createdAt,
          startedAt: mediaJobs.startedAt,
        })
        .all();

      const claimed = updated[0];
      if (!claimed) return null;
      const operation: ClaimedJob["operation"] = claimed.status === "extracting" ? "extract" : "download";
      return {
        id: claimed.id,
        status: claimed.status as JobStatus,
        normalizedUrl: claimed.normalizedUrl,
        platform: claimed.platform,
        operation,
        attempts: operation === "extract" ? claimed.attempts : claimed.downloadAttempts,
        createdAt: claimed.createdAt,
        startedAt: claimed.startedAt,
      };
    },
    { behavior: "immediate" },
  );
  return claim;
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
          // Keep a live cancellation owner fresh while its engine exits. A
          // crashed owner becomes stale and is recovered by runCleanup().
          if (ticks % 4 === 0) {
            await db
              .update(mediaJobs)
              .set({ updatedAt: new Date() })
              .where(and(eq(mediaJobs.id, jobId), eq(mediaJobs.workerId, WORKER_ID)));
          }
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

export async function recordFailure(
  job: ClaimedJob,
  error: unknown,
  requeueStatus: JobStatus,
  operation: HealthOperation,
  queueDelayMs: number | null,
  durationMs: number | null = null,
): Promise<void> {
  const appError =
    error instanceof AppError
      ? error
      : new AppError(ErrorCode.INTERNAL_ERROR, { detail: String(error) });
  const ownedStates = requeueStatus === "queued" ? EXTRACTION_STATES : DOWNLOAD_STATES;
  const errorDetail = appError.detail ? sanitizeDiagnostic(appError.detail, 4000) : null;

  if (appError.code === ErrorCode.JOB_CANCELLED) {
    await removeAttemptFiles(job);
    // The engine has exited, so release the retained ownership fence before
    // invoking the same redacting cleanup used by DELETE and the sweep.
    await releaseCancelledOwner(job.id);
    return;
  }

  // Only transient failures are retried, and only up to the phase-local budget.
  // Persist the delay before releasing ownership; sleeping here would not stop
  // another process from claiming the row immediately.
  const retry = appError.retryable && job.attempts < config.maxAttempts;
  const delayMs = retry ? retryDelayMs(appError.code, job.attempts) : 0;
  const nextAttemptAt = retry ? new Date(Date.now() + delayMs) : null;
  const retryDetail = `Temporary failure; retry scheduled in ${Math.max(1, Math.ceil(delayMs / 1000))}s`;
  const updated = retry
    ? await updateOwnedJob(
        job.id,
        {
          status: requeueStatus,
          stage: "Waiting for the retry delay",
          workerId: null,
          nextAttemptAt,
          errorCode: null,
          errorMessage: null,
          errorDetail,
          progress: {
            stage: "queued",
            indeterminate: true,
            detail: retryDetail,
            updatedAt: new Date().toISOString(),
          },
        },
        ownedStates,
      )
    : await updateOwnedJob(
        job.id,
        {
          status: "failed",
          stage: null,
          workerId: null,
          nextAttemptAt: null,
          errorCode: appError.code,
          errorMessage: appError.userMessage,
          errorDetail,
          durationMs,
          completedAt: new Date(),
          expiresAt: new Date(Date.now() + 5 * 60 * 1000),
          progress: null,
        },
        ownedStates,
      );

  // A cancellation, shutdown or recovery won the race. This attempt is fenced;
  // only remove its own directory, never a newer attempt's files.
  await removeAttemptFiles(job);
  if (!updated) return;

  await recordHealthEvent({
    platform: job.platform,
    operation,
    outcome: "failure",
    errorCode: appError.code,
    durationMs,
    queueDelayMs,
  });
}

/** Exported for deterministic post-commit telemetry regression tests. */
export async function processExtraction(job: ClaimedJob): Promise<void> {
  const controller = new AbortController();
  inFlight.set(job.id, { controller, operation: "extract" });
  const stopWatch = watchCancellation(job.id, controller);
  const dir = attemptDir(job);
  const started = Date.now();
  const startedAt = toMillis(job.startedAt);
  const createdAt = toMillis(job.createdAt);
  const queueDelayMs = startedAt !== null && createdAt !== null ? Math.max(0, startedAt - createdAt) : null;
  try {
    await fs.mkdir(dir, { recursive: true });
    const ownerHost = (await getJobRow(job.id))?.ownerCopyHost;
    if (ownerHost && !ownerCopyAuthorities().includes(ownerHost)) {
      throw new AppError(ErrorCode.BLOCKED_HOST, { detail: "owner-copy authority is no longer approved" });
    }
    const media = await extractMedia(job.normalizedUrl, {
      resultFile: path.join(dir, "extract.json"),
      signal: controller.signal,
      timeoutMs: config.extractTimeoutMs,
    });
    if (ownerHost) await removeAttemptFiles(job);
    const updated = await updateOwnedJob(
      job.id,
      {
        status: "ready",
        stage: null,
        workerId: null,
        nextAttemptAt: null,
        media,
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
      },
      EXTRACTION_STATES,
    );
    if (!updated) {
      await removeAttemptFiles(job);
      return;
    }
    // The fenced ready transition has already committed. Diagnostics must not
    // enter the attempt-failure path or clean up a successfully extracted job.
    try {
      const capabilities = await engineCapabilities();
      await recordHealthEvent({
        platform: job.platform,
        operation: "extract",
        outcome: "success",
        durationMs: Date.now() - started,
        queueDelayMs,
        engineVersion: capabilities?.engineVersion ?? null,
      });
    } catch (error) {
      console.error("[media] could not record extraction telemetry", logDiagnostic(error));
    }
  } catch (error) {
    await recordFailure(job, error, "queued", "extract", queueDelayMs, Date.now() - started);
  } finally {
    inFlight.delete(job.id);
    stopWatch();
    // A cancellation can win after the engine returns but before the fenced
    // ready transition. That path does not enter recordFailure, so acknowledge
    // the departed owner here rather than leaving residuals until stale recovery.
    await releaseCancelledOwner(job.id).catch((error) => {
      console.error("[media] could not acknowledge cancelled extraction", logDiagnostic(error));
    });
  }
}

function sanitizeDisplayName(name: string, fallbackExt: string): string {
  const base = name.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/:*?"<>|]/g, "_").trim();
  const safe = base.replace(/^\.+/, "").slice(0, 120) || `media.${fallbackExt}`;
  return safe.includes(".") ? safe : `${safe}.${fallbackExt}`;
}

/** Exported for deterministic post-commit telemetry regression tests. */
export async function processDownload(job: ClaimedJob): Promise<void> {
  const controller = new AbortController();
  inFlight.set(job.id, { controller, operation: "download" });
  const stopWatch = watchCancellation(job.id, controller);
  const dir = attemptDir(job);
  const started = Date.now();
  const startedAt = toMillis(job.startedAt);
  const createdAt = toMillis(job.createdAt);
  const queueDelayMs = startedAt !== null && createdAt !== null ? Math.max(0, startedAt - createdAt) : null;

  let pending: ProgressSnapshot | null = null;
  let lastWrite = 0;
  let switchedToProcessing = false;
  let acceptProgress = true;
  let flushChain = Promise.resolve();

  const flush = (force = false): Promise<void> => {
    if (!pending || (!force && Date.now() - lastWrite < 600)) return flushChain;
    const snapshot = pending;
    pending = null;
    lastWrite = Date.now();
    flushChain = flushChain
      .then(async () => {
        const patch: JobPatch = { progress: snapshot };
        if (snapshot.stage === "processing" && !switchedToProcessing) {
          switchedToProcessing = true;
          patch.status = "processing";
          patch.stage = "Processing media";
        }
        const updated = await updateOwnedJob(job.id, patch, DOWNLOAD_STATES);
        if (!updated) controller.abort();
      })
      .catch(() => {
        // Progress is best-effort; the final guarded state transition is not.
      });
    return flushChain;
  };

  const onProgress = (event: ProgressEvent) => {
    if (!acceptProgress) return;
    pending = {
      stage: event.stage === undefined ? undefined : sanitizeDiagnostic(event.stage, 80),
      percent: typeof event.percent === "number" && Number.isFinite(event.percent) ? event.percent : null,
      downloadedBytes: event.downloadedBytes,
      totalBytes: event.totalBytes ?? null,
      indeterminate: event.indeterminate ?? event.percent == null,
      detail: event.detail === undefined ? undefined : sanitizeDiagnostic(event.detail, 1000),
      updatedAt: new Date().toISOString(),
    };
    void flush(event.stage !== "downloading");
  };

  const flushTimer = setInterval(() => void flush(), 600);

  try {
    await fs.mkdir(dir, { recursive: true });
    const row = await getJobRow(job.id);
    if (!row || row.workerId !== WORKER_ID || !DOWNLOAD_STATES.includes(row.status as JobStatus)) return;

    const selected = (row.selectedFormat ?? null) as PrivateFormatOption | null;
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

    if (row.ownerCopyHost && (!ownerCopyAuthorities().includes(row.ownerCopyHost) || selected.id !== "owner-copy-mp4")) {
      throw new AppError(ErrorCode.BLOCKED_HOST, { detail: "owner-copy authority or format is no longer approved" });
    }
    const result = await downloadMedia({
      url: job.normalizedUrl,
      optionId: selected.id,
      selectedOption: selected,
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

    // Stop late file-reader events and drain ordered progress writes before the
    // terminal transition, preventing an old progress write landing afterwards.
    acceptProgress = false;
    await flush(true);
    await flushChain;

    const resolvedDir = await fs.realpath(dir);
    const resolvedStored = await fs.realpath(path.resolve(dir, result.storedPath));
    if (!resolvedStored.startsWith(resolvedDir + path.sep)) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "engine returned a path outside the attempt directory" });
    }
    const stats = await fs.stat(resolvedStored);
    if (!stats.isFile() || stats.size === 0) {
      throw new AppError(ErrorCode.EXTRACTOR_FAILURE, {
        message: "The media engine produced an empty or invalid file.",
        detail: "stored output is not a non-empty regular file",
        retryable: true,
      });
    }

    const rawExt = path.extname(resolvedStored).replace(".", "").toLowerCase() || selected.container || "bin";
    const ext = rawExt.replace(/[^a-z0-9]/g, "").slice(0, 10) || "bin";
    assertDownloadConsistency(result, { sizeBytes: stats.size, extension: ext }, selected.kind);
    const mimeType = result.mimeType;
    const ownerCopy = selected.id === "owner-copy-mp4";
    let fileDigest: string | undefined;
    if (ownerCopy) {
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(resolvedStored, { signal: controller.signal })) digest.update(chunk);
      fileDigest = digest.digest("hex");
      if (!result.sourceSha256 || result.sourceSha256 !== fileDigest) {
        throw new AppError(ErrorCode.EXTRACTOR_FAILURE, { detail: "owner-copy source and stored file digests differ" });
      }
    }
    const updated = await updateOwnedJob(
      job.id,
      {
        status: "completed",
        stage: null,
        workerId: null,
        nextAttemptAt: null,
        storedPath: resolvedStored,
        fileName: sanitizeDisplayName(typeof result.fileName === "string" ? result.fileName : "", ext),
        fileSize: stats.size,
        mimeType,
        outputInfo: result.outputInfo ?? null,
        ...(ownerCopy ? { ownerCopySourceSha256: result.sourceSha256, ownerCopyFileSha256: fileDigest } : {}),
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
      },
      DOWNLOAD_STATES,
    );
    if (!updated) {
      await removeAttemptFiles(job);
      return;
    }
    // Never delete a committed output because a later diagnostics probe failed.
    try {
      const capabilities = await engineCapabilities();
      await recordHealthEvent({
        platform: job.platform,
        operation: "download",
        outcome: "success",
        durationMs: Date.now() - started,
        queueDelayMs,
        engineVersion: capabilities?.engineVersion ?? null,
      });
    } catch (error) {
      console.error("[media] could not record download telemetry", logDiagnostic(error));
    }
  } catch (error) {
    acceptProgress = false;
    pending = null;
    await flushChain;
    await recordFailure(job, error, "downloading", "download", queueDelayMs, Date.now() - started);
  } finally {
    inFlight.delete(job.id);
    clearInterval(flushTimer);
    stopWatch();
    // Also covers cancellation before the initial row check and cancellation
    // racing the final completed transition; neither path calls recordFailure.
    await releaseCancelledOwner(job.id).catch((error) => {
      console.error("[media] could not acknowledge cancelled download", logDiagnostic(error));
    });
  }
}

class LocalWorker {
  private running = false;
  private active = 0;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private loopPromise: Promise<void> | null = null;

  start(): void {
    if (this.running || shuttingDown || !config.workerEnabled) return;
    try {
      // The embedded database must be ready before anything claims from it.
      // Idempotent: returns the already-opened instance when initialized.
      initializeDatabase();
    } catch (error) {
      console.warn("[media] local worker not started: embedded database is unavailable", logDiagnostic(error));
      return;
    }
    this.running = true;
    this.loopPromise = this.loop();
    this.cleanupTimer = setInterval(() => {
      void runCleanup().catch((error) => console.error("[media] cleanup failed", logDiagnostic(error)));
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

  isRunning(): boolean {
    return this.running && !shuttingDown;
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
        console.error("[media] claim failed", logDiagnostic(error));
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
        .catch(async (error) => {
          // Includes failures before the engine call (mkdir, DB read, etc.).
          // Never leave a claimed row stranded until the stale-job sweep.
          console.error("[media] job processing crashed", logDiagnostic(error));
          const extracting = claimed.status === "extracting";
          await recordFailure(
            claimed,
            error,
            extracting ? "queued" : "downloading",
            extracting ? "extract" : "download",
            null,
          ).catch((failureError) =>
            console.error("[media] could not record crashed job", logDiagnostic(failureError)),
          );
        })
        .finally(() => {
          this.active -= 1;
        });
    }
  }
}

/**
 * Release owned work interrupted by shutdown. Each statement fences both the
 * owner and active state; the attempt column is selected by operation so an
 * exhausted extraction budget can never consume a fresh download budget.
 * Exported for deterministic lifecycle regression tests.
 */
export async function releaseInterruptedJobs(
  jobs: Array<Pick<ClaimedJob, "id" | "operation">>,
  workerId = WORKER_ID,
): Promise<{ requeued: number; failed: number }> {
  let requeued = 0;
  let failed = 0;
  for (const job of jobs) {
    const extracting = job.operation === "extract";
    const states = extracting ? EXTRACTION_STATES : DOWNLOAD_STATES;
    const attempts = extracting ? mediaJobs.attempts : mediaJobs.downloadAttempts;
    const ownership = and(eq(mediaJobs.id, job.id), eq(mediaJobs.workerId, workerId), inArray(mediaJobs.status, states));
    const recovered = await db
      .update(mediaJobs)
      .set({
        status: extracting ? "queued" : "downloading",
        stage: "Recovering after a worker stopped",
        workerId: null,
        nextAttemptAt: null,
        progress: null,
        updatedAt: new Date(),
      })
      .where(and(ownership, lt(attempts, config.maxAttempts)))
      .returning({ id: mediaJobs.id });
    if (recovered.length > 0) {
      requeued += recovered.length;
      continue;
    }

    const deadLettered = await db
      .update(mediaJobs)
      .set({
        status: "failed",
        stage: null,
        workerId: null,
        nextAttemptAt: null,
        progress: null,
        errorCode: ErrorCode.SERVICE_UNAVAILABLE,
        errorMessage: "The worker stopped before this job completed and no retry attempts remain.",
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        updatedAt: new Date(),
      })
      .where(and(ownership, gte(attempts, config.maxAttempts)))
      .returning({ id: mediaJobs.id });
    failed += deadLettered.length;
  }
  return { requeued, failed };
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

  for (const [jobId, entry] of jobs) {
    try {
      await releaseInterruptedJobs([{ id: jobId, operation: entry.operation }]);
    } catch (error) {
      // The stale-job recovery sweep is the safety net if this update fails.
      console.error(`[media] shutdown could not requeue job ${jobId}`, logDiagnostic(error));
    }
  }

  // Let aborted engine calls finish their guarded catch/finally blocks before
  // closing SQLite. The outer exit guard still caps the total shutdown time.
  const drainDeadline = Date.now() + 2_000;
  while (inFlight.size > 0 && Date.now() < drainDeadline) await sleep(20);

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
 * closed before the UPDATE in performShutdown commits to the database and the job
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

/** Fail before persisting queue work that this process cannot consume. */
export function requireRunningWorker(): void {
  const worker = getWorker();
  worker.start();
  if (!worker.isRunning()) {
    throw new AppError(ErrorCode.SERVICE_UNAVAILABLE, {
      message: "The download worker is unavailable. Please try again shortly.",
      detail: "local worker not running at queue admission",
    });
  }
}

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
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - config.staleJobMs);
  const rowRetentionCutoff = new Date(now.getTime() - config.rowRetentionDays * 24 * 60 * 60 * 1000);
  const healthRetentionCutoff = new Date(now.getTime() - config.healthRetentionDays * 24 * 60 * 60 * 1000);

  const staleGuard = and(
    inArray(mediaJobs.status, ["extracting", "downloading", "processing"]),
    isNotNull(mediaJobs.workerId),
    lt(mediaJobs.updatedAt, staleCutoff),
  );

  // 1a. Crash recovery: an active job whose worker vanished is requeued while it
  //     still has attempts left, so a lost worker does not lose the job. The
  //     original CASE expression (extracting → queued, otherwise → downloading)
  //     is preserved as two guarded updates.
  const requeuedExtracting = await db
    .update(mediaJobs)
    .set({
      status: "queued",
      stage: "Recovering after a worker stopped",
      workerId: null,
      nextAttemptAt: null,
      progress: null,
      updatedAt: now,
    })
    .where(and(staleGuard, eq(mediaJobs.status, "extracting"), lt(mediaJobs.attempts, config.maxAttempts)))
    .returning({ id: mediaJobs.id });

  const requeuedDownloading = await db
    .update(mediaJobs)
    .set({
      status: "downloading",
      stage: "Recovering after a worker stopped",
      workerId: null,
      nextAttemptAt: null,
      progress: null,
      updatedAt: now,
    })
    .where(
      and(
        staleGuard,
        inArray(mediaJobs.status, ["downloading", "processing"]),
        lt(mediaJobs.downloadAttempts, config.maxAttempts),
      ),
    )
    .returning({ id: mediaJobs.id });

  // 1b. Jobs that exhausted their attempts are failed honestly.
  const failedStale = await db
    .update(mediaJobs)
    .set({
      status: "failed",
      errorCode: "TIMEOUT",
      errorMessage: "The worker processing this job stopped unexpectedly.",
      stage: null,
      workerId: null,
      nextAttemptAt: null,
      progress: null,
      completedAt: now,
      expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
      updatedAt: now,
    })
    .where(
      and(
        staleGuard,
        or(
          and(eq(mediaJobs.status, "extracting"), gte(mediaJobs.attempts, config.maxAttempts)),
          and(
            inArray(mediaJobs.status, ["downloading", "processing"]),
            gte(mediaJobs.downloadAttempts, config.maxAttempts),
          ),
        ),
      ),
    )
    .returning({ id: mediaJobs.id });

  const expiredRows = await db
    .update(mediaJobs)
    .set({ status: "expired", workerId: null, updatedAt: now })
    .where(
      and(
        inArray(mediaJobs.status, ["queued", "ready", "completed", "failed", "cancelled"]),
        isNull(mediaJobs.workerId),
        isNotNull(mediaJobs.expiresAt),
        lt(mediaJobs.expiresAt, now),
      ),
    )
    .returning({ id: mediaJobs.id });

  // A worker that vanished after accepting cancellation cannot retain the
  // file fence forever. Live cancellation owners heartbeat in watchCancellation.
  await db
    .update(mediaJobs)
    .set({ workerId: null, stage: null, progress: null, updatedAt: now })
    .where(
      and(
        eq(mediaJobs.status, "cancelled"),
        isNotNull(mediaJobs.workerId),
        lt(mediaJobs.updatedAt, staleCutoff),
      ),
    );

  const residualMetadata = or(
    isNull(mediaJobs.cleanedAt),
    isNotNull(mediaJobs.stage),
    isNotNull(mediaJobs.media),
    isNotNull(mediaJobs.selectedFormat),
    isNotNull(mediaJobs.progress),
    isNotNull(mediaJobs.errorDetail),
    isNotNull(mediaJobs.fileName),
    isNotNull(mediaJobs.storedPath),
    isNotNull(mediaJobs.fileSize),
    isNotNull(mediaJobs.mimeType),
    isNotNull(mediaJobs.outputInfo),
    isNotNull(mediaJobs.nextAttemptAt),
    sql`${mediaJobs.sourceUrl} <> '(removed)'`,
    sql`${mediaJobs.normalizedUrl} <> '(removed)'`,
  );
  const cleanupCandidates = await db
    .select({ id: mediaJobs.id })
    .from(mediaJobs)
    .where(
      and(
        inArray(mediaJobs.status, ["expired", "failed", "cancelled"]),
        isNull(mediaJobs.workerId),
        residualMetadata,
      ),
    )
    .limit(200);

  let cleanedCount = 0;
  for (const candidate of cleanupCandidates) {
    const cleaned = await cleanupTerminalJob(candidate.id);
    if (cleaned.cleaned) cleanedCount += 1;
  }

  // 5. Retention: prune cleaned terminal rows and old telemetry so the tables
  //    stay bounded on long-running deployments.
  const prunedRows = await db
    .delete(mediaJobs)
    .where(
      and(
        isNotNull(mediaJobs.cleanedAt),
        inArray(mediaJobs.status, ["expired", "failed", "cancelled"]),
        lt(mediaJobs.cleanedAt, rowRetentionCutoff),
      ),
    )
    .returning({ id: mediaJobs.id });

  await db
    .delete(platformHealthEvents)
    .where(lt(platformHealthEvents.createdAt, healthRetentionCutoff));
  await db
    .delete(clientRequestEvents)
    .where(lt(clientRequestEvents.createdAt, new Date(now.getTime() - config.rateLimitWindowMs)));

  // Orphan directories: no row, or a terminal row that was already cleaned.
  try {
    const entries = await fs.readdir(config.storageDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !isJobId(entry.name)) continue;
      const row = await getJobRow(entry.name);
      if (!row) {
        await fs.rm(path.join(config.storageDir, entry.name), { recursive: true, force: true });
        continue;
      }
      if (row.cleanedAt && !row.workerId && ["expired", "failed", "cancelled"].includes(row.status)) {
        await fs.rm(path.join(config.storageDir, entry.name), { recursive: true, force: true });
      }
    }
  } catch {
    /* storage dir may not exist yet */
  }

  return {
    requeued: requeuedExtracting.length + requeuedDownloading.length,
    failed: failedStale.length,
    expired: expiredRows.length,
    cleaned: cleanedCount,
    pruned: prunedRows.length,
  };
}
