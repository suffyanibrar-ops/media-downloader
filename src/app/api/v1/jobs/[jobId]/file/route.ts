import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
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
  const safe = fileName.slice(0, 180).toWellFormed().replace(/[\x00-\x1f\x7f/\\]/g, "_");
  const ascii = safe.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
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
  const candidate = path.resolve(row.storedPath);
  if (!candidate.startsWith(resolvedDir + path.sep)) {
    throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "stored path escapes the job directory" });
  }

  let handle: FileHandle | undefined;
  try {
    const [realDir, realFile] = await Promise.all([fs.realpath(resolvedDir), fs.realpath(candidate)]);
    if (!realFile.startsWith(realDir + path.sep)) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, { detail: "stored file symlink escapes the job directory" });
    }
    // Open before responding. The same descriptor supplies metadata and bytes,
    // so a cleanup unlink cannot turn a successful response into a missing path.
    handle = await fs.open(realFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size <= 0 || stats.size !== row.fileSize) {
      throw new AppError(ErrorCode.JOB_EXPIRED, {
        message: "This temporary file is no longer intact. Check the link again.",
        detail: "stored file does not match verified size or file type",
      });
    }
    return { row, handle, size: stats.size };
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (error instanceof AppError) throw error;
    throw new AppError(ErrorCode.JOB_EXPIRED, {
      message: "The temporary file is no longer available.",
      detail: "could not open stored file",
    });
  }
}

/** Serve authorized, verified temporary media with matching GET and HEAD ranges. */
async function serveFile(request: Request, context: Context, head: boolean) {
  const correlation = correlationId();
  let file: FileHandle | undefined;
  try {
    const { jobId } = await context.params;
    const token = jobTokenFromRequest(request, { allowQuery: true });
    const { row, handle, size } = await resolveStoredFile(jobId, token);
    file = handle;
    const fileName = row.fileName ?? `media-${row.id.slice(0, 8)}`;
    const headers: Record<string, string> = {
      "Content-Type": row.mimeType ?? "application/octet-stream",
      "Content-Disposition": contentDisposition(fileName),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Correlation-Id": correlation,
    };
    const range = parseByteRange(request.headers.get("range"), size);
    if (range === "invalid") {
      headers["Content-Range"] = `bytes */${size}`;
      headers["Content-Length"] = "0";
      return new Response(null, { status: 416, headers });
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    headers["Content-Length"] = String(end - start + 1);
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    const status = range ? 206 : 200;
    if (head) return new Response(null, { status, headers });

    const stream = handle.createReadStream({ start, end, autoClose: true });
    try {
      const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
      file = undefined; // The stream owns the descriptor, including cancellation.
      return response;
    } catch (error) {
      stream.destroy();
      throw error;
    }
  } catch (error) {
    logError(correlation, `${head ? "HEAD" : "GET"} /api/v1/jobs/{id}/file`, error);
    if (!head) return errorResponse(toAppError(error), correlation);
    return new Response(null, {
      status: toAppError(error).httpStatus,
      headers: { "Cache-Control": "no-store", "X-Correlation-Id": correlation },
    });
  } finally {
    await file?.close().catch(() => undefined);
  }
}

export async function GET(request: Request, context: Context) {
  return serveFile(request, context, false);
}

export async function HEAD(request: Request, context: Context) {
  return serveFile(request, context, true);
}
