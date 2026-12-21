import { describe, expect, it } from "vitest";

import {
  assertDownloadConsistency,
  hasReadyEngine,
  parseDownloadResult,
  parseEngineCapabilities,
  parseMediaPayload,
} from "@/server/media-validation";

const FORMAT = {
  id: "f720",
  label: "720p MP4",
  kind: "video",
  container: "mp4",
  selector: "f720",
  width: 1280,
  height: 720,
  sizeBytes: 1024,
  sizeIsEstimate: false,
  requiresMerge: false,
  requiresTranscode: false,
  itemIndex: null,
};

function media() {
  return {
    platform: "generic",
    platformLabel: "Supported site",
    sourceUrl: "https://example.com/watch/1",
    resolvedUrl: "https://example.com/watch/1",
    webpageUrl: "https://example.com/watch/1",
    extractor: "Fixture",
    urlKind: "media",
    kind: "video",
    isPlaylist: false,
    itemCount: 1,
    title: "Fixture",
    description: null,
    creator: null,
    durationSeconds: 2,
    thumbnailUrl: null,
    formats: [FORMAT],
    items: [],
  };
}

function download() {
  return {
    storedPath: "/tmp/media-job/media.mp4",
    fileName: "media.mp4",
    mimeType: "video/mp4",
    sizeBytes: 1024,
    outputInfo: { verified: true, sizeBytes: 1024, hasVideo: true, hasAudio: true },
    container: "mp4",
  };
}

function capabilities() {
  return {
    engine: "yt-dlp",
    engineVersion: "2026.12.12",
    ejsVersion: null,
    ffmpeg: true,
    ffprobe: true,
    jsRuntime: "node",
    maxHeight: 2160,
    maxDurationSeconds: 3600,
    maxFilesizeBytes: 1024 * 1024,
    maxPlaylistItems: 12,
    extraHostsEnabled: 0,
    impersonation: false,
    platformExtractors: null,
  };
}

