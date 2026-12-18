import { randomUUID } from "node:crypto";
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
