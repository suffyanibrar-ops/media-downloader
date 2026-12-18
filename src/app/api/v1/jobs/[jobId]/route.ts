import { AppError, ErrorCode, toAppError } from "@/server/errors";
import {
  correlationId,
  errorResponse,
  jobTokenFromRequest,
  jsonResponse,
  logError,
} from "@/server/http";
import {
  cancelJob,
  getAuthorizedJob,
  removeJobFiles,
  toJobDto,
  updateJob,
} from "@/server/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

/** GET /api/v1/jobs/{job_id} — full job state for authorized requesters. */
export async function GET(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const row = await getAuthorizedJob(jobId, jobTokenFromRequest(request));
    return jsonResponse({ ok: true, job: toJobDto(row), correlationId: correlation });
  } catch (error) {
    logError(correlation, "GET /api/v1/jobs/{id}", error);
    return errorResponse(toAppError(error), correlation);
  }
}

/** DELETE /api/v1/jobs/{job_id} — cancel and clean up. */
export async function DELETE(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const row = await getAuthorizedJob(jobId, jobTokenFromRequest(request));
    const previousStatus = row.status;
    const cancelled = await cancelJob(row);

    // A ready job has no worker attached: clean its directory immediately.
    // Active jobs are cleaned by the worker once it observes the cancellation.
    if (previousStatus === "ready" || previousStatus === "failed") {
      await removeJobFiles(cancelled.id);
      const cleaned = await updateJob(cancelled.id, { cleanedAt: new Date() });
      return jsonResponse({
        ok: true,
        job: toJobDto(cleaned ?? cancelled),
        correlationId: correlation,
      });
    }

    return jsonResponse({ ok: true, job: toJobDto(cancelled), correlationId: correlation });
  } catch (error) {
    logError(correlation, "DELETE /api/v1/jobs/{id}", error);
    return errorResponse(toAppError(error), correlation);
  }
}

export async function POST() {
  return errorResponse(
    new AppError(ErrorCode.JOB_STATE_CONFLICT, { message: "Use GET or DELETE on this resource." }),
    correlationId(),
  );
}
