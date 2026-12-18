import { describe, expect, it } from "vitest";

import { parseByteRange } from "@/lib/range";

describe("parseByteRange", () => {
  it("returns null when no range is requested", () => {
    expect(parseByteRange(null, 1000)).toBeNull();
  });

  it("parses closed, open-ended and suffix ranges", () => {
    expect(parseByteRange("bytes=0-99", 1000)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange("bytes=500-", 1000)).toEqual({ start: 500, end: 999 });
    expect(parseByteRange("bytes=-100", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange("bytes=0-0", 1000)).toEqual({ start: 0, end: 0 });
  });

  it("clamps an end beyond the file size", () => {
    expect(parseByteRange("bytes=0-5000", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange("bytes=-5000", 1000)).toEqual({ start: 0, end: 999 });
  });

  it("rejects unsatisfiable or malformed ranges", () => {
    for (const header of [
      "bytes=1000-1100",
      "bytes=500-100",
      "bytes=-0",
      "bytes=-",
      "bytes=abc-def",
      "bytes=0-10, 20-30",
      "items=0-10",
      "bytes=0 - 10",
    ]) {
      expect(parseByteRange(header, 1000), header).toBe("invalid");
    }
  });

  it("rejects any range for an empty file", () => {
    expect(parseByteRange("bytes=0-10", 0)).toBe("invalid");
  });
});
