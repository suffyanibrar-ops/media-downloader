import { randomBytes } from "node:crypto";
import { and, count, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";

import { db } from "@/db";
import { clientRequestEvents, mediaJobs, platformHealthEvents, type MediaJobRow } from "@/db/schema";

import { config } from "./config";
import { sanitizeDiagnostic } from "./diagnostics";
import { AppError, ErrorCode } from "./errors";
import { constantTimeEquals, sha256 } from "./http";

export const JOB_STATUSES = [
  "queued",
  "extracting",
  "ready",
  "downloading",
  "processing",
  "completed",
  "failed",
  "cancelled",
  "expired",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Jobs that still consume a client/global slot or block a duplicate URL. */
export const ACTIVE_STATUSES: JobStatus[] = ["queued", "extracting", "ready", "downloading", "processing"];
const TERMINAL_STATUSES: JobStatus[] = ["completed", "failed", "cancelled", "expired"];
const RUNNING_STATUSES: JobStatus[] = ["extracting", "downloading", "processing"];
const CLEANABLE_STATUSES: JobStatus[] = ["failed", "cancelled", "expired"];
const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isJobId(value: string): boolean {
  return JOB_ID_PATTERN.test(value);
}

function isPastExpiry(row: MediaJobRow, now = Date.now()): boolean {
  // Running jobs have a heartbeat and may legitimately outlive the resting TTL.
  // Queued and resting jobs, however, must never be revived after their expiry.
  return (
    row.status === "expired" ||
    (!RUNNING_STATUSES.includes(row.status as JobStatus) &&
      row.expiresAt !== null &&
      row.expiresAt.getTime() <= now)
  );
}

export type FormatOption = {
  id: string;
  label: string;
  kind: "video" | "audio" | "image";
  container: string;
  selector?: string;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  codecs?: string;
  sizeBytes?: number | null;
  sizeIsEstimate?: boolean;
  requiresMerge?: boolean;
  requiresTranscode?: boolean;
  convertTo?: string | null;
  note?: string;
  labelKind?: "source" | "converted";
  itemIndex?: number | null;
};

export type DirectSource = {
  source: "opengraph";
  url: string;
  title?: string | null;
  creator?: string | null;
  durationSeconds?: number | null;
  extIsGuess?: boolean;
};

/** Server/storage only. toJobDto recursively removes directSource before responses. */
export type PrivateFormatOption = FormatOption & { directSource?: DirectSource };
export type PrivateMediaItem = Omit<MediaItem, "formats"> & { formats: PrivateFormatOption[] };

export type MediaItem = {
  index: number;
  kind: "video" | "audio" | "image";
  title: string;
  creator?: string | null;
  durationSeconds?: number | null;
  thumbnailUrl?: string | null;
  entryUrl?: string | null;
  formats: FormatOption[];
};

export type MediaPayload = {
  platform: string;
  platformLabel: string;
  sourceUrl: string;
  resolvedUrl?: string;
  webpageUrl?: string;
  extractor?: string | null;
  urlKind?: string;
  kind?: "video" | "audio" | "image" | "gallery";
  isPlaylist?: boolean;
  /** Total source items; items[] may be bounded or omit unavailable entries. */
  itemCount?: number;
  unavailableItemCount?: number;
  title: string;
  description?: string | null;
  creator?: string | null;
  durationSeconds?: number | null;
  thumbnailUrl?: string | null;
  formats: FormatOption[];
  items: MediaItem[];
};

export type PrivateMediaPayload = Omit<MediaPayload, "formats" | "items"> & {
  formats: PrivateFormatOption[];
  items: PrivateMediaItem[];
};

export type ProgressSnapshot = {
  stage?: string;
  percent?: number | null;
  downloadedBytes?: number;
  totalBytes?: number | null;
  indeterminate?: boolean;
  detail?: string;
  updatedAt: string;
};

export type JobDto = {
  id: string;
  status: JobStatus;
  stage: string | null;
  platform: string;
  sourceUrl: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  progress: ProgressSnapshot | null;
  media: MediaPayload | null;
  selectedFormat: FormatOption | null;
  error: { code: string; message: string } | null;
  file: {
    name: string;
    sizeBytes: number | null;
    mimeType: string | null;
    info: Record<string, unknown> | null;
  } | null;
};

export function generateJobToken(): string {
  return randomBytes(32).toString("base64url");
}

export function jobDir(jobId: string): string {
  if (!isJobId(jobId)) {
    throw new AppError(ErrorCode.JOB_NOT_FOUND, { detail: "invalid job id format" });
  }
  return path.join(config.storageDir, jobId);
}

/* ------------------------------------------------------------------ rate limits */

export async function createJob(input: {
  sourceUrl: string;
  normalizedUrl: string;
  platform: string;
  clientHash: string;
  tokenHash: string;
  ownerCopyHost?: string;
}): Promise<MediaJobRow> {
  const now = Date.now();

  // One IMMEDIATE transaction covers the durable request window, duplicate and
  // capacity checks, and INSERT. Failures are returned rather than thrown inside
  // the transaction so the rejected request event commits too. This preserves
  // fail-closed abuse accounting across restarts and multiple Node processes.
  const admission = db.transaction(
    (tx): { row: MediaJobRow | null; failure: AppError | null } => {
      const windowStart = new Date(now - config.rateLimitWindowMs);
      tx.delete(clientRequestEvents).where(lt(clientRequestEvents.createdAt, windowStart)).run();
      const [recent] = tx
        .select({ value: count() })
        .from(clientRequestEvents)
        .where(
          and(
            eq(clientRequestEvents.clientHash, input.clientHash),
            gt(clientRequestEvents.createdAt, windowStart),
          ),
        )
        .all();
      tx.insert(clientRequestEvents).values({ clientHash: input.clientHash, createdAt: new Date(now) }).run();
      if ((recent?.value ?? 0) >= config.rateLimitMax) {
        return {
          row: null,
          failure: new AppError(ErrorCode.RATE_LIMITED, {
            detail: `durable window: ${recent?.value ?? 0}/${config.rateLimitMax}`,
            retryable: true,
          }),
        };
      }

      const [duplicate] = tx
        .select({ id: mediaJobs.id })
        .from(mediaJobs)
        .where(
          and(
            eq(mediaJobs.clientHash, input.clientHash),
            eq(mediaJobs.normalizedUrl, input.normalizedUrl),
            inArray(mediaJobs.status, ACTIVE_STATUSES),
          ),
        )
        .limit(1)
        .all();
      if (duplicate) {
        return {
          row: null,
          failure: new AppError(ErrorCode.RATE_LIMITED, {
            message: "That link is already being processed. Wait for it to finish, then try again.",
            detail: `duplicate active job ${duplicate.id}`,
          }),
        };
      }

      const [activeRow] = tx
        .select({ value: count() })
        .from(mediaJobs)
        .where(and(eq(mediaJobs.clientHash, input.clientHash), inArray(mediaJobs.status, ACTIVE_STATUSES)))
        .all();
      if ((activeRow?.value ?? 0) >= config.maxActiveJobsPerClient) {
        return {
          row: null,
          failure: new AppError(ErrorCode.RATE_LIMITED, {
            message: "You already have several jobs in progress. Wait for them to finish.",
            detail: `active jobs for client: ${activeRow?.value}`,
          }),
        };
      }

      const [hourlyRow] = tx
        .select({ value: count() })
        .from(mediaJobs)
        .where(
          and(
            eq(mediaJobs.clientHash, input.clientHash),
            gt(mediaJobs.createdAt, new Date(now - 60 * 60 * 1000)),
          ),
        )
        .all();
      if ((hourlyRow?.value ?? 0) >= config.maxJobsPerHourPerClient) {
        return {
          row: null,
          failure: new AppError(ErrorCode.RATE_LIMITED, {
            message: "Hourly job limit reached. Please try again later.",
            detail: `jobs in the last hour: ${hourlyRow?.value}`,
          }),
        };
      }

      const [globalActive] = tx
        .select({ value: count() })
        .from(mediaJobs)
        .where(inArray(mediaJobs.status, ACTIVE_STATUSES))
        .all();
      if ((globalActive?.value ?? 0) >= config.maxActiveJobsGlobal) {
        return {
          row: null,
          failure: new AppError(ErrorCode.QUEUE_OVERLOAD, {
            detail: `global active jobs: ${globalActive?.value}`,
          }),
        };
      }

      const [row] = tx
        .insert(mediaJobs)
        .values({
          sourceUrl: input.sourceUrl,
          normalizedUrl: input.normalizedUrl,
          platform: input.platform,
          clientHash: input.clientHash,
          accessTokenHash: input.tokenHash,
          ownerCopyHost: input.ownerCopyHost,
          status: "queued",
          stage: "Waiting for an extraction slot",
          expiresAt: new Date(now + config.jobTtlMs),
        })
        .returning()
        .all();
      if (!row) {
        return {
          row: null,
          failure: new AppError(ErrorCode.INTERNAL_ERROR, { detail: "insert returned no row" }),
        };
      }
      return { row, failure: null };
    },
    { behavior: "immediate" },
  );
  if (admission.failure) throw admission.failure;
  if (!admission.row) throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "admission returned no job" });
  return admission.row;
}

