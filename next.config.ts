import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";
// Arena live previews embed the app on an e2b.app origin. Opt in explicitly for
// a disposable sandbox only; production keeps the default non-embeddable policy.
const isSandboxPreview = process.env.MEDIA_SANDBOX_PREVIEW === "1";
const frameAncestors = isSandboxPreview ? "'self' https://*.e2b.app" : "'none'";

/**
 * Split deployment: when NEXT_PUBLIC_API_BASE_URL points at a remote backend,
 * the browser connects to that origin, so connect-src must allow it explicitly.
 */
function remoteApiOrigin(): string | null {
  const raw = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

const apiOrigin = remoteApiOrigin();
const connectSrc = ["'self'", ...(apiOrigin ? [apiOrigin] : []), ...(isProd ? [] : ["ws:", "wss:"])].join(" ");

const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  `connect-src ${connectSrc}`,
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-ancestors ${frameAncestors}`,
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // X-Frame-Options: DENY would override the preview CSP exception in browsers.
  ...(isSandboxPreview ? [] : [{ key: "X-Frame-Options", value: "DENY" }]),
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      {
        // Job artifacts and API responses must never be cached or indexed.
        source: "/api/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        // Next applies config headers after route headers. Repeat the artifact-
        // specific policy here so the broad rules above cannot replace it.
        // File URLs carry a bearer token and must never leak it via Referer.
        source: "/api/v1/jobs/:jobId/file",
        headers: [
          { key: "Cache-Control", value: "no-store, private" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};

export default nextConfig;
