import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";

import { config } from "./config";
import { AppError, ErrorCode, isErrorCode } from "./errors";
import {
  parseDownloadResult,
  parseEngineCapabilities,
  parseMediaPayload,
  parseDownloadOption,
  type DownloadResult,
  type EngineCapabilities,
} from "./media-validation";
import type { PrivateFormatOption, PrivateMediaPayload } from "./jobs";

export type { DownloadResult, EngineCapabilities } from "./media-validation";
export { hasReadyEngine } from "./media-validation";

export type ProgressEvent = {
  stage?: string;
  percent?: number | null;
  downloadedBytes?: number;
  totalBytes?: number | null;
  indeterminate?: boolean;
  detail?: string;
};

type CliEnvelope = {
  ok: boolean;
  data?: unknown;
  error?: {
    code?: string;
    message?: string;
    detail?: string;
    retryable?: boolean;
  };
};

/**
 * PIDs of running engine processes. Each child is spawned detached so it leads
 * its own process group: killing the group also terminates FFmpeg grandchildren
 * that would otherwise survive a cancelled or timed-out job.
 */
const activeChildren = new Set<number>();

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** Terminate every running engine process (called on process exit). */
export function killAllChildren(): void {
  for (const pid of activeChildren) killProcessGroup(pid);
  activeChildren.clear();
}

process.once("exit", killAllChildren);

/**
 * Egress-proxy variables forwarded from the parent process. The engine child is
 * spawned with a scrubbed environment, so a deployment that reaches the network
 * through an outbound proxy (common in CI, corporate and locked-down hosts) would
 * otherwise see every extractor fetch hang and time out. yt-dlp, its HTTP stack
 * and curl-cffi all honour these standard variables.
 */
const PROXY_ENV_VARS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "FTP_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "ftp_proxy",
] as const;

