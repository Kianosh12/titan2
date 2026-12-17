/**
 * Bounded retrieval and knowledge-graph traversal (M2.6 §5).
 *
 * Retrieval is a pure scoring function over already-scoped records: no hidden
 * re-ranking service, no unbounded scan, no cross-mission leak. Scoring
 * strategies are pluggable and every result carries the explanation that
 * produced its rank.
 */
import type { KnowledgeRecord, MemoryTier } from './contracts.js';
import { independentSourceCount } from './contracts.js';
import type { LearningMemory, MemoryScope } from './memory.js';

export interface RetrievalQuery extends MemoryScope {
  text?: string;
  tier?: Exclude<MemoryTier, 'working'>;
  state?: KnowledgeRecord['state'];
  subject?: string;
  strategies?: string[];
  limit?: number;
  include_quarantined_claims?: boolean;
  now?: string;
}

export interface ScoringStrategy {
  strategy_id: string;
  capabilities: string[];
  score(record: KnowledgeRecord, query: RetrievalQuery): number;
}

export interface RetrievalResult {
  memory_id: string;
  tier: KnowledgeRecord['tier'];
  state: KnowledgeRecord['state'];
  subject: string;
  statement: string;
  confidence: number;
  uncertainty: number;
  score: number;
  explanation: string;
  evidence_ids: string[];
}

export interface RetrievalResponse {
  results: RetrievalResult[];
  considered: number;
  truncated: boolean;
  strategies: string[];
}

const TOKEN = /[a-z0-9][a-z0-9_-]{1,}/g;

export function tokenize(text: string): string[] {
  return [...text.toLowerCase().matchAll(TOKEN)].map((match) => match[0]).sort();
}

function overlap(a: string[], b: Set<string>): number {
  if (a.length === 0) return 0;
  const hits = a.filter((token) => b.has(token)).length;
  return hits / a.length;
}

export const LEXICAL_STRATEGY: ScoringStrategy = {
  strategy_id: 'lexical_overlap',
  capabilities: ['text_recall'],
  score(record, query) {
    if (!query.text) return 0;
    const queryTokens = new Set(tokenize(query.text));
    const documentTokens = tokenize(`${record.subject} ${record.statement} ${Object.values(record.attributes).join(' ')}`);
    return overlap(documentTokens, queryTokens);
  },
};

export const SUBJECT_STRATEGY: ScoringStrategy = {
  strategy_id: 'subject_match',
  capabilities: ['structured_recall'],
  score(record, query) {
    return query.subject && record.subject === query.subject ? 1 : 0;
  },
};

export const CONFIDENCE_STRATEGY: ScoringStrategy = {
  strategy_id: 'confidence',
  capabilities: ['trust_ranking'],
  score(record) {
    return record.confidence * (1 - record.uncertainty);
  },
};

export const EVIDENCE_STRATEGY: ScoringStrategy = {
  strategy_id: 'evidence_strength',
  capabilities: ['trust_ranking'],
  score(record) {
    if (record.validation) return Math.min(1, record.validation.independent_sources / 3);
    return Math.min(0.5, record.evidence_ids.length / 6);
  },
};

export const RECENCY_STRATEGY: ScoringStrategy = {
  strategy_id: 'recency',
  capabilities: ['temporal_recall'],
  score(record, query) {
    const now = Date.parse(query.now ?? new Date().toISOString());
    const updated = Date.parse(record.updated_at);
    if (Number.isNaN(now) || Number.isNaN(updated)) return 0;
    const age_days = Math.max(0, (now - updated) / 86_400_000);
    return 1 / (1 + age_days / 30);
  },
};

export const DEFAULT_STRATEGIES: ScoringStrategy[] = [
  LEXICAL_STRATEGY,
  SUBJECT_STRATEGY,
  CONFIDENCE_STRATEGY,
  EVIDENCE_STRATEGY,
  RECENCY_STRATEGY,
];

const DEFAULT_WEIGHTS: Record<string, number> = {
  lexical_overlap: 0.35,
  subject_match: 0.2,
  confidence: 0.2,
  evidence_strength: 0.2,
  recency: 0.05,
};

const VISIBLE_STATES: KnowledgeRecord['state'][] = ['validated', 'candidate', 'hypothesis'];

export class RetrievalEngine {
  readonly #memory: LearningMemory;
  readonly #strategies = new Map<string, ScoringStrategy>();

  constructor(memory: LearningMemory, strategies: ScoringStrategy[] = DEFAULT_STRATEGIES) {
    this.#memory = memory;
    for (const strategy of strategies) this.#strategies.set(strategy.strategy_id, strategy);
  }

  register(strategy: ScoringStrategy): void {
    this.#strategies.set(strategy.strategy_id, strategy);
  }

