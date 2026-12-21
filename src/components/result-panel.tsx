"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  AudioLines,
  Clock,
  Download,
  ExternalLink,
  Film,
  ImageIcon,
  Info,
  Loader2,
  RotateCcw,
  User,
  X,
} from "lucide-react";

import { ProgressPanel, SuccessMark } from "@/components/progress-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import type { FormatOption, JobDto } from "@/lib/api-client";
import { apiUrl } from "@/lib/api-base";
import { formatBytes, formatDuration, formatRemaining } from "@/lib/format";
import {
  KIND_LABELS,
  isSelectionLocked,
  resolveSelection,
  type FormatKind,
} from "@/lib/selection";
import { cn } from "@/lib/utils";

export type ResultPhase = "extracting" | "ready" | "downloading" | "completed" | "error";

const KIND_ICON = { video: Film, audio: AudioLines, image: ImageIcon } as const;

function OptionRow({
  option,
  selected,
  onSelect,
  disabled,
}: {
  option: FormatOption;
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
}) {
  const size = formatBytes(option.sizeBytes ?? null, Boolean(option.sizeIsEstimate));
  return (
    <motion.div layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        disabled={disabled}
        onClick={onSelect}
        className={cn(
          "focus-ring group relative flex w-full items-start gap-3 overflow-hidden rounded-xl border px-3.5 py-3 text-left transition-[border-color,background-color,box-shadow] duration-150",
          selected
            ? "border-primary bg-accent/60 ring-1 ring-primary/35"
            : "border-border bg-card hover:border-primary/40 hover:bg-muted/60",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        {selected ? (
          <span className="absolute inset-y-0 left-0 w-[3px] bg-primary" aria-hidden="true" />
        ) : null}
        <span
          className={cn(
            "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
            selected ? "border-primary bg-primary" : "border-input bg-card",
          )}
          aria-hidden="true"
        >
          {selected ? <span className="size-1.5 rounded-full bg-primary-foreground" /> : null}
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-foreground">{option.label}</span>
            {option.labelKind === "converted" ? (
              <Badge variant="warning">Converted</Badge>
            ) : option.requiresMerge ? (
              <Badge variant="accent">Merged</Badge>
            ) : null}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[0.6875rem] uppercase tracking-tight text-muted-foreground">
            {option.codecs ? <span>{option.codecs}</span> : null}
            {option.width && option.height ? (
              <span>
                {option.width}×{option.height}
              </span>
            ) : null}
            {option.fps ? <span>{Math.round(option.fps)} fps</span> : null}
            <span>{size ? `${size}${option.sizeIsEstimate ? " est." : ""}` : "size unknown"}</span>
          </span>
          {option.note ? (
            <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">{option.note}</span>
          ) : null}
        </span>

      </button>
    </motion.div>
  );
}

export function ResultPanel({
  job,
  phase,
  token,
  onDownload,
  onCancel,
  onReset,
  onUseEntry,
}: {
  job: JobDto;
  phase: ResultPhase;
  token: string;
  onDownload: (formatId: string) => void;
  onCancel: () => void;
  onReset: () => void;
  onUseEntry: (url: string) => void;
}) {
  const media = job.media;
  const [activeItem, setActiveItem] = React.useState(0);
  const [selectedId, setSelectedId] = React.useState<string | null>(job.selectedFormat?.id ?? null);
  const [kindChoice, setKindChoice] = React.useState<FormatKind>(job.selectedFormat?.kind ?? "video");
  const [now, setNow] = React.useState(() => Date.now());
  const tabRefs = React.useRef<Partial<Record<FormatKind, HTMLButtonElement | null>>>({});
  const galleryTabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const galleryItem =
    media?.kind === "gallery" ? (media.items[activeItem] ?? media.items[0] ?? null) : null;

  const formats = React.useMemo<FormatOption[]>(() => {
    if (!media) return [];
    if (galleryItem) return galleryItem.formats ?? [];
    return media.formats ?? [];
  }, [media, galleryItem]);

  // Derived during render (no state syncing): see lib/selection.ts
  const { kinds, activeKind, visible: visibleFormats, selectedId: effectiveSelectedId, selected } =
    resolveSelection(formats, kindChoice, selectedId);

  const busy = phase === "downloading";
  const completed = phase === "completed";
  const extracting = phase === "extracting";
  const selectionLocked = isSelectionLocked(phase, job.status);
  const progressFormat =
    (job.status === "downloading" || job.status === "processing" ? job.selectedFormat : null) ??
    selected;

  const moveKind = (delta: number) => {
    if (selectionLocked || kinds.length < 2) return;
    const index = kinds.indexOf(activeKind);
    const next = kinds[(index + delta + kinds.length) % kinds.length];
    setKindChoice(next);
    tabRefs.current[next]?.focus();
  };
  const moveGallery = (next: number) => {
    const count = media?.items.length ?? 0;
    if (selectionLocked || count < 2) return;
    const index = (next + count) % count;
    setActiveItem(index);
    galleryTabRefs.current[index]?.focus();
  };
  const file = job.file;
  const remaining = formatRemaining(job.expiresAt, now);
  const duration = formatDuration(media?.durationSeconds ?? null);
  const downloadHref = job.file
    ? apiUrl(`/api/v1/jobs/${job.id}/file?token=${encodeURIComponent(token)}`)
    : null;

  if (extracting) {
    return (
      <div className="mt-6" aria-live="polite" aria-busy="true">
        <div className="flex flex-col gap-4 sm:flex-row">
          <Skeleton className="aspect-video w-full rounded-xl sm:w-56" />
          <div className="flex-1 space-y-2.5 py-1">
            <Skeleton className="h-5 w-20 rounded-full" />
            <Skeleton className="h-5 w-4/5" />
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3 rounded-xl border border-border bg-muted/40 px-4 py-3">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">Extracting metadata from {job.platform}…</p>
        </div>
        <p className="mt-2 font-mono text-[0.6875rem] text-muted-foreground">
          Reading the page with the pinned yt-dlp extractor. No account, no cookies.
        </p>
      </div>
    );
  }

  return (
    <motion.section
      initial={{ opacity: 0, y: 14, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      aria-live="polite"
      aria-label="Extracted media"
      className="mt-6 overflow-hidden rounded-2xl border border-border bg-card"
    >
      <div className="flex flex-col gap-5 p-4 sm:flex-row sm:p-5">
        {media?.thumbnailUrl ? (
          <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-xl border border-border bg-muted sm:w-52">
            {/* Platform CDN thumbnails are remote https URLs validated server-side. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={media.thumbnailUrl}
              alt=""
              referrerPolicy="no-referrer"
              loading="lazy"
              className="size-full object-cover"
            />
          </div>
        ) : (
          <div className="flex aspect-video w-full shrink-0 items-center justify-center rounded-xl border border-border bg-muted sm:w-52">
            <Film className="size-7 text-muted-foreground" aria-hidden="true" />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent">{media?.platformLabel ?? job.platform}</Badge>
            {media?.isPlaylist ? <Badge variant="mono">Playlist</Badge> : null}
            {media?.kind === "gallery" ? (
              <Badge variant="mono">
                {media.itemCount} {media.itemCount === 1 ? "item" : "items"}
              </Badge>
            ) : null}
            {media?.kind === "image" ? <Badge variant="mono">Image post</Badge> : null}
          </div>

          <h3 className="mt-2 line-clamp-3 text-pretty text-[1.0625rem] font-semibold leading-snug tracking-[-0.01em] text-foreground">
            {media?.title ?? "Extracted media"}
          </h3>

          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[0.6875rem] text-muted-foreground">
            {media?.creator ? (
              <span className="inline-flex items-center gap-1.5">
                <User className="size-3.5" aria-hidden="true" />
                {media.creator}
              </span>
            ) : null}
            {duration ? (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" aria-hidden="true" />
                {duration}
              </span>
            ) : null}
            {media?.extractor ? <span>{media.extractor}</span> : null}
          </div>

          {media?.description ? (
            <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {media.description}
            </p>
          ) : null}
        </div>
      </div>

      {/* Playlist: bounded entry list, each entry re-openable as a single item */}
      {media?.isPlaylist ? (
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <h4 className="type-eyebrow text-muted-foreground">Playlist entries</h4>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Playlists are listed, not bundled: pick a video and extract it on its own. This keeps
            jobs small and lets you choose its formats.
          </p>
          {media.unavailableItemCount ? (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {media.unavailableItemCount} more {media.unavailableItemCount === 1 ? "entry is" : "entries are"} outside this bounded result.
            </p>
          ) : null}
          <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl border border-border">
            {media.items.map((item) => (
              <li key={item.index} className="flex items-center gap-3 bg-card px-3 py-2.5">
                <span className="font-mono text-[0.6875rem] text-muted-foreground">
                  {String(item.index + 1).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{item.title}</span>
                {item.durationSeconds ? (
                  <span className="font-mono text-[0.6875rem] text-muted-foreground">
                    {formatDuration(item.durationSeconds)}
                  </span>
                ) : null}
                {item.entryUrl ? (
                  <Button variant="ghost" size="sm" onClick={() => onUseEntry(item.entryUrl as string)}>
                    Open
                    <ExternalLink />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Gallery (Instagram carousel, multi-image Pin) */}
      {galleryItem && media ? (
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <h4 className="type-eyebrow text-muted-foreground">Media in this post</h4>
          {media.unavailableItemCount ? (
            <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {media.unavailableItemCount} {media.unavailableItemCount === 1 ? "item was" : "items were"} unavailable or outside the extraction limit; only returned media is shown.
            </p>
          ) : null}
          <div
            role="tablist"
            aria-label="Media items"
            className="mt-3 flex flex-wrap gap-2"
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                event.preventDefault();
                moveGallery(activeItem + 1);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                event.preventDefault();
                moveGallery(activeItem - 1);
              } else if (event.key === "Home") {
                event.preventDefault();
                moveGallery(0);
              } else if (event.key === "End") {
                event.preventDefault();
                moveGallery((media.items.length || 1) - 1);
              }
            }}
          >
            {media.items.map((item, index) => (
              <button
                key={item.index}
                ref={(node) => {
                  galleryTabRefs.current[index] = node;
                }}
                id={`gallery-tab-${item.index}`}
                type="button"
                role="tab"
                aria-selected={index === activeItem}
                aria-controls="gallery-item-panel"
                tabIndex={index === activeItem ? 0 : -1}
                disabled={selectionLocked}
                onClick={() => setActiveItem(index)}
                className={cn(
                  "focus-ring rounded-xl border px-3 py-2 text-left text-xs transition-colors",
                  index === activeItem
                    ? "border-primary bg-accent/60 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:border-primary/40",
                )}
              >
                <span className="font-mono">{String(item.index + 1).padStart(2, "0")}</span>{" "}
                {KIND_LABELS[item.kind]}
                <span className="block font-mono text-[0.625rem] text-muted-foreground">
                  {item.durationSeconds ? formatDuration(item.durationSeconds) : `${item.formats.length} formats`}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Format selector */}
      {formats.length > 0 ? (
        <div
          id={galleryItem ? "gallery-item-panel" : undefined}
          role={galleryItem ? "tabpanel" : undefined}
          aria-labelledby={galleryItem ? `gallery-tab-${media?.items[activeItem]?.index ?? activeItem}` : undefined}
          className="border-t border-border px-4 py-4 sm:px-5"
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h4 className="type-eyebrow text-muted-foreground">Available formats</h4>
              <p className="mt-1 text-xs text-muted-foreground">
                Only formats this extractor actually returned. Source streams are never re-encoded
                unless an option is labelled “Converted”.
              </p>
            </div>
            <Button asChild variant="ghost" size="sm">
              <a href={media?.webpageUrl ?? job.sourceUrl} target="_blank" rel="noreferrer noopener">
                Source page
                <ExternalLink />
              </a>
            </Button>
          </div>

          {kinds.length > 1 ? (
            <div
              role="tablist"
              aria-label="Format type"
              className="mt-4 inline-flex h-10 items-center gap-1 rounded-xl border border-border bg-muted p-1"
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                  event.preventDefault();
                  moveKind(1);
                } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                  event.preventDefault();
                  moveKind(-1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  setKindChoice(kinds[0]);
                  tabRefs.current[kinds[0]]?.focus();
                } else if (event.key === "End") {
                  event.preventDefault();
                  const last = kinds[kinds.length - 1];
                  setKindChoice(last);
                  tabRefs.current[last]?.focus();
                }
              }}
            >
              {kinds.map((kind) => {
                const Icon = KIND_ICON[kind];
                const isActive = kind === activeKind;
                return (
                  <button
                    key={kind}
                    ref={(node) => {
                      tabRefs.current[kind] = node;
                    }}
                    type="button"
                    role="tab"
                    id={`format-tab-${kind}`}
                    aria-selected={isActive}
                    aria-controls="format-panel"
                    tabIndex={isActive ? 0 : -1}
                    disabled={selectionLocked}
                    onClick={() => setKindChoice(kind)}
                    className={cn(
                      "focus-ring inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.8125rem] font-medium transition-colors duration-150",
                      isActive
                        ? "bg-card text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    {KIND_LABELS[kind]}
                  </button>
                );
              })}
            </div>
          ) : null}

          <div
            id="format-panel"
            role={kinds.length > 1 ? "tabpanel" : "radiogroup"}
            aria-label={kinds.length > 1 ? undefined : "Format"}
            aria-labelledby={kinds.length > 1 ? `format-tab-${activeKind}` : undefined}
            className="mt-3 grid gap-2"
          >
            <AnimatePresence initial={false} mode="popLayout">
              {visibleFormats.map((option) => (
                <OptionRow
                  key={option.id}
                  option={option}
                  selected={option.id === effectiveSelectedId}
                  onSelect={() => setSelectedId(option.id)}
                  disabled={selectionLocked}
                />
              ))}
            </AnimatePresence>
          </div>
        </div>
      ) : !media?.isPlaylist ? (
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <p className="text-sm text-muted-foreground">
            The extractor did not return downloadable formats for this link.
          </p>
        </div>
      ) : null}

      {/* Progress / completion / failure */}
      <div className="border-t border-border bg-muted/30 px-4 py-4 sm:px-5">
        <AnimatePresence mode="wait">
          {busy || job.status === "downloading" || job.status === "processing" ? (
            <motion.div key="progress" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <ProgressPanel status={job.status} progress={job.progress} stage={job.stage} />
              <div className="mt-3 flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={onCancel}>
                  <X />
                  Cancel job
                </Button>
                <p className="font-mono text-[0.6875rem] text-muted-foreground">
                  {progressFormat?.label ?? "Selected format"} · temporary file, deleted on expiry
                </p>
              </div>
            </motion.div>
          ) : completed && file ? (
            <motion.div
              key="completed"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-3">
                <SuccessMark />
                <div>
                  <p className="text-sm font-semibold text-foreground">Your file is ready</p>
                  <p className="mt-0.5 font-mono text-[0.6875rem] text-muted-foreground">
                    {file.name}
                    {file.sizeBytes ? ` · ${formatBytes(file.sizeBytes)}` : ""}
                    {remaining ? ` · expires in ${remaining}` : ""}
                  </p>
                  {file.info && typeof file.info === "object" ? (
                    <p className="mt-1 font-mono text-[0.6875rem] text-muted-foreground">
                      {file.info.verified === true
                        ? "Verified with ffprobe"
                        : file.info.verified === false
                          ? "Unverified output"
                          : "Verification status unavailable"}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Dialog>
                  <DialogTrigger asChild>
                    <Button variant="ghost" size="sm">
                      <Info />
                      File details
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Produced file</DialogTitle>
                      <DialogDescription>
                        {file.info?.verified === true
                          ? "Measured by ffprobe on the file that was actually written to temporary storage."
                          : "The engine did not confirm ffprobe verification for this file."}
                      </DialogDescription>
                    </DialogHeader>
                    <dl className="grid gap-2 font-mono text-xs">
                      {Object.entries(file.info ?? {}).map(([key, value]) => (
                        <div key={key} className="flex justify-between gap-4 border-b border-border pb-1.5">
                          <dt className="text-muted-foreground">{key}</dt>
                          <dd className="text-right text-foreground">
                            {value === null || value === undefined ? "—" : String(value)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </DialogContent>
                </Dialog>

                {downloadHref ? (
                  <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.985 }}>
                    <Button asChild size="lg">
                      <a href={downloadHref}>
                        <Download />
                        Save file
                      </a>
                    </Button>
                  </motion.div>
                ) : null}
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="actions"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
                {job.platform === "youtube" && selected?.requiresMerge
                  ? "YouTube serves this quality as separate video and audio streams. FFmpeg merges them with stream copy — no re-encoding."
                  : selected?.requiresTranscode
                    ? "This option is re-encoded with FFmpeg because the source does not publish that container."
                    : "The file keeps the container and codecs the source published."}
              </p>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={onReset}>
                  <RotateCcw />
                  New link
                </Button>
                <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.985 }}>
                  <Button
                    size="lg"
                    disabled={!selected || selectionLocked}
                    onClick={() => selected && onDownload(selected.id)}
                    className="w-full sm:w-auto"
                  >
                    <Download />
                    Download {selected ? `· ${selected.label.split("·")[0].trim()}` : "selected format"}
                  </Button>
                </motion.div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.section>
  );
}

export function ErrorBanner({
  error,
  onRetry,
}: {
  error: { code: string; message: string };
  onRetry?: () => void;
}) {
  return (
    <motion.div
      role="alert"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      className="mt-4 flex items-start gap-3 rounded-xl border border-error/30 bg-error/8 p-4"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-error" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-foreground">We could not process that link</p>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{error.message}</p>
        <p className="mt-1.5 font-mono text-[0.625rem] uppercase tracking-[0.12em] text-muted-foreground">
          {error.code}
        </p>
      </div>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </motion.div>
  );
}
