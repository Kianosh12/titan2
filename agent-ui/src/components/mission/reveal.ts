/**
 * Phase G3 — display pacing for streamed text. Kept out of the component file
 * so the Markdown component stays fast-refresh clean.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** How many characters one reveal tick adds: short answers look typed, long ones still finish. */
export function revealStep(remaining: number): number {
  return Math.max(3, Math.ceil(remaining / 300));
}

/**
 * Typing pace for an answer that arrived in one piece (free chat): quick and
 * readable — the last few characters still come one at a time, but at a pace
 * that finishes a long answer in about half the time it used to.
 */
export const GENTLE_TICK_MS = 12;

export function gentleStep(remaining: number): number {
  return Math.max(1, Math.ceil(remaining / 45));
}
