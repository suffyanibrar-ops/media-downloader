import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";

import { Providers } from "@/components/providers";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { siteName, siteUrl } from "@/lib/seo";

import "./globals.css";

const jakarta = localFont({
  // Colocated with the app so the asset is unmistakably part of the source tree.
  // scripts/ensure-fonts.mjs restores it from the committed .b64 backup if needed.
  src: "./fonts/plus-jakarta-sans-latin-var.woff2",
  variable: "--font-jakarta",
  weight: "200 800",
  display: "swap",
  fallback: ["ui-sans-serif", "system-ui", "sans-serif"],
});

const geistMono = localFont({
  src: "./fonts/geist-mono-latin-var.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  display: "swap",
  fallback: ["ui-monospace", "SFMono-Regular", "monospace"],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "MediaLift — download public video, audio and images",
    template: "%s · MediaLift",
  },
  description:
    "Paste a public YouTube, Instagram, Pinterest, Facebook, LinkedIn or TikTok link and download the media that is actually available: real formats, real progress, temporary files.",
  applicationName: siteName,
  authors: [{ name: "MediaLift" }],
  robots: { index: true, follow: true },
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName,
    title: "MediaLift — download public video, audio and images",
    description:
      "A premium media extractor for public, accessible content. Real formats from yt-dlp, merged with FFmpeg, cleaned up automatically.",
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "MediaLift — download public video, audio and images",
    description: "Public media extraction with honest formats, honest progress and automatic cleanup.",
  },
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f8f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1116" },
  ],
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${jakarta.variable} ${geistMono.variable}`}>
      <body className="min-h-dvh font-sans antialiased">
        <Providers>
          <a
            href="#main"
            className="focus-ring sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:shadow-lift"
          >
            Skip to content
          </a>
          <div className="flex min-h-dvh flex-col">
            <SiteHeader />
            <main id="main" className="flex-1">
              {children}
            </main>
            <SiteFooter />
          </div>
        </Providers>
      </body>
    </html>
  );
}
