"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { ClipboardPaste, Link2, Loader2, ShieldCheck, TriangleAlert } from "lucide-react";
import { toast } from "sonner";

import { ErrorBanner, ResultPanel, type ResultPhase } from "@/components/result-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, ApiError, networkErrorMessage, type Capabilities, type JobDto } from "@/lib/api-client";
import { IS_SPLIT_DEPLOYMENT } from "@/lib/api-base";
import { validateMediaUrl, type PlatformKey } from "@/lib/url";
import { platformMeta } from "@/lib/platforms";
import { desktopInstallerUrl, desktopYouTubeUrl } from "@/lib/youtube-local";
import { cn } from "@/lib/utils";

type Phase = "idle" | ResultPhase;

/** Explains, honestly, why downloads cannot start on this deployment. */
function EngineNotice({ caps }: { caps: Capabilities }) {
  const serverless = Boolean(caps.hosting?.serverless);
  return (
    <div
      role="status"
      data-testid="engine-notice"
      className="mb-4 flex items-start gap-3 rounded-2xl border border-warning/35 bg-warning/10 p-4"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="min-w-0 text-sm leading-relaxed">
        <p className="font-semibold text-foreground">Downloads are not available on this deployment</p>
        {IS_SPLIT_DEPLOYMENT ? (
          <>
            <p className="mt-1 text-muted-foreground">
              The connected backend reported no media engine, so jobs cannot be extracted or
              processed.
            </p>
            <p className="mt-1.5 font-mono text-[0.6875rem] text-muted-foreground">
              Operator: the backend container needs the engine — deploy the Docker image, or run{" "}
              bash scripts/bootstrap-runtime.sh on a self-hosted server.
            </p>
          </>
        ) : serverless ? (
          <>
            <p className="mt-1 text-muted-foreground">
              This site is hosted without the media engine. MediaLift needs yt-dlp, FFmpeg and a
              background worker, which serverless hosting cannot run.
            </p>
            <p className="mt-1.5 font-mono text-[0.6875rem] text-muted-foreground">
              Operator: deploy the Docker image (Fly.io, Railway, Render or a VPS), then set
              NEXT_PUBLIC_API_BASE_URL to that origin and redeploy. See the README → Production
              deployment guide.
            </p>
          </>
        ) : (
          <>
            <p className="mt-1 text-muted-foreground">
              The media engine is not installed on this server yet.
            </p>
            <p className="mt-1.5 font-mono text-[0.6875rem] text-muted-foreground">
              Operator: run bash scripts/bootstrap-runtime.sh, then restart the server.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

export function Downloader({
  platformHint,
  autoFocus = false,
}: {
  platformHint?: PlatformKey;
  autoFocus?: boolean;
}) {
  const [url, setUrl] = React.useState("");
  const [detected, setDetected] = React.useState<PlatformKey | null>(null);
  const [fieldError, setFieldError] = React.useState<string | null>(null);
  const [pasted, setPasted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>("idle");
  const [job, setJob] = React.useState<JobDto | null>(null);
  const [token, setToken] = React.useState<string | null>(null);
  const [error, setError] = React.useState<{ code: string; message: string } | null>(null);
  const [caps, setCaps] = React.useState<Capabilities | null>(null);
  const localDetailsRef = React.useRef<HTMLDetailsElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const jobRef = React.useRef<{ id: string; token: string } | null>(null);
  const operationRef = React.useRef(0);

  React.useEffect(() => {
    jobRef.current = job && token ? { id: job.id, token } : null;
  }, [job, token]);

  React.useEffect(() => {
    let active = true;
    api
      .capabilities()
      .then((result) => {
        if (active) setCaps(result);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (autoFocus) inputRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const applyUrl = React.useCallback((value: string) => {
    setUrl(value);
    const result = validateMediaUrl(value, [], { deferHostAuthorization: true });
    // A deferred generic host is not recognised or authorized until the API
    // responds; do not display a false platform badge while typing.
    setDetected(result.ok && result.value.platform !== "generic" ? result.value.platform : null);
    setFieldError(result.ok || !value.trim() ? null : result.message);
  }, []);

  const describeError = React.useCallback((caught: unknown) => {
    if (caught instanceof ApiError) return { code: caught.code, message: caught.message };
    return { code: "NETWORK_ERROR", message: networkErrorMessage() };
  }, []);

  const submitUrl = React.useCallback(
    async (raw: string, allowYouTubeServer = false) => {
      const result = validateMediaUrl(raw, [], { deferHostAuthorization: true });
      if (!result.ok) {
        setFieldError(result.message);
        inputRef.current?.focus();
        return;
      }
      if (result.value.platform === "youtube" && !allowYouTubeServer) {
        const details = localDetailsRef.current;
        if (details) {
          details.open = true;
          details.querySelector("summary")?.focus();
        }
        return;
      }
      const operation = ++operationRef.current;
      const previous = jobRef.current;
      jobRef.current = null;
      setFieldError(null);
      setError(null);
      setBusy(true);
      setPhase("extracting");
      setJob(null);
      setToken(null);

      if (previous) {
        void api.cancel(previous.id, previous.token).catch(() => undefined);
      }

      try {
        const response = await api.extract(raw);
        if (operation !== operationRef.current) {
          // The user moved on while this request was in flight; do not leave the
          // newly-created server job running or let its response replace newer state.
          void api.cancel(response.job.id, response.jobToken).catch(() => undefined);
          return;
        }
        jobRef.current = { id: response.job.id, token: response.jobToken };
        setJob(response.job);
        setToken(response.jobToken);
        setPhase("extracting");
      } catch (caught) {
        if (operation !== operationRef.current) return;
        const described = describeError(caught);
        setError(described);
        setPhase("error");
        toast.error(described.message);
      } finally {
        if (operation === operationRef.current) setBusy(false);
      }
    },
    [describeError],
  );

  // Real polling with backoff; no fabricated progress.
  // Deps are primitive on purpose: progress updates replace the `job` object and
  // must not restart the poll loop (that would defeat the backoff).
  const pollJobId = job?.id ?? null;
  React.useEffect(() => {
    if (!pollJobId || !token) return;
    if (phase !== "extracting" && phase !== "downloading") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 700;
    const jobId = pollJobId;

    const poll = async () => {
      if (cancelled) return;
      try {
        const snapshot = await api.progress(jobId, token);
        if (cancelled) return;
        delay = 900;

        if (snapshot.status === "ready") {
          const full = await api.getJob(jobId, token);
          if (cancelled) return;
          setJob(full.job);
          setPhase("ready");
          return;
        }
        if (snapshot.status === "completed") {
          const full = await api.getJob(jobId, token);
          if (cancelled) return;
          setJob(full.job);
          setPhase("completed");
          toast.success("Download finished");
          return;
        }
        if (snapshot.status === "failed") {
          const failure = snapshot.error ?? {
            code: "EXTRACTOR_FAILURE",
            message: "The extractor could not read this page.",
          };
          setError(failure);
          setPhase("error");
          setJob(null);
          setToken(null);
          return;
        }
        if (snapshot.status === "cancelled" || snapshot.status === "expired") {
          setPhase("idle");
          setJob(null);
          setToken(null);
          toast.info(snapshot.status === "expired" ? "That job expired. Paste the link again." : "Job cancelled.");
          return;
        }

        setJob((previous) =>
          previous
            ? {
                ...previous,
                status: snapshot.status,
                stage: snapshot.stage,
                progress: snapshot.progress,
                error: snapshot.error,
                file: snapshot.file,
                expiresAt: snapshot.expiresAt,
                updatedAt: snapshot.updatedAt,
              }
            : previous,
        );
        timer = setTimeout(poll, delay);
      } catch (caught) {
        if (cancelled) return;
        if (caught instanceof ApiError && (caught.status === 404 || caught.status === 410)) {
          setPhase("idle");
          setJob(null);
          setToken(null);
          toast.info("That job is no longer available. Paste the link again.");
          return;
        }
        if (
          caught instanceof ApiError &&
          caught.status >= 400 &&
          caught.status < 500 &&
          caught.status !== 408 &&
          caught.status !== 429
        ) {
          // Authorization and state errors will not fix themselves with backoff.
          const described = describeError(caught);
          setError(described);
          setPhase("error");
          setJob(null);
          setToken(null);
          toast.error(described.message);
          return;
        }
        delay = Math.min(delay * 1.6, 5000);
        timer = setTimeout(poll, delay);
      }
    };

    timer = setTimeout(poll, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pollJobId, token, phase, describeError]);

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text?.trim()) {
        toast.info("Your clipboard is empty.");
        return;
      }
      applyUrl(text.trim());
      setPasted(true);
      window.setTimeout(() => setPasted(false), 1600);
      const result = validateMediaUrl(text.trim(), [], { deferHostAuthorization: true });
      if (result.ok && result.value.platform !== "generic") {
        toast.success(`${result.value.platformLabel} link detected`);
      }
    } catch {
      toast.error("Clipboard access was blocked by the browser. Paste with Ctrl/⌘ + V instead.");
    }
  };

  const handleDownload = async (formatId: string) => {
    if (!job || !token) return;
    const operation = ++operationRef.current;
    const jobId = job.id;
    const jobToken = token;
    setError(null);
    setPhase("downloading");
    setJob((previous) =>
      previous
        ? {
            ...previous,
            status: "downloading",
            progress: {
              stage: "queued",
              percent: 0,
              indeterminate: true,
              detail: "Waiting for a download slot",
              updatedAt: new Date().toISOString(),
            },
          }
        : previous,
    );
    try {
      const response = await api.startDownload(jobId, jobToken, formatId);
      if (operation !== operationRef.current) return;
      setJob(response.job);
      setPhase("downloading");
    } catch (caught) {
      if (operation !== operationRef.current) return;
      const described = describeError(caught);
      try {
        // A lost response does not tell us whether the server accepted the
        // request. Re-read the authoritative state instead of guessing.
        const full = await api.getJob(jobId, jobToken);
        if (operation !== operationRef.current) return;
        setJob(full.job);
        if (full.job.status === "ready") {
          setPhase("ready");
          setError(described);
          toast.error(described.message);
        } else if (full.job.status === "completed") {
          setPhase("completed");
          toast.success("Download finished");
        } else if (full.job.status === "failed") {
          setError(full.job.error ?? described);
          setPhase("error");
          toast.error(full.job.error?.message ?? described.message);
        } else if (full.job.status === "cancelled" || full.job.status === "expired") {
          setPhase("idle");
          setJob(null);
          setToken(null);
          toast.info("That job is no longer active. Paste the link again.");
        } else {
          setPhase("downloading");
          toast.info("Reconnected to the download already running on the server.");
        }
      } catch {
        if (operation !== operationRef.current) return;
        // Keep polling: the next successful progress response will reconcile the
        // panel even when both the submit response and this read were lost.
        setPhase("downloading");
        setError(described);
        toast.error(`${described.message} Reconnecting to the job…`);
      }
    }
  };

  const reset = React.useCallback(
    async (options: { cancel?: boolean } = {}) => {
      operationRef.current += 1;
      const previous = jobRef.current;
      jobRef.current = null;
      if (options.cancel && previous) {
        void api.cancel(previous.id, previous.token).catch(() => undefined);
      }
      setJob(null);
      setToken(null);
      setError(null);
      setBusy(false);
      setPhase("idle");
      setFieldError(null);
    },
    [],
  );

  const handleCancel = async () => {
    if (!job || !token) return;
    const operation = ++operationRef.current;
    try {
      await api.cancel(job.id, token);
      if (operation !== operationRef.current) return;
      toast.info("Job cancelled. Its temporary files will be removed.");
      jobRef.current = null;
      await reset();
    } catch (caught) {
      if (operation !== operationRef.current) return;
      const described = describeError(caught);
      setError(described);
      toast.error(`Could not cancel the job: ${described.message}`);
      // Keep the current panel and polling alive; the job may have completed or
      // the connection may simply have failed. Never claim a false cancellation.
    }
  };

  const isYouTube = detected === "youtube";
  const desktopUrl = isYouTube ? desktopYouTubeUrl(url) : null;
  const installers = [
    { name: "Windows", href: desktopInstallerUrl(process.env.NEXT_PUBLIC_DESKTOP_WINDOWS_URL, "exe") },
    { name: "macOS (Apple silicon)", href: desktopInstallerUrl(process.env.NEXT_PUBLIC_DESKTOP_MAC_ARM64_URL, "dmg") },
    { name: "macOS (Intel)", href: desktopInstallerUrl(process.env.NEXT_PUBLIC_DESKTOP_MAC_X64_URL, "dmg") },
    { name: "Linux (Debian/Ubuntu)", href: desktopInstallerUrl(process.env.NEXT_PUBLIC_DESKTOP_LINUX_URL, "deb") },
  ].filter((installer) => installer.href !== null);
  const hint = platformHint ? platformMeta(platformHint) : undefined;
  const working = phase === "extracting" || phase === "downloading";
  const showResult = Boolean(job && token && phase !== "idle" && phase !== "error");

  return (
    <section id="downloader" aria-label="Media downloader" className="scroll-mt-24">
      {caps && !caps.engineReady ? <EngineNotice caps={caps} /> : null}
      <div className="surface overflow-hidden">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (working || busy) return;
            void submitUrl(url);
          }}
          className="p-4 sm:p-6"
          noValidate
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="media-url" className="type-eyebrow text-muted-foreground">
              {hint ? `${hint.name} link` : "Media link"}
            </label>
            <span className="font-mono text-[0.625rem] text-muted-foreground">
              public or authorized media only
            </span>
          </div>

          <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row">
            <div className="relative flex-1">
              <Link2
                className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="media-url"
                ref={inputRef}
                value={url}
                onChange={(event) => applyUrl(event.target.value)}
                placeholder={hint?.example ?? "https://www.youtube.com/watch?v=…"}
                inputMode="url"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="go"
                aria-invalid={Boolean(fieldError)}
                aria-describedby="media-url-help"
                disabled={working}
                className={cn(
                  "pl-10 pr-[5.25rem] font-mono text-[0.8125rem] sm:pr-[5.5rem]",
                  fieldError && "border-error focus-visible:border-error focus-visible:ring-error/15",
                )}
              />
              <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
                <AnimatePresence>
                  {pasted ? (
                    <motion.span
                      initial={{ opacity: 0, y: 4, scale: 0.9 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      transition={{ type: "spring", stiffness: 420, damping: 24 }}
                      className="rounded-md bg-accent px-2 py-1 font-mono text-[0.625rem] uppercase tracking-wider text-accent-foreground"
                    >
                      Pasted
                    </motion.span>
                  ) : null}
                </AnimatePresence>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void handlePaste()}
                      disabled={working}
                      className="h-9 px-2.5 text-muted-foreground hover:text-foreground"
                      aria-label="Paste link from clipboard"
                    >
                      <ClipboardPaste />
                      <span className="hidden sm:inline">Paste</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    Reads your clipboard once to fill this field. Nothing is stored or sent anywhere else.
                  </TooltipContent>
                </Tooltip>
              </div>
            </div>

            <motion.div whileHover={{ y: -1 }} whileTap={{ scale: 0.985 }} className="sm:w-auto">
              <Button
                type="submit"
                size="lg"
                disabled={working || busy || !url.trim()}
                className="h-12 w-full sm:w-auto sm:min-w-[9.5rem]"
              >
                {working ? <Loader2 className="animate-spin" /> : null}
                {phase === "extracting"
                  ? "Extracting…"
                  : phase === "downloading"
                    ? "Downloading…"
                    : isYouTube ? "Use MediaLift Desktop" : "Get formats"}
              </Button>
            </motion.div>
          </div>

          <div id="media-url-help" className="mt-2.5 min-h-6">
            <AnimatePresence mode="wait" initial={false}>
              {fieldError ? (
                <motion.p
                  key="error"
                  initial={{ opacity: 0, y: -3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  role="alert"
                  className="text-xs leading-relaxed text-error"
                >
                  {fieldError}
                </motion.p>
              ) : detected ? (
                <motion.p
                  key="detected"
                  initial={{ opacity: 0, y: -3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  className="flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <ShieldCheck className="size-3.5 text-success" aria-hidden="true" />
                  Recognised as a{" "}
                  <Badge variant="accent" className="align-middle">
                    {platformMeta(detected)?.name ?? detected}
                  </Badge>{" "}
                  link
                </motion.p>
              ) : (
                <motion.p
                  key="idle"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="text-xs text-muted-foreground"
                >
                  {hint
                    ? `Paste a ${hint.name} link — ${hint.tagline.toLowerCase()}.`
                    : "Paste a public YouTube, Instagram, Pinterest, Facebook, LinkedIn or TikTok link. Private and unsupported links are refused."}
                </motion.p>
              )}
            </AnimatePresence>
          </div>
          {isYouTube ? (
            <div className="mt-4 space-y-3 border-t border-border pt-4 text-sm">
              <details ref={localDetailsRef}>
                <summary className="cursor-pointer font-medium">YouTube: download on this computer</summary>
                {desktopUrl ? (
                  <>
                    <p className="mt-2 text-muted-foreground">
                      Open MediaLift Desktop to approve this request, choose a quality and folder,
                      and follow progress. The link is not sent to our extraction server.
                    </p>
                    <Button asChild className="mt-3" size="sm"><a href={desktopUrl}>Open MediaLift Desktop</a></Button>
                    <p className="mt-2 text-xs text-muted-foreground">
                      This website cannot detect installation or confirm a download. If the app does not open,
                      make sure it is installed, then try again.
                    </p>
                    {installers.length ? (
                      <ul className="mt-2 space-y-1">
                        {installers.map((installer) => (
                          <li key={installer.name}><a className="underline" href={installer.href!}>Install MediaLift · {installer.name}</a></li>
                        ))}
                      </ul>
                    ) : <p className="mt-2 text-xs text-muted-foreground">Public desktop installers are not available yet.</p>}
                  </>
                ) : (
                  <p className="mt-2 text-muted-foreground">For playlists, open the playlist on YouTube and paste one video link at a time.</p>
                )}
              </details>
              <Button type="button" variant="outline" disabled={working || busy} onClick={() => void submitUrl(url, true)}>
                Get formats on server
              </Button>
              <p className="text-xs text-muted-foreground">This fallback sends the URL to the MediaLift server and may encounter YouTube verification.</p>
            </div>
          ) : null}
        </form>

        <AnimatePresence>
          {error && phase === "error" ? (
            <div className="px-4 pb-4 sm:px-6 sm:pb-6">
              <ErrorBanner error={error} onRetry={isYouTube ? undefined : () => void submitUrl(url)} />
            </div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence>
          {showResult && job && token ? (
            <div className="border-t border-border px-4 pb-5 sm:px-6">
              <ResultPanel
                key={job.id}
                job={job}
                phase={phase as ResultPhase}
                token={token}
                onDownload={(formatId) => void handleDownload(formatId)}
                onCancel={() => void handleCancel()}
                onReset={() => void reset({ cancel: true })}
                onUseEntry={(entryUrl) => {
                  applyUrl(entryUrl);
                  void reset({ cancel: true }).then(() => submitUrl(entryUrl));
                }}
              />
            </div>
          ) : null}
        </AnimatePresence>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[0.6875rem] text-muted-foreground">
        {caps?.engine ? (
          <>
            <span>yt-dlp {caps.engine.engineVersion ?? "unknown"}</span>
            <span aria-hidden="true">·</span>
            <span>yt-dlp-ejs {caps.engine.ejsVersion ?? "—"}</span>
            <span aria-hidden="true">·</span>
            <span className={caps.engine.ffmpeg ? "text-success" : "text-warning"}>
              FFmpeg {caps.engine.ffmpeg ? "ready" : "unavailable"}
            </span>
            <span aria-hidden="true">·</span>
            <span>{caps.engine.jsRuntime ?? "no"} JS runtime</span>
            <span aria-hidden="true">·</span>
            <span>
              ≤{caps.engine.maxHeight}p · ≤{Math.round(caps.engine.maxDurationSeconds / 60)} min · files
              expire after {Math.round(caps.limits.jobTtlSeconds / 60)} min
            </span>
          </>
        ) : null}
      </div>
    </section>
  );
}
