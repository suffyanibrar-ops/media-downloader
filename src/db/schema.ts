import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Durable job store backing /api/v1/*.
 *
 * Privacy notes:
 *  - `source_url` / `normalized_url` hold the media page URL only until the job
 *    is cleaned up (expiry or deletion) — media itself is never stored in SQL.
 *  - `client_hash` is a salted SHA-256 of the client IP, used for rate limiting
 *    and never reversible to an address.
 *  - `access_token_hash` stores only a SHA-256 of the per-job bearer token; the
 *    raw token is returned to the creator once and never persisted.
 */
export const mediaJobs = pgTable(
  "media_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accessTokenHash: text("access_token_hash").notNull(),
    clientHash: text("client_hash").notNull(),

    sourceUrl: text("source_url").notNull(),
    normalizedUrl: text("normalized_url").notNull(),
    platform: text("platform").notNull(),

    /** queued | extracting | ready | downloading | processing | completed | failed | cancelled | expired */
    status: text("status").notNull().default("queued"),
    /** Coarse, user-facing stage label, e.g. "Reading page metadata". */
    stage: text("stage"),

    /** Normalized metadata + format options produced by the extractor. */
    media: jsonb("media"),
    /** Selected format option (server-validated copy, never client HTML). */
    selectedFormat: jsonb("selected_format"),
    /** Real progress snapshot: { percent, downloadedBytes, totalBytes, etaSeconds, indeterminate, stage } */
    progress: jsonb("progress"),

    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Server-side diagnostics only; never returned by the public API. */
    errorDetail: text("error_detail"),

    fileName: text("file_name"),
    storedPath: text("stored_path"),
    fileSize: integer("file_size"),
    mimeType: text("mime_type"),
    /** ffprobe-verified description of the produced file. */
    outputInfo: jsonb("output_info"),

    attempts: integer("attempts").notNull().default(0),
    workerId: text("worker_id"),
    durationMs: integer("duration_ms"),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
  },
  (table) => [
    index("media_jobs_status_idx").on(table.status),
    index("media_jobs_client_created_idx").on(table.clientHash, table.createdAt),
    index("media_jobs_expires_idx").on(table.expiresAt),
    index("media_jobs_created_idx").on(table.createdAt),
  ],
);

/**
 * Aggregated extraction/download telemetry, one row per job outcome.
 * Used for platform health reporting (`/api/v1/health/platforms`) and for
 * deciding whether an extractor update is safe to keep. No user identifiers.
 */
export const platformHealthEvents = pgTable(
  "platform_health_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    /** extract | download */
    operation: text("operation").notNull(),
    /** success | failure */
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms"),
    queueDelayMs: integer("queue_delay_ms"),
    extractorVersion: text("extractor_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("platform_health_created_idx").on(table.createdAt),
    index("platform_health_lookup_idx").on(table.platform, table.operation, table.outcome),
  ],
);

export type PlatformHealthEventRow = typeof platformHealthEvents.$inferSelect;
export type MediaJobRow = typeof mediaJobs.$inferSelect;
export type NewMediaJobRow = typeof mediaJobs.$inferInsert;
