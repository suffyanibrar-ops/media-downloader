import { describe, expect, it } from "vitest";

import { detectPlatform, validateMediaUrl } from "@/lib/url";

const ORIGINAL = "https://www.tiktok.com/@tiktok/video/7509169947533184287";
const CANONICAL = "https://www.tiktok.com/@tiktok/video/7509169947533184287/";

describe("TikTok single-video URLs", () => {
  it("recognises official hosts but not suffix lookalikes", () => {
    expect(detectPlatform("www.tiktok.com")).toBe("tiktok");
    expect(detectPlatform("m.tiktok.com")).toBe("tiktok");
    expect(detectPlatform("www.tiktok.com.evil.example")).toBeNull();
    expect(detectPlatform("nottiktok.com")).toBeNull();
  });

  it("normalizes the original, mobile, and tracking variants", () => {
    for (const raw of [
      ORIGINAL,
      `${ORIGINAL}/`,
      `${ORIGINAL}?is_from_webapp=1&sender_device=pc`,
      ORIGINAL.replace("www.tiktok.com", "m.tiktok.com"),
    ]) {
      expect(validateMediaUrl(raw)).toMatchObject({
        ok: true,
        value: { platform: "tiktok", platformLabel: "TikTok", kind: "video", normalizedUrl: CANONICAL },
      });
    }
  });

  it.each([
    "https://www.tiktok.com/@tiktok",
    "https://www.tiktok.com/@tiktok/live",
    "https://www.tiktok.com/@tiktok/photo/7509169947533184287",
    "https://www.tiktok.com/@tiktok/video/not-a-number",
    "https://vm.tiktok.com/ZMRshort/",
    "https://www.tiktok.com/t/ZTRshort/",
  ])("rejects unsupported shape %s", (raw) => {
    expect(validateMediaUrl(raw)).toMatchObject({ ok: false, code: "UNSUPPORTED_CONTENT" });
  });

  it("rejects a lookalike host as an unsupported platform", () => {
    expect(validateMediaUrl(ORIGINAL.replace("www.tiktok.com", "www.tiktok.com.evil.example"))).toMatchObject({
      ok: false,
      code: "UNSUPPORTED_PLATFORM",
    });
  });
});
