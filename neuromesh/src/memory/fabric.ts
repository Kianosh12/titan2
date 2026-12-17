/**
 * Phase 6 memory fabric.
 *
 * One append-only, revisioned store owns every memory category. Lifecycle
 * transitions are forward-only (a stored or used record can never become
 * validated by itself), CAS guards every revision, and removal always leaves
 * audit evidence behind: a tombstone for governed deletion, an archived
 * revision for retention or expiry.
 */
import type { Provenance } from '../contracts/common.js';
import type { MemoryRelationship } from '../learning/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';
import {
  DEFAULT_MEMORY_POLICY,
  MEMORY_CONTRACT_VERSION,
  MEMORY_LIMITS,
  memoryContentDigest,
  normalizeStatement,
  validateMemoryRecord,
  type MemoryCategory,
  type MemoryLifecyclePolicy,
  type MemoryLifecycleState,
  type MemoryRecordV1,
  type MemoryStage,
  type MemoryTombstoneV1,
  type MemoryValidationV1,
  type MemoryScopeV1,
  type ShareScope,
} from './contracts.js';
import {
  deriveIndependence,
  validateSourceInput,
  validateSourceSet,
  type IndependenceContext,
  type IndependenceReport,
  type MemorySourceInput,
  type MemorySourceV1,
} from './provenance.js';
export type { IndependenceReport, MemorySourceInput, MemorySourceV1 } from './provenance.js';

export interface MemoryFilter {
  category?: MemoryCategory;
  lifecycle?: MemoryLifecycleState;
  stage?: MemoryStage;
  owner_brain_id?: string;
  mission_id?: string;
  subject?: string;
  include_tombstoned?: boolean;
  limit?: number;
}

/** One page of a keyset listing. `next_cursor` is the memory id of the last row. */
export interface MemoryPage {
  records: MemoryRecordV1[];
  /** Cursor for the following page; null when this page is the last one. */
  next_cursor: string | null;
  /** Rows matching the filter across all pages, measured when this page was read. */
  total: number;
}

/** Rows per page unless a filter asks for another size. */
export const MEMORY_PAGE_SIZE = 100;

const MEMORY_ID = /^mry_[A-Za-z0-9._:-]{1,80}$/;

/**
 * A cursor is the last memory id of the previous page. Keyset paging on the
 * unique, immutable ordering key means a revision appended between pages never
 * duplicates or skips a record, and a record removed between pages cannot
 * shift the rest of the listing (unlike an offset).
 */
export function validateMemoryCursor(cursor: string): string {
  if (typeof cursor !== 'string' || !MEMORY_ID.test(cursor)) {
    throw new HierarchyError('invalid_contract', `memory cursor must be the last memory id, got ${JSON.stringify(cursor).slice(0, 40)}`);
  }
  return cursor;
}

/** Page size from an optional filter limit; a limit is a cap, never a silent default. */
export function memoryPageSize(limit: number | undefined): number {
  if (limit === undefined) return MEMORY_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new HierarchyError('invalid_contract', `memory page size must be a positive integer, got ${String(limit)}`);
  }
  return Math.min(limit, 1000);
}

/** The storage port. Both the process-local and any durable adapter implement it. */
export interface MemoryPort {
  append(record: MemoryRecordV1, expected_revision: number): Promise<'created' | 'revision_conflict'>;
  get(memory_id: string): Promise<MemoryRecordV1 | null>;
  /**
   * Complete listing: every matching record when the filter carries no limit,
   * one page of at most `filter.limit` rows when it does. A durable port pages
   * internally, so this never silently stops at a fixed default.
   */
  list(filter?: MemoryFilter): Promise<MemoryRecordV1[]>;
  /** Explicit paging; `filter.limit` becomes the page size, never a result cap. */
  listPage(filter?: MemoryFilter, cursor?: string | null): Promise<MemoryPage>;
  count(filter?: MemoryFilter): Promise<number>;
  revisions(memory_id: string): Promise<MemoryRecordV1[]>;
  appendTombstone(tombstone: MemoryTombstoneV1): Promise<'created' | 'duplicate'>;
  getTombstone(memory_id: string): Promise<MemoryTombstoneV1 | null>;
  /** Append-only provenance lineage; unique per (memory_id, revision, source_digest). */
  appendSource(source: MemorySourceV1): Promise<'created' | 'duplicate'>;
  /** Every source ever attached to a memory, oldest revision first. */
  sources(memory_id: string, revision?: number): Promise<MemorySourceV1[]>;
}

