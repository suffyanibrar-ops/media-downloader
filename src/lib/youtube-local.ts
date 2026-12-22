import { validateMediaUrl } from "@/lib/url";

/** A manual handoff only: never invoke a shell or submit this value over HTTP. */
export function localYouTubeCommand(raw: string): string | null {
  const result = validateMediaUrl(raw);
  if (!result.ok || result.value.platform !== "youtube") return null;
  // Keep an independent, exact allowlist at the shell-text boundary. No raw
  // query data, playlists, shell metacharacters, or user-provided arguments.
  const url = result.value.normalizedUrl;
  if (!/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(url)) return null;
  return `yt-dlp --ignore-config --no-plugin-dirs --no-remote-components --no-playlist -- "${url}"`;
}