  strategies(): ScoringStrategy[] {
    return [...this.#strategies.values()].sort((a, b) => a.strategy_id.localeCompare(b.strategy_id));
  }

  async search(query: RetrievalQuery): Promise<RetrievalResponse> {
    const policy = this.#memory.policy;
    const limit = Math.min(query.limit ?? 20, policy.retrieval_limit);
    const selected = (query.strategies ?? [...this.#strategies.keys()]).filter((id) => this.#strategies.has(id));
    if (selected.length === 0) throw new Error('retrieval: no known strategy selected');

    const candidates = await this.#memory.list({
      brain_id: query.brain_id,
      ...(query.tier ? { tier: query.tier } : {}),
      ...(query.subject ? { subject: query.subject } : {}),
      limit: policy.retrieval_limit,
    });

    const visible = candidates.filter((record) => {
      if (!this.#memory.visibleIn(record, query)) return false;
      if (query.state) return record.state === query.state;
      return VISIBLE_STATES.includes(record.state);
    });

    const scored = visible.map((record) => {
      const parts: string[] = [];
      let weighted = 0;
      let weightSum = 0;
      for (const id of selected) {
        const strategy = this.#strategies.get(id)!;
        const value = Math.max(0, Math.min(1, strategy.score(record, query)));
        const weight = DEFAULT_WEIGHTS[id] ?? 0.1;
        weighted += value * weight;
        weightSum += weight;
        if (value > 0) parts.push(`${id}=${value.toFixed(3)}`);
      }
      const score = weightSum === 0 ? 0 : weighted / weightSum;
      const independent = record.validation?.independent_sources ?? 0;
      return {
        memory_id: record.memory_id,
        tier: record.tier,
        state: record.state,
        subject: record.subject,
        statement: record.statement,
        confidence: record.confidence,
        uncertainty: record.uncertainty,
        score: Number(score.toFixed(6)),
        explanation:
          `${record.state}; ${record.evidence_ids.length} evidence id(s); ` +
          `${independent} independent source(s); ${parts.length ? parts.join(', ') : 'no strategy matched'}`,
        evidence_ids: [...record.evidence_ids],
      } satisfies RetrievalResult;
    });

    scored.sort((a, b) => (b.score === a.score ? a.memory_id.localeCompare(b.memory_id) : b.score - a.score));
    const truncated = scored.length > limit;
    return { results: scored.slice(0, limit), considered: visible.length, truncated, strategies: selected.sort() };
  }
}

export interface TraversalOptions {
  types?: KnowledgeRecord['relationships'][number]['type'][];
  max_depth?: number;
  max_nodes?: number;
  now?: string;
}

export interface TraversalNode {
  memory_id: string;
  depth: number;
  state: KnowledgeRecord['state'];
  subject: string;
}

export interface TraversalEdge {
  from: string;
  to: string;
  type: KnowledgeRecord['relationships'][number]['type'];
}

export interface TraversalResult {
  nodes: TraversalNode[];
  edges: TraversalEdge[];
  truncated: boolean;
  reason: string | null;
}

/**
 * BFS over the relationship graph. Depth and node count are hard bounds from
 * policy; a node that is tombstoned, out of scope or over the bound is recorded
 * as truncation, not silently followed.
 */
export async function traverseGraph(
  memory: LearningMemory,
  scope: MemoryScope,
  startIds: string[],
  options: TraversalOptions = {},
): Promise<TraversalResult> {
  const policy = memory.policy;
  const maxDepth = Math.min(options.max_depth ?? 2, policy.max_traversal_depth);
  const maxNodes = Math.min(options.max_nodes ?? 50, policy.max_traversal_nodes);
  const types = options.types ? new Set(options.types) : null;

  const nodes: TraversalNode[] = [];
  const edges: TraversalEdge[] = [];
  const seen = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = startIds.map((id) => ({ id, depth: 0 }));
  let truncated = false;
  let reason: string | null = null;

  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next.id)) continue;
    if (next.depth > maxDepth) {
      truncated = true;
      reason = 'max_depth';
      continue;
    }
    if (nodes.length >= maxNodes) {
      truncated = true;
      reason = 'max_nodes';
      break;
    }
    const record = await memory.get(next.id);
    if (!record || !memory.visibleIn(record, scope)) {
      truncated = true;
      reason = reason ?? 'unresolved_or_out_of_scope';
      continue;
    }
    seen.add(next.id);
    nodes.push({ memory_id: record.memory_id, depth: next.depth, state: record.state, subject: record.subject });
    for (const relationship of record.relationships) {
      if (types && !types.has(relationship.type)) continue;
      edges.push({ from: record.memory_id, to: relationship.target_id, type: relationship.type });
      if (!seen.has(relationship.target_id)) queue.push({ id: relationship.target_id, depth: next.depth + 1 });
    }
  }

  nodes.sort((a, b) => (a.depth === b.depth ? a.memory_id.localeCompare(b.memory_id) : a.depth - b.depth));
  edges.sort((a, b) => `${a.from}:${a.to}:${a.type}`.localeCompare(`${b.from}:${b.to}:${b.type}`));
  return { nodes, edges, truncated, reason };
}