export class InMemoryMemoryPort implements MemoryPort {
  #chains = new Map<string, MemoryRecordV1[]>();
  #tombstones = new Map<string, MemoryTombstoneV1>();
  #sources = new Map<string, MemorySourceV1[]>();

  async append(record: MemoryRecordV1, expected_revision: number): Promise<'created' | 'revision_conflict'> {
    validateMemoryRecord(record);
    const chain = this.#chains.get(record.memory_id) ?? [];
    const current = chain.at(-1)?.revision ?? 0;
    if (current !== expected_revision) return 'revision_conflict';
    if (record.revision !== expected_revision + 1) return 'revision_conflict';
    chain.push(freezeRecord(record));
    this.#chains.set(record.memory_id, chain);
    return 'created';
  }

  async get(memory_id: string): Promise<MemoryRecordV1 | null> {
    return this.#chains.get(memory_id)?.at(-1) ?? null;
  }

  async list(filter: MemoryFilter = {}): Promise<MemoryRecordV1[]> {
    const all = this.#matching(filter);
    return filter.limit === undefined ? all : all.slice(0, filter.limit);
  }

  async listPage(filter: MemoryFilter = {}, cursor: string | null = null): Promise<MemoryPage> {
    const all = this.#matching(filter);
    const size = memoryPageSize(filter.limit);
    const start = cursor === null ? 0 : all.findIndex((record) => record.memory_id > validateMemoryCursor(cursor));
    const remaining = start === -1 ? [] : all.slice(start);
    const records = remaining.slice(0, size);
    return {
      records,
      next_cursor: remaining.length > size ? records[records.length - 1]?.memory_id ?? null : null,
      total: all.length,
    };
  }

  async count(filter: MemoryFilter = {}): Promise<number> {
    return this.#matching(filter).length;
  }

  #matching(filter: MemoryFilter): MemoryRecordV1[] {
    const out: MemoryRecordV1[] = [];
    for (const chain of this.#chains.values()) {
      const record = chain.at(-1);
      if (!record) continue;
      if (filter.category && record.category !== filter.category) continue;
      if (filter.lifecycle && record.lifecycle !== filter.lifecycle) continue;
      if (filter.stage && record.stage !== filter.stage) continue;
      if (filter.owner_brain_id && record.owner_brain_id !== filter.owner_brain_id) continue;
      if (filter.mission_id && record.mission_id !== filter.mission_id) continue;
      if (filter.subject && record.subject !== filter.subject) continue;
      if (!filter.include_tombstoned && this.#tombstones.has(record.memory_id)) continue;
      out.push(record);
    }
    out.sort((a, b) => (a.memory_id < b.memory_id ? -1 : a.memory_id > b.memory_id ? 1 : 0));
    return out;
  }

