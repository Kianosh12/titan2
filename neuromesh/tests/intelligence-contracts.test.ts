import { describe, expect, it } from 'vitest';
import {
  INTELLIGENCE_CONTRACT_VERSION,
  deriveTaskRequirements,
  validateCapabilityProfile,
  validateTaskRequirements,
} from '../src/intelligence/contracts.js';
import type { ModelCapabilityProfile } from '../src/intelligence/contracts.js';
import { validateEvaluationRecord } from '../src/intelligence/evidence.js';
import { DEFAULT_SUITABILITY_POLICY, validateSuitabilityPolicy } from '../src/intelligence/policy.js';
import { ModelCapabilityRegistry } from '../src/intelligence/registry.js';
import {
  evaluateResourceBudget,
  estimate,
  resourcePlan,
  validateResourceEstimate,
} from '../src/intelligence/resources.js';
import { ValidationError } from '../src/errors.js';
import {
  M25_NOW,
  OBSERVED,
  buildModel,
  requirementsFor,
  stepOf,
  testPlan,
} from './m2.5-fixtures.js';

function expectInvalid(fn: () => unknown, pattern?: RegExp): ValidationError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    const validation = error as ValidationError;
    expect(validation.issues.length).toBeGreaterThan(0);
    if (pattern !== undefined) expect(JSON.stringify(validation.issues)).toMatch(pattern);
    return validation;
  }
  throw new Error('expected a ValidationError');
}

describe('capability profile contracts', () => {
  it('accepts a profile that separates measured, declared and unknown evidence', () => {
    const { profile } = buildModel({
      id: 'mdl_alpha',
      capabilities: {
        reasoning: { value: 0.82, confidence: 0.9 },
        coding: { value: 0.7, kind: 'declared', confidence: 0.6 },
        mathematics: { value: null },
      },
      context_tokens: { value: 128000, confidence: 0.95 },
      latency_ms: { value: 1800, confidence: 0.8 },
      cost_usd: { value: 3, confidence: 0.9 },
    });
    const validated = validateCapabilityProfile(profile);
    expect(validated).toBe(profile);
    expect(validated.capabilities.reasoning?.provenance.kind).toBe('measured');
    expect(validated.capabilities.coding?.provenance.kind).toBe('declared');
    expect(validated.capabilities.mathematics?.provenance.kind).toBe('unknown');
  });

  it('rejects an unknown capability dimension', () => {
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const broken = {
      ...profile,
      capabilities: { ...profile.capabilities, telepathy: profile.capabilities.reasoning },
    };
    expectInvalid(() => validateCapabilityProfile(broken), /unknown capability dimension/);
  });

  it('rejects a measured value with no cited evidence id', () => {
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const broken = {
      ...profile,
      capabilities: {
        reasoning: {
          ...profile.capabilities.reasoning!,
          provenance: { ...profile.capabilities.reasoning!.provenance, evidence_ids: [] },
        },
      },
    };
    expectInvalid(() => validateCapabilityProfile(broken), /must cite at least one evaluation id/);
  });

  it('rejects unknown evidence that carries a value or confidence', () => {
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const broken = {
      ...profile,
      capabilities: {
        reasoning: {
          ...profile.capabilities.reasoning!,
          value: 0.9,
          provenance: {
            kind: 'unknown',
            source: 'none',
            observed_at: null,
            evidence_ids: [],
            limitations: [],
            synthetic: false,
          },
        },
      },
    };
    expectInvalid(() => validateCapabilityProfile(broken), /must be null/);
  });

  it('rejects a confidence outside 0..1 and a non-semver version', () => {
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    expectInvalid(
      () =>
        validateCapabilityProfile({
          ...profile,
          capabilities: {
            reasoning: { ...profile.capabilities.reasoning!, confidence: 1.4 },
          },
        }),
      /0\.\.1/,
    );
    expectInvalid(() => validateCapabilityProfile({ ...profile, version: 'latest' }), /semver/);
  });

  it('rejects a profile without a provenance block', () => {
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const measurement = profile.capabilities.reasoning!;
    const broken: ModelCapabilityProfile = {
      ...profile,
      capabilities: {
        reasoning: { value: measurement.value, confidence: measurement.confidence } as never,
      },
    };
    expectInvalid(() => validateCapabilityProfile(broken), /provenance/);
  });
});

