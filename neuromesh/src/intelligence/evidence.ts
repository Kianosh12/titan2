/**
 * Model evaluation evidence (M2.5 §6).
 *
 * A profile's capability value is a claim; an evaluation record is the evidence
 * behind it. Selection trusts a `measured` profile value only when every cited
 * evaluation record exists, is fresh enough and does not contradict a sibling
 * record. Expired, low-confidence or conflicting evidence degrades the value to
 * `unknown` instead of being averaged into a stronger-looking number.
 *
 * `methodology: 'deterministic_fixture'` is synthetic evidence for tests. It is
 * labelled on every resolved value and on every selection result.
 */

import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { assertIdOf } from '../ids.js';
import { INTELLIGENCE_CONTRACT_VERSION, QUALITY_DIMENSIONS } from './contracts.js';
import type { CapabilityMeasurement, CapabilityProvenance, EvidenceKind, QualityDimension } from './contracts.js';
import type { SuitabilityPolicy } from './policy.js';

export const EVALUATION_CONTRACT_VERSION = '1.0.0' as const;

export const EVALUATION_METHODOLOGIES = ['benchmark', 'runtime_observation', 'deterministic_fixture'] as const;
export type EvaluationMethodology = (typeof EVALUATION_METHODOLOGIES)[number];

export const MODEL_CAPABILITY_DIMENSIONS = [...QUALITY_DIMENSIONS, 'context_capacity', 'latency', 'cost'] as const;
export type ModelCapabilityDimension = (typeof MODEL_CAPABILITY_DIMENSIONS)[number];

export const OUTCOME_SCALES = ['ratio_0_1', 'tokens', 'ms', 'usd_per_mtok'] as const;
export type OutcomeScale = (typeof OUTCOME_SCALES)[number];

export interface EvaluationProvenance {
  source: string;
  collected_by: string;
  /** True only for deterministic fixtures; a benchmark or runtime value is never synthetic. */
  synthetic: boolean;
  limitations: string[];
}

export interface EvaluationOutcome {
  metric: string;
  value: number;
  scale: OutcomeScale;
}

export interface ModelEvaluationRecord {
  contract_version: string;
  evaluation_id: string;
  model_id: string;
  model_version: string;
  capability: ModelCapabilityDimension;
  methodology: EvaluationMethodology;
  suite_version: string;
  sample_size: number;
  outcome: EvaluationOutcome;
  observed_at: string;
  confidence: number;
  provenance: EvaluationProvenance;
  expires_at: string | null;
  notes: string[];
}

export const EVIDENCE_EXCLUSION_CODES = [
  'model_mismatch',
  'capability_mismatch',
  'expired',
  'low_confidence',
  'synthetic_excluded',
  'conflict',
  'missing_record',
  'missing_capability',
  'unknown_evidence',
  'untrusted_evidence_id',
] as const;
export type EvidenceExclusionCode = (typeof EVIDENCE_EXCLUSION_CODES)[number];

export interface EvidenceExclusion {
  code: EvidenceExclusionCode;
  evaluation_id: string | null;
  detail: string;
}

export interface ResolvedCapability {
  capability: ModelCapabilityDimension;
  value: number | null;
  kind: EvidenceKind;
  confidence: number;
  evidence_ids: string[];
  observed_at: string | null;
  synthetic: boolean;
  conflicts: string[];
  exclusions: EvidenceExclusion[];
  /** True when a measured value could not be trusted and was degraded to unknown. */
  degraded_from: EvidenceKind | null;
}

export function expectedScale(capability: ModelCapabilityDimension): OutcomeScale {
  switch (capability) {
    case 'context_capacity':
      return 'tokens';
    case 'latency':
      return 'ms';
    case 'cost':
      return 'usd_per_mtok';
    default:
      return 'ratio_0_1';
  }
}

