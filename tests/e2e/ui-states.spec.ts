import fs from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

/**
 * Deterministic UI-state tests. The job API is stubbed at the network layer so
 * every state (extracting → ready → downloading → completed / failed) can be
 * asserted without contacting a platform. Live extraction is covered separately
 * by the opt-in REAL_E2E spec.
 */

const JOB_ID = "11111111-2222-3333-4444-555555555555";
const TOKEN = "fixture-job-token";
const SOURCE_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const GIF_SOURCE_URL = "https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/";
const GIF_BYTES = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

type Format = {
  id: string;
  label: string;
  kind: "video" | "audio" | "image";
  container: string;
  codecs?: string;
  height?: number | null;
  width?: number | null;
  fps?: number | null;
  sizeBytes?: number | null;
  sizeIsEstimate?: boolean;
  requiresMerge?: boolean;
  requiresTranscode?: boolean;
  convertTo?: string | null;
  labelKind?: "source" | "converted";
  note?: string;
};

const FORMATS: Format[] = [
  {
    id: "best",
    label: "Best available quality · up to 720p",
    kind: "video",
    container: "mp4",
    codecs: "H.264 / AAC",
    height: 720,
    width: 1280,
    sizeBytes: 12_000_000,
    sizeIsEstimate: true,
    requiresMerge: true,
    labelKind: "source",
    note: "Separate video and audio streams merged with FFmpeg using stream copy (no re-encode).",
  },
  {
    id: "p18",
    label: "360p · MP4 · one file",
    kind: "video",
    container: "mp4",
    codecs: "H.264 / AAC",
    height: 360,
    width: 640,
    sizeBytes: 4_000_000,
    sizeIsEstimate: false,
    requiresMerge: false,
    labelKind: "source",
    note: "Single pre-muxed file — no merging or conversion needed.",
  },
  {
    id: "a-m4a",
    label: "Audio only · M4A · AAC ~128 kbps",
    kind: "audio",
    container: "m4a",
    codecs: "AAC",
    sizeBytes: 900_000,
    labelKind: "source",
    note: "Audio stream exactly as offered by the source.",
  },
  {
    id: "a-mp3",
    label: "Audio only · MP3 192 kbps (converted)",
    kind: "audio",
    container: "mp3",
    codecs: "MP3 / 192 kbps",
    requiresTranscode: true,
    convertTo: "mp3",
    labelKind: "converted",
    note: "Converted with FFmpeg from the best source audio (lossy re-encode).",
  },
];

const MEDIA = {
  platform: "youtube",
  platformLabel: "YouTube",
  sourceUrl: SOURCE_URL,
  webpageUrl: SOURCE_URL,
  extractor: "Youtube",
  urlKind: "video",
  kind: "video",
  isPlaylist: false,
  itemCount: 1,
  title: "Fixture video title",
  description: "A fixture description used to assert rendering.",
  creator: "Fixture Channel",
  durationSeconds: 212,
  thumbnailUrl: null,
  formats: FORMATS,
  items: [],
};

const GIF_MEDIA = {
  ...MEDIA,
  platform: "linkedin",
  platformLabel: "LinkedIn",
  sourceUrl: GIF_SOURCE_URL,
  webpageUrl: GIF_SOURCE_URL,
  extractor: "OpenGraph",
  urlKind: "post",
  kind: "image",
  title: "Extensionless animation",
  description: null,
  creator: null,
  durationSeconds: null,
  formats: [
    {
      id: "img-og-0",
      label: "Source resolution · type verified after download",
      kind: "image",
      container: "jpg",
      width: null,
      height: null,
      sizeBytes: GIF_BYTES.length,
      sizeIsEstimate: false,
      requiresMerge: false,
      requiresTranscode: false,
      labelKind: "source",
      note: "Container and MIME are verified from the downloaded bytes.",
    },
  ],
};

const GIF_FILE = {
  name: "Extensionless_animation.gif",
  sizeBytes: GIF_BYTES.length,
  mimeType: "image/gif",
  info: {
    verified: true,
    container: "gif",
    detectedContainer: "gif",
    majorBrand: null,
    compatibleBrands: [],
    ebmlDocType: null,
    sizeBytes: GIF_BYTES.length,
    durationSeconds: 0.1,
    hasVideo: true,
    hasAudio: false,
    videoCodec: "gif",
    audioCodec: null,
    width: 1,
    height: 1,
  },
};

type Phase = "extracting" | "ready" | "downloading" | "completed";

