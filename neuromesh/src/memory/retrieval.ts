/**
 * Phase 6 memory retrieval.
 *
 * Retrieval rank is relevance, not truth: every result carries its real
 * lifecycle, stage and validation state, and a low-priority or unvalidated
 * memory is still returned as such. Strategies are replaceable scorers; the
 * priority multiplier only reorders, it never promotes a record's state.
 *
 * Source diversity (`source_diversity`) is one scorer among several: it
 * reorders already-retrievable records and never gates trust, changes a
 * lifecycle or raises confidence. Failure lessons (`attributes.outcome` or
 * `attributes.lesson_kind = 'failure'`) stay retrievable so a later mission can
 * avoid repeating a verified failure.
 */
import { HierarchyError } from '../hierarchy/errors.js';
import {
  RETRIEVABLE_STAGES,
  type MemoryCategory,
  type MemoryLifecyclePolicy,
  type MemoryLifecycleState,
  type MemoryRecordV1,
  type MemoryStage,
} from './contracts.js';
import type { MemoryFabric } from './fabric.js';
import { deriveIndependence } from './provenance.js';

export interface MemoryQuery {
  brain_id: string;
  mission_id: string;
  team_ids?: string[];
  text?: string;
  subject?: string;
  category?: MemoryCategory;
  lifecycle?: MemoryLifecycleState;
  domain?: string;
  attribute?: { key: string; value: string | number | boolean };
  /** Restrict to strategy lessons or to negative experience. */
  lesson_kind?: 'strategy' | 'failure';
  include_unvalidated?: boolean;
  include_superseded?: boolean;
  include_expired?: boolean;
  limit?: number;
  /** Hard ceiling on how many memories one search may read (default 5000). */
  max_scan?: number;
  now: string;
}

export interface MemoryHit {
  memory_id: string;
  category: MemoryCategory;
  stage: MemoryStage;
  lifecycle: MemoryLifecycleState;
  /** True only when the record carries a validation from a non-owner. */
  validated: boolean;
  subject: string;
  statement: string;
  confidence: number;
  uncertainty: number;
  priority: number;
  score: number;
  explanation: string;
  evidence_ids: string[];
  contradictions: string[];
  owner_brain_id: string;
  /** Independent lineage roots derived from source records (0 when none). */
  independent_sources: number;
  /** A negative experience or a learned strategy, for prompt shaping. */
  lesson_kind: 'strategy' | 'failure' | null;
}

export interface MemorySearchResult {
  results: MemoryHit[];
  considered: number;
  truncated: boolean;
  /** Memories actually read from the port for this search. */
  scanned: number;
  /** Memories the port reported at scan start, so a partial scan is visible. */
  total: number;
  strategies: string[];
  /** Same-subject disagreement inside the result set; nothing is merged. */
  contradiction_groups: Array<{ subject: string; memory_ids: string[] }>;
}

export interface MemoryRankContext {
  /**
   * Independent lineage roots for the record, derived from its source rows.
   * A ranking feature only: it never gates eligibility, changes lifecycle or
   * raises confidence.
   */
  independent_sources: number;
}

export interface MemoryRetrievalStrategy {
  id: string;
  version: string;
  score(record: MemoryRecordV1, query: MemoryQuery, context?: MemoryRankContext): number;
}

const MAX_LIMIT = 50;
const DAY_MS = 86_400_000;

export const DEFAULT_RETRIEVAL_SCAN_LIMIT = 5000;

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'are', 'was', 'not', 'but', 'its']);

function tokens(text: string | undefined): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length >= 3 && !STOPWORDS.has(token));
}

export const LEXICAL_STRATEGY: MemoryRetrievalStrategy = {
  id: 'lexical_overlap',
  version: '1.0.0',
  score(record, query) {
    const want = new Set(tokens(query.text));
    if (want.size === 0) return 0;
    const have = new Set([...tokens(record.subject), ...tokens(record.statement)]);
    let hit = 0;
    for (const token of want) if (have.has(token)) hit += 1;
    return hit / want.size;
  },
};

export const SUBJECT_STRATEGY: MemoryRetrievalStrategy = {
  id: 'subject_match',
  version: '1.0.0',
  score(record, query) {
    if (!query.subject) return 0;
    return record.subject === query.subject ? 1 : 0;
  },
};

export const ATTRIBUTE_STRATEGY: MemoryRetrievalStrategy = {
  id: 'attribute_match',
  version: '1.0.0',
  score(record, query) {
    if (!query.attribute) return 0;
    return record.attributes[query.attribute.key] === query.attribute.value ? 1 : 0;
  },
};

export const RECENCY_STRATEGY: MemoryRetrievalStrategy = {
  id: 'recency',
  version: '1.0.0',
  score(record, query) {
    const age = Math.max(0, Date.parse(query.now) - Date.parse(record.created_at));
    if (Number.isNaN(age)) return 0;
    return 1 / (1 + age / DAY_MS);
  },
};

