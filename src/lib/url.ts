/**
 * URL validation, platform detection and normalization.
 *
 * This is the fast, dependency-free mirror of `services/media_core/platforms.py`.
 * The browser uses it for instant feedback; the API uses it to reject bad input
 * before a job is queued. The Python core re-validates authoritatively,
 * including DNS resolution (SSRF guard), before any network request is made.
 */
export type PlatformKey = "youtube" | "instagram" | "pinterest" | "facebook" | "linkedin" | "tiktok" | "generic";

export type UrlKind = "video" | "short" | "playlist" | "post" | "pin" | "media";

export type DetectedUrl = {
  platform: PlatformKey;
  platformLabel: string;
  normalizedUrl: string;
  kind: UrlKind;
};

export type UrlValidation =
  | { ok: true; value: DetectedUrl }
  | { ok: false; code: string; message: string };

export const PLATFORM_LABELS: Record<PlatformKey, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  pinterest: "Pinterest",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  generic: "Supported site",
};

const MAX_URL_LENGTH = 2048;
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST = /^[A-Za-z0-9_-]{10,64}$/;
const IG_CODE = /^[A-Za-z0-9_-]{5,32}$/;
const PIN_SHORT_CODE = /^[A-Za-z0-9_-]{4,32}$/;
const PIN_PATH_ID = /^(?:[\w-]+--)?(\d{5,25})$/;
const FB_ID = /^\d{5,25}$/;
const FB_CODE = /^[A-Za-z0-9_-]{4,64}$/;
const FB_TOKEN = /^[A-Za-z0-9_-]{8,120}$/;
const LI_URN = /^urn:li:(activity|ugcPost):\d{10,25}$/;
const LI_ACTIVITY = /activity-(\d{10,25})/;
const LI_SHARE_POST = /-share-\d{10,25}-\w{4}$/;
const LI_SHORT_CODE = /^[A-Za-z0-9_-]{1,64}$/;
const TIKTOK_ID = /^\d{5,25}$/;
const TIKTOK_USER = /^@[A-Za-z0-9._-]{1,64}$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// Mirror the official Pinterest hosts recognized by yt-dlp. Matching is exact
// or subdomain-only, so pinterest.com.evil.example never passes.
const PINTEREST_DOMAINS = [
  "pinterest.com",
  "pinterest.fr",
  "pinterest.de",
  "pinterest.ch",
  "pinterest.jp",
  "pinterest.cl",
  "pinterest.ca",
  "pinterest.it",
  "pinterest.co.uk",
  "pinterest.nz",
  "pinterest.ru",
  "pinterest.com.au",
  "pinterest.at",
  "pinterest.pt",
  "pinterest.co.kr",
  "pinterest.es",
  "pinterest.com.mx",
  "pinterest.dk",
  "pinterest.ph",
  "pinterest.th",
  "pinterest.com.uy",
  "pinterest.co",
  "pinterest.nl",
  "pinterest.info",
  "pinterest.kr",
  "pinterest.ie",
  "pinterest.vn",
  "pinterest.com.vn",
  "pinterest.ec",
  "pinterest.mx",
  "pinterest.in",
  "pinterest.pe",
  "pinterest.co.at",
  "pinterest.hu",
  "pinterest.co.in",
  "pinterest.co.nz",
  "pinterest.id",
  "pinterest.com.ec",
  "pinterest.com.py",
  "pinterest.tw",
  "pinterest.be",
  "pinterest.uk",
  "pinterest.com.bo",
  "pinterest.com.pe",
] as const;

const MESSAGES = {
  invalid: "That does not look like a valid link. Paste a full https:// link to a supported post or video.",
  scheme: "Only http and https links are supported.",
  credentials: "Links with a username or password in them are not accepted.",
  host: "This address points to a private or internal destination and cannot be fetched.",
  platform:
    "This platform is not supported. We currently support YouTube, Instagram, Pinterest, Facebook, LinkedIn and TikTok links.",
  youtube:
    "Paste a link to a single YouTube video, Short or playlist — channels, search and clip pages are not supported.",
  instagram:
    "Paste a link to an Instagram post, Reel or carousel — profile and explore pages are not supported.",
  instagramStories:
    "Instagram Stories need a signed-in session, which we never collect or reuse.",
  pinterest: "Paste a link to a Pinterest Pin — boards and profile pages are not supported.",
  facebook:
    "Paste a link to a single Facebook video, Reel, photo or post — profile, page and group pages are not supported.",
  linkedin: "Paste a link to a single LinkedIn post — profile, company and feed pages are not supported.",
  linkedinShort:
    "Only LinkedIn /p/ post short links are supported. Open the post and copy its full linkedin.com URL.",
  linkedinShortInvalid: "That LinkedIn /p/ short link is not valid.",
  tiktok: "Paste a link to a single TikTok video — profiles, photos, LIVE and short links are not supported.",
} as const;

