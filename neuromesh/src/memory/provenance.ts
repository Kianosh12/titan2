/**
 * Phase 6 memory provenance sources (Stage 4).
 *
 * `provenance.sources` on a record says where a claim came from; it does not
 * say whether two claims are independent. This module adds the missing lineage
 * layer: one append-only row per (memory_id, revision, source_digest) that
 * names the producing agent, model, provider and mission, and the *root*
 * artifact the source derives from.
 *
 * Independence is then derived, never claimed:
 *
 * 1. A source produced by the record's owner or by the validator is not
 *    corroboration of the owner's own claim (`self_sources`).
 * 2. Every source that derives from the same root counts once, no matter how
 *    many tasks, URLs or documents cite it (`shared_roots`).
 * 3. Repeated output from one producer under one root is one derivation
 *    (`duplicate_producers`).
 * 4. A root whose sources all come from the record's own mission and a single
 *    producer is a correlated derivation, not an independent one
 *    (`correlated_roots`). A mission cannot corroborate itself.
 *
 * The result is a count of *independent roots*, and root count is a ranking
 * feature only: it never raises trust, lifecycle or confidence on its own.
 */
import { HierarchyError } from '../hierarchy/errors.js';
import { MEMORY_LIMITS } from './contracts.js';

export const MEMORY_SOURCE_KINDS = [
  'mission-request',
  'task-artifact',
  'document',
  'url',
  'dataset',
  'test-run',
  'human-note',
  'model-output',
  'external-api',
] as const;
export type MemorySourceKind = (typeof MEMORY_SOURCE_KINDS)[number];

export const MEMORY_PRODUCER_KINDS = ['agent', 'team', 'brain', 'human', 'verifier', 'tool'] as const;
export type MemoryProducerKind = (typeof MEMORY_PRODUCER_KINDS)[number];

/** One cited origin of a memory revision. */
export interface MemorySourceV1 {
  memory_id: string;
  revision: number;
  /** Identity of the cited artifact; equal digests are the same source. */
  source_digest: string;
  /** Lineage root; a source derived from another shares that ancestor's root. */
  root_digest: string;
  kind: MemorySourceKind;
  /** Task id, URL, path or row id the source points at. */
  ref: string;
  producer_kind: MemoryProducerKind;
  /** Agent, team or brain that produced the source. */
  producer_id: string;
  model_id: string | null;
  provider: string | null;
  mission_id: string;
  task_id: string | null;
  observed_at: string;
}

export type MemorySourceInput = Omit<MemorySourceV1, 'memory_id' | 'revision'>;

export interface IndependenceContext {
  owner_brain_id: string;
  owner_mission_id: string;
  validator_id?: string | undefined;
  /** Digests that must not corroborate (contradicted or rejected evidence). */
  excluded_digests?: readonly string[] | undefined;
}

export interface IndependenceRoot {
  root_digest: string;
  digests: string[];
  missions: string[];
  producers: string[];
  independent: boolean;
  reason: string | null;
}

export interface IndependenceReport {
  basis: 'derived';
  independent_sources: number;
  distinct_missions: number;
  roots: IndependenceRoot[];
  shared_roots: Array<{ root_digest: string; digests: string[] }>;
  correlated_roots: string[];
  self_sources: string[];
  duplicate_producers: Array<{ producer_id: string; digests: string[] }>;
  excluded_sources: string[];
  reasons: string[];
}

const DIGEST_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

/**
 * Stable identity of a cited origin. `scope` (the producing mission) is part
 * of the digest because ids such as `task:t1` are only unique inside a
 * mission; without it, two missions' `t1` would be one source.
 */
export function sourceDigest(kind: MemorySourceKind, ref: string, scope?: string | null): string {
  const input = `${kind}|${(scope ?? '').trim().toLowerCase()}|${ref.trim().toLowerCase()}`;
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0;
  return `src_${hash.toString(16).padStart(8, '0')}`;
}

export function rootDigest(ref: string): string {
  const input = ref.trim().toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return `rt_${hash.toString(16).padStart(8, '0')}`;
}