  async revisions(memory_id: string): Promise<MemoryRecordV1[]> {
    return [...(this.#chains.get(memory_id) ?? [])];
  }

  async appendTombstone(tombstone: MemoryTombstoneV1): Promise<'created' | 'duplicate'> {
    const existing = this.#tombstones.get(tombstone.memory_id);
    if (existing) {
      if (!sameTombstone(existing, tombstone)) {
        throw new HierarchyError('revision_conflict', `tombstone for memory ${tombstone.memory_id} exists with a different payload (${tombstoneDifference(existing, tombstone)})`);
      }
      return 'duplicate';
    }
    this.#tombstones.set(tombstone.memory_id, Object.freeze({ ...tombstone }));
    return 'created';
  }

  async getTombstone(memory_id: string): Promise<MemoryTombstoneV1 | null> {
    return this.#tombstones.get(memory_id) ?? null;
  }

  async appendSource(source: MemorySourceV1): Promise<'created' | 'duplicate'> {
    const rows = this.#sources.get(source.memory_id) ?? [];
    if (rows.some((row) => row.revision === source.revision && row.source_digest === source.source_digest)) return 'duplicate';
    rows.push(Object.freeze({ ...source }));
    this.#sources.set(source.memory_id, rows);
    return 'created';
  }

  async sources(memory_id: string, revision?: number): Promise<MemorySourceV1[]> {
    const rows = this.#sources.get(memory_id) ?? [];
    const filtered = revision === undefined ? rows : rows.filter((row) => row.revision === revision);
    return [...filtered].sort((a, b) => a.revision - b.revision || (a.source_digest < b.source_digest ? -1 : 1));
  }
}

function freezeRecord(record: MemoryRecordV1): MemoryRecordV1 {
  return Object.freeze({
    ...record,
    evidence_ids: Object.freeze([...record.evidence_ids]) as unknown as string[],
    source_memory_ids: Object.freeze([...record.source_memory_ids]) as unknown as string[],
    relationships: Object.freeze(record.relationships.map((r) => Object.freeze({ ...r }))) as unknown as MemoryRelationship[],
    contradictions: Object.freeze([...record.contradictions]) as unknown as string[],
  });
}

/** The first field that differs between two tombstones, or null when they are identical. */
export function tombstoneDifference(a: MemoryTombstoneV1, b: MemoryTombstoneV1): string | null {
  for (const key of ['tombstone_id', 'memory_id', 'last_revision', 'reason', 'record_digest', 'granted_by', 'tombstoned_at'] as const) {
    if (a[key] !== b[key]) return key;
  }
  return null;
}

export function sameTombstone(a: MemoryTombstoneV1, b: MemoryTombstoneV1): boolean {
  return tombstoneDifference(a, b) === null;
}

export interface MemoryDeletionGrantV1 {
  granted_by: string;
  scope: 'memory_deletion';
  reason: string;
  granted_at: string;
}

export interface CaptureRequest {
  memory_id: string;
  category: MemoryCategory;
  subject: string;
  statement: string;
  attributes?: Record<string, string | number | boolean>;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  source_memory_ids?: string[];
  provenance: Provenance;
  owner_brain_id: string;
  mission_id: string;
  team_ids?: string[];
  domains?: string[];
  share?: ShareScope;
  retention?: { class: 'ephemeral' | 'mission' | 'durable'; expires_at: string | null };
  created_at: string;
  /** Unvalidated captures start as observation, hypothesis or candidate. */
  lifecycle?: 'observation' | 'hypothesis' | 'candidate';
  /** Provenance lineage; independence is derived from it when present. */
  sources?: MemorySourceInput[];
}

export interface CaptureResult {
  status: 'created' | 'duplicate';
  record: MemoryRecordV1;
}

export interface ReconcileResult {
  record: MemoryRecordV1;
  conflicts: Array<{ memory_id: string; subject: string; statement: string; lifecycle: MemoryLifecycleState }>;
}

export class MemoryFabric {
  readonly #port: MemoryPort;
  readonly #centralBrainId: string;
  readonly #policy: MemoryLifecyclePolicy;

  constructor(port: MemoryPort, options: { central_brain_id: string; policy?: MemoryLifecyclePolicy }) {
    if (!options.central_brain_id) throw new HierarchyError('invalid_contract', 'memory fabric needs a central brain id');
    this.#port = port;
    this.#centralBrainId = options.central_brain_id;
    this.#policy = options.policy ?? DEFAULT_MEMORY_POLICY;
  }

  get policy(): MemoryLifecyclePolicy {
    return this.#policy;
  }

  get centralBrainId(): string {
    return this.#centralBrainId;
  }

  /**
   * Capture: normalize → attach provenance → classify → deduplicate → store.
   * The confidence of an unvalidated memory is capped; storing never validates.
   */
  async capture(request: CaptureRequest): Promise<CaptureResult> {
    validateProvenance(request.provenance);
    validateCaptureInput(request);
    const digest = memoryContentDigest(request.subject, request.statement, request.evidence_ids, request.category);
    const existing = await this.#findByDigest(request.memory_id, digest);
    if (existing) return { status: 'duplicate', record: existing };

    const stored = await this.#port.count({});
    if (stored >= this.#policy.max_records) {
      throw new HierarchyError('limit_exceeded', `memory capacity ${this.#policy.max_records} reached`, { count: stored });
    }

    const unvalidated = request.lifecycle ?? 'observation';
    const record = this.#buildRecord(request, digest, unvalidated);
    const outcome = await this.#port.append(record, 0);
    if (outcome !== 'created') {
      throw new HierarchyError('revision_conflict', `memory ${request.memory_id} already exists at another revision`);
    }
    await this.#writeSources(record, request.sources ?? []);
    return { status: 'created', record };
  }

  /** Attach lineage to a stored memory and cite any evidence it did not hold yet. */
  async attachSources(
    memory_id: string,
    sources: readonly MemorySourceInput[],
    evidence_ids: readonly string[],
    at: string,
  ): Promise<MemoryRecordV1> {
    const record = await this.#requireRecord(memory_id);
    if (record.lifecycle === 'rejected' || record.lifecycle === 'archived') {
      throw new HierarchyError('invalid_contract', `memory ${memory_id} is ${record.lifecycle} and cannot take new lineage`);
    }
    validateSourceSet(sources);
    const merged = [...new Set([...record.evidence_ids, ...evidence_ids])];
    if (merged.length > MEMORY_LIMITS.max_evidence) {
      throw new HierarchyError('limit_exceeded', `evidence_ids exceeds ${MEMORY_LIMITS.max_evidence}`);
    }
    const current = merged.length === record.evidence_ids.length ? record : await this.#next(record, at, { evidence_ids: merged });
    if (current !== record) await this.#write(record, current);
    await this.#writeSources(current, sources);
    return current;
  }

  /** Every source ever attached to a memory; lineage is append-only across revisions. */
  async sources(memory_id: string, revision?: number): Promise<MemorySourceV1[]> {
    return this.#port.sources(memory_id, revision);
  }

  /**
   * Derive independence from stored lineage, or null when the record has no
   * source rows (records captured before lineage existed).
   */
  async independence(
    memory_id: string,
    context?: Partial<Pick<IndependenceContext, 'validator_id' | 'excluded_digests'>>,
  ): Promise<IndependenceReport | null> {
    const record = await this.#requireRecord(memory_id);
    const sources = await this.#port.sources(memory_id);
    if (sources.length === 0) return null;
    return deriveIndependence(sources, {
      owner_brain_id: record.owner_brain_id,
      owner_mission_id: record.mission_id,
      validator_id: context?.validator_id,
      excluded_digests: context?.excluded_digests,
    });
  }

  /** Evaluate: only a non-owner validator with grounded, independent evidence may promote. */
  async evaluate(
    memory_id: string,
    validation: MemoryValidationV1,
    expected_revision: number,
    validated_at: string,
  ): Promise<MemoryRecordV1> {
    const record = await this.#requireRecord(memory_id);
    if (record.revision !== expected_revision) throw revisionConflict(memory_id, record.revision, expected_revision);
    if (record.lifecycle === 'validated') return record;
    if (record.lifecycle === 'rejected' || record.lifecycle === 'archived') {
      throw new HierarchyError('invalid_contract', `memory ${memory_id} is ${record.lifecycle} and cannot be validated`);
    }
    if (validation.validator_id === record.owner_brain_id) {
      throw new HierarchyError('self_approval', `brain ${record.owner_brain_id} cannot validate its own memory`);
    }
    if (!validation.evidence_ids.every((id) => record.evidence_ids.includes(id))) {
      throw new HierarchyError('evaluation_insufficient', 'validation cites evidence the record does not hold', { memory_id });
    }
    const independence = await this.independence(memory_id, { validator_id: validation.validator_id });
    let independentSources = validation.independent_sources;
    if (independence === null) {
      // Records captured before lineage existed keep the accepted contract: the
      // claimed count is bounded by the distinct evidence ids it cites.
      const distinct = new Set(validation.evidence_ids).size;
      if (validation.independent_sources < this.#policy.min_independent_sources || distinct < validation.independent_sources) {
        throw new HierarchyError('evaluation_insufficient', `validation needs ${this.#policy.min_independent_sources} independent sources`, {
          memory_id,
          independent_sources: validation.independent_sources,
          distinct_evidence: distinct,
        });
      }
    } else {
      if (independence.independent_sources < this.#policy.min_independent_sources) {
        throw new HierarchyError('evaluation_insufficient', `validation needs ${this.#policy.min_independent_sources} independent sources`, {
          memory_id,
          derived: independence.independent_sources,
          roots: independence.roots.map((root) => root.root_digest),
          reasons: independence.reasons,
        });
      }
      if (validation.independent_sources > independence.independent_sources) {
        throw new HierarchyError('evaluation_insufficient', 'validation claims more independent sources than source lineage supports', {
          memory_id,
          claimed: validation.independent_sources,
          derived: independence.independent_sources,
          reasons: independence.reasons,
        });
      }
      if (record.category === 'procedural' && independence.distinct_missions < 2) {
        throw new HierarchyError('evaluation_insufficient', 'a procedural lesson needs corroboration from a distinct mission', {
          memory_id,
          distinct_missions: independence.distinct_missions,
        });
      }
      independentSources = independence.independent_sources;
    }
    const next = this.#next(record, validated_at, {
      lifecycle: 'validated',
      stage: 'stored',
      validation: { ...validation, evidence_ids: [...new Set(validation.evidence_ids)], independent_sources: independentSources },
      confidence: Math.max(record.confidence, Math.min(1, validation.confidence)),
    });
    await this.#write(record, next);
    return next;
  }

