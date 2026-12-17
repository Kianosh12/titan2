import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.js';
import type {
  HardConstraints,
  ModelAvailability,
  ModelCapabilityProfile,
  TaskPreferences,
} from '../src/intelligence/contracts.js';
import type { ModelEvaluationRecord } from '../src/intelligence/evidence.js';
import type { SuitabilityPolicy } from '../src/intelligence/policy.js';
import { selectModel } from '../src/intelligence/selection.js';
import {
  M25_NOW,
  OBSERVED,
  OLD_OBSERVED,
  buildModel,
  policyWith,
  requirementsFor,
} from './m2.5-fixtures.js';

const HARD = {
  capabilities: [
    { capability: 'reasoning' as const, minimum: 0.7, minimum_confidence: 0.7 },
    { capability: 'coding' as const, minimum: 0.6, minimum_confidence: 0.7 },
  ],
  max_cost_per_mtok_usd: 8,
  min_context_tokens: 64000,
};

function models(specs: Parameters<typeof buildModel>[0][]): {
  profiles: ModelCapabilityProfile[];
  evaluations: ModelEvaluationRecord[];
} {
  const built = specs.map((spec) => buildModel(spec));
  return {
    profiles: built.map((entry) => entry.profile),
    evaluations: built.flatMap((entry) => entry.records),
  };
}

function select(
  input: {
    profiles: ModelCapabilityProfile[];
    evaluations: ModelEvaluationRecord[];
    hard?: Partial<HardConstraints>;
    policy?: SuitabilityPolicy;
    availability?: Record<string, ModelAvailability>;
    preferences?: TaskPreferences;
  },
) {
  return selectModel({
    requirements: requirementsFor(input.hard ?? HARD, {
      ...(input.preferences === undefined ? {} : { preferences: input.preferences }),
    }),
    profiles: input.profiles,
    evaluations: input.evaluations,
    policy: input.policy ?? policyWith(),
    ...(input.availability === undefined ? {} : { availability: input.availability }),
    now: M25_NOW,
  });
}

