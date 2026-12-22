import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Evaluate only the pure reporting functions; importing the browser script would
// launch Chromium and require a live production server.
function loadAnnotationLines() {
  const source = fs.readFileSync(new URL("./verify-browser-matrix.mjs", import.meta.url), "utf8");
  const start = source.indexOf("function compactBrowserResult(");
  const end = source.indexOf("\nlet browser;", start);
  assert.ok(start >= 0 && end > start, "reporting function boundary moved");
  const context = vm.createContext({
    Buffer,
    requireSuccess: false,
    outputPath: ".runtime/live-matrix/browser/browser-matrix.json",
  });
  vm.runInContext(
    `${source.slice(start, end)}\nthis.annotationLines = browserAnnotationLines;`,
    context,
  );
  return context.annotationLines;
}

const browserAnnotationLines = loadAnnotationLines();

function oversizedEvidence() {
  return {
    totals: {
      cases: 15,
      verified: 0,
      failed: 15,
      notDeliverable: 0,
      metadataVerified: 0,
      classifications: { provider_unavailable: 15 },
    },
    results: Array.from({ length: 15 }, (_, index) => ({
      caseId: `case-${index}`,
      result: "failed",
      classification: "provider_unavailable",
      stage: "download",
      checks: { allPassed: false, endpoint: false },
      artifacts: { evidence: `cases/case-${index}/evidence.json` },
      failureReason: "provider diagnostic ".repeat(40),
      uiError: "UI diagnostic ".repeat(30),
      selectedOptionText: "format ".repeat(40),
      databaseDiagnostic: {
        error_detail: "database diagnostic ".repeat(50),
        error_message: "database message ".repeat(30),
      },
    })),
  };
}

test("browser evidence never throws away the report at the annotation budget", () => {
  const evidence = oversizedEvidence();
  const lines = browserAnnotationLines(evidence);
  assert.ok(lines.length > 0 && lines.length <= 10);
  assert.ok(lines.every((line) => Buffer.byteLength(line) <= 3500));
  assert.ok(lines.some((line) => line.includes('"annotationBudgetTruncated":true')));
  assert.ok(lines.some((line) => line.includes("real-media-matrix-report")));
});

test("fatal harness evidence is an error and retains the launch exception", () => {
  const lines = browserAnnotationLines({
    totals: {
      cases: 2,
      verified: 0,
      failed: 0,
      notDeliverable: 0,
      metadataVerified: 0,
      harnessErrors: 1,
      classifications: {},
    },
    results: [],
    harnessError: { stage: "browserLaunch", message: "Chromium executable missing" },
  });
  assert.ok(lines[0].startsWith("::error"));
  assert.ok(lines[0].includes("browserLaunch"));
  assert.ok(lines[0].includes("Chromium executable missing"));
});

test("even malformed oversized totals degrade to a small honest artifact pointer", () => {
  const evidence = oversizedEvidence();
  evidence.totals.classifications = { ["x".repeat(10000)]: 15 };
  const lines = browserAnnotationLines(evidence);
  assert.ok(lines.length > 0 && lines.length <= 10);
  assert.ok(lines.every((line) => Buffer.byteLength(line) <= 3500));
  assert.ok(lines.at(-1).includes('"annotationBudgetTruncated":true'));
  assert.ok(lines.at(-1).includes("real-media-matrix-report"));
});