export const EVIDENCE_QUALITY_STRATEGY: MemoryRetrievalStrategy = {
  id: 'evidence_quality',
  version: '1.0.0',
  score(record) {
    const distinct = new Set(record.evidence_ids).size;
    return Math.min(1, distinct / 3);
  },
};

export const RELIABILITY_STRATEGY: MemoryRetrievalStrategy = {
  id: 'reliability',
  version: '1.0.0',
  score(record) {
    if (!record.validation) return 0;
    return Math.min(1, record.validation.independent_sources / 3) * record.validation.confidence;
  },
};

export const UNCERTAINTY_STRATEGY: MemoryRetrievalStrategy = {
  id: 'uncertainty',
  version: '1.0.0',
  score(record) {
    return 1 - record.uncertainty;
  },
};

/**
 * Diversity ranks corroboration, it does not grant trust: a record only
 * reaches this scorer when it is already retrievable, and its lifecycle,
 * confidence and validation stay exactly as stored.
 */
export const SOURCE_DIVERSITY_STRATEGY: MemoryRetrievalStrategy = {
  id: 'source_diversity',
  version: '1.0.0',
  score(_record, _query, context) {
    return Math.min(1, (context?.independent_sources ?? 0) / 3);
  },
};

export const DEFAULT_MEMORY_STRATEGIES: readonly MemoryRetrievalStrategy[] = [
  LEXICAL_STRATEGY,
  SUBJECT_STRATEGY,
  ATTRIBUTE_STRATEGY,
  RECENCY_STRATEGY,
  EVIDENCE_QUALITY_STRATEGY,
  RELIABILITY_STRATEGY,
  UNCERTAINTY_STRATEGY,
  SOURCE_DIVERSITY_STRATEGY,
];

export function effectivePriority(record: MemoryRecordV1, now: string, policy: MemoryLifecyclePolicy): number {
  const last = record.retrieval.last_used_at ?? record.created_at;
  const ageDays = Math.max(0, (Date.parse(now) - Date.parse(last)) / DAY_MS);
  if (Number.isNaN(ageDays)) return record.retrieval.priority;
  return Math.max(policy.priority_floor, record.retrieval.priority - policy.priority_decay_per_day * ageDays);
}

export class MemoryRetriever {
  readonly #fabric: MemoryFabric;
  readonly #strategies = new Map<string, MemoryRetrievalStrategy>();

  constructor(fabric: MemoryFabric, strategies: readonly MemoryRetrievalStrategy[] = DEFAULT_MEMORY_STRATEGIES) {
    this.#fabric = fabric;
    for (const strategy of strategies) this.register(strategy);
  }

  register(strategy: MemoryRetrievalStrategy): void {
    if (!strategy.id || !strategy.version) throw new HierarchyError('invalid_contract', 'retrieval strategy needs id and version');
    this.#strategies.set(`${strategy.id}@${strategy.version}`, strategy);
  }