async function stubApi(
  page: Page,
  options: { failWith?: { code: string; message: string }; gif?: boolean } = {},
) {
  const media = options.gif ? GIF_MEDIA : MEDIA;
  let phase: Phase = "extracting";
  let extractingPolls = 0;
  let downloadingPolls = 0;

  const baseJob = (overrides: Record<string, unknown> = {}) => ({
    id: JOB_ID,
    status: phase,
    stage: null,
    platform: options.gif ? "linkedin" : "youtube",
    sourceUrl: options.gif ? GIF_SOURCE_URL : SOURCE_URL,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    progress: null,
    media: null,
    selectedFormat: null,
    error: null,
    file: null,
    ...overrides,
  });

  const progressBody = (overrides: Record<string, unknown> = {}) => ({
    ok: true,
    id: JOB_ID,
    status: phase,
    stage: null,
    progress: null,
    error: null,
    file: null,
    expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  });

  await page.route("**/api/capabilities", (route) =>
    route.fulfill({
      json: {
        ok: true,
        platforms: [{ key: "youtube", label: "YouTube", urlHosts: ["youtube.com"] }],
        engine: {
          engine: "yt-dlp",
          engineVersion: "2026.12.12",
          ejsVersion: "0.9.0",
          ffmpeg: true,
          ffprobe: true,
          jsRuntime: "node",
          maxHeight: 2160,
          maxDurationSeconds: 3600,
          maxFilesizeBytes: 1_000_000_000,
          maxPlaylistItems: 12,
        },
        engineReady: true,
        limits: {
          maxHeight: 2160,
          maxDurationSeconds: 3600,
          maxFilesizeBytes: 1_000_000_000,
          jobTtlSeconds: 900,
          workerConcurrency: 2,
        },
        worker: { mode: "embedded-sqlite-queue", enabled: true },
      },
    }),
  );

  await page.route("**/api/v1/extract", (route) =>
    route.fulfill({
      status: 202,
      json: { ok: true, job: baseJob({ status: "queued" }), jobToken: TOKEN },
    }),
  );

  await page.route(`**/api/v1/jobs/${JOB_ID}/progress`, (route) => {
    if (options.failWith) {
      return route.fulfill({
        json: progressBody({ status: "failed", error: options.failWith }),
      });
    }
    if (phase === "extracting") {
      extractingPolls += 1;
      if (extractingPolls >= 2) phase = "ready";
      return route.fulfill({
        json: progressBody({ status: phase, stage: "Reading page metadata", media })
      });
    }
    if (phase === "ready") {
      return route.fulfill({
        json: progressBody({
          status: "ready",
          media,
          progress: { stage: "ready", percent: 100, indeterminate: false, detail: "Metadata extracted" },
        }),
      });
    }
    if (phase === "downloading") {
      downloadingPolls += 1;
      if (downloadingPolls >= 2) phase = "completed";
      return route.fulfill({
        json: progressBody({
          status: phase,
          progress:
            phase === "downloading"
              ? {
                  stage: "downloading",
                  percent: 42,
                  indeterminate: false,
                  downloadedBytes: 5_000_000,
                  totalBytes: 12_000_000,
                  detail: "Video stream",
                }
              : { stage: "completed", percent: 100, indeterminate: false, detail: "File ready" },
        }),
      });
    }
    return route.fulfill({
      json: progressBody({
        status: "completed",
        media: options.gif ? GIF_MEDIA : MEDIA,
        selectedFormat: options.gif ? GIF_MEDIA.formats[0] : null,
        file: options.gif ? GIF_FILE : null,
        progress: { stage: "completed", percent: 100, indeterminate: false, detail: "File ready" },
      }),
    });
  });

  await page.route(`**/api/v1/jobs/${JOB_ID}/download`, (route) => {
    phase = "downloading";
    return route.fulfill({
      status: 202,
      json: {
        ok: true,
        job: baseJob({
          media,
          selectedFormat: options.gif ? GIF_MEDIA.formats[0] : null,
        }),
      },
    });
  });

  await page.route(`**/api/v1/jobs/${JOB_ID}`, (route) => {
    if (route.request().method() === "DELETE") {
      return route.fulfill({ json: { ok: true, job: baseJob({ status: "cancelled" }) } });
    }
    if (phase === "completed") {
      return route.fulfill({
        json: {
          ok: true,
          job: baseJob({
            status: "completed",
            media,
            selectedFormat: options.gif ? GIF_MEDIA.formats[0] : null,
            file: options.gif ? GIF_FILE : {
              name: "Fixture_video_title_720p.mp4",
              sizeBytes: 11_800_000,
              mimeType: "video/mp4",
              info: {
                verified: true,
                container: "mov,mp4,m4a,3gp,3g2,mj2",
                detectedContainer: "mp4",
                majorBrand: "isom",
                compatibleBrands: ["isom", "iso2", "avc1", "mp41"],
                ebmlDocType: null,
                sizeBytes: 11_800_000,
                durationSeconds: 212.4,
                hasVideo: true,
                hasAudio: true,
                videoCodec: "h264",
                audioCodec: "aac",
                width: 1280,
                height: 720,
              },
            },
          }),
        },
      });
    }
    return route.fulfill({ json: { ok: true, job: baseJob({ status: phase, media }) } });
  });

  if (options.gif) {
    await page.route(`**/api/v1/jobs/${JOB_ID}/file?token=${TOKEN}`, async (route) => {
      const headers = {
        "Content-Type": "image/gif",
        "Content-Disposition": "attachment; filename=\"Extensionless_animation.gif\"",
        "Content-Length": String(GIF_BYTES.length),
        "X-Content-Type-Options": "nosniff",
      };
      if (route.request().method() === "HEAD") {
        return route.fulfill({ status: 200, headers, body: "" });
      }
      return route.fulfill({ status: 200, headers, body: GIF_BYTES });
    });
  }
}

