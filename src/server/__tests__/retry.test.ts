import { describe, expect, it } from "vitest";

import { ErrorCode } from "@/server/errors";
import { retryDelayMs } from "@/server/retry";

const POLICY = {
  baseMs: 2_000,
  maxMs: 60_000,
  rateLimitBaseMs: 60_000,
  rateLimitMaxMs: 300_000,
} as const;

describe("durable retry policy", () => {
  it("uses bounded exponential backoff with injectable jitter", () => {
    expect(retryDelayMs(ErrorCode.TIMEOUT, 1, { ...POLICY, random: () => 0.5 })).toBe(2_000);
    expect(retryDelayMs(ErrorCode.TIMEOUT, 2, { ...POLICY, random: () => 0.5 })).toBe(4_000);
    expect(retryDelayMs(ErrorCode.TIMEOUT, 20, { ...POLICY, random: () => 0.5 })).toBe(60_000);
    expect(retryDelayMs(ErrorCode.TIMEOUT, 1, { ...POLICY, random: () => 0 })).toBe(1_600);
    expect(retryDelayMs(ErrorCode.TIMEOUT, 1, { ...POLICY, random: () => 1 })).toBe(2_400);
  });

  it("uses a longer bounded policy for provider rate limits", () => {
    expect(retryDelayMs(ErrorCode.RATE_LIMITED, 1, { ...POLICY, random: () => 0.5 })).toBe(60_000);
    expect(retryDelayMs(ErrorCode.FACEBOOK_RATE_LIMITED, 2, { ...POLICY, random: () => 0.5 })).toBe(120_000);
    expect(retryDelayMs(ErrorCode.FACEBOOK_RATE_LIMITED, 20, { ...POLICY, random: () => 0.5 })).toBe(300_000);
  });

  it("clamps invalid random values and attempt numbers", () => {
    expect(retryDelayMs(ErrorCode.TIMEOUT, 0, { ...POLICY, random: () => -10 })).toBe(1_600);
    expect(retryDelayMs(ErrorCode.TIMEOUT, -5, { ...POLICY, random: () => 10 })).toBe(2_400);
  });
});