export async function getJobRow(jobId: string): Promise<MediaJobRow | null> {
  if (!isJobId(jobId)) return null;
  const rows = await db.select().from(mediaJobs).where(eq(mediaJobs.id, jobId)).limit(1);
  return rows[0] ?? null;
}

function hasResidualMetadata(row: MediaJobRow): boolean {
  return [
    row.media, row.selectedFormat, row.progress, row.errorDetail, row.fileName,
    row.storedPath, row.fileSize, row.mimeType, row.outputInfo, row.stage, row.nextAttemptAt,
  ].some((value) => value !== null && value !== undefined) ||
    row.sourceUrl !== "(removed)" || row.normalizedUrl !== "(removed)";
}

/**
 * Remove files and redact one fenced terminal job. A retained worker ID means
 * cancellation has not been acknowledged yet, so neither DELETE nor the
 * scheduled sweep may delete files under a running engine.
 */
export async function cleanupTerminalJob(
  jobId: string,
): Promise<{ row: MediaJobRow | null; cleaned: boolean }> {
  const existing = await getJobRow(jobId);
  if (!existing) return { row: null, cleaned: false };
  if (!CLEANABLE_STATUSES.includes(existing.status as JobStatus) || existing.workerId) {
    return { row: existing, cleaned: false };
  }

  const needsRedaction = !existing.cleanedAt || hasResidualMetadata(existing);
  await removeJobFiles(jobId);
  if (!needsRedaction) return { row: existing, cleaned: false };

  const now = new Date();
  const [updated] = await db
    .update(mediaJobs)
    .set({
      stage: null,
      media: null,
      selectedFormat: null,
      progress: null,
      errorDetail: null,
      fileName: null,
      storedPath: null,
      fileSize: null,
      mimeType: null,
      outputInfo: null,
      workerId: null,
      nextAttemptAt: null,
      sourceUrl: "(removed)",
      normalizedUrl: "(removed)",
      cleanedAt: existing.cleanedAt ?? now,
      updatedAt: now,
    })
    .where(
      and(
        eq(mediaJobs.id, jobId),
        inArray(mediaJobs.status, CLEANABLE_STATUSES),
        isNull(mediaJobs.workerId),
      ),
    )
    .returning();
  return { row: updated ?? await getJobRow(jobId), cleaned: Boolean(updated) };
}