export function validateMemorySource(value: unknown): MemorySourceV1 {
  if (typeof value !== 'object' || value === null) throw new HierarchyError('invalid_contract', 'memory source must be an object');
  const source = value as Partial<MemorySourceV1>;
  if (typeof source.memory_id !== 'string' || !/^mry_[A-Za-z0-9._:-]{1,80}$/.test(source.memory_id)) {
    throw new HierarchyError('invalid_contract', '$.memory_id must match mry_<name>');
  }
  if (!Number.isInteger(source.revision) || (source.revision as number) < 1) {
    throw new HierarchyError('invalid_contract', '$.revision must be a positive integer');
  }
  for (const field of ['source_digest', 'root_digest'] as const) {
    if (typeof source[field] !== 'string' || !DIGEST_PATTERN.test(source[field] as string)) {
      throw new HierarchyError('invalid_contract', `$.${field} must be a stable digest`);
    }
  }
  if (!MEMORY_SOURCE_KINDS.includes(source.kind as MemorySourceKind)) {
    throw new HierarchyError('invalid_contract', '$.kind is unknown');
  }
  if (!MEMORY_PRODUCER_KINDS.includes(source.producer_kind as MemoryProducerKind)) {
    throw new HierarchyError('invalid_contract', '$.producer_kind is unknown');
  }
  if (typeof source.ref !== 'string' || !source.ref.trim() || source.ref.length > 500) {
    throw new HierarchyError('invalid_contract', '$.ref must be a non-empty string of at most 500 characters');
  }
  if (typeof source.producer_id !== 'string' || !source.producer_id.trim()) {
    throw new HierarchyError('invalid_contract', '$.producer_id is required');
  }
  if (typeof source.mission_id !== 'string' || !source.mission_id.trim()) {
    throw new HierarchyError('invalid_contract', '$.mission_id is required');
  }
  if (source.model_id !== null && typeof source.model_id !== 'string') {
    throw new HierarchyError('invalid_contract', '$.model_id must be a string or null');
  }
  if (source.provider !== null && typeof source.provider !== 'string') {
    throw new HierarchyError('invalid_contract', '$.provider must be a string or null');
  }
  if (source.task_id !== null && typeof source.task_id !== 'string') {
    throw new HierarchyError('invalid_contract', '$.task_id must be a string or null');
  }
  if (typeof source.observed_at !== 'string' || Number.isNaN(Date.parse(source.observed_at))) {
    throw new HierarchyError('invalid_contract', '$.observed_at must be an ISO timestamp');
  }
  return source as MemorySourceV1;
}

/**
 * Derive independence from source lineage. Pure: same sources and context give
 * the same report, so replay and re-derivation cannot drift.
 */
