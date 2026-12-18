import { existsSync } from "node:fs";
import path from "node:path";

import { db, isDatabaseConfigured } from "@/db";
import { sql } from "drizzle-orm";

import { config } from "@/server/config";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const databaseConfigured = isDatabaseConfigured();
  let database = false;
  if (databaseConfigured) {
    try {
      await db.execute(sql`select 1`);
      database = true;
    } catch {
      database = false;
    }
  }

  const enginePresent =
    existsSync(path.join(config.servicesDir, "media_core", "cli.py")) &&
    existsSync(path.join(config.pythonDepsDir, "yt_dlp"));
  const serverless = process.env.VERCEL === "1" || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  // The worker only runs when it is enabled, not serverless, and has a job store.
  const worker = config.workerEnabled && !serverless && databaseConfigured;

  return Response.json(
    {
      ok: database,
      database,
      databaseConfigured,
      engine: enginePresent,
      worker,
      serverless,
      timestamp: new Date().toISOString(),
    },
    { status: database ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  );
}
