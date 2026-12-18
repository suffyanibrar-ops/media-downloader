import path from "node:path";

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const projectRoot = process.cwd();
const runtimeDir = process.env.MEDIA_RUNTIME_DIR ?? path.join(projectRoot, ".runtime");

/**
 * Server-side configuration. Read once per process; every value can be
 * overridden with an environment variable (see .env.example).
 */
export const config = {
  projectRoot,
  runtimeDir,
  runtimeBinDir: path.join(runtimeDir, "bin"),
  pythonDepsDir: process.env.MEDIA_PYDEPS_DIR ?? path.join(runtimeDir, "pydeps"),
  servicesDir: process.env.MEDIA_SERVICES_DIR ?? path.join(projectRoot, "services"),
  pythonBin: process.env.MEDIA_PYTHON_BIN ?? "python3",

  /** Per-job temporary storage root (isolated subdirectories, never user-named). */
  storageDir: process.env.MEDIA_STORAGE_DIR ?? path.join(runtimeDir, "tmp", "jobs"),

  /** Worker */
  workerEnabled: process.env.MEDIA_WORKER_DISABLED !== "1",
  workerConcurrency: Math.min(Math.max(intEnv("MEDIA_WORKER_CONCURRENCY", 2), 1), 4),
  extractTimeoutMs: intEnv("MEDIA_EXTRACT_TIMEOUT_SECONDS", 90) * 1000,
  downloadTimeoutMs: intEnv("MEDIA_DOWNLOAD_TIMEOUT_SECONDS", 900) * 1000,
  pollIntervalMs: intEnv("MEDIA_WORKER_POLL_MS", 700),
  cleanupIntervalMs: intEnv("MEDIA_CLEANUP_INTERVAL_MS", 60_000),

  /** Job lifecycle */
  jobTtlMs: intEnv("MEDIA_JOB_TTL_SECONDS", 900) * 1000,
  maxAttempts: intEnv("MEDIA_MAX_ATTEMPTS", 2),
  // Crash-only safety net: graceful shutdown requeues immediately, so this only
  // covers a killed process (OOM, SIGKILL). 5 minutes keeps recovery prompt.
  staleJobMs: intEnv("MEDIA_STALE_JOB_SECONDS", 300) * 1000,

  /** Bounds */
  maxBodyBytes: intEnv("MEDIA_MAX_BODY_BYTES", 8 * 1024),
  maxActiveJobsPerClient: intEnv("MEDIA_MAX_ACTIVE_JOBS_PER_CLIENT", 3),
  maxJobsPerHourPerClient: intEnv("MEDIA_MAX_JOBS_PER_HOUR_PER_CLIENT", 40),
  rateLimitWindowMs: intEnv("MEDIA_RATE_LIMIT_WINDOW_SECONDS", 600) * 1000,
  rateLimitMax: intEnv("MEDIA_RATE_LIMIT_MAX", 20),
  rateLimitRetryAfterSeconds: intEnv("MEDIA_RETRY_AFTER_SECONDS", 30),
  maxActiveJobsGlobal: intEnv("MEDIA_MAX_ACTIVE_JOBS", 40),

  /** Retention: terminal job rows and health telemetry are pruned after this many days. */
  rowRetentionDays: intEnv("MEDIA_ROW_RETENTION_DAYS", 7),
  healthRetentionDays: intEnv("MEDIA_HEALTH_RETENTION_DAYS", 30),

  /** Proxy awareness — only trust forwarding headers when explicitly enabled. */
  trustProxy: process.env.TRUST_PROXY === "1",
  clientHashSalt: process.env.CLIENT_HASH_SALT ?? "media-lifter-ip-hash-v1",
} as const;

export type AppConfig = typeof config;
