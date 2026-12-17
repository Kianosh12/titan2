/**
 * The one per-TURN token budget for Agent Pro.
 *
 * A turn is one model round trip (one FreePi CLI turn or one provider
 * completion). The ceiling bounds what the turn may GENERATE: a turn whose
 * measured output exceeds it fails as a resource stop instead of being retried
 * into compliance. The conversation's prompt/context size is not this budget —
 * a real Agent Pro turn already carries ~20k tokens of context, and the
 * mission's context growth is a separate, measured axis (Stage 6.1).
 *
 * It is deliberately NOT the mission pool (`DEFAULT_BUDGET.max_total_tokens`,
 * shared by every turn of a run) and not a retry or tool-call count. Changing
 * the mission pool must never move this number, and vice versa.
 */
export const AGENT_PRO_TURN_TOKEN_BUDGET = 10_000;

/**
 * Tokens one turn consumed in total (input + output), for consumption
 * reporting. Returns null when the channel measured nothing — callers must
 * report "unmeasured" rather than invent a number.
 */
export function turnTokenUsage(
  usage: { input?: number | null; output?: number | null } | null | undefined,
): number | null {
  if (!usage) return null;
  const input = typeof usage.input === 'number' && Number.isFinite(usage.input) ? usage.input : null;
  const output = typeof usage.output === 'number' && Number.isFinite(usage.output) ? usage.output : null;
  if (input === null && output === null) return null;
  return (input ?? 0) + (output ?? 0);
}

/**
 * Tokens one turn generated, the quantity the per-turn budget bounds. Returns
 * null when the channel reported no output count — unmeasured is never zero.
 */
export function turnOutputTokens(
  usage: { output?: number | null } | null | undefined,
): number | null {
  if (!usage) return null;
  const output = typeof usage.output === 'number' && Number.isFinite(usage.output) ? usage.output : null;
  return output;
}

/** True only for a measured turn that went over the configured ceiling. */
export function exceedsTurnBudget(
  measured: number | null,
  budget: number = AGENT_PRO_TURN_TOKEN_BUDGET,
): boolean {
  return measured !== null && measured > budget;
}
