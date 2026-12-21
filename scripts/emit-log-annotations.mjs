#!/usr/bin/env node
/**
 * Emit a captured log as bounded Checks/workflow annotations.
 *
 * Usage: node scripts/emit-log-annotations.mjs LOG_FILE [TITLE]
 *
 * ANSI styling is removed for readable diagnostics. Chunk titles carry their
 * one-based index and total so the decoded messages can be reconstructed in
 * order. This is a diagnostics channel only; it never changes the logged
 * command's exit status.
 */
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/emit-log-annotations.mjs LOG_FILE [TITLE]");
  process.exit(2);
}

const title = process.argv[3] || "Command diagnostics";
const payloadBudget = 2400;
const completeLineBudget = 3000;
const escapeData = (value) =>
  value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (value) =>
  escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");

// Vitest uses ANSI styling for otherwise plain diagnostic text. The original
// log remains untouched on disk and is still printed by the calling step.
const input = readFileSync(file, "utf8").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") || "No output was captured.";
const chunks = [];
let current = "";
let currentBytes = 0;
for (const character of input) {
  const characterBytes = Buffer.byteLength(escapeData(character), "utf8");
  if (current && currentBytes + characterBytes > payloadBudget) {
    chunks.push(current);
    current = "";
    currentBytes = 0;
  }
  current += character;
  currentBytes += characterBytes;
}
if (current || chunks.length === 0) chunks.push(current);

for (const [index, chunk] of chunks.entries()) {
  const chunkTitle = `${title} [${index + 1}/${chunks.length}]`;
  const line = `::error title=${escapeProperty(chunkTitle)}::${escapeData(chunk)}`;
  if (Buffer.byteLength(line, "utf8") > completeLineBudget) {
    throw new Error("Diagnostic annotation exceeded its complete-line budget");
  }
  console.log(line);
}