/** Fetch a job and verify the per-job bearer token. */
export async function getAuthorizedJob(jobId: string, token: string | null): Promise<MediaJobRow> {
  const row = await getJobRow(jobId);
  if (!row) throw new AppError(ErrorCode.JOB_NOT_FOUND);
  if (!token || !constantTimeEquals(sha256(token), row.accessTokenHash)) {
    throw new AppError(ErrorCode.JOB_UNAUTHORIZED);
  }
  if (isPastExpiry(row)) throw new AppError(ErrorCode.JOB_EXPIRED);
  return row;
}

export async function updateJob(
  jobId: string,
  patch: Partial<{
    status: JobStatus;
    stage: string | null;
    media: MediaPayload | null;
    selectedFormat: FormatOption | null;
    progress: ProgressSnapshot | null;
    errorCode: string | null;
    errorMessage: string | null;
    errorDetail: string | null;
    fileName: string | null;
    storedPath: string | null;
    fileSize: number | null;
    mimeType: string | null;
    outputInfo: Record<string, unknown> | null;
    workerId: string | null;
    durationMs: number | null;
    downloadAttempts: number;
    nextAttemptAt: Date | null;
    expiresAt: Date | null;
    completedAt: Date | null;
    cancelledAt: Date | null;
    cleanedAt: Date | null;
    startedAt: Date | null;
  }>,
): Promise<MediaJobRow | null> {
  const [row] = await db
    .update(mediaJobs)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(mediaJobs.id, jobId))
    .returning();
  return row ?? null;
}

