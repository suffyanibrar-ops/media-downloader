"use client";

import { motion } from "motion/react";
import { CircleSlash, FileCheck2, ShieldCheck, Timer } from "lucide-react";

import { Downloader } from "@/components/downloader";
import type { PlatformKey } from "@/lib/url";
import { cn } from "@/lib/utils";

const TRUST_POINTS = [
  {
    icon: FileCheck2,
    title: "Real formats only",
    body: "Every option comes from the extractor that read the page. No invented 4K, no fake sizes.",
  },
  {
    icon: CircleSlash,
    title: "No login, no cookies",
    body: "We never ask for passwords or reuse browser sessions. Session-gated posts fail honestly.",
  },
  {
    icon: Timer,
    title: "Temporary by design",
    body: "Files live in an isolated per-job folder and are deleted when the job expires.",
  },
];

function TrustPoints({ className }: { className?: string }) {
  return (
    <ul className={cn("grid gap-4 sm:mt-10", className)}>
      {TRUST_POINTS.map((point, index) => (
        <motion.li
          key={point.title}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.16 + index * 0.07, duration: 0.45, ease: "easeOut" }}
          className="flex gap-3"
        >
          <span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-primary">
            <point.icon className="size-4" aria-hidden="true" />
          </span>
          <span>
            <span className="block text-sm font-semibold text-foreground">{point.title}</span>
            <span className="mt-0.5 block max-w-[42ch] text-sm leading-relaxed text-muted-foreground">
              {point.body}
            </span>
          </span>
        </motion.li>
      ))}
    </ul>
  );
}

export function Hero({
  platformHint,
  eyebrow = "Public media extractor",
  heading,
  lead,
}: {
  platformHint?: PlatformKey;
  eyebrow?: string;
  heading?: React.ReactNode;
  lead?: React.ReactNode;
}) {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div aria-hidden="true" className="grid-paper pointer-events-none absolute inset-0" />
      <div className="relative mx-auto w-full max-w-6xl px-4 pb-12 pt-12 sm:px-6 sm:pb-16 sm:pt-16 lg:pt-20">
        <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-12">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: "easeOut" }}
          >
            <span className="type-eyebrow inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-muted-foreground">
              <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
              {eyebrow}
            </span>

            <h1 className="type-display mt-5 text-foreground">
              {heading ?? (
                <>
                  Keep the media
                  <br />
                  you&rsquo;re <span className="text-primary">allowed</span> to keep.
                </>
              )}
            </h1>

            <p className="type-lead measure mt-5">
              {lead ??
                "Paste a public YouTube, Instagram, Pinterest, Facebook, LinkedIn or TikTok link. MediaLift reads the formats the source actually publishes, merges streams with FFmpeg when needed, and hands you a temporary file that cleans itself up."}
            </p>

            {/* Desktop: trust points sit beside the downloader. */}
            <TrustPoints className="mt-8 hidden lg:grid" />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1, duration: 0.6, ease: "easeOut" }}
          >
            <Downloader platformHint={platformHint} />
            {/* Mobile: the input comes first, then the supporting points. */}
            <TrustPoints className="mt-8 lg:hidden" />
            <p className="mt-6 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground lg:mt-4">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
              Only public or owner-authorized media. MediaLift refuses private, members-only and
              login-gated content instead of working around it.
            </p>
          </motion.div>
        </div>
      </div>
    </section>
  );
}
