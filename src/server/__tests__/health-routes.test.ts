import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  engine: vi.fn(),
  health: vi.fn(),
}));

vi.mock("@/server/engine", () => ({ engineCapabilities: mocks.engine }));
vi.mock("@/server/jobs", () => ({ platformHealthSummary: mocks.health }));

import { GET as capabilities } from "@/app/api/capabilities/route";
import { GET as platformHealth } from "@/app/api/v1/health/platforms/route";
import type { EngineCapabilities } from "@/server/engine";
import { PLATFORM_LIST } from "@/lib/platforms";

const ENGINE: EngineCapabilities = {
  engine: "yt-dlp",
  engineVersion: "test",
  ejsVersion: null,
  ffmpeg: true,
  ffprobe: true,
  jsRuntime: "node",
  maxHeight: 1080,
  maxDurationSeconds: 3600,
  maxFilesizeBytes: 1000000,
  maxPlaylistItems: 12,
  extraHostsEnabled: 0,
  impersonation: false,
  platformExtractors: null,
};

beforeEach(() => {
  mocks.engine.mockReset();
  mocks.health.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("health failure reporting", () => {
  it("advertises the same six platforms as the UI registry", async () => {
    mocks.engine.mockResolvedValue(ENGINE);
    mocks.health.mockResolvedValue([]);

    const response = await capabilities();
    const body = await response.json();

    expect(PLATFORM_LIST.map((platform) => platform.key)).toEqual([
      "youtube",
      "instagram",
      "facebook",
      "linkedin",
      "tiktok",
      "pinterest",
    ]);
    expect(body.platforms).toEqual(
      PLATFORM_LIST.map((platform) => ({
        key: platform.key,
        label: platform.name,
        urlHosts: platform.urlHosts,
      })),
    );
    expect(body.platforms).toHaveLength(6);
    expect(body.platforms.find((platform: { key: string }) => platform.key === "tiktok")).toMatchObject({
      label: "TikTok",
      urlHosts: ["tiktok.com"],
    });
    expect(body.platforms.find((platform: { key: string }) => platform.key === "linkedin")?.urlHosts).toContain("lnkd.in");
  });

  it("returns platform aggregates when both dependencies work", async () => {
    mocks.engine.mockResolvedValue(ENGINE);
    mocks.health.mockResolvedValue([]);
    const response = await platformHealth();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, platforms: [] });
  });

  it("does not turn a SQLite telemetry failure into an empty healthy report", async () => {
    mocks.engine.mockResolvedValue(ENGINE);
    mocks.health.mockRejectedValue(Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }));
    const response = await platformHealth();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: { code: "SERVICE_UNAVAILABLE", retryable: true },
    });
  });

  it("returns 503 when the platform engine probe fails", async () => {
    mocks.engine.mockResolvedValue(null);
    mocks.health.mockResolvedValue([]);
    const response = await platformHealth();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
  });

  it("marks incomplete processing capabilities not ready", async () => {
    mocks.engine.mockResolvedValue({ ...ENGINE, ffprobe: false });
    mocks.health.mockResolvedValue([]);
    const response = await capabilities();
    expect(await response.json()).toMatchObject({ ok: false, engineReady: false });

    const healthResponse = await platformHealth();
    expect(healthResponse.status).toBe(503);
  });

  it("keeps capabilities diagnostic but marks a missing engine not ok", async () => {
    mocks.engine.mockResolvedValue(null);
    mocks.health.mockResolvedValue([]);
    const response = await capabilities();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: false,
      engine: null,
      engineReady: false,
      telemetryAvailable: true,
    });
  });

  it("marks capabilities not ok when telemetry cannot be queried", async () => {
    mocks.engine.mockResolvedValue(ENGINE);
    mocks.health.mockRejectedValue(new Error("telemetry unavailable"));
    const response = await capabilities();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: false,
      engineReady: true,
      telemetryAvailable: false,
      health: [],
    });
  });
});
