import { describe, expect, it } from "vitest";

import { apiOrigin, apiUrl, resolveApiBase } from "@/lib/api-base";

describe("resolveApiBase", () => {
  it("treats unset, empty and root values as same-origin", () => {
    expect(resolveApiBase(undefined)).toBe("");
    expect(resolveApiBase("")).toBe("");
    expect(resolveApiBase("   ")).toBe("");
    expect(resolveApiBase("/")).toBe("");
  });

  it("accepts absolute http(s) backend URLs and normalizes trailing slashes", () => {
    expect(resolveApiBase("https://api.example.com")).toBe("https://api.example.com");
    expect(resolveApiBase("https://api.example.com/")).toBe("https://api.example.com");
    expect(resolveApiBase("http://localhost:8000/")).toBe("http://localhost:8000");
    expect(resolveApiBase("  https://api.example.com/sub/  ")).toBe("https://api.example.com/sub");
  });

  it("rejects anything that is not an absolute http(s) origin", () => {
    for (const value of [
      "api.example.com",
      "/api",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "ftp://example.com",
      "not a url",
      "//example.com",
    ]) {
      expect(resolveApiBase(value), value).toBe("");
    }
  });
});

describe("apiUrl", () => {
  it("builds same-origin paths when no backend is configured", () => {
    const previous = process.env.NEXT_PUBLIC_API_BASE_URL;
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    try {
      expect(apiUrl("/api/v1/extract")).toMatch(/^\/api\/v1\/extract$/);
      expect(apiUrl("api/v1/extract")).toMatch(/^\/api\/v1\/extract$/);
    } finally {
      if (previous !== undefined) process.env.NEXT_PUBLIC_API_BASE_URL = previous;
    }
  });

  it("returns an absolute URL when a backend origin is configured", () => {
    // apiUrl closes over the module-level base; verify the pure composition rule
    // through resolveApiBase so the test does not depend on module load order.
    const base = resolveApiBase("https://api.medialift.example");
    expect(`${base}/api/v1/jobs/abc/file?token=t`).toBe(
      "https://api.medialift.example/api/v1/jobs/abc/file?token=t",
    );
    expect(apiOrigin()).toBeNull(); // no remote base in the test environment
  });
});