describe('evaluation evidence contracts', () => {
  it('accepts labelled synthetic fixture evidence', () => {
    const { records } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const record = validateEvaluationRecord(records[0]);
    expect(record.provenance.synthetic).toBe(true);
    expect(record.methodology).toBe('deterministic_fixture');
  });

  it('refuses a benchmark record marked synthetic', () => {
    const { records } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const broken = { ...records[0]!, methodology: 'benchmark' };
    expectInvalid(() => validateEvaluationRecord(broken), /cannot be synthetic/);
  });

  it('refuses a fixture record not marked synthetic', () => {
    const { records } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    const broken = { ...records[0]!, provenance: { ...records[0]!.provenance, synthetic: false } };
    expectInvalid(() => validateEvaluationRecord(broken), /must be marked synthetic/);
  });

  it('refuses a ratio score outside 0..1 and the wrong scale for the capability', () => {
    const { records } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    expectInvalid(
      () => validateEvaluationRecord({ ...records[0]!, outcome: { ...records[0]!.outcome, value: 1.5 } }),
      /within 0\.\.1/,
    );
    expectInvalid(
      () => validateEvaluationRecord({ ...records[0]!, outcome: { ...records[0]!.outcome, scale: 'ms' } }),
      /requires scale ratio_0_1/,
    );
  });

  it('refuses a zero sample size', () => {
    const { records } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    expectInvalid(() => validateEvaluationRecord({ ...records[0]!, sample_size: 0 }), /positive integer/);
  });
});

describe('task requirements', () => {
  it('derives one requirement set per plan step', () => {
    const plan = testPlan();
    const requirements = deriveTaskRequirements(
      plan,
      plan.steps.map((step) => ({
        step_id: step.step_id,
        hard: { capabilities: [{ capability: 'reasoning' as const, minimum: 0.6, minimum_confidence: 0.7 }] },
      })),
    );
    expect(requirements.map((entry) => entry.step_id)).toEqual(['s1', 's2', 's3']);
    expect(requirements[0]!.requirements_id).toBe('req_pln_m25_s1');
  });

  it('refuses to invent requirements for an undeclared step', () => {
    const plan = testPlan({ steps: [stepOf('s1'), stepOf('s2')] });
    expectInvalid(
      () => deriveTaskRequirements(plan, [{ step_id: 's1', hard: { capabilities: [] } }]),
      /no capability requirement declaration/,
    );
  });

  it('refuses a declaration for a step that is not in the plan', () => {
    const plan = testPlan({ steps: [stepOf('s1')] });
    expectInvalid(
      () =>
        deriveTaskRequirements(plan, [
          { step_id: 's1', hard: { capabilities: [] } },
          { step_id: 's9', hard: { capabilities: [] } },
        ]),
      /unknown step s9/,
    );
  });

  it('rejects a minimum outside 0..1', () => {
    expectInvalid(
      () =>
        validateTaskRequirements(
          requirementsFor({ capabilities: [{ capability: 'reasoning', minimum: 1.4, minimum_confidence: 0.5 }] }),
        ),
      /0\.\.1/,
    );
  });
});

describe('capability registry', () => {
  it('publishes monotonic profile versions and tracks controlled updates', () => {
    const registry = new ModelCapabilityRegistry();
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    registry.register(profile);
    expect(registry.latest('mdl_alpha')?.version).toBe('1.0.0');
    expect(registry.availabilityOf('mdl_alpha')).toBeNull();
    expect(registry.effectiveAvailability('mdl_alpha')).toBe('available');

    const next = registry.update({
      contract_version: INTELLIGENCE_CONTRACT_VERSION,
      model_id: 'mdl_alpha',
      version: '1.1.0',
      source: 'evaluation',
      reason: 'new measured reasoning run',
      evidence_ids: ['eva_mdl_alpha_reasoning_v2'],
      changes: {
        capabilities: {
          reasoning: {
            value: 0.86,
            confidence: 0.92,
            provenance: {
              kind: 'measured',
              source: 'm2.5 deterministic fixture',
              observed_at: OBSERVED,
              evidence_ids: ['eva_mdl_alpha_reasoning_v2'],
              limitations: ['synthetic fixture'],
              synthetic: true,
            },
          },
        },
      },
    });
    expect(next.version).toBe('1.1.0');
    expect(registry.history('mdl_alpha').map((entry) => entry.version)).toEqual(['1.0.0', '1.1.0']);
    expect(registry.changes().at(-1)?.changed_capabilities).toEqual(['reasoning']);
    expectInvalid(() => registry.update({
      contract_version: INTELLIGENCE_CONTRACT_VERSION,
      model_id: 'mdl_alpha',
      version: '1.0.5',
      source: 'correction',
      reason: 'out of order',
      evidence_ids: [],
      changes: { known_constraints: ['x'] },
    }), /must sort above/);
  });

  it('refuses a declaration that overwrites a measured capability', () => {
    const registry = new ModelCapabilityRegistry();
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    registry.register(profile);
    expectInvalid(
      () =>
        registry.update({
          contract_version: INTELLIGENCE_CONTRACT_VERSION,
          model_id: 'mdl_alpha',
          version: '2.0.0',
          source: 'declaration',
          reason: 'marketing says it is better',
          evidence_ids: [],
          changes: {
            capabilities: {
              reasoning: {
                value: 0.99,
                confidence: 0.5,
                provenance: {
                  kind: 'measured',
                  source: 'vendor page',
                  observed_at: OBSERVED,
                  evidence_ids: ['eva_vendor_claim'],
                  limitations: [],
                  synthetic: false,
                },
              },
            },
          },
        }),
      /measured capability may only change through source/,
    );
  });

  it('tracks availability as runtime state, not a profile version', () => {
    const registry = new ModelCapabilityRegistry();
    const { profile } = buildModel({ id: 'mdl_alpha', capabilities: { reasoning: { value: 0.8 } } });
    registry.register(profile);
    const record = registry.setAvailability('mdl_alpha', 'unavailable', { observed_at: M25_NOW, reason: 'runtime outage' });
    expect(record.previous).toBeNull();
    expect(registry.effectiveAvailability('mdl_alpha')).toBe('unavailable');
    expect(registry.latest('mdl_alpha')?.version).toBe('1.0.0');
  });
});