  /** Add a forward relationship without changing lifecycle or stage. */
  async link(memory_id: string, relationship: MemoryRelationship, at: string): Promise<MemoryRecordV1> {
    const record = await this.#requireRecord(memory_id);
    if (record.relationships.some((r) => r.type === relationship.type && r.target_id === relationship.target_id)) return record;
    const next = this.#next(record, at, { relationships: [...record.relationships, relationship] });
    await this.#write(record, next);
    return next;
  }

  /** Reconcile: surface same-subject disagreement as links; never merge statements. */
  async reconcile(memory_id: string, at: string): Promise<ReconcileResult> {
    const record = await this.#requireRecord(memory_id);
    if (record.lifecycle === 'archived' || record.lifecycle === 'rejected') {
      return { record, conflicts: [] };
    }
    const all = await this.#port.list({ subject: record.subject });
    const conflicts = all
      .filter((other) => other.memory_id !== record.memory_id && other.statement !== record.statement)
      .filter((other) => other.lifecycle !== 'archived' && other.lifecycle !== 'rejected')
      .map((other) => ({ memory_id: other.memory_id, subject: other.subject, statement: other.statement, lifecycle: other.lifecycle }));
    const linked = conflicts
      .filter((c) => !record.contradictions.includes(c.memory_id))
      .slice(0, MEMORY_LIMITS.max_sources);
    if (linked.length === 0) {
      return { record, conflicts };
    }
    const next = this.#next(record, at, {
      stage: 'reconciled',
      contradictions: [...record.contradictions, ...linked.map((c) => c.memory_id)],
      relationships: [
        ...record.relationships,
        ...linked.map((c) => ({ type: 'contradicts' as const, target_id: c.memory_id })),
      ],
    });
    await this.#write(record, next);
    return { record: next, conflicts };
  }

  /** Supersede: the old revision keeps its evidence and gains a forward link. */
  async supersede(old_id: string, new_id: string, at: string): Promise<{ previous: MemoryRecordV1; current: MemoryRecordV1 }> {
    if (old_id === new_id) throw new HierarchyError('invalid_contract', 'a memory cannot supersede itself');
    const previous = await this.#requireRecord(old_id);
    const current = await this.#requireRecord(new_id);
    if (previous.lifecycle === 'archived') throw new HierarchyError('invalid_contract', `memory ${old_id} is archived`);
    const nextPrevious = this.#next(previous, at, {
      lifecycle: 'superseded',
      stage: 'superseded',
      relationships: [...previous.relationships, { type: 'supersedes', target_id: new_id }],
    });
    await this.#write(previous, nextPrevious);
    const nextCurrent = current.relationships.some((r) => r.type === 'supersedes' && r.target_id === old_id)
      ? current
      : this.#next(current, at, { relationships: [...current.relationships, { type: 'supersedes', target_id: old_id }] });
    if (nextCurrent !== current) await this.#write(current, nextCurrent);
    return { previous: nextPrevious, current: nextCurrent };
  }

  /** Expire: retention TTL only; evidence stays, the record stops being active. */
  async expire(now: string): Promise<MemoryRecordV1[]> {
    const expired: MemoryRecordV1[] = [];
    const records = await this.#port.list({});
    for (const record of records) {
      if (record.stage === 'expired' || record.stage === 'archived' || record.lifecycle === 'archived') continue;
      const expiresAt = record.retention.expires_at;
      if (expiresAt === null || expiresAt > now) continue;
      const next = this.#next(record, now, { stage: 'expired' });
      await this.#write(record, next);
      expired.push(next);
    }
    return expired;
  }

  /** Archive: retained for audit, excluded from retrieval, never deleted. */
  async archive(memory_id: string, reason: string, at: string): Promise<MemoryRecordV1> {
    if (!reason.trim()) throw new HierarchyError('invalid_contract', 'archive needs a reason');
    const record = await this.#requireRecord(memory_id);
    if (record.lifecycle === 'archived') return record;
    const next = this.#next(record, at, { stage: 'archived', lifecycle: 'archived', archived_reason: reason });
    await this.#write(record, next);
    return next;
  }

  /** Reject: kept for audit with its reason, excluded from retrieval. */
  async reject(memory_id: string, reason: string, at: string): Promise<MemoryRecordV1> {
    if (!reason.trim()) throw new HierarchyError('invalid_contract', 'reject needs a reason');
    const record = await this.#requireRecord(memory_id);
    if (record.lifecycle === 'rejected' || record.lifecycle === 'archived') return record;
    const next = this.#next(record, at, { stage: 'reconciled', lifecycle: 'rejected', rejection_reason: reason });
    await this.#write(record, next);
    return next;
  }

  /**
   * Forget: governed deletion. Only the owner or the central brain may delete,
   * and the tombstone keeps the digest of what was removed.
   */
  async forget(memory_id: string, grant: MemoryDeletionGrantV1): Promise<MemoryTombstoneV1> {
    if (grant.scope !== 'memory_deletion') throw new HierarchyError('unauthorized', 'forget requires a memory_deletion grant');
    const record = await this.#requireRecord(memory_id);
    if (grant.granted_by !== this.#centralBrainId && grant.granted_by !== record.owner_brain_id) {
      throw new HierarchyError('unauthorized', `brain ${grant.granted_by} may not delete memory ${memory_id}`);
    }
    const existing = await this.#port.getTombstone(memory_id);
    if (existing) return existing;
    const tombstone: MemoryTombstoneV1 = {
      tombstone_id: `tmb_${memory_id.replace(/^mry_/, '')}`,
      memory_id,
      last_revision: record.revision,
      reason: grant.reason,
      record_digest: record.content_digest,
      granted_by: grant.granted_by,
      tombstoned_at: grant.granted_at,
    };
    const outcome = await this.#port.appendTombstone(tombstone);
    if (outcome === 'duplicate') {
      // A competing forget won the insert. Its own archive write follows; the
      // tombstone is already authoritative, so return it instead of racing the
      // revision CAS into a spurious conflict.
      const stored = await this.#port.getTombstone(memory_id);
      if (!stored) throw new HierarchyError('recovery_rejected', `tombstone for ${memory_id} vanished after a duplicate insert`);
      return stored;
    }
    const next = this.#next(record, grant.granted_at, {
      stage: 'archived',
      lifecycle: 'archived',
      archived_reason: `deleted: ${grant.reason}`,
    });
    await this.#write(record, next);
    return tombstone;
  }

  /**
   * Mark use. Raises retrieval priority only — never confidence, never stage.
   * Priority is walked forward deterministically so replay is stable.
   */
  async touch(memory_id: string, now: string): Promise<MemoryRecordV1> {
    const record = await this.#requireRecord(memory_id);
    const next = this.#next(record, now, {
      updated_at: record.updated_at,
      retrieval: {
        priority: Math.min(1, record.retrieval.priority + this.#policy.priority_decay_per_day),
        usage_count: record.retrieval.usage_count + 1,
        last_used_at: now,
      },
    });
    await this.#write(record, next);
    return next;
  }

  /** Change sharing scope; owner only, and only forward (never widens validation). */
  async setShare(
    memory_id: string,
    change: { by_brain_id: string; share: ShareScope; team_ids?: string[] },
    at: string,
  ): Promise<MemoryRecordV1> {
    const record = await this.#requireRecord(memory_id);
    if (change.by_brain_id !== record.owner_brain_id) {
      throw new HierarchyError('unauthorized', `brain ${change.by_brain_id} does not own memory ${memory_id}`);
    }
    if (change.share === 'global' && record.lifecycle !== 'validated') {
      throw new HierarchyError('unauthorized', 'only validated memory may be shared globally');
    }
    const next = this.#next(record, at, {
      scope: {
        ...record.scope,
        share: change.share,
        team_ids: change.team_ids ?? record.scope.team_ids,
      },
    });
    await this.#write(record, next);
    return next;
  }

  async get(memory_id: string): Promise<MemoryRecordV1 | null> {
    return this.#port.get(memory_id);
  }

  async list(filter: MemoryFilter = {}): Promise<MemoryRecordV1[]> {
    return this.#port.list(filter);
  }

  /** One page of a keyset listing; see `MemoryPort.listPage`. */
  async listPage(filter: MemoryFilter = {}, cursor: string | null = null): Promise<MemoryPage> {
    return this.#port.listPage(filter, cursor);
  }

  /** Rows matching the filter across all pages. */
  async count(filter: MemoryFilter = {}): Promise<number> {
    return this.#port.count(filter);
  }

  async revisions(memory_id: string): Promise<MemoryRecordV1[]> {
    return this.#port.revisions(memory_id);
  }

  async tombstone(memory_id: string): Promise<MemoryTombstoneV1 | null> {
    return this.#port.getTombstone(memory_id);
  }

  async #requireRecord(memory_id: string): Promise<MemoryRecordV1> {
    const record = await this.#port.get(memory_id);
    if (!record) throw new HierarchyError('not_found', `memory ${memory_id} not found`);
    return record;
  }

  async #findByDigest(memory_id: string, digest: string): Promise<MemoryRecordV1 | null> {
    // Only the identical record id with identical content is a duplicate here.
    // Two brains observing the same thing are two records: corroboration and
    // merge are consolidation decisions, not capture-side suppression.
    const own = await this.#port.get(memory_id);
    if (own && own.content_digest === digest) return own;
    return null;
  }

  async #write(previous: MemoryRecordV1, next: MemoryRecordV1): Promise<void> {
    const outcome = await this.#port.append(next, previous.revision);
    if (outcome !== 'created') throw revisionConflict(next.memory_id, -1, previous.revision);
  }

  #next(
    record: MemoryRecordV1,
    at: string,
    patch: Partial<Omit<MemoryRecordV1, 'memory_id' | 'revision' | 'contract_version' | 'created_at'>>,
  ): MemoryRecordV1 {
    const candidate: MemoryRecordV1 = {
      ...record,
      ...patch,
      revision: record.revision + 1,
      updated_at: at,
      retrieval: patch.retrieval ?? record.retrieval,
    };
    return validateMemoryRecord(candidate);
  }

  async #writeSources(record: MemoryRecordV1, sources: readonly MemorySourceInput[]): Promise<void> {
    validateSourceSet(sources);
    for (const input of sources) {
      const source = validateSourceInput(input);
      await this.#port.appendSource({ memory_id: record.memory_id, revision: record.revision, ...source });
    }
  }

  #buildRecord(request: CaptureRequest, digest: string, lifecycle: MemoryLifecycleState): MemoryRecordV1 {
    const scope: MemoryScopeV1 = {
      mission_id: request.mission_id,
      brain_id: request.owner_brain_id,
      team_ids: request.team_ids ?? [],
      domains: request.domains ?? [],
      share: request.share ?? 'brain',
    };
    const record: MemoryRecordV1 = {
      memory_id: request.memory_id,
      contract_version: MEMORY_CONTRACT_VERSION,
      revision: 1,
      category: request.category,
      stage: 'stored',
      lifecycle,
      subject: normalizeStatement(request.subject),
      statement: normalizeStatement(request.statement),
      attributes: { ...(request.attributes ?? {}) },
      confidence: Math.min(request.confidence, this.#policy.unvalidated_confidence_cap),
      uncertainty: request.uncertainty,
      evidence_ids: [...new Set(request.evidence_ids)],
      source_memory_ids: [...(request.source_memory_ids ?? [])],
      provenance: request.provenance,
      validation: null,
      owner_brain_id: request.owner_brain_id,
      mission_id: request.mission_id,
      scope,
      retention: request.retention ?? { class: 'mission', expires_at: null },
      retrieval: { priority: 0.5, usage_count: 0, last_used_at: null },
      relationships: [],
      contradictions: [],
      supersedes: null,
      content_digest: digest,
      archived_reason: null,
      rejection_reason: null,
      created_at: request.created_at,
      updated_at: request.created_at,
    };
    return validateMemoryRecord(record);
  }
}

