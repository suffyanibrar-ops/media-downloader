import { engineCapabilities } from "@/server/engine";
import { correlationId, jsonResponse } from "@/server/http";
import { platformHealthSummary } from "@/server/jobs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WINDOW_DAYS = 7;
const MIN_SAMPLES = 5;
const HEALTHY_THRESHOLD = 0.7;

/**
 * GET /api/v1/health/platforms
 * Per-platform extraction/download success rates from real job outcomes.
 * Aggregates only — no job ids, URLs or client identifiers are exposed.
 */
export async function GET() {
  const [rows, engine] = await Promise.all([
    platformHealthSummary(WINDOW_DAYS).catch(() => []),
    engineCapabilities().catch(() => null),
  ]);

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
    engine: engine
      ? {
          engine: engine.engine,
          engineVersion: engine.engineVersion,
          ejsVersion: engine.ejsVersion,
          jsRuntime: engine.jsRuntime,
          ffmpeg: engine.ffmpeg,
          impersonation: engine.impersonation,
          platformExtractors: engine.platformExtractors,
        }
      : null,
    correlationId: correlationId(),
  });
}
