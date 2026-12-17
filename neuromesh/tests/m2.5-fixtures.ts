/**
 * Deterministic M2.5 fixtures.
 *
 * Every capability value here is synthetic test evidence produced by a fixture,
 * never model inference. The fixtures exist to exercise the decision engine's
 * logic; they say nothing about any real model's quality.
 */

import type { DecisionScope } from '../src/contracts/decision.js';
import type { Plan, PlanStep } from '../src/cognitive/contracts.js';
import type {
  CapabilityMeasurement,
  HardConstraints,
  ModelCapabilityProfile,
  QualityDimension,
  TaskRequirements,
} from '../src/intelligence/contracts.js';
import { INTELLIGENCE_CONTRACT_VERSION } from '../src/intelligence/contracts.js';
import type { ModelCapabilityDimension, ModelEvaluationRecord } from '../src/intelligence/evidence.js';
import { expectedScale } from '../src/intelligence/evidence.js';
import { DEFAULT_SUITABILITY_POLICY } from '../src/intelligence/policy.js';
import type { SuitabilityPolicy } from '../src/intelligence/policy.js';

export const M25_NOW = '2026-12-06T00:00:00.000Z';
export const OBSERVED = '2026-12-01T00:00:00.000Z';
export const OLD_OBSERVED = '2025-01-01T00:00:00.000Z';

export type CapabilityKind = 'measured' | 'declared' | 'inferred';

export interface CapabilitySpec {
  value: number | null;
  kind?: CapabilityKind;
  confidence?: number;
  observed_at?: string;
  expires_at?: string;
  /** Cite these ids instead of the generated one (used to test missing records). */
  evidence_ids?: string[];
  /** Do not emit an evaluation record for this measured value. */
  omit_record?: boolean;
  synthetic?: boolean;
  methodology?: ModelEvaluationRecord['methodology'];
  /** Model version the evidence belongs to; set by buildModel. */
  version?: string;
}

export interface ModelSpec {
  id: string;
  version?: string;
  family?: string;
  capabilities?: Partial<Record<QualityDimension, CapabilitySpec>>;
  context_tokens?: CapabilitySpec;
  latency_ms?: CapabilitySpec;
  cost_usd?: CapabilitySpec;
  known_constraints?: string[];
}

export function evaluationId(modelId: string, capability: string): string {
  return `eva_${modelId}_${capability}`.replace(/[^A-Za-z0-9._-]/g, '-');
}

function provenance(
  kind: CapabilityKind,
  ids: string[],
  options: CapabilitySpec,
): CapabilityMeasurement['provenance'] {
  return {
    kind,
    source: kind === 'measured' ? 'm2.5 deterministic fixture' : 'fixture declaration',
    observed_at: kind === 'measured' ? options.observed_at ?? OBSERVED : null,
    evidence_ids: kind === 'measured' ? ids : [],
    limitations: kind === 'measured' ? ['synthetic fixture; not model inference'] : ['declared, not measured'],
    synthetic: kind === 'measured' ? options.synthetic ?? true : false,
  };
}

function measurementFor(
  modelId: string,
  capability: ModelCapabilityDimension,
  spec: CapabilitySpec,
  records: ModelEvaluationRecord[],
): CapabilityMeasurement {
  if (spec.value === null) {
    return {
      value: null,
      confidence: 0,
      provenance: {
        kind: 'unknown',
        source: 'no evidence',
        observed_at: null,
        evidence_ids: [],
        limitations: [],
        synthetic: false,
      },
    };
  }
  const kind = spec.kind ?? 'measured';
  const generated = evaluationId(modelId, capability);
  const ids = kind === 'measured' ? spec.evidence_ids ?? [generated] : [];
  const confidence = spec.confidence ?? 0.9;
  if (kind === 'measured' && spec.omit_record !== true) {
    records.push({
      contract_version: '1.0.0',
      evaluation_id: ids[0]!,
      model_id: modelId,
      model_version: spec.version === undefined ? '1.0.0' : spec.version,
      capability,
      methodology: spec.methodology ?? 'deterministic_fixture',
      suite_version: 'm2.5-fixtures@1',
      sample_size: 32,
      outcome: { metric: 'fixture_score', value: spec.value, scale: expectedScale(capability) },
      observed_at: spec.observed_at ?? OBSERVED,
      confidence,
      provenance: {
        source: 'm2.5 deterministic fixture',
        collected_by: 'tests/m2.5-fixtures',
        synthetic: spec.synthetic ?? true,
        limitations: ['synthetic fixture; not model inference'],
      },
      expires_at: spec.expires_at ?? null,
      notes: ['synthetic evidence'],
    });
  }
  return {
    value: spec.value,
    confidence,
    provenance: provenance(kind, ids, spec),
  };
}

