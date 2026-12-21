import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { config } from "./config";
import { sanitizeDiagnostic } from "./diagnostics";
import { AppError, ErrorCode, toAppError } from "./errors";

export type ApiMeta = {
  jobId?: string;
  status?: string;
};

export function correlationId(): string {
  return randomUUID();
}

export function jsonResponse<T>(data: T, init?: { status?: number; headers?: HeadersInit }): Response {
  return Response.json(data, {
    status: init?.status ?? 200,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...init?.headers,
    },
  });
}

export function errorResponse(error: AppError, correlation: string): Response {
  const headers: Record<string, string> = {};
  if (error.httpStatus === 429 || error.code === ErrorCode.QUEUE_OVERLOAD) {
    headers["Retry-After"] = String(config.rateLimitRetryAfterSeconds);
  }
  return jsonResponse(
    {
      ok: false,
      error: {
        code: error.code,
        message: error.userMessage,
        retryable: error.retryable,
      },
      correlationId: correlation,
    },
    { status: error.httpStatus, headers },
  );
}

/**
 * Log server-side diagnostics without leaking them to the client.
 * Known failure classes (missing database, unreachable database, handled job
 * errors) are logged with their code; anything else is logged as unexpected
 * with the original error for the operator.
 */
export function logError(correlation: string, context: string, error: unknown): void {
  const appError = toAppError(error);
  const classified = error instanceof AppError || appError.code !== ErrorCode.INTERNAL_ERROR;
  if (classified) {
    console.error(
      `[media] ${correlation} ${context} code=${appError.code} retryable=${appError.retryable} :: ${appError.userMessage}`,
      appError.detail ? `\n  detail: ${sanitizeDiagnostic(appError.detail, 1500)}` : "",
    );
    return;
  }
  console.error(
    `[media] ${correlation} ${context} unexpected :: ${sanitizeDiagnostic(appError.detail || appError.userMessage, 1500)}`,
  );
}

export function clientIp(request: Request): string {
  if (config.trustProxy) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = request.headers.get("x-real-ip");
    if (realIp) return realIp.trim();
  }
  return "local";
}

export function clientHash(request: Request): string {
  return createHash("sha256").update(`${config.clientHashSalt}:${clientIp(request)}`).digest("hex");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json" && !/^application\/[a-z0-9.-]+\+json$/.test(contentType)) {
    throw new AppError(ErrorCode.INVALID_URL, { message: "Send the request body as application/json." });
  }
  const encoding = request.headers.get("content-encoding")?.trim().toLowerCase();
  if (encoding && encoding !== "identity") {
    throw new AppError(ErrorCode.INVALID_URL, { message: "Compressed request bodies are not supported." });
  }

  const lengthHeader = request.headers.get("content-length");
  if (lengthHeader) {
    if (!/^\d+$/.test(lengthHeader.trim())) {
      throw new AppError(ErrorCode.INVALID_URL, { message: "Invalid Content-Length header." });
    }
    if (Number(lengthHeader) > config.maxBodyBytes) {
      throw new AppError(ErrorCode.INVALID_URL, { message: "Request body is too large." });
    }
  }

  // Enforce the limit while reading. request.text() would buffer an arbitrarily
  // large chunked body before we got a chance to reject it.
  const chunks: Buffer[] = [];
  let total = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > config.maxBodyBytes) {
          await reader.cancel().catch(() => undefined);
          throw new AppError(ErrorCode.INVALID_URL, { message: "Request body is too large." });
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
  }

  const raw = Buffer.concat(chunks, total).toString("utf8");
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AppError(ErrorCode.INVALID_URL, { message: "Request body must be a JSON object." });
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.INVALID_URL, { message: "Request body must be valid JSON." });
  }
}

/**
 * Extract the per-job bearer token.
 *
 * Query-string tokens are accepted ONLY for the file endpoint (browsers cannot
 * attach headers to a navigation download). Every other job call must use the
 * `X-Job-Token` header so tokens stay out of URLs, logs and referrers.
 */
export function jobTokenFromRequest(
  request: Request,
  options: { allowQuery?: boolean } = {},
): string | null {
  const header = request.headers.get("x-job-token");
  if (header && header.trim()) return header.trim();
  if (!options.allowQuery) return null;
  const url = new URL(request.url);
  const query = url.searchParams.get("token");
  if (query && query.trim()) return query.trim();
  return null;
}
