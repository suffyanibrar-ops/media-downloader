import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "tiktok")!;

export const metadata = pageMetadata({
  title: "TikTok downloader — public single videos",
  description:
    "Download public TikTok videos from canonical single-video permalinks when they are available to a signed-out request. Profiles, photos, LIVE and short links are not supported.",
  path: "/tiktok",
  keywords: ["tiktok downloader", "tiktok video download", "public tiktok video"],
});

export default function TikTokPage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Download public
          <br />
          <span className="text-primary">TikTok</span> videos
          <br />
          from canonical links.
        </>
      }
    />
  );
}
