import { describe, expect, it, vi, afterEach } from "vitest";
import { createDeferredAbort } from "./deferred-abort";

afterEach(() => {
  vi.useRealTimers();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("Phase G4 — deferred abort (StrictMode-safe cleanup)", () => {
  it("aborts once when nothing re-runs the effect", async () => {
    const abort = vi.fn();
    const deferred = createDeferredAbort(abort);
    deferred.schedule();
    expect(abort).not.toHaveBeenCalled();
    await tick();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(deferred.scheduled).toBe(false);
  });

  it("keeps the request when the effect re-runs before the tick (StrictMode cycle)", async () => {
    const abort = vi.fn();
    const deferred = createDeferredAbort(abort);
    // mount effect → cleanup → mount effect, exactly what StrictMode does.
    deferred.schedule();
    expect(deferred.scheduled).toBe(true);
    deferred.cancel();
    await tick();
    expect(abort).not.toHaveBeenCalled();
  });

  it("schedules once for repeated cleanups and can cancel after a fired abort", async () => {
    const abort = vi.fn();
    const deferred = createDeferredAbort(abort);
    deferred.schedule();
    deferred.schedule();
    await tick();
    expect(abort).toHaveBeenCalledTimes(1);
    deferred.cancel();
    expect(deferred.scheduled).toBe(false);
  });
});