function validateCaptureInput(request: CaptureRequest): void {
  if (!/^mry_[A-Za-z0-9._:-]{1,80}$/.test(request.memory_id)) {
    throw new HierarchyError('invalid_contract', '$.memory_id must match mry_<name>');
  }
  if (!request.subject.trim() || !request.statement.trim()) {
    throw new HierarchyError('invalid_contract', 'subject and statement are required');
  }
  if (request.evidence_ids.length === 0) {
    throw new HierarchyError('invalid_contract', 'a capture needs at least one evidence id');
  }
  if (Object.keys(request.attributes ?? {}).length > MEMORY_LIMITS.max_attributes) {
    throw new HierarchyError('limit_exceeded', `attributes exceed ${MEMORY_LIMITS.max_attributes}`);
  }
}

function validateProvenance(provenance: Provenance): void {
  if (!provenance || typeof provenance.origin !== 'string' || !provenance.origin.trim()) {
    throw new HierarchyError('invalid_contract', 'provenance.origin is required');
  }
  if (!Array.isArray(provenance.sources) || provenance.sources.length === 0) {
    throw new HierarchyError('invalid_contract', 'provenance.sources must not be empty');
  }
}

function revisionConflict(memory_id: string, actual: number, expected: number): HierarchyError {
  return new HierarchyError('revision_conflict', `memory ${memory_id} revision conflict`, { actual, expected });
}
