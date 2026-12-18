import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "facebook")!;

export const metadata = pageMetadata({
  title: "Facebook downloader — public videos, Reels and posts",
  description:
    "Download public Facebook videos, Reels and posts at the qualities Facebook publishes. Streams merged with FFmpeg, photo posts read from public link-preview metadata, sign-in walls reported honestly.",
  path: "/facebook",
  keywords: ["facebook downloader", "facebook reel download", "facebook video download", "facebook photo download"],
});

export default function FacebookPage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Download public
          <br />
          <span className="text-primary">Facebook</span> videos,
          <br />
          Reels and posts.
        </>
      }
    />
  );
}
