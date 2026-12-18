#!/usr/bin/env node
/**
 * prebuild guard for self-hosted fonts.
 *
 * Why this exists: `next/font/local` fails the build with "Font file not found"
 * when a binary font asset is missing from the checkout — which is exactly what
 * broke the first Vercel deployment (the .woff2 files lived outside git).
 *
 * The fonts are committed twice:
 *   1. src/app/fonts/<name>.woff2      — the binary used by next/font/local
 *   2. src/app/fonts/<name>.woff2.b64  — a text-safe base64 copy
 *
 * If the binary is missing (fresh clone with LFS/binary filters, CI artefact
 * restore, zip export, …) this script restores it from the text copy. No network
 * access is required and the typography system is never silently downgraded.
 * If neither copy exists, the build fails here with instructions.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fontsDir = join(root, "src", "app", "fonts");
const FONTS = [
  { file: "plus-jakarta-sans-latin-var.woff2", minBytes: 10_000 },
  { file: "geist-mono-latin-var.woff2", minBytes: 8_000 },
];

mkdirSync(fontsDir, { recursive: true });

let restored = 0;
const missing = [];

for (const font of FONTS) {
  const target = join(fontsDir, font.file);
  const backup = `${target}.b64`;
  const targetOk = existsSync(target) && statSync(target).size >= font.minBytes;

  if (targetOk) {
    console.log(`[fonts] ok       ${font.file} (${statSync(target).size} bytes)`);
    continue;
  }
  if (existsSync(backup)) {
    const decoded = Buffer.from(readFileSync(backup, "utf8").trim(), "base64");
    if (decoded.length < font.minBytes) {
      missing.push(`${font.file} (backup too small: ${decoded.length} bytes)`);
      continue;
    }
    writeFileSync(target, decoded);
    restored += 1;
    console.log(`[fonts] restored ${font.file} (${decoded.length} bytes from ${font.file}.b64)`);
    continue;
  }
  missing.push(font.file);
}

if (missing.length > 0) {
  console.error("[fonts] FATAL: missing font assets:");
  for (const item of missing) console.error(`  - ${item}`);
  console.error(
    "\nRestore them from a machine that has the originals, or re-download the OFL fonts:\n" +
      "  curl -fsSL 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@200..800&display=swap' -A 'Mozilla/5.0' | grep -o 'https://[^)]*\\.woff2' | tail -1\n" +
      "  curl -fsSL 'https://fonts.googleapis.com/css2?family=Geist+Mono:wght@100..900&display=swap' -A 'Mozilla/5.0' | grep -o 'https://[^)]*\\.woff2' | tail -1\n" +
      "then save them as src/app/fonts/plus-jakarta-sans-latin-var.woff2 and src/app/fonts/geist-mono-latin-var.woff2\n" +
      "and regenerate the text backups:\n" +
      "  for f in src/app/fonts/*.woff2; do base64 -w0 \"$f\" > \"$f.b64\"; done\n",
  );
  process.exit(1);
}

console.log(`[fonts] ready (${restored} restored from text backups)`);