describe("engine result validation", () => {
  it("accepts normalized media and strips unknown object keys", () => {
    const parsed = parseMediaPayload({ ...media(), unexpected: "discard me", unavailableItemCount: 0 });
    expect(parsed.title).toBe("Fixture");
    expect(parsed.formats[0].id).toBe("f720");
    expect(parsed).not.toHaveProperty("unexpected");
    expect(parsed.unavailableItemCount).toBe(0);
    expect(() => parseMediaPayload({ ...media(), unavailableItemCount: 1 })).toThrow("invalid result");
  });

  it("enforces UTF-16 metadata limits at the JavaScript trust boundary", () => {
    const atLimit = "🤹".repeat(300);
    expect(atLimit).toHaveLength(600);
    expect(parseMediaPayload({ ...media(), description: atLimit }).description).toBe(atLimit);
    let failure: unknown;
    try {
      parseMediaPayload({ ...media(), description: `${atLimit}a` });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      name: "AppError",
      detail: "media.description is too long or contains control characters",
    });
  });

  it("rejects duplicate format ids and gallery item mismatches", () => {
    expect(() => parseMediaPayload({ ...media(), formats: [FORMAT, FORMAT] })).toThrow("invalid result");
    const gallery = {
      ...media(),
      kind: "gallery",
      formats: [],
      items: [{ index: 0, kind: "video", title: "One", formats: [{ ...FORMAT, id: "e0-f", itemIndex: 1 }] }],
    };
    expect(() => parseMediaPayload(gallery)).toThrow("invalid result");
  });

  it("accepts original noncontiguous gallery indexes and audio items with honest counts", () => {
    const gallery = {
      ...media(),
      kind: "gallery",
      formats: [],
      itemCount: 3,
      unavailableItemCount: 2,
      items: [
        {
          index: 2,
          kind: "audio",
          title: "Audio",
          formats: [{ ...FORMAT, id: "e2-a", kind: "audio", container: "m4a", itemIndex: 2 }],
        },
      ],
    };
    const parsed = parseMediaPayload(gallery);
    expect(parsed.items[0]).toMatchObject({ index: 2, kind: "audio" });
    expect(parsed.items[0].formats[0].itemIndex).toBe(2);
    expect(parsed.unavailableItemCount).toBe(2);
  });

  it("accepts bounded playlists but rejects empty or malformed collections", () => {
    const playlist = {
      ...media(),
      kind: undefined,
      isPlaylist: true,
      itemCount: 3,
      unavailableItemCount: 2,
      formats: [],
      items: [
        {
          index: 2,
          kind: "video",
          title: "Playlist entry",
          entryUrl: "https://example.com/watch/2",
          formats: [],
        },
      ],
    };
    expect(parseMediaPayload(playlist).items[0]).toMatchObject({ index: 2, entryUrl: playlist.items[0].entryUrl });
    expect(() => parseMediaPayload({ ...playlist, items: [], unavailableItemCount: 3 })).toThrow("invalid result");
    expect(() => parseMediaPayload({ ...playlist, items: [{ ...playlist.items[0], entryUrl: null }] })).toThrow(
      "invalid result",
    );
    expect(() =>
      parseMediaPayload({
        ...media(),
        kind: "gallery",
        formats: [],
        itemCount: 1,
        unavailableItemCount: 0,
        items: [{ index: 0, kind: "video", title: "Empty", formats: [] }],
      }),
    ).toThrow("invalid result");
  });

  it("rejects credentialed metadata URLs and malformed download results", () => {
    expect(() =>
      parseMediaPayload({ ...media(), thumbnailUrl: "https://user:secret@example.com/image.jpg" }),
    ).toThrow("invalid result");
    expect(() => parseDownloadResult({ ...download(), storedPath: "relative/media.mp4" })).toThrow(
      "invalid result",
    );
    expect(() => parseDownloadResult({ ...download(), sizeBytes: 0 })).toThrow("invalid result");
    const html = parseDownloadResult({ ...download(), mimeType: "text/html" });
    expect(() => assertDownloadConsistency(html, { sizeBytes: 1024, extension: "mp4" }, "video")).toThrow(
      "invalid result",
    );
  });

  it("allowlists probe metadata before SQLite and browser persistence", () => {
    const result = parseDownloadResult({
      ...download(),
      outputInfo: {
        verified: true,
        sizeBytes: 1024,
        hasVideo: true,
        hasAudio: true,
        videoCodec: "h264",
        bitrate: 0,
        note: "see https://cdn.example/signed?token=do-not-retain",
        unexpected: { authorization: "Bearer do-not-retain" },
      },
    });
    expect(result.outputInfo).toMatchObject({ verified: true, videoCodec: "h264", bitrate: 0 });
    expect(result.outputInfo.note).toBe("see <redacted-url>");
    expect(result.outputInfo).not.toHaveProperty("unexpected");
    expect(JSON.stringify(result.outputInfo)).not.toContain("do-not-retain");
  });

  it("rejects negative probe bitrates without rejecting an unknown zero bitrate", () => {
    expect(() =>
      parseDownloadResult({
        ...download(),
        outputInfo: { ...download().outputInfo, bitrate: -1 },
      }),
    ).toThrow("invalid result");
    expect(() =>
      parseDownloadResult({
        ...download(),
        outputInfo: { ...download().outputInfo, bitrate: 0 },
      }),
    ).not.toThrow();
  });

  it("requires envelope, probe and real file sizes to agree", () => {
    const result = parseDownloadResult(download());
    expect(() =>
      assertDownloadConsistency(result, { sizeBytes: 1024, extension: "mp4" }, "video"),
    ).not.toThrow();
    expect(() =>
      assertDownloadConsistency(result, { sizeBytes: 1023, extension: "mp4" }, "video"),
    ).toThrow("invalid result");
    expect(() =>
      assertDownloadConsistency(result, { sizeBytes: 1024, extension: "webm" }, "video"),
    ).toThrow("invalid result");
    const missingProbeSize = parseDownloadResult({
      ...download(),
      outputInfo: { verified: true, hasVideo: true, hasAudio: true },
    });
    expect(() =>
      assertDownloadConsistency(missingProbeSize, { sizeBytes: 1024, extension: "mp4" }, "video"),
    ).toThrow("invalid result");
  });

  it("rejects unverified output, missing streams and MIME/kind mismatches", () => {
    const unverified = parseDownloadResult({
      ...download(),
      outputInfo: { verified: false, sizeBytes: 1024, hasVideo: true, hasAudio: true },
    });
    expect(() =>
      assertDownloadConsistency(unverified, { sizeBytes: 1024, extension: "mp4" }, "video"),
    ).toThrow("invalid result");

    const noVideo = parseDownloadResult({
      ...download(),
      outputInfo: { verified: true, sizeBytes: 1024, hasVideo: false, hasAudio: true },
    });
    expect(() =>
      assertDownloadConsistency(noVideo, { sizeBytes: 1024, extension: "mp4" }, "video"),
    ).toThrow("invalid result");
    expect(() => assertDownloadConsistency(parseDownloadResult(download()), { sizeBytes: 1024, extension: "mp4" }, "audio")).toThrow(
      "invalid result",
    );
  });

  it("requires MIME and container agreement while accepting audio-only M4A", () => {
    const mismatched = parseDownloadResult({ ...download(), mimeType: "video/webm" });
    expect(() =>
      assertDownloadConsistency(mismatched, { sizeBytes: 1024, extension: "mp4" }, "video"),
    ).toThrow("invalid result");

    const audio = parseDownloadResult({
      ...download(),
      mimeType: "audio/mp4",
      container: "m4a",
      outputInfo: { verified: true, sizeBytes: 1024, hasVideo: false, hasAudio: true },
    });
    expect(() =>
      assertDownloadConsistency(audio, { sizeBytes: 1024, extension: "m4a" }, "audio"),
    ).not.toThrow();
  });

  it("requires real engine and processing capabilities for readiness", () => {
    const parsed = parseEngineCapabilities(capabilities());
    expect(hasReadyEngine(parsed)).toBe(true);
    expect(hasReadyEngine(parseEngineCapabilities({ ...capabilities(), ffprobe: false }))).toBe(false);
    expect(hasReadyEngine(parseEngineCapabilities({ ...capabilities(), engineVersion: null }))).toBe(false);
  });
});
