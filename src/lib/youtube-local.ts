import { validateMediaUrl } from "@/lib/url";

/** Only a canonical single-video ID crosses the browser-to-native boundary. */
export function desktopYouTubeUrl(raw: string): string | null {
  const result = validateMediaUrl(raw);
  if (!result.ok || result.value.platform !== "youtube") return null;
  const id = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/.exec(result.value.normalizedUrl)?.[1];
  return id ? `medialift://download/${id}` : null;
}

/** Only enable links explicitly configured after real installer publication. */
export function desktopInstallerUrl(raw: string | undefined, extension: "exe" | "dmg" | "deb"): string | null {
  if (!raw) return null;
  const base = "https://github.com/suffyanibrar-ops/media-downloader/releases/download/";
  if (!raw.startsWith(base)) return null;
  const match = /^desktop-v\d+\.\d+\.\d+\/MediaLift[-._A-Za-z0-9]+\.(exe|dmg|deb)$/.exec(raw.slice(base.length));
  return match?.[1] === extension ? raw : null;
}
