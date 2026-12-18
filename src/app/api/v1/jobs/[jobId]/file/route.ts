import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import { AppError, ErrorCode, toAppError } from "@/server/errors";
import { correlationId, errorResponse, jobTokenFromRequest, logError } from "@/server/http";
import { getAuthorizedJob, jobDir } from "@/server/jobs";
import { parseByteRange } from "@/lib/range";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

async function resolveStoredFile(jobId: string, token: string | null) {
  const row = await getAuthorizedJob(jobId, token);

  if (row.status !== "completed" || !row.storedPath) {
    throw new AppError(ErrorCode.JOB_STATE_CONFLICT, {
      message: "This file is not available yet.",
      detail: `file requested while job is ${row.status}`,
    });
  }
  if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
    throw new AppError(ErrorCode.JOB_EXPIRED);
  }

  const resolvedDir = path.resolve(jobDir(row.id));
  const resolvedFile = path.resolve(row.storedPath);
  if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "stored path escapes the job directory" });
  }

  let stats;
  try {
    stats = await fs.stat(resolvedFile);
  } catch {
    throw new AppError(ErrorCode.JOB_EXPIRED, {
      message: "The temporary file has already been removed.",
      detail: "stored file missing on disk",
    });
  }
  if (!stats.isFile() || stats.size === 0) {
    throw new AppError(ErrorCode.JOB_EXPIRED, { detail: "stored file is empty or not a regular file" });
  }

  return { row, resolvedFile, stats };
}

/**
 * GET /api/v1/jobs/{job_id}/file
 * Streams a completed file to an authorized requester while it is still
 * available. Supports single-range requests so large files can resume. The
 * per-job token is accepted as a header, or as `?token=` (query tokens are
 * allowed for this endpoint only, because navigations cannot set headers).
 */
export async function GET(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const token = jobTokenFromRequest(request, { allowQuery: true });
    const { row, resolvedFile, stats } = await resolveStoredFile(jobId, token);

    const fileName = row.fileName ?? `media-${row.id.slice(0, 8)}`;
    const baseHeaders: Record<string, string> = {
      "Content-Type": row.mimeType ?? "application/octet-stream",
      "Content-Disposition": contentDisposition(fileName),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Correlation-Id": correlation,
    };

    const range = parseByteRange(request.headers.get("range"), stats.size);
    if (range === "invalid") {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${stats.size}`,
          "Content-Length": "0",
        },
      });
    }

    const stream = Readable.toWeb(
      range
        ? createReadStream(resolvedFile, { start: range.start, end: range.end })
        : createReadStream(resolvedFile),
    ) as ReadableStream<Uint8Array>;

    return new Response(stream, {
      status: range ? 206 : 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(range ? range.end - range.start + 1 : stats.size),
        ...(range ? { "Content-Range": `bytes ${range.start}-${range.end}/${stats.size}` } : {}),
      },
    });
  } catch (error) {
    logError(correlation, "GET /api/v1/jobs/{id}/file", error);
    return errorResponse(toAppError(error), correlation);
  }
}

/** HEAD: same authorization and headers as GET, without a body. */
export async function HEAD(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const token = jobTokenFromRequest(request, { allowQuery: true });
    const { row, stats } = await resolveStoredFile(jobId, token);
    const fileName = row.fileName ?? `media-${row.id.slice(0, 8)}`;
    return new Response(null, {
      status: 200,
      headers: {
        "Content-Type": row.mimeType ?? "application/octet-stream",
        "Content-Disposition": contentDisposition(fileName),
        "Content-Length": String(stats.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
        "X-Correlation-Id": correlation,
      },
    });
  } catch (error) {
    logError(correlation, "HEAD /api/v1/jobs/{id}/file", error);
    return new Response(null, { status: toAppError(error).httpStatus });
  }
}
