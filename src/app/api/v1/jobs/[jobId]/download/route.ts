import { AppError, ErrorCode, toAppError } from "@/server/errors";
import {
  correlationId,
  errorResponse,
  jobTokenFromRequest,
  jsonResponse,
  logError,
  readJsonBody,
} from "@/server/http";
import {
  getAuthorizedJob,
  requestDownload,
  toJobDto,
  type PrivateFormatOption,
  type PrivateMediaPayload,
} from "@/server/jobs";
import { requireRunningWorker } from "@/server/worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

function findStoredOption(media: PrivateMediaPayload | null, formatId: string): PrivateFormatOption | null {
  if (!media) return null;
  for (const option of media.formats ?? []) {
    if (option.id === formatId) return option;
  }
  for (const item of media.items ?? []) {
    for (const option of item.formats ?? []) {
      if (option.id === formatId) return option;
    }
  }
  return null;
}

/**
 * POST /api/v1/jobs/{job_id}/download
 * Body: { "formatId": "v1080" }
 * Only server-generated format options that were actually returned by the
 * extractor are accepted — client-supplied selectors are never used.
 */
export async function POST(request: Request, context: Context) {
  const correlation = correlationId();
  try {
    const { jobId } = await context.params;
    const row = await getAuthorizedJob(jobId, jobTokenFromRequest(request));
    const body = await readJsonBody(request);
    const formatId = typeof body.formatId === "string" ? body.formatId.trim() : "";
    if (!formatId || formatId.length > 64) {
      throw new AppError(ErrorCode.FORMAT_UNAVAILABLE, {
        message: "Choose one of the formats returned for this media.",
        detail: "missing or malformed formatId",
      });
    }

    const media = (row.media ?? null) as PrivateMediaPayload | null;
    const option = findStoredOption(media, formatId);
    if (!option) {
      throw new AppError(ErrorCode.FORMAT_UNAVAILABLE, {
        detail: `formatId ${formatId} is not part of the stored format list`,
      });
    }

    requireRunningWorker();
    const updated = await requestDownload(row, option);

    return jsonResponse(
      { ok: true, job: toJobDto(updated), correlationId: correlation },
      { status: 202 },
    );
  } catch (error) {
    logError(correlation, "POST /api/v1/jobs/{id}/download", error);
    return errorResponse(toAppError(error), correlation);
  }
}
