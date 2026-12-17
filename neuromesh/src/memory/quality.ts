/**
 * Phase 6 learning-quality measurement.
 *
 * Only what can be measured is reported: retrieval precision/recall over a
 * labelled set and before/after deltas on explicit metrics. There is no
 * intelligence score, and a higher reward number is never called improvement.
 */
import type { MemoryHit, MemorySearchResult } from './retrieval.js';
import { HierarchyError } from '../hierarchy/errors.js';

export interface RetrievalQuality {
  precision: number;
  recall: number;
  validated_share: number;
  unvalidated_returned: number;
  returned: number;
  relevant: number;
}

export function measureRetrievalQuality(result: MemorySearchResult, relevantIds: readonly string[]): RetrievalQuality {
  const relevant = new Set(relevantIds);
  if (relevant.size === 0) throw new HierarchyError('invalid_contract', 'quality measurement needs a non-empty relevant set');
  const returned = result.results.length;
  const hits = result.results.filter((hit) => relevant.has(hit.memory_id)).length;
  return {
    precision: returned === 0 ? 0 : hits / returned,
    recall: hits / relevant.size,
    validated_share: returned === 0 ? 0 : result.results.filter((hit: MemoryHit) => hit.validated).length / returned,
    unvalidated_returned: result.results.filter((hit) => !hit.validated).length,
    returned,
    relevant: relevant.size,
  };
}

export const LEARNING_METRICS = [
  'retrieval_precision',
  'retrieval_recall',
  'contradictions_preserved',
  'repeated_failures',
  'validated_lessons_used',
] as const;
export type LearningMetric = (typeof LEARNING_METRICS)[number];

export type LearningMetrics = Partial<Record<LearningMetric, number>>;

export interface MetricDelta {
  metric: LearningMetric;
  before: number;
  after: number;
  delta: number;
  direction: 'improved' | 'regressed' | 'unchanged';
  /** A lower value is better for this metric (for example repeated_failures). */
  lower_is_better: boolean;
}

export interface LearningComparison {
  deltas: MetricDelta[];
  verdict: 'improved' | 'regressed' | 'mixed' | 'inconclusive';
  synthetic: true;
  statement: string;
}

const LOWER_IS_BETTER: ReadonlySet<LearningMetric> = new Set(['repeated_failures']);

/**
 * Compare two deterministic measurements. Inputs are synthetic fixtures unless
 * the caller passes real operational measurements, and this function does not
 * and cannot tell which: the statement says so.
 */
export function compareLearningOutcomes(before: LearningMetrics, after: LearningMetrics, samples = 1): LearningComparison {
  if (samples < 1) throw new HierarchyError('invalid_contract', 'a comparison needs at least one sample');
  const deltas: MetricDelta[] = [];
  for (const metric of LEARNING_METRICS) {
    const b = before[metric];
    const a = after[metric];
    if (b === undefined || a === undefined) continue;
    const lowerIsBetter = LOWER_IS_BETTER.has(metric);
    const delta = a - b;
    const direction = delta === 0 ? 'unchanged' : (delta < 0) === lowerIsBetter ? 'improved' : 'regressed';
    deltas.push({ metric, before: b, after: a, delta, direction, lower_is_better: lowerIsBetter });
  }
  const improved = deltas.filter((d) => d.direction === 'improved').length;
  const regressed = deltas.filter((d) => d.direction === 'regressed').length;
  const verdict: LearningComparison['verdict'] =
    samples < 2 ? 'inconclusive' : improved > 0 && regressed === 0 ? 'improved' : regressed > 0 && improved === 0 ? 'regressed' : improved > 0 && regressed > 0 ? 'mixed' : 'inconclusive';
  return {
    deltas,
    verdict,
    synthetic: true,
    statement:
      samples < 2
        ? 'single-sample comparison; not evidence of durable improvement'
        : 'controlled before/after comparison on labelled fixtures; not a claim of general intelligence',
  };
}
