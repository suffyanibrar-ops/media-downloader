/**
 * Next.js instrumentation hook: boots the local media worker with the server
 * process. In the FastAPI/Celery deployment topology the worker runs as its own
 * container (see docker-compose.yml) and MEDIA_WORKER_DISABLED=1 turns this off.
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
    console.error("[media] failed to start local worker", error);
  }
}
