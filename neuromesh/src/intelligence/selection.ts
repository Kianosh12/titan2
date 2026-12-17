/**
 * Model suitability evaluation and selection (M2.5 §5).
 *
 * The pipeline is fixed and inspectable:
 *   1. validate policy and task requirements,
 *   2. resolve every candidate's evidence,
 *   3. reject candidates that fail any hard constraint,
 *   4. score the survivors with the versioned policy,
 *   5. apply confidence/evidence discounts and the uncertainty floor,
 *   6. explain every component and every exclusion,
 *   7. rank with an explicit, deterministic tie-break.
 *
 * A hard constraint is never compensated by a high aggregate score, and a
 * candidate is never chosen silently when none qualifies.
 */

import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import { INTELLIGENCE_CONTRACT_VERSION } from './contracts.js';
import type {
  CapabilityRequirement,
  ModelAvailability,
  ModelCapabilityProfile,
  QualityDimension,
  TaskRequirements,
} from './contracts.js';
import { QUALITY_DIMENSIONS, validateTaskRequirements } from './contracts.js';
import type { ModelCapabilityDimension, ModelEvaluationRecord, ResolvedCapability } from './evidence.js';
import { resolveCapabilityEvidence } from './evidence.js';
import type { SuitabilityPolicy, TieBreakKey } from './policy.js';
import { validateSuitabilityPolicy } from './policy.js';

export const SELECTION_REJECTION_CODES = [
  'model_unavailable',
  'degraded_below_floor',
  'hard_constraint_violation',
  'insufficient_evidence',
  'unknown_capability',
  'evidence_expired',
  'evidence_conflict',
  'uncertainty_exceeded',
  'below_minimum_score',
] as const;
export type SelectionRejectionCode = (typeof SELECTION_REJECTION_CODES)[number];

export interface ConstraintFailure {
  constraint: string;
  required: string | number;
  observed: string | number | null;
  detail: string;
}

export interface CandidateExclusion {
  model_id: string;
  model_version: string;
  code: SelectionRejectionCode;
  failures: ConstraintFailure[];
  detail: string;
}

export interface ScoreComponent {
  key: string;
  weight: number;
  raw: number | null;
  confidence: number;
  contribution: number;
  evidence: 'measured' | 'inferred' | 'declared' | 'unknown' | 'runtime_state';
  explanation: string;
}

export interface CandidateScore {
  model_id: string;
  model_version: string;
  /** Normalised 0..1 suitability under this policy; not a claim of real-world superiority. */
  score: number;
  evidence_quality: number;
  uncertainty: number;
  components: ScoreComponent[];
  synthetic_evidence: boolean;
  conflicts: string[];
  availability: ModelAvailability;
  explanation: string;
}

export interface SelectionBase {
  policy_id: string;
  policy_version: string;
  evaluated_at: string;
  requirements_id: string;
  ranked: CandidateScore[];
  exclusions: CandidateExclusion[];
  /** Where the evidence behind the decision came from. */
  evidence_basis: 'synthetic' | 'mixed' | 'real';
  /** Always false: a score orders candidates, it does not prove model quality. */
  claims_real_world_superiority: false;
  deterministic: true;
}

export interface SelectionChosen extends SelectionBase {
  status: 'selected';
  selected: ModelCapabilityProfile;
  score: CandidateScore;
  tie_break_applied: { keys: TieBreakKey[]; models: string[]; detail: string } | null;
}

export interface SelectionNone extends SelectionBase {
  status: 'no_eligible_model';
  selected: null;
  score: null;
  tie_break_applied: null;
}

export type SelectionResult = SelectionChosen | SelectionNone;

export interface SelectionInput {
  requirements: TaskRequirements;
  profiles: readonly ModelCapabilityProfile[];
  evaluations: readonly ModelEvaluationRecord[];
  policy: SuitabilityPolicy;
  availability?: Readonly<Record<string, ModelAvailability>>;
  now: string;
}

const RISK_UNCERTAINTY: Record<'low' | 'normal' | 'high', number> = { low: 0.25, normal: 0.5, high: 1 };
const EPSILON = 1e-9;

