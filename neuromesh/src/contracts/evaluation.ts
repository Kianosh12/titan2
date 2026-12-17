import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectRecord, expectString, finish } from '../validation.js';
import type { EvaluationId, EvidenceId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions } from './common.js';
import type { EvidenceLevel } from './evidence.js';
import { EVIDENCE_LEVELS } from './evidence.js';

export const MEASURE_KINDS = ['binary', 'score', 'ratio'] as const;
export type MeasureKind = (typeof MEASURE_KINDS)[number];

export interface EvaluationCriterion {
  criterion_id: string;
  description: string;
  measure: MeasureKind;
  threshold: number;
  weight: number;
  required_evidence: EvidenceLevel;
}

export function validateCriteria(issues: IssueList, value: unknown, path: string, minimum = 1): void {
  if (!expectArray(issues, value, path, { minLength: minimum })) return;
  for (const [index, criterion] of value.entries()) {
    const at = `${path}[${index}]`;
    if (!expectRecord(issues, criterion, at)) continue;
    const c = criterion as Partial<EvaluationCriterion>;
    expectString(issues, c.criterion_id, `${at}.criterion_id`);
    expectString(issues, c.description, `${at}.description`);
    if (!c.measure || !MEASURE_KINDS.includes(c.measure)) {
      issues.push({ path: `${at}.measure`, message: `must be one of: ${MEASURE_KINDS.join(', ')}` });
    }
    if (typeof c.threshold !== 'number' || !Number.isFinite(c.threshold) || c.threshold < 0) {
      issues.push({ path: `${at}.threshold`, message: 'must be a non-negative finite number' });
    }
    if (typeof c.weight !== 'number' || !Number.isFinite(c.weight) || c.weight < 0) {
      issues.push({ path: `${at}.weight`, message: 'must be a non-negative finite number' });
    }
    if (!c.required_evidence || !EVIDENCE_LEVELS.includes(c.required_evidence)) {
      issues.push({ path: `${at}.required_evidence`, message: `must be one of: ${EVIDENCE_LEVELS.join(', ')}` });
    }
  }
}

export interface CriterionScore {
  criterion_id: string;
  achieved: number;
  passed: boolean;
  evidence_ids: EvidenceId[];
}

export interface EvaluationResult {
  evaluation_id: EvaluationId;
  subject_id: string;
  scores: CriterionScore[];
  weighted_score: number;
  passed: boolean;
  extensions?: Extensions;
}

export interface RewardComponent {
  name: string;
  value: number;
  weight: number;
}

export interface RewardSignal {
  reward_id: string;
  value: number;
  components: RewardComponent[];
  source: 'human' | 'evaluator' | 'runtime' | 'simulation';
  evidence_ids: EvidenceId[];
  extensions?: Extensions;
}

/** Pure scoring: every criterion that appears in the result must exist and pass. */
export function evaluate(criteria: readonly EvaluationCriterion[], result: EvaluationResult): boolean {
  const byId = new Map(criteria.map((criterion) => [criterion.criterion_id, criterion]));
  let totalWeight = 0;
  let weighted = 0;
  let allPassed = result.scores.length > 0;
  for (const score of result.scores) {
    const criterion = byId.get(score.criterion_id);
    if (!criterion) {
      allPassed = false;
      continue;
    }
    totalWeight += criterion.weight;
    weighted += score.achieved * criterion.weight;
    if (!score.passed) allPassed = false;
  }
  return allPassed && totalWeight > 0 && weighted / totalWeight >= 0;
}

export function validateEvaluationResult(value: unknown): EvaluationResult {
  const issues: IssueList = [];
  const result = (expectRecord(issues, value, '$') ? value : {}) as Partial<EvaluationResult>;
  try {
    expectString(issues, result.evaluation_id, '$.evaluation_id');
    if (typeof result.evaluation_id === 'string') {
      try {
        assertIdOf('evaluation', result.evaluation_id);
      } catch (error) {
        issues.push({ path: '$.evaluation_id', message: (error as Error).message });
      }
    }
    expectString(issues, result.subject_id, '$.subject_id');
    if (expectArray(issues, result.scores, '$.scores')) {
      result.scores!.forEach((score, index) => {
        const at = `$.scores[${index}]`;
        if (!expectRecord(issues, score, at)) return;
        expectString(issues, score.criterion_id, `${at}.criterion_id`);
        check(issues, typeof score.achieved === 'number', `${at}.achieved`, 'must be a number');
        check(issues, typeof score.passed === 'boolean', `${at}.passed`, 'must be a boolean');
      });
    }
    if (typeof result.weighted_score !== 'number' || !Number.isFinite(result.weighted_score)) {
      issues.push({ path: '$.weighted_score', message: 'must be a finite number' });
    }
    check(issues, typeof result.passed === 'boolean', '$.passed', 'must be a boolean');
  } finally {
    finish('EvaluationResult', issues);
  }
  return result as EvaluationResult;
}

export function validateRewardSignal(value: unknown): RewardSignal {
  const issues: IssueList = [];
  const reward = (expectRecord(issues, value, '$') ? value : {}) as Partial<RewardSignal>;
  try {
    expectString(issues, reward.reward_id, '$.reward_id');
    if (typeof reward.value !== 'number' || reward.value < -1 || reward.value > 1) {
      issues.push({ path: '$.value', message: 'must be a number in [-1, 1]' });
    }
    if (expectArray(issues, reward.components, '$.components')) {
      reward.components!.forEach((component, index) => {
        const at = `$.components[${index}]`;
        if (!expectRecord(issues, component, at)) return;
        expectString(issues, component.name, `${at}.name`);
        check(issues, typeof component.value === 'number', `${at}.value`, 'must be a number');
        check(issues, typeof component.weight === 'number', `${at}.weight`, 'must be a number');
      });
    }
    expectEnum(issues, reward.source, '$.source', ['human', 'evaluator', 'runtime', 'simulation']);
    if (expectArray(issues, reward.evidence_ids, '$.evidence_ids', { minLength: 1 })) {
      reward.evidence_ids!.forEach((id, index) => expectString(issues, id, `$.evidence_ids[${index}]`));
    }
  } finally {
    finish('RewardSignal', issues);
  }
  return reward as RewardSignal;
}