type Failure = { ok: false; code: string; message: string };
const fail = (code: string, message: string): Failure => ({ ok: false, code, message });

function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

function isPinterestHost(host: string): boolean {
  return host === "pin.it" || PINTEREST_DOMAINS.some((domain) => hostMatches(host, domain));
}

export function detectPlatform(
  host: string,
  extraHosts: readonly string[] = [],
): PlatformKey | null {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  if (
    hostMatches(normalized, "youtube.com") ||
    hostMatches(normalized, "youtu.be") ||
    hostMatches(normalized, "youtube-nocookie.com")
  ) {
    return "youtube";
  }
  if (hostMatches(normalized, "instagram.com")) return "instagram";
  if (isPinterestHost(normalized)) return "pinterest";
  if (
    hostMatches(normalized, "facebook.com") ||
    hostMatches(normalized, "fb.watch") ||
    hostMatches(normalized, "fb.com") ||
    normalized === "fb.me"
  ) {
    return "facebook";
  }
  if (hostMatches(normalized, "linkedin.com") || hostMatches(normalized, "lnkd.in")) return "linkedin";
  if (hostMatches(normalized, "tiktok.com")) return "tiktok";
  for (const extra of extraHosts) {
    const clean = extra.trim().toLowerCase();
    if (clean && hostMatches(normalized, clean)) return "generic";
  }
  return null;
}

function normalizeYouTube(url: URL): UrlValidation {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  const watch = (id: string): UrlValidation => {
    if (!YT_ID.test(id)) return fail("INVALID_URL", "That YouTube video ID is not valid.");
    return {
      ok: true,
      value: {
        platform: "youtube",
        platformLabel: PLATFORM_LABELS.youtube,
        normalizedUrl: `https://www.youtube.com/watch?v=${id}`,
        kind: "video",
      },
    };
  };

  if (hostMatches(host, "youtu.be")) {
    if (segments.length === 0) return fail("UNSUPPORTED_CONTENT", MESSAGES.youtube);
    return watch(segments[0]);
  }
  if (segments[0] === "watch") {
    const videoId = url.searchParams.get("v");
    if (videoId) return watch(videoId);
    const list = url.searchParams.get("list");
    if (list && YT_LIST.test(list)) {
      return {
        ok: true,
        value: {
          platform: "youtube",
          platformLabel: PLATFORM_LABELS.youtube,
          normalizedUrl: `https://www.youtube.com/playlist?list=${list}`,
          kind: "playlist",
        },
      };
    }
    return fail("UNSUPPORTED_CONTENT", MESSAGES.youtube);
  }
  if (segments[0] === "playlist") {
    const list = url.searchParams.get("list");
    if (list && YT_LIST.test(list)) {
      return {
        ok: true,
        value: {
          platform: "youtube",
          platformLabel: PLATFORM_LABELS.youtube,
          normalizedUrl: `https://www.youtube.com/playlist?list=${list}`,
          kind: "playlist",
        },
      };
    }
    return fail("UNSUPPORTED_CONTENT", MESSAGES.youtube);
  }
  if (segments[0] === "shorts" && segments[1]) {
    const result = watch(segments[1]);
    if (result.ok) result.value.kind = "short";
    return result;
  }
  if ((segments[0] === "live" || segments[0] === "embed" || segments[0] === "v" || segments[0] === "e") && segments[1]) {
    return watch(segments[1]);
  }
  return fail("UNSUPPORTED_CONTENT", MESSAGES.youtube);
}

