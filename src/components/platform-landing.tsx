import type { ReactNode } from "react";
import Link from "next/link";
import { Check, Minus } from "lucide-react";

import { FaqAccordion } from "@/components/faq-accordion";
import { Hero } from "@/components/hero";
import { HowItWorks } from "@/components/how-it-works";
import { PLATFORM_LIST, type PlatformMeta } from "@/lib/platforms";

export function PlatformLanding({ platform, heading }: { platform: PlatformMeta; heading: ReactNode }) {
  const others = PLATFORM_LIST.filter((item) => item.key !== platform.key).map((item) => ({
    key: item.slug,
    label: item.name,
  }));
  const name = platform.name;

  return (
    <>
      <Hero
        platformHint={platform.key}
        eyebrow={`${name} downloader`}
        heading={heading}
        lead={`${platform.blurb} Everything runs through a pinned yt-dlp extractor, and every limitation is stated up front.`}
      />

      <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6 sm:py-16" aria-labelledby="capabilities">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
          <div>
            <h2 id="capabilities" className="type-h2 text-foreground">
              What works on {name}
            </h2>
            <p className="type-lead measure mt-3">
              Support is real, not aspirational: it reflects what the extractor can return right now.
              Platform changes can break a format list at any time, and when they do we show the
              error rather than a placeholder result.
            </p>
            <p className="mt-4 text-sm text-muted-foreground">
              Looking for a different source?{" "}
              {others.map((other, index) => (
                <span key={other.key}>
                  {index > 0 ? " · " : ""}
                  <Link
                    href={`/${other.key}`}
                    className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline"
                  >
                    {other.label} downloader
                  </Link>
                </span>
              ))}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="surface p-5">
              <h3 className="type-eyebrow text-success">Supported</h3>
              <ul className="mt-3 space-y-2.5">
                {platform.supports.map((item) => (
                  <li key={item} className="flex gap-2 text-sm leading-relaxed text-muted-foreground">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="surface p-5">
              <h3 className="type-eyebrow text-warning">Not supported</h3>
              <ul className="mt-3 space-y-2.5">
                {platform.limits.map((item) => (
                  <li key={item} className="flex gap-2 text-sm leading-relaxed text-muted-foreground">
                    <Minus className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </section>

      <section className="border-y border-border bg-card/50 py-14 sm:py-16" aria-labelledby="platform-steps">
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <h2 id="platform-steps" className="type-h2 text-foreground">
            How a {name} job runs
          </h2>
          <p className="type-lead measure mt-3">
            One pipeline for every platform: validate, extract, choose, download, verify, delete.
          </p>
          <div className="mt-9">
            <HowItWorks />
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6 sm:py-16" aria-labelledby="platform-faq">
        <h2 id="platform-faq" className="type-h2 text-foreground">
          Common questions
        </h2>
        <div className="mt-6">
          <FaqAccordion limit={4} />
        </div>
        <p className="mt-5 text-sm text-muted-foreground">
          More detail in the{" "}
          <Link href="/faq" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
            full FAQ
          </Link>
          , the{" "}
          <Link href="/how-it-works" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
            architecture notes
          </Link>{" "}
          and the{" "}
          <Link href="/copyright" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
            copyright policy
          </Link>
          .
        </p>
      </section>
    </>
  );
}