export function selectModel(input: SelectionInput): SelectionResult {
  const requirements = validateTaskRequirements(input.requirements);
  const policy = validateSuitabilityPolicy(input.policy);
  validateSelectionInput(requirements, policy, input.now);
  const availability = input.availability ?? {};

  const exclusions: CandidateExclusion[] = [];
  const ranked: CandidateScore[] = [];

  const candidates = [...input.profiles].sort((a, b) =>
    a.model_id < b.model_id ? -1 : a.model_id > b.model_id ? 1 : a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
  );

  for (const profile of candidates) {
    const state = availability[profile.model_id] ?? 'available';
    const gate = evaluateHardConstraints(profile, requirements, input, state, policy);
    if (gate.failures.length > 0) {
      exclusions.push({
        model_id: profile.model_id,
        model_version: profile.version,
        code: gate.code ?? 'hard_constraint_violation',
        failures: gate.failures,
        detail: gate.failures.map((failure) => failure.detail).join('; ') || gate.detail,
      });
      continue;
    }
    const score = scoreCandidate(profile, requirements, input, state, policy, gate.resolved);
    const riskCeiling = RISK_UNCERTAINTY[requirements.preferences.risk_tolerance ?? 'normal'];
    const uncertaintyFloor = Math.min(requirements.hard.max_uncertainty ?? 1, riskCeiling);
    if (score.uncertainty > uncertaintyFloor + EPSILON) {
      exclusions.push({
        model_id: profile.model_id,
        model_version: profile.version,
        code: 'uncertainty_exceeded',
        failures: [
          {
            constraint: 'max_uncertainty',
            required: round(uncertaintyFloor),
            observed: round(score.uncertainty),
            detail: `uncertainty ${round(score.uncertainty)} exceeds the allowed ${round(uncertaintyFloor)} (risk tolerance ${requirements.preferences.risk_tolerance ?? 'normal'})`,
          },
        ],
        detail: `uncertainty ${round(score.uncertainty)} exceeds ${round(uncertaintyFloor)}`,
      });
      continue;
    }
    if (score.score + EPSILON < policy.minimum_score) {
      exclusions.push({
        model_id: profile.model_id,
        model_version: profile.version,
        code: 'below_minimum_score',
        failures: [
          {
            constraint: 'minimum_score',
            required: policy.minimum_score,
            observed: round(score.score),
            detail: `score ${round(score.score)} is below the policy minimum ${policy.minimum_score}`,
          },
        ],
        detail: `score ${round(score.score)} is below ${policy.minimum_score}`,
      });
      continue;
    }
    ranked.push(score);
  }

  const sorted = rankCandidates(ranked, policy.tie_break);
  const chosen = sorted.candidates[0];
  const chosenProfile =
    chosen === undefined
      ? undefined
      : candidates.find(
          (candidate) => candidate.model_id === chosen.model_id && candidate.version === chosen.model_version,
        );
  const basis = evidenceBasis(chosenProfile === undefined ? input.profiles : [chosenProfile], input.evaluations);
  const base: SelectionBase = {
    policy_id: policy.policy_id,
    policy_version: policy.version,
    evaluated_at: input.now,
    requirements_id: requirements.requirements_id,
    ranked: sorted.candidates,
    exclusions,
    evidence_basis: basis,
    claims_real_world_superiority: false,
    deterministic: true,
  };

  if (chosen === undefined || chosenProfile === undefined) {
    return { ...base, status: 'no_eligible_model', selected: null, score: null, tie_break_applied: null };
  }
  return {
    ...base,
    status: 'selected',
    selected: chosenProfile,
    score: chosen,
    tie_break_applied: sorted.tieBreak,
  };
}

/* ------------------------------------------------------------------ */
/* Hard constraints                                                    */
/* ------------------------------------------------------------------ */

interface GateResult {
  code: SelectionRejectionCode | null;
  failures: ConstraintFailure[];
  detail: string;
  resolved: ResolvedCapability[];
}

