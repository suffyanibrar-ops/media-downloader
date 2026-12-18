import { describe, expect, it } from "vitest";

import { AppError, ErrorCode, toAppError } from "@/server/errors";

describe("toAppError", () => {
  it("passes an AppError through untouched", () => {
    const original = new AppError(ErrorCode.INVALID_URL, { detail: "bad" });
    expect(toAppError(original)).toBe(original);
  });

  it("maps SQLite initialization failures to a non-retryable 503", () => {
    const failure = new Error("Could not initialize the SQLite job store");
    failure.name = "DatabaseInitializationError";
    const mapped = toAppError(failure);
    expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(mapped.httpStatus).toBe(503);
    expect(mapped.retryable).toBe(false);
    expect(mapped.toPublic()).not.toHaveProperty("detail");
  });

  it.each(["SQLITE_BUSY", "SQLITE_LOCKED"])("maps transient %s errors to a retryable 503", (code) => {
    const mapped = toAppError(Object.assign(new Error("database is locked"), { code }));
    expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(mapped.httpStatus).toBe(503);
    expect(mapped.retryable).toBe(true);
  });

  it.each(["SQLITE_CANTOPEN", "SQLITE_READONLY", "SQLITE_CORRUPT", "SQLITE_NOTADB", "SQLITE_FULL"]) (
    "maps persistent %s errors to a non-retryable 503",
    (code) => {
      const mapped = toAppError(Object.assign(new Error("SQLite failure"), { code }));
      expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
      expect(mapped.retryable).toBe(false);
    },
  );

  it("inspects the cause of a wrapped initialization error", () => {
    const cause = Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    const wrapped = new Error("Could not initialize the SQLite job store", { cause });
    wrapped.name = "DatabaseInitializationError";
    const mapped = toAppError(wrapped);
    expect(mapped.code).toBe(ErrorCode.SERVICE_UNAVAILABLE);
    expect(mapped.retryable).toBe(true);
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

  it("never leaks filesystem or network internals through the public envelope", () => {
    const mapped = toAppError(
      Object.assign(new Error("cannot open /var/lib/private/medialift.sqlite"), { code: "SQLITE_CANTOPEN" }),
    );
    const publicEnvelope = JSON.stringify(mapped.toPublic());
    expect(publicEnvelope).not.toContain("/var/lib");
    expect(publicEnvelope).not.toContain("SQLITE_CANTOPEN");
  });
});
