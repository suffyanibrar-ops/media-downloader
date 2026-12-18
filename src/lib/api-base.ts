/**
 * Backend base URL resolution.
 *
 * The app supports two deployment shapes with one codebase:
 *
 *  1. All-in-one (default): the Next.js server also hosts /api/v1/*. Nothing is
 *     set, requests stay same-origin (`API_BASE === ""`).
 *  2. Split: the UI is hosted separately (e.g. Vercel) and talks to a Docker
 *     backend (Fly.io / Railway / Render / VPS). Set NEXT_PUBLIC_API_BASE_URL to
 *     the backend origin and the API routes on the UI host stay dormant.
 *
 * Only absolute http(s) URLs are honoured; anything else falls back to
 * same-origin so a typo can never point the UI at an unexpected host.
 */
export function resolveApiBase(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value || value === "/") return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.origin}${path}`;
  } catch {
    return "";
  }
}

/** Configured backend base (empty string means same-origin). */
export const API_BASE = resolveApiBase(process.env.NEXT_PUBLIC_API_BASE_URL);

/** True when the UI is pointed at a remote backend service. */
export const IS_SPLIT_DEPLOYMENT = API_BASE !== "";

/** Build an absolute URL for an API path. */
export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${normalized}`;
}

/** Origin of the remote backend, or null for same-origin deployments. */
export function apiOrigin(): string | null {
  if (!API_BASE) return null;
  try {
    return new URL(API_BASE).origin;
  } catch {
    return null;
  }
}
