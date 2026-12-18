import { jsonResponse } from "@/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/health/live — process liveness only.
 *
 * Deliberately independent of PostgreSQL and of the media engine: a container
 * or Cloud Run startup/liveness probe must not restart (or refuse to start) an
 * instance just because the database is briefly unreachable. Use /api/health
 * for readiness and monitoring, which reports the database and engine state.
 */
export async function GET() {
  return jsonResponse({
    ok: true,
    live: true,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
}