/**
 * Builds a profile plus the evaluation records its measured values cite.
 * The profile version doubles as the record's model_version.
 */
export function buildModel(spec: ModelSpec): { profile: ModelCapabilityProfile; records: ModelEvaluationRecord[] } {
  const version = spec.version ?? '1.0.0';
  const records: ModelEvaluationRecord[] = [];
  const capabilities: ModelCapabilityProfile['capabilities'] = {};
  for (const [dimension, capabilitySpec] of Object.entries(spec.capabilities ?? {})) {
    capabilities[dimension as QualityDimension] = measurementFor(
      spec.id,
      dimension as ModelCapabilityDimension,
      { ...capabilitySpec, version },
      records,
    );
  }

  const profile: ModelCapabilityProfile = {
    contract_version: INTELLIGENCE_CONTRACT_VERSION,
    model_id: spec.id,
    version,
    family: spec.family ?? 'synthetic-family',
    capabilities,
    characteristics: {},
    known_constraints: spec.known_constraints ?? [],
  };
  if (spec.context_tokens !== undefined) {
    profile.characteristics.context_tokens = measurementFor(
      spec.id,
      'context_capacity',
      { ...spec.context_tokens, version },
      records,
    );
  }
  if (spec.latency_ms !== undefined) {
    profile.characteristics.typical_latency_ms = measurementFor(
      spec.id,
      'latency',
      { ...spec.latency_ms, version },
      records,
    );
  }
  if (spec.cost_usd !== undefined) {
    profile.characteristics.cost_per_mtok_usd = measurementFor(
      spec.id,
      'cost',
      { ...spec.cost_usd, version },
      records,
    );
  }
  return { profile, records };
}

export function requirementsFor(
  overrides: Partial<HardConstraints> = {},
  options: { plan_id?: string; step_id?: string; preferences?: TaskRequirements['preferences'] } = {},
): TaskRequirements {
  return {
    contract_version: INTELLIGENCE_CONTRACT_VERSION,
    requirements_id: `req_${options.plan_id ?? 'pln_m25'}_${options.step_id ?? 's1'}`,
    mission_id: `msn_${options.plan_id === undefined ? 'test' : options.plan_id}`,
    step_id: options.step_id ?? 's1',
    hard: { capabilities: [], ...overrides },
    preferences: options.preferences ?? {},
  };
}

export function policyWith(overrides: Partial<SuitabilityPolicy> = {}): SuitabilityPolicy {
  return { ...DEFAULT_SUITABILITY_POLICY, ...overrides };
}

export const M25_SCOPE: DecisionScope = {
  domains: ['core'],
  mission_ids: ['msn_test' as never],
  unit_ids: [],
  team_ids: [],
};

export function stepOf(stepId: string, overrides: Partial<PlanStep> = {}): PlanStep {
  return {
    step_id: stepId,
    action: `perform ${stepId}`,
    depends_on: [],
    expected_outcome: `${stepId} done`,
    constraints: [],
    verification: `verify ${stepId}`,
    scope: {
      domains: [...M25_SCOPE.domains],
      mission_ids: [...M25_SCOPE.mission_ids],
      unit_ids: [],
      team_ids: [],
    },
    ...overrides,
  };
}

export function testPlan(overrides: Partial<Plan> = {}): Plan {
  return {
    plan_id: 'pln_m25',
    version: 1,
    mission_id: 'msn_test',
    brain_id: 'brn_local',
    origin: 'initial',
    steps: [
      stepOf('s1'),
      stepOf('s2', { depends_on: ['s1'] }),
      stepOf('s3', { depends_on: ['s2'] }),
    ],
    created_at: OBSERVED,
    provenance: { origin: 'generated', sources: [] },
    ...overrides,
  };
}
