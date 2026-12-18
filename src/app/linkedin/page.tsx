import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "linkedin")!;

export const metadata = pageMetadata({
  title: "LinkedIn downloader — public posts and native video",
  description:
    "Download public LinkedIn posts and native video. Native video through the LinkedIn extractor, image and article posts through public link-preview metadata, clear errors when a post needs a session.",
  path: "/linkedin",
  keywords: ["linkedin downloader", "linkedin video download", "linkedin post download"],
});

export default function LinkedInPage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Download public
          <br />
          <span className="text-primary">LinkedIn</span> posts
          <br />
          and native video.
        </>
      }
    />
  );
}
