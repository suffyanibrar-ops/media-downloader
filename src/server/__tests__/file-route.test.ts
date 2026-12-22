import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "file-route-test-token";
const tokenHash = createHash("sha256").update(TOKEN).digest("hex");

let tempDir = "";
let storageDir = "";
let previousDatabase: string | undefined;
let previousStorage: string | undefined;
let database: typeof import("@/db");
let schema: typeof import("@/db/schema");
let fileRoute: typeof import("@/app/api/v1/jobs/[jobId]/file/route");

beforeEach(async () => {
  vi.resetModules();
  previousDatabase = process.env.SQLITE_DATABASE_PATH;
  previousStorage = process.env.MEDIA_STORAGE_DIR;
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialift-file-test-"));
  storageDir = path.join(tempDir, "jobs");
  process.env.SQLITE_DATABASE_PATH = path.join(tempDir, "medialift.sqlite");
  process.env.MEDIA_STORAGE_DIR = storageDir;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  database = await import("@/db");
  schema = await import("@/db/schema");
  fileRoute = await import("@/app/api/v1/jobs/[jobId]/file/route");
});

afterEach(async () => {
  await database.closeDatabase();
  vi.restoreAllMocks();
  if (previousDatabase === undefined) delete process.env.SQLITE_DATABASE_PATH;
  else process.env.SQLITE_DATABASE_PATH = previousDatabase;
  if (previousStorage === undefined) delete process.env.MEDIA_STORAGE_DIR;
  else process.env.MEDIA_STORAGE_DIR = previousStorage;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function completedFile(options: {
  symlinkTo?: string;
  expiresAt?: Date;
  storedName?: string;
  fileName?: string;
  mimeType?: string;
  payload?: Buffer;
} = {}) {
  const id = randomUUID();
  const directory = path.join(storageDir, id, "attempt-1");
  fs.mkdirSync(directory, { recursive: true });
  const storedPath = path.join(directory, options.storedName ?? "video.mp4");
  const payload = options.payload ?? Buffer.alloc(1_024, 7);
  if (options.symlinkTo) fs.symlinkSync(options.symlinkTo, storedPath);
  else fs.writeFileSync(storedPath, payload);
  const [row] = await database.db
    .insert(schema.mediaJobs)
    .values({
      id,
      accessTokenHash: tokenHash,
      clientHash: "client",
      sourceUrl: "https://example.com/watch/video",
      normalizedUrl: "https://example.com/watch/video",
      platform: "generic",
      status: "completed",
      storedPath,
      fileName: options.fileName ?? 'video "quoted".mp4',
      fileSize: payload.length,
      mimeType: options.mimeType ?? "video/mp4",
      expiresAt: options.expiresAt ?? new Date(Date.now() + 60_000),
    })
    .returning();
  return { row: row!, storedPath, payload };
}

function request_for(id: string, init?: RequestInit): Request {
  return new Request(`http://test.local/api/v1/jobs/${id}/file?token=${TOKEN}`, init);
}

function context(id: string) {
  return { params: Promise.resolve({ jobId: id }) };
}

describe("job file delivery", () => {
  it("streams exact bytes and applies the same range semantics to HEAD", async () => {
    const { row, payload } = await completedFile();
    const get = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(get.status).toBe(200);
    expect(Buffer.from(await get.arrayBuffer())).toEqual(payload);
    expect(get.headers.get("Content-Disposition")).toContain("attachment;");
    expect(get.headers.get("Content-Disposition")).not.toContain('video "quoted"');

    const head = await fileRoute.HEAD(
      request_for(row.id, { method: "HEAD", headers: { Range: "bytes=10-19" } }),
      context(row.id),
    );
    expect(head.status).toBe(206);
    expect(head.headers.get("Content-Length")).toBe("10");
    expect(head.headers.get("Content-Range")).toBe(`bytes 10-19/${payload.length}`);
    expect(await head.text()).toBe("");
  });

  it("serves a reconciled GIF with exact bytes, MIME, and filename on GET and HEAD", async () => {
    const payload = Buffer.from(
      "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      "base64",
    );
    const { row } = await completedFile({
      storedName: "media.gif",
      fileName: "Extensionless_animation.gif",
      mimeType: "image/gif",
      payload,
    });

    const get = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(get.status).toBe(200);
    expect(get.headers.get("Content-Type")).toBe("image/gif");
    expect(get.headers.get("Content-Disposition")).toContain('filename="Extensionless_animation.gif"');
    expect(Buffer.from(await get.arrayBuffer())).toEqual(payload);

    const head = await fileRoute.HEAD(
      request_for(row.id, { method: "HEAD" }),
      context(row.id),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("Content-Type")).toBe("image/gif");
    expect(head.headers.get("Content-Disposition")).toContain('filename="Extensionless_animation.gif"');
    expect(head.headers.get("Content-Length")).toBe(String(payload.length));
    expect(await head.text()).toBe("");
  });

  it("rejects a completed file whose size changed on disk for both methods", async () => {
    const { row, storedPath } = await completedFile();
    fs.truncateSync(storedPath, 32);
    const get = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(get.status).toBe(410);
    expect(get.headers.get("Content-Disposition")).toBeNull();
    expect(await get.json()).toMatchObject({ error: { code: "JOB_EXPIRED" } });
    const head = await fileRoute.HEAD(request_for(row.id, { method: "HEAD" }), context(row.id));
    expect(head.status).toBe(410);
    expect(await head.text()).toBe("");
  });

  it("can finish a confirmed range if cleanup unlinks the file after headers", async () => {
    const { row, storedPath, payload } = await completedFile();
    const get = await fileRoute.GET(request_for(row.id, { headers: { Range: "bytes=7-19" } }), context(row.id));
    fs.unlinkSync(storedPath);
    expect(get.status).toBe(206);
    expect(Buffer.from(await get.arrayBuffer())).toEqual(payload.subarray(7, 20));
  });

  it("sanitizes path separators and a Unicode character split at the length limit", async () => {
    const { row } = await completedFile({ fileName: `../${"a".repeat(176)}😀.mp4` });
    const get = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(get.status).toBe(200);
    expect(get.headers.get("Content-Disposition")).toContain("%EF%BF%BD");
    expect(get.headers.get("Content-Disposition")).not.toContain("/");
    await get.arrayBuffer();
  });

  it("returns 416 with the total size for an unsatisfiable range", async () => {
    const { row, payload } = await completedFile();
    const response = await fileRoute.GET(
      request_for(row.id, { headers: { Range: "bytes=999999-" } }),
      context(row.id),
    );
    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe(`bytes */${payload.length}`);
  });

  it("rejects a wrong token before reading the file", async () => {
    const { row } = await completedFile();
    const response = await fileRoute.GET(
      new Request(`http://test.local/api/v1/jobs/${row.id}/file?token=wrong`),
      context(row.id),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "JOB_UNAUTHORIZED" } });
  });

  it("does not follow a stored-file symlink outside the job directory", async () => {
    const outside = path.join(tempDir, "outside.mp4");
    fs.writeFileSync(outside, Buffer.alloc(32, 9));
    const { row } = await completedFile({ symlinkTo: outside });
    const response = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
  });

  it("returns 410 for an expired file even if its bytes still exist", async () => {
    const { row } = await completedFile({ expiresAt: new Date(Date.now() - 1_000) });
    const response = await fileRoute.GET(request_for(row.id), context(row.id));
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ error: { code: "JOB_EXPIRED" } });
  });
});