  get strategies(): string[] {
    return [...this.#strategies.keys()];
  }

  async search(query: MemoryQuery): Promise<MemorySearchResult> {
    const limit = Math.min(MAX_LIMIT, Math.max(1, query.limit ?? 10));
    const maxScan = query.max_scan ?? DEFAULT_RETRIEVAL_SCAN_LIMIT;
    if (!Number.isInteger(maxScan) || maxScan < 1) {
      throw new HierarchyError('invalid_contract', `memory scan ceiling must be a positive integer, got ${String(maxScan)}`);
    }
    const total = await this.#fabric.count({});
    if (total > maxScan) {
      // Refusing beats returning the first maxScan records as if they were the
      // whole answer: a ranking built from a prefix is silently wrong.
      throw new HierarchyError(
        'limit_exceeded',
        `retrieval would scan ${total} memories, above the ${maxScan} ceiling; narrow the query or raise max_scan`,
        { count: total, max_scan: maxScan },
      );
    }
    const candidates: MemoryRecordV1[] = [];
    let scanned = 0;
    let cursor: string | null = null;
    do {
      const page = await this.#fabric.listPage({}, cursor);
      if (page.next_cursor !== null && page.next_cursor === cursor) {
        throw new HierarchyError('recovery_rejected', `memory port returned a non-advancing cursor at ${cursor}`);
      }
      cursor = page.next_cursor;
      for (const record of page.records) {
        scanned += 1;
        if (this.#eligible(record, query)) candidates.push(record);
      }
      if (scanned > maxScan) {
        throw new HierarchyError('limit_exceeded', `retrieval read ${scanned} memories, above the ${maxScan} ceiling`, { count: scanned, max_scan: maxScan });
      }
    } while (cursor !== null);
    const diversity = await this.#diversity(candidates);
    const scored: Array<{ record: MemoryRecordV1; score: number; explanation: string }> = [];
    const strategies = [...this.#strategies.values()];
    for (const record of candidates) {
      const context: MemoryRankContext = { independent_sources: diversity.get(record.memory_id) ?? 0 };
      const contributions: Array<{ id: string; value: number }> = [];
      for (const strategy of strategies) {
        const value = clamp(strategy.score(record, query, context));
        if (value > 0) contributions.push({ id: strategy.id, value });
      }
      const base = contributions.length === 0 ? 0 : contributions.reduce((sum, c) => sum + c.value, 0) / strategies.length;
      const priority = effectivePriority(record, query.now, this.#fabric.policy);
      const score = base * (0.5 + 0.5 * priority);
      if (score <= 0) continue;
      const top = contributions
        .sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1))
        .slice(0, 2)
        .map((c) => `${c.id}=${c.value.toFixed(2)}`)
        .join(', ');
      scored.push({
        record,
        score,
        explanation: `${record.lifecycle}; priority ${priority.toFixed(2)}; ${top || 'no textual match'}`,
      });
    }
    scored.sort((a, b) => b.score - a.score || (a.record.memory_id < b.record.memory_id ? -1 : 1));
    const results = scored
      .slice(0, limit)
      .map((entry) => this.#toHit(entry.record, entry.score, entry.explanation, query, diversity.get(entry.record.memory_id) ?? 0));
    return {
      results,
      considered: candidates.length,
      truncated: scored.length > results.length,
      scanned,
      total,
      strategies: strategies.map((s) => `${s.id}@${s.version}`),
      contradiction_groups: groupContradictions(results),
    };
  }

  #eligible(record: MemoryRecordV1, query: MemoryQuery): boolean {
    if (record.lifecycle === 'archived' || record.lifecycle === 'rejected') return false;
    if (!RETRIEVABLE_STAGES.includes(record.stage)) return false;
    if (record.stage === 'expired' && !query.include_expired) return false;
    if (record.lifecycle === 'superseded' && !query.include_superseded) return false;
    if (query.category && record.category !== query.category) return false;
    if (query.subject && record.subject !== query.subject) return false;
    if (query.domain && !record.scope.domains.includes(query.domain)) return false;
    if (query.lesson_kind && lessonKind(record) !== query.lesson_kind) return false;
    return this.#visible(record, query);
  }

  /** Derived independence per candidate, read once per search from source rows. */
  async #diversity(records: readonly MemoryRecordV1[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const record of records) {
      const sources = await this.#fabric.sources(record.memory_id);
      if (sources.length === 0) continue;
      const report = deriveIndependence(sources, {
        owner_brain_id: record.owner_brain_id,
        owner_mission_id: record.mission_id,
        ...(record.validation ? { validator_id: record.validation.validator_id } : {}),
      });
      out.set(record.memory_id, report.independent_sources);
    }
    return out;
  }

  #visible(record: MemoryRecordV1, query: MemoryQuery): boolean {
    if (record.category === 'working') return record.owner_brain_id === query.brain_id;
    switch (record.scope.share) {
      case 'global':
        return true;
      case 'mission':
        return record.mission_id === query.mission_id;
      case 'team':
        return record.owner_brain_id === query.brain_id || record.scope.team_ids.some((id) => query.team_ids?.includes(id));
      case 'brain':
      default:
        return record.owner_brain_id === query.brain_id;
    }
  }

  #toHit(record: MemoryRecordV1, score: number, explanation: string, query: MemoryQuery, independentSources: number): MemoryHit {
    return {
      memory_id: record.memory_id,
      category: record.category,
      stage: record.stage,
      lifecycle: record.lifecycle,
      validated: record.validation !== null && record.validation.validator_id !== record.owner_brain_id,
      subject: record.subject,
      statement: record.statement,
      confidence: record.confidence,
      uncertainty: record.uncertainty,
      priority: effectivePriority(record, query.now, this.#fabric.policy),
      score,
      explanation,
      evidence_ids: [...record.evidence_ids],
      contradictions: [...record.contradictions],
      owner_brain_id: record.owner_brain_id,
      independent_sources: independentSources,
      lesson_kind: lessonKind(record),
    };
  }
}

function lessonKind(record: MemoryRecordV1): 'strategy' | 'failure' | null {
  const declared = record.attributes.lesson_kind;
  if (declared === 'failure' || declared === 'strategy') return declared;
  if (record.attributes.outcome === 'failure') return 'failure';
  return null;
}

function groupContradictions(hits: MemoryHit[]): Array<{ subject: string; memory_ids: string[] }> {
  const bySubject = new Map<string, MemoryHit[]>();
  for (const hit of hits) {
    const bucket = bySubject.get(hit.subject) ?? [];
    bucket.push(hit);
    bySubject.set(hit.subject, bucket);
  }
  const groups: Array<{ subject: string; memory_ids: string[] }> = [];
  for (const [subject, bucket] of [...bySubject.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const statements = new Set(bucket.map((hit) => hit.statement));
    if (statements.size > 1) groups.push({ subject, memory_ids: bucket.map((hit) => hit.memory_id) });
  }
  return groups;
}

function clamp(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}
