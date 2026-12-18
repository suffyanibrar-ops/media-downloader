import { AppError, ErrorCode, toAppError } from "@/server/errors";
import {
  correlationId,
  errorResponse,
  jobTokenFromRequest,
  jsonResponse,
  logError,
} from "@/server/http";
import { getAuthorizedJob, toJobDto } from "@/server/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

/**
 * GET /api/v1/jobs/{job_id}/progress
 * Lightweight polling endpoint: real stage/byte progress or an honest
 * indeterminate flag. Never a fabricated percentage.
 */
export async function GET(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const row = await getAuthorizedJob(jobId, jobTokenFromRequest(request));
    const dto = toJobDto(row);
    return jsonResponse({
      ok: true,
      id: dto.id,
      status: dto.status,
      stage: dto.stage,
      progress: dto.progress,
      error: dto.error,
      file: dto.file,
      expiresAt: dto.expiresAt,
      updatedAt: dto.updatedAt,
      correlationId: correlation,
    });
  } catch (error) {
    logError(correlation, "GET /api/v1/jobs/{id}/progress", error);
    return errorResponse(toAppError(error), correlation);
  }
}
