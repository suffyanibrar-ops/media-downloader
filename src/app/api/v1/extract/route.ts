import { and, desc, eq, inArray } from "drizzle-orm";
import { existsSync } from "node:fs";
import path from "node:path";

import { db } from "@/db";
import { mediaJobs } from "@/db/schema";
import { config } from "@/server/config";
import { AppError, ErrorCode, isErrorCode, toAppError } from "@/server/errors";
import {
  clientHash,
  correlationId,
  errorResponse,
  jsonResponse,
  logError,
  readJsonBody,
  sha256,
} from "@/server/http";
import {
  ACTIVE_STATUSES,
  assertRateLimits,
  createJob,
  generateJobToken,
  toJobDto,
} from "@/server/jobs";
import { getWorker } from "@/server/worker";
import { validateMediaUrl } from "@/lib/url";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function extraHosts(): string[] {
  return (process.env.MEDIA_EXTRA_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
}

function engineReady(): boolean {
  return (
    existsSync(path.join(config.servicesDir, "media_core", "cli.py")) &&
    existsSync(path.join(config.pythonDepsDir, "yt_dlp"))
  );
}

/**
 * POST /api/v1/extract
 * Body: { "url": "https://..." }
 * Queues an extraction job and returns { job, jobToken }.
 */
export async function POST(request: Request) {
  const correlation = correlationId();
  try {
    if (!engineReady()) {
      throw new AppError(ErrorCode.EXTRACTOR_UNAVAILABLE, {
        detail: `media_core or yt-dlp missing under ${config.servicesDir} / ${config.pythonDepsDir}; run scripts/bootstrap-runtime.sh`,
      });
    }

    const client = clientHash(request);
    await assertRateLimits(client);

    const body = await readJsonBody(request);
    const rawUrl = typeof body.url === "string" ? body.url : "";
    if (!rawUrl.trim()) throw new AppError(ErrorCode.INVALID_URL, { detail: "missing url field" });

    const validated = validateMediaUrl(rawUrl, extraHosts());
    if (!validated.ok) {
      throw new AppError(isErrorCode(validated.code) ? validated.code : ErrorCode.INVALID_URL, {
        message: validated.message,
        detail: `url rejected by validation: ${validated.code}`,
      });
    }
    const { platform, normalizedUrl } = validated.value;

    // Duplicate guard: one in-flight job per client + URL.
    const existing = await db
      .select({ id: mediaJobs.id })
      .from(mediaJobs)
      .where(
        and(
          eq(mediaJobs.clientHash, client),
          eq(mediaJobs.normalizedUrl, normalizedUrl),
          inArray(mediaJobs.status, ACTIVE_STATUSES),
        ),
      )
      .orderBy(desc(mediaJobs.createdAt))
      .limit(1);
    if (existing.length > 0) {
      throw new AppError(ErrorCode.RATE_LIMITED, {
        message: "That link is already being processed. Wait for it to finish, then try again.",
        detail: `duplicate active job ${existing[0].id}`,
      });
    }

    const jobToken = generateJobToken();
    const row = await createJob({
      sourceUrl: rawUrl.trim().slice(0, 2048),
      normalizedUrl,
      platform,
      clientHash: client,
      tokenHash: sha256(jobToken),
    });

    getWorker().start();

    return jsonResponse(
      {
        ok: true,
        job: toJobDto(row),
        jobToken,
        correlationId: correlation,
      },
      { status: 202 },
    );
  } catch (error) {
    logError(correlation, "POST /api/v1/extract", error);
    return errorResponse(toAppError(error), correlation);
  }
}
