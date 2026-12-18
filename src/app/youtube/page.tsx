import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "youtube")!;

export const metadata = pageMetadata({
  title: "YouTube downloader — public videos, Shorts and audio",
  description:
    "Download public YouTube videos and Shorts at the resolutions YouTube publishes. Separate streams merged with FFmpeg, audio-only M4A/Opus, optional MP3 conversion.",
  path: "/youtube",
  keywords: ["youtube downloader", "youtube shorts download", "youtube audio download", "mp4"],
});

export default function YouTubePage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Download public
          <br />
          <span className="text-primary">YouTube</span> video, Shorts
          <br />
          and audio.
        </>
      }
    />
  );
}
