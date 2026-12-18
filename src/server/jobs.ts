import { randomBytes } from "node:crypto";
import { and, count, eq, gt, inArray, sql } from "drizzle-orm";
import fs from "node:fs/promises";
import path from "node:path";

import { db } from "@/db";
import { mediaJobs, platformHealthEvents, type MediaJobRow } from "@/db/schema";

import { config } from "./config";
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

export const ACTIVE_STATUSES: JobStatus[] = ["queued", "extracting", "downloading", "processing"];
const TERMINAL_STATUSES: JobStatus[] = ["completed", "failed", "cancelled", "expired"];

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

export type MediaItem = {
  index: number;
  kind: "video" | "image";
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
  webpageUrl?: string;
  extractor?: string | null;
  extractorVersion?: string | null;
  urlKind?: string;
  kind?: "video" | "audio" | "image" | "gallery";
  isPlaylist?: boolean;
  itemCount?: number;
  title: string;
  description?: string | null;
  creator?: string | null;
  durationSeconds?: number | null;
  thumbnailUrl?: string | null;
  formats: FormatOption[];
  items: MediaItem[];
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
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
    throw new AppError(ErrorCode.JOB_NOT_FOUND, { detail: "invalid job id format" });
  }
  return path.join(config.storageDir, jobId);
}

/* ------------------------------------------------------------------ rate limits */

const extractHits = new Map<string, number[]>();

export async function assertRateLimits(clientHash: string): Promise<void> {
  const now = Date.now();
  const windowStart = now - config.rateLimitWindowMs;
  const hits = (extractHits.get(clientHash) ?? []).filter((stamp) => stamp > windowStart);
  if (hits.length >= config.rateLimitMax) {
    extractHits.set(clientHash, hits);
    throw new AppError(ErrorCode.RATE_LIMITED, {
      detail: `in-memory window: ${hits.length}/${config.rateLimitMax}`,
      retryable: true,
    });
  }
  hits.push(now);
  extractHits.set(clientHash, hits);
  if (extractHits.size > 5000) {
    // Bound memory: drop the oldest half of the map.
    const keys = [...extractHits.keys()].slice(0, Math.floor(extractHits.size / 2));
    for (const key of keys) extractHits.delete(key);
  }

  const [activeRow] = await db
    .select({ value: count() })
    .from(mediaJobs)
    .where(and(eq(mediaJobs.clientHash, clientHash), inArray(mediaJobs.status, ACTIVE_STATUSES)));
  if ((activeRow?.value ?? 0) >= config.maxActiveJobsPerClient) {
    throw new AppError(ErrorCode.RATE_LIMITED, {
      message: "You already have several jobs in progress. Wait for them to finish.",
      detail: `active jobs for client: ${activeRow?.value}`,
    });
  }

  const [hourlyRow] = await db
    .select({ value: count() })
    .from(mediaJobs)
    .where(
      and(
        eq(mediaJobs.clientHash, clientHash),
        // Sliding one-hour window; the PostgreSQL `now() - interval '1 hour'
        // expression becomes a plain timestamp comparison on epoch milliseconds.
        gt(mediaJobs.createdAt, new Date(now - 60 * 60 * 1000)),
      ),
    );
  if ((hourlyRow?.value ?? 0) >= config.maxJobsPerHourPerClient) {
    throw new AppError(ErrorCode.RATE_LIMITED, {
      message: "Hourly job limit reached. Please try again later.",
      detail: `jobs in the last hour: ${hourlyRow?.value}`,
    });
  }

  const [globalActive] = await db
    .select({ value: count() })
    .from(mediaJobs)
    .where(inArray(mediaJobs.status, ACTIVE_STATUSES));
  if ((globalActive?.value ?? 0) >= config.maxActiveJobsGlobal) {
    throw new AppError(ErrorCode.QUEUE_OVERLOAD, {
      detail: `global active jobs: ${globalActive?.value}`,
    });
  }
}

/* ------------------------------------------------------------------ job CRUD */

export async function createJob(input: {
  sourceUrl: string;
  normalizedUrl: string;
  platform: string;
  clientHash: string;
  tokenHash: string;
}): Promise<MediaJobRow> {
  const [row] = await db
    .insert(mediaJobs)
    .values({
      sourceUrl: input.sourceUrl,
      normalizedUrl: input.normalizedUrl,
      platform: input.platform,
      clientHash: input.clientHash,
      accessTokenHash: input.tokenHash,
      status: "queued",
      stage: "Waiting for an extraction slot",
      expiresAt: new Date(Date.now() + config.jobTtlMs),
    })
    .returning();
  if (!row) throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "insert returned no row" });
  return row;
}

export async function getJobRow(jobId: string): Promise<MediaJobRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const rows = await db.select().from(mediaJobs).where(eq(mediaJobs.id, jobId)).limit(1);
  return rows[0] ?? null;
}

/** Fetch a job and verify the per-job bearer token. */
export async function getAuthorizedJob(jobId: string, token: string | null): Promise<MediaJobRow> {
  const row = await getJobRow(jobId);
  if (!row) throw new AppError(ErrorCode.JOB_NOT_FOUND);
  if (!token || !constantTimeEquals(sha256(token), row.accessTokenHash)) {
    throw new AppError(ErrorCode.JOB_UNAUTHORIZED);
  }
  if (row.status === "expired") throw new AppError(ErrorCode.JOB_EXPIRED);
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
  if (job.status === "expired") throw new AppError(ErrorCode.JOB_EXPIRED);
  if (job.status !== "ready") {
    throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
      message: `The job is ${job.status}; a download can only start from the ready state.`,
    });
  }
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
      expiresAt: new Date(Date.now() + config.jobTtlMs),
      updatedAt: new Date(),
    })
    .where(and(eq(mediaJobs.id, job.id), eq(mediaJobs.status, "ready")))
    .returning();
  if (!row) {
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
  const [row] = await db
    .update(mediaJobs)
    .set({
      status: "cancelled",
      stage: null,
      cancelledAt: new Date(),
      errorCode: ErrorCode.JOB_CANCELLED,
      errorMessage: "This job was cancelled.",
      updatedAt: new Date(),
    })
    .where(eq(mediaJobs.id, job.id))
    .returning();
  return row ?? job;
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

export function toJobDto(row: MediaJobRow): JobDto {
  const media = asObject<MediaPayload>(row.media);
  const selectedFormat = asObject<FormatOption>(row.selectedFormat);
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
  extractorVersion?: string | null;
}): Promise<void> {
  try {
    await db.insert(platformHealthEvents).values({
      platform: event.platform,
      operation: event.operation,
      outcome: event.outcome,
      errorCode: event.errorCode ?? null,
      durationMs: event.durationMs ?? null,
      queueDelayMs: event.queueDelayMs ?? null,
      extractorVersion: event.extractorVersion ?? null,
    });
  } catch (error) {
    // Telemetry must never break a job.
    console.error("[media] failed to record health event", error);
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
