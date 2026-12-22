import { ownerCopyAuthorities } from "@/server/owner-copy";
import { config } from "@/server/config";
import { engineCapabilities } from "@/server/engine";
import { jsonResponse } from "@/server/http";
import { hasReadyEngine } from "@/server/media-validation";
import { platformHealthSummary } from "@/server/jobs";
import { PLATFORM_LIST } from "@/lib/platforms";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** True on hosts where long-running subprocess jobs cannot run. */
function isServerlessHost(): boolean {
  return (
    process.env.VERCEL === "1" ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
    process.env.NETLIFY === "true"
  );
}

function hostingProvider(): string {
  if (process.env.VERCEL === "1") return "vercel";
  if (process.env.NETLIFY === "true") return "netlify";
  return "self-hosted";
}

/**
 * GET /api/capabilities — public engine diagnostics.
 * Reports what the running server can actually do (never filesystem paths).
 */
export async function GET() {
  // This is a diagnostic document (the UI uses it to explain an unavailable
  // engine), so it remains HTTP 200 with ok:false rather than hiding that
  // useful payload behind a generic 503. Readiness is enforced by /api/health
  // and /api/v1/health/platforms.
  const [engineResult, healthResult] = await Promise.allSettled([
    engineCapabilities(),
    platformHealthSummary(7),
  ]);
  const engine = engineResult.status === "fulfilled" ? engineResult.value : null;
  const health = healthResult.status === "fulfilled" ? healthResult.value : [];
  const telemetryAvailable = healthResult.status === "fulfilled";
  const engineReady = hasReadyEngine(engine);
  return jsonResponse({
    ok: engineReady && telemetryAvailable,
    // Keep the public API in lockstep with the six rendered platform pages.
    // Host matching remains server-side; this is descriptive registry metadata.
    platforms: PLATFORM_LIST.map((platform) => ({
      key: platform.key,
      label: platform.name,
      urlHosts: platform.urlHosts,
    })),
    engine,
    engineReady,
    ownerCopiesEnabled: ownerCopyAuthorities().length > 0,
    telemetryAvailable,
    limits: {
      maxHeight: engine?.maxHeight ?? null,
      maxDurationSeconds: engine?.maxDurationSeconds ?? null,
      maxFilesizeBytes: engine?.maxFilesizeBytes ?? null,
      jobTtlSeconds: Math.round(config.jobTtlMs / 1000),
      workerConcurrency: config.workerConcurrency,
    },
    worker: { mode: "embedded-sqlite-queue", enabled: config.workerEnabled },
    // Lets the UI explain *why* downloads are unavailable: a serverless host has
    // no place to run yt-dlp/FFmpeg, so it needs a connected backend.
    hosting: {
      serverless: isServerlessHost(),
      provider: hostingProvider(),
      apiBaseConfigured: Boolean((process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim()),
    },
    // Which maintained yt-dlp extractors back each platform, and whether the
    // optional TLS-impersonation dependency is installed.
    extractors: engine?.platformExtractors ?? null,
    impersonation: engine?.impersonation ?? false,
    health: health.map((row) => ({
      platform: row.platform,
      operation: row.operation,
      total: row.total,
      successRate: row.successRate,
      avgDurationMs: row.avgDurationMs,
      lastSuccessAt: row.lastSuccessAt,
      lastFailureAt: row.lastFailureAt,
    })),
  });
}
