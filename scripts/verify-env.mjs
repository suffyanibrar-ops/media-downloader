#!/usr/bin/env node
/**
 * Environment / configuration validator.
 *
 *   node scripts/verify-env.mjs            # warn only (never fails a dev setup)
 *   node scripts/verify-env.mjs --strict   # exit 1 on warnings (used before deploys)
 *   node scripts/verify-env.mjs --ci       # skips checks that require real infra
 *
 * Catches the mistakes that otherwise surface as confusing runtime errors after
 * deployment: a mislocated SQLITE_DATABASE_PATH, a malformed NEXT_PUBLIC_API_BASE_URL, an
 * unusable CORS origin, the in-process worker disabled with no remote backend,
 * or a missing extraction runtime.
 */
import { existsSync, accessSync, constants, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const strict = args.has("--strict");
const ci = args.has("--ci");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Minimal .env loader: local runs should be validated against the same file the
 * app reads. Real environment variables always win, so CI and hosting
 * providers keep full control.
 */
function loadDotEnv() {
  for (const name of [".env.local", ".env"]) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, "");
      if (key in process.env) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}

if (!ci) loadDotEnv();
const env = process.env;

const errors = [];
const warnings = [];
const notes = [];

const error = (message) => errors.push(message);
const warn = (message) => warnings.push(message);
const note = (message) => notes.push(message);

