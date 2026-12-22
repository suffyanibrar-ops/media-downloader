#!/usr/bin/env node
/**
 * Verify every real API matrix case in the production UI with real Chromium.
 *
 * Failed extractions are submitted in the browser too; they are never copied
 * into the report without a UI observation. Successful cases must explicitly
 * select the expected format, complete a native Chromium download, independently
 * verify the same job endpoint's headers/bytes, and pass an appropriate file
 * inspector. Bounded playlists instead require matching independent API/UI
 * metadata and UI cleanup; they are metadata_verified, never file deliveries.
 * Separate API-job comparisons remain visible as information. The loopback
 * workflow's opt-in MEDIA_MATRIX_CLIENT_IP isolates API/browser admission state.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { chromium } from "@playwright/test";
import { contentDispositionFilename, containerHints, magicType, mimeMatchesInspected } from "./browser-media-checks.mjs";
import { selectGalleryItem } from "./browser-gallery-selection.mjs";
import { comparePlaylistMetadata } from "./browser-playlist-checks.mjs";
import {
  classifyCaughtError, classifyFailedChecks, classifyTerminalCode, displayedErrorCode, itemErrorCode,
  isBrowserAdmissionRateLimited,
} from "./browser-case-classification.mjs";

const reportPath = process.env.REAL_MEDIA_MATRIX_REPORT;
const baseUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
const outputDir = path.resolve(process.env.BROWSER_MATRIX_OUTPUT_DIR ?? ".runtime/live-matrix/browser");
const ffprobe = process.env.MEDIA_FFPROBE_PATH ?? "ffprobe";
const pdfinfo = process.env.PDFINFO_PATH ?? "pdfinfo";
const requireSuccess = process.env.REQUIRE_SUCCESS === "true";
const matrixClientIp = process.env.MEDIA_MATRIX_CLIENT_IP?.trim() ?? "";
if (matrixClientIp && !isIP(matrixClientIp)) throw new Error("MEDIA_MATRIX_CLIENT_IP must be a valid IP address");
const matrixHeaders = matrixClientIp ? { "X-Forwarded-For": matrixClientIp } : {};

if (!reportPath) throw new Error("REAL_MEDIA_MATRIX_REPORT must point to a real API matrix report");
const matrix = JSON.parse(fs.readFileSync(reportPath, "utf8"));
if (!Array.isArray(matrix.cases)) throw new Error("The real API matrix report has no cases array");
fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(path.join(outputDir, ".tmp"), { recursive: true });
const outputPath = path.join(outputDir, "browser-matrix.json");
const summaryPath = path.join(outputDir, "browser-matrix-summary.md");
const results = [];
let browserVersion = "not launched";
const sensitiveField = /token|secret|cookie|authorization|signature|^sig$|expires|key-pair-id/i;

function collectTraceSecrets(value, secrets, field = "") {
  if (Array.isArray(value)) {
    for (const item of value) collectTraceSecrets(item, secrets, field);
    return;
  }
  if (value && typeof value === "object") {
    if (typeof value.name === "string" && sensitiveField.test(value.name)) {
      collectTraceSecrets(value.value, secrets, value.name);
    }
    for (const [key, item] of Object.entries(value)) collectTraceSecrets(item, secrets, key);
    return;
  }
  if (typeof value !== "string") return;
  if (sensitiveField.test(field) && value.length >= 8) secrets.add(value);
  const candidate = value.trim();
  if (/^(https?:\/\/|\/)/.test(candidate)) {
    try {
      const url = new URL(candidate, baseUrl);
      for (const [key, item] of url.searchParams) {
        if (sensitiveField.test(key) && item.length >= 8) secrets.add(item);
      }
    } catch { /* not a URL */ }
  }
  if (/^[[{]/.test(candidate)) {
    try { collectTraceSecrets(JSON.parse(candidate), secrets); } catch { /* plain text */ }
  }
}

function redact(value, field = "") {
  if (Array.isArray(value)) return value.map((item) => redact(item, field));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      /token|secret|cookie|authorization/i.test(key) ? "<redacted>" : redact(item, key),
    ]));
  }
  if (typeof value === "string") {
    const sanitized = value
      .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => safeUrl(url))
      .replace(/(token|jobToken|accessToken|authorization)(["']?\s*[:=]\s*["']?)[^\s,&"'}]+/gi, "$1$2<redacted>");
    return /sha256|filename/i.test(field) ? sanitized : sanitized.replace(/[A-Za-z0-9_=-]{40,}/g, "<redacted-token>");
  }
  return value;
}

function safeUrl(value) {
  try {
    const original = new URL(value, baseUrl);
    const url = new URL(original.origin + original.pathname);
    for (const key of ["v", "fbid", "id", "set", "type", "story_fbid", "substory_index", "list"]) {
      for (const item of original.searchParams.getAll(key)) url.searchParams.append(key, item);
    }
    return url.toString();
  } catch {
    return "<invalid-url>";
  }
}