function engineEnv(): Record<string, string> {
  const nodeBinDir = path.dirname(process.execPath);
  const env: Record<string, string> = {
    NODE_ENV: process.env.NODE_ENV === "development" ? "development" : "production",
    PATH: [config.runtimeBinDir, nodeBinDir, process.env.PATH ?? ""].filter(Boolean).join(path.delimiter),
    PYTHONPATH: [config.servicesDir, config.pythonDepsDir, process.env.PYTHONPATH ?? ""]
      .filter(Boolean)
      .join(path.delimiter),
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    MEDIA_RUNTIME_DIR: config.runtimeDir,
    MEDIA_STORAGE_DIR: config.storageDir,
    MEDIA_JS_RUNTIME: process.env.MEDIA_JS_RUNTIME ?? "node",
    MEDIA_JS_RUNTIME_PATH: process.env.MEDIA_JS_RUNTIME_PATH ?? "",
    MEDIA_NODE_PATH: process.env.MEDIA_NODE_PATH ?? process.execPath,
    MEDIA_DENO_PATH: process.env.MEDIA_DENO_PATH ?? "",
    MEDIA_MAX_HEIGHT: process.env.MEDIA_MAX_HEIGHT ?? "2160",
    MEDIA_MAX_DURATION_SECONDS: process.env.MEDIA_MAX_DURATION_SECONDS ?? "3600",
    MEDIA_MAX_FILESIZE_BYTES: process.env.MEDIA_MAX_FILESIZE_BYTES ?? String(1024 * 1024 * 1500),
    MEDIA_MAX_PLAYLIST_ITEMS: process.env.MEDIA_MAX_PLAYLIST_ITEMS ?? "12",
    MEDIA_SOCKET_TIMEOUT_SECONDS: process.env.MEDIA_SOCKET_TIMEOUT_SECONDS ?? "20",
    MEDIA_MERGE_TIMEOUT_SECONDS: process.env.MEDIA_MERGE_TIMEOUT_SECONDS ?? "300",
    MEDIA_YTDLP_RETRIES: process.env.MEDIA_YTDLP_RETRIES ?? "2",
    MEDIA_YTDLP_EXTRACTOR_RETRIES: process.env.MEDIA_YTDLP_EXTRACTOR_RETRIES ?? "1",
    MEDIA_YTDLP_FRAGMENT_RETRIES: process.env.MEDIA_YTDLP_FRAGMENT_RETRIES ?? "3",
    MEDIA_EXTRA_HOSTS: process.env.MEDIA_EXTRA_HOSTS ?? "",
  };
  const ffmpeg = path.join(config.runtimeBinDir, "ffmpeg");
  const ffprobe = path.join(config.runtimeBinDir, "ffprobe");
  // Explicit operator paths must survive even when no vendored binary exists.
  env.MEDIA_FFMPEG_PATH = process.env.MEDIA_FFMPEG_PATH ?? (existsSync(ffmpeg) ? ffmpeg : "");
  env.MEDIA_FFPROBE_PATH = process.env.MEDIA_FFPROBE_PATH ?? (existsSync(ffprobe) ? ffprobe : "");
  // Forward egress-proxy configuration so extractors can reach the network.
  for (const name of PROXY_ENV_VARS) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

function mapCliError(error: NonNullable<CliEnvelope["error"]>): AppError {
  const code = isErrorCode(error.code) ? error.code : ErrorCode.EXTRACTOR_FAILURE;
  return new AppError(code, {
    message: typeof error.message === "string" && error.message.trim() ? error.message : undefined,
    detail: typeof error.detail === "string" && error.detail.trim() ? error.detail : "no detail from engine",
    retryable: error.retryable === true,
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

type RunOptions = {
  args: string[];
  timeoutMs: number;
  signal?: AbortSignal;
  progressFile?: string;
  onProgress?: (event: ProgressEvent) => void;
};

/** Spawn the Python engine. Argument arrays only — never a shell. */
async function runCli({ args, timeoutMs, signal, progressFile, onProgress }: RunOptions): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number | null;
}> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError(ErrorCode.JOB_CANCELLED, { detail: "cancelled before engine start" }));
      return;
    }
    const child = spawn(config.pythonBin, ["-m", "media_core.cli", ...args], {
      env: engineEnv() as unknown as NodeJS.ProcessEnv,
      cwd: config.servicesDir,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
      // Detached: own process group, so grandchildren (FFmpeg) can be killed too.
      detached: true,
    });
    if (child.pid) activeChildren.add(child.pid);

    let stdout = "";
    let stderr = "";
    let settled = false;
    let progressTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let progressOffset = 0;
    let progressBuffer = "";
    let progressReading = false;
    let terminationError: AppError | null = null;

    const cleanup = () => {
      if (progressTimer) clearInterval(progressTimer);
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener("abort", onAbort);
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (child.pid) activeChildren.delete(child.pid);
      fn();
    };

    const kill = () => {
      if (child.pid) {
        killProcessGroup(child.pid);
        activeChildren.delete(child.pid);
      }
    };

    const terminate = (error: AppError) => {
      if (settled || terminationError) return;
      terminationError = error;
      kill();
      // Normally `close` follows SIGKILL immediately. Keep a bounded fallback so
      // a broken child can never leave its job pending forever. Waiting for the
      // close also means workers never delete files under a running process.
      killTimer = setTimeout(() => finish(() => reject(error)), 2_000);
    };

    const timeoutTimer = setTimeout(
      () => terminate(new AppError(ErrorCode.TIMEOUT, { detail: `engine timed out after ${timeoutMs}ms`, retryable: true })),
      timeoutMs,
    );

    const onAbort = () => {
      terminate(new AppError(ErrorCode.JOB_CANCELLED, { detail: "cancelled by client" }));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.length > 2000) stdout = stdout.slice(-2000);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });

    if (progressFile && onProgress) {
      progressTimer = setInterval(() => {
        if (progressReading || settled) return;
        progressReading = true;
        void (async () => {
          let handle: FileHandle | undefined;
          try {
            handle = await fs.open(progressFile, "r");
            const stat = await handle.stat();
            if (stat.size < progressOffset) {
              // The engine restarted its progress file within this attempt.
              progressOffset = 0;
              progressBuffer = "";
            }
            if (stat.size === progressOffset || settled) return;
            const length = stat.size - progressOffset;
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, progressOffset);
            if (bytesRead === 0 || settled) return;
            progressOffset += bytesRead;
            progressBuffer += buffer.subarray(0, bytesRead).toString("utf8");
            const lines = progressBuffer.split("\n");
            progressBuffer = lines.pop() ?? "";
            // A malformed producer must not grow memory without bound.
            if (progressBuffer.length > 64 * 1024) progressBuffer = "";
            for (const line of lines) {
              if (!line.trim() || settled) continue;
              try {
                const event: unknown = JSON.parse(line);
                if (isObject(event)) onProgress(event as ProgressEvent);
              } catch {
                /* ignore malformed progress line */
              }
            }
          } catch {
            /* progress file not created yet or temporarily unavailable */
          } finally {
            await handle?.close().catch(() => undefined);
            progressReading = false;
          }
        })();
      }, 350);
    }

    child.on("error", (error) => {
      finish(() =>
        reject(
          terminationError ??
            new AppError(ErrorCode.EXTRACTOR_UNAVAILABLE, {
              message: "The media engine could not be started on this server.",
              detail: `${error.message}. Run scripts/bootstrap-runtime.sh to install the runtime.`,
            }),
        ),
      );
    });

    child.on("close", (code) => {
      finish(() => {
        if (terminationError) {
          reject(terminationError);
          return;
        }
        resolve({ stdout: `${stdout}\n${stderr}`, stderr: `${stderr}`, exitCode: code });
      });
    });
  });
}

async function readEnvelope(resultFile: string, fallbackOutput: string): Promise<CliEnvelope> {
  try {
    const raw = await fs.readFile(resultFile, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || typeof parsed.ok !== "boolean") throw new Error("invalid engine envelope");
    return parsed as CliEnvelope;
  } catch {
    const tail = fallbackOutput.trim().slice(-1500);
    return {
      ok: false,
      error: {
        code: ErrorCode.EXTRACTOR_FAILURE,
        message: "The media engine stopped unexpectedly.",
        detail: tail || "engine produced no valid result file",
        retryable: true,
      },
    };
  }
}