describe('Scenario A — model selection with explanations', () => {
  const { profiles, evaluations } = models([
    {
      id: 'mdl_alpha',
      capabilities: {
        reasoning: { value: 0.85, confidence: 0.92 },
        coding: { value: 0.8, confidence: 0.9 },
      },
      context_tokens: { value: 128000, confidence: 0.95 },
      cost_usd: { value: 3, confidence: 0.9 },
      latency_ms: { value: 1500, confidence: 0.85 },
    },
    {
      id: 'mdl_beta',
      capabilities: {
        reasoning: { value: 0.95, kind: 'declared', confidence: 0.9 },
        coding: { value: 0.9, kind: 'declared', confidence: 0.9 },
      },
      context_tokens: { value: 200000, confidence: 0.9 },
      cost_usd: { value: 2, confidence: 0.9 },
    },
    {
      id: 'mdl_gamma',
      capabilities: {
        reasoning: { value: 0.5, confidence: 0.95 },
        coding: { value: 1, confidence: 0.99 },
      },
      context_tokens: { value: 128000, confidence: 0.95 },
      cost_usd: { value: 1, confidence: 0.9 },
    },
    {
      id: 'mdl_delta',
      capabilities: {
        reasoning: { value: 0.8, confidence: 0.9 },
        coding: { value: 0.75, confidence: 0.9 },
      },
      context_tokens: { value: 128000, confidence: 0.9 },
      cost_usd: { value: 12, confidence: 0.9 },
    },
    {
      id: 'mdl_epsilon',
      capabilities: {
        reasoning: { value: 0.8, confidence: 0.9 },
        coding: { value: 0.75, confidence: 0.9 },
      },
      context_tokens: { value: 32000, confidence: 0.9 },
      cost_usd: { value: 3, confidence: 0.9 },
    },
  ]);

  it('selects the eligible model and excludes the rest with reasons', () => {
    const result = select({ profiles, evaluations });
    expect(result.status).toBe('selected');
    expect(result.selected?.model_id).toBe('mdl_alpha');
    expect(result.ranked).toHaveLength(1);
    expect(result.claims_real_world_superiority).toBe(false);
    expect(result.deterministic).toBe(true);
    expect(result.evidence_basis).toBe('synthetic');

    const codes = new Map(result.exclusions.map((exclusion) => [exclusion.model_id, exclusion.code]));
    expect(codes.get('mdl_beta')).toBe('insufficient_evidence');
    expect(codes.get('mdl_gamma')).toBe('hard_constraint_violation');
    expect(codes.get('mdl_delta')).toBe('hard_constraint_violation');
    expect(codes.get('mdl_epsilon')).toBe('hard_constraint_violation');

    const reasoningComponent = result.score?.components.find((component) => component.key === 'capability:reasoning');
    expect(reasoningComponent?.evidence).toBe('measured');
    expect(reasoningComponent?.confidence).toBeGreaterThan(0.7);
    expect(reasoningComponent?.explanation).toMatch(/reasoning/);
    expect(result.score?.uncertainty).toBeGreaterThan(0);
    expect(result.score?.uncertainty).toBeLessThan(1);
  });

  it('does not let a high aggregate score override a failed hard constraint', () => {
    const result = select({ profiles, evaluations });
    const gamma = result.exclusions.find((exclusion) => exclusion.model_id === 'mdl_gamma');
    expect(gamma?.failures[0]?.constraint).toBe('capability:reasoning');
    expect(gamma?.detail).toMatch(/below the required 0.7/);
    expect(result.selected?.model_id).not.toBe('mdl_gamma');
  });

  it('ranks deterministically regardless of input order', () => {
    const forward = select({ profiles, evaluations });
    const backward = select({ profiles: [...profiles].reverse(), evaluations: [...evaluations].reverse() });
    expect(backward.selected?.model_id).toBe(forward.selected?.model_id);
    expect(backward.ranked.map((entry) => entry.model_id)).toEqual(forward.ranked.map((entry) => entry.model_id));
  });

  it('breaks an exact tie by the documented key order, deterministically', () => {
    const tied = models([
      { id: 'mdl_tie_b', capabilities: { reasoning: { value: 0.8 }, coding: { value: 0.8 } }, context_tokens: { value: 100000 }, cost_usd: { value: 4 } },
      { id: 'mdl_tie_a', capabilities: { reasoning: { value: 0.8 }, coding: { value: 0.8 } }, context_tokens: { value: 100000 }, cost_usd: { value: 4 } },
    ]);
    const result = select({
      ...tied,
      hard: {
        capabilities: [
          { capability: 'reasoning' as const, minimum: 0.5, minimum_confidence: 0.5 },
          { capability: 'coding' as const, minimum: 0.5, minimum_confidence: 0.5 },
        ],
      },
    });
    expect(result.status).toBe('selected');
    expect(result.selected?.model_id).toBe('mdl_tie_a');
    expect(result.tie_break_applied?.keys).toEqual(['model_id']);
    expect(result.tie_break_applied?.models).toEqual(['mdl_tie_a', 'mdl_tie_b']);
  });
});

describe('Scenario B — no eligible model', () => {
  it('returns an explicit no-eligible result and never falls back', () => {
    const { profiles, evaluations } = models([
      { id: 'mdl_declared', capabilities: { reasoning: { value: 0.99, kind: 'declared' }, coding: { value: 0.99, kind: 'declared' } }, context_tokens: { value: 200000 }, cost_usd: { value: 1 } },
      { id: 'mdl_weak', capabilities: { reasoning: { value: 0.2 }, coding: { value: 0.3 } }, context_tokens: { value: 200000 }, cost_usd: { value: 1 } },
      { id: 'mdl_expensive', capabilities: { reasoning: { value: 0.9 }, coding: { value: 0.9 } }, context_tokens: { value: 200000 }, cost_usd: { value: 40 } },
    ]);
    const result = select({
      profiles,
      evaluations,
      availability: { mdl_expensive: 'unavailable' },
    });
    expect(result.status).toBe('no_eligible_model');
    expect(result.selected).toBeNull();
    expect(result.score).toBeNull();
    expect(result.tie_break_applied).toBeNull();
    expect(result.exclusions).toHaveLength(3);
    expect(result.exclusions.map((exclusion) => exclusion.code)).toEqual(
      expect.arrayContaining(['insufficient_evidence', 'hard_constraint_violation', 'model_unavailable']),
    );
  });
});

