import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";

import * as schema from "./schema";

/**
 * Embedded SQLite job store.
 *
 * The client is lazy so `next build` never opens a database or requires runtime
 * environment variables. The first real query opens the configured file,
 * applies the checked-in Drizzle migrations, and enables WAL + a busy timeout.
 * A process-wide cache survives Next.js development hot reloads.
 */

export type SQLiteClient = InstanceType<typeof Database>;
export type MediaDatabase = BetterSQLite3Database<typeof schema> & { $client: SQLiteClient };

type DbGlobals = typeof globalThis & {
  __medialiftSqlite?: SQLiteClient;
  __medialiftDb?: MediaDatabase;
  __medialiftDbPath?: string;
  __medialiftDbError?: string;
};

const globals = globalThis as DbGlobals;
const projectRoot = process.cwd();

export class DatabaseInitializationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DatabaseInitializationError";
  }
}

/** Resolve the database path without creating or opening anything. */
export function databasePath(): string {
  const explicit = process.env.SQLITE_DATABASE_PATH?.trim();
  if (explicit) return path.resolve(/*turbopackIgnore: true*/ explicit);

  const storage = process.env.MEDIA_STORAGE_DIR?.trim();
  if (storage) {
    // Keep the database beside (not inside) the per-job directory tree so job
    // cleanup can never remove the queue itself.
    return path.join(path.dirname(path.resolve(storage)), "medialift.sqlite");
  }

  return path.join(projectRoot, ".runtime", "medialift.sqlite");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Open and migrate the store. Safe to call repeatedly. */
export function initializeDatabase(): MediaDatabase {
  const filename = databasePath();
  if (globals.__medialiftDb && globals.__medialiftDbPath === filename) {
    return globals.__medialiftDb;
  }

  // Tests and embedded consumers may deliberately point at a new file. Never
  // leave two connections to different paths alive under the same global key.
  if (globals.__medialiftSqlite) {
    try {
      globals.__medialiftSqlite.close();
    } catch {
      // A failed close must not prevent opening the explicitly selected store.
    }
    delete globals.__medialiftSqlite;
    delete globals.__medialiftDb;
    delete globals.__medialiftDbPath;
  }

  let client: SQLiteClient | null = null;
  try {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    client = new Database(filename, { timeout: 5_000 });
    client.pragma("busy_timeout = 5000");
    client.pragma("foreign_keys = ON");
    client.pragma("journal_mode = WAL");
    client.pragma("synchronous = NORMAL");
    client.pragma("temp_store = MEMORY");

    const instance = drizzle(client, { schema }) as MediaDatabase;
    const migrationsFolder = path.join(projectRoot, "drizzle");
    if (!fs.existsSync(path.join(migrationsFolder, "meta", "_journal.json"))) {
      throw new DatabaseInitializationError("SQLite migrations are missing from the deployment");
    }
    migrate(instance, { migrationsFolder });

    globals.__medialiftSqlite = client;
    globals.__medialiftDb = instance;
    globals.__medialiftDbPath = filename;
    delete globals.__medialiftDbError;
    return instance;
  } catch (error) {
    try {
      client?.close();
    } catch {
      // Preserve the original initialization error.
    }
    const message = errorMessage(error);
    globals.__medialiftDbError = message;
    throw new DatabaseInitializationError("Could not initialize the SQLite job store", { cause: error });
  }
}

/** True only when the store can actually be opened and migrated. */
export function isDatabaseConfigured(): boolean {
  try {
    initializeDatabase();
    return true;
  } catch {
    return false;
  }
}

/** Server-side diagnostics only; API responses must not expose this verbatim. */
export function databaseInitializationError(): string | null {
  return globals.__medialiftDbError ?? null;
}

export function sqliteClient(): SQLiteClient | null {
  return globals.__medialiftSqlite ?? null;
}

export function schemaTablesPresent(client: SQLiteClient): {
  mediaJobs: boolean;
  platformHealthEvents: boolean;
  clientRequestEvents: boolean;
  healthProbe: boolean;
} {
  const rows = client
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?, ?)")
    .all("media_jobs", "platform_health_events", "client_request_events", "health_probe") as { name: string }[];
  const names = new Set(rows.map((row) => row.name));
  return {
    mediaJobs: names.has("media_jobs"),
    platformHealthEvents: names.has("platform_health_events"),
    clientRequestEvents: names.has("client_request_events"),
    healthProbe: names.has("health_probe"),
  };
}

/**
 * Drizzle handle with lazy connection semantics. Property access initializes
 * the store; existing `db.select()` / `db.insert()` call sites stay unchanged.
 */
export const db: MediaDatabase = new Proxy({} as MediaDatabase, {
  get(_target, property) {
    const instance = initializeDatabase();
    const value: unknown = Reflect.get(instance, property, instance);
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
});

/** Close the shared connection (used by tests and graceful shutdown). */
export async function closeDatabase(): Promise<void> {
  const client = globals.__medialiftSqlite;
  delete globals.__medialiftSqlite;
  delete globals.__medialiftDb;
  delete globals.__medialiftDbPath;
  delete globals.__medialiftDbError;
  if (client) client.close();
}