export async function requestDownload(
  job: MediaJobRow,
  format: FormatOption,
): Promise<MediaJobRow> {
  if (job.status === "cancelled") throw new AppError(ErrorCode.JOB_CANCELLED);
  if (isPastExpiry(job)) throw new AppError(ErrorCode.JOB_EXPIRED);
  if (job.status !== "ready") {
    throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
      message: `The job is ${job.status}; a download can only start from the ready state.`,
    });
  }
  const now = new Date();
  const [row] = await db
    .update(mediaJobs)
    .set({
      status: "downloading",
      stage: "Queued for download",
      selectedFormat: format,
      workerId: null,
      progress: {
        stage: "queued",
        percent: 0,
        indeterminate: true,
        detail: "Waiting for a download slot",
        updatedAt: new Date().toISOString(),
      } satisfies ProgressSnapshot,
      errorCode: null,
      errorMessage: null,
      errorDetail: null,
      fileSize: null,
      fileName: null,
      storedPath: null,
      mimeType: null,
      outputInfo: null,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      downloadAttempts: 0,
      nextAttemptAt: null,
      expiresAt: new Date(now.getTime() + config.jobTtlMs),
      updatedAt: now,
    })
    .where(
      and(
        eq(mediaJobs.id, job.id),
        eq(mediaJobs.status, "ready"),
        sql`(${mediaJobs.expiresAt} is null or ${mediaJobs.expiresAt} > ${now.getTime()})`,
      ),
    )
    .returning();
  if (!row) {
    const fresh = await getJobRow(job.id);
    if (fresh && isPastExpiry(fresh, now.getTime())) throw new AppError(ErrorCode.JOB_EXPIRED);
    throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
      message: "A download is already running for this job.",
    });
  }
  return row;
}

export async function cancelJob(job: MediaJobRow): Promise<MediaJobRow> {
  if (TERMINAL_STATUSES.includes(job.status as JobStatus)) {
    if (job.status === "cancelled") return job;
    throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
      message: `A ${job.status} job cannot be cancelled.`,
    });
  }

  const now = new Date();
  const retainsWorker = RUNNING_STATUSES.includes(job.status as JobStatus) && Boolean(job.workerId);
  const [row] = await db
    .update(mediaJobs)
    .set({
      status: "cancelled",
      stage: null,
      cancelledAt: now,
      errorCode: ErrorCode.JOB_CANCELLED,
      errorMessage: "This job was cancelled.",
      // Keep the owner until its engine exits and recordFailure acknowledges
      // cancellation. This fences scheduled file deletion during the race.
      workerId: retainsWorker ? job.workerId : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(mediaJobs.id, job.id),
        inArray(mediaJobs.status, ACTIVE_STATUSES),
      ),
    )
    .returning();
  if (row) return row;

  // The worker may have completed the job after our initial read. Never
  // overwrite that newer terminal state with a stale cancellation request.
  const fresh = await getJobRow(job.id);
  if (!fresh) throw new AppError(ErrorCode.JOB_NOT_FOUND);
  if (fresh.status === "cancelled") return fresh;
  if (isPastExpiry(fresh, now.getTime())) throw new AppError(ErrorCode.JOB_EXPIRED);
  throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
    message: `A ${fresh.status} job cannot be cancelled.`,
  });
}

