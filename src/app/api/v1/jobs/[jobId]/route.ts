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
  cleanupTerminalJob,
  getAuthorizedJob,
  toJobDto,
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
    // Failed jobs are already terminal and may be explicitly cleaned. Other
    // non-cancelled states use the normal fenced cancellation transition;
    // completed files still cannot be deleted before their documented expiry.
    const terminal = row.status === "failed" || row.status === "expired" ? row : await cancelJob(row);
    const cleaned = await cleanupTerminalJob(terminal.id);
    return jsonResponse({
      ok: true,
      job: toJobDto(cleaned.row ?? terminal),
      correlationId: correlation,
    });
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
