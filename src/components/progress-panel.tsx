"use client";

import { motion, useReducedMotion } from "motion/react";
import { Check } from "lucide-react";

import { formatBytes, statusLabel } from "@/lib/format";
import type { ProgressSnapshot } from "@/lib/api-client";
import { cn } from "@/lib/utils";

const STAGE_COPY: Record<string, string> = {
  queued: "Waiting for a free worker slot",
  extracting: "Reading page metadata",
  downloading: "Downloading media",
  processing: "Processing media with FFmpeg",
  ready: "Metadata ready",
  completed: "File ready",
};

export function stageCopy(stage: string | undefined, status: string, detail?: string): string {
  if (detail && stage === "downloading") return detail;
  if (stage && STAGE_COPY[stage]) return STAGE_COPY[stage];
  return STAGE_COPY[status] ?? statusLabel(status);
}

export function ProgressPanel({
  status,
  progress,
  stage,
}: {
  status: string;
  progress: ProgressSnapshot | null;
  stage: string | null;
}) {
  const reduced = useReducedMotion();
  const percent =
    progress && typeof progress.percent === "number" && !progress.indeterminate
      ? Math.max(0, Math.min(100, progress.percent))
      : null;
  const label = stageCopy(progress?.stage ?? stage ?? undefined, status, progress?.detail);
  const downloaded = formatBytes(progress?.downloadedBytes);
  const total = formatBytes(progress?.totalBytes ?? null, true);

  return (
    <div className="rounded-xl border border-border bg-muted/50 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-medium text-foreground" aria-live="polite">
          {label}
        </p>
        <p className="font-mono text-xs text-muted-foreground" aria-hidden={percent === null}>
          {percent !== null ? `${percent.toFixed(percent < 10 ? 1 : 0)}%` : "working"}
        </p>
      </div>

      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent !== null ? Math.round(percent) : undefined}
        aria-valuetext={percent !== null ? `${Math.round(percent)} percent — ${label}` : label}
        className="mt-3 h-2 overflow-hidden rounded-full bg-border"
      >
        {percent !== null ? (
          <motion.div
            className="h-full rounded-full bg-primary"
            initial={{ width: 0 }}
            animate={{ width: `${percent}%` }}
            transition={{ duration: reduced ? 0 : 0.35, ease: "easeOut" }}
          />
        ) : (
          <motion.div
            className="h-full w-1/3 rounded-full bg-primary/70"
            animate={reduced ? { x: 0 } : { x: ["-110%", "310%"] }}
            transition={reduced ? undefined : { repeat: Infinity, duration: 1.5, ease: "easeInOut" }}
          />
        )}
      </div>

      <p className="mt-2 font-mono text-[0.6875rem] text-muted-foreground">
        {downloaded ? `${downloaded}${total ? ` of ${total}` : " received"}` : "Stage-based progress — exact byte counts are not reported by this source."}
      </p>
    </div>
  );
}

export function SuccessMark({ className }: { className?: string }) {
  const reduced = useReducedMotion();
  return (
    <motion.span
      initial={reduced ? { opacity: 1 } : { scale: 0.5, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 380, damping: 18 }}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-full bg-success/12 text-success",
        className,
      )}
      aria-hidden="true"
    >
      <Check className="size-4" strokeWidth={3} />
    </motion.span>
  );
}