export async function countActiveJobs(): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(mediaJobs)
    .where(inArray(mediaJobs.status, ACTIVE_STATUSES));
  return row?.value ?? 0;
}

/* ------------------------------------------------------------------ serialization */

function asObject<T>(value: unknown): T | null {
  if (value && typeof value === "object") return value as T;
  return null;
}

function publicFormat(format: PrivateFormatOption): FormatOption {
  const copy = { ...format };
  delete copy.directSource;
  return copy;
}

function publicMedia(media: PrivateMediaPayload | null): MediaPayload | null {
  if (!media) return null;
  return {
    ...media,
    formats: (media.formats ?? []).map(publicFormat),
    items: (media.items ?? []).map((item) => ({
      ...item,
      formats: (item.formats ?? []).map(publicFormat),
    })),
  };
}

export function toJobDto(row: MediaJobRow): JobDto {
  const media = publicMedia(asObject<PrivateMediaPayload>(row.media));
  const storedFormat = asObject<PrivateFormatOption>(row.selectedFormat);
  const selectedFormat = storedFormat ? publicFormat(storedFormat) : null;
  const progress = asObject<ProgressSnapshot>(row.progress);
  return {
    id: row.id,
    status: row.status as JobStatus,
    stage: row.stage,
    platform: row.platform,
    sourceUrl: row.normalizedUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    progress,
    media,
    selectedFormat,
    error: row.errorCode
      ? { code: row.errorCode, message: row.errorMessage ?? "The job failed." }
      : null,
    file:
      row.status === "completed" && row.storedPath
        ? {
            name: row.fileName ?? "media",
            sizeBytes: row.fileSize,
            mimeType: row.mimeType,
            info: asObject<Record<string, unknown>>(row.outputInfo),
          }
        : null,
  };
}

export async function removeJobFiles(jobId: string): Promise<void> {
  let dir: string;
  try {
    dir = jobDir(jobId);
  } catch {
    return;
  }
  await fs.rm(dir, { recursive: true, force: true });
}


/* ------------------------------------------------------------------ platform health */

export type HealthOutcome = "success" | "failure";
export type HealthOperation = "extract" | "download";

export async function recordHealthEvent(event: {
  platform: string;
  operation: HealthOperation;
  outcome: HealthOutcome;
  errorCode?: string | null;
  durationMs?: number | null;
  queueDelayMs?: number | null;
  /** Actual yt-dlp version, not the extractor's display name. */
  engineVersion?: string | null;
}): Promise<void> {
  try {
    await db.insert(platformHealthEvents).values({
      platform: event.platform,
      operation: event.operation,
      outcome: event.outcome,
      errorCode: event.errorCode ?? null,
      durationMs: event.durationMs ?? null,
      queueDelayMs: event.queueDelayMs ?? null,
      engineVersion: event.engineVersion ?? null,
    });
  } catch (error) {
    // Telemetry must never break a job.
    console.error("[media] failed to record health event", sanitizeDiagnostic(error));
  }
}

export type PlatformHealthRow = {
  platform: string;
  operation: string;
  total: number;
  successes: number;
  failures: number;
  successRate: number | null;
  avgDurationMs: number | null;
  avgQueueDelayMs: number | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  topErrors: { code: string; count: number }[];
};

