#!/usr/bin/env node
/**
 * Safe first-deploy schema bootstrap for Render and other Docker hosts.
 * Creates the initial tables/indexes only; future schema changes still require
 * versioned migrations. Existing tables and rows are never dropped or altered.
 */
import { readFileSync } from "node:fs";
import { Pool } from "pg";

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("[db-bootstrap] DATABASE_URL is missing; cannot initialize job storage.");
  process.exit(1);
}

const sql = readFileSync(new URL("../drizzle/render-bootstrap.sql", import.meta.url), "utf8");
const pool = new Pool({
  connectionString: url,
  max: 1,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 1000,
});

try {
  await pool.query(sql);
  console.log("[db-bootstrap] PostgreSQL tables and indexes are ready.");
} catch (error) {
  console.error("[db-bootstrap] Schema initialization failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
