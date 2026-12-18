import { NextResponse, type NextRequest } from "next/server";

/**
 * CORS for the job API. (Next.js 16 calls this file convention "proxy"; the
 * exported function must be named `proxy`.)
 *
 * Needed only for a split deployment (UI on Vercel, backend on a Docker host).
 * The allowlist comes from MEDIA_CORS_ORIGINS (comma-separated exact origins).
 * With the variable unset the middleware is a no-op, so same-origin deployments
 * and the all-in-one container behave exactly as before.
 */
const ALLOWED_METHODS = "GET,POST,DELETE,HEAD,OPTIONS";
const ALLOWED_HEADERS = "Content-Type,X-Job-Token,X-Maintenance-Token";
const EXPOSED_HEADERS = "Content-Disposition,Content-Length,Content-Range,Accept-Ranges,Retry-After,X-Correlation-Id";

function allowedOrigins(): string[] {
  const origins = new Set<string>();
  for (const raw of (process.env.MEDIA_CORS_ORIGINS ?? "").split(",")) {
    const value = raw.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash
      ) {
        origins.add(url.origin);
      }
    } catch {
      // Invalid operator configuration is ignored; verify-env reports it loudly.
    }
  }
  return [...origins];
}

export function proxy(request: NextRequest) {
  const origins = allowedOrigins();
  if (origins.length === 0) return NextResponse.next();

  const origin = request.headers.get("origin");
  let normalizedOrigin: string | null = null;
  if (origin) {
    try {
      normalizedOrigin = new URL(origin).origin;
    } catch {
      normalizedOrigin = null;
    }
  }
  const allowed = normalizedOrigin && origins.includes(normalizedOrigin) ? normalizedOrigin : null;

  // Preflight: answer immediately for allowed origins, refuse others.
  if (request.method === "OPTIONS") {
    const headers = new Headers({ Vary: "Origin" });
    if (allowed) {
      headers.set("Access-Control-Allow-Origin", allowed);
      headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
      headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
      headers.set("Access-Control-Max-Age", "600");
    }
    return new NextResponse(null, { status: allowed ? 204 : 403, headers });
  }

  const response = NextResponse.next();
  response.headers.set("Vary", "Origin");
  if (allowed) {
    response.headers.set("Access-Control-Allow-Origin", allowed);
    response.headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
    response.headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
    response.headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS);
  }
  return response;
}

export const config = {
  // Only the API surface is CORS-enabled; pages stay same-origin only.
  matcher: ["/api/:path*"],
};
