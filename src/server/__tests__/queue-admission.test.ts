import { beforeEach, expect, it, vi } from "vitest";

import { AppError, ErrorCode } from "@/server/errors";
import { POST as extract } from "@/app/api/v1/extract/route";
import { POST as download } from "@/app/api/v1/jobs/[jobId]/download/route";

const mocks = vi.hoisted(() => ({ worker: vi.fn(), create: vi.fn(), download: vi.fn() }));
vi.mock("@/server/engine", () => ({ engineCapabilities: async () => ({ engineVersion: "test", ffmpeg: true, ffprobe: true }) }));
vi.mock("@/server/worker", () => ({ requireRunningWorker: mocks.worker }));
vi.mock("@/server/jobs", () => ({
  createJob: mocks.create,
  requestDownload: mocks.download,
  generateJobToken: () => "test-token",
  getAuthorizedJob: async () => ({ media: { formats: [{ id: "best" }] } }),
}));

function request(body: unknown) {
  return new Request("http://localhost/api/v1/job", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Job-Token": "test-token" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.worker.mockImplementation(() => { throw new AppError(ErrorCode.SERVICE_UNAVAILABLE); });
});

it("does not create an extraction job with an unavailable worker", async () => {
  const response = await extract(request({ url: "https://www.youtube.com/watch?v=jNQXAC9IVRw" }));
  expect(response.status).toBe(503);
  expect(mocks.worker).toHaveBeenCalledOnce();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("does not transition a ready job to downloading with an unavailable worker", async () => {
  const response = await download(request({ formatId: "best" }), { params: Promise.resolve({ jobId: "test-job" }) });
  expect(response.status).toBe(503);
  expect(mocks.worker).toHaveBeenCalledOnce();
  expect(mocks.download).not.toHaveBeenCalled();
});

it("does not queue signed, HTTP, non-MP4 or subdomain URLs for a dedicated owner host", async () => {
  vi.stubEnv("MEDIA_OWNER_COPY_HOSTS", "media.example.com");
  try {
    for (const url of ["https://media.example.com/x.mp4?token=test", "http://media.example.com/x.mp4",
      "https://media.example.com/x.m3u8", "https://sub.media.example.com/x.mp4"]) {
      const response = await extract(request({ url }));
      expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(mocks.worker).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});
