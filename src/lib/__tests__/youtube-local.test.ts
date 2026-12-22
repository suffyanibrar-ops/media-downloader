import { expect, it } from "vitest";
import { desktopInstallerUrl, desktopYouTubeUrl } from "@/lib/youtube-local";

it.each([
  ["https://youtu.be/orTONwA-PuI?si=tracking", "orTONwA-PuI"],
  ["https://www.youtube.com/watch?v=e5ExoaAJtxc&extra=%22%26whoami", "e5ExoaAJtxc"],
  ["https://www.youtube.com/shorts/MLKV4qrwCBA", "MLKV4qrwCBA"],
])("hands off only a canonical single-video ID: %s", (input, id) => {
  expect(desktopYouTubeUrl(input)).toBe(`medialift://download/${id}`);
});

it.each([
  "https://www.youtube.com/playlist?list=PL2aBZuCeDwlRbJhDIkKXilZRz9ur4VVAA",
  "https://youtube.com.example.org/watch?v=e5ExoaAJtxc",
  "https://www.youtube.com/watch?v=%22%26whoami",
  "https://www.instagram.com/p/DE3I3_Vyg6X/",
])("does not generate a desktop link for %s", (input) => {
  expect(desktopYouTubeUrl(input)).toBeNull();
});


it("only enables explicitly configured release installers from this repository", () => {
  const release = "https://github.com/suffyanibrar-ops/media-downloader/releases/download/desktop-v0.1.0/MediaLift-Setup.exe";
  expect(desktopInstallerUrl(release, "exe")).toBe(release);
  expect(desktopInstallerUrl(release, "dmg")).toBeNull();
  expect(desktopInstallerUrl(release.replace("desktop-v0.1.0", "latest"), "exe")).toBeNull();
  expect(desktopInstallerUrl(undefined, "exe")).toBeNull();
});
