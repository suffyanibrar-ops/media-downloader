import { sanitizeDiagnostic } from "@/server/diagnostics";

/**
 * Next.js instrumentation hook: boots the embedded SQLite media worker with
 * the all-in-one server process. MEDIA_WORKER_DISABLED=1 turns it off for a
 * frontend-only host; the supported backend always runs UI, API and worker together.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.MEDIA_WORKER_DISABLED === "1") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  // Frontend-only hosting (Vercel and friends): the worker belongs to the
  // backend service, and serverless instances must not poll the queue.
  if (process.env.VERCEL === "1") return;
  const { IS_SPLIT_DEPLOYMENT } = await import("@/lib/api-base");
  if (IS_SPLIT_DEPLOYMENT) return;
  try {
    // Importing the worker also imports the engine, which registers its own
    // process-exit cleanup (Node runtime only).
    const { getWorker } = await import("@/server/worker");
    getWorker().start();
  } catch (error) {
    console.error("[media] failed to start local worker", sanitizeDiagnostic(error));
  }
}
