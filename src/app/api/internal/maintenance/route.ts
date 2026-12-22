import { desc, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaJobs } from "@/db/schema";
import { AppError, ErrorCode, toAppError } from "@/server/errors";
import { constantTimeEquals, correlationId, errorResponse, jsonResponse, logError, sha256 } from "@/server/http";
import { runCleanup } from "@/server/worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/internal/maintenance
 *
 * Ops-only maintenance tick (crash recovery, expiry, cleanup, retention),
 * guarded by MEDIA_MAINTENANCE_TOKEN. Intended for an external scheduler in
 * production; the in-process worker also runs the same routine on an interval.
 * Returns 404 when no token is configured, so the route never exists by default.
 */
export async function POST(request: Request) {
  const correlation = correlationId();
  try {
    const expected = process.env.MEDIA_MAINTENANCE_TOKEN;
    if (!expected) {
      throw new AppError(ErrorCode.JOB_NOT_FOUND, { message: "Not found.", detail: "maintenance endpoint disabled" });
    }
    const provided = request.headers.get("x-maintenance-token") ?? "";
    if (!provided || !constantTimeEquals(provided, expected)) {
      throw new AppError(ErrorCode.JOB_UNAUTHORIZED, {
        message: "Not authorised.",
        detail: "bad maintenance token",
      });
    }
    if (new URL(request.url).searchParams.get("audit") === "owner-copy") {
      const rows = db.select({
        jobId: mediaJobs.id, approvedHost: mediaJobs.ownerCopyHost, submitter: mediaJobs.clientHash,
        sourceSha256: mediaJobs.ownerCopySourceSha256, fileSha256: mediaJobs.ownerCopyFileSha256,
        status: mediaJobs.status, tokenHash: mediaJobs.accessTokenHash,
      }).from(mediaJobs).where(isNotNull(mediaJobs.ownerCopyHost)).orderBy(desc(mediaJobs.createdAt)).limit(100).all();
      return jsonResponse({ ok: true, ownerCopies: rows.map(({ tokenHash, ...row }) => ({
        ...row, tokenFingerprint: sha256(`owner-copy-audit:${tokenHash}`),
      })), correlationId: correlation });
    }
    const result = await runCleanup();
    return jsonResponse({ ok: true, maintenance: result, correlationId: correlation });
  } catch (error) {
    logError(correlation, "POST /api/internal/maintenance", error);
    return errorResponse(toAppError(error), correlation);
  }
}
