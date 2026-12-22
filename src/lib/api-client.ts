import type { FormatOption, JobDto, MediaPayload, ProgressSnapshot } from "@/server/jobs";

import { apiUrl, IS_SPLIT_DEPLOYMENT } from "./api-base";

export type ApiErrorPayload = { code: string; message: string; retryable?: boolean };

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;

  constructor(payload: ApiErrorPayload, status: number) {
    super(payload.message);
    this.name = "ApiError";
    this.code = payload.code;
    this.status = status;
    this.retryable = Boolean(payload.retryable);
  }
}

async function parseJson<T>(response: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const candidate = (body as { error?: unknown } | null)?.error;
    const error =
      candidate &&
      typeof candidate === "object" &&
      typeof (candidate as ApiErrorPayload).code === "string" &&
      typeof (candidate as ApiErrorPayload).message === "string"
        ? (candidate as ApiErrorPayload)
        : null;
    if (error) throw new ApiError(error, response.status);
    // Non-JSON failures come from a proxy or an unavailable backend (a paused
    // container, a cold start that timed out, a load balancer error page).
    if (response.status === 502 || response.status === 503) {
      throw new ApiError(
        { code: "SERVICE_UNAVAILABLE", message: "The download service is temporarily unavailable. Try again in a moment.", retryable: true },
        response.status,
      );
    }
    if (response.status === 504) {
      throw new ApiError(
        { code: "TIMEOUT", message: "The download service took too long to respond.", retryable: true },
        response.status,
      );
    }
    if (response.status === 404) {
      throw new ApiError(
        { code: "JOB_NOT_FOUND", message: "We could not find that job. It may have expired and been removed." },
        response.status,
      );
    }
    throw new ApiError(
      { code: "INTERNAL_ERROR", message: `Request failed with status ${response.status}` },
      response.status,
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(
      { code: "INVALID_RESPONSE", message: "The download service returned an invalid response. Please try again.", retryable: true },
      502,
    );
  }
  return body as T;
}

/** Human message for a rejected fetch (offline, DNS failure, CORS, backend down). */
export function networkErrorMessage(): string {
  return IS_SPLIT_DEPLOYMENT
    ? "We could not reach the download service. It may be starting up or temporarily unavailable — please try again."
    : "We could not reach the server. Check your connection and try again.";
}

function authHeaders(token: string | null): HeadersInit {
  return token ? { "X-Job-Token": token } : {};
}

async function request(input: string, init?: RequestInit, timeoutMs = 10_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ApiError(
        { code: "TIMEOUT", message: "The download service took too long to respond. Please try again.", retryable: true },
        408,
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export type ProgressResponse = {
  ok: boolean;
  id: string;
  status: JobDto["status"];
  stage: string | null;
  progress: ProgressSnapshot | null;
  error: JobDto["error"];
  file: JobDto["file"];
  expiresAt: string | null;
  updatedAt: string;
};

export type Capabilities = {
  ok: boolean;
  platforms: { key: string; label: string; urlHosts: string[] }[];
  engine: {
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
  } | null;
  engineReady: boolean;
  ownerCopiesEnabled?: boolean;
  telemetryAvailable?: boolean;
  hosting?: { serverless: boolean; provider: string; apiBaseConfigured: boolean };
  limits: {
    maxHeight: number | null;
    maxDurationSeconds: number | null;
    maxFilesizeBytes: number | null;
    jobTtlSeconds: number;
    workerConcurrency: number;
  };
};

export const api = {
  async extract(url: string): Promise<{ job: JobDto; jobToken: string }> {
    const response = await request(apiUrl("/api/v1/extract"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    }, 15_000);
    return parseJson<{ job: JobDto; jobToken: string }>(response);
  },

  async getJob(jobId: string, token: string): Promise<{ job: JobDto }> {
    const response = await request(apiUrl(`/api/v1/jobs/${jobId}`), {
      headers: authHeaders(token),
      cache: "no-store",
    });
    return parseJson<{ job: JobDto }>(response);
  },

  async progress(jobId: string, token: string): Promise<ProgressResponse> {
    const response = await request(apiUrl(`/api/v1/jobs/${jobId}/progress`), {
      headers: authHeaders(token),
      cache: "no-store",
    });
    return parseJson<ProgressResponse>(response);
  },

  async startDownload(jobId: string, token: string, formatId: string): Promise<{ job: JobDto }> {
    const response = await request(apiUrl(`/api/v1/jobs/${jobId}/download`), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(token) },
      body: JSON.stringify({ formatId }),
    });
    return parseJson<{ job: JobDto }>(response);
  },

  async cancel(jobId: string, token: string): Promise<{ job: JobDto }> {
    const response = await request(apiUrl(`/api/v1/jobs/${jobId}`), {
      method: "DELETE",
      headers: authHeaders(token),
    });
    return parseJson<{ job: JobDto }>(response);
  },

  async capabilities(): Promise<Capabilities> {
    const response = await request(apiUrl("/api/capabilities"), { cache: "no-store" });
    return parseJson<Capabilities>(response);
  },

  fileUrl(jobId: string, token: string): string {
    return apiUrl(`/api/v1/jobs/${jobId}/file?token=${encodeURIComponent(token)}`);
  },
};

export type { FormatOption, JobDto, MediaPayload, ProgressSnapshot };