function normalizeInstagram(url: URL): UrlValidation {
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] === "stories") return fail("LOGIN_REQUIRED", MESSAGES.instagramStories);
  const kindSegment = segments[0];
  if (kindSegment && ["p", "reel", "reels", "tv"].includes(kindSegment) && segments[1]) {
    const code = segments[1];
    if (!IG_CODE.test(code)) return fail("INVALID_URL", "That Instagram link is not valid.");
    const base = kindSegment === "reels" ? "reel" : kindSegment;
    return {
      ok: true,
      value: {
        platform: "instagram",
        platformLabel: PLATFORM_LABELS.instagram,
        normalizedUrl: `https://www.instagram.com/${base}/${code}/`,
        kind: base === "p" ? "post" : "video",
      },
    };
  }
  return fail("UNSUPPORTED_CONTENT", MESSAGES.instagram);
}

function normalizePinterest(url: URL): UrlValidation {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  if (host === "pin.it") {
    // Short links are resolved server-side (with redirect re-validation)
    // before a job is created; the browser only checks the shape.
    const code = segments[0];
    if (segments.length !== 1 || !code || !PIN_SHORT_CODE.test(code)) {
      return fail("INVALID_URL", "That Pinterest short link is not valid.");
    }
    return {
      ok: true,
      value: {
        platform: "pinterest",
        platformLabel: PLATFORM_LABELS.pinterest,
        normalizedUrl: `https://pin.it/${code}`,
        kind: "pin",
      },
    };
  }
  const pinIndex = segments.indexOf("pin");
  const pinValue = pinIndex >= 0 ? segments[pinIndex + 1] : undefined;
  const match = pinValue ? PIN_PATH_ID.exec(pinValue) : null;
  if (!match) return fail("UNSUPPORTED_CONTENT", MESSAGES.pinterest);
  return {
    ok: true,
    value: {
      platform: "pinterest",
      platformLabel: PLATFORM_LABELS.pinterest,
      normalizedUrl: `https://www.pinterest.com/pin/${match[1]}/`,
      kind: "pin",
    },
  };
}


function normalizeFacebook(url: URL): UrlValidation {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  const param = (...keys: string[]) => {
    for (const key of keys) {
      const value = url.searchParams.get(key);
      if (value && value.trim()) return value.trim();
    }
    return null;
  };
  const ok = (normalizedUrl: string, kind: UrlKind): UrlValidation => ({
    ok: true,
    value: {
      platform: "facebook",
      platformLabel: PLATFORM_LABELS.facebook,
      normalizedUrl,
      kind,
    },
  });
  const queryString = (fields: readonly (readonly [string, RegExp])[]): string => {
    const retained = new URLSearchParams();
    for (const [key, pattern] of fields) {
      const value = param(key);
      if (value && pattern.test(value)) retained.append(key, value);
    }
    return retained.toString();
  };

  if (hostMatches(host, "fb.watch") || host === "fb.me") {
    const code = segments[0];
    if (!code || !FB_CODE.test(code)) return fail("INVALID_URL", "That Facebook short link is not valid.");
    return ok(`https://fb.watch/${code}/`, "video");
  }

  if (segments[0] === "watch") {
    const videoId = param("v");
    if (videoId && FB_ID.test(videoId)) return ok(`https://www.facebook.com/watch/?v=${videoId}`, "video");
    return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
  }

  if (segments[0] === "reel" || segments[0] === "reel.php") {
    const reelId = segments[0] === "reel" ? segments[1] : param("v");
    if (reelId && FB_ID.test(reelId)) return ok(`https://www.facebook.com/reel/${reelId}/`, "video");
    return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
  }

  if (segments[0] === "share" && segments.length >= 3) {
    const [, kindSegment, code] = segments;
    if (["v", "r", "p", "video"].includes(kindSegment) && FB_CODE.test(code)) {
      return ok(`https://www.facebook.com/share/${kindSegment}/${code}/`, kindSegment === "p" ? "post" : "video");
    }
    return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
  }

  const videosIndex = segments.indexOf("videos");
  if (videosIndex >= 0) {
    const value = segments[videosIndex + 1] ?? "";
    let end = videosIndex + 1;
    let valid = FB_ID.test(value) || /^pfbid[A-Za-z0-9]+$/.test(value);
    if (value.startsWith("pcb.")) {
      const videoId = segments[videosIndex + 2] ?? "";
      valid = FB_ID.test(value.slice(4)) && FB_ID.test(videoId);
      end = videosIndex + 2;
    }
    if (valid) {
      const path = segments.slice(0, end + 1).join("/");
      return ok(`https://www.facebook.com/${path}/`, "video");
    }
  }

  if (segments[0] === "photo" || segments[0] === "photo.php") {
    const photoId = param("fbid");
    if (photoId && FB_ID.test(photoId)) {
      const extra = queryString([
        ["id", FB_ID],
        ["set", /^[A-Za-z0-9_.-]{1,120}$/],
        ["type", /^\d{1,3}$/],
      ]);
      return ok(`https://www.facebook.com/photo/?fbid=${photoId}${extra ? `&${extra}` : ""}`, "post");
    }
    return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
  }

  if (segments[0] === "permalink.php" || segments[0] === "story.php") {
    const storyId = param("story_fbid");
    const ownerId = param("id");
    if (storyId && FB_TOKEN.test(storyId) && ownerId && FB_ID.test(ownerId)) {
      const extra = queryString([["substory_index", /^\d{1,10}$/]]);
      return ok(
        `https://www.facebook.com/${segments[0]}?story_fbid=${storyId}&id=${ownerId}${extra ? `&${extra}` : ""}`,
        "post",
      );
    }
    return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
  }

  const postsIndex = segments.indexOf("posts");
  if (postsIndex >= 0 && segments[postsIndex + 1] && FB_TOKEN.test(segments[postsIndex + 1])) {
    const path = segments.slice(0, postsIndex + 2).join("/");
    return ok(`https://www.facebook.com/${path}/`, "post");
  }

  return fail("UNSUPPORTED_CONTENT", MESSAGES.facebook);
}

