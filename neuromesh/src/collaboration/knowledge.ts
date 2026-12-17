/**
 * Scoped knowledge exchange (Phase 4 §10).
 *
 * Knowledge moves raw → hypothesis → candidate → validated → deprecated. A
 * published message never becomes trusted knowledge automatically: validation
 * needs the Central Brain and evidence, and it is a new revision, never an edit.
 * Retrieval is scope-checked, conflicts are preserved, and the bridge to M2.6
 * produces a `KnowledgeRecord` without creating a second memory engine.
 */
import type { IssueList } from '../validation.js';
import { check, expectArray, expectEnum, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import type { Provenance } from '../contracts/common.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import { isScopeContained } from '../contracts/scope-relations.js';
import {
  LEARNING_CONTRACT_VERSION,
  type KnowledgeRecord,
  type KnowledgeState,
  type KnowledgeValidation,
} from '../learning/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const KNOWLEDGE_STAGES = ['raw', 'hypothesis', 'candidate', 'validated', 'deprecated'] as const;
export type KnowledgeStage = (typeof KNOWLEDGE_STAGES)[number];
export const PUBLISHABLE_STAGES: readonly KnowledgeStage[] = ['raw', 'hypothesis', 'candidate'];

export interface KnowledgeEntry {
  knowledge_id: string;
  revision: number;
  stage: KnowledgeStage;
  subject: string;
  statement: string;
  attributes: Record<string, string | number | boolean>;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  owner_brain_id: string;
  mission_id: string;
  scope: FiniteScope;
  provenance: Provenance;
  validation: KnowledgeValidation | null;
  contradictions: string[];
  supersedes: string | null;
  deprecated_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublishKnowledgeInput {
  knowledge_id: string;
  stage: Exclude<KnowledgeStage, 'validated' | 'deprecated'>;
  subject: string;
  statement: string;
  attributes?: Record<string, string | number | boolean>;
  confidence?: number;
  uncertainty?: number;
  evidence_ids?: string[];
  mission_id: string;
  scope: FiniteScope;
  provenance: Provenance;
  contradictions?: string[];
  supersedes?: string | null;
  created_at: string;
}

export interface KnowledgeQuery {
  requester_brain_id: string;
  domain: string;
  mission_id?: string;
  stage?: KnowledgeStage;
  subject?: string;
  max_results?: number;
}

export interface KnowledgeSyncResult {
  entries: KnowledgeEntry[];
  conflicts: { subject: string; statements: string[]; knowledge_ids: string[] }[];
  deprecated: string[];
}

const KNOWLEDGE_ID = /^kno_[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateEntry(entry: KnowledgeEntry): void {
  const issues: IssueList = [];
  if (!KNOWLEDGE_ID.test(entry.knowledge_id)) issues.push({ path: '$.knowledge_id', message: 'must match kno_<name>' });
  expectEnum(issues, entry.stage, '$.stage', KNOWLEDGE_STAGES);
  expectString(issues, entry.subject, '$.subject');
  expectString(issues, entry.statement, '$.statement', { minLength: 4 });
  expectString(issues, entry.owner_brain_id, '$.owner_brain_id');
  expectString(issues, entry.mission_id, '$.mission_id');
  expectArray(issues, entry.scope.domains, '$.scope.domains', { minLength: 1 });
  expectArray(issues, entry.evidence_ids, '$.evidence_ids');
  expectIsoTimestamp(issues, entry.created_at, '$.created_at');
  expectIsoTimestamp(issues, entry.updated_at, '$.updated_at');
  if (entry.stage === 'validated' && (entry.validation === null || entry.validation.evidence_ids.length === 0)) {
    issues.push({ path: '$.validation', message: 'validated knowledge needs a validation record with evidence' });
  }
  if (entry.supersedes !== null) {
    if (!KNOWLEDGE_ID.test(entry.supersedes)) issues.push({ path: '$.supersedes', message: 'must match kno_<name>' });
    else if (entry.supersedes === entry.knowledge_id) {
      issues.push({ path: '$.supersedes', message: 'a revision cannot supersede its own record; use revision' });
    }
  }
  finish('KnowledgeEntry', issues);
}

export interface KnowledgeContext {
  central_brain_id: string;
  now: () => string;
  isActive: (brainId: string) => boolean;
  /** Trusted scope of a brain; publishing outside it is refused, never inferred. */
  scopeOf: (brainId: string) => FiniteScope | null;
}

export class KnowledgeExchange {
  readonly #context: KnowledgeContext;
  readonly #entries = new Map<string, KnowledgeEntry[]>();
  #published = 0;

  constructor(context: KnowledgeContext) {
    this.#context = context;
  }

  get revisionCount(): number {
    return this.#published;
  }

  latest(knowledgeId: string): KnowledgeEntry | null {
    const chain = this.#entries.get(knowledgeId);
    return chain && chain.length > 0 ? structuredClone(chain[chain.length - 1]!) : null;
  }

  all(): KnowledgeEntry[] {
    return [...this.#entries.values()]
      .map((chain) => structuredClone(chain[chain.length - 1]!))
      .sort((left, right) => left.knowledge_id.localeCompare(right.knowledge_id));
  }

  publish(ownerBrainId: string, input: PublishKnowledgeInput): KnowledgeEntry {
    if (!this.#context.isActive(ownerBrainId)) throw new HierarchyError('unauthorized', `publisher ${ownerBrainId} is not active`);
    if (!PUBLISHABLE_STAGES.includes(input.stage)) {
      throw new HierarchyError('unauthorized', 'raw observation, hypothesis and candidate are publishable; validated and deprecated are lifecycle actions');
    }
    const trustedScope = this.#context.scopeOf(ownerBrainId);
    if (trustedScope === null) throw new HierarchyError('unauthorized', `no trusted scope exists for ${ownerBrainId}`);
    const scope: FiniteScope = {
      domains: [...input.scope.domains],
      mission_ids: [...(input.scope.mission_ids ?? [])],
      team_ids: [...(input.scope.team_ids ?? [])],
      unit_ids: [...(input.scope.unit_ids ?? [])],
    };
    if (!isScopeContained(scope, trustedScope)) {
      throw new HierarchyError('unauthorized', `knowledge scope exceeds the publisher scope`, { owner: ownerBrainId });
    }
    const chain = this.#entries.get(input.knowledge_id) ?? [];
    const repaired: KnowledgeEntry = {
      knowledge_id: input.knowledge_id,
      revision: chain.length + 1,
      stage: input.stage,
      subject: input.subject,
      statement: input.statement,
      attributes: { ...(input.attributes ?? {}) },
      confidence: input.confidence ?? 0.5,
      uncertainty: input.uncertainty ?? 0.5,
      evidence_ids: [...(input.evidence_ids ?? [])],
      owner_brain_id: ownerBrainId,
      mission_id: input.mission_id,
      scope,
      provenance: input.provenance,
      validation: null,
      contradictions: [...(input.contradictions ?? [])],
      supersedes: input.supersedes ?? null,
      deprecated_reason: null,
      created_at: input.created_at,
      updated_at: input.created_at,
    };
    validateEntry(repaired);
    chain.push(repaired);
    this.#entries.set(input.knowledge_id, chain);
    this.#published += 1;
    return structuredClone(repaired);
  }

  /** Promotion to trusted knowledge: Central Brain only, evidence required, new revision. */
  validate(input: { knowledge_id: string; by_brain_id: string; evidence_ids: string[]; confidence: number; at: string }): KnowledgeEntry {
    if (input.by_brain_id !== this.#context.central_brain_id) {
      throw new HierarchyError('unauthorized', 'only the Central Brain may validate knowledge');
    }
    if (input.evidence_ids.length === 0) throw new HierarchyError('invalid_contract', 'validation needs original evidence');
    const latest = this.latest(input.knowledge_id);
    if (!latest) throw new HierarchyError('not_found', `knowledge ${input.knowledge_id} does not exist`);
    if (latest.stage === 'validated') return latest;
    const validation: KnowledgeValidation = {
      validator_id: input.by_brain_id,
      validator_kind: 'evaluator',
      validated_at: input.at,
      evidence_ids: [...input.evidence_ids],
      confidence: input.confidence,
      independent_sources: Math.min(input.evidence_ids.length, 2),
    };
    const entry: KnowledgeEntry = {
      ...latest,
      revision: latest.revision + 1,
      stage: 'validated',
      confidence: input.confidence,
      uncertainty: Math.min(latest.uncertainty, 0.2),
      evidence_ids: [...new Set([...latest.evidence_ids, ...input.evidence_ids])].sort(),
      validation,
      supersedes: latest.supersedes,
      updated_at: input.at,
    };
    validateEntry(entry);
    this.#entries.get(input.knowledge_id)!.push(entry);
    this.#published += 1;
    return structuredClone(entry);
  }

  deprecate(input: { knowledge_id: string; by_brain_id: string; reason: string; at: string }): KnowledgeEntry {
    const latest = this.latest(input.knowledge_id);
    if (!latest) throw new HierarchyError('not_found', `knowledge ${input.knowledge_id} does not exist`);
    if (input.by_brain_id !== this.#context.central_brain_id && input.by_brain_id !== latest.owner_brain_id) {
      throw new HierarchyError('unauthorized', 'only the owner or the Central Brain may deprecate knowledge');
    }
    const entry: KnowledgeEntry = {
      ...latest,
      revision: latest.revision + 1,
      stage: 'deprecated',
      deprecated_reason: input.reason,
      supersedes: latest.supersedes,
      updated_at: input.at,
    };
    validateEntry(entry);
    this.#entries.get(input.knowledge_id)!.push(entry);
    this.#published += 1;
    return structuredClone(entry);
  }

  /** Scope-checked retrieval: the requester must be able to own the entry's scope. */
  retrieve(query: KnowledgeQuery): KnowledgeEntry[] {
    if (!this.#context.isActive(query.requester_brain_id)) {
      throw new HierarchyError('unauthorized', `requester ${query.requester_brain_id} is not active`);
    }
    const requesterScope = this.#context.scopeOf(query.requester_brain_id);
    if (requesterScope === null) return [];
    const limit = Math.min(query.max_results ?? 16, 32);
    return this.all()
      .filter((entry) => entry.stage !== 'deprecated')
      .filter((entry) => entry.scope.domains.includes(query.domain) || requesterScope.domains.includes(query.domain))
      .filter((entry) => !query.mission_id || entry.mission_id === query.mission_id || (entry.scope.mission_ids ?? []).includes(query.mission_id))
      .filter((entry) => !query.stage || entry.stage === query.stage)
      .filter((entry) => !query.subject || entry.subject === query.subject)
      .filter((entry) => {
        const entryScope: FiniteScope = {
          domains: [...entry.scope.domains],
          mission_ids: [...(entry.scope.mission_ids ?? [])],
          team_ids: [...(entry.scope.team_ids ?? [])],
          unit_ids: [...(entry.scope.unit_ids ?? [])],
        };
        return isScopeContained(entryScope, requesterScope);
      })
      .slice(0, limit);
  }

  /**
   * Conflict-aware synchronization. It never picks a winner: statements that
   * disagree remain side by side and are reported.
   */
  sync(entries: readonly KnowledgeEntry[]): KnowledgeSyncResult {
    const bySubject = new Map<string, KnowledgeEntry[]>();
    for (const entry of entries) {
      const list = bySubject.get(entry.subject) ?? [];
      list.push(entry);
      bySubject.set(entry.subject, list);
    }
    const conflicts: KnowledgeSyncResult['conflicts'] = [];
    for (const [subject, group] of [...bySubject.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      const statements = [...new Set(group.map((entry) => entry.statement))].sort();
      if (statements.length > 1) {
        conflicts.push({ subject, statements, knowledge_ids: [...new Set(group.map((entry) => entry.knowledge_id))].sort() });
      }
    }
    const latestBySubject = new Map<string, KnowledgeEntry>();
    for (const entry of entries) {
      const current = latestBySubject.get(entry.subject);
      if (!current || entry.revision > current.revision || (entry.revision === current.revision && entry.updated_at > current.updated_at)) {
        latestBySubject.set(entry.subject, entry);
      }
    }
    return {
      entries: [...latestBySubject.values()].sort((left, right) => left.knowledge_id.localeCompare(right.knowledge_id)),
      conflicts,
      deprecated: entries.filter((entry) => entry.stage === 'deprecated').map((entry) => entry.knowledge_id).sort(),
    };
  }

  /** M2.6 bridge: the exchange does not store memory itself. */
  toLearningKnowledge(entry: KnowledgeEntry, input: { brain_id: string; tier?: 'episodic' | 'semantic' | 'procedural' }): KnowledgeRecord {
    const state: KnowledgeState = entry.stage;
    return {
      memory_id: entry.knowledge_id,
      contract_version: LEARNING_CONTRACT_VERSION,
      revision: entry.revision,
      tier: input.tier ?? 'semantic',
      state,
      subject: entry.subject,
      statement: entry.statement,
      attributes: { ...entry.attributes },
      confidence: entry.confidence,
      uncertainty: entry.uncertainty,
      evidence_ids: [...entry.evidence_ids],
      provenance: entry.provenance,
      relationships: [],
      validation: entry.validation,
      contradictions: [...entry.contradictions],
      supersedes: entry.supersedes,
      mission_id: entry.mission_id,
      brain_id: input.brain_id,
      retention: { class: entry.stage === 'validated' ? 'durable' : 'mission', expires_at: null },
      created_at: entry.created_at,
      updated_at: entry.updated_at,
    };
  }
}

export function assertKnowledgeStage(value: string): asserts value is KnowledgeStage {
  if (!(KNOWLEDGE_STAGES as readonly string[]).includes(value)) {
    throw new HierarchyError('invalid_contract', `unknown knowledge stage ${value}`);
  }
}
