import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit configuration.
 *
 * The database URL is read from the environment (never hardcoded), so the same
 * command works against a local Postgres, a Cloud SQL instance through the
 * Cloud SQL Auth Proxy, or any managed provider:
 *
 *   DATABASE_URL="postgresql://…" npm run db:push
 *
 * For convenience `.env.local` / `.env` are read when DATABASE_URL is not set in
 * the process environment. Real environment variables always win.
 */
function loadDotEnv(): void {
  if (process.env.DATABASE_URL) return;
  const root = process.cwd();
  for (const name of [".env.local", ".env"]) {
    const file = path.join(root, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separator = trimmed.indexOf("=");
      if (separator <= 0) continue;
      const key = trimmed.slice(0, separator).trim();
      if (key in process.env) continue;
      let value = trimmed.slice(separator + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  }
}

loadDotEnv();

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  throw new Error(
    "[drizzle] DATABASE_URL is not set. Migration commands need a PostgreSQL connection string, " +
      'for example: DATABASE_URL="postgresql://user:password@host:5432/medialift" npm run db:push',
  );
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: false,
  dbCredentials: { url },
});