function evaluateHardConstraints(
  profile: ModelCapabilityProfile,
  requirements: TaskRequirements,
  input: SelectionInput,
  state: ModelAvailability,
  policy: SuitabilityPolicy,
): GateResult {
  const failures: ConstraintFailure[] = [];
  const resolved: ResolvedCapability[] = [];
  let code: SelectionRejectionCode | null = null;

  if (state === 'unavailable') {
    return {
      code: 'model_unavailable',
      failures: [
        { constraint: 'availability', required: 'available', observed: 'unavailable', detail: 'model is reported unavailable' },
      ],
      detail: 'model is reported unavailable',
      resolved,
    };
  }
  if (requirements.hard.min_availability === 'available' && state !== 'available') {
    failures.push({
      constraint: 'min_availability',
      required: 'available',
      observed: state,
      detail: `availability ${state} is below the required available`,
    });
    code = 'degraded_below_floor';
  }

  for (const requirement of requirements.hard.capabilities) {
    const measurement = profile.capabilities[requirement.capability];
    const capability = resolveCapabilityEvidence(
      measurement === undefined ? [] : [measurement],
      input.evaluations,
      {
        model_id: profile.model_id,
        model_version: profile.version,
        capability: requirement.capability,
        now: input.now,
        policy,
      },
    );
    resolved.push(capability);
    const failure = checkCapabilityRequirement(requirement, capability);
    if (failure !== null) {
      failures.push(failure.failure);
      code ??= failure.code;
    }
  }

  if (requirements.hard.min_context_tokens !== undefined) {
    const capability = resolveCharacteristic(profile, 'context_tokens', 'context_capacity', input, policy);
    resolved.push(capability);
    const failure = checkNumericFloor('min_context_tokens', requirements.hard.min_context_tokens, capability);
    if (failure !== null) {
      failures.push(failure.failure);
      code ??= failure.code;
    }
  }
  if (requirements.hard.max_latency_ms !== undefined) {
    const capability = resolveCharacteristic(profile, 'typical_latency_ms', 'latency', input, policy);
    resolved.push(capability);
    const failure = checkNumericCeiling('max_latency_ms', requirements.hard.max_latency_ms, capability);
    if (failure !== null) {
      failures.push(failure.failure);
      code ??= failure.code;
    }
  }
  if (requirements.hard.max_cost_per_mtok_usd !== undefined) {
    const capability = resolveCharacteristic(profile, 'cost_per_mtok_usd', 'cost', input, policy);
    resolved.push(capability);
    const failure = checkNumericCeiling('max_cost_per_mtok_usd', requirements.hard.max_cost_per_mtok_usd, capability);
    if (failure !== null) {
      failures.push(failure.failure);
      code ??= failure.code;
    }
  }

  return {
    code: failures.length === 0 ? null : code ?? 'hard_constraint_violation',
    failures,
    detail: failures.map((failure) => failure.detail).join('; '),
    resolved,
  };
}

function checkCapabilityRequirement(
  requirement: CapabilityRequirement,
  capability: ResolvedCapability,
): { code: SelectionRejectionCode; failure: ConstraintFailure } | null {
  if (capability.conflicts.length > 0) {
    return {
      code: 'evidence_conflict',
      failure: {
        constraint: `capability:${requirement.capability}`,
        required: requirement.minimum,
        observed: null,
        detail: `conflicting evaluation records for ${requirement.capability}: ${capability.conflicts.join(', ')}`,
      },
    };
  }
  if (capability.value === null) {
    const codes = capability.exclusions.map((exclusion) => exclusion.code);
    const code: SelectionRejectionCode = codes.includes('expired')
      ? 'evidence_expired'
      : codes.includes('low_confidence') || codes.includes('missing_record') || codes.includes('untrusted_evidence_id')
        ? 'insufficient_evidence'
        : codes.includes('conflict')
          ? 'evidence_conflict'
          : 'unknown_capability';
    return {
      code,
      failure: {
        constraint: `capability:${requirement.capability}`,
        required: requirement.minimum,
        observed: null,
        detail:
          capability.exclusions.map((exclusion) => exclusion.detail).join('; ') ||
          `${requirement.capability} has no usable value`,
      },
    };
  }
  if (capability.kind !== 'measured') {
    return {
      code: 'insufficient_evidence',
      failure: {
        constraint: `capability:${requirement.capability}`,
        required: 'measured',
        observed: capability.kind,
        detail: `hard constraints require measured evidence; ${requirement.capability} is ${capability.kind}`,
      },
    };
  }
  if (capability.value + EPSILON < requirement.minimum) {
    return {
      code: 'hard_constraint_violation',
      failure: {
        constraint: `capability:${requirement.capability}`,
        required: requirement.minimum,
        observed: round(capability.value),
        detail: `${requirement.capability} ${round(capability.value)} is below the required ${requirement.minimum}`,
      },
    };
  }
  if (capability.confidence + EPSILON < requirement.minimum_confidence) {
    return {
      code: 'insufficient_evidence',
      failure: {
        constraint: `capability:${requirement.capability}:confidence`,
        required: requirement.minimum_confidence,
        observed: round(capability.confidence),
        detail: `${requirement.capability} evidence confidence ${round(capability.confidence)} is below ${requirement.minimum_confidence}`,
      },
    };
  }
  return null;
}

