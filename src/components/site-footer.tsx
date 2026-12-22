import Link from "next/link";

import { LogoMark, Wordmark } from "@/components/logo";

const LEGAL_LINKS = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms of use" },
  { href: "/copyright", label: "Copyright & removal" },
  { href: "/contact", label: "Contact" },
];

const TOOL_LINKS = [
  { href: "/youtube", label: "YouTube downloader" },
  { href: "/instagram", label: "Instagram downloader" },
  { href: "/pinterest", label: "Pinterest downloader" },
  { href: "/facebook", label: "Facebook downloader" },
  { href: "/linkedin", label: "LinkedIn downloader" },
  { href: "/tiktok", label: "TikTok downloader" },
  { href: "/how-it-works", label: "How it works" },
  { href: "/faq", label: "FAQ" },
];

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-border bg-card/60">
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr]">
        <div className="max-w-sm">
          <div className="flex items-center gap-2.5">
            <span className="text-primary">
              <LogoMark />
            </span>
            <Wordmark />
          </div>
          <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
            A focused media extractor for public, accessible content. No accounts, no cookie
            harvesting, no DRM circumvention — just the media a signed-out visitor can already reach.
          </p>
          <p className="mt-4 font-mono text-[0.6875rem] leading-relaxed text-muted-foreground">
            Files are temporary. Every job expires and its directory is deleted automatically.
          </p>
        </div>

        <nav aria-label="Tools" className="flex flex-col gap-2.5">
          <h2 className="type-eyebrow text-muted-foreground">Tools</h2>
          {TOOL_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="focus-ring w-fit rounded text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <nav aria-label="Legal" className="flex flex-col gap-2.5">
          <h2 className="type-eyebrow text-muted-foreground">Trust</h2>
          {LEGAL_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="focus-ring w-fit rounded text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>

      <div className="border-t border-border">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} MediaLift. Built on yt-dlp, FFmpeg, SQLite and Next.js.</p>
          <p className="font-mono">Use only for content you own or are permitted to download.</p>
        </div>
      </div>
    </footer>
  );
}
