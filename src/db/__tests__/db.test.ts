import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  DatabaseInitializationError,
  databaseInitializationError,
  databasePath,
  db,
  initializeDatabase,
  isDatabaseConfigured,
  schemaTablesPresent,
  sqliteClient,
} from "@/db";
import { mediaJobs } from "@/db/schema";

let tempDir = "";
let previousDatabase: string | undefined;
let previousStorage: string | undefined;

beforeEach(async () => {
  await closeDatabase();
  previousDatabase = process.env.SQLITE_DATABASE_PATH;
  previousStorage = process.env.MEDIA_STORAGE_DIR;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-db-test-"));
  process.env.SQLITE_DATABASE_PATH = path.join(tempDir, "medialift.sqlite");
  delete process.env.MEDIA_STORAGE_DIR;
});

afterEach(async () => {
  await closeDatabase();
  if (previousDatabase === undefined) delete process.env.SQLITE_DATABASE_PATH;
  else process.env.SQLITE_DATABASE_PATH = previousDatabase;
  if (previousStorage === undefined) delete process.env.MEDIA_STORAGE_DIR;
  else process.env.MEDIA_STORAGE_DIR = previousStorage;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("embedded SQLite store", () => {
  it("initializes migrations, WAL and JSON/timestamp mapping", async () => {
    const instance = initializeDatabase();
    expect(initializeDatabase()).toBe(instance);
    expect(isDatabaseConfigured()).toBe(true);
    expect(schemaTablesPresent(sqliteClient()!)).toEqual({
      mediaJobs: true,
      platformHealthEvents: true,
      clientRequestEvents: true,
      healthProbe: true,
    });
    expect(sqliteClient()!.pragma("journal_mode", { simple: true })).toBe("wal");

    const id = randomUUID();
    const [inserted] = await db
      .insert(mediaJobs)
      .values({
        id,
        accessTokenHash: "hash",
        clientHash: "client",
        sourceUrl: "https://example.com/watch/1",
        normalizedUrl: "https://example.com/watch/1",
        platform: "generic",
        media: { title: "Round trip", nested: { ok: true } },
      })
      .returning();
    expect(inserted.createdAt).toBeInstanceOf(Date);
    expect(inserted.media).toEqual({ title: "Round trip", nested: { ok: true } });
  });

  it("upgrades a legacy 0000 database without losing jobs and matches the fresh schema", async () => {
    const filename = databasePath();
    const migrationsDir = path.join(process.cwd(), "drizzle");
    const journal = JSON.parse(fs.readFileSync(path.join(migrationsDir, "meta", "_journal.json"), "utf8")) as {
      entries: { tag: string; when: number }[];
    };
    const legacy = new Database(filename);
    const legacySql = fs.readFileSync(path.join(migrationsDir, `${journal.entries[0].tag}.sql`), "utf8");
    for (const statement of legacySql.split("--> statement-breakpoint")) legacy.exec(statement);
    legacy.exec("CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)");
    legacy
      .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
      .run("legacy-0000", journal.entries[0].when);
    const id = randomUUID();
    const now = Date.now();
    legacy
      .prepare(
        `INSERT INTO media_jobs
         (id, access_token_hash, client_hash, source_url, normalized_url, platform, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, "hash", "client", "https://example.com/legacy", "https://example.com/legacy", "generic", now, now);
    legacy.close();

    initializeDatabase();
    const client = sqliteClient()!;
    const jobColumns = (client.pragma("table_info(media_jobs)") as { name: string }[]).map((column) => column.name);
    const healthColumns = (client.pragma("table_info(platform_health_events)") as { name: string }[]).map(
      (column) => column.name,
    );
    expect(jobColumns).toEqual(expect.arrayContaining(["download_attempts", "next_attempt_at"]));
    expect(healthColumns).toContain("engine_version");
    expect(schemaTablesPresent(client).clientRequestEvents).toBe(true);
    expect(client.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'media_jobs_claim_idx'").get()).toBeTruthy();

    const rows = await db.select().from(mediaJobs);
    const fresh = new Database(":memory:");
    try {
      migrate(drizzle(fresh), { migrationsFolder: migrationsDir });
      const schema = "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name <> '__drizzle_migrations' ORDER BY type, name";
      expect(client.prepare(schema).all()).toEqual(fresh.prepare(schema).all());
    } finally {
      fresh.close();
    }

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ownerCopyHost: null,
      ownerCopySourceSha256: null,
      ownerCopyFileSha256: null,
      id,
      normalizedUrl: "https://example.com/legacy",
      attempts: 0,
      downloadAttempts: 0,
      nextAttemptAt: null,
    });
  });

  it("persists jobs across a close and reopen", async () => {
    const id = randomUUID();
    await db.insert(mediaJobs).values({
      id,
      accessTokenHash: "hash",
      clientHash: "client",
      sourceUrl: "https://example.com/watch/persisted",
      normalizedUrl: "https://example.com/watch/persisted",
      platform: "generic",
    });
    await closeDatabase();
    initializeDatabase();
    const rows = await db.select().from(mediaJobs);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id);
    expect(rows[0].normalizedUrl).toBe("https://example.com/watch/persisted");
  });

  it("derives a safe database path beside the job directory", () => {
    delete process.env.SQLITE_DATABASE_PATH;
    process.env.MEDIA_STORAGE_DIR = path.join(tempDir, "state", "jobs");
    expect(databasePath()).toBe(path.join(tempDir, "state", "medialift.sqlite"));
    expect(fs.existsSync(databasePath())).toBe(false);
  });

  it("reports initialization failures without exposing a working client", () => {
    // A directory cannot be opened as a SQLite database file.
    process.env.SQLITE_DATABASE_PATH = tempDir;
    expect(() => initializeDatabase()).toThrow(DatabaseInitializationError);
    expect(isDatabaseConfigured()).toBe(false);
    expect(sqliteClient()).toBeNull();
    expect(databaseInitializationError()).toBeTruthy();
  });
});
