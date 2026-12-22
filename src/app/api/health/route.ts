import { db, databaseInitializationError, isDatabaseConfigured, schemaTablesPresent, sqliteClient } from "@/db";
import { eq, sql } from "drizzle-orm";

import { config } from "@/server/config";
import { sanitizeDiagnostic } from "@/server/diagnostics";
import { engineCapabilities } from "@/server/engine";
import { hasReadyEngine } from "@/server/media-validation";
import { getWorker } from "@/server/worker";
import { healthProbe } from "@/db/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/health — readiness.
 *
 * Verifies the embedded SQLite store end to end:
 *  - the database can be opened and answers a query,
 *  - the required schema (media_jobs, platform_health_events) exists,
 *  - the database accepts writes (probe row updated in a transaction).
 *
 * A database file merely existing is NOT reported as healthy: any failed
 * check flips the relevant field and `ok` to false and the route returns 500.
 * The supported all-in-one service also requires engine files and its enabled
 * worker. Responses never contain filesystem paths, environment values or credentials.
 */
export async function GET() {
  const started = Date.now();

  // The embedded store needs no URL; readiness means it actually opened,
  // migrated, answers queries, has its schema and accepts writes.
  const initialized = isDatabaseConfigured();
  const databaseConfigured = initialized;
  let database = false;
  let schemaOk = false;
  let writable = false;
  let journalMode: string | null = null;
  let latencyMs: number | null = null;
  let error: string | null = null;

  if (!initialized) {
    console.error("[media] SQLite initialization failed", sanitizeDiagnostic(databaseInitializationError()));
    error = "The SQLite job store could not be initialized.";
  } else {
    try {
      const probeStarted = Date.now();
      const result = await db.get<{ ok: number }>(sql`select 1 as ok`);
      database = result?.ok === 1;

      const client = sqliteClient();
      if (client && database) {
        const tables = schemaTablesPresent(client);
        schemaOk =
          tables.mediaJobs && tables.platformHealthEvents && tables.clientRequestEvents && tables.healthProbe;
        journalMode = String(client.pragma("journal_mode", { simple: true }) ?? "");

        // Write probe: upsert the single health_probe row inside a synchronous
        // transaction. Proves the volume is writable (e.g. catches a read-only
        // Render disk). The better-sqlite3 driver runs transactions sync.
        db.transaction((tx) => {
          tx
            .insert(healthProbe)
            .values({ id: 1, checkedAt: new Date() })
            .onConflictDoUpdate({ target: healthProbe.id, set: { checkedAt: new Date() } })
            .run();
          const rows = tx.select().from(healthProbe).where(eq(healthProbe.id, 1)).all();
          writable = (rows[0]?.checkedAt?.getTime() ?? 0) > 0;
        });
      }

      latencyMs = Date.now() - probeStarted;
    } catch (cause) {
      // Details can contain filesystem paths; keep them in server logs only.
      console.error("[media] SQLite readiness check failed", sanitizeDiagnostic(cause));
      error = "The SQLite readiness check failed.";
      database = false;
    }
  }

  const capabilities = await engineCapabilities();
  const engineReady = hasReadyEngine(capabilities);
  const serverless =
    process.env.VERCEL === "1" ||
    process.env.NETLIFY === "true" ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  // Report the actual loop state, not merely a feature flag.
  const worker = getWorker().isRunning();

  // Readiness is for the supported all-in-one service. Do not route new jobs
  // to a host whose engine is absent or whose enabled worker is not running.
  // Frontend-only hosts should use the separate-UI deployment and backend health.
  const ok =
    database &&
    schemaOk &&
    writable &&
    engineReady &&
    (worker || !config.workerEnabled);

  return Response.json(
    {
      ok,
      database,
      databaseConfigured,
      storage: {
        type: "embedded-sqlite",
        initialized,
        schemaOk,
        writable,
        journalMode,
      },
      engine: engineReady,
      engineDetails: capabilities
        ? {
            version: capabilities.engineVersion,
            ffmpeg: capabilities.ffmpeg,
            ffprobe: capabilities.ffprobe,
            jsRuntime: capabilities.jsRuntime,
            ejsVersion: capabilities.ejsVersion,
            youtubeRuntime: capabilities.youtubeRuntime ?? null,
          }
        : null,
      worker,
      serverless,
      latencyMs,
      ...(error ? { error } : {}),
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  );
}
