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
    await expect(page.locator("#downloader [role=alert]")).toContainText("not supported");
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

  test("keyboard users can reach and submit the URL field", async ({ page }) => {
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

    // Enter inside the field submits the form (validation runs, no pointer needed).
    await input.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#downloader")).toContainText("Extracting metadata", { timeout: 20_000 });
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