const isHttpUrl = (value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

/* ---------------------------------------------------------------- database */
// The job store is an embedded SQLite database: no external database service and
// no connection URL. The only thing worth validating is where the file lives.
const explicitDbPath = (env.SQLITE_DATABASE_PATH ?? "").trim();
const storageDirForDb = (env.MEDIA_STORAGE_DIR ?? "").trim();
if (explicitDbPath && !/^\//.test(explicitDbPath)) {
  warn(`SQLITE_DATABASE_PATH is relative ("${explicitDbPath}"); deployments should point at persistent storage, for example /var/lib/media/medialift.sqlite.`);
}
if (!ci && explicitDbPath) {
  try {
    accessSync(dirname(explicitDbPath), existsSync(dirname(explicitDbPath)) ? constants.W_OK : constants.F_OK);
  } catch {
    warn(`SQLITE_DATABASE_PATH parent directory does not exist yet: ${dirname(explicitDbPath)} (the app creates it at startup; make sure the volume is mounted).`);
  }
}
note(`Embedded SQLite database path: ${explicitDbPath || (storageDirForDb ? join(dirname(storageDirForDb), "medialift.sqlite") : join(root, ".runtime", "medialift.sqlite"))}`);

// Historical variable: no supported topology reads it. Fail strict deployment
// validation so operators do not think an external database is protecting data.
if (env.DATABASE_URL) {
  warn("DATABASE_URL is unused by MediaLift's embedded SQLite store; remove it from the environment.");
}

/* ------------------------------------------------------------- split deploy */
const apiBase = (env.NEXT_PUBLIC_API_BASE_URL ?? "").trim();
if (apiBase && !isHttpUrl(apiBase)) {
  error(`NEXT_PUBLIC_API_BASE_URL must be an absolute http(s) URL, got "${apiBase}".`);
} else if (apiBase) {
  note(`Split deployment: the UI calls the job API at ${apiBase}.`);
  if (env.MEDIA_WORKER_DISABLED !== "1" && env.NODE_ENV === "production") {
    warn("NEXT_PUBLIC_API_BASE_URL is set but MEDIA_WORKER_DISABLED is not 1; set it on the UI host so no local worker polls the queue.");
  }
}

const corsOrigins = (env.MEDIA_CORS_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
if (corsOrigins.length > 0) {
  const invalid = corsOrigins.filter((origin) => !isHttpUrl(origin) || new URL(origin).pathname !== "/");
  if (invalid.length > 0) {
    error(`MEDIA_CORS_ORIGINS contains values that are not bare origins: ${invalid.join(", ")}`);
  } else {
    note(`CORS allowlist: ${corsOrigins.join(", ")}`);
  }
  if (!apiBase && env.MEDIA_WORKER_DISABLED === "1") {
    note("MEDIA_CORS_ORIGINS is set on a backend that serves the UI too; that is harmless.");
  }
} else if (apiBase) {
  warn("NEXT_PUBLIC_API_BASE_URL is set but MEDIA_CORS_ORIGINS is empty on the backend; browser requests will be blocked by CORS.");
}

/* ------------------------------------------------------------------ worker */
const workerDisabled = env.MEDIA_WORKER_DISABLED === "1";
const isVercel = env.VERCEL === "1";
if (workerDisabled && !apiBase) {
  warn("MEDIA_WORKER_DISABLED=1 and no remote backend configured: jobs would never be processed on this host.");
}
if (isVercel && !apiBase) {
  warn("Running on Vercel without NEXT_PUBLIC_API_BASE_URL: serverless functions cannot run yt-dlp/FFmpeg jobs. Point the UI at a Docker backend.");
}

/* ----------------------------------------------------------------- secrets */
const salt = env.CLIENT_HASH_SALT ?? "";
if (!salt) {
  warn("CLIENT_HASH_SALT is not set; rate limiting falls back to a public default salt.");
} else if (salt.length < 16) {
  warn("CLIENT_HASH_SALT is shorter than 16 characters; use a long random value in production.");
} else if (/change-me|replace-with/i.test(salt)) {
  warn("CLIENT_HASH_SALT still contains the example placeholder value.");
}

if (env.TRUST_PROXY === "1") {
  note("TRUST_PROXY=1: X-Forwarded-For is trusted. Only enable this behind a proxy you control.");
}

/* ----------------------------------------------------------------- runtime */
const runtimeDir = resolve(root, env.MEDIA_RUNTIME_DIR ?? ".runtime");
const pydeps = resolve(root, env.MEDIA_PYDEPS_DIR ?? join(runtimeDir, "pydeps"));
const servicesDir = resolve(root, env.MEDIA_SERVICES_DIR ?? "services");
const cli = join(servicesDir, "media_core", "cli.py");
const storageDir = resolve(root, env.MEDIA_STORAGE_DIR ?? join(runtimeDir, "tmp", "jobs"));

if (!ci) {
  if (!existsSync(cli)) {
    error(`Extraction engine entrypoint missing: ${cli}`);
  }
  if (!existsSync(join(pydeps, "yt_dlp"))) {
    warn(`yt-dlp is not installed at ${pydeps}; API jobs will answer EXTRACTOR_UNAVAILABLE. Run: bash scripts/bootstrap-runtime.sh`);
  }
  const ffmpeg = env.MEDIA_FFMPEG_PATH || join(runtimeDir, "bin", "ffmpeg");
  const ffprobe = env.MEDIA_FFPROBE_PATH || join(runtimeDir, "bin", "ffprobe");
  if (!existsSync(ffmpeg)) {
    warn(`FFmpeg not found at ${ffmpeg}; readiness and verified downloads require it (pass MEDIA_FFMPEG_PATH or run the bootstrap script).`);
  }
  if (!existsSync(ffprobe)) {
    warn(`ffprobe not found at ${ffprobe}; readiness and verified downloads require it (pass MEDIA_FFPROBE_PATH or run the bootstrap script).`);
  }
  try {
    accessSync(dirname(storageDir), constants.W_OK);
  } catch {
    warn(`Temporary storage parent is not writable: ${dirname(storageDir)}`);
  }
  if (env.MEDIA_JS_RUNTIME && !["node", "deno"].includes(env.MEDIA_JS_RUNTIME)) {
    warn(`MEDIA_JS_RUNTIME="${env.MEDIA_JS_RUNTIME}" is unusual; supported values are node (>=22) and deno (>=2.3).`);
  }
}

/* ------------------------------------------------------------------ report */
const line = "─".repeat(64);
console.log(line);
console.log("MediaLift configuration check");
console.log(line);
if (notes.length > 0) {
  console.log("\nInfo:");
  for (const message of notes) console.log(`  • ${message}`);
}
if (warnings.length > 0) {
  console.log("\nWarnings:");
  for (const message of warnings) console.log(`  ! ${message}`);
}
if (errors.length > 0) {
  console.log("\nErrors:");
  for (const message of errors) console.log(`  x ${message}`);
}
if (notes.length + warnings.length + errors.length === 0) {
  console.log("\nNo problems found.");
}
console.log(
  `\nSummary: ${errors.length} error(s), ${warnings.length} warning(s), ${notes.length} note(s)${strict ? " (strict)" : ""}`,
);
console.log(line);

if (errors.length > 0) process.exit(1);
if (strict && warnings.length > 0) process.exit(1);
