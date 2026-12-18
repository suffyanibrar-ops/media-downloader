import Link from "next/link";

import { HowItWorks } from "@/components/how-it-works";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "How it works — architecture, jobs and limits",
  description:
    "How MediaLift validates URLs, extracts real formats with yt-dlp, merges with FFmpeg, queues jobs and cleans up temporary files.",
  path: "/how-it-works",
});

const STACK = [
  ["Frontend", "Next.js App Router, React, TypeScript, Tailwind CSS, shadcn/ui, Motion"],
  ["Job API", "Next.js route handlers backed by PostgreSQL, or the FastAPI service (services/api)"],
  ["Queue", "PostgreSQL job table with FOR UPDATE SKIP LOCKED, or Redis + Celery in the Docker topology"],
  ["Engine", "yt-dlp with yt-dlp-ejs and a JavaScript runtime (Node 22+) for YouTube challenges"],
  ["Processing", "FFmpeg + ffprobe binaries — stream copy merges, optional MP3 conversion"],
  ["Storage", "Per-job temporary directories with server-generated names and automatic expiry"],
];

export default function HowItWorksPage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-14 sm:px-6 sm:py-16">
      <p className="type-eyebrow text-muted-foreground">Architecture</p>
      <h1 className="type-h2 mt-3 text-foreground">How it works</h1>
      <p className="type-lead measure mt-4">
        MediaLift is a thin front end over a queue and a pinned extraction engine. Nothing is faked:
        every stage you see corresponds to work the server actually performed.
      </p>

      <div className="mt-10">
        <HowItWorks />
      </div>

      <section className="mt-14" aria-labelledby="stack">
        <h2 id="stack" className="type-h2 text-foreground">
          What runs where
        </h2>
        <dl className="surface mt-5 divide-y divide-border">
          {STACK.map(([label, value]) => (
            <div key={label} className="flex flex-col gap-1 p-4 sm:flex-row sm:gap-6 sm:p-5">
              <dt className="w-32 shrink-0 font-mono text-[0.6875rem] uppercase tracking-[0.12em] text-muted-foreground">
                {label}
              </dt>
              <dd className="text-sm leading-relaxed text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-14" aria-labelledby="job-states">
        <h2 id="job-states" className="type-h2 text-foreground">
          Job lifecycle
        </h2>
        <p className="type-lead measure mt-3">
          A job moves through a strict set of states. Invalid transitions are rejected by the API,
          not silently accepted.
        </p>
        <ol className="mt-5 grid gap-2 font-mono text-xs text-muted-foreground sm:grid-cols-3">
          {["queued", "extracting", "ready", "downloading", "processing", "completed", "failed", "cancelled", "expired"].map(
            (state) => (
              <li key={state} className="rounded-lg border border-border bg-card px-3 py-2">
                {state}
              </li>
            ),
          )}
        </ol>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
          Progress is reported from real yt-dlp byte counters. While FFmpeg merges or converts, the
          job reports an indeterminate stage instead of a made-up percentage.
        </p>
      </section>

      <section className="mt-14" aria-labelledby="security">
        <h2 id="security" className="type-h2 text-foreground">
          Validation and safety
        </h2>
        <ul className="mt-4 space-y-2.5 text-sm leading-relaxed text-muted-foreground">
          {[
            "Only http/https links whose hostname matches a strict allowlist are accepted.",
            "IP literals, localhost, link-local, private, carrier-grade NAT and cloud-metadata ranges are rejected after DNS resolution.",
            "Redirects (including pin.it short links) are followed manually and re-validated at every hop.",
            "yt-dlp receives a fixed allowlist of options. No user-controlled options, output templates, paths or plugins.",
            "Filenames on disk are server-generated; user-visible names are sanitized separately for Content-Disposition.",
            "Per-job bearer tokens authorize status, download and delete calls; tokens are stored only as SHA-256 hashes.",
          ].map((item) => (
            <li key={item} className="flex gap-2">
              <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </section>

      <p className="mt-14 text-sm text-muted-foreground">
        Ready to try it?{" "}
        <Link href="/#downloader" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
          Open the downloader
        </Link>{" "}
        or read the{" "}
        <Link href="/faq" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
          FAQ
        </Link>
        .
      </p>
    </div>
  );
}
