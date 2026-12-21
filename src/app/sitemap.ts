import type { MetadataRoute } from "next";

import { siteUrl } from "@/lib/seo";

const ROUTES: { path: string; priority: number }[] = [
  { path: "/", priority: 1 },
  { path: "/youtube", priority: 0.9 },
  { path: "/instagram", priority: 0.9 },
  { path: "/pinterest", priority: 0.9 },
  { path: "/facebook", priority: 0.9 },
  { path: "/linkedin", priority: 0.9 },
  { path: "/tiktok", priority: 0.9 },
  { path: "/how-it-works", priority: 0.6 },
  { path: "/faq", priority: 0.6 },
  { path: "/privacy", priority: 0.3 },
  { path: "/terms", priority: 0.3 },
  { path: "/copyright", priority: 0.3 },
  { path: "/contact", priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date();
  return ROUTES.map((route) => ({
    url: new URL(route.path, siteUrl).toString(),
    lastModified,
    changeFrequency: "weekly",
    priority: route.priority,
  }));
}
