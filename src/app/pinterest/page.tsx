import { PlatformLanding } from "@/components/platform-landing";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata } from "@/lib/seo";

const meta = PLATFORM_LIST.find((platform) => platform.key === "pinterest")!;

export const metadata = pageMetadata({
  title: "Pinterest downloader — image Pins and video Pins",
  description:
    "Download image Pins and video Pins at the qualities Pinterest exposes. pin.it short links are resolved and re-validated; Pins that only link out are reported honestly.",
  path: "/pinterest",
  keywords: ["pinterest downloader", "pinterest video download", "pinterest image download"],
});

export default function PinterestPage() {
  return (
    <PlatformLanding
      platform={meta}
      heading={
        <>
          Download
          <br />
          <span className="text-primary">Pinterest</span> image Pins
          <br />
          and video Pins.
        </>
      }
    />
  );
}
