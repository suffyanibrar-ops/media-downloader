import { chromium } from "playwright";
import fs from "node:fs/promises";

const BASE = process.env.BASE || "http://127.0.0.1:3000";

const CASES = [
  { name: "facebook-best", url: "https://www.facebook.com/facebook/videos/10153231379946729/", pick: "best" },
  { name: "facebook-audio", url: "https://www.facebook.com/facebook/videos/10153231379946729/", pick: "audio" },
  { name: "youtube-best", url: "https://www.youtube.com/watch?v=jNQXAC9IVRw", pick: "best" },
];

function fail(msg) {
  throw new Error(msg);
}

async function runCase(browser, c) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const out = { case: c.name, url: c.url, ok: false };
  try {
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    const input = page.getByLabel("Media link");
    await input.fill(c.url);
    await page.waitForSelector("#downloader", { timeout: 10000 });
    // Wait for platform recognition + hydrated button.
    await page.getByText("Recognised as a").first().waitFor({ timeout: 10000 }).catch(() => {});
    const btn = page.getByRole("button", { name: "Get formats" });
    await btn.waitFor({ timeout: 10000 });
    for (let i = 0; i < 40 && (await btn.isDisabled()); i++) await page.waitForTimeout(100);
    await btn.click();

    await page.getByText("Available formats").first().waitFor({ timeout: 90000 });
    const title = (await page.locator("#downloader h3, #downloader h2").first().textContent().catch(() => "")) || "";
    out.title = title.trim();

    const radios = page.getByRole("radio");
    const count = await radios.count();
    if (count === 0) fail("no format radios rendered");
    const labels = [];
    for (let i = 0; i < count; i++) labels.push((await radios.nth(i).getAttribute("aria-label")) || (await radios.nth(i).textContent()) || "");
    out.formatCount = count;
    out.formats = labels;

    let target = null;
    if (c.pick === "audio") {
      target = page.getByRole("radio").filter({ hasText: /audio|m4a|mp3|opus/i }).first();
    } else {
      target = page.getByRole("radio").filter({ hasText: /one file|video|mp4/i }).first();
    }
    if (!(await target.count())) target = radios.first();
    await target.click();
    out.chosen = (await target.getAttribute("aria-label")) || (await target.textContent()) || "";

    await page.getByRole("button", { name: /^Download/ }).click();
    await page.getByText("Your file is ready").waitFor({ timeout: 180000 });

    const save = page.getByRole("link", { name: /save file/i });
    await save.waitFor({ timeout: 20000 });
    out.saveHref = await save.getAttribute("href");

    // Verify the served artifact via the real file endpoint.
    const fileUrl = new URL(out.saveHref, page.url()).toString();
    const resp = await page.context().request.get(fileUrl);
    out.status = resp.status();
    out.contentType = resp.headers()["content-type"];
    out.contentDisposition = resp.headers()["content-disposition"];
    const body = await resp.body();
    out.fileBytes = body.length;

    // Also exercise the real browser download (Save file).
    const dl = page.waitForEvent("download", { timeout: 30000 });
    await save.click();
    const download = await dl;
    out.suggestedFilename = download.suggestedFilename();
    const p = await download.path();
    const bytes = await fs.readFile(p);
    out.downloadBytes = bytes.length;

    const head = body.subarray(0, 12);
    out.magicHex = head.toString("hex");
    const isMp4 = head.subarray(4, 8).toString("ascii") === "ftyp";
    const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    const isId3 = head.subarray(0, 3).toString("ascii") === "ID3";
    out.container = isMp4 ? "mp4" : isWebm ? "webm" : isId3 ? "mp3" : "other";

    out.ok = out.status === 200 && out.fileBytes > 1000 && out.downloadBytes === out.fileBytes;
  } catch (e) {
    out.error = String(e && e.message ? e.message : e);
  } finally {
    await ctx.close();
  }
  return out;
}

const browser = await chromium.launch({ headless: true });
const results = [];
for (const c of CASES) {
  const r = await runCase(browser, c);
  results.push(r);
  console.log(`\n=== ${r.case} ===`);
  console.log(JSON.stringify(r, null, 2));
}
await browser.close();
console.log("\n=== SUMMARY ===");
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.case}  bytes=${r.fileBytes ?? "-"} ct=${r.contentType ?? "-"} ${r.error ? "err=" + r.error : ""}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
