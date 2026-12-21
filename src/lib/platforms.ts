import type { PlatformKey } from "./url";

export type PlatformMeta = {
  key: PlatformKey;
  slug: string;
  name: string;
  href: string;
  host: string;
  urlHosts: string[];
  tagline: string;
  blurb: string;
  supports: string[];
  limits: string[];
  example: string;
};

export const PLATFORM_LIST: PlatformMeta[] = [
  {
    key: "youtube",
    slug: "youtube",
    name: "YouTube",
    href: "/youtube",
    host: "youtube.com · youtu.be",
    urlHosts: ["youtube.com", "youtu.be", "youtube-nocookie.com"],
    tagline: "Videos, Shorts and playlists",
    blurb:
      "Public videos and Shorts, at the resolutions YouTube actually publishes. Separate video and audio streams are merged with FFmpeg using stream copy, so nothing is re-encoded unless you ask for it.",
    supports: [
      "Public videos, Shorts and /live permalinks of finished streams",
      "Resolution-pinned MP4 options up to the configured height cap",
      "Audio-only M4A / Opus streams, plus an explicit MP3 conversion",
      "Playlists as a bounded entry list, each entry re-openable as a single video",
    ],
    limits: [
      "Live streams, premieres and members-only videos are rejected",
      "Private, age-restricted and region-blocked videos return an honest error",
      "We never use cookies, accounts or sign-in challenges",
      "Only download content you own or are permitted to save",
    ],
    example: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  },
  {
    key: "instagram",
    slug: "instagram",
    name: "Instagram",
    href: "/instagram",
    host: "instagram.com",
    urlHosts: ["instagram.com"],
    tagline: "Public Reels, videos and carousels",
    blurb:
      "Public Reels, video posts, image posts and carousels when Instagram serves them to a signed-out request. Every item of a carousel keeps its own format list and its own download action.",
    supports: [
      "Public Reels and video posts (single MP4, whatever is served)",
      "Public image posts and multi-image carousels, per-item formats",
      "Per-item downloads for mixed carousels",
    ],
    limits: [
      "Stories, highlights and profile grids are not supported",
      "Private accounts, deleted posts and session-gated posts fail honestly",
      "Instagram increasingly requires a login: we do not collect passwords or cookies",
      "We do not bypass access controls or rate limits",
    ],
    example: "https://www.instagram.com/reel/…",
  },
  {
    key: "facebook",
    slug: "facebook",
    name: "Facebook",
    href: "/facebook",
    host: "facebook.com · fb.watch",
    urlHosts: ["facebook.com", "fb.watch", "fb.com", "fb.me"],
    tagline: "Videos, Reels, photos and public posts",
    blurb:
      "Public videos and Reels are read by yt-dlp's maintained Facebook extractors. Public photo and text+media posts can use the link-preview metadata the page itself publishes. Anything behind a sign-in wall is reported, never worked around.",
    supports: [
      "Public videos, Reels, Watch, permalinks and username/videos links",
      "Public /share/p, /share/v, /share/r and fb.watch links with guarded redirects",
      "Mobile Facebook URLs and validated photo/album query parameters",
      "SD/HD renditions exactly as Facebook publishes them, merged with FFmpeg",
      "Public photos and multi-item posts with per-item format selection when exposed",
      "Audio-only streams when the extractor exposes them",
    ],
    limits: [
      "Profile, Page, group and feed URLs are not supported",
      "Private, friends-only, group and age-restricted content is refused",
      "Facebook often withholds non-video pages from signed-out requests",
      "We never use accounts, cookies or sessions",
    ],
    example: "https://www.facebook.com/reel/…",
  },
  {
    key: "linkedin",
    slug: "linkedin",
    name: "LinkedIn",
    href: "/linkedin",
    host: "linkedin.com · lnkd.in/p",
    urlHosts: ["linkedin.com", "lnkd.in"],
    tagline: "Public posts and native video",
    blurb:
      "Public LinkedIn posts are handled as a signed-out visitor would see them: native video through the LinkedIn extractor, and image or article posts through the page's link-preview metadata. Posts LinkedIn hides behind its sign-in wall are refused honestly.",
    supports: [
      "Public native-video posts (/posts/… and /feed/update/urn:li:activity:…)",
      "Public /p/ short links with guarded, hop-by-hop redirect validation",
      "Public image and article posts via link-preview metadata",
      "Title, description and the image at the resolution LinkedIn publishes",
    ],
    limits: [
      "Other lnkd.in short-link forms are not supported",
      "Profile, company and feed URLs are not supported",
      "Connections-only and private posts need a session — out of scope",
      "LinkedIn Learning courses require a subscription and are not supported",
    ],
    example: "https://www.linkedin.com/feed/update/urn:li:activity:…",
  },
  {
    key: "tiktok",
    slug: "tiktok",
    name: "TikTok",
    href: "/tiktok",
    host: "tiktok.com",
    urlHosts: ["tiktok.com"],
    tagline: "Public single-video permalinks",
    blurb:
      "Canonical public TikTok video links are handled by the maintained yt-dlp extractor when TikTok serves them to a signed-out request. Profiles, photos, LIVE and unresolved short links are refused rather than guessed.",
    supports: [
      "Public /@user/video/... permalinks",
      "Mobile and tracking URL variants normalized to one canonical video link",
      "Only the source formats the extractor actually returns",
    ],
    limits: [
      "Profiles, photos, LIVE and short links are not supported",
      "Private, deleted, region-blocked and session-gated videos fail honestly",
      "We never use accounts, cookies or access-control bypasses",
    ],
    example: "https://www.tiktok.com/@tiktok/video/…",
  },
  {
    key: "pinterest",
    slug: "pinterest",
    name: "Pinterest",
    href: "/pinterest",
    host: "pinterest.com · pin.it",
    urlHosts: ["pinterest.com", "pin.it"],
    tagline: "Image Pins and video Pins",
    blurb:
      "Image Pins, video Pins and Pins with multiple media items. The Pin is resolved first: if it only links somewhere else, we say so instead of inventing a file.",
    supports: [
      "Image Pins at the resolutions the source exposes",
      "Video Pins via the yt-dlp extractor",
      "pin.it short links, resolved and re-validated hop by hop",
    ],
    limits: [
      "Board and profile pages are not supported",
      "Pins that only link to an external page return a specific message",
      "Nothing is scraped from private boards",
    ],
    example: "https://www.pinterest.com/pin/…",
  },
];

export function platformMeta(key: PlatformKey): PlatformMeta | undefined {
  return PLATFORM_LIST.find((platform) => platform.key === key);
}

export const ENGINE_NOTES = [
  "Extraction is performed by yt-dlp with a pinned version; site support changes as platforms change.",
  "No DRM, paywall, login or private-content circumvention is implemented or permitted.",
  "Temporary files live in an isolated per-job directory and are deleted when the job expires.",
];
