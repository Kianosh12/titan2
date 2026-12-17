/**
 * Versioned suitability policy (M2.5 §5).
 *
 * Every weight, threshold and tie-break rule lives here as data. The selection
 * engine reads a policy and never hard-codes a number, so a score can be
 * reproduced from the policy version that produced it.
 */

import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectNonNegativeNumber,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import { QUALITY_DIMENSIONS, INTELLIGENCE_CONTRACT_VERSION } from './contracts.js';
import type { EvidenceKind, QualityDimension } from './contracts.js';

export const SUITABILITY_POLICY_VERSION = '1.0.0' as const;

export const TIE_BREAK_KEYS = ['evidence_quality', 'cost', 'latency', 'model_id'] as const;
export type TieBreakKey = (typeof TIE_BREAK_KEYS)[number];

export interface SuitabilityPolicy {
  contract_version: string;
  policy_id: string;
  version: string;
  /**
   * Relative weights for capability dimensions. They are normalised by their
   * own sum, so only ratios matter.
   */
  capability_weights: Record<QualityDimension, number>;
  cost_weight: number;
  latency_weight: number;
  reliability_weight: number;
  /**
   * Multiplier applied to a measurement's own confidence by evidence kind.
   * `measured` must stay 1 and `unknown` must stay 0: unknown evidence never
   * earns credit and only measurement earns full credit.
   */
  evidence_kind_weight: Record<EvidenceKind, number>;
  /** Evidence below this confidence is excluded before scoring. */
  min_evidence_confidence: number;
  /** Candidates whose normalised score falls below this are not eligible. */
  minimum_score: number;
  max_evidence_age_ms: number;
  /** Two evaluation values further apart than this are a conflict, not an average. */
  conflict_gap: number;
  /** Bounded boost for task-preferred dimensions (1 means no boost). */
  preference_boost: number;
  cost_reference_usd: number;
  latency_reference_ms: number;
  tie_break: TieBreakKey[];
}

export const DEFAULT_SUITABILITY_POLICY: Readonly<SuitabilityPolicy> = Object.freeze({
  contract_version: INTELLIGENCE_CONTRACT_VERSION,
  policy_id: 'pol_default_suitability',
  version: '1.0.0',
  capability_weights: {
    reasoning: 0.3,
    coding: 0.25,
    mathematics: 0.15,
    research: 0.15,
    tool_use: 0.1,
    structured_output: 0.1,
    multimodal: 0.05,
  },
  cost_weight: 0.1,
  latency_weight: 0.1,
  reliability_weight: 0.1,
  evidence_kind_weight: { measured: 1, inferred: 0.5, declared: 0.25, unknown: 0 },
  min_evidence_confidence: 0.5,
  minimum_score: 0.35,
  max_evidence_age_ms: 180 * 24 * 60 * 60 * 1000,
  conflict_gap: 0.2,
  preference_boost: 1.25,
  cost_reference_usd: 15,
  latency_reference_ms: 4000,
  tie_break: ['evidence_quality', 'cost', 'latency', 'model_id'] as TieBreakKey[],
});

export function validateSuitabilityPolicy(value: unknown): SuitabilityPolicy {
  const issues: IssueList = [];
  if (!expectRecord(issues, value, '$')) {
    finish('SuitabilityPolicy', issues);
    return value as unknown as SuitabilityPolicy;
  }
  const record = value;
  check(
    issues,
    record['contract_version'] === INTELLIGENCE_CONTRACT_VERSION,
    '$.contract_version',
    `must be ${INTELLIGENCE_CONTRACT_VERSION}`,
  );
  expectString(issues, record['policy_id'], '$.policy_id');
  check(issues, typeof record['version'] === 'string' && isVersion(record['version'] as string), '$.version', 'must be a semver string');

  if (expectRecord(issues, record['capability_weights'], '$.capability_weights')) {
    const weights = record['capability_weights'] as Record<string, unknown>;
    let sum = 0;
    for (const dimension of QUALITY_DIMENSIONS) {
      const weight = weights[dimension];
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
        issues.push({ path: `$.capability_weights.${dimension}`, message: 'must be a non-negative finite number' });
      } else {
        sum += weight;
      }
    }
    check(issues, sum > 0, '$.capability_weights', 'at least one dimension weight must exceed 0');
    for (const key of Object.keys(weights)) {
      if (!(QUALITY_DIMENSIONS as readonly string[]).includes(key)) {
        issues.push({ path: `$.capability_weights.${key}`, message: 'unknown capability dimension' });
      }
    }
  }
  for (const key of ['cost_weight', 'latency_weight', 'reliability_weight'] as const) {
    expectNonNegativeNumber(issues, record[key], `$.${key}`);
  }
  const secondary =
    Number(record['cost_weight'] ?? 0) + Number(record['latency_weight'] ?? 0) + Number(record['reliability_weight'] ?? 0);
  check(issues, secondary > 0, '$.cost_weight', 'cost, latency or reliability weight must exceed 0');

  if (expectRecord(issues, record['evidence_kind_weight'], '$.evidence_kind_weight')) {
    const weights = record['evidence_kind_weight'] as Record<string, unknown>;
    for (const kind of ['measured', 'inferred', 'declared', 'unknown'] as const) {
      const weight = weights[kind];
      check(
        issues,
        typeof weight === 'number' && Number.isFinite(weight) && weight >= 0 && weight <= 1,
        `$.evidence_kind_weight.${kind}`,
        'must be within 0..1',
      );
    }
    check(issues, weights['measured'] === 1, '$.evidence_kind_weight.measured', 'measured evidence must carry full weight 1');
    check(issues, weights['unknown'] === 0, '$.evidence_kind_weight.unknown', 'unknown evidence must carry weight 0');
  }
  for (const key of ['min_evidence_confidence', 'minimum_score', 'conflict_gap'] as const) {
    const number = record[key];
    check(
      issues,
      typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1,
      `$.${key}`,
      'must be within 0..1',
    );
  }
  for (const key of ['max_evidence_age_ms', 'cost_reference_usd', 'latency_reference_ms'] as const) {
    const number = record[key];
    check(
      issues,
      typeof number === 'number' && Number.isFinite(number) && number > 0,
      `$.${key}`,
      'must be a positive finite number',
    );
  }
  const boost = record['preference_boost'];
  check(
    issues,
    typeof boost === 'number' && Number.isFinite(boost) && boost >= 1 && boost <= 2,
    '$.preference_boost',
    'must be within 1..2',
  );
  if (expectArray(issues, record['tie_break'], '$.tie_break', { minLength: 1 })) {
    const seen = new Set<string>();
    for (const [index, entry] of (record['tie_break'] as unknown[]).entries()) {
      if (typeof entry !== 'string' || !(TIE_BREAK_KEYS as readonly string[]).includes(entry)) {
        issues.push({ path: `$.tie_break[${index}]`, message: `must be one of: ${TIE_BREAK_KEYS.join(', ')}` });
        continue;
      }
      if (seen.has(entry)) issues.push({ path: `$.tie_break[${index}]`, message: 'duplicate tie-break key' });
      seen.add(entry);
    }
    check(issues, record['tie_break'] !== undefined, '$.tie_break', 'must contain at least one key');
  }
  finish('SuitabilityPolicy', issues);
  return value as unknown as SuitabilityPolicy;
}