export function validateEvaluationRecord(value: unknown): ModelEvaluationRecord {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('ModelEvaluationRecord', issues);
    return value as unknown as ModelEvaluationRecord;
  }
  const record = value;
  check(
    issues,
    record['contract_version'] === EVALUATION_CONTRACT_VERSION,
    '$.contract_version',
    `must be ${EVALUATION_CONTRACT_VERSION}`,
  );
  if (typeof record['evaluation_id'] === 'string') {
    try {
      assertIdOf('evaluation', record['evaluation_id']);
    } catch (error) {
      issues.push({ path: '$.evaluation_id', message: (error as Error).message });
    }
  } else {
    issues.push({ path: '$.evaluation_id', message: 'must be a string' });
  }
  if (typeof record['model_id'] === 'string') {
    try {
      assertIdOf('model', record['model_id']);
    } catch (error) {
      issues.push({ path: '$.model_id', message: (error as Error).message });
    }
  } else {
    issues.push({ path: '$.model_id', message: 'must be a string' });
  }
  check(issues, typeof record['model_version'] === 'string' && isVersion(record['model_version'] as string), '$.model_version', 'must be a semver string');
  expectEnum(issues, record['capability'], '$.capability', MODEL_CAPABILITY_DIMENSIONS);
  expectEnum(issues, record['methodology'], '$.methodology', EVALUATION_METHODOLOGIES);
  expectString(issues, record['suite_version'], '$.suite_version');
  expectPositiveInteger(issues, record['sample_size'], '$.sample_size');
  expectIsoTimestamp(issues, record['observed_at'], '$.observed_at');
  check(
    issues,
    record['expires_at'] === null || (typeof record['expires_at'] === 'string' && !Number.isNaN(Date.parse(record['expires_at']))),
    '$.expires_at',
    'must be null or an ISO-8601 timestamp',
  );
  check(
    issues,
    typeof record['confidence'] === 'number' && Number.isFinite(record['confidence']) && record['confidence'] >= 0 && record['confidence'] <= 1,
    '$.confidence',
    'must be within 0..1',
  );

  if (expectRecord(issues, record['outcome'], '$.outcome')) {
    const outcome = record['outcome'] as Record<string, unknown>;
    expectString(issues, outcome['metric'], '$.outcome.metric');
    expectEnum(issues, outcome['scale'], '$.outcome.scale', OUTCOME_SCALES);
    check(
      issues,
      typeof outcome['value'] === 'number' && Number.isFinite(outcome['value']) && (outcome['value'] as number) >= 0,
      '$.outcome.value',
      'must be a non-negative finite number',
    );
    if (outcome['scale'] === 'ratio_0_1') {
      check(issues, (outcome['value'] as number) <= 1, '$.outcome.value', 'ratio outcomes must be within 0..1');
    }
    if (typeof record['capability'] === 'string' && (MODEL_CAPABILITY_DIMENSIONS as readonly string[]).includes(record['capability'] as string)) {
      const expected = expectedScale(record['capability'] as ModelCapabilityDimension);
      check(issues, outcome['scale'] === expected, '$.outcome.scale', `capability ${String(record['capability'])} requires scale ${expected}`);
    }
  }

  if (expectRecord(issues, record['provenance'], '$.provenance')) {
    const provenance = record['provenance'] as Record<string, unknown>;
    expectString(issues, provenance['source'], '$.provenance.source');
    expectString(issues, provenance['collected_by'], '$.provenance.collected_by');
    check(issues, typeof provenance['synthetic'] === 'boolean', '$.provenance.synthetic', 'must be a boolean');
    if (expectArray(issues, provenance['limitations'], '$.provenance.limitations')) {
      for (const [index, entry] of (provenance['limitations'] as unknown[]).entries()) {
        expectString(issues, entry, `$.provenance.limitations[${index}]`);
      }
    }
    if (record['methodology'] === 'deterministic_fixture') {
      check(issues, provenance['synthetic'] === true, '$.provenance.synthetic', 'deterministic fixture evidence must be marked synthetic');
    } else if (record['methodology'] === 'benchmark' || record['methodology'] === 'runtime_observation') {
      check(issues, provenance['synthetic'] === false, '$.provenance.synthetic', `${String(record['methodology'])} evidence cannot be synthetic`);
    }
  }
  if (expectArray(issues, record['notes'], '$.notes')) {
    for (const [index, entry] of (record['notes'] as unknown[]).entries()) {
      expectString(issues, entry, `$.notes[${index}]`);
    }
  }
  finish('ModelEvaluationRecord', issues);
  return value as unknown as ModelEvaluationRecord;
}

export interface ResolveOptions {
  model_id: string;
  model_version: string;
  capability: ModelCapabilityDimension;
  /** Optional override; defaults to `Date.parse(at)`. */
  now: string;
  policy: Pick<SuitabilityPolicy, 'max_evidence_age_ms' | 'min_evidence_confidence' | 'conflict_gap'>;
}

function ageExceeded(observedAt: string, now: string, maxAgeMs: number): boolean {
  const observed = Date.parse(observedAt);
  const current = Date.parse(now);
  if (Number.isNaN(observed) || Number.isNaN(current)) return true;
  return current - observed > maxAgeMs;
}

function expired(record: ModelEvaluationRecord, now: string, maxAgeMs: number): boolean {
  if (record.expires_at !== null && Date.parse(record.expires_at) < Date.parse(now)) return true;
  return ageExceeded(record.observed_at, now, maxAgeMs);
}

/**
 * Resolves the trusted value for one model capability from evaluation records.
 * Deterministic: records are sorted by id before aggregation.
 */