function envelopeData(envelope: CliEnvelope, exitCode: number | null): Record<string, unknown> {
  if (!envelope.ok) throw mapCliError(envelope.error ?? {});
  if (exitCode !== 0) {
    throw new AppError(ErrorCode.EXTRACTOR_FAILURE, {
      message: "The media engine stopped unexpectedly.",
      detail: `engine exited with code ${String(exitCode)} despite a success envelope`,
      retryable: true,
    });
  }
  if (!isObject(envelope.data)) {
    throw new AppError(ErrorCode.EXTRACTOR_FAILURE, {
      detail: "engine success envelope did not contain an object",
      retryable: true,
    });
  }
  return envelope.data;
}

export type ExtractedMedia = PrivateMediaPayload;

export async function extractMedia(
  url: string,
  options: { resultFile: string; signal?: AbortSignal; timeoutMs?: number },
): Promise<ExtractedMedia> {
  await fs.rm(options.resultFile, { force: true });
  const output = await runCli({
    args: ["extract", "--url", url, "--result-file", options.resultFile],
    timeoutMs: options.timeoutMs ?? config.extractTimeoutMs,
    signal: options.signal,
  });
  const envelope = await readEnvelope(options.resultFile, `${output.stdout}\n${output.stderr}`);
  return parseMediaPayload(envelopeData(envelope, output.exitCode));
}

async function writeDirectOptionFile(filePath: string, option: PrivateFormatOption): Promise<void> {
  const handle = await fs.open(filePath, "wx", 0o600);
  try {
    // FileHandle.chmod avoids a path-replacement race and overrides restrictive umasks.
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify(option), "utf8");
  } finally {
    await handle.close();
  }
}

export async function downloadMedia(options: {
  url: string;
  optionId: string;
  selectedOption?: unknown;
  itemIndex: number | null;
  jobDir: string;
  resultFile: string;
  progressFile: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
}): Promise<DownloadResult> {
  const directOptionFile = path.join(options.jobDir, "direct-option.json");
  await fs.rm(options.resultFile, { force: true });
  await fs.rm(options.progressFile, { force: true });
  await fs.rm(directOptionFile, { force: true });
  try {
    const selected = options.selectedOption === undefined
      ? null
      : parseDownloadOption(options.selectedOption, {
          optionId: options.optionId,
          itemIndex: options.itemIndex,
        });
    const args = [
      "download",
      "--url",
      options.url,
      "--option-id",
      options.optionId,
      "--job-dir",
      options.jobDir,
      "--result-file",
      options.resultFile,
      "--progress-file",
      options.progressFile,
    ];
    if (options.itemIndex !== null && Number.isInteger(options.itemIndex) && options.itemIndex >= 0) {
      args.push("--item-index", String(options.itemIndex));
    }
    if (selected?.directSource) {
      await writeDirectOptionFile(directOptionFile, selected);
      args.push("--direct-option-file", directOptionFile);
    }
    const output = await runCli({
      args,
      timeoutMs: options.timeoutMs ?? config.downloadTimeoutMs,
      signal: options.signal,
      progressFile: options.progressFile,
      onProgress: options.onProgress,
    });
    const envelope = await readEnvelope(options.resultFile, `${output.stdout}\n${output.stderr}`);
    const data = envelopeData(envelope, output.exitCode);
    return parseDownloadResult(data);
  } finally {
    await fs.rm(directOptionFile, { force: true });
  }
}

let capabilityCache: { value: EngineCapabilities; expiresAt: number } | null = null;
let capabilityRequest: Promise<EngineCapabilities | null> | null = null;

async function loadCapabilities(): Promise<EngineCapabilities | null> {
  // Unique names allow independent processes/tests to run without sharing or
  // deleting each other's result files.
  const tempFile = path.join(config.runtimeDir, `capabilities-${process.pid}-${randomUUID()}.json`);
  try {
    const output = await runCli({
      args: ["capabilities", "--result-file", tempFile],
      timeoutMs: 20_000,
    });
    const envelope = await readEnvelope(tempFile, output.stdout);
    const data = envelopeData(envelope, output.exitCode);
    const value = parseEngineCapabilities(data);
    capabilityCache = { value, expiresAt: Date.now() + 60_000 };
    return value;
  } catch {
    return null;
  } finally {
    await fs.rm(tempFile, { force: true });
  }
}

/** Engine diagnostics (cached and de-duplicated). Never exposes filesystem paths. */
export async function engineCapabilities(): Promise<EngineCapabilities | null> {
  if (capabilityCache && capabilityCache.expiresAt > Date.now()) return capabilityCache.value;
  if (!capabilityRequest) {
    capabilityRequest = loadCapabilities().finally(() => {
      capabilityRequest = null;
    });
  }
  return capabilityRequest;
}