type RawHealthRow = {
  platform: string;
  operation: string;
  total: number | string;
  successes: number | string;
  failures: number | string;
  avg_duration_ms: number | string | null;
  avg_queue_delay_ms: number | string | null;
  last_success_at: string | Date | number | null;
  last_failure_at: string | Date | number | null;
};

export async function platformHealthSummary(days = 7): Promise<PlatformHealthRow[]> {
  const windowDays = Math.min(Math.max(Math.trunc(days), 1), 90);
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  // SQLite port of the original PostgreSQL aggregate: FILTER (WHERE ...) is
  // expressed as SUM(CASE ...), round()/::int as CAST(round(avg) AS INTEGER),
  // and `now() - interval` as a precomputed epoch-millisecond bound.
  const totalRows = await db
    .select({
      platform: platformHealthEvents.platform,
      operation: platformHealthEvents.operation,
      total: count(),
      successes: sql<number>`sum(case when ${platformHealthEvents.outcome} = 'success' then 1 else 0 end)`,
      failures: sql<number>`sum(case when ${platformHealthEvents.outcome} = 'failure' then 1 else 0 end)`,
      avg_duration_ms: sql<number | null>`cast(round(avg(${platformHealthEvents.durationMs})) as integer)`,
      avg_queue_delay_ms: sql<number | null>`cast(round(avg(${platformHealthEvents.queueDelayMs})) as integer)`,
      last_success_at: sql<
        number | null
      >`max(case when ${platformHealthEvents.outcome} = 'success' then ${platformHealthEvents.createdAt} end)`,
      last_failure_at: sql<
        number | null
      >`max(case when ${platformHealthEvents.outcome} = 'failure' then ${platformHealthEvents.createdAt} end)`,
    })
    .from(platformHealthEvents)
    .where(gt(platformHealthEvents.createdAt, since))
    .groupBy(platformHealthEvents.platform, platformHealthEvents.operation)
    .orderBy(platformHealthEvents.platform, platformHealthEvents.operation);

  const errorRows = await db
    .select({
      platform: platformHealthEvents.platform,
      operation: platformHealthEvents.operation,
      error_code: platformHealthEvents.errorCode,
      count: count(),
    })
    .from(platformHealthEvents)
    .where(
      and(
        gt(platformHealthEvents.createdAt, since),
        eq(platformHealthEvents.outcome, "failure"),
        // IS NOT NULL via a plain comparison; drizzle isNotNull() also works.
        sql`${platformHealthEvents.errorCode} is not null`,
      ),
    )
    .groupBy(
      platformHealthEvents.platform,
      platformHealthEvents.operation,
      platformHealthEvents.errorCode,
    )
    .orderBy(sql`count(*) desc`)
    .limit(40);

  return totalRows.map((row) => {
    const total = Number(row.total);
    const successes = Number(row.successes);
    const failures = Number(row.failures);
    return {
      platform: row.platform,
      operation: row.operation,
      total,
      successes,
      failures,
      successRate: total > 0 ? Math.round((successes / total) * 1000) / 10 : null,
      avgDurationMs: row.avg_duration_ms === null ? null : Number(row.avg_duration_ms),
      avgQueueDelayMs: row.avg_queue_delay_ms === null ? null : Number(row.avg_queue_delay_ms),
      // `createdAt` is stored as epoch milliseconds, so max(...) comes back as a number.
      lastSuccessAt: row.last_success_at ? new Date(Number(row.last_success_at)).toISOString() : null,
      lastFailureAt: row.last_failure_at ? new Date(Number(row.last_failure_at)).toISOString() : null,
      topErrors: errorRows
        .filter(
          (error) =>
            error.platform === row.platform &&
            error.operation === row.operation &&
            error.error_code !== null,
        )
        .slice(0, 3)
        .map((error) => ({ code: String(error.error_code), count: Number(error.count) })),
    };
  });
}
