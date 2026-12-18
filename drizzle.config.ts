import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit configuration for the embedded SQLite database.
 *
 *   npm run db:push      # apply schema directly (dev convenience)
 *   npm run db:generate  # generate versioned migrations into ./drizzle
 *
 * The database file is read from SQLITE_DATABASE_PATH. When it is not set the
 * commands target the local development database (./.runtime/medialift.sqlite),
 * falling back to .env.local / .env for the same lookup the app performs.
 * Real environment variables always win.
 */
function loadDotEnv(): void {
  if (process.env.SQLITE_DATABASE_PATH) return;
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

const databasePath = process.env.SQLITE_DATABASE_PATH?.trim() || "./.runtime/medialift.sqlite";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: false,
  dbCredentials: { url: `file:${path.resolve(databasePath)}` },
});
