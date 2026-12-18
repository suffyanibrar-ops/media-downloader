import { describe, expect, it } from "vitest";

import { AppError, ErrorCode, toAppError } from "@/server/errors";

describe("toAppError", () => {
  it("passes an AppError through untouched", () => {
    const original = new AppError(ErrorCode.INVALID_URL, { detail: "bad" });
    expect(toAppError(original)).toBe(original);
  });

  it("maps a missing DATABASE_URL to a retryable 503, not a 500", () => {
    const notConfigured = new Error("DATABASE_URL is not configured");
    notConfigured.name = "DatabaseNotConfiguredError";

    const mapped = toAppError(notConfigured);
    expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(mapped.httpStatus).toBe(503);
    expect(mapped.retryable).toBe(true);
    expect(mapped.toPublic().message).toContain("job service is not available");
    expect(mapped.toPublic()).not.toHaveProperty("detail");
  });

  it.each([
    ["ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:5432"],
    ["ENOTFOUND", "getaddrinfo ENOTFOUND db.internal"],
    ["ETIMEDOUT", "connect ETIMEDOUT"],
    ["57P03", "the database system is starting up"],
    ["08006", "connection failure"],
  ])("maps database connectivity error %s to 503", (code, message) => {
    const error = Object.assign(new Error(message), { code });
    const mapped = toAppError(error);
    expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(mapped.httpStatus).toBe(503);
    expect(mapped.retryable).toBe(true);
  });

  it("maps pg pool timeouts and terminated connections to 503", () => {
    for (const message of [
      "timeout exceeded when trying to connect",
      "Connection terminated unexpectedly",
      'password authentication failed for user "media"',
    ]) {
      const mapped = toAppError(new Error(message));
      expect(mapped.code, message).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    }
  });

  it("keeps unexpected failures as 500 with a safe public message", () => {
    const mapped = toAppError(new TypeError("cannot read properties of undefined"));
    expect(mapped.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(mapped.httpStatus).toBe(500);
    expect(mapped.toPublic().message).toBe(
      "Something went wrong on our side. The request was logged with a correlation ID.",
    );
    expect(mapped.toPublic()).not.toHaveProperty("detail");
    expect(mapped.detail).toContain("TypeError");
  });

  it("handles non-Error throwables", () => {
    const mapped = toAppError("boom");
    expect(mapped.code).toBe(ErrorCode.INTERNAL_ERROR);
    expect(mapped.detail).toBe("boom");
  });

  it("never leaks internals through the public error envelope", () => {
    const mapped = toAppError(
      Object.assign(new Error("connection refused to 10.0.0.5:5432"), { code: "ECONNREFUSED" }),
    );
    const publicEnvelope = JSON.stringify(mapped.toPublic());
    expect(publicEnvelope).not.toContain("10.0.0.5");
    expect(publicEnvelope).not.toContain("ECONNREFUSED");
  });
});
