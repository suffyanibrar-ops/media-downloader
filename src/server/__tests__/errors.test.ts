import { describe, expect, it } from "vitest";

import { AppError, ErrorCode, isErrorCode, toAppError } from "@/server/errors";
import { config } from "@/server/config";
import { errorResponse } from "@/server/http";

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

describe("Retry-After response contract", () => {
  it.each([ErrorCode.RATE_LIMITED, ErrorCode.FACEBOOK_RATE_LIMITED, ErrorCode.QUEUE_OVERLOAD])(
    "includes the configured retry hint for %s",
    (code) => {
      const response = errorResponse(new AppError(code), "correlation-test");
      expect(response.headers.get("Retry-After")).toBe(String(config.rateLimitRetryAfterSeconds));
    },
  );

  it.each([ErrorCode.SERVICE_UNAVAILABLE, ErrorCode.EXTRACTOR_UNAVAILABLE, ErrorCode.FACEBOOK_TEMPORARY_ERROR])(
    "does not invent a queue retry hint for %s",
    (code) => {
      const response = errorResponse(new AppError(code), "correlation-test");
      expect(response.status).toBe(503);
      expect(response.headers.has("Retry-After")).toBe(false);
    },
  );
});

describe("Facebook diagnostic contract", () => {
  it.each([
    [ErrorCode.LINK_RESOLUTION_FAILED, 502],
    [ErrorCode.FACEBOOK_LOGIN_REQUIRED, 403],
    [ErrorCode.FACEBOOK_CONTENT_PRIVATE, 403],
    [ErrorCode.FACEBOOK_POST_DELETED, 410],
    [ErrorCode.FACEBOOK_MEDIA_NOT_FOUND, 404],
    [ErrorCode.FACEBOOK_PHOTO_EXTRACTION_FAILED, 502],
    [ErrorCode.FACEBOOK_VIDEO_EXTRACTION_FAILED, 502],
    [ErrorCode.FACEBOOK_RATE_LIMITED, 429],
    [ErrorCode.FACEBOOK_TEMPORARY_ERROR, 503],
    [ErrorCode.UNSUPPORTED_MEDIA_TYPE, 422],
    [ErrorCode.EXTRACTION_ENGINE_ERROR, 502],
  ] as const)("preserves %s through the engine/API boundary with HTTP %i", (code, status) => {
    expect(isErrorCode(code)).toBe(true);
    const error = new AppError(code, { detail: "server-only diagnostic", retryable: true });
    expect(error.httpStatus).toBe(status);
    expect(error.toPublic()).toEqual({
      code,
      message: error.userMessage,
      retryable: true,
      httpStatus: status,
    });
    expect(JSON.stringify(error.toPublic())).not.toContain("server-only");
  });

  it("does not describe unknown media availability as confirmed deletion", () => {
    const missing = new AppError(ErrorCode.FACEBOOK_MEDIA_NOT_FOUND).userMessage;
    const unsupported = new AppError(ErrorCode.UNSUPPORTED_MEDIA_TYPE).userMessage;
    expect(missing).toContain("availability remains unknown");
    expect(missing.toLowerCase()).not.toContain("deleted");
    expect(unsupported).toContain("could not be determined");
    expect(new AppError(ErrorCode.FACEBOOK_POST_DELETED).userMessage).toContain("explicitly reported");
  });
});
