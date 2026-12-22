import { createHash } from "node:crypto";
import fs from "node:fs/promises";

import { expect, test } from "@playwright/test";

test.describe("MediaLift downloader", () => {
  test("renders the marketing shell and platform pages", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Keep the media");
    await expect(page.getByLabel("Media link")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

    await page.getByRole("link", { name: "YouTube", exact: true }).click();
    await expect(page).toHaveURL(/\/youtube$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("YouTube");
    await expect(page.getByLabel("YouTube link")).toBeVisible();
    await expect(page.getByText("What works on YouTube")).toBeVisible();
  });

  test("rejects an unsupported platform without starting a job", async ({ page }) => {
    await page.goto("/");
    await page.getByLabel("Media link").fill("https://vimeo.com/123456789");
    await page.getByRole("button", { name: "Get formats" }).click();
    await expect(page.locator("#downloader [role=alert]")).toContainText("not supported");
    await expect(page.getByText("Extracting metadata")).toHaveCount(0);
  });

  test("rejects malformed and unsafe links with a specific message", async ({ page }) => {
    await page.goto("/");
    const input = page.getByLabel("Media link");

    await input.fill("javascript:alert(1)");
    await expect(page.locator("#downloader [role=alert]")).toContainText("valid link");

    await input.fill("http://127.0.0.1:3000/internal");
    await expect(page.locator("#downloader [role=alert]")).toContainText("private or internal");

    await input.fill("https://www.youtube.com/watch?v=abcdefghijk");
    await expect(page.locator("#downloader")).toContainText("Recognised as a");
    await expect(page.locator("#downloader")).toContainText("YouTube");
  });

  test("defers generic host authorization without weakening structural validation", async ({ page }) => {
    const extractRequests: string[] = [];
    const allowedUrl = "https://media.example.org/watch?id=42";
    const now = new Date().toISOString();

    // This stub is the authoritative allowlist. The browser deliberately does
    // not receive or publish that list; exact-host acceptance happens here.
    await page.route("**/api/v1/extract", (route) => {
      const body = route.request().postDataJSON() as { url?: unknown };
      const raw = typeof body.url === "string" ? body.url : "";
      extractRequests.push(raw);
      if (new URL(raw).hostname !== "media.example.org") {
        return route.fulfill({
          status: 400,
          json: {
            ok: false,
            error: { code: "URL_NOT_SUPPORTED", message: "This link’s host is not supported.", retryable: false },
          },
        });
      }
      return route.fulfill({
        status: 202,
        json: {
          ok: true,
          job: {
            id: "host-job",
            status: "queued",
            stage: null,
            platform: "generic",
            sourceUrl: raw,
            createdAt: now,
            updatedAt: now,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            progress: null,
            media: null,
            selectedFormat: null,
            error: null,
            file: null,
          },
          jobToken: "host-job-token",
        },
      });
    });
    await page.route("**/api/v1/jobs/host-job/progress", (route) => route.fulfill({
      json: {
        ok: true,
        id: "host-job",
        status: "failed",
        stage: null,
        progress: null,
        error: { code: "CONTENT_UNAVAILABLE", message: "Allowed host reached the authoritative API." },
        file: null,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }));

    const submit = async (url: string) => {
      await page.getByLabel("Media link").fill(url);
      await expect(page.locator("#downloader")).not.toContainText("Recognised as a");
      await page.getByRole("button", { name: "Get formats" }).click();
    };

    await page.goto("/");
    await submit(allowedUrl);
    await expect(page.locator("#downloader [role=alert]")).toContainText("Allowed host reached the authoritative API");
    expect(extractRequests).toEqual([allowedUrl]);

    await submit("https://other.example.org/watch?id=42");
    await expect(page.locator("#downloader [role=alert]")).toContainText("not supported");
    await submit("https://media.example.org.evil.test/watch?id=42");
    await expect(page.locator("#downloader [role=alert]")).toContainText("not supported");
    expect(extractRequests).toHaveLength(3);

    await page.getByLabel("Media link").fill("https://user:secret@media.example.org@evil.test/watch");
    await expect(page.locator('#downloader p[role="alert"]')).toContainText("username or password");
    await page.getByRole("button", { name: "Get formats" }).click();
    await expect(page.locator('#downloader p[role="alert"]')).toContainText("username or password");
    expect(extractRequests).toHaveLength(3);
  });

  test("is usable and free of horizontal overflow from 320px to desktop", async ({ page }) => {
    for (const width of [320, 375, 390, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByLabel("Media link")).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
    }
  });

  test("respects prefers-reduced-motion and keeps content visible", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByText("Real formats only").filter({ visible: true }).first()).toBeVisible();
    // FAQ accordion still works without motion.
    const secondQuestion = page.getByRole("button", { name: /Why does an Instagram link say it needs a login/ });
    await secondQuestion.click();
    await expect(
      page.getByRole("region", { name: /Why does an Instagram link say it needs a login/ }),
    ).toBeVisible();
    await context.close();
  });

  test("keyboard submits YouTube to the web queue and the browser saves its file", async ({ page }, testInfo) => {
    await page.goto("/");
    const input = page.getByLabel("Media link");
    await input.focus();
    await page.keyboard.type("https://www.youtube.com/watch?v=abcdefghijk");
    await expect(input).toHaveValue("https://www.youtube.com/watch?v=abcdefghijk");
    await expect(page.locator("#downloader")).toContainText("Recognised as a");

    // Tabbing forward from the field must reach the submit button without a pointer.
    let focusedSubmit = false;
    for (let i = 0; i < 6 && !focusedSubmit; i += 1) {
      await page.keyboard.press("Tab");
      focusedSubmit = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.getAttribute("type") === "submit";
      });
    }
    expect(focusedSubmit).toBe(true);

    const hosted = page.waitForRequest((request) =>
      request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/extract",
    );
    await input.focus();
    await page.keyboard.press("Enter");
    expect((await hosted).postDataJSON()).toEqual({ url: "https://www.youtube.com/watch?v=abcdefghijk" });
    await expect(page.locator('a[href^="medialift:"]')).toHaveCount(0);

    if (process.env.DETERMINISTIC_ENGINE_E2E !== "1") return;
    await expect(page.getByText("YouTube integration fixture", { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("radio", { name: /720p · MP4 · integration fixture/ }).click();
    await page.getByRole("button", { name: /^Download/ }).click();
    const save = page.getByRole("link", { name: "Save file" });
    await expect(save).toBeVisible({ timeout: 30_000 });
    const saving = page.waitForEvent("download");
    await save.click();
    const file = await saving;
    expect(file.suggestedFilename()).toBe("Stub test video.mp4");
    const target = testInfo.outputPath("youtube-fixture.mp4");
    await file.saveAs(target);
    const bytes = await fs.readFile(target);
    expect(bytes.length).toBe(69_632);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("4b4dede9611b77fc8a9484f05d0f661a45c757d74f4c88d66e6f501ccc52b284");
  });

  test("owner copy never retries YouTube across the controlled HTTP boundary", async ({ page, request }) => {
    const trace = process.env.E2E_OWNER_TRACE;
    test.skip(!trace, "Requires the controlled owner-copy transport");
    const submissions: string[] = [];
    const browserProviderRequests: string[] = [];
    page.on("request", (request) => {
      const { hostname, pathname } = new URL(request.url());
      if (/(^|\.)(youtube\.com|youtu\.be|googlevideo\.com|google[^.]*\.com)$/i.test(hostname)) {
        browserProviderRequests.push(hostname);
      }
      if (request.method() === "POST" && pathname === "/api/v1/extract") {
        submissions.push(request.postDataJSON().url);
      }
    });
    await page.goto("/youtube");
    const input = page.getByLabel("YouTube link");
    const refused = "https://www.youtube.com/watch?v=orTONwA-PuI";
    const copy = "https://media.example.com/video.mp4";
    await input.fill(refused);
    await page.getByRole("button", { name: "Get formats" }).click();
    const useCopy = page.getByRole("button", { name: "Use an owner-provided MP4 link" });
    await expect(useCopy).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("alert").filter({ hasText: "CONTENT_UNAVAILABLE" })).toBeVisible();
    await expect(page.getByText("Available formats")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Save file" })).toHaveCount(0);
    const initial = (await fs.readFile(trace!, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(initial).toEqual([["GET", "www.youtube.com"]]);
    await useCopy.click();
    await expect(input).toBeEmpty();
    await expect(input).toBeFocused();
    expect(submissions).toEqual([refused]);
    const cookieValue = "private-owner-copy-cookie-sentinel";
    const headerValue = "private-owner-copy-header-sentinel";
    await page.context().addCookies([{ name: "audit_control", value: cookieValue, url: page.url() }]);
    await page.setExtraHTTPHeaders({ "x-audit-control": headerValue });
    await input.fill(copy);
    const admitted = page.waitForResponse((response) => response.url().endsWith("/api/v1/extract") && response.status() === 202);
    await page.getByRole("button", { name: "Get formats" }).click();
    const { job, jobToken } = await (await admitted).json();
    expect(jobToken).toBeTruthy();
    await expect(page.getByText("Available formats")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("radio", { name: /Source MP4/i }).click();
    await page.getByRole("button", { name: /^Download/ }).click();
    const save = page.getByRole("link", { name: "Save file" });
    await expect(save).toBeVisible({ timeout: 20_000 });
    const saving = page.waitForEvent("download");
    await save.click();
    const file = await saving;
    const source = createHash("sha256").update(await fs.readFile("tests/fixtures/media/video.mp4")).digest("hex");
    expect(createHash("sha256").update(await fs.readFile((await file.path())!)).digest("hex")).toBe(source);
    expect(submissions).toEqual([refused, copy]);
    const events = (await fs.readFile(trace!, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(events.slice(initial.length)).toEqual([["HEAD", "media.example.com"], ["GET", "media.example.com"]]);
    expect(browserProviderRequests).toEqual([]);
    const auditPath = "/api/internal/maintenance?audit=owner-copy";
    expect((await request.post(auditPath)).status()).toBe(403);
    const audit = await request.post(auditPath, { headers: { "x-maintenance-token": "controlled-browser-audit" } });
    expect(audit.ok()).toBeTruthy();
    const auditText = await audit.text();
    expect(JSON.parse(auditText).ownerCopies).toContainEqual(expect.objectContaining({
      jobId: job.id, approvedHost: "media.example.com", sourceSha256: source, fileSha256: source,
      submitter: expect.stringMatching(/^[a-f0-9]{64}$/),
      tokenFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/), status: "completed",
    }));
    for (const value of [jobToken, copy, cookieValue, headerValue, "controlled-browser-audit"]) {
      expect(auditText).not.toContain(value);
    }
  });

  test("keeps gallery source indexes and bytes intact through the production UI", async ({ page }, testInfo) => {
    test.skip(process.env.DETERMINISTIC_ENGINE_E2E !== "1", "Run through scripts/test-browser.sh with the deterministic engine");
    test.setTimeout(90_000);
    await page.goto("/");
    await page.getByLabel("Media link").fill("https://example.com/watch/stub-gallery");
    await page.getByRole("button", { name: "Get formats" }).click();
    await expect(page.getByText("Available formats")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#downloader")).toContainText("1 item was unavailable or outside the extraction limit");

    // Returned position 1 is original source item 2; source item 0 was unavailable.
    const sourceTab = page.locator("#gallery-tab-2");
    await expect(sourceTab).toBeVisible();
    await sourceTab.click();
    await expect(sourceTab).toHaveAttribute("aria-selected", "true");
    const option = page.getByRole("radio", { name: /720p · MP4 · integration fixture/ });
    await option.click();
    await expect(option).toHaveAttribute("aria-checked", "true");

    const requestPromise = page.waitForRequest((request) =>
      request.method() === "POST" && /\/api\/v1\/jobs\/[^/]+\/download$/.test(new URL(request.url()).pathname),
    );
    await page.getByRole("button", { name: /^Download/ }).click();
    const downloadRequest = await requestPromise;
    expect(downloadRequest.postDataJSON()).toEqual({ formatId: "e2-f720" });
    await expect(page.getByText("Your file is ready")).toBeVisible({ timeout: 30_000 });

    const saveLink = page.getByRole("link", { name: "Save file" });
    const href = await saveLink.getAttribute("href");
    expect(href).toBeTruthy();
    const fileUrl = new URL(href!, page.url());
    const jobId = new URL(downloadRequest.url()).pathname.split("/")[4];
    const jobResponse = await page.context().request.get(new URL(`/api/v1/jobs/${jobId}`, page.url()).toString(), {
      headers: { "X-Job-Token": fileUrl.searchParams.get("token") ?? "" },
    });
    expect(jobResponse.status()).toBe(200);
    const completed = await jobResponse.json();
    expect(completed.job.selectedFormat).toMatchObject({ id: "e2-f720", itemIndex: 2 });
    expect(completed.job.file).toMatchObject({
      name: "Stub test video.mp4",
      mimeType: "video/mp4",
      info: { detectedContainer: "mp4", majorBrand: "isom", hasVideo: true },
    });

    const nativePromise = page.waitForEvent("download");
    await saveLink.click();
    const native = await nativePromise;
    expect(native.suggestedFilename()).toBe("Stub test video.mp4");
    const nativePath = testInfo.outputPath("native-gallery.mp4");
    await native.saveAs(nativePath);
    const nativeBytes = await fs.readFile(nativePath);
    expect(nativeBytes.length).toBe(69_632);

    const endpoint = await page.context().request.get(fileUrl.toString());
    expect(endpoint.status()).toBe(200);
    expect(endpoint.headers()["content-type"]).toBe("video/mp4");
    expect(endpoint.headers()["content-disposition"]).toContain("Stub test video.mp4");
    const endpointBytes = await endpoint.body();
    expect(endpointBytes.equals(nativeBytes)).toBe(true);
    const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    expect(digest(nativeBytes)).toBe("4b4dede9611b77fc8a9484f05d0f661a45c757d74f4c88d66e6f501ccc52b284");
    expect(digest(endpointBytes)).toBe(digest(nativeBytes));
  });

  test("renders bounded playlist metadata and re-extracts the exact chosen entry", async ({ page }) => {
    test.skip(process.env.DETERMINISTIC_ENGINE_E2E !== "1", "Run through scripts/test-browser.sh with the deterministic engine");
    await page.goto("/");
    await page.getByLabel("Media link").fill("https://example.com/watch/stub-playlist");
    await page.getByRole("button", { name: "Get formats" }).click();
    await expect(page.getByText("Stub bounded playlist")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#downloader")).toContainText("247 more entries are outside this bounded result");
    await expect(page.getByRole("button", { name: "Open" })).toHaveCount(3);
    await expect(page.getByText("Stub playlist entry 2", { exact: true })).toBeVisible();

    const entryUrl = "https://example.com/watch/stub-entry-2";
    const entryRequestPromise = page.waitForRequest((request) => {
      if (request.method() !== "POST" || !/\/api\/v1\/extract$/.test(new URL(request.url()).pathname)) return false;
      return (request.postDataJSON() as { url?: unknown }).url === entryUrl;
    });
    await page.getByRole("button", { name: "Open" }).nth(2).click();
    await entryRequestPromise;
    await expect(page.getByLabel("Media link")).toHaveValue(entryUrl);
    await expect(page.getByText("Available formats")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Stub test video", { exact: true })).toBeVisible();
  });

  test("extracts and downloads real media from YouTube (opt-in)", async ({ page }) => {
    test.skip(process.env.REAL_E2E !== "1", "Set REAL_E2E=1 to contact YouTube");
    test.setTimeout(180_000);
    await page.goto("/");
    await page.getByLabel("Media link").fill("https://www.youtube.com/watch?v=jNQXAC9IVRw");
    await page.getByRole("button", { name: "Get formats" }).click();

    await expect(page.getByText("Available formats")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("Me at the zoo")).toBeVisible();

    // Pick the progressive 360p-or-lower single-file option to keep the test quick.
    const progressive = page.getByRole("radio").filter({ hasText: "one file" }).first();
    await progressive.click();
    await page.getByRole("button", { name: /^Download/ }).click();

    await expect(page.getByText("Your file is ready")).toBeVisible({ timeout: 150_000 });
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("link", { name: "Save file" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.(mp4|webm|mkv)$/);
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
  });

  test("finds TikTok on desktop and mobile and downloads the selected video", async ({ page }) => {
    test.skip(process.env.DETERMINISTIC_ENGINE_E2E !== "1", "Requires the deterministic engine");
    await page.goto("/");
    await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "TikTok", exact: true }).click();
    await expect(page).toHaveURL(/\/tiktok$/);
    await expect(page.getByLabel("TikTok link")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Tools", exact: true }).getByRole("link", { name: "TikTok downloader" })).toHaveAttribute("href", "/tiktok");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Mobile" }).getByRole("link", { name: "TikTok", exact: true }).click();
    await page.getByLabel("TikTok link").fill("https://www.tiktok.com/@fixture/video/1234567890123456789");
    await page.getByRole("button", { name: "Get formats" }).click();
    await expect(page.getByText("TikTok integration fixture", { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("radio", { name: /720p · MP4 · integration fixture/ }).click();
    await page.getByRole("button", { name: /^Download/ }).click();
    const save = page.getByRole("link", { name: /save file/i });
    await expect(save).toBeVisible({ timeout: 20_000 });
    const downloadPromise = page.waitForEvent("download");
    await save.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("Stub test video.mp4");
    const bytes = await fs.readFile((await download.path())!);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("4b4dede9611b77fc8a9484f05d0f661a45c757d74f4c88d66e6f501ccc52b284");
  });

  test("new platform pages render and explain real capabilities", async ({ page }) => {
    for (const [path, heading, label] of [
      ["/facebook", "Facebook", "Facebook link"],
      ["/linkedin", "LinkedIn", "LinkedIn link"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
      await expect(page.getByLabel(label)).toBeVisible();
      await expect(page.getByText(`What works on ${heading}`)).toBeVisible();
      await expect(page.getByRole("heading", { name: "Not supported" })).toBeVisible();
    }
    await expect(page.locator('nav[aria-label="Main"]')).toContainText("Facebook");
    await expect(page.locator('nav[aria-label="Main"]')).toContainText("LinkedIn");
  });

  test("recognises Facebook and LinkedIn links and rejects shortcuts honestly", async ({ page }) => {
    await page.goto("/");
    const input = page.getByLabel("Media link");

    await input.fill("https://www.facebook.com/reel/1943984979901727");
    await expect(page.locator("#downloader")).toContainText("Recognised as a");
    await expect(page.locator("#downloader")).toContainText("Facebook");

    await input.fill("https://www.linkedin.com/feed/update/urn:li:activity:7215634000000000000/");
    await expect(page.locator("#downloader")).toContainText("LinkedIn");

    await input.fill("https://lnkd.in/p/deVC9aDa");
    await expect(page.locator("#downloader")).toContainText("Recognised as a");
    await expect(page.locator("#downloader")).toContainText("LinkedIn");

    await input.fill("https://lnkd.in/AbCdEfG");
    await expect(page.locator("#downloader [role=alert]")).toContainText(
      "Only LinkedIn /p/ post short links are supported",
    );

    await input.fill("https://www.facebook.com/nasa");
    await expect(page.locator("#downloader [role=alert]")).toContainText("single Facebook video");
  });
});
