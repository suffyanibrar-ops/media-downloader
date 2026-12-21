#!/usr/bin/env node
/**
 * Capture anonymous public-provider access in real Chromium.
 *
 * This is a diagnostic, not a media-acceptance test. It never signs in, solves
 * challenges, supplies cookies, or retries through another network path. Set
 * CONFIRM_PUBLIC=true and PUBLIC_URL to a supported public provider URL.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const inputUrl = process.env.PUBLIC_URL?.trim();
const outputDir = path.resolve(process.env.PROBE_OUTPUT_DIR ?? ".runtime/public-url-probe");
const confirmation = process.env.CONFIRM_PUBLIC === "true";

function safeUrl(value) {
  try {
    const url = new URL(value);
    const allowedQuery = new Set(["v", "id", "fbid", "story_fbid", "substory_index", "type", "set"]);
    url.search = "";
    for (const key of allowedQuery) {
      const item = new URL(value).searchParams.get(key);
      if (item) url.searchParams.set(key, item);
    }
    url.hash = "";
    return url.toString();
  } catch {
    return "<invalid-url>";
  }
}

function validateInput() {
  if (!confirmation) throw new Error("Set CONFIRM_PUBLIC=true to confirm anonymous public/owner-authorized testing.");
  if (!inputUrl) throw new Error("PUBLIC_URL is required.");
  const url = new URL(inputUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error("PUBLIC_URL must be an HTTP(S) URL without embedded credentials.");
  }
  const host = url.hostname.toLowerCase();
  const allowed = [
    "youtube.com", "youtu.be", "facebook.com", "fb.watch", "fb.me",
    "linkedin.com", "lnkd.in", "instagram.com", "pinterest.com", "pin.it", "tiktok.com",
  ];
  if (!allowed.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new Error("PUBLIC_URL must use a supported public media provider host.");
  }
  return url.toString();
}

const submittedUrl = validateInput();
fs.mkdirSync(outputDir, { recursive: true });
const evidence = {
  schemaVersion: 1,
  mode: "anonymous real-Chromium public-page diagnostic; not media acceptance",
  submittedUrl,
  startedAt: new Date().toISOString(),
  chain: [],
  console: [],
  pageErrors: [],
  requestFailures: [],
};
let browser;
try {
  browser = await chromium.launch({ headless: true });
  evidence.browserVersion = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await context.tracing.start({ screenshots: true, snapshots: true });

  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) {
      evidence.console.push({ type: message.type(), text: message.text().slice(0, 2000) });
    }
  });
  page.on("pageerror", (error) => evidence.pageErrors.push(error.message.slice(0, 2000)));
  page.on("requestfailed", (request) => {
    if (request.resourceType() === "document") {
      evidence.requestFailures.push({
        url: safeUrl(request.url()), method: request.method(), failure: request.failure(),
      });
    }
  });
  page.on("response", (response) => {
    const request = response.request();
    if (request.resourceType() !== "document") return;
    const headers = response.headers();
    evidence.chain.push({
      url: safeUrl(response.url()),
      status: response.status(),
      contentType: headers["content-type"] ?? null,
      location: headers.location ? safeUrl(new URL(headers.location, response.url()).toString()) : null,
      redirectedFrom: request.redirectedFrom()?.url() ? safeUrl(request.redirectedFrom().url()) : null,
    });
  });

  try {
    const response = await page.goto(submittedUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(5000);
    evidence.navigation = { ok: response?.ok() ?? false, status: response?.status() ?? null };
  } catch (error) {
    evidence.navigation = { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 2000) };
  }
  evidence.finalUrl = safeUrl(page.url());
  evidence.title = (await page.title().catch(() => "")).slice(0, 500);
  evidence.bodyText = (await page.locator("body").innerText().catch(() => "")).slice(0, 20_000);
  evidence.documentMetrics = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0];
    const encoder = new TextEncoder();
    return {
      decodedBodyBytes: navigation?.decodedBodySize ?? null,
      domHtmlBytes: encoder.encode(document.documentElement.outerHTML).length,
      headHtmlBytes: document.head ? encoder.encode(document.head.outerHTML).length : null,
    };
  }).catch(() => null);
  evidence.linkedInUrns = await page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    return [...new Set(html.match(/urn:li:(?:activity|ugcPost|share):\d+/g) ?? [])].slice(0, 50);
  }).catch(() => []);
  const publicMetadata = await page.evaluate(() => {
    const read = (selector, attribute) => document.querySelector(selector)?.getAttribute(attribute) ?? null;
    return {
      canonical: read('link[rel="canonical"]', "href"),
      ogType: read('meta[property="og:type"]', "content"),
      ogImage: read('meta[property="og:image"]', "content"),
      ogVideo: read('meta[property="og:video"]', "content"),
      twitterImage: read('meta[name="twitter:image"]', "content"),
    };
  }).catch(() => null);
  evidence.publicMetadata = publicMetadata ? Object.fromEntries(
    Object.entries(publicMetadata).map(([key, value]) => [
      key,
      typeof value === "string" && key !== "ogType" ? safeUrl(value) : value,
    ]),
  ) : null;
  evidence.accessMarkers = {
    signIn: /sign in|log in|authwall|checkpoint|join to view/i.test(evidence.bodyText),
    commentGate: /to view or add a comment/i.test(evidence.bodyText),
    notFound: /page not found|content isn.t available|content is unavailable|no longer available/i.test(evidence.bodyText),
  };
  await page.screenshot({ path: path.join(outputDir, "page.png"), fullPage: true });
  await context.tracing.stop({ path: path.join(outputDir, "trace.zip") });
} catch (error) {
  evidence.harnessError = (error instanceof Error ? error.stack : String(error)).slice(0, 4000);
} finally {
  evidence.finishedAt = new Date().toISOString();
  if (browser) await browser.close();
  fs.writeFileSync(path.join(outputDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
}

const compact = {
  submittedUrl: evidence.submittedUrl,
  browserVersion: evidence.browserVersion,
  navigation: evidence.navigation,
  finalUrl: evidence.finalUrl,
  title: evidence.title,
  documentMetrics: evidence.documentMetrics,
  chain: evidence.chain,
  accessMarkers: evidence.accessMarkers,
  linkedInUrns: evidence.linkedInUrns,
  publicMetadata: evidence.publicMetadata,
  requestFailures: evidence.requestFailures,
  harnessError: evidence.harnessError,
};
console.log(JSON.stringify(compact, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Anonymous Chromium URL probe\n\n\`\`\`json\n${JSON.stringify(compact, null, 2)}\n\`\`\`\n`);
}
// A provider sign-in wall or HTTP error is a valid diagnostic outcome. Only a
// harness failure makes this command fail; media acceptance is reported elsewhere.
if (evidence.harnessError) process.exitCode = 1;
