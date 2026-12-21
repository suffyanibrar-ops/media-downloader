import { engineCapabilities } from "@/server/engine";
import { AppError, ErrorCode, toAppError } from "@/server/errors";
import { correlationId, errorResponse, jsonResponse, logError } from "@/server/http";
import { platformHealthSummary } from "@/server/jobs";
import { hasReadyEngine } from "@/server/media-validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WINDOW_DAYS = 7;
const MIN_SAMPLES = 5;
const HEALTHY_THRESHOLD = 0.7;

/**
 * GET /api/v1/health/platforms
 * Per-platform extraction/download success rates from real job outcomes.
 * Aggregates only — no job ids, URLs or client identifiers are exposed.
 * A failed telemetry query or engine probe is an unavailable response, never
 * an empty but apparently healthy report.
 */
export async function GET() {
  const correlation = correlationId();
  try {
    const [rows, engine] = await Promise.all([
      platformHealthSummary(WINDOW_DAYS),
      engineCapabilities(),
    ]);
    if (!hasReadyEngine(engine)) {
      throw new AppError(ErrorCode.SERVICE_UNAVAILABLE, {
        message: "Platform health is unavailable because the media engine could not be checked.",
        detail: "engine capabilities returned no result",
        retryable: true,
      });
    }

    const platforms = rows.map((row) => ({
      ...row,
      status:
        row.total < MIN_SAMPLES || row.successRate === null
          ? "insufficient-data"
          : row.successRate >= HEALTHY_THRESHOLD * 100
            ? "healthy"
            : "degraded",
    }));

    return jsonResponse({
      ok: true,
      windowDays: WINDOW_DAYS,
      criteria: {
        healthyAtOrAbovePercent: HEALTHY_THRESHOLD * 100,
        minimumSamples: MIN_SAMPLES,
      },
      platforms,
      engine: {
        engine: engine.engine,
        engineVersion: engine.engineVersion,
        ejsVersion: engine.ejsVersion,
        jsRuntime: engine.jsRuntime,
        ffmpeg: engine.ffmpeg,
        impersonation: engine.impersonation,
        platformExtractors: engine.platformExtractors,
      },
      correlationId: correlation,
    });
  } catch (error) {
    logError(correlation, "GET /api/v1/health/platforms", error);
    return errorResponse(toAppError(error), correlation);
  }
}
