import path from "node:path";

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  // parseInt("10junk") and negative timeouts previously produced surprising,
  // unsafe behavior. Accept decimal integers only and clamp operational bounds.
  if (!/^-?\d+$/.test(raw)) {
    console.warn(`[media] invalid ${name}=${JSON.stringify(raw)}; using ${fallback}`);
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    console.warn(`[media] invalid ${name}; using ${fallback}`);
    return fallback;
  }
  const bounded = Math.min(Math.max(parsed, min), max);
  if (bounded !== parsed) console.warn(`[media] ${name} clamped from ${parsed} to ${bounded}`);
  return bounded;
}

const projectRoot = process.cwd();
const absolutePath = (value: string | undefined, fallback: string): string =>
  path.resolve(/*turbopackIgnore: true*/ projectRoot, value?.trim() || fallback);

const runtimeDir = absolutePath(process.env.MEDIA_RUNTIME_DIR, path.join(projectRoot, ".runtime"));

/**
 * Server-side configuration. Read once per process; every value can be
 * overridden with an environment variable (see .env.example). Paths are
 * absolute because the engine subprocess has a different working directory.
 */
export const config = {
  projectRoot,
  runtimeDir,
  runtimeBinDir: path.join(runtimeDir, "bin"),
  pythonDepsDir: absolutePath(process.env.MEDIA_PYDEPS_DIR, path.join(runtimeDir, "pydeps")),
  servicesDir: absolutePath(process.env.MEDIA_SERVICES_DIR, path.join(projectRoot, "services")),
  pythonBin: process.env.MEDIA_PYTHON_BIN?.trim() || "python3",

  /** Per-job temporary storage root (isolated subdirectories, never user-named). */
  storageDir: absolutePath(process.env.MEDIA_STORAGE_DIR, path.join(runtimeDir, "tmp", "jobs")),

  /** Worker */
  workerEnabled: process.env.MEDIA_WORKER_DISABLED !== "1",
  workerConcurrency: intEnv("MEDIA_WORKER_CONCURRENCY", 2, 1, 4),
  extractTimeoutMs: intEnv("MEDIA_EXTRACT_TIMEOUT_SECONDS", 90, 1, 3_600) * 1000,
  downloadTimeoutMs: intEnv("MEDIA_DOWNLOAD_TIMEOUT_SECONDS", 900, 1, 86_400) * 1000,
  pollIntervalMs: intEnv("MEDIA_WORKER_POLL_MS", 700, 50, 60_000),
  cleanupIntervalMs: intEnv("MEDIA_CLEANUP_INTERVAL_MS", 60_000, 1_000, 86_400_000),

  /** Job lifecycle */
  jobTtlMs: intEnv("MEDIA_JOB_TTL_SECONDS", 900, 1, 604_800) * 1000,
  maxAttempts: intEnv("MEDIA_MAX_ATTEMPTS", 2, 1, 10),
  /** Durable per-attempt backoff; rate limits use a separate, longer policy. */
  retryBaseMs: intEnv("MEDIA_RETRY_BASE_MS", 2_000, 100, 3_600_000),
  retryMaxMs: intEnv("MEDIA_RETRY_MAX_MS", 60_000, 1_000, 3_600_000),
  rateLimitRetryBaseMs: intEnv("MEDIA_RATE_LIMIT_RETRY_BASE_MS", 60_000, 1_000, 3_600_000),
  rateLimitRetryMaxMs: intEnv("MEDIA_RATE_LIMIT_RETRY_MAX_MS", 300_000, 1_000, 3_600_000),
  // Crash-only safety net: graceful shutdown requeues immediately, so this only
  // covers a killed process (OOM, SIGKILL).
  staleJobMs: intEnv("MEDIA_STALE_JOB_SECONDS", 300, 1, 86_400) * 1000,

  /** Bounds */
  maxBodyBytes: intEnv("MEDIA_MAX_BODY_BYTES", 8 * 1024, 128, 1024 * 1024),
  maxActiveJobsPerClient: intEnv("MEDIA_MAX_ACTIVE_JOBS_PER_CLIENT", 3, 1, 1_000),
  maxJobsPerHourPerClient: intEnv("MEDIA_MAX_JOBS_PER_HOUR_PER_CLIENT", 40, 1, 100_000),
  rateLimitWindowMs: intEnv("MEDIA_RATE_LIMIT_WINDOW_SECONDS", 600, 1, 86_400) * 1000,
  rateLimitMax: intEnv("MEDIA_RATE_LIMIT_MAX", 20, 1, 100_000),
  rateLimitRetryAfterSeconds: intEnv("MEDIA_RETRY_AFTER_SECONDS", 30, 0, 3_600),
  maxActiveJobsGlobal: intEnv("MEDIA_MAX_ACTIVE_JOBS", 40, 1, 100_000),

  /** Retention: terminal job rows and health telemetry are pruned after this many days. */
  rowRetentionDays: intEnv("MEDIA_ROW_RETENTION_DAYS", 7, 1, 3_650),
  healthRetentionDays: intEnv("MEDIA_HEALTH_RETENTION_DAYS", 30, 1, 3_650),

  /** Proxy awareness — only trust forwarding headers when explicitly enabled. */
  trustProxy: process.env.TRUST_PROXY === "1",
  clientHashSalt: process.env.CLIENT_HASH_SALT ?? "media-lifter-ip-hash-v1",
} as const;

export type AppConfig = typeof config;
