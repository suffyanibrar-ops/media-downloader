import { config } from "@/server/config";
import { engineCapabilities } from "@/server/engine";
import { jsonResponse } from "@/server/http";
import { platformHealthSummary } from "@/server/jobs";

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
  const [engine, health] = await Promise.all([
    engineCapabilities(),
    platformHealthSummary(7).catch(() => []),
  ]);
  return jsonResponse({
    ok: true,
    platforms: [
      { key: "youtube", label: "YouTube", urlHosts: ["youtube.com", "youtu.be"] },
      { key: "instagram", label: "Instagram", urlHosts: ["instagram.com"] },
      { key: "pinterest", label: "Pinterest", urlHosts: ["pinterest.com", "pin.it"] },
      { key: "facebook", label: "Facebook", urlHosts: ["facebook.com", "fb.watch"] },
      { key: "linkedin", label: "LinkedIn", urlHosts: ["linkedin.com"] },
    ],
    engine,
    engineReady: Boolean(engine),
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
    })),
  });
}
