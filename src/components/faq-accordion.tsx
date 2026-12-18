"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";

import { FAQ, type FaqEntry } from "@/lib/faq";
import { cn } from "@/lib/utils";

function FaqRow({ entry, index }: { entry: FaqEntry; index: number }) {
  const [open, setOpen] = React.useState(index === 0);
  const panelId = `faq-panel-${index}`;
  const buttonId = `faq-button-${index}`;

  return (
    <div className="border-b border-border last:border-b-0">
      <h3>
        <button
          id={buttonId}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
          className="focus-ring flex w-full items-start justify-between gap-4 rounded-lg py-4 text-left"
        >
          <span className="text-[0.9375rem] font-semibold leading-snug tracking-[-0.01em] text-foreground">
            {entry.question}
          </span>
          <span
            className={cn(
              "mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-transform duration-200",
              open && "rotate-45 border-primary/40 text-primary",
            )}
            aria-hidden="true"
          >
            <Plus className="size-3.5" />
          </span>
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={panelId}
            role="region"
            aria-labelledby={buttonId}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.24, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <p className="max-w-[68ch] pb-4 pr-8 text-sm leading-relaxed text-muted-foreground">
              {entry.answer}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function FaqAccordion({ limit, items = FAQ }: { limit?: number; items?: FaqEntry[] }) {
  const list = limit ? items.slice(0, limit) : items;
  return (
    <div className="surface px-5 sm:px-6">
      {list.map((entry, index) => (
        <FaqRow key={entry.question} entry={entry} index={index} />
      ))}
    </div>
  );
}
