/**
 * Vertical order of rows on the Agent Max home screen (bots and groups).
 * New rows are prepended so anything newly created sits at the top; a row
 * that was long-pressed and moved keeps that order across reloads.
 */

const ORDER_KEY = "agentmax:bot-order";

export function loadBotOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(ORDER_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

export function saveBotOrder(keys: string[]): void {
  try {
    window.localStorage.setItem(ORDER_KEY, JSON.stringify(keys));
  } catch {
    // Storage unavailable: order stays in memory for this session only.
  }
}

export function reconcileBotOrder(stored: string[], baseKeys: string[]): string[] {
  const known = new Set(stored);
  const added = baseKeys.filter((key) => !known.has(key));
  return [...added, ...stored];
}
