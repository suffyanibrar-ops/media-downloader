import { ownerCopyAuthorities } from "@/server/owner-copy";
import { AppError, ErrorCode, isErrorCode, toAppError } from "@/server/errors";
import { engineCapabilities } from "@/server/engine";
import { hasReadyEngine } from "@/server/media-validation";
import {
  clientHash,
  correlationId,
  errorResponse,
  jsonResponse,
  logError,
  readJsonBody,
  sha256,
} from "@/server/http";
import { createJob, generateJobToken, toJobDto } from "@/server/jobs";
import { requireRunningWorker } from "@/server/worker";
import { validateMediaUrl } from "@/lib/url";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function extraHosts(): string[] {
  return (process.env.MEDIA_EXTRA_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase().replace(/\.+(?=:|$)/g, "").replace(/:443$/, ""))
    .filter(Boolean);
}

/**
 * POST /api/v1/extract
 * Body: { "url": "https://..." }
 * Queues an extraction job and returns { job, jobToken }.
 */
export async function POST(request: Request) {
  const correlation = correlationId();
  try {
    const capabilities = await engineCapabilities();
    const engineStatus = {
      engine: Boolean(capabilities?.engineVersion),
      ffmpeg: Boolean(capabilities?.ffmpeg),
      ffprobe: Boolean(capabilities?.ffprobe),
    };
    if (!hasReadyEngine(capabilities)) {
      throw new AppError(ErrorCode.EXTRACTOR_UNAVAILABLE, {
        detail: `engine readiness failed (engine=${engineStatus.engine}, ffmpeg=${engineStatus.ffmpeg}, ffprobe=${engineStatus.ffprobe})`,
      });
    }

    const client = clientHash(request);
    const body = await readJsonBody(request);
    const rawUrl = typeof body.url === "string" ? body.url : "";
    if (!rawUrl.trim()) throw new AppError(ErrorCode.INVALID_URL, { detail: "missing url field" });

    const ownerHosts = ownerCopyAuthorities();
    const candidate = validateMediaUrl(rawUrl, extraHosts(), { deferHostAuthorization: true, ownerAuthorities: ownerHosts });
    const ownerUrl = candidate.ok && candidate.value.platform === "generic"
      ? new URL(candidate.value.normalizedUrl) : null;
    const approvedCopy = ownerUrl && ownerHosts.includes(ownerUrl.host);
    if (approvedCopy && (ownerUrl.protocol !== "https:" || ownerUrl.search || !/\.mp4$/i.test(ownerUrl.pathname))) {
      throw new AppError(ErrorCode.INVALID_URL, { message: "Use a public HTTPS MP4 link from an approved media host, without a query string." });
    }
    const validated = approvedCopy ? candidate : validateMediaUrl(rawUrl, extraHosts());
    if (!validated.ok) {
      throw new AppError(isErrorCode(validated.code) ? validated.code : ErrorCode.INVALID_URL, {
        message: validated.message,
        detail: `url rejected by validation: ${validated.code}`,
      });
    }
    const { platform, normalizedUrl } = validated.value;

    requireRunningWorker();
    const jobToken = generateJobToken();
    const row = await createJob({
      sourceUrl: rawUrl.trim().slice(0, 2048),
      normalizedUrl,
      platform,
      clientHash: client,
      tokenHash: sha256(jobToken),
      ...(approvedCopy && ownerUrl ? { ownerCopyHost: ownerUrl.host } : {}),
    });


    return jsonResponse(
      {
        ok: true,
        job: toJobDto(row),
        jobToken,
        correlationId: correlation,
      },
      { status: 202 },
    );
  } catch (error) {
    logError(correlation, "POST /api/v1/extract", error);
    return errorResponse(toAppError(error), correlation);
  }
}
