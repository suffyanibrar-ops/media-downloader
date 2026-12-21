import Link from "next/link";
import { ArrowRight, Database, FileCheck2, Gauge } from "lucide-react";

import { FaqAccordion } from "@/components/faq-accordion";
import { Hero } from "@/components/hero";
import { HowItWorks } from "@/components/how-it-works";
import { PlatformCards } from "@/components/platform-cards";
import { PLATFORM_LIST } from "@/lib/platforms";
import { pageMetadata, siteName, siteUrl } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "MediaLift — download public video, audio and images",
  description:
    "Paste a public YouTube, Instagram, Pinterest, Facebook, LinkedIn or TikTok link and get the formats the source really publishes. Merged with FFmpeg, verified with ffprobe, deleted automatically.",
  path: "/",
});

const PILLARS = [
  {
    icon: FileCheck2,
    title: "Formats you can trust",
    body: "Resolution, codec and size come from the extractor that read the page. If a size is unknown we say so, and “converted” options are always labelled.",
  },
  {
    icon: Gauge,
    title: "Processing that is real",
    body: "Separate video and audio streams are merged with FFmpeg stream copy. Nothing is re-encoded unless you choose a converted option, and every output is verified with ffprobe.",
  },
  {
    icon: Database,
    title: "Storage with an expiry",
    body: "Each job gets an isolated directory with server-generated filenames. When the job expires or you cancel it, the files and stored metadata are removed.",
  },
];

const structuredData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: siteName,
  url: siteUrl,
  applicationCategory: "MultimediaApplication",
  operatingSystem: "Any",
  browserRequirements: "Requires JavaScript",
  description: `Download public or authorized media from ${PLATFORM_LIST.map((platform) => platform.name).join(", ")}: real formats from a pinned yt-dlp extractor, FFmpeg merging, verified output and automatic cleanup.`,
  featureList: [
    "Real format listing from the extractor",
    "FFmpeg stream-copy merging and optional MP3 conversion",
    "ffprobe-verified output files",
    "Automatic expiry and deletion of temporary files",
  ],
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

export default function HomePage() {
  return (
    <>
      <script
        type="application/ld+json"
        // Our own content, escaped to prevent script breakout.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, "\\u003c") }}
      />
      <Hero />

      <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6 sm:py-16" aria-labelledby="pillars">
        <div className="max-w-2xl">
          <p className="type-eyebrow text-muted-foreground">Why it behaves differently</p>
          <h2 id="pillars" className="type-h2 mt-3 text-foreground">
            No simulation, no invented qualities
          </h2>
          <p className="type-lead mt-3">
            Media downloaders usually guess. This one reports. If a platform blocks a public post, or
            a format disappears, you get a specific error code instead of a spinner that never ends.
          </p>
        </div>

        <ul className="mt-9 grid gap-4 md:grid-cols-3">
          {PILLARS.map((pillar) => (
            <li key={pillar.title} className="surface p-5">
              <span className="inline-flex size-9 items-center justify-center rounded-xl bg-accent text-primary">
                <pillar.icon className="size-4" aria-hidden="true" />
              </span>
              <h3 className="type-h3 mt-4 text-foreground">{pillar.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{pillar.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="border-y border-border bg-card/50 py-14 sm:py-16" aria-labelledby="platforms">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <p className="type-eyebrow text-muted-foreground">Supported sources</p>
              <h2 id="platforms" className="type-h2 mt-3 text-foreground">
                {PLATFORM_LIST.length} platforms, one honest pipeline
              </h2>
              <p className="type-lead mt-3">
                Each platform has its own adapter, so a change at one source cannot break the others.
                Posts that only expose media in public link-preview metadata are handled by a shared
                fallback, and additional hosts can be enabled by an operator through a strict allowlist.
              </p>
            </div>
            <Link
              href="/how-it-works"
              className="focus-ring inline-flex items-center gap-1.5 rounded text-sm font-semibold text-primary hover:text-primary-hover"
            >
              Architecture notes
              <ArrowRight className="size-4" />
            </Link>
          </div>
          <div className="mt-9">
            <PlatformCards />
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6 sm:py-16" aria-labelledby="how">
        <div className="max-w-2xl">
          <p className="type-eyebrow text-muted-foreground">Process</p>
          <h2 id="how" className="type-h2 mt-3 text-foreground">
            From link to file in four steps
          </h2>
        </div>
        <div className="mt-9">
          <HowItWorks />
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6" aria-labelledby="home-faq">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <p className="type-eyebrow text-muted-foreground">Questions</p>
            <h2 id="home-faq" className="type-h2 mt-3 text-foreground">
              Before you paste
            </h2>
          </div>
          <Link
            href="/faq"
            className="focus-ring inline-flex items-center gap-1.5 rounded text-sm font-semibold text-primary hover:text-primary-hover"
          >
            Read all answers
            <ArrowRight className="size-4" />
          </Link>
        </div>
        <div className="mt-7">
          <FaqAccordion limit={5} />
        </div>
      </section>
    </>
  );
}
