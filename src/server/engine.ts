import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { config } from "./config";
import { AppError, ErrorCode, isErrorCode } from "./errors";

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
    MEDIA_JS_RUNTIME: "node",
    MEDIA_NODE_PATH: process.execPath,
    MEDIA_MAX_HEIGHT: process.env.MEDIA_MAX_HEIGHT ?? "2160",
    MEDIA_MAX_DURATION_SECONDS: process.env.MEDIA_MAX_DURATION_SECONDS ?? "3600",
    MEDIA_MAX_FILESIZE_BYTES: process.env.MEDIA_MAX_FILESIZE_BYTES ?? String(1024 * 1024 * 1500),
    MEDIA_MAX_PLAYLIST_ITEMS: process.env.MEDIA_MAX_PLAYLIST_ITEMS ?? "12",
    MEDIA_EXTRA_HOSTS: process.env.MEDIA_EXTRA_HOSTS ?? "",
  };
  const ffmpeg = path.join(config.runtimeBinDir, "ffmpeg");
  const ffprobe = path.join(config.runtimeBinDir, "ffprobe");
  if (existsSync(ffmpeg)) env.MEDIA_FFMPEG_PATH = process.env.MEDIA_FFMPEG_PATH ?? ffmpeg;
  if (existsSync(ffprobe)) env.MEDIA_FFPROBE_PATH = process.env.MEDIA_FFPROBE_PATH ?? ffprobe;
  return env;
}

function mapCliError(error: NonNullable<CliEnvelope["error"]>): AppError {
  const code = isErrorCode(error.code) ? error.code : ErrorCode.EXTRACTOR_FAILURE;
  return new AppError(code, {
    message: error.message ?? undefined,
    detail: error.detail ?? "no detail from engine",
    retryable: Boolean(error.retryable),
  });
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
}> {
  return new Promise((resolve, reject) => {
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
    let progressOffset = 0;
    let progressBuffer = "";

    const cleanup = () => {
      if (progressTimer) clearInterval(progressTimer);
      clearTimeout(timeoutTimer);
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

    const timeoutTimer = setTimeout(() => {
      kill();
      finish(() => reject(new AppError(ErrorCode.TIMEOUT, { detail: `engine timed out after ${timeoutMs}ms` })));
    }, timeoutMs);

    const onAbort = () => {
      kill();
      finish(() => reject(new AppError(ErrorCode.JOB_CANCELLED, { detail: "cancelled by client" })));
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
        void (async () => {
          try {
            const stat = await fs.stat(progressFile);
            if (stat.size <= progressOffset) return;
            const handle = await fs.open(progressFile, "r");
            try {
              const length = stat.size - progressOffset;
              const buffer = Buffer.alloc(length);
              await handle.read(buffer, 0, length, progressOffset);
              progressOffset = stat.size;
              progressBuffer += buffer.toString("utf8");
              const lines = progressBuffer.split("\n");
              progressBuffer = lines.pop() ?? "";
              for (const line of lines) {
                if (!line.trim()) continue;
                try {
                  onProgress(JSON.parse(line) as ProgressEvent);
                } catch {
                  /* ignore malformed progress line */
                }
              }
            } finally {
              await handle.close();
            }
          } catch {
            /* progress file not created yet */
          }
        })();
      }, 350);
    }

    child.on("error", (error) => {
      finish(() =>
        reject(
          new AppError(ErrorCode.EXTRACTOR_UNAVAILABLE, {
            message: "The media engine could not be started on this server.",
            detail: `${error.message}. Run scripts/bootstrap-runtime.sh to install the runtime.`,
          }),
        ),
      );
    });

    child.on("close", (code, exitSignal) => {
      finish(() => resolve({ stdout: `${stdout}\n${stderr}`, stderr: `${stderr}` }));
      if (code === null && exitSignal) {
        // killed - timeout/abort handlers already rejected
      }
    });
  });
}

async function readEnvelope(resultFile: string, fallbackOutput: string): Promise<CliEnvelope> {
  try {
    const raw = await fs.readFile(resultFile, "utf8");
    return JSON.parse(raw) as CliEnvelope;
  } catch {
    const tail = fallbackOutput.trim().slice(-1500);
    return {
      ok: false,
      error: {
        code: ErrorCode.EXTRACTOR_FAILURE,
        message: "The media engine stopped unexpectedly.",
        detail: tail || "engine produced no result file",
      },
    };
  }
}

export type ExtractedMedia = Record<string, unknown>;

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
  if (!envelope.ok || !envelope.data) {
    throw mapCliError(envelope.error ?? {});
  }
  return envelope.data as ExtractedMedia;
}

export type DownloadResult = {
  storedPath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  outputInfo: Record<string, unknown>;
  container: string;
};

export async function downloadMedia(options: {
  url: string;
  optionId: string;
  itemIndex: number | null;
  jobDir: string;
  resultFile: string;
  progressFile: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (event: ProgressEvent) => void;
}): Promise<DownloadResult> {
  await fs.rm(options.resultFile, { force: true });
  await fs.rm(options.progressFile, { force: true });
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
  const output = await runCli({
    args,
    timeoutMs: options.timeoutMs ?? config.downloadTimeoutMs,
    signal: options.signal,
    progressFile: options.progressFile,
    onProgress: options.onProgress,
  });
  const envelope = await readEnvelope(options.resultFile, `${output.stdout}\n${output.stderr}`);
  if (!envelope.ok || !envelope.data) {
    throw mapCliError(envelope.error ?? {});
  }
  return envelope.data as DownloadResult;
}

export type EngineCapabilities = {
  engine: string;
  engineVersion: string | null;
  ejsVersion: string | null;
  ffmpeg: boolean;
  ffprobe: boolean;
  jsRuntime: string | null;
  maxHeight: number;
  maxDurationSeconds: number;
  maxFilesizeBytes: number;
  maxPlaylistItems: number;
  extraHostsEnabled: number;
  /** True when curl_cffi is installed (enables extractor impersonation). */
  impersonation: boolean;
  /** Maintained yt-dlp extractor availability per platform. */
  platformExtractors: Record<string, { extractorKeys: string[]; available: boolean | null; resolvedKeys: string[] }> | null;
};

let capabilityCache: { value: EngineCapabilities; expiresAt: number } | null = null;

/** Engine diagnostics (cached briefly). Never exposes server filesystem paths. */
export async function engineCapabilities(): Promise<EngineCapabilities | null> {
  if (capabilityCache && capabilityCache.expiresAt > Date.now()) return capabilityCache.value;
  const tempFile = path.join(config.runtimeDir, `capabilities-${process.pid}.json`);
  try {
    const output = await runCli({
      args: ["capabilities", "--result-file", tempFile],
      timeoutMs: 20_000,
    });
    const envelope = await readEnvelope(tempFile, output.stdout);
    if (!envelope.ok || !envelope.data) return null;
    const value = envelope.data as EngineCapabilities;
    capabilityCache = { value, expiresAt: Date.now() + 60_000 };
    return value;
  } catch {
    return null;
  } finally {
    await fs.rm(tempFile, { force: true });
  }
}
