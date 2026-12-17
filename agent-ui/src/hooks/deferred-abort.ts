/**
 * Phase G4 — a one-tick-deferred abort.
 *
 * A React effect cleanup cannot tell a real unmount from the cleanup React runs
 * just before re-running the very same effect (StrictMode's dev-only
 * mount → cleanup → mount cycle, or a dependency change that reuses the
 * request). Aborting synchronously in the cleanup therefore cancels valid work.
 *
 * Scheduling the abort and cancelling it when the effect runs again keeps both
 * behaviours: a real unmount aborts one tick later, a re-run keeps the request.
 */
export interface DeferredAbort {
  schedule(): void;
  cancel(): void;
  readonly scheduled: boolean;
}

export function createDeferredAbort(abort: () => void, delayMs = 0): DeferredAbort {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    schedule() {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        abort();
      }, delayMs);
    },
    cancel() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    },
    get scheduled() {
      return timer !== null;
    },
  };
}
