import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

/**
 * Lazy PostgreSQL client.
 *
 * Why lazy: Next.js imports every route module while collecting page data
 * during `next build`. Eagerly constructing a pool (and throwing when
 * DATABASE_URL is missing) therefore broke builds on hosts that do not inject
 * runtime secrets at build time — Vercel being the obvious case, where the
 * job API is only needed if a backend is connected at all.
 *
 * Now:
 *  - importing this module never touches the environment,
 *  - the pool is created on first real query and reused process-wide,
 *  - a missing DATABASE_URL surfaces as a typed DatabaseNotConfiguredError at
 *    request time, which the API maps to 503 SERVICE_UNAVAILABLE.
 */

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super("DATABASE_URL is not configured");
    this.name = "DatabaseNotConfiguredError";
  }
}

type Database = ReturnType<typeof drizzle>;

type DbGlobals = typeof globalThis & {
  __medialiftPool?: Pool;
  __medialiftDb?: Database;
};

/** The configured connection string, or null when the database is not set up. */
export function databaseUrl(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  return raw ? raw : null;
}

/** True when DATABASE_URL is present. Cheap; safe to call at any time. */
export function isDatabaseConfigured(): boolean {
  return databaseUrl() !== null;
}

function connect(): Database {
  const scope = globalThis as DbGlobals;
  if (scope.__medialiftDb) return scope.__medialiftDb;

  const url = databaseUrl();
  if (!url) throw new DatabaseNotConfiguredError();

  const maxRaw = Number.parseInt(process.env.MEDIA_DB_POOL_MAX ?? "", 10);
  const pool =
    scope.__medialiftPool ??
    new Pool({
      connectionString: url,
      max: Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      allowExitOnIdle: false,
    });

  const instance = drizzle(pool);
  scope.__medialiftPool = pool;
  scope.__medialiftDb = instance;
  return instance;
}

/**
 * Database handle. Every property access resolves the real client, so existing
 * `db.select()`, `db.insert()`, `db.execute(sql...)` call sites are unchanged.
 * Throws DatabaseNotConfiguredError on first use when DATABASE_URL is absent.
 */
export const db: Database = new Proxy({} as Database, {
  get(_target, property) {
    const instance = connect();
    const value: unknown = Reflect.get(instance, property, instance);
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

/** Close the shared pool (used by tests and graceful shutdown). */
export async function closeDatabase(): Promise<void> {
  const scope = globalThis as DbGlobals;
  const pool = scope.__medialiftPool;
  delete scope.__medialiftPool;
  delete scope.__medialiftDb;
  if (pool) await pool.end();
}