describe('adversarial selection cases', () => {
  it('treats a missing capability as unknown, not as support', () => {
    const { profiles, evaluations } = models([
      { id: 'mdl_partial', capabilities: { coding: { value: 0.9 } }, context_tokens: { value: 100000 }, cost_usd: { value: 2 } },
    ]);
    const result = select({ profiles, evaluations });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('unknown_capability');
    expect(result.exclusions[0]?.detail).toMatch(/no measurement for reasoning/i);
  });

  it('rejects expired evaluation evidence', () => {
    const { profiles, evaluations } = models([
      {
        id: 'mdl_stale',
        capabilities: {
          reasoning: { value: 0.95, observed_at: OLD_OBSERVED },
          coding: { value: 0.9, observed_at: OLD_OBSERVED },
        },
        context_tokens: { value: 100000, observed_at: OLD_OBSERVED },
        cost_usd: { value: 2, observed_at: OLD_OBSERVED },
      },
    ]);
    const result = select({ profiles, evaluations });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('evidence_expired');
    expect(result.exclusions[0]?.detail).toMatch(/expired/);
  });

  it('rejects low-confidence evidence instead of scoring it', () => {
    const { profiles, evaluations } = models([
      {
        id: 'mdl_noisy',
        capabilities: {
          reasoning: { value: 0.9, confidence: 0.2 },
          coding: { value: 0.9, confidence: 0.2 },
        },
        context_tokens: { value: 100000, confidence: 0.2 },
        cost_usd: { value: 2, confidence: 0.2 },
      },
    ]);
    const result = select({ profiles, evaluations });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('insufficient_evidence');
    expect(result.exclusions[0]?.detail).toMatch(/confidence 0.2 below 0.5/);
  });

  it('flags conflicting evaluation records instead of averaging them', () => {
    const built = buildModel({ id: 'mdl_split', capabilities: { reasoning: { value: 0.85 } } });
    const baseRecord = built.records[0]!;
    const measurement = built.profile.capabilities.reasoning!;
    const conflicting: ModelEvaluationRecord[] = [
      { ...baseRecord, evaluation_id: 'eva_mdl_split_r1', outcome: { ...baseRecord.outcome, value: 0.9 } },
      { ...baseRecord, evaluation_id: 'eva_mdl_split_r2', outcome: { ...baseRecord.outcome, value: 0.2 } },
    ];
    built.profile.capabilities.reasoning = {
      ...measurement,
      provenance: { ...measurement.provenance, evidence_ids: ['eva_mdl_split_r1', 'eva_mdl_split_r2'] },
    };
    const result = selectModel({
      requirements: requirementsFor({ capabilities: [{ capability: 'reasoning', minimum: 0.6, minimum_confidence: 0.5 }] }),
      profiles: [built.profile],
      evaluations: conflicting,
      policy: policyWith(),
      now: M25_NOW,
    });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('evidence_conflict');
    expect(result.exclusions[0]?.detail).toMatch(/conflicting evaluation records/);
  });

  it('degrades a measured profile whose cited record is missing', () => {
    const { profiles, evaluations } = models([
      {
        id: 'mdl_unbacked',
        capabilities: {
          reasoning: { value: 0.9, evidence_ids: ['eva_missing_record'], omit_record: true },
          coding: { value: 0.9 },
        },
        context_tokens: { value: 100000 },
        cost_usd: { value: 2 },
      },
    ]);
    const result = select({ profiles, evaluations });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('insufficient_evidence');
    expect(result.exclusions[0]?.detail).toMatch(/cited evaluation id has no record/);
  });

  it('excludes an eligible model whose uncertainty exceeds the task ceiling', () => {
    const { profiles, evaluations } = models([
      {
        id: 'mdl_hazy',
        capabilities: {
          reasoning: { value: 0.8 },
          coding: { value: 0.9, kind: 'declared', confidence: 0.4 },
        },
        context_tokens: { value: 100000 },
        cost_usd: { value: 2 },
      },
    ]);
    const result = select({
      profiles,
      evaluations,
      hard: {
        capabilities: [{ capability: 'reasoning' as const, minimum: 0.6, minimum_confidence: 0.6 }],
        max_uncertainty: 0.1,
      },
      preferences: { preferred_capabilities: ['coding'] },
    });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('uncertainty_exceeded');
  });

  it('excludes a candidate below the policy minimum score', () => {
    const { profiles, evaluations } = models([
      {
        id: 'mdl_meh',
        capabilities: {
          reasoning: { value: 0.6, confidence: 0.6 },
          coding: { value: 0.6, confidence: 0.6 },
        },
        context_tokens: { value: 100000 },
        cost_usd: { value: 7 },
      },
    ]);
    const result = select({
      profiles,
      evaluations,
      hard: { capabilities: [{ capability: 'reasoning' as const, minimum: 0.5, minimum_confidence: 0.5 }] },
      policy: policyWith({ minimum_score: 0.99 }),
    });
    expect(result.status).toBe('no_eligible_model');
    expect(result.exclusions[0]?.code).toBe('below_minimum_score');
  });

  it('refuses to rank when the requirements themselves are invalid', () => {
    const { profiles, evaluations } = models([{ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } }]);
    expect(() =>
      selectModel({
        requirements: requirementsFor({ capabilities: [{ capability: 'reasoning', minimum: 2, minimum_confidence: 0.5 }] }),
        profiles,
        evaluations,
        policy: policyWith(),
        now: M25_NOW,
      }),
    ).toThrow(ValidationError);
  });

  it('refuses a policy whose measured evidence weight is not full credit', () => {
    const { profiles, evaluations } = models([{ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } }]);
    expect(() =>
      selectModel({
        requirements: requirementsFor(),
        profiles,
        evaluations,
        policy: policyWith({ evidence_kind_weight: { measured: 0.9, inferred: 0.5, declared: 0.25, unknown: 0 } }),
        now: M25_NOW,
      }),
    ).toThrow(ValidationError);
  });

  it('is deterministic across repeated evaluation and shuffles', () => {
    const { profiles, evaluations } = models([
      { id: 'mdl_one', capabilities: { reasoning: { value: 0.8 }, coding: { value: 0.7 } }, context_tokens: { value: 90000 }, cost_usd: { value: 3 } },
      { id: 'mdl_two', capabilities: { reasoning: { value: 0.8 }, coding: { value: 0.7 } }, context_tokens: { value: 90000 }, cost_usd: { value: 3 } },
      { id: 'mdl_three', capabilities: { reasoning: { value: 0.9 }, coding: { value: 0.6 } }, context_tokens: { value: 90000 }, cost_usd: { value: 6 } },
    ]);
    const first = select({ profiles, evaluations });
    const second = select({ profiles: [profiles[2]!, profiles[0]!, profiles[1]!], evaluations: [...evaluations].reverse() });
    expect(second.selected?.model_id).toBe(first.selected?.model_id);
    expect(second.score?.score).toBe(first.score?.score);
    expect(second.ranked.map((entry) => entry.model_id)).toEqual(first.ranked.map((entry) => entry.model_id));
    expect(first.score?.score).toBeGreaterThan(0);
    expect(first.score?.uncertainty).toBeCloseTo(1 - first.score!.evidence_quality, 6);
  });
});
