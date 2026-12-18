import { existsSync } from "node:fs";
import path from "node:path";

import { db, databaseInitializationError, isDatabaseConfigured, schemaTablesPresent, sqliteClient } from "@/db";
import { eq, sql } from "drizzle-orm";

import { config } from "@/server/config";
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
 * check flips `ok`/`database` to false and the route returns 500. Responses
 * never contain filesystem paths, environment values or credentials.
 */
export async function GET() {
  const started = Date.now();

  // The embedded store is always "configured"; the meaningful question is
  // whether it opened, answers queries, has its schema and accepts writes.
  const databaseConfigured = true;
  let database = false;
  let schemaOk = false;
  let writable = false;
  let journalMode: string | null = null;
  let latencyMs: number | null = null;
  let error: string | null = null;

  if (!isDatabaseConfigured()) {
    error = databaseInitializationError() ?? "database not initialized yet";
  } else {
    try {
      const probeStarted = Date.now();
      const result = await db.get<{ ok: number }>(sql`select 1 as ok`);
      database = result?.ok === 1;

      const client = sqliteClient();
      if (client && database) {
        const tables = schemaTablesPresent(client);
        schemaOk = tables.mediaJobs && tables.platformHealthEvents;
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
      error = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
      database = false;
    }
  }

  const enginePresent =
    existsSync(path.join(config.servicesDir, "media_core", "cli.py")) &&
    existsSync(path.join(config.pythonDepsDir, "yt_dlp"));
  const serverless = process.env.VERCEL === "1" || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  // The worker only runs when it is enabled, not serverless, and the store is ready.
  const worker = config.workerEnabled && !serverless && isDatabaseConfigured();

  const ok = database && schemaOk && writable;

  return Response.json(
    {
      ok,
      database,
      databaseConfigured,
      storage: {
        type: "embedded-sqlite",
        initialized: isDatabaseConfigured(),
        schemaOk,
        writable,
        journalMode,
      },
      engine: enginePresent,
      worker,
      serverless,
      latencyMs,
      ...(error ? { error } : {}),
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  );
}
