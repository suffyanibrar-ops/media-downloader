import { describe, expect, it } from "vitest";

import { GET as liveProbe } from "@/app/api/health/live/route";

describe("GET /api/health/live", () => {
  it("answers 200 without opening or configuring SQLite", async () => {
    const previous = process.env.SQLITE_DATABASE_PATH;
    // This parent cannot be created as a directory. Liveness must still answer
    // because it deliberately does not import or initialize the job store.
    process.env.SQLITE_DATABASE_PATH = "/dev/null/medialift.sqlite";
    try {
      const response = await liveProbe();
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        ok: boolean;
        live: boolean;
        uptimeSeconds: number;
        timestamp: string;
      };
      expect(body.ok).toBe(true);
      expect(body.live).toBe(true);
      expect(typeof body.uptimeSeconds).toBe("number");
      expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.SQLITE_DATABASE_PATH;
      else process.env.SQLITE_DATABASE_PATH = previous;
    }
  });

  it("is never cached and does not leak configuration", async () => {
    const response = await liveProbe();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toMatch(/sqlite:|postgres(?:ql)?:\/\//i);
    expect(text).not.toMatch(/password|secret/i);
  });
});