export function deriveIndependence(
  sources: readonly MemorySourceV1[],
  context: IndependenceContext,
): IndependenceReport {
  if (!context.owner_brain_id) throw new HierarchyError('invalid_contract', 'independence needs the record owner');
  if (!context.owner_mission_id) throw new HierarchyError('invalid_contract', 'independence needs the owner mission');
  const excluded = new Set(context.excluded_digests ?? []);
  const self_sources: string[] = [];
  const excluded_sources: string[] = [];
  const usable: MemorySourceV1[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    const key = `${source.revision}#${source.source_digest}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (excluded.has(source.source_digest) || excluded.has(source.root_digest)) {
      excluded_sources.push(source.source_digest);
      continue;
    }
    if (source.producer_id === context.owner_brain_id || source.producer_id === context.validator_id) {
      self_sources.push(source.source_digest);
      continue;
    }
    usable.push(source);
  }

  const byRoot = new Map<string, MemorySourceV1[]>();
  for (const source of usable) {
    const group = byRoot.get(source.root_digest) ?? [];
    group.push(source);
    byRoot.set(source.root_digest, group);
  }

  const roots: IndependenceRoot[] = [];
  const shared_roots: Array<{ root_digest: string; digests: string[] }> = [];
  const correlated_roots: string[] = [];
  const reasons: string[] = [];
  const producersByDigest = new Map<string, string[]>();

  for (const [root, group] of [...byRoot.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const digests = [...new Set(group.map((source) => source.source_digest))].sort();
    const missions = [...new Set(group.map((source) => source.mission_id))].sort();
    const producers = [...new Set(group.map((source) => source.producer_id))].sort();
    for (const source of group) {
      const list = producersByDigest.get(source.producer_id) ?? [];
      if (!list.includes(source.source_digest)) list.push(source.source_digest);
      producersByDigest.set(source.producer_id, list);
    }
    if (digests.length > 1) shared_roots.push({ root_digest: root, digests });

    const ownMissionOnly = missions.every((mission) => mission === context.owner_mission_id);
    roots.push({
      root_digest: root,
      digests,
      missions,
      producers,
      independent: true,
      reason: ownMissionOnly ? 'origin: derives from the owner mission' : null,
    });
  }

  // A mission cannot corroborate itself: without at least one root produced
  // outside the owner mission, every root is a correlated derivation and the
  // independent count is zero, however many tasks or artifacts cite it.
  const externalRoots = roots.filter((root) => root.missions.some((mission) => mission !== context.owner_mission_id));
  for (const root of roots) {
    root.independent = externalRoots.length > 0;
    if (externalRoots.length === 0) {
      root.reason = 'correlated: owner mission is the only lineage';
      correlated_roots.push(root.root_digest);
      reasons.push(`${root.root_digest}: correlated: owner mission is the only lineage`);
    }
  }
  const independentRoots = roots.filter((root) => root.independent);
  const independentMissions = new Set(independentRoots.flatMap((root) => root.missions));
  // Roots are lineage; missions are the actors behind them. Corroboration is
  // the weaker of the two, so two artifacts from one mission count once and
  // one artifact cited by two missions counts once.
  const independentSources = Math.min(independentRoots.length, independentMissions.size);
  const duplicate_producers = [...producersByDigest.entries()]
    .filter(([, digests]) => digests.length > 1)
    .map(([producer_id, digests]) => ({ producer_id, digests: [...digests].sort() }))
    .sort((a, b) => (a.producer_id < b.producer_id ? -1 : 1));

  if (independentRoots.length === 0) reasons.push('no independent root: every source is self-produced, excluded or correlated');
  if (independentRoots.length > 0 && independentRoots.length < 2) reasons.push('single independent root: corroboration needs a second lineage');

  return {
    basis: 'derived',
    independent_sources: independentSources,
    distinct_missions: independentMissions.size,
    roots,
    shared_roots,
    correlated_roots,
    self_sources,
    duplicate_producers,
    excluded_sources,
    reasons,
  };
}

/** A source input is valid when it survives the record-level validation. */
export function validateSourceInput(value: unknown): MemorySourceInput {
  const source = value as Partial<MemorySourceV1>;
  if (typeof source !== 'object' || source === null) throw new HierarchyError('invalid_contract', 'memory source must be an object');
  validateMemorySource({
    memory_id: 'mry_probe',
    revision: 1,
    source_digest: source.source_digest,
    root_digest: source.root_digest,
    kind: source.kind,
    ref: source.ref,
    producer_kind: source.producer_kind,
    producer_id: source.producer_id,
    model_id: source.model_id ?? null,
    provider: source.provider ?? null,
    mission_id: source.mission_id,
    task_id: source.task_id ?? null,
    observed_at: source.observed_at,
  });
  return {
    source_digest: source.source_digest as string,
    root_digest: source.root_digest as string,
    kind: source.kind as MemorySourceKind,
    ref: source.ref as string,
    producer_kind: source.producer_kind as MemoryProducerKind,
    producer_id: source.producer_id as string,
    model_id: source.model_id ?? null,
    provider: source.provider ?? null,
    mission_id: source.mission_id as string,
    task_id: source.task_id ?? null,
    observed_at: source.observed_at as string,
  };
}

/** Sources are bounded by the same evidence ceiling as the record they cite. */
export function validateSourceSet(sources: readonly MemorySourceInput[]): void {
  if (sources.length > MEMORY_LIMITS.max_evidence) {
    throw new HierarchyError('limit_exceeded', `sources exceed ${MEMORY_LIMITS.max_evidence}`);
  }
}