function checkNumericFloor(
  name: string,
  minimum: number,
  capability: ResolvedCapability,
): { code: SelectionRejectionCode; failure: ConstraintFailure } | null {
  if (capability.value === null || capability.kind !== 'measured') {
    return {
      code: capability.value === null ? 'unknown_capability' : 'insufficient_evidence',
      failure: {
        constraint: name,
        required: minimum,
        observed: null,
        detail: `no measured ${name} evidence`,
      },
    };
  }
  if (capability.value + EPSILON < minimum) {
    return {
      code: 'hard_constraint_violation',
      failure: {
        constraint: name,
        required: minimum,
        observed: round(capability.value),
        detail: `${name} ${round(capability.value)} is below the required ${minimum}`,
      },
    };
  }
  return null;
}

function checkNumericCeiling(
  name: string,
  maximum: number,
  capability: ResolvedCapability,
): { code: SelectionRejectionCode; failure: ConstraintFailure } | null {
  if (capability.value === null || capability.kind !== 'measured') {
    return {
      code: capability.value === null ? 'unknown_capability' : 'insufficient_evidence',
      failure: { constraint: name, required: maximum, observed: null, detail: `no measured ${name} evidence` },
    };
  }
  if (capability.value > maximum + EPSILON) {
    return {
      code: 'hard_constraint_violation',
      failure: {
        constraint: name,
        required: maximum,
        observed: round(capability.value),
        detail: `${name} ${round(capability.value)} exceeds the allowed ${maximum}`,
      },
    };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

function resolveCharacteristic(
  profile: ModelCapabilityProfile,
  key: 'context_tokens' | 'typical_latency_ms' | 'cost_per_mtok_usd',
  capability: ModelCapabilityDimension,
  input: SelectionInput,
  policy: SuitabilityPolicy,
): ResolvedCapability {
  const measurement = profile.characteristics[key];
  return resolveCapabilityEvidence(measurement === undefined ? [] : [measurement], input.evaluations, {
    model_id: profile.model_id,
    model_version: profile.version,
    capability,
    now: input.now,
    policy,
  });
}

function scoreCandidate(
  profile: ModelCapabilityProfile,
  requirements: TaskRequirements,
  input: SelectionInput,
  state: ModelAvailability,
  policy: SuitabilityPolicy,
  pretested: ResolvedCapability[],
): CandidateScore {
  const components: ScoreComponent[] = [];
  const preferred = new Set(requirements.preferences.preferred_capabilities ?? []);
  const required = new Set(requirements.hard.capabilities.map((entry) => entry.capability));
  let dimensions = [...new Set([...required, ...preferred])];
  if (dimensions.length === 0) {
    dimensions = QUALITY_DIMENSIONS.filter((dimension) => (policy.capability_weights[dimension] ?? 0) > 0);
  }

  const resolvedByCapability = new Map<string, ResolvedCapability>();
  for (const entry of pretested) resolvedByCapability.set(entry.capability, entry);

  let synthetic = false;
  const conflicts = new Set<string>();
  for (const dimension of dimensions) {
    const capability =
      resolvedByCapability.get(dimension) ??
      resolveCapabilityEvidence(
        profile.capabilities[dimension] === undefined ? [] : [profile.capabilities[dimension]!],
        input.evaluations,
        { model_id: profile.model_id, model_version: profile.version, capability: dimension, now: input.now, policy },
      );
    for (const conflict of capability.conflicts) conflicts.add(conflict);
    synthetic = synthetic || capability.synthetic;
    const kindWeight = policy.evidence_kind_weight[capability.kind];
    const effective = capability.value === null ? 0 : capability.confidence * kindWeight;
    const raw = capability.value === null ? null : clamp01(capability.value);
    const weight = (policy.capability_weights[dimension] ?? 0) * (preferred.has(dimension) ? policy.preference_boost : 1);
    const contribution = raw === null ? 0 : weight * raw * effective;
    components.push({
      key: `capability:${dimension}`,
      weight,
      raw,
      confidence: effective,
      contribution,
      evidence: capability.kind,
      explanation:
        raw === null
          ? `${dimension}: no usable evidence (${capability.exclusions.map((exclusion) => exclusion.code).join(', ') || 'unknown'}); contributes 0`
          : `${dimension}: ${round(raw)} x ${round(effective)} evidence weight (${capability.kind}, ${capability.evidence_ids.length} record(s))`,
    });
  }

  const cost = resolveCharacteristic(profile, 'cost_per_mtok_usd', 'cost', input, policy);
  synthetic = synthetic || cost.synthetic;
  if (cost.value !== null) {
    const raw = clamp01(1 - cost.value / policy.cost_reference_usd);
    const confidence = cost.confidence * policy.evidence_kind_weight[cost.kind];
    components.push({
      key: 'cost',
      weight: policy.cost_weight,
      raw,
      confidence,
      contribution: policy.cost_weight * raw * confidence,
      evidence: cost.kind,
      explanation: `cost: ${round(cost.value)} USD/Mtok maps to ${round(raw)} against reference ${policy.cost_reference_usd}; evidence ${cost.kind}`,
    });
  } else {
    components.push({
      key: 'cost',
      weight: policy.cost_weight,
      raw: null,
      confidence: 0,
      contribution: 0,
      evidence: 'unknown',
      explanation: 'cost: no usable evidence; contributes 0',
    });
  }

  const latency = resolveCharacteristic(profile, 'typical_latency_ms', 'latency', input, policy);
  if (latency.value !== null) {
    const raw = clamp01(1 - latency.value / policy.latency_reference_ms);
    const confidence = latency.confidence * policy.evidence_kind_weight[latency.kind];
    components.push({
      key: 'latency',
      weight: policy.latency_weight,
      raw,
      confidence,
      contribution: policy.latency_weight * raw * confidence,
      evidence: latency.kind,
      explanation: `latency: ${round(latency.value)} ms maps to ${round(raw)} against reference ${policy.latency_reference_ms}; evidence ${latency.kind}`,
    });
  } else {
    components.push({
      key: 'latency',
      weight: policy.latency_weight,
      raw: null,
      confidence: 0,
      contribution: 0,
      evidence: 'unknown',
      explanation: 'latency: no usable evidence; contributes 0',
    });
  }

  const availabilityRaw = state === 'available' ? 1 : state === 'degraded' ? 0.5 : 0;
  const availabilityConfidence = input.availability?.[profile.model_id] === undefined ? 0.5 : 1;
  components.push({
    key: 'reliability',
    weight: policy.reliability_weight,
    raw: availabilityRaw,
    confidence: availabilityConfidence,
    contribution: policy.reliability_weight * availabilityRaw * availabilityConfidence,
    evidence: 'runtime_state',
    explanation:
      state === 'available'
        ? 'reliability: runtime reports available'
        : 'reliability: runtime reports degraded',
  });

  const totalWeight = components.reduce((sum, component) => sum + component.weight, 0) || 1;
  const score = components.reduce((sum, component) => sum + component.contribution, 0) / totalWeight;
  const evidenceQuality = components.reduce((sum, component) => sum + component.weight * component.confidence, 0) / totalWeight;
  const uncertainty = clamp01(1 - evidenceQuality);

  return {
    model_id: profile.model_id,
    model_version: profile.version,
    score: clamp01(score),
    evidence_quality: clamp01(evidenceQuality),
    uncertainty,
    components,
    synthetic_evidence: synthetic,
    conflicts: [...conflicts].sort(),
    availability: state,
    explanation:
      `score ${round(score)} = weighted suitability over ${components.length} component(s); ` +
      `evidence quality ${round(evidenceQuality)}, uncertainty ${round(uncertainty)}` +
      (synthetic ? '; includes synthetic fixture evidence' : ''),
  };
}

/* ------------------------------------------------------------------ */
/* Ranking                                                             */
/* ------------------------------------------------------------------ */

function rankCandidates(
  candidates: CandidateScore[],
  keys: TieBreakKey[],
): { candidates: CandidateScore[]; tieBreak: SelectionChosen['tie_break_applied'] } {
  const sorted = [...candidates].sort((a, b) => compareCandidates(a, b, keys));
  let tieBreak: SelectionChosen['tie_break_applied'] = null;

  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    if (Math.abs(previous.score - current.score) <= EPSILON) {
      const used = keys.filter((key) => compareKey(previous, current, key) !== 0);
      tieBreak = {
        keys: used,
        models: [previous.model_id, current.model_id],
        detail:
          used.length === 0
            ? `exact tie between ${previous.model_id} and ${current.model_id}; model id ordering is stable`
            : `tie on score ${round(previous.score)} resolved by ${used.join(' -> ')}`,
      };
      break;
    }
  }
  return { candidates: sorted, tieBreak };
}

function compareCandidates(a: CandidateScore, b: CandidateScore, keys: TieBreakKey[]): number {
  if (Math.abs(a.score - b.score) > EPSILON) return b.score - a.score;
  for (const key of keys) {
    const delta = compareKey(a, b, key);
    if (delta !== 0) return delta;
  }
  return 0;
}

function compareKey(a: CandidateScore, b: CandidateScore, key: TieBreakKey): number {
  switch (key) {
    case 'evidence_quality':
      return Math.abs(a.evidence_quality - b.evidence_quality) > EPSILON ? b.evidence_quality - a.evidence_quality : 0;
    case 'cost':
      return comparePreference(componentRaw(a, 'cost'), componentRaw(b, 'cost'));
    case 'latency':
      return comparePreference(componentRaw(a, 'latency'), componentRaw(b, 'latency'));
    case 'model_id':
      return a.model_id < b.model_id ? -1 : a.model_id > b.model_id ? 1 : 0;
    default:
      return 0;
  }
}

function componentRaw(score: CandidateScore, key: string): number {
  const component = score.components.find((entry) => entry.key === key);
  return component?.raw ?? Number.POSITIVE_INFINITY;
}

/** Higher raw means more desirable (cheaper / faster), so it sorts first. */
function comparePreference(a: number, b: number): number {
  if (a === b) return 0;
  if (a === Number.POSITIVE_INFINITY) return 1;
  if (b === Number.POSITIVE_INFINITY) return -1;
  return b - a;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function evidenceBasis(
  profiles: readonly ModelCapabilityProfile[],
  evaluations: readonly ModelEvaluationRecord[],
): 'synthetic' | 'mixed' | 'real' {
  const used = profiles.flatMap((profile) => [
    ...Object.values(profile.capabilities),
    ...Object.values(profile.characteristics),
  ]);
  const measurements = used.filter(
    (entry): entry is NonNullable<typeof entry> =>
      entry !== null && typeof entry === 'object' && 'provenance' in entry,
  );
  if (measurements.length === 0) return 'real';
  const synthetic = measurements.filter((measurement) => measurement.provenance.synthetic).length;
  if (synthetic === 0) return 'real';
  if (synthetic === measurements.length) return 'synthetic';
  return 'mixed';
}

function validateSelectionInput(requirements: TaskRequirements, policy: SuitabilityPolicy, now: string): void {
  const issues: IssueList = [];
  if (Number.isNaN(Date.parse(now))) issues.push({ path: '$.now', message: 'must be an ISO-8601 timestamp' });
  if (requirements.contract_version !== INTELLIGENCE_CONTRACT_VERSION) {
    issues.push({ path: '$.requirements.contract_version', message: 'incompatible requirements contract' });
  }
  if (policy.contract_version !== INTELLIGENCE_CONTRACT_VERSION) {
    issues.push({ path: '$.policy.contract_version', message: 'incompatible policy contract' });
  }
  finish('SelectionInput', issues);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