function caseSlug(value) {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readDatabaseDiagnostics(jobIds) {
  const database = process.env.MEDIA_MATRIX_DATABASE;
  const ids = [...new Set(jobIds.filter(Boolean))];
  if (!database || !fs.existsSync(database) || ids.length === 0) return [];
  const script = `
import json, sqlite3, sys
from pathlib import Path
ids = json.loads(sys.argv[2])
uri = Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
with sqlite3.connect(uri, uri=True, timeout=10) as connection:
    connection.row_factory = sqlite3.Row
    placeholders = ",".join("?" for _ in ids)
    rows = connection.execute(
        "SELECT id, status, error_code, error_message, error_detail, attempts, download_attempts "
        f"FROM media_jobs WHERE id IN ({placeholders})", ids,
    ).fetchall()
print(json.dumps([dict(row) for row in rows]))
`;
  const output = execFileSync("python3", ["-c", script, database, JSON.stringify(ids)], {
    encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(output);
}

function sanitizeTrace(tracePath, secrets) {
  const script = `
import json, os, re, sys, zipfile
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

path = Path(sys.argv[1])
config = json.loads(sys.stdin.read())
secrets = [value for value in config["secrets"] if len(value) >= 8]
safe_keys = {"v", "fbid", "id", "set", "type", "story_fbid", "substory_index", "list"}
sensitive = re.compile(r"token|secret|cookie|authorization|signature|^sig$|expires|key-pair-id", re.I)
query_sensitive = re.compile(r"([?&](?:token|jobtoken|accesstoken|authorization|sig|signature|expires|key-pair-id|e|t)=)[^&\\s\\\"'<>\\\\}]+", re.I)
absolute_url = re.compile(r"https?://[^\\s\\\"'<>\\\\)\\]]+", re.I)
relative_url = re.compile(r"(?<![A-Za-z0-9])/[^\\s\\\"'<>\\\\?]+\\?[^\\s\\\"'<>\\\\]+")
text_extensions = (".trace", ".network", ".stacks", ".json", ".html", ".htm", ".js", ".css", ".txt", ".xml", ".svg")

def safe_url(value):
    try:
        parts = urlsplit(value)
        query = urlencode([(key, item) for key, item in parse_qsl(parts.query, keep_blank_values=True) if key in safe_keys])
        return urlunsplit((parts.scheme, parts.netloc, parts.path, query, ""))
    except ValueError:
        return "<invalid-url>"

def clean_string(value):
    value = absolute_url.sub(lambda match: safe_url(match.group(0)), value)
    value = relative_url.sub(lambda match: safe_url(match.group(0)), value)
    return query_sensitive.sub(r"\\1<redacted>", value)

def clean(value):
    if isinstance(value, list):
        return [clean(item) for item in value]
    if isinstance(value, dict):
        if isinstance(value.get("name"), str) and sensitive.search(value["name"]) and "value" in value:
            value["value"] = "<redacted>"
        return {key: "<redacted>" if sensitive.search(key) else clean(item) for key, item in value.items()}
    return clean_string(value) if isinstance(value, str) else value

def clean_text(name, text):
    if name.endswith((".trace", ".network")):
        lines = []
        for line in text.splitlines():
            try:
                lines.append(json.dumps(clean(json.loads(line)), separators=(",", ":"), ensure_ascii=False))
            except (ValueError, TypeError):
                lines.append(clean_string(line))
        return "\\n".join(lines) + ("\\n" if text.endswith("\\n") else "")
    if name.endswith(".json"):
        try:
            return json.dumps(clean(json.loads(text)), separators=(",", ":"), ensure_ascii=False)
        except (ValueError, TypeError):
            pass
    return clean_string(text)

temporary = path.with_suffix(path.suffix + ".sanitizing")
text_entries = 0
with zipfile.ZipFile(path, "r") as source, zipfile.ZipFile(temporary, "w") as target:
    for info in source.infolist():
        data = source.read(info.filename)
        if info.filename.endswith(text_extensions):
            text = data.decode("utf-8")
            data = clean_text(info.filename, text).encode("utf-8")
            text_entries += 1
        target.writestr(info, data)
os.replace(temporary, path)
with zipfile.ZipFile(path, "r") as archive:
    assert archive.testzip() is None
    entries = len(archive.infolist())
    for info in archive.infolist():
        data = archive.read(info.filename)
        if any(secret.encode("utf-8") in data for secret in secrets):
            raise RuntimeError(f"sensitive marker remains in trace entry {info.filename}")
print(json.dumps({"ok": True, "entries": entries, "textEntries": text_entries, "sensitiveMarkersChecked": len(secrets)}))
`;
  const output = execFileSync("python3", ["-c", script, tracePath], {
    input: JSON.stringify({ secrets }),
    encoding: "utf8", timeout: 60_000, stdio: ["pipe", "pipe", "pipe"],
  });
  return JSON.parse(output);
}

function textPrefix(bytes) {
  return bytes.subarray(0, 2048).toString("utf8").trimStart().toLowerCase();
}

function looksLikeHtml(bytes) {
  const prefix = textPrefix(bytes);
  return prefix.startsWith("<!doctype html") || prefix.startsWith("<html") || prefix.includes("<body");
}

function looksLikeAuthDocument(bytes) {
  const prefix = textPrefix(bytes);
  return /sign in to confirm|log in to continue|sign in \| linkedin|authwall|checkpoint\/challenge/.test(prefix);
}

function inspectDownload(filePath, bytes) {
  if (bytes.subarray(0, 4).toString("binary") === "PK\x03\x04" || path.extname(filePath).toLowerCase() === ".zip") {
    const script = `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    rows = archive.infolist()
    names = [row.filename for row in rows]
    uncompressed = sum(row.file_size for row in rows)
    within_limits = bool(rows) and len(rows) <= 10000 and 0 < uncompressed <= 268435456
    bad = archive.testzip() if within_limits else "inspection limit exceeded"
    print(json.dumps({
        "ok": within_limits and bad is None,
        "badMember": bad,
        "memberCount": len(rows),
        "uncompressedBytes": uncompressed,
        "hasUnsafePaths": any(name.startswith(("/", chr(92))) or (len(name) >= 2 and name[1] == ":") or ".." in name.replace(chr(92), "/").split("/") for name in names),
        "members": [{"name": row.filename, "size": row.file_size, "compressedSize": row.compress_size} for row in rows[:200]],
    }))
`;
    const output = execFileSync("python3", ["-c", script, filePath], {
      encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"],
    });
    return { kind: "zip", zip: JSON.parse(output) };
  }
  if (bytes.subarray(0, 5).toString("binary") === "%PDF-") {
    const output = execFileSync(pdfinfo, [filePath], {
      encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"],
    });
    const fields = Object.fromEntries(output.split(/\r?\n/).map((line) => {
      const index = line.indexOf(":");
      return index < 0 ? [line, ""] : [line.slice(0, index), line.slice(index + 1).trim()];
    }));
    return {
      kind: "pdf",
      pdf: {
        ok: Number(fields.Pages) > 0 && fields.Encrypted?.toLowerCase() !== "yes",
        pages: Number(fields.Pages) || null,
        encrypted: fields.Encrypted ?? null,
        pageSize: fields["Page size"] ?? null,
        pdfVersion: fields["PDF version"] ?? null,
      },
    };
  }
  const output = execFileSync(ffprobe, [
    "-v", "error",
    "-show_entries", "format=format_name,size,duration:format_tags=major_brand:stream=codec_type,codec_name,width,height",
    "-of", "json", filePath,
  ], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
  const hints = containerHints(bytes);
  return { kind: "media", magicType: magicType(bytes, hints), containerHints: hints, ...JSON.parse(output) };
}

function downloadLengthsConsistent(responses, byteSize) {
  return responses.every((response) => {
    const headers = response.headers;
    if (response.status === 200 && headers["content-length"]) {
      return Number(headers["content-length"]) === byteSize;
    }
    if (response.status === 206) {
      const total = String(headers["content-range"] ?? "").match(/\/(\d+)$/)?.[1];
      if (total) return Number(total) === byteSize;
      if (headers["content-length"]) return Number(headers["content-length"]) <= byteSize;
    }
    return true;
  });
}

async function waitForOutcome(page, stage) {
  const readyText = stage === "extraction" ? "Available formats" : "Your file is ready";
  const timeout = stage === "extraction" ? 360_000 : 660_000;
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const alert = page.locator("#downloader [role=alert]").first();
    if (await alert.isVisible().catch(() => false)) {
      const text = (await alert.innerText().catch(() => "")).trim();
      if (text) return { outcome: "error", text: text.slice(0, 1200) };
    }
    if (await page.getByText(readyText, { exact: true }).isVisible().catch(() => false)) {
      return { outcome: "ready", text: readyText };
    }
    if (stage === "extraction" && await page.getByText("The extractor did not return downloadable formats for this link.", { exact: true }).isVisible().catch(() => false)) {
      return { outcome: "no_formats", text: "The extractor did not return downloadable formats" };
    }
    if (stage === "extraction" && await page.getByText("Playlist entries", { exact: true }).isVisible().catch(() => false)) {
      return { outcome: "playlist", text: "Playlist entries" };
    }
    await page.waitForTimeout(250);
  }
  return { outcome: "timeout", text: `${stage} timed out after ${timeout}ms` };
}

function writeEvidence(appendSummary = false) {
  const verified = results.filter((result) => result.result === "success").length;
  const failed = results.filter((result) => result.result === "failed").length;
  const notDeliverable = results.filter((result) => result.result === "not_deliverable").length;
  const metadataVerified = results.filter((result) => result.result === "metadata_verified").length;
  const classifications = {};
  for (const result of results) {
    const classification = result.classification ?? "unclassified";
    classifications[classification] = (classifications[classification] ?? 0) + 1;
  }
  const safeResults = redact(results);
  const evidence = {
    schemaVersion: 4,
    mode: "every case submitted in production UI; native Chromium downloads + independent endpoint/header and file inspection; bounded playlist metadata compared independently",
    baseUrl,
    browserVersion,
    sourceMatrix: reportPath,
    successDefinition: "exact UI format selection + native download + independent same-job endpoint GET with matching bytes/filename/MIME + ffprobe/PDF/ZIP inspection; playlists require matching bounded API/UI metadata and are metadata_verified, never file deliveries; cross-job API comparisons are informational",
    totals: { cases: results.length, verified, failed, notDeliverable, metadataVerified, classifications },
    results: safeResults,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
  const lines = [
    "### Real Chromium UI delivery",
    "",
    "Every case was opened, filled and submitted in Chromium. Failed extractions include UI evidence; no API result is copied as a browser observation.",
    "Cross-job API comparisons are informational; acceptance uses native bytes and an independent GET of the same browser job. Playlist metadata is reported separately, never as a file delivery.",
    "",
    `Verified browser downloads: **${verified}** · metadata-only playlists verified: **${metadataVerified}** · failed: **${failed}** · not deliverable: **${notDeliverable}**`,
    `Classifications: **${JSON.stringify(classifications)}**`,
    "",
    "| Case | Browser result | Classification | Bytes | Same-job bytes match | Cross-job API SHA match (info) | Evidence |",
    "| --- | --- | --- | ---: | --- | --- | --- |",
  ];
  for (const result of safeResults) {
    const detail = String(result.failureReason ?? result.artifacts?.evidence ?? "all passed").replaceAll("|", "\\|").replaceAll("\n", " ");
    lines.push(`| ${result.caseId} | ${result.result} | ${result.classification ?? "unclassified"} | ${result.byteSize ?? "—"} | ${result.checks?.fileEndpointMatchesNativeDownload ?? "—"} | ${result.sha256MatchesApi ?? "—"} | ${detail} |`);
  }
  fs.writeFileSync(summaryPath, `${lines.join("\n")}\n`);
  if (appendSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }
  return evidence;
}

function summarizeApiCalls(calls) {
  return calls.slice(-4).map((call) => ({
    method: call.method,
    path: String(call.url ?? "").replace(/^https?:\/\/[^/]+/i, "").split("?", 1)[0].slice(0, 160),
    status: call.status,
    errorCode: call.responseBody?.error?.code ?? call.responseBody?.job?.error?.code,
    jobStatus: call.responseBody?.job?.status ?? call.responseBody?.status,
  }));
}

function compactBrowserResult(result) {
  const keys = [
    "caseId", "result", "classification", "apiJobId", "browserJobId", "expectedFormatId", "selectedUiFormatId", "requestedFormatId",
    "formatComparison", "apiComparison", "selectedItemIndex", "selectedItemPosition", "selectedMediaType", "suggestedFilename", "endpointFileName",
    "byteSize", "sha256", "sha256MatchesApi", "stage", "failureStage",
    "uiExtractionOutcome", "uiJobStatus", "uiErrorCode", "uiExtractionProvider", "uiMediaType",
    "uiCanonicalUrl", "uiPlaylistTitle", "playlistComparison", "playlistCleanup", "apiExtractionResult", "apiDownloadResult", "temporaryFileDeleted",
    "databaseDiagnostic", "apiCallSummary",
  ];
  const compact = Object.fromEntries(keys.filter((key) => result[key] !== undefined).map((key) => [key, result[key]]));
  compact.checks = {
    allPassed: result.checks.allPassed ?? null,
    failed: Object.entries(result.checks).filter(([, passed]) => !passed).map(([name]) => name),
  };
  compact.evidence = result.artifacts?.evidence;
  if (compact.databaseDiagnostic?.error_detail) {
    compact.databaseDiagnostic.error_detail = compact.databaseDiagnostic.error_detail.slice(0, 800);
  }
  if (compact.databaseDiagnostic?.error_message) {
    compact.databaseDiagnostic.error_message = compact.databaseDiagnostic.error_message.slice(0, 300);
  }
  if (result.failureReason) compact.failureReason = result.failureReason.slice(0, 600);
  if (result.uiError) compact.uiError = result.uiError.slice(0, 300);
  if (result.selectedOptionText) compact.selectedOptionText = result.selectedOptionText.slice(0, 200);
  if (result.downloadResponse) {
    compact.downloadHttp = result.downloadResponse.slice(-3).map((response) => ({
      status: response.status,
      contentType: response.headers["content-type"],
      contentLength: response.headers["content-length"],
      contentRange: response.headers["content-range"],
    }));
  }
  if (result.actualFileType) {
    if (result.actualFileType.kind === "media") {
      compact.actualFileType = {
        kind: "media",
        magicType: result.actualFileType.magicType,
        format: result.actualFileType.format?.format_name,
        streams: result.actualFileType.streams?.map((stream) => ({
          codec: stream.codec_name, type: stream.codec_type, width: stream.width, height: stream.height,
        })),
      };
    } else if (result.actualFileType.kind === "zip") {
      const zip = result.actualFileType.zip;
      compact.actualFileType = { kind: "zip", zip: {
        ok: zip.ok, badMember: zip.badMember, memberCount: zip.memberCount,
        uncompressedBytes: zip.uncompressedBytes, hasUnsafePaths: zip.hasUnsafePaths,
      } };
    } else compact.actualFileType = result.actualFileType;
  }
  if (result.jobSnapshots) {
    compact.jobSnapshots = result.jobSnapshots.slice(-3).map((snapshot) => ({
      httpStatus: snapshot.httpStatus, status: snapshot.status, stage: snapshot.stage,
      error: snapshot.error ? { code: snapshot.error.code, message: String(snapshot.error.message ?? "").slice(0, 300) } : undefined,
    }));
  }
  return compact;
}

function workflowCommand(level, title, encoded) {
  const escapeData = (value) => value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const escapeProperty = (value) => escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
  return `::${level} title=${escapeProperty(title)}::${escapeData(encoded)}`;
}

function browserAnnotationLines(evidence) {
  const incomplete = evidence.totals.notDeliverable + evidence.totals.metadataVerified > 0;
  const harnessFailed = evidence.totals.harnessErrors > 0 || Boolean(evidence.harnessError);
  const level = harnessFailed || evidence.totals.failed > 0 || (requireSuccess && incomplete) ? "error" : "notice";
  const title = "Real browser acceptance report";
  const lineFor = (payload, index = 1, total = 1) => workflowCommand(level, `${title} [${index}/${total}]`, JSON.stringify(payload));
  const withinBudget = (lines) => lines.length > 0 && lines.length <= 10 && lines.every((line) => Buffer.byteLength(line) <= 3500);
  const artifact = {
    fullEvidenceArtifact: "real-media-matrix-report",
    fullEvidencePath: outputPath,
  };
  const harnessError = evidence.harnessError ? {
    stage: String(evidence.harnessError.stage ?? "unknown").slice(0, 80),
    message: String(evidence.harnessError.message ?? evidence.harnessError).slice(0, 1500),
  } : null;
  const primaryBase = {
    totals: evidence.totals,
    ...(harnessError ? { harnessError } : {}),
  };
  const groups = [];
  let current = { ...primaryBase, results: [] };
  for (const result of evidence.results.map(compactBrowserResult)) {
    const candidate = { ...current, results: [...current.results, result] };
    if (current.results.length > 0 && Buffer.byteLength(lineFor(candidate)) > 3000) {
      groups.push(current);
      current = { ...primaryBase, results: [result] };
    } else current = candidate;
  }
  if (current.results.length > 0 || groups.length === 0) groups.push(current);
  const lines = groups.map((payload, index) => lineFor(payload, index + 1, groups.length));
  if (withinBudget(lines)) return lines;

  // Annotations are a convenience, not a reason to erase a completed browser
  // run. Preserve every case's outcome in a smaller self-contained payload.
  const fallbackBase = {
    schemaVersion: 1,
    evidenceScope: "Annotation-budget fallback; full checks and traces are in the workflow artifact",
    annotationBudgetTruncated: true,
    totals: evidence.totals,
    ...artifact,
  };
  if (harnessError) fallbackBase.harnessError = harnessError;
  const fallbackGroups = [];
  let fallbackCurrent = { ...fallbackBase, results: [] };
  for (const result of evidence.results) {
    const compact = {
      caseId: String(result.caseId ?? "unknown").slice(0, 120),
      result: result.result,
      classification: result.classification,
      stage: result.stage,
      failureStage: result.failureStage,
      failureReason: String(result.failureReason ?? "").slice(0, 240) || undefined,
      evidence: String(result.artifacts?.evidence ?? "").slice(0, 300) || undefined,
    };
    const candidate = { ...fallbackCurrent, results: [...fallbackCurrent.results, compact] };
    if (fallbackCurrent.results.length > 0 && Buffer.byteLength(lineFor(candidate)) > 3000) {
      fallbackGroups.push(fallbackCurrent);
      fallbackCurrent = { ...fallbackBase, results: [compact] };
    } else fallbackCurrent = candidate;
  }
  if (fallbackCurrent.results.length > 0 || fallbackGroups.length === 0) fallbackGroups.push(fallbackCurrent);
  const fallbackLines = fallbackGroups.map((payload, index) => lineFor(payload, index + 1, fallbackGroups.length));
  if (withinBudget(fallbackLines)) return fallbackLines;

  // Even malformed/oversized totals must not prevent an honest final marker.
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return [workflowCommand(level, `${title} [budget fallback]`, JSON.stringify({
    schemaVersion: 1,
    evidenceScope: "Per-case annotations omitted at the budget boundary; full evidence is in the workflow artifact",
    annotationBudgetTruncated: true,
    cases: count(evidence.totals.cases),
    verified: count(evidence.totals.verified),
    failed: count(evidence.totals.failed),
    notDeliverable: count(evidence.totals.notDeliverable),
    metadataVerified: count(evidence.totals.metadataVerified),
    harnessError: harnessError ?? undefined,
    ...artifact,
  }))];
}

function emitFatalHarnessEvidence(stage, error) {
  const message = redact(error instanceof Error ? error.stack || error.message : String(error)).slice(0, 4000);
  const fatal = {
    schemaVersion: 4,
    mode: `${stage} failed before any production UI case was submitted`,
    baseUrl,
    browserVersion,
    sourceMatrix: reportPath,
    totals: {
      cases: matrix.cases.length,
      verified: 0,
      failed: 0,
      notDeliverable: 0,
      metadataVerified: 0,
      harnessErrors: 1,
      classifications: {},
    },
    results: [],
    casesNotRun: matrix.cases.map((item) => item.caseId),
    harnessError: { stage, message },
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(fatal, null, 2)}\n`);
  const summary = [
    "### Real Chromium UI delivery",
    "",
    `**Harness failure during ${stage}; no UI cases were submitted.**`,
    "",
    `Cases not run: **${matrix.cases.length}**. No provider or application outcome is inferred.`,
    "",
    "```text",
    message.replaceAll("`", "'"),
    "```",
  ];
  fs.writeFileSync(summaryPath, `${summary.join("\n")}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join("\n")}\n`);
  }
  for (const line of browserAnnotationLines(fatal)) console.log(line);
}

let browser;
try {
  if (matrix.cases.length > 0) {
    try {
      browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
      });
    } catch (error) {
      emitFatalHarnessEvidence("browserLaunch", error);
      throw error;
    }
    browserVersion = browser.version();
  }
  for (const item of matrix.cases) {
    const slug = caseSlug(item.caseId);
    const caseDir = path.join(outputDir, "cases", slug);
    fs.mkdirSync(caseDir, { recursive: true });
    const result = {
      caseId: item.caseId,
      result: "failed",
      classification: "unclassified",
      apiJobId: item.jobId,
      expectedFormatId: item.selectedFormat?.id,
      stage: "open",
      checks: {},
      apiExtractionResult: item.extractionResult,
      apiDownloadResult: item.downloadResult,
      artifacts: {
        evidence: `cases/${slug}/evidence.json`,
        trace: `cases/${slug}/trace.zip`,
        screenshots: [`cases/${slug}/01-submitted.png`, `cases/${slug}/02-extraction.png`],
      },
    };
    results.push(result);
    let context;
    let page;
    let temporaryPath;
    const jobSnapshots = [];
    const fileResponses = [];
    const responsePromises = [];
    const traceSecrets = new Set();
    const evidence = {
      schemaVersion: 4,
      caseId: item.caseId,
      submittedUrl: item.inputUrl,
      expectedPlatform: item.expectedPlatform,
      environment: baseUrl,
      browser: `Chromium ${browserVersion}`,
      apiMatrix: {
        jobId: item.jobId,
        canonicalUrl: item.canonicalUrl,
        normalizedUrl: item.normalizedUrl,
        detectedPlatform: item.detectedPlatform,
        extractionProvider: item.extractionProvider,
        extractionResult: item.extractionResult,
        mediaType: item.mediaType,
        mediaItemTypes: item.mediaItemTypes,
        availableQualities: item.availableQualities,
        selectedFormat: item.selectedFormat,
        downloadResult: item.downloadResult,
        failureReason: item.failureReason,
        extractionError: item.extractionError,
        downloadError: item.downloadError,
      },
      console: [], pageErrors: [], requestFailures: [], apiCalls: [], jobSnapshots, fileResponses,
    };
    try {
      context = await browser.newContext({ acceptDownloads: true, baseURL: baseUrl, extraHTTPHeaders: matrixHeaders });
      await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
      page = await context.newPage();
      page.setDefaultTimeout(120_000);
      evidence.userAgent = await page.evaluate(() => navigator.userAgent);
      page.on("console", (message) => {
        if (["warning", "error"].includes(message.type())) {
          evidence.console.push(redact({ type: message.type(), text: message.text().slice(0, 2000), location: message.location() }));
        }
      });
      page.on("pageerror", (error) => evidence.pageErrors.push(redact(error.message.slice(0, 2000))));
      page.on("requestfailed", (request) => {
        collectTraceSecrets(request.url(), traceSecrets);
        evidence.requestFailures.push(redact({ method: request.method(), url: safeUrl(request.url()), resourceType: request.resourceType(), failure: request.failure() }));
      });
      page.on("response", (response) => {
        const url = new URL(response.url(), baseUrl);
        const request = response.request();
        collectTraceSecrets(request.url(), traceSecrets);
        collectTraceSecrets(request.postData(), traceSecrets);
        if (url.origin === new URL(baseUrl).origin && /\/api\/v1\/jobs\/[^/]+\/file$/.test(url.pathname)) return;
        if (url.origin !== new URL(baseUrl).origin || !url.pathname.startsWith("/api/")) return;
        const promise = (async () => {
          const isProgress = /\/progress$/.test(url.pathname);
          let body = null;
          try {
            const text = await response.text();
            try {
              const parsed = JSON.parse(text);
              collectTraceSecrets(parsed, traceSecrets);
              body = redact(parsed);
            } catch { body = redact(text.slice(0, 12_000)); }
          } catch (error) { body = { captureError: String(error) }; }
          const call = redact({
            method: request.method(), url: safeUrl(response.url()), status: response.status(),
            headers: Object.fromEntries(Object.entries(response.headers()).filter(([key]) => /^(content-type|content-length|content-disposition|location)$/i.test(key))),
            requestBody: redact(request.postData()), responseBody: body,
          });
          if (isProgress && body && typeof body === "object") {
            jobSnapshots.push({
              httpStatus: response.status(), url: safeUrl(response.url()), status: body.status,
              stage: body.stage, progress: body.progress, error: body.error,
            });
            if (jobSnapshots.length > 20) jobSnapshots.shift();
            if (response.status() >= 400) evidence.apiCalls.push(call);
          } else {
            evidence.apiCalls.push(call);
          }
        })();
        responsePromises.push(promise);
      });

      result.stage = "submittingInUi";
      await page.goto("/", { waitUntil: "domcontentloaded" });
      await page.getByLabel("Media link").fill(item.inputUrl);
      await page.screenshot({ path: path.join(caseDir, "01-submitted.png"), fullPage: true });
      await page.getByRole("button", { name: "Get formats" }).click();
      result.checks.uiSubmitted = true;
      result.stage = "extractingInUi";
      const extraction = await waitForOutcome(page, "extraction");
      result.uiExtractionOutcome = extraction.outcome;
      result.uiError = extraction.outcome === "error" ? extraction.text : undefined;
      evidence.resultText = (await page.locator("#downloader").innerText().catch(() => "")).slice(0, 20_000);
      await page.screenshot({ path: path.join(caseDir, "02-extraction.png"), fullPage: true });
      result.checks.uiTerminalObserved = extraction.outcome !== "timeout";
      await Promise.allSettled(responsePromises);
      const jobCall = [...evidence.apiCalls].reverse().find((call) => call.responseBody?.job);
      const uiJob = jobCall?.responseBody?.job;
      result.uiJobStatus = uiJob?.status;
      result.uiErrorCode = uiJob?.error?.code;
      result.uiExtractionProvider = uiJob?.media?.extractor;
      result.uiMediaType = uiJob?.media?.kind;
      result.uiCanonicalUrl = uiJob?.media?.resolvedUrl || uiJob?.media?.webpageUrl;
      const uiFormats = uiJob?.media?.formats ?? [];
      const uiItems = uiJob?.media?.items ?? [];
      result.uiAvailableFormats = [
        ...uiFormats,
        ...uiItems.flatMap((mediaItem) => mediaItem.formats ?? []),
      ].map((format) => ({ id: format.id, label: format.label, kind: format.kind, itemIndex: format.itemIndex }));

      if (extraction.outcome === "playlist") {
        result.stage = "validatingPlaylist";
        result.browserJobId = uiJob?.id;
        result.uiPlaylistTitle = uiJob?.media?.title;
        evidence.mediaText = (await page.locator('section[aria-label="Extracted media"]').innerText().catch(() => "")).slice(0, 12_000);
        const playlist = comparePlaylistMetadata(item.playlist, uiJob?.media, safeUrl);
        result.playlistComparison = playlist.comparison;
        const openButtons = page.locator("#downloader").getByRole("button", { name: "Open", exact: true });
        const renderedEntries = await openButtons.count();
        const expectedRenderedEntries = uiItems.filter((mediaItem) => typeof mediaItem.entryUrl === "string").length;
        const unavailable = uiJob?.media?.unavailableItemCount;
        const unavailableText = unavailable > 0
          ? `${unavailable} more ${unavailable === 1 ? "entry is" : "entries are"} outside this bounded result.`
          : null;
        Object.assign(result.checks, playlist.checks, {
          playlistEntriesVisible: await page.getByText("Playlist entries", { exact: true }).isVisible().catch(() => false),
          playlistRenderedEntryCount: renderedEntries === expectedRenderedEntries && renderedEntries === uiItems.length,
          playlistUnavailableCountVisible: unavailableText
            ? await page.getByText(unavailableText, { exact: true }).isVisible().catch(() => false)
            : unavailable === 0,
        });
        const cleanupPath = result.browserJobId ? `/api/v1/jobs/${result.browserJobId}` : null;
        const cleanupResponsePromise = cleanupPath
          ? page.waitForResponse((response) => response.request().method() === "DELETE"
            && new URL(response.url()).pathname === cleanupPath, { timeout: 30_000 }).catch(() => null)
          : null;
        if (cleanupPath) await page.getByRole("button", { name: "New link", exact: true }).click().catch(() => undefined);
        const cleanupResponse = cleanupResponsePromise ? await cleanupResponsePromise : null;
        result.playlistCleanup = cleanupResponse
          ? { httpStatus: cleanupResponse.status(), ok: cleanupResponse.ok() }
          : { ok: false, error: "No successful UI cancellation response observed" };
        result.checks.playlistJobCancelled = cleanupResponse?.ok() === true;
        result.checks.allPassed = Object.values(result.checks).every(Boolean);
        if (result.checks.allPassed) {
          result.result = "metadata_verified";
          result.classification = "playlist_metadata_verified";
          result.stage = "validated";
        } else {
          result.result = "failed";
          const presentationOrCleanupFailed = !result.checks.playlistEntriesVisible
            || !result.checks.playlistRenderedEntryCount || !result.checks.playlistUnavailableCountVisible
            || !result.checks.playlistJobCancelled;
          result.classification = presentationOrCleanupFailed ? "application_defect" : "api_ui_metadata_conflict";
          result.failureReason = `Playlist metadata/rendering checks failed: ${Object.entries(result.checks).filter(([, passed]) => !passed).map(([name]) => name).join(", ")}`;
        }
        continue;
      }

      if (extraction.outcome !== "ready") {
        if (extraction.outcome === "timeout") throw new Error(extraction.text);
        const apiDelivered = item.downloadResult === "success";
        const apiCode = itemErrorCode(item);
        const displayedApiCode = apiCode && extraction.text.includes(apiCode) ? apiCode : null;
        const terminalSnapshot = [...jobSnapshots].reverse().find((snapshot) => snapshot.error?.code);
        const observedCode = terminalSnapshot?.error?.code ?? result.uiErrorCode
          ?? displayedErrorCode(extraction.text) ?? displayedApiCode;
        if (isBrowserAdmissionRateLimited(evidence.apiCalls, baseUrl)) {
          result.result = "failed";
          result.classification = "harness_defect";
          result.uiErrorCode = observedCode ?? "RATE_LIMITED";
          result.stage = "uiExtractionTerminal";
          result.failureReason = "The browser harness's own extract admission returned HTTP 429 RATE_LIMITED before provider extraction; isolate the API/browser admission windows and rerun";
          result.checks.browserAdmissionAccepted = false;
          result.checks.uiErrorObserved = extraction.outcome === "error" || extraction.outcome === "no_formats";
          result.checks.noDownloadAttempted = true;
          evidence.harnessError = "Browser admission rate limit exhausted; this is not provider or application delivery evidence";
          continue;
        }
        if (item.extractionResult === "playlist_metadata") {
          result.result = "failed";
          result.classification = "api_ui_metadata_conflict";
          result.stage = "uiExtractionTerminal";
          result.failureReason = `The separate API job returned bounded playlist metadata, but the UI ended at ${extraction.outcome}: ${extraction.text}`;
          result.checks.uiErrorObserved = extraction.outcome === "error" || extraction.outcome === "no_formats";
          result.checks.noDownloadAttempted = true;
          continue;
        }
        if (terminalSnapshot) result.uiJobStatus = terminalSnapshot.status ?? "failed";
        const terminal = classifyTerminalCode(observedCode, { stage: "uiExtractionTerminal", apiDelivered });
        const contentUnavailable = extraction.outcome === "no_formats" || terminal?.result === "not_deliverable";
        if (terminal) {
          result.uiErrorCode = terminal.code;
          result.result = terminal.result;
          result.classification = terminal.classification;
        } else {
          result.result = contentUnavailable ? "not_deliverable" : "failed";
          result.classification = contentUnavailable
            ? "content_or_provider_unavailable"
            : (apiDelivered ? "api_ui_outcome_conflict" : "unclassified");
        }
        result.stage = "uiExtractionTerminal";
        result.failureReason = apiDelivered
          ? `The separate API job delivered media, but the UI ended at ${extraction.outcome}: ${extraction.text}`
          : extraction.text || item.failureReason || "No downloadable media was returned";
        result.checks.uiErrorObserved = extraction.outcome === "error" || extraction.outcome === "no_formats";
        result.checks.noDownloadAttempted = true;
        continue;
      }

      result.checks.uiFormatsVisible = true;
      result.stage = "selectingFormat";
      evidence.mediaText = (await page.locator('section[aria-label="Extracted media"]').innerText().catch(() => "")).slice(0, 12_000);
      evidence.formatText = (await page.locator("#format-panel").innerText().catch(() => "")).slice(0, 12_000);
      const requestedSourceIndex = item.selectedFormat?.itemIndex;
      const gallery = selectGalleryItem(uiItems, Number.isInteger(requestedSourceIndex) ? requestedSourceIndex : null);
      const activeItemIndex = gallery.position;
      result.selectedItemIndex = gallery.sourceIndex;
      result.selectedItemPosition = activeItemIndex;
      if (activeItemIndex !== null) {
        const galleryTab = page.locator(`#gallery-tab-${gallery.sourceIndex}`);
        if (await galleryTab.count() !== 1) throw new Error(`Gallery tab for source item ${gallery.sourceIndex} (position ${activeItemIndex}) was not rendered exactly once`);
        await galleryTab.click();
        result.checks.selectedItemMatched = await galleryTab.getAttribute("aria-selected") === "true";
        if (!result.checks.selectedItemMatched) throw new Error(`Gallery tab for source item ${gallery.sourceIndex} did not become selected`);
      } else {
        result.checks.selectedItemMatched = true;
      }
      const itemFormats = gallery.item ? gallery.item.formats ?? [] : uiFormats;
      const apiFormatId = item.selectedFormat?.id;
      const apiFormat = itemFormats.find((format) => format.id === apiFormatId);
      if (apiFormatId && !apiFormat) throw new Error(`UI job no longer offers expected format ${apiFormatId}`);
      const kind = apiFormat?.kind ?? item.selectedFormat?.kind ?? uiJob?.selectedFormat?.kind ?? itemFormats[0]?.kind;
      const kindTab = page.locator(`#format-tab-${kind}`);
      if (kind && await kindTab.count()) await kindTab.click();
      const visibleUiFormats = itemFormats.filter((format) => format.kind === kind);
      const preferredId = apiFormatId ?? uiJob?.selectedFormat?.id;
      let optionIndex = preferredId ? visibleUiFormats.findIndex((format) => format.id === preferredId) : -1;
      if (optionIndex < 0) optionIndex = visibleUiFormats.findIndex((format) => String(format.id).endsWith("best"));
      if (optionIndex < 0) optionIndex = 0;
      const selectedUiFormat = visibleUiFormats[optionIndex];
      if (!selectedUiFormat) throw new Error("The UI job returned no selectable format metadata");
      result.selectedUiFormatId = selectedUiFormat.id;
      result.selectedMediaType = selectedUiFormat.kind;
      await page.waitForTimeout(350);
      const options = page.locator("#format-panel").getByRole("radio");
      if (await options.count() !== visibleUiFormats.length) {
        throw new Error(`Rendered ${await options.count()} radios for ${visibleUiFormats.length} UI formats`);
      }
      const option = options.nth(optionIndex);
      await option.click();
      evidence.selectedOptionText = (await option.innerText()).slice(0, 2000);
      result.selectedOptionText = evidence.selectedOptionText.slice(0, 500);
      result.checks.optionSelectedInUi = await option.getAttribute("aria-checked") === "true";
      if (!result.checks.optionSelectedInUi) throw new Error("The chosen format radio did not become selected");

      result.stage = "startingDownload";
      const downloadRequestPromise = page.waitForRequest((request) =>
        request.method() === "POST" && /\/api\/v1\/jobs\/[^/]+\/download$/.test(new URL(request.url()).pathname),
      { timeout: 30_000 });
      await page.getByRole("button", { name: /^Download/ }).click();
      const downloadRequest = await downloadRequestPromise;
      const posted = downloadRequest.postDataJSON();
      result.browserJobId = new URL(downloadRequest.url()).pathname.split("/")[4];
      result.requestedFormatId = posted.formatId;
      result.checks.selectedFormatMatched = posted.formatId === selectedUiFormat.id;
      result.formatComparison = {
        apiFormatId: apiFormatId ?? null,
        uiFormatId: selectedUiFormat.id,
        matches: apiFormatId ? posted.formatId === apiFormatId : null,
      };
      if (!result.checks.selectedFormatMatched) throw new Error(`UI requested ${posted.formatId}, expected ${selectedUiFormat.id}`);

      result.stage = "waitingForUiCompletion";
      const completion = await waitForOutcome(page, "download");
      if (completion.outcome !== "ready") {
        if (completion.outcome === "timeout") throw new Error(completion.text);
        await Promise.allSettled(responsePromises);
        const terminal = [...jobSnapshots].reverse().find((snapshot) => snapshot.error?.code);
        const terminalCode = terminal?.error?.code ?? result.uiErrorCode ?? displayedErrorCode(completion.text);
        const classified = classifyTerminalCode(terminalCode, {
          stage: "uiDownloadTerminal",
          apiDelivered: item.downloadResult === "success",
        });
        if (classified) {
          result.uiErrorCode = classified.code;
          result.uiJobStatus = terminal?.status ?? "failed";
          result.uiError = completion.text;
          result.result = classified.result;
          result.classification = classified.classification;
          result.stage = "uiDownloadTerminal";
          result.failureReason = completion.text || terminal?.error?.message || "No downloadable media was returned";
          result.checks.downloadErrorObserved = true;
          result.checks.noVerifiedDownload = true;
          continue;
        }
        throw new Error(`UI download ended at ${completion.outcome}: ${completion.text}`);
      }
      result.checks.uiCompleted = true;
      await page.screenshot({ path: path.join(caseDir, "03-completed.png"), fullPage: true });
      result.artifacts.screenshots.push(`cases/${slug}/03-completed.png`);

      result.stage = "savingNativeDownload";
      const saveFileLink = page.getByRole("link", { name: "Save file" });
      const fileHref = await saveFileLink.getAttribute("href");
      if (!fileHref) throw new Error("The Save file link had no file endpoint");
      const fileUrl = new URL(fileHref, page.url());
      collectTraceSecrets(fileUrl.toString(), traceSecrets);
      if (fileUrl.origin !== new URL(baseUrl).origin || !/\/api\/v1\/jobs\/[^/]+\/file$/.test(fileUrl.pathname)) {
        throw new Error("The Save file link did not use the same-origin job file endpoint");
      }
      const nativeDownloadPromise = page.waitForEvent("download", { timeout: 180_000 });
      await saveFileLink.click();
      const nativeDownload = await nativeDownloadPromise;
      await page.waitForTimeout(250);
      result.suggestedFilename = nativeDownload.suggestedFilename();
      const failure = await nativeDownload.failure();
      result.checks.nativeDownloadCompleted = failure === null;
      if (failure) throw new Error(`Chromium download failed: ${failure}`);

      result.stage = "validatingNativeDownload";
      const temporaryName = path.basename(result.suggestedFilename).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) || "download.bin";
      temporaryPath = path.join(outputDir, ".tmp", `${slug}-${temporaryName}`);
      await nativeDownload.saveAs(temporaryPath);
      const bytes = fs.readFileSync(temporaryPath);
      const digest = sha256(bytes);

      // Chromium handles native downloads outside Playwright's page response
      // events. Keep that native event mandatory, then independently GET the
      // same job endpoint to verify its actual headers and identical bytes.
      result.stage = "verifyingFileEndpoint";
      const endpointResponse = await context.request.get(fileUrl.toString());
      const endpointBytes = await endpointResponse.body();
      const headers = Object.fromEntries(Object.entries(endpointResponse.headers())
        .filter(([key]) => /^(content-type|content-length|content-disposition|content-range|accept-ranges|cache-control|etag)$/i.test(key)));
      fileResponses.push({
        method: "GET", url: safeUrl(fileUrl.toString()), status: endpointResponse.status(), headers,
        requestHeaders: { range: null }, capture: "independent endpoint GET; native Chromium download verified separately",
      });
      result.downloadResponse = fileResponses;
      result.checks.fileEndpointMatchesNativeDownload = endpointBytes.equals(bytes);
      const inspected = inspectDownload(temporaryPath, bytes);
      result.byteSize = bytes.length;
      result.sha256 = digest;
      result.actualFileType = inspected;
      const expectedMime = headers["content-type"];
      const expectedFilename = contentDispositionFilename(headers["content-disposition"]);
      result.endpointFileName = expectedFilename;
      result.checks.suggestedFilenameMatched = Boolean(expectedFilename) && result.suggestedFilename === expectedFilename;
      result.checks.browserNonempty = bytes.length > 0;
      result.checks.browserNotHtml = !looksLikeHtml(bytes);
      result.checks.browserNotAuthDocument = !looksLikeAuthDocument(bytes);
      const apiStoredSha = item.download?.stored?.sha256;
      const apiEndpointSha = item.download?.endpoint?.sha256;
      const apiMime = item.download?.apiFile?.mimeType;
      result.apiComparison = {
        available: item.downloadResult === "success" && Boolean(apiStoredSha && apiEndpointSha),
        byteSizeMatches: item.downloadResult === "success" ? bytes.length === item.byteSize : null,
        sha256MatchesStored: apiStoredSha ? digest === apiStoredSha : null,
        sha256MatchesEndpoint: apiEndpointSha ? digest === apiEndpointSha : null,
        suggestedFilenameMatches: item.download?.apiFile?.name ? result.suggestedFilename === item.download.apiFile.name : null,
        mimeMatches: apiMime && expectedMime
          ? String(apiMime).split(";", 1)[0].toLowerCase() === String(expectedMime).split(";", 1)[0].toLowerCase()
          : null,
      };
      result.sha256MatchesApi = apiStoredSha && apiEndpointSha
        ? digest === apiStoredSha && digest === apiEndpointSha
        : null;
      result.checks.fileEndpointHeadersCaptured = fileResponses.length > 0;
      result.checks.fileEndpointHttpSuccess = fileResponses.some((response) => response.status >= 200 && response.status < 300);
      result.checks.fileEndpointContentDisposition = fileResponses.some((response) => /attachment/i.test(response.headers["content-disposition"] ?? ""));
      result.checks.fileEndpointLengthsConsistent = downloadLengthsConsistent(fileResponses, bytes.length);
      result.checks.mimeMatchesInspectedMedia = mimeMatchesInspected(
        expectedMime, inspected, result.selectedMediaType ?? result.uiMediaType ?? item.mediaType,
      );
      if (inspected.kind === "zip") {
        result.checks.zipReadable = inspected.zip.ok && !inspected.zip.hasUnsafePaths && inspected.zip.uncompressedBytes > 0;
        result.checks.inspectorReadable = result.checks.zipReadable;
      } else if (inspected.kind === "pdf") {
        result.checks.pdfReadable = inspected.pdf.ok;
        result.checks.inspectorReadable = result.checks.pdfReadable;
      } else {
        result.checks.ffprobeReadable = Boolean(inspected.format?.format_name);
        result.checks.inspectorReadable = result.checks.ffprobeReadable;
      }
      result.checks.allPassed = Object.values(result.checks).every(Boolean);
      result.result = result.checks.allPassed ? "success" : "failed";
      if (result.result === "success") {
        result.classification = "verified_delivery";
        result.stage = "validated";
      } else {
        result.classification = classifyFailedChecks(result.checks);
        result.failureReason = `Failed checks: ${Object.entries(result.checks).filter(([, passed]) => !passed).map(([name]) => name).join(", ")}`;
      }
    } catch (error) {
      result.result = "failed";
      result.classification = classifyCaughtError(result.stage, result.classification, {
        apiDelivered: item.downloadResult === "success" || item.extractionResult === "playlist_metadata",
        uiCompleted: result.checks.uiCompleted === true,
      });
      result.failureStage = result.stage;
      result.failureReason = (error instanceof Error ? error.message : String(error)).slice(0, 1200);
      const errorEvidence = error instanceof Error ? error.stack : String(error);
      if (result.classification === "harness_defect") evidence.harnessError = errorEvidence;
      else if (result.classification === "application_defect") evidence.applicationError = errorEvidence;
      else evidence.caseError = errorEvidence;
      if (page) {
        result.downloaderText = (await page.locator("#downloader").innerText().catch(() => "")).slice(0, 1500);
        await page.screenshot({ path: path.join(caseDir, "99-case-error.png"), fullPage: true }).catch(() => undefined);
        result.artifacts.screenshots.push(`cases/${slug}/99-case-error.png`);
      }
      result.jobSnapshots = jobSnapshots.slice(-6);
      const logPath = process.env.MEDIA_SERVER_LOG;
      if (logPath && fs.existsSync(logPath)) {
        const jobIds = new Set([item.jobId, result.browserJobId].filter(Boolean));
        const lines = fs.readFileSync(logPath, "utf8").split(/\r?\n/);
        evidence.serverLogTail = lines.filter((line) =>
          [...jobIds].some((jobId) => line.includes(jobId)),
        ).slice(-300).map((line) => redact(line).slice(0, 4000));
        if (evidence.serverLogTail.length > 0) {
          fs.writeFileSync(path.join(caseDir, "server.log"), `${evidence.serverLogTail.join("\n")}\n`);
          result.artifacts.serverLog = `cases/${slug}/server.log`;
        }
      }
    } finally {
      await Promise.allSettled(responsePromises);
      try {
        const diagnostics = readDatabaseDiagnostics([item.jobId, result.browserJobId]);
        evidence.databaseDiagnostics = diagnostics;
        const browserDiagnostic = diagnostics.find((row) => row.id === result.browserJobId);
        if (browserDiagnostic) result.databaseDiagnostic = browserDiagnostic;
      } catch (error) {
        evidence.databaseDiagnosticError = redact(String(error)).slice(0, 1000);
      }
      if (context) {
        const tracePath = path.join(caseDir, "trace.zip");
        try {
          await context.tracing.stop({ path: tracePath });
          evidence.traceSanitization = sanitizeTrace(tracePath, [...traceSecrets]);
          result.checks.traceSanitized = true;
          if (result.result === "success") {
            result.checks.allPassed = Object.entries(result.checks)
              .filter(([name]) => name !== "allPassed")
              .every(([, passed]) => passed === true);
          }
        } catch (error) {
          evidence.traceError = redact(String(error)).slice(0, 1500);
          result.result = "failed";
          result.failureStage ??= "sanitizingTrace";
          result.failureReason = `${result.failureReason ? `${result.failureReason}; ` : ""}trace sanitization failed`;
          result.checks.traceSanitized = false;
          result.checks.allPassed = false;
          fs.rmSync(tracePath, { force: true });
          fs.rmSync(`${tracePath}.sanitizing`, { force: true });
        }
        await context.close().catch(() => undefined);
      }
      if (result.result !== "success") {
        result.apiCallSummary = summarizeApiCalls(evidence.apiCalls);
        result.jobSnapshots ??= jobSnapshots.slice(-6);
      }
      evidence.result = result;
      fs.writeFileSync(path.join(caseDir, "evidence.json"), `${JSON.stringify(redact(evidence), null, 2)}\n`);
      if (temporaryPath && fs.existsSync(temporaryPath)) {
        fs.unlinkSync(temporaryPath);
        result.temporaryFileDeleted = true;
        evidence.result.temporaryFileDeleted = true;
        fs.writeFileSync(path.join(caseDir, "evidence.json"), `${JSON.stringify(redact(evidence), null, 2)}\n`);
      }
      writeEvidence();
    }
  }
} finally {
  if (browser) await browser.close();
}

const caseOrder = new Map(matrix.cases.map((item, index) => [item.caseId, index]));
results.sort((left, right) => (caseOrder.get(left.caseId) ?? 0) - (caseOrder.get(right.caseId) ?? 0));
const evidence = writeEvidence(true);
const serverLog = process.env.MEDIA_SERVER_LOG;
if (serverLog && fs.existsSync(serverLog)) {
  const sanitized = fs.readFileSync(serverLog, "utf8").split(/\r?\n/).map((line) => redact(line).slice(0, 4000)).join("\n");
  fs.writeFileSync(path.join(outputDir, "server.log"), sanitized);
}
for (const line of browserAnnotationLines(evidence)) console.log(line);
console.log(JSON.stringify(evidence.totals, null, 2));
const incomplete = evidence.totals.notDeliverable + evidence.totals.metadataVerified > 0;
if (evidence.totals.failed > 0 || (requireSuccess && incomplete)) process.exitCode = 1;
