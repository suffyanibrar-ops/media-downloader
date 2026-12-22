import { randomUUID } from "node:crypto";

import {
  customType,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/**
 * JSON stored as TEXT with transparent (de)serialization.
 *
 * PostgreSQL used jsonb; SQLite has no jsonb type. Columns keep their original
 * names and accept/return structured values at the ORM boundary, so every
 * existing call site (jobs.ts, worker.ts, route handlers) keeps passing and
 * receiving plain objects exactly as before.
 */
function jsonObject<T>() {
  return customType<{ data: T; driverData: string | null }>({
    dataType() {
      return "text";
    },
    toDriver(value: T): string | null {
      if (value === null || value === undefined) return null;
      return JSON.stringify(value);
    },
    fromDriver(value: string | null): T {
      if (value === null || value === undefined) return null as T;
      try {
        return JSON.parse(value) as T;
      } catch {
        return null as T;
      }
    },
  });
}

/**
 * Durable job store backing /api/v1/*.
 *
 * Embedded SQLite (better-sqlite3). Privacy notes:
 *  - `source_url` / `normalized_url` hold the media page URL only until the job
 *    is cleaned up (expiry or deletion) — media itself is never stored in SQL.
 *  - `client_hash` is a salted SHA-256 of the client IP, used for rate limiting
 *    and never reversible to an address.
 *  - `access_token_hash` stores only a SHA-256 of the per-job bearer token; the
 *    raw token is returned to the creator once and never persisted.
 *
 * Timestamps are integers holding epoch milliseconds (`mode: "timestamp_ms"`),
 * so Drizzle surfaces `Date` objects just like the PostgreSQL timestamptz
 * columns did — API serialization (`toISOString()`) is unchanged.
 * IDs are UUID strings generated in the process (SQLite has no uuid type).
 */
export const mediaJobs = sqliteTable(
  "media_jobs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    accessTokenHash: text("access_token_hash").notNull(),
    ownerCopyHost: text("owner_copy_host"),
    ownerCopySourceSha256: text("owner_copy_source_sha256"),
    ownerCopyFileSha256: text("owner_copy_file_sha256"),
    clientHash: text("client_hash").notNull(),

    sourceUrl: text("source_url").notNull(),
    normalizedUrl: text("normalized_url").notNull(),
    platform: text("platform").notNull(),

    /** queued | extracting | ready | downloading | processing | completed | failed | cancelled | expired */
    status: text("status").notNull().default("queued"),
    /** Coarse, user-facing stage label, e.g. "Reading page metadata". */
    stage: text("stage"),

    /** Normalized metadata + format options produced by the extractor. */
    media: jsonObject<unknown>()("media"),
    /** Selected format option (server-validated copy, never client HTML). */
    selectedFormat: jsonObject<unknown>()("selected_format"),
    /** Real progress snapshot: { percent, downloadedBytes, totalBytes, etaSeconds, indeterminate, stage } */
    progress: jsonObject<unknown>()("progress"),

    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Server-side diagnostics only; never returned by the public API. */
    errorDetail: text("error_detail"),

    fileName: text("file_name"),
    storedPath: text("stored_path"),
    fileSize: integer("file_size"),
    mimeType: text("mime_type"),
    /** ffprobe-verified description of the produced file. */
    outputInfo: jsonObject<unknown>()("output_info"),

    /** Extraction attempts and download attempts have independent budgets. */
    attempts: integer("attempts").notNull().default(0),
    downloadAttempts: integer("download_attempts").notNull().default(0),
    workerId: text("worker_id"),
    durationMs: integer("duration_ms"),
    /** Durable retry gate; NULL means immediately runnable. */
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }),

    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    cancelledAt: integer("cancelled_at", { mode: "timestamp_ms" }),
    cleanedAt: integer("cleaned_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("media_jobs_status_idx").on(table.status),
    index("media_jobs_client_created_idx").on(table.clientHash, table.createdAt),
    index("media_jobs_expires_idx").on(table.expiresAt),
    index("media_jobs_created_idx").on(table.createdAt),
    index("media_jobs_claim_idx").on(table.status, table.nextAttemptAt, table.createdAt),
  ],
);

/**
 * Durable admission attempts, including rejected requests. Unlike an in-memory
 * counter this survives restarts and is shared by every process using the DB.
 * Rows outside the configured rate window are pruned during admission.
 */
export const clientRequestEvents = sqliteTable(
  "client_request_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    clientHash: text("client_hash").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("client_request_events_client_created_idx").on(table.clientHash, table.createdAt),
    index("client_request_events_created_idx").on(table.createdAt),
  ],
);

/**
 * Aggregated extraction/download telemetry, one row per job outcome.
 * Used for platform health reporting (`/api/v1/health/platforms`) and for
 * deciding whether an extractor update is safe to keep. No user identifiers.
 */
export const platformHealthEvents = sqliteTable(
  "platform_health_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    platform: text("platform").notNull(),
    /** extract | download */
    operation: text("operation").notNull(),
    /** success | failure */
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms"),
    queueDelayMs: integer("queue_delay_ms"),
    /** Legacy extractor-name values; new events use engineVersion instead. */
    extractorVersion: text("extractor_version"),
    engineVersion: text("engine_version"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("platform_health_created_idx").on(table.createdAt),
    index("platform_health_lookup_idx").on(table.platform, table.operation, table.outcome),
  ],
);

/**
 * Single-row writability probe used by /api/health. Verifies the embedded
 * database accepts writes on every readiness check — a read-only volume or a
 * corrupt file must be reported as unhealthy, not silently served.
 */
export const healthProbe = sqliteTable("health_probe", {
  id: integer("id").primaryKey(),
  checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
});

export type PlatformHealthEventRow = typeof platformHealthEvents.$inferSelect;
export type MediaJobRow = typeof mediaJobs.$inferSelect;
export type NewMediaJobRow = typeof mediaJobs.$inferInsert;
