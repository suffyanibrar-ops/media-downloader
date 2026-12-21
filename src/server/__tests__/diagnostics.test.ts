import { afterEach, describe, expect, it, vi } from "vitest";

import { sanitizeDiagnostic } from "@/server/diagnostics";
import { AppError, ErrorCode } from "@/server/errors";
import { logError } from "@/server/http";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("server diagnostic redaction", () => {
  it("removes signed URLs, cookies, authorization values and long tokens", () => {
    const safe = sanitizeDiagnostic(
      "GET https://cdn.example/video?sig=short&exp=999\n" +
        "Cookie: session=short; other=also-secret\n" +
        "Authorization: Bearer short-token\n" +
        `po_token=token-value signature=abc123 ${"A".repeat(60)}\u0007`,
    );
    expect(safe).not.toContain("https://");
    expect(safe).not.toContain("also-secret");
    expect(safe).not.toContain("short-token");
    expect(safe).not.toContain("token-value");
    expect(safe).not.toContain("abc123");
    expect(safe).not.toContain("A".repeat(60));
    expect(safe).toContain("<redacted-url>");
    expect(safe).toContain("<redacted-token>");
  });

  it("keeps only a generic Facebook auth marker, never its private query", () => {
    const safe = sanitizeDiagnostic(
      "redirect https://www.facebook.com/login/?next=%2Fphoto.php%3Ffbid%3Dsecret&sig=do-not-retain",
    );
    expect(safe).toBe("redirect https://facebook.com/login/");
    expect(safe).not.toContain("photo.php");
    expect(safe).not.toContain("do-not-retain");
  });

  it("sanitizes AppError details without changing the public envelope", () => {
    const error = new AppError(ErrorCode.EXTRACTOR_FAILURE, {
      detail: "https://cdn.example/signed?sig=secret Cookie: session=do-not-retain",
    });
    expect(error.detail).not.toContain("https://");
    expect(error.detail).not.toContain("do-not-retain");
    expect(error.toPublic()).not.toHaveProperty("detail");
  });

  it("redacts a later-mutated classified AppError at the logging boundary", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new AppError(ErrorCode.EXTRACTOR_FAILURE);
    Object.assign(error, { detail: "https://cdn.example/signed?sig=do-not-retain" });
    logError("correlation-test", "POST /api/v1/extract", error);
    const output = spy.mock.calls.flat().join(" ");
    expect(output).toContain("<redacted-url>");
    expect(output).not.toContain("do-not-retain");
    expect(output).not.toContain("cdn.example");
  });

  it("does not log a raw unexpected Error object containing provider secrets", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    logError(
      "correlation-test",
      "POST /api/v1/extract",
      new Error("GET https://cdn.example/signed?sig=secret Cookie: session=do-not-retain"),
    );
    const output = spy.mock.calls.flat().join(" ");
    expect(output).toContain("unexpected");
    expect(output).not.toContain("https://");
    expect(output).not.toContain("do-not-retain");
  });
});