async function reachReady(page: Page, sourceUrl = SOURCE_URL) {
  await page.goto("/");
  await page.getByLabel("Media link").fill(sourceUrl);
  await page.getByRole("button", { name: "Get formats" }).click();
  await expect(page.getByText("Available formats")).toBeVisible({ timeout: 20_000 });
}

test.describe("downloader UI states (stubbed job API)", () => {
  test("shows a real loading state, then formats, then a downloadable file", async ({ page }) => {
    await stubApi(page);
    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    // Extracting: skeleton placeholder with an explicit status line.
    await expect(page.getByText(/Extracting metadata from youtube/)).toBeVisible();
    await expect(page.locator("[aria-busy=true]")).toBeVisible();

    await expect(page.getByText("Available formats")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Fixture video title")).toBeVisible();
    await expect(page.getByText("Fixture Channel")).toBeVisible();
    await expect(page.getByText("3:32")).toBeVisible(); // 212s formatted
    await expect(page.getByRole("radio", { name: /Best available quality/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Switch to audio: the default audio option becomes selected.
    await page.getByRole("tab", { name: "Audio" }).click();
    await expect(page.getByRole("radio", { name: /Audio only · M4A/ })).toHaveAttribute("aria-checked", "true");
    // The MP3 option is the only converted one and is labelled as such.
    await expect(page.getByText("Converted", { exact: true })).toBeVisible();
    await expect(page.getByRole("radio", { name: /MP3 192 kbps \(converted\)/ })).toBeVisible();
    await expect(page.getByRole("radio").filter({ hasText: "Converted" })).toHaveCount(1);

    // Back to video, then download.
    await page.getByRole("tab", { name: "Video" }).click();
    await page.getByRole("button", { name: /^Download/ }).click();

    await expect(page.getByRole("progressbar")).toBeVisible();
    await expect(page.getByText("Your file is ready")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Fixture_video_title_720p.mp4")).toBeVisible();
    await expect(page.getByText("Verified with ffprobe", { exact: true })).toBeVisible();

    const saveLink = page.getByRole("link", { name: "Save file" });
    // Works for both deployment shapes: same-origin (/api/...) and split (absolute backend URL).
    await expect(saveLink).toHaveAttribute(
      "href",
      new RegExp(`(^|://[^/]+)/api/v1/jobs/${JOB_ID}/file\\?token=${TOKEN}$`),
    );

    // File details dialog is keyboard dismissable.
    await page.getByRole("button", { name: "File details" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByText("h264")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("keeps an extensionless GIF honest from offer through delivery", async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page, { gif: true });
    await reachReady(page, GIF_SOURCE_URL);

    await expect(page.getByText("Extensionless animation", { exact: true })).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Format" })).toBeVisible();
    await expect(page.getByRole("radio", { name: /Source resolution/ })).toContainText(
      "type verified after download",
    );
    await expect(page.getByRole("radio", { name: /JPG|JPEG/ })).toHaveCount(0);
    await page.getByRole("button", { name: /^Download/ }).click();
    await expect(page.getByText("Your file is ready")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Extensionless_animation.gif", { exact: false })).toBeVisible();
    await expect(page.getByText("Verified with ffprobe", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "File details" }).click();
    const dialog = page.getByRole("dialog");
    const detectedRow = dialog.locator("dl > div").filter({ hasText: "detectedContainer" });
    await expect(detectedRow.locator("dd")).toHaveText("gif");
    const codecRow = dialog.locator("dl > div").filter({ hasText: "videoCodec" });
    await expect(codecRow.locator("dd")).toHaveText("gif");
    await page.keyboard.press("Escape");

    const head = await page.evaluate(async (url) => {
      const response = await fetch(url, { method: "HEAD" });
      return {
        status: response.status,
        mimeType: response.headers.get("content-type"),
        disposition: response.headers.get("content-disposition"),
      };
    }, `/api/v1/jobs/${JOB_ID}/file?token=${TOKEN}`);
    expect(head.status).toBe(200);
    expect(head.mimeType).toBe("image/gif");
    expect(head.disposition).toContain("Extensionless_animation.gif");

    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Save file" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("Extensionless_animation.gif");
    const downloadedPath = await download.path();
    expect(downloadedPath).not.toBeNull();
    expect(await fs.readFile(downloadedPath!)).toEqual(GIF_BYTES);
  });

  test("surfaces an honest error when extraction fails", async ({ page }) => {
    await stubApi(page, {
      failWith: {
        code: "CONTENT_UNAVAILABLE",
        message: "The content is unavailable. It may have been deleted, region-blocked or age-restricted.",
      },
    });
    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    const alert = page.getByRole("alert").filter({ hasText: "We could not process that link" });
    await expect(alert).toBeVisible({ timeout: 20_000 });
    await expect(alert).toContainText("deleted, region-blocked or age-restricted");
    await expect(alert).toContainText("CONTENT_UNAVAILABLE");
    await expect(page.getByText(/requires an owner-provided copy/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Use an owner-provided MP4 link" })).toHaveCount(0);
    // A failed job must not leave a result panel behind.
    await expect(page.getByText("Available formats")).toHaveCount(0);
  });

  test("cancelling a running download returns to the idle form", async ({ page }) => {
    await stubApi(page);
    await reachReady(page);
    await page.getByRole("button", { name: /^Download/ }).click();
    const cancel = page.getByRole("button", { name: "Cancel job" });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await expect(page.getByText("Available formats")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get formats" })).toBeEnabled();
  });

  test("format tabs are operable with the keyboard", async ({ page }) => {
    await stubApi(page);
    await reachReady(page);
    const videoTab = page.getByRole("tab", { name: "Video" });
    await videoTab.focus();
    await page.keyboard.press("ArrowRight");
    const audioTab = page.getByRole("tab", { name: "Audio" });
    await expect(audioTab).toHaveAttribute("aria-selected", "true");
    await expect(audioTab).toBeFocused();
    await expect(page.getByRole("tabpanel")).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(videoTab).toHaveAttribute("aria-selected", "true");
  });

  test("mobile puts the URL input before the supporting points", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const input = await page.getByLabel("Media link").boundingBox();
    const trust = await page.getByText("Real formats only").filter({ visible: true }).first().boundingBox();
    expect(input?.y ?? 0).toBeGreaterThan(0);
    expect(trust?.y ?? 0).toBeGreaterThan(input?.y ?? 0);
  });

  test("platform pages do not overflow horizontally at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/", "/youtube", "/instagram", "/pinterest", "/how-it-works", "/faq"]) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow on ${path}`).toBeLessThanOrEqual(1);
    }
  });

  test("theme choice persists across reloads", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Change colour theme" }).click();
    await page.getByRole("menuitem", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
  });
});

test.describe("backend failures (stubbed network)", () => {
  test("shows an honest error when the API cannot be reached", async ({ page }) => {
    await page.route("**/api/capabilities", (route) => route.abort());
    await page.route("**/api/v1/extract", (route) => route.abort());

    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    const alert = page.getByRole("alert").filter({ hasText: "We could not process that link" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    // Same-origin says "server", a split deployment says "download service".
    await expect(alert).toContainText(/could not reach (the server|the download service)/);
    await expect(alert).toContainText("NETWORK_ERROR");
    // No fake success state, no stuck spinner.
    await expect(page.getByText("Available formats")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get formats" })).toBeEnabled();
  });

  test("maps a proxy 502 page to a service-unavailable message", async ({ page }) => {
    await page.route("**/api/capabilities", (route) => route.fulfill({ status: 200, json: { ok: false, platforms: [], engine: null, engineReady: false, limits: {} } }));
    await page.route("**/api/v1/extract", (route) =>
      route.fulfill({
        status: 502,
        contentType: "text/html",
        body: "<html><body>502 Bad Gateway</body></html>",
      }),
    );

    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    const alert = page.getByRole("alert").filter({ hasText: "We could not process that link" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText("temporarily unavailable");
    await expect(alert).toContainText("SERVICE_UNAVAILABLE");
  });

  test("a job that expires while polling returns to an idle form with a notice", async ({ page }) => {
    await page.route("**/api/capabilities", (route) => route.fulfill({ status: 200, json: { ok: false, platforms: [], engine: null, engineReady: false, limits: {} } }));
    await page.route("**/api/v1/extract", (route) =>
      route.fulfill({
        status: 202,
        json: {
          ok: true,
          jobToken: "expiring-token",
          job: {
            id: "99999999-8888-7777-6666-555555555555",
            status: "queued",
            stage: null,
            platform: "youtube",
            sourceUrl: SOURCE_URL,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            progress: null,
            media: null,
            selectedFormat: null,
            error: null,
            file: null,
          },
        },
      }),
    );
    await page.route("**/api/v1/jobs/*/progress", (route) =>
      route.fulfill({
        status: 410,
        json: { ok: false, error: { code: "JOB_EXPIRED", message: "This job expired and its temporary files were removed." } },
      }),
    );

    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    // The UI must recover (no infinite spinner) and let the user retry.
    await expect(page.getByRole("button", { name: "Get formats" })).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByText("Available formats")).toHaveCount(0);
    await expect(page.getByText(/Extracting metadata from youtube/)).toHaveCount(0);
  });
});

test.describe("deployment without a media engine", () => {
  test("explains why downloads are unavailable instead of failing silently", async ({ page }) => {
    // Mirrors a serverless (Vercel) deployment with no backend connected.
    await page.route("**/api/capabilities", (route) =>
      route.fulfill({
        json: {
          ok: false,
          platforms: [],
          engine: null,
          engineReady: false,
          limits: {},
          worker: { mode: "embedded-sqlite-queue", enabled: false },
          hosting: { serverless: true, provider: "vercel", apiBaseConfigured: false },
        },
      }),
    );

    await page.goto("/");
    const notice = page.getByTestId("engine-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Downloads are not available on this deployment");
    await expect(notice).toContainText("NEXT_PUBLIC_API_BASE_URL");
    await expect(notice).not.toHaveAttribute("role", "alert");

    // The form is still present and honest: submitting surfaces a real error,
    // never a fabricated result.
    await page.route("**/api/v1/extract", (route) =>
      route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: {
            code: "EXTRACTOR_UNAVAILABLE",
            message: "The media engine is not available on this server yet. Try again shortly.",
            retryable: false,
          },
        },
      }),
    );
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "We could not process that link" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText("EXTRACTOR_UNAVAILABLE");
    await expect(page.getByText("Available formats")).toHaveCount(0);
  });

  test("tells the operator to bootstrap a self-hosted server without the engine", async ({ page }) => {
    await page.route("**/api/capabilities", (route) =>
      route.fulfill({
        json: {
          ok: false,
          platforms: [],
          engine: null,
          engineReady: false,
          limits: {},
          worker: { mode: "embedded-sqlite-queue", enabled: false },
          hosting: { serverless: false, provider: "self-hosted", apiBaseConfigured: false },
        },
      }),
    );
    await page.goto("/");
    const notice = page.getByTestId("engine-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("bootstrap-runtime.sh");
    await expect(notice).not.toContainText("NEXT_PUBLIC_API_BASE_URL");
  });
});

test.describe("database unavailable (stubbed network)", () => {
  test("reports the job service as unavailable instead of failing silently", async ({ page }) => {
    // Matches a deployment whose SQLite volume is unavailable:
    // the API answers 503 SERVICE_UNAVAILABLE (see src/server/errors.ts).
    await page.route("**/api/capabilities", (route) =>
      route.fulfill({
        json: {
          ok: false,
          platforms: [],
          engine: null,
          engineReady: false,
          limits: {},
          worker: { mode: "embedded-sqlite-queue", enabled: false },
          hosting: { serverless: false, provider: "self-hosted", apiBaseConfigured: false },
        },
      }),
    );
    await page.route("**/api/v1/extract", (route) =>
      route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: {
            code: "SERVICE_UNAVAILABLE",
            message:
              "The job service is not available on this deployment. Check the server configuration or try again shortly.",
            retryable: true,
          },
        },
      }),
    );

    await page.goto("/");
    await page.getByLabel("Media link").fill(SOURCE_URL);
    await page.getByRole("button", { name: "Get formats" }).click();

    const alert = page.getByRole("alert").filter({ hasText: "We could not process that link" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText("SERVICE_UNAVAILABLE");
    await expect(alert).toContainText("job service is not available");
    await expect(page.getByText("Available formats")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get formats" })).toBeEnabled();
  });
});
