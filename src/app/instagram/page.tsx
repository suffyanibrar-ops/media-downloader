import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "instagram")!;

export const metadata = pageMetadata({
  title: "Instagram downloader — public Reels, videos and carousels",
  description:
    "Save public Instagram Reels, video posts, image posts and carousels when Instagram serves them without a session. Per-item formats, honest errors when a login is required.",
  path: "/instagram",
  keywords: ["instagram downloader", "instagram reel download", "carousel download"],
});

export default function InstagramPage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Save public
          <br />
          <span className="text-primary">Instagram</span> Reels,
          <br />
          videos and carousels.
        </>
      }
    />
  );
}