export function resolveCapabilityEvidence(
  measurements: readonly CapabilityMeasurement[],
  records: readonly ModelEvaluationRecord[],
  options: ResolveOptions,
): ResolvedCapability {
  const exclusions: EvidenceExclusion[] = [];
  const base = measurements.find((measurement) => measurement.provenance.kind !== 'unknown') ?? measurements[0];
  const unknown: ResolvedCapability = {
    capability: options.capability,
    value: null,
    kind: 'unknown',
    confidence: 0,
    evidence_ids: [],
    observed_at: null,
    synthetic: false,
    conflicts: [],
    exclusions,
    degraded_from: null,
  };

  const measured = measurements.filter((measurement) => measurement.provenance.kind === 'measured');
  if (measured.length === 0) {
    if (base === undefined) {
      exclusions.push({ code: 'missing_capability', evaluation_id: null, detail: `no measurement for ${options.capability}` });
      return unknown;
    }
    if (base.provenance.kind === 'unknown' || base.value === null) {
      exclusions.push({ code: 'unknown_evidence', evaluation_id: null, detail: `${options.capability} is unknown` });
      return unknown;
    }
    return {
      capability: options.capability,
      value: base.value,
      kind: base.provenance.kind,
      confidence: base.confidence,
      evidence_ids: [...base.provenance.evidence_ids],
      observed_at: base.provenance.observed_at,
      synthetic: base.provenance.synthetic,
      conflicts: [],
      exclusions,
      degraded_from: null,
    };
  }

  const citedIds = new Set<string>();
  for (const measurement of measured) {
    for (const id of measurement.provenance.evidence_ids) citedIds.add(id);
  }
  const matching = records
    .filter((record) => citedIds.has(record.evaluation_id))
    .sort((a, b) => (a.evaluation_id < b.evaluation_id ? -1 : a.evaluation_id > b.evaluation_id ? 1 : 0));

  for (const id of [...citedIds].sort()) {
    if (!matching.some((record) => record.evaluation_id === id)) {
      exclusions.push({
        code: 'missing_record',
        evaluation_id: id,
        detail: 'cited evaluation id has no record; a measured value needs its evidence',
      });
    }
  }

  const valid: ModelEvaluationRecord[] = [];
  for (const record of matching) {
    if (record.model_id !== options.model_id || record.model_version !== options.model_version) {
      exclusions.push({ code: 'model_mismatch', evaluation_id: record.evaluation_id, detail: `belongs to ${record.model_id}@${record.model_version}` });
      continue;
    }
    if (record.capability !== options.capability) {
      exclusions.push({ code: 'capability_mismatch', evaluation_id: record.evaluation_id, detail: `measures ${record.capability}` });
      continue;
    }
    if (expired(record, options.now, options.policy.max_evidence_age_ms)) {
      exclusions.push({ code: 'expired', evaluation_id: record.evaluation_id, detail: `observed at ${record.observed_at}, expired relative to ${options.now}` });
      continue;
    }
    if (record.confidence < options.policy.min_evidence_confidence) {
      exclusions.push({ code: 'low_confidence', evaluation_id: record.evaluation_id, detail: `confidence ${record.confidence} below ${options.policy.min_evidence_confidence}` });
      continue;
    }
    valid.push(record);
  }

  if (valid.length === 0) {
    exclusions.push({ code: 'missing_record', evaluation_id: null, detail: `no valid evaluation supports measured ${options.capability}; degraded to unknown` });
    return { ...unknown, degraded_from: 'measured' };
  }

  const values = valid.map((record) => record.outcome.value);
  const spread = Math.max(...values) - Math.min(...values);
  if (spread > options.policy.conflict_gap) {
    const conflicts = valid.map((record) => record.evaluation_id);
    exclusions.push({
      code: 'conflict',
      evaluation_id: null,
      detail: `evaluation values spread ${spread.toFixed(3)} exceeds conflict gap ${options.policy.conflict_gap}`,
    });
    return { ...unknown, conflicts, degraded_from: 'measured' };
  }

  const weight = valid.reduce((sum, record) => sum + record.confidence, 0);
  const value = valid.reduce((sum, record) => sum + record.outcome.value * record.confidence, 0) / weight;
  const confidence = weight / valid.length;
  const latest = [...valid]
    .sort((a, b) => (a.observed_at < b.observed_at ? -1 : a.observed_at > b.observed_at ? 1 : a.evaluation_id < b.evaluation_id ? -1 : 1))
    .at(-1)!;

  return {
    capability: options.capability,
    value,
    kind: 'measured',
    confidence,
    evidence_ids: valid.map((record) => record.evaluation_id),
    observed_at: latest.observed_at,
    synthetic: valid.some((record) => record.provenance.synthetic),
    conflicts: [],
    exclusions,
    degraded_from: null,
  };
}

/** Builds a provenance block for fixture evidence; always synthetic. */
export function syntheticProvenance(
  source: string,
  observedAt: string,
  evidenceIds: string[],
  limitations: string[] = [],
): CapabilityProvenance {
  return {
    kind: 'measured',
    source,
    observed_at: observedAt,
    evidence_ids: [...evidenceIds],
    limitations,
    synthetic: true,
  };
}

export function qualityDimensions(): readonly QualityDimension[] {
  return QUALITY_DIMENSIONS;
}