describe('suitability policy', () => {
  it('accepts the default policy', () => {
    expect(validateSuitabilityPolicy(DEFAULT_SUITABILITY_POLICY)).toBe(DEFAULT_SUITABILITY_POLICY);
  });

  it('refuses weights that would let unknown evidence earn credit', () => {
    expectInvalid(
      () =>
        validateSuitabilityPolicy({
          ...DEFAULT_SUITABILITY_POLICY,
          evidence_kind_weight: { measured: 1, inferred: 0.5, declared: 0.25, unknown: 0.1 },
        }),
      /unknown evidence must carry weight 0/,
    );
    expectInvalid(
      () => validateSuitabilityPolicy({ ...DEFAULT_SUITABILITY_POLICY, evidence_kind_weight: { measured: 0.8, inferred: 0.5, declared: 0.25, unknown: 0 } }),
      /full weight 1/,
    );
  });

  it('refuses duplicate tie-break keys and a boost below 1', () => {
    expectInvalid(
      () => validateSuitabilityPolicy({ ...DEFAULT_SUITABILITY_POLICY, tie_break: ['cost', 'cost'] }),
      /duplicate tie-break/,
    );
    expectInvalid(
      () => validateSuitabilityPolicy({ ...DEFAULT_SUITABILITY_POLICY, preference_boost: 0.5 }),
      /1\.\.2/,
    );
  });
});

describe('resource contracts', () => {
  it('refuses a measured estimate that carries uncertainty', () => {
    expectInvalid(
      () => validateResourceEstimate({ ...estimate('tokens', 100, { provenance: 'measured run', source: 'measured' }), uncertainty: 0.2 }),
      /no estimate uncertainty/,
    );
  });

  it('blocks a plan whose upper bound exceeds a limit', () => {
    const plan = resourcePlan('pln_m25', 'msn_test', '1.0.0', [
      estimate('tokens', 900, { uncertainty: 0.5, provenance: 'plan estimate' }),
      estimate('cost_usd', 4, { provenance: 'plan estimate' }),
    ], { max_tokens: 1000, max_cost_usd: 5 });
    const evaluation = evaluateResourceBudget(plan);
    expect(evaluation.status).toBe('blocked');
    expect(evaluation.exceeded).toEqual(['tokens']);
    expect(evaluation.findings.find((finding) => finding.name === 'tokens')?.upper_bound).toBe(1350);
  });

  it('reports a limited resource with no estimate as unbounded, never within', () => {
    const plan = resourcePlan('pln_m25', 'msn_test', '1.0.0', [], { max_latency_ms: 1000 });
    const evaluation = evaluateResourceBudget(plan);
    expect(evaluation.status).toBe('constrained');
    expect(evaluation.unbounded).toEqual(['latency_ms']);
  });

  it('applies measured usage on top of the estimate', () => {
    const plan = resourcePlan('pln_m25', 'msn_test', '1.0.0', [
      estimate('tokens', 100, { provenance: 'plan estimate' }),
    ], { max_tokens: 500 });
    const evaluation = evaluateResourceBudget(plan, { tokens: 700 });
    expect(evaluation.status).toBe('blocked');
    expect(evaluation.usage_applied).toBe(true);
    expect(evaluation.findings[0]?.detail).toMatch(/exceeds limit 500/);
  });
});
