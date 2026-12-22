import { expect, it } from "vitest";
import { localYouTubeCommand } from "@/lib/youtube-local";

it.each([
  ["https://youtu.be/orTONwA-PuI?si=tracking", "orTONwA-PuI"],
  ["https://www.youtube.com/watch?v=e5ExoaAJtxc&extra=%22%26whoami", "e5ExoaAJtxc"],
  ["https://www.youtube.com/shorts/MLKV4qrwCBA", "MLKV4qrwCBA"],
])("hands off only a canonical single-video URL: %s", (input, id) => {
  expect(localYouTubeCommand(input)).toBe(`yt-dlp --ignore-config --no-plugin-dirs --no-remote-components --no-playlist -- "https://www.youtube.com/watch?v=${id}"`);
});

it.each([
  "https://www.youtube.com/playlist?list=PL2aBZuCeDwlRbJhDIkKXilZRz9ur4VVAA",
  "https://youtube.com.example.org/watch?v=e5ExoaAJtxc",
  "https://www.youtube.com/watch?v=%22%26whoami",
  "https://www.instagram.com/p/DE3I3_Vyg6X/",
])("does not generate a local command for %s", (input) => {
  expect(localYouTubeCommand(input)).toBeNull();
});
