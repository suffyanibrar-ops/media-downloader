#!/usr/bin/env node
/**
 * Verify real browser delivery against an existing real API matrix report.
 *
 * This deliberately uses the production UI and Chromium's native download
 * event. It does not mock API responses or substitute direct HTTP downloads.
 * Temporary media is inspected, hashed, probed, and then deleted.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const reportPath = process.env.REAL_MEDIA_MATRIX_REPORT;
const baseUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
const outputDir = process.env.BROWSER_MATRIX_OUTPUT_DIR ?? ".runtime/live-matrix/browser";
const ffprobe = process.env.MEDIA_FFPROBE_PATH ?? "ffprobe";
const requireSuccess = process.env.REQUIRE_SUCCESS === "true";

if (!reportPath) {
  throw new Error("REAL_MEDIA_MATRIX_REPORT must point to a real API matrix report");
}

const matrix = JSON.parse(fs.readFileSync(reportPath, "utf8"));
if (!Array.isArray(matrix.cases)) {
  throw new Error("The real API matrix report has no cases array");
}

fs.mkdirSync(outputDir, { recursive: true });
const outputPath = path.join(outputDir, "browser-matrix.json");
const summaryPath = path.join(outputDir, "browser-matrix-summary.md");
const results = [];

function workflowCommand(level, title, encoded) {
  const escapeData = (value) => value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  const escapeProperty = (value) => escapeData(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
  return `::${level} title=${escapeProperty(title)}::${escapeData(encoded)}`;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function looksLikeHtml(bytes) {
  const prefix = bytes.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return prefix.startsWith("<!doctype html") || prefix.startsWith("<html") || prefix.includes("<body");
}

function probe(filePath) {
  const output = execFileSync(
    ffprobe,
    [
      "-v", "error",
      "-show_entries", "format=format_name,size:stream=codec_type,codec_name,width,height",
      "-of", "json",
      filePath,
    ],
    { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  return JSON.parse(output);
}

function writeEvidence(appendSummary = false) {
  const verified = results.filter((result) => result.result === "success").length;
  const failed = results.filter((result) => result.result === "failed").length;
  const notDeliverable = results.filter((result) => result.result === "not_deliverable").length;
  const evidence = {
    schemaVersion: 1,
    mode: "real production UI in Chromium with native browser download events",
    baseUrl,
    sourceMatrix: reportPath,
    successDefinition: "UI selected the API-tested format + native download + byte/SHA-256 match + ffprobe",
    totals: { cases: results.length, verified, failed, notDeliverable },
    results,
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
  const lines = [
    "### Real Chromium UI delivery",
    "",
    "These results come from the production UI and native browser download events, not mocked API responses.",
    "",
    `Verified browser downloads: **${verified}** · failed: **${failed}** · not deliverable because extraction/download failed: **${notDeliverable}**`,
    "",
    "| Case | Browser result | Bytes | SHA-256 matches API | Checks |",
    "| --- | --- | ---: | --- | --- |",
  ];
  for (const result of results) {
    lines.push(
      `| ${result.caseId} | ${result.result} | ${result.byteSize ?? "—"} | ${result.sha256MatchesApi ?? "—"} | ${result.failureReason ?? "all passed"} |`,
    );
  }
  fs.writeFileSync(summaryPath, `${lines.join("\n")}\n`);
  if (appendSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }
  return evidence;
}

function compactBrowserResult(result) {
  const keys = [
    "caseId", "result", "apiJobId", "browserJobId", "expectedFormatId", "requestedFormatId",
    "suggestedFilename", "byteSize", "sha256", "sha256MatchesApi", "checks", "stage",
    "failureStage", "failureReason", "uiError", "apiExtractionResult", "apiDownloadResult",
    "temporaryFileDeleted",
  ];
  const compact = Object.fromEntries(keys.filter((key) => result[key] !== undefined).map((key) => [key, result[key]]));
  if (result.actualFileType) {
    compact.actualFileType = {
      format: result.actualFileType.format?.format_name,
      streams: result.actualFileType.streams?.map((stream) => ({
        codec: stream.codec_name,
        type: stream.codec_type,
        width: stream.width,
        height: stream.height,
      })),
    };
  }
  if (result.jobSnapshots) compact.jobSnapshots = result.jobSnapshots.slice(-3);
  return compact;
}

function browserAnnotationLines(evidence) {
  const level = evidence.totals.failed > 0 ? "error" : "notice";
  const title = "Real browser acceptance report";
  const groups = [];
  let current = { totals: evidence.totals, results: [] };
  const lineFor = (payload, index = 1, total = 1) =>
    workflowCommand(level, `${title} [${index}/${total}]`, JSON.stringify(payload));

  for (const result of evidence.results.map(compactBrowserResult)) {
    const candidate = { ...current, results: [...current.results, result] };
    if (current.results.length > 0 && Buffer.byteLength(lineFor(candidate)) > 3000) {
      groups.push(current);
      current = { results: [result] };
    } else {
      current = candidate;
    }
  }
  if (current.results.length > 0 || groups.length === 0) groups.push(current);
  const lines = groups.map((payload, index) => lineFor(payload, index + 1, groups.length));
  // GitHub silently drops annotations beyond its per-step quota. Fail loudly
  // rather than presenting a partial browser report as complete evidence.
  if (lines.length > 10 || lines.some((line) => Buffer.byteLength(line) > 3500)) {
    throw new Error("compact browser acceptance report exceeds GitHub's annotation budget");
  }
  return lines;
}

const deliverable = matrix.cases.filter(
  (item) => item.downloadResult === "success" && item.download?.stored?.sha256,
);
for (const item of matrix.cases) {
  if (deliverable.includes(item)) continue;
  const result = {
    caseId: item.caseId,
    result: "not_deliverable",
    apiExtractionResult: item.extractionResult,
    apiDownloadResult: item.downloadResult,
    failureReason: item.failureReason ?? "No verified API media file was available to deliver",
  };
  results.push(result);
}

let browser;
try {
  if (deliverable.length > 0) {
    browser = await chromium.launch({ headless: true });
  }
  for (const item of deliverable) {
    const result = {
      caseId: item.caseId,
      result: "failed",
      apiJobId: item.jobId,
      expectedFormatId: item.selectedFormat?.id,
      stage: "open",
      checks: {},
    };
    results.push(result);
    let context;
    let page;
    let temporaryPath;
    const jobSnapshots = [];
    try {
      context = await browser.newContext({ acceptDownloads: true, baseURL: baseUrl });
      page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("response", (response) => {
        const pathname = new URL(response.url()).pathname;
        if (!/\/api\/v1\/jobs\/[^/]+\/progress$/.test(pathname)) return;
        void response.json().then((body) => {
          jobSnapshots.push({
            jobId: pathname.split("/")[4],
            status: body.status,
            stage: body.stage,
            progressStage: body.progress?.stage,
            percent: body.progress?.percent,
            error: body.error ? { code: body.error.code, message: body.error.message } : undefined,
          });
          if (jobSnapshots.length > 12) jobSnapshots.shift();
        }).catch(() => undefined);
      });
      result.stage = "extractingInUi";
      await page.goto("/");
      await page.getByLabel("Media link").fill(item.inputUrl);
      await page.getByRole("button", { name: "Get formats" }).click();
      await page.getByText("Available formats", { exact: true }).waitFor({ timeout: 180_000 });
      result.checks.uiFormatsVisible = true;

      result.stage = "startingDownload";
      const downloadRequestPromise = page.waitForRequest(
        (request) =>
          request.method() === "POST" && /\/api\/v1\/jobs\/[^/]+\/download$/.test(new URL(request.url()).pathname),
        { timeout: 30_000 },
      );
      await page.getByRole("button", { name: /^Download/ }).click();
      const downloadRequest = await downloadRequestPromise;
      const posted = downloadRequest.postDataJSON();
      const jobId = new URL(downloadRequest.url()).pathname.split("/")[4];
      result.browserJobId = jobId;
      result.requestedFormatId = posted.formatId;
      result.checks.selectedFormatMatched = posted.formatId === item.selectedFormat?.id;
      if (!result.checks.selectedFormatMatched) {
        throw new Error(`UI requested ${posted.formatId}, expected ${item.selectedFormat?.id}`);
      }

      result.stage = "waitingForUiCompletion";
      const readyLocator = page.getByText("Your file is ready", { exact: true });
      const alertLocator = page.locator("#downloader [role=alert]").first();
      const uiOutcome = await Promise.race([
        readyLocator.waitFor({ timeout: 660_000 }).then(() => "ready"),
        alertLocator.waitFor({ timeout: 660_000 }).then(() => "error"),
      ]);
      if (uiOutcome === "error") {
        result.uiError = (await alertLocator.innerText()).slice(0, 800);
        throw new Error(`UI returned an error while downloading: ${result.uiError}`);
      }
      result.checks.uiCompleted = true;
      result.stage = "savingNativeDownload";
      const nativeDownloadPromise = page.waitForEvent("download", { timeout: 180_000 });
      await page.getByRole("link", { name: "Save file" }).click();
      const nativeDownload = await nativeDownloadPromise;
      result.suggestedFilename = nativeDownload.suggestedFilename();
      result.checks.suggestedFilenameMatched = result.suggestedFilename === item.download?.apiFile?.name;
      const failure = await nativeDownload.failure();
      result.checks.nativeDownloadCompleted = failure === null;
      if (failure) throw new Error(`Chromium download failed: ${failure}`);

      result.stage = "validatingNativeDownload";
      temporaryPath = path.join(outputDir, `${item.caseId.replace(/[^a-zA-Z0-9_-]/g, "_")}-${result.suggestedFilename}`);
      await nativeDownload.saveAs(temporaryPath);
      const bytes = fs.readFileSync(temporaryPath);
      const digest = sha256(bytes);
      const inspected = probe(temporaryPath);
      result.byteSize = bytes.length;
      result.sha256 = digest;
      result.actualFileType = inspected;
      result.checks.browserNonempty = bytes.length > 0;
      result.checks.browserNotHtml = !looksLikeHtml(bytes);
      result.checks.byteSizeMatchesApi = bytes.length === item.byteSize;
      result.checks.sha256MatchesStored = digest === item.download.stored.sha256;
      result.checks.sha256MatchesEndpoint = digest === item.download.endpoint.sha256;
      result.sha256MatchesApi = result.checks.sha256MatchesStored && result.checks.sha256MatchesEndpoint;
      result.checks.ffprobeReadable = Boolean(inspected.format?.format_name);
      result.checks.allPassed = Object.values(result.checks).every(Boolean);
      result.result = result.checks.allPassed ? "success" : "failed";
      if (result.result === "failed") {
        result.failureReason = `Failed checks: ${Object.entries(result.checks).filter(([, passed]) => !passed).map(([name]) => name).join(", ")}`;
      } else {
        result.stage = "validated";
      }
    } catch (error) {
      result.result = "failed";
      result.failureStage = result.stage;
      result.failureReason = (error instanceof Error ? error.message : String(error)).slice(0, 1200);
      if (page) {
        const alert = page.locator("#downloader [role=alert]").first();
        if (await alert.isVisible().catch(() => false)) {
          result.uiError = (await alert.innerText().catch(() => "")).slice(0, 800);
        }
        result.downloaderText = (await page.locator("#downloader").innerText().catch(() => "")).slice(0, 1000);
      }
      result.jobSnapshots = jobSnapshots.slice(-6);
    } finally {
      if (context) await context.close().catch(() => undefined);
      if (temporaryPath && fs.existsSync(temporaryPath)) {
        fs.unlinkSync(temporaryPath);
        result.temporaryFileDeleted = true;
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
for (const line of browserAnnotationLines(evidence)) console.log(line);
console.log(JSON.stringify(evidence.totals, null, 2));
if (evidence.totals.failed > 0 || (requireSuccess && evidence.totals.notDeliverable > 0)) {
  process.exitCode = 1;
}
