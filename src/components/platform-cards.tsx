"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ArrowUpRight, Check, Minus } from "lucide-react";

import { PLATFORM_LIST } from "@/lib/platforms";

export function PlatformCards() {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {PLATFORM_LIST.map((platform, index) => (
        <motion.li
          key={platform.key}
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-60px" }}
          transition={{ delay: index * 0.08, duration: 0.5, ease: "easeOut" }}
          className="group surface flex flex-col p-5 transition-shadow duration-200 hover:shadow-lift"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-base font-semibold tracking-[-0.01em] text-foreground">
              {platform.name}
            </h3>
            <span className="font-mono text-[0.625rem] text-muted-foreground">{platform.host}</span>
          </div>
          <p className="mt-1 text-sm font-medium text-primary">{platform.tagline}</p>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{platform.blurb}</p>

          <ul className="mt-4 grid gap-1.5 text-[0.8125rem] text-muted-foreground">
            {platform.supports.slice(0, 3).map((item) => (
              <li key={item} className="flex gap-2">
                <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
            {platform.limits.slice(0, 1).map((item) => (
              <li key={item} className="flex gap-2">
                <Minus className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          <Link
            href={platform.href}
            className="focus-ring mt-5 inline-flex w-fit items-center gap-1.5 rounded text-sm font-semibold text-primary transition-colors hover:text-primary-hover"
          >
            Open {platform.name} downloader
            <ArrowUpRight className="size-3.5 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
          </Link>
        </motion.li>
      ))}
    </ul>
  );
}
