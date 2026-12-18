import { describe, expect, it } from "vitest";

import { formatBytes, formatDuration, formatRemaining, progressLabel, statusLabel } from "@/lib/format";

describe("formatDuration", () => {
  it("formats durations and rejects invalid values", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(9)).toBe("0:09");
    expect(formatDuration(61)).toBe("1:01");
    expect(formatDuration(3725)).toBe("1:02:05");
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
    expect(formatDuration(-5)).toBeNull();
  });
});

describe("formatBytes", () => {
  it("formats sizes and marks estimates", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(5_500_000)).toBe("5.2 MB");
    expect(formatBytes(5_500_000, true)).toBe("~5.2 MB");
    expect(formatBytes(0)).toBeNull();
    expect(formatBytes(null)).toBeNull();
  });
});

describe("formatRemaining", () => {
  it("describes expiry relative to now", () => {
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    expect(formatRemaining("2026-01-01T00:14:30.000Z", now)).toBe("14m 30s");
    expect(formatRemaining("2026-01-01T00:00:45.000Z", now)).toBe("45s");
    expect(formatRemaining("2025-12-31T23:59:00.000Z", now)).toBe("expired");
    expect(formatRemaining(null, now)).toBeNull();
  });
});

describe("progressLabel", () => {
  it("never invents a percentage for indeterminate progress", () => {
    expect(progressLabel(null)).toBe("Working");
    expect(progressLabel({ stage: "processing", indeterminate: true })).toBe("Working…");
    expect(progressLabel({ stage: "downloading", percent: 42.123, indeterminate: false })).toBe("42%");
    expect(progressLabel({ stage: "downloading", percent: 4.26, indeterminate: false })).toBe("4.3%");
  });

  it("maps statuses to human labels", () => {
    expect(statusLabel("queued")).toBe("Queued");
    expect(statusLabel("processing")).toBe("Processing");
    expect(statusLabel("something-unknown")).toBe("something-unknown");
  });
});