function normalizeLinkedIn(url: URL): UrlValidation {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  const ok = (normalizedUrl: string): UrlValidation => ({
    ok: true,
    value: {
      platform: "linkedin",
      platformLabel: PLATFORM_LABELS.linkedin,
      normalizedUrl,
      kind: "post",
    },
  });

  if (hostMatches(host, "lnkd.in")) {
    if (segments[0] !== "p") return fail("UNSUPPORTED_CONTENT", MESSAGES.linkedinShort);
    if (segments.length !== 2 || !LI_SHORT_CODE.test(segments[1] ?? "")) {
      return fail("INVALID_URL", MESSAGES.linkedinShortInvalid);
    }
    // The authoritative Python core resolves this short URL with bounded,
    // host-revalidated redirects. Keep it intact for that network step.
    return ok(`https://lnkd.in/p/${segments[1]}`);
  }

  if (segments[0] === "feed" && segments[1] === "update" && segments[2]) {
    if (LI_URN.test(segments[2])) return ok(`https://www.linkedin.com/feed/update/${segments[2]}/`);
    return fail("UNSUPPORTED_CONTENT", MESSAGES.linkedin);
  }

  if (segments[0] === "posts" && segments[1]) {
    if (LI_SHARE_POST.test(segments[1])) {
      // New Copy Link destinations use -share-<id>-<suffix>. This is already
      // a native yt-dlp form; do not mislabel its numeric id as an activity.
      return ok(`https://www.linkedin.com/posts/${segments[1]}/`);
    }
    const activity = segments[1].match(LI_ACTIVITY);
    // Match the Python core's native-extractor canonical form. In particular,
    // short/trailing /posts/ suffixes must not fall through to Generic yt-dlp.
    if (activity) return ok(`https://www.linkedin.com/feed/update/urn:li:activity:${activity[1]}/`);
    return fail("UNSUPPORTED_CONTENT", MESSAGES.linkedin);
  }

  if (segments[0] === "events" && segments[1] && FB_ID.test(segments[1])) {
    return ok(`https://www.linkedin.com/events/${segments[1]}/`);
  }

  if (segments[0] === "pulse" && segments[1] && FB_CODE.test(segments[1])) {
    return ok(`https://www.linkedin.com/pulse/${segments[1]}/`);
  }

  return fail("UNSUPPORTED_CONTENT", MESSAGES.linkedin);
}

