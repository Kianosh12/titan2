/**
 * Narrow read-only memory interface for brains and agents (Stage 4).
 *
 * A brain may *read* relevant validated experience for its own scope; it may
 * never write memory, promote a record, or widen its scope through this
 * interface. The view is:
 *
 * - read-only: no capture, evaluate, consolidate or delete path exists here;
 * - scoped: fixed to one brain, mission, team set and domain at construction;
 * - validated-only: candidates, observations and hypotheses never surface;
 * - capped: at most `limit` entries (default 3, ceiling 5), so a prompt cannot
 *   grow with the memory store;
 * - provenance-summarised: each entry names how many source rows and distinct
 *   missions back it, so a caller can see corroboration without trusting it.
 *
 * Ranking is relevance plus the retriever's source-diversity feature. Neither
 * grants trust: admission happened before the record was stored.
 */
import type { MemoryRetriever, MemoryHit } from './retrieval.js';

export const BRAIN_MEMORY_DEFAULT_RESULTS = 3;
export const BRAIN_MEMORY_MAX_RESULTS = 5;

export interface BrainMemoryScope {
  brain_id: string;
  mission_id: string;
  team_ids: string[];
  domain: string;
}

export interface BrainMemoryEntry {
  memory_id: string;
  subject: string;
  statement: string;
  confidence: number;
  lesson_kind: 'strategy' | 'failure' | null;
  independent_sources: number;
  source_missions: string[];
  evidence_ids: string[];
}

export interface BrainMemoryView {
  readonly scope: Readonly<BrainMemoryScope>;
  /** Validated experience relevant to `query`, newest-supported first. */
  relevant(query: string, limit?: number): Promise<BrainMemoryEntry[]>;
}

export interface BrainMemoryViewOptions {
  /** Source missions per entry, for the provenance summary. */
  missionsOf?(memory_id: string): Promise<string[]>;
}

export function createBrainMemoryView(
  retriever: MemoryRetriever,
  scope: BrainMemoryScope,
  options: BrainMemoryViewOptions = {},
): BrainMemoryView {
  const frozen: Readonly<BrainMemoryScope> = Object.freeze({ ...scope, team_ids: [...scope.team_ids] });
  return {
    scope: frozen,
    async relevant(query: string, limit = BRAIN_MEMORY_DEFAULT_RESULTS): Promise<BrainMemoryEntry[]> {
      const cap = Math.min(BRAIN_MEMORY_MAX_RESULTS, Math.max(1, Math.trunc(limit)));
      const result = await retriever.search({
        brain_id: frozen.brain_id,
        mission_id: frozen.mission_id,
        team_ids: frozen.team_ids,
        domain: frozen.domain,
        ...(query.trim() ? { text: query.trim().slice(0, 500) } : {}),
        limit: cap * 3,
        now: new Date().toISOString(),
      });
      const entries: BrainMemoryEntry[] = [];
      for (const hit of result.results) {
        if (!isTrusted(hit)) continue;
        entries.push({
          memory_id: hit.memory_id,
          subject: hit.subject,
          statement: hit.statement,
          confidence: hit.confidence,
          lesson_kind: hit.lesson_kind,
          independent_sources: hit.independent_sources,
          source_missions: options.missionsOf ? [...(await options.missionsOf(hit.memory_id))].sort() : [],
          evidence_ids: [...hit.evidence_ids],
        });
        if (entries.length >= cap) break;
      }
      return entries;
    },
  };
}

function isTrusted(hit: MemoryHit): boolean {
  return hit.lifecycle === 'validated' && hit.validated;
}
