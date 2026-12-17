/**
 * Agent Pro — the one per-TURN token budget.
 *
 * The configured ceiling is 10,000 tokens, enforced where the turn executes
 * (the caller fails an over-budget turn as a resource stop). It is distinct
 * from the mission pool: changing one must never move the other.
 */
import { describe, expect, it } from 'vitest';

import { AGENT_PRO_TURN_TOKEN_BUDGET, exceedsTurnBudget, turnOutputTokens, turnTokenUsage } from '../src/agent-core/turn-budget';

describe('Agent Pro per-turn token budget', () => {
  it('is 10,000 tokens — the enforced ceiling, not a display value', () => {
    expect(AGENT_PRO_TURN_TOKEN_BUDGET).toBe(10_000);
  });

  it('bounds generation: a real 20k-token context turn is inside the budget', () => {
    // Measured live: a real Agent Pro turn carries ~19–42k prompt tokens while
    // generating a few hundred. The budget must not fail that turn.
    const usage = { input: 20_500, output: 120 };
    expect(turnOutputTokens(usage)).toBe(120);
    expect(exceedsTurnBudget(turnOutputTokens(usage))).toBe(false);
    expect(turnTokenUsage(usage)).toBe(20_620); // total consumption is still reported
  });

  it('measures a turn from the provider usage report; unmeasured stays null', () => {
    expect(turnTokenUsage({ input: 8_000, output: 1_500 })).toBe(9_500);
    expect(turnTokenUsage({ input: null, output: 20 })).toBe(20);
    expect(turnTokenUsage({ input: 12_345, output: null })).toBe(12_345);
    expect(turnTokenUsage(null)).toBeNull();
    expect(turnTokenUsage({ input: null, output: null })).toBeNull();
    expect(turnTokenUsage({ input: Number.NaN, output: undefined })).toBeNull();
    expect(turnOutputTokens({ output: 12_345 })).toBe(12_345);
    expect(turnOutputTokens({ output: null })).toBeNull();
    expect(turnOutputTokens(null)).toBeNull();
  });

  it('fails only a measured turn that generated over the ceiling', () => {
    expect(exceedsTurnBudget(10_000)).toBe(false); // exactly at the ceiling is inside it
    expect(exceedsTurnBudget(10_001)).toBe(true);
    expect(exceedsTurnBudget(null)).toBe(false); // unmeasured is reported as such, never guessed over
    // A custom budget (e.g. a stricter caller) is honoured, never silently the legacy cap.
    expect(exceedsTurnBudget(8_500, 8_000)).toBe(true);
    expect(exceedsTurnBudget(8_000, 8_000)).toBe(false);
  });
});