function normalizeTikTok(url: URL): UrlValidation {
  const segments = url.pathname.split("/").filter(Boolean);
  const [user, kind, id] = segments;
  if (segments.length >= 3 && TIKTOK_USER.test(user) && kind === "video" && TIKTOK_ID.test(id)) {
    return {
      ok: true,
      value: {
        platform: "tiktok",
        platformLabel: PLATFORM_LABELS.tiktok,
        normalizedUrl: `https://www.tiktok.com/${user}/video/${id}/`,
        kind: "video",
      },
    };
  }
  return fail("UNSUPPORTED_CONTENT", MESSAGES.tiktok);
}

/**
 * Validate + normalize a pasted media URL.
 *
 * `deferHostAuthorization` is exclusively a browser convenience: an unknown
 * public host is structurally valid and may be submitted to the authoritative
 * extract API. Server callers retain the strict allowlist default and still
 * perform DNS, redirect and extraction checks.
 */
export function validateMediaUrl(
  raw: string,
  extraHosts: readonly string[] = [],
  options: { deferHostAuthorization?: boolean; deferOwnerPortAuthorization?: boolean; ownerAuthorities?: readonly string[] } = {},
): UrlValidation {
  if (typeof raw !== "string") return fail("INVALID_URL", MESSAGES.invalid);
  let candidate = raw.trim();
  if (!candidate) return fail("INVALID_URL", MESSAGES.invalid);
  if (candidate.length > MAX_URL_LENGTH) return fail("INVALID_URL", MESSAGES.invalid);
  if (/[\u0000-\u001f\u007f]/.test(candidate)) return fail("INVALID_URL", MESSAGES.invalid);

  if (!candidate.includes("://")) {
    if (!/^[\w.-]+\.[a-z]{2,}(\/|$|\?)/i.test(candidate)) return fail("INVALID_URL", MESSAGES.invalid);
    candidate = `https://${candidate}`;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return fail("INVALID_URL", MESSAGES.invalid);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return fail("INVALID_URL", MESSAGES.scheme);
  const rawAuthority = /^[a-z][a-z0-9+.-]*:[/\\]+([^/?#\\]*)/i.exec(candidate)?.[1];
  if (url.username || url.password || rawAuthority?.includes("@")) return fail("INVALID_URL", MESSAGES.credentials);
  if (!url.hostname) return fail("INVALID_URL", MESSAGES.invalid);
  if (IPV4.test(url.hostname) || url.hostname.startsWith("[")) return fail("BLOCKED_HOST", MESSAGES.host);
  const schemeDefaultPort = url.protocol === "https:" ? "443" : "80";
  // WHATWG URL normalizes an explicit scheme-default port to an empty string.
  // A non-default port is only valid for an explicitly approved owner endpoint.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    return fail("BLOCKED_HOST", MESSAGES.host);
  }
  const detected = detectPlatform(url.hostname.toLowerCase(), extraHosts);
  const authority = url.port ? `${host}:${url.port}` : host;
  const ownerPort = url.protocol === "https:" && (!detected || detected === "generic") &&
    /\.mp4$/i.test(url.pathname) && (options.ownerAuthorities?.includes(authority) || options.deferOwnerPortAuthorization);
  if (url.port && url.port !== schemeDefaultPort && !ownerPort) return fail("BLOCKED_HOST", MESSAGES.host);
  const platform = detected ?? (options.deferHostAuthorization ? "generic" : null);
  if (!platform) return fail("UNSUPPORTED_PLATFORM", MESSAGES.platform);

  if (platform === "youtube") return normalizeYouTube(url);
  if (platform === "instagram") return normalizeInstagram(url);
  if (platform === "pinterest") return normalizePinterest(url);
  if (platform === "facebook") return normalizeFacebook(url);
  if (platform === "linkedin") return normalizeLinkedIn(url);
  if (platform === "tiktok") return normalizeTikTok(url);
  return {
    ok: true,
    value: {
      platform,
      platformLabel: PLATFORM_LABELS[platform],
      normalizedUrl: `${url.protocol}//${authority}${url.pathname}${url.search}`,
      kind: "media",
    },
  };
}

/** Client-side convenience: which platform would this paste be routed to? */
export function peekPlatform(raw: string, extraHosts: readonly string[] = []): PlatformKey | null {
  const result = validateMediaUrl(raw, extraHosts);
  return result.ok ? result.value.platform : null;
}
