/**
 * Cognitive memory fabric (M2.6 §4–§6).
 *
 * Episodic records are appended, never edited. Semantic and procedural
 * knowledge lives as a revision chain: a correction is a new revision that
 * supersedes the old one, so a contradiction is visible rather than overwritten.
 * Expiry and deletion never destroy history silently — they leave a tombstone
 * with the digest of what was removed.
 */
import { digestOf } from '../durable/canonical.js';
import { redactPayload } from '../durable/journal.js';
import type { LearningStore, KnowledgeRecord, KnowledgeValidation, ExperienceRecord } from './contracts.js';
import {
  DEFAULT_LEARNING_POLICY,
  isQuarantined,
  validateExperienceRecord,
  validateKnowledgeRecord,
  type ExperienceFilter,
  type KnowledgeFilter,
  type LearningPolicy,
  type LearningRetention,
  type MemoryRelationship,
  type MemoryTier,
} from './contracts.js';
import { LearningError, LearningGuardError } from './errors.js';
import type { Provenance } from '../contracts/common.js';

const SECRET_KEY = /pass(word)?|token|secret|api[_-]?key|authorization|credential/i;

function scrubContext(context: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
  const cleaned: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(context)) {
    if (SECRET_KEY.test(key)) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

export function scrubSummary(summary: string): string {
  return summary.replace(/\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted]');
}

export interface MemoryScope {
  mission_id: string;
  brain_id: string;
}

export interface ExperienceInput {
  experience_id: string;
  mission_id: string;
  brain_id: string;
  kind: ExperienceRecord['kind'];
  outcome: ExperienceRecord['outcome'];
  strategy_id: string | null;
  capability_ids: string[];
  plan_version: number;
  summary: string;
  context: Record<string, string | number | boolean>;
  evidence_ids: string[];
  attestations: ExperienceRecord['attestations'];
  provenance: Provenance;
  captured_at: string;
  retention?: LearningRetention;
}

export interface ProposeKnowledgeInput {
  memory_id: string;
  tier: Exclude<MemoryTier, 'working'>;
  state?: 'hypothesis' | 'candidate';
  subject: string;
  statement: string;
  attributes?: Record<string, string | number | boolean>;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  provenance: Provenance;
  relationships?: MemoryRelationship[];
  mission_id: string;
  brain_id: string;
  proposed_by: string;
  share_scope?: 'mission' | 'brain';
  retention?: LearningRetention;
  created_at: string;
}

export interface MemoryDeletionGrant {
  granted_by: string;
  scope: 'memory_deletion';
  reason: string;
  granted_at: string;
}

/** Process-local adapter. Explicitly not a durability claim: see AD-46. */
export class InMemoryLearningStore implements LearningStore {
  readonly #experiences = new Map<string, ExperienceRecord>();
  readonly #experienceDigests = new Map<string, string>();
  readonly #knowledge = new Map<string, KnowledgeRecord[]>();
  readonly #rewards = new Map<string, import('./contracts.js').RewardRecord>();
  readonly #rewardDigests = new Map<string, string>();
  readonly #adaptations = new Map<string, import('./contracts.js').AdaptationRecord[]>();
  readonly #tombstones = new Set<string>();

  async appendExperience(record: ExperienceRecord): Promise<'created' | 'duplicate'> {
    const digest = await digestOf(record);
    const existing = this.#experienceDigests.get(record.experience_id);
    if (existing !== undefined) {
      if (existing === digest) return 'duplicate';
      throw new LearningError('conflict', `experience ${record.experience_id} exists with a different payload`);
    }
    this.#experiences.set(record.experience_id, structuredClone(record));
    this.#experienceDigests.set(record.experience_id, digest);
    return 'created';
  }

  async getExperience(experienceId: string): Promise<ExperienceRecord | null> {
    return this.#experiences.get(experienceId) ?? null;
  }

  async listExperiences(filter: ExperienceFilter): Promise<ExperienceRecord[]> {
    const limit = filter.limit ?? 100;
    return [...this.#experiences.values()]
      .filter((record) => !filter.include_quarantined && record.quarantined ? false : true)
      .filter((record) => (filter.mission_id ? record.mission_id === filter.mission_id : true))
      .filter((record) => (filter.brain_id ? record.brain_id === filter.brain_id : true))
      .filter((record) => (filter.outcome ? record.outcome === filter.outcome : true))
      .filter((record) => (filter.kind ? record.kind === filter.kind : true))
      .filter((record) => (filter.strategy_id ? record.strategy_id === filter.strategy_id : true))
      .filter((record) => (filter.capability_id ? record.capability_ids.includes(filter.capability_id) : true))
      .filter((record) => (filter.captured_after ? record.captured_at >= filter.captured_after : true))
      .filter((record) => (filter.captured_before ? record.captured_at <= filter.captured_before : true))
      .sort((a, b) => (a.captured_at === b.captured_at ? a.experience_id.localeCompare(b.experience_id) : a.captured_at.localeCompare(b.captured_at)))
      .slice(0, limit)
      .map((record) => structuredClone(record));
  }

  async appendKnowledgeRevision(record: KnowledgeRecord, expectedRevision: number): Promise<'created' | 'revision_conflict'> {
    const chain = this.#knowledge.get(record.memory_id) ?? [];
    const latest = chain[chain.length - 1];
    const current = latest ? latest.revision : 0;
    if (current !== expectedRevision || record.revision !== expectedRevision + 1) return 'revision_conflict';
    chain.push(structuredClone(record));
    this.#knowledge.set(record.memory_id, chain);
    return 'created';
  }

  async getKnowledge(memoryId: string): Promise<KnowledgeRecord | null> {
    if (this.#tombstones.has(memoryId)) return null;
    const chain = this.#knowledge.get(memoryId);
    const latest = chain?.[chain.length - 1];
    return latest ? structuredClone(latest) : null;
  }

  async listKnowledgeRevisions(memoryId: string): Promise<KnowledgeRecord[]> {
    return (this.#knowledge.get(memoryId) ?? []).map((record) => structuredClone(record));
  }

  async listKnowledge(filter: KnowledgeFilter): Promise<KnowledgeRecord[]> {
    const limit = filter.limit ?? 100;
    const latest: KnowledgeRecord[] = [];
    for (const [memoryId, chain] of this.#knowledge) {
      if (this.#tombstones.has(memoryId)) continue;
      const record = chain[chain.length - 1];
      if (record) latest.push(record);
    }
    return latest
      .filter((record) => (filter.mission_id ? record.mission_id === filter.mission_id : true))
      .filter((record) => (filter.brain_id ? record.brain_id === filter.brain_id : true))
      .filter((record) => (filter.tier ? record.tier === filter.tier : true))
      .filter((record) => (filter.state ? record.state === filter.state : true))
      .filter((record) => (filter.subject ? record.subject === filter.subject : true))
      .sort((a, b) => (a.created_at === b.created_at ? a.memory_id.localeCompare(b.memory_id) : a.created_at.localeCompare(b.created_at)))
      .slice(0, limit)
      .map((record) => structuredClone(record));
  }

  async appendTombstone(tombstone: import('./contracts.js').KnowledgeTombstone): Promise<'created' | 'duplicate'> {
    if (this.#tombstones.has(tombstone.memory_id)) return 'duplicate';
    this.#tombstones.add(tombstone.memory_id);
    return 'created';
  }

  async appendReward(record: import('./contracts.js').RewardRecord): Promise<'created' | 'duplicate'> {
    const digest = await digestOf(record);
    const existing = this.#rewardDigests.get(record.reward_id);
    if (existing !== undefined) {
      if (existing === digest) return 'duplicate';
      throw new LearningError('conflict', `reward ${record.reward_id} exists with a different payload`);
    }
    this.#rewards.set(record.reward_id, structuredClone(record));
    this.#rewardDigests.set(record.reward_id, digest);
    return 'created';
  }

  async getReward(rewardId: string): Promise<import('./contracts.js').RewardRecord | null> {
    return this.#rewards.get(rewardId) ?? null;
  }

  async listRewards(missionId: string, limit: number): Promise<import('./contracts.js').RewardRecord[]> {
    return [...this.#rewards.values()]
      .filter((record) => record.mission_id === missionId)
      .sort((a, b) => (a.recorded_at === b.recorded_at ? a.reward_id.localeCompare(b.reward_id) : a.recorded_at.localeCompare(b.recorded_at)))
      .slice(0, limit)
      .map((record) => structuredClone(record));
  }

  async appendAdaptation(
    record: import('./contracts.js').AdaptationRecord,
    expectedRevision: number,
  ): Promise<'created' | 'revision_conflict'> {
    const chain = this.#adaptations.get(record.adaptation_id) ?? [];
    const latest = chain[chain.length - 1];
    if ((latest ? latest.revision : 0) !== expectedRevision || record.revision !== expectedRevision + 1) {
      return 'revision_conflict';
    }
    chain.push(structuredClone(record));
    this.#adaptations.set(record.adaptation_id, chain);
    return 'created';
  }

  async getAdaptation(adaptationId: string): Promise<import('./contracts.js').AdaptationRecord | null> {
    const chain = this.#adaptations.get(adaptationId);
    const latest = chain?.[chain.length - 1];
    return latest ? structuredClone(latest) : null;
  }

  async listAdaptationRevisions(adaptationId: string): Promise<import('./contracts.js').AdaptationRecord[]> {
    return (this.#adaptations.get(adaptationId) ?? []).map((record) => structuredClone(record));
  }

  async listAdaptations(missionId: string, limit: number): Promise<import('./contracts.js').AdaptationRecord[]> {
    const latest: import('./contracts.js').AdaptationRecord[] = [];
    for (const chain of this.#adaptations.values()) {
      const record = chain[chain.length - 1];
      if (record && record.mission_id === missionId) latest.push(record);
    }
    return latest
      .sort((a, b) => (a.created_at === b.created_at ? a.adaptation_id.localeCompare(b.adaptation_id) : a.created_at.localeCompare(b.created_at)))
      .slice(0, limit)
      .map((record) => structuredClone(record));
  }

  readonly #experiments = new Map<string, import('./contracts.js').ExperimentRecord[]>();

  async appendExperimentRevision(
    record: import('./contracts.js').ExperimentRecord,
    expectedRevision: number,
  ): Promise<'created' | 'revision_conflict'> {
    const chain = this.#experiments.get(record.experiment_id) ?? [];
    const latest = chain[chain.length - 1];
    if ((latest ? latest.revision : 0) !== expectedRevision || record.revision !== expectedRevision + 1) {
      return 'revision_conflict';
    }
    if (latest && (latest.guard_tolerance ?? null) !== (record.guard_tolerance ?? null)) {
      // Frozen at creation: a later revision may not move the regression bar.
      return 'revision_conflict';
    }
    chain.push(structuredClone(record));
    this.#experiments.set(record.experiment_id, chain);
    return 'created';
  }

  async getExperiment(experimentId: string): Promise<import('./contracts.js').ExperimentRecord | null> {
    const chain = this.#experiments.get(experimentId);
    const latest = chain?.[chain.length - 1];
    return latest ? structuredClone(latest) : null;
  }

  async listExperiments(missionId: string, limit: number): Promise<import('./contracts.js').ExperimentRecord[]> {
    const latest: import('./contracts.js').ExperimentRecord[] = [];
    for (const chain of this.#experiments.values()) {
      const record = chain[chain.length - 1];
      if (record && record.mission_id === missionId) latest.push(record);
    }
    return latest
      .sort((a, b) => (a.created_at === b.created_at ? a.experiment_id.localeCompare(b.experiment_id) : a.created_at.localeCompare(b.created_at)))
      .slice(0, limit)
      .map((record) => structuredClone(record));
  }
}

export class LearningMemory {
  readonly #store: LearningStore;
  readonly #policy: LearningPolicy;
  readonly #clock: () => string;

  constructor(store: LearningStore, policy: LearningPolicy = DEFAULT_LEARNING_POLICY, clock?: () => string) {
    this.#store = store;
    this.#policy = policy;
    this.#clock = clock ?? (() => new Date().toISOString());
  }

  get policy(): LearningPolicy {
    return this.#policy;
  }

  async recordExperience(input: ExperienceInput): Promise<{ record: ExperienceRecord; status: 'created' | 'duplicate' }> {
    if (!this.#policy.enabled) throw new LearningError('policy_disabled', 'learning policy is disabled');
    const record: ExperienceRecord = {
      experience_id: input.experience_id,
      contract_version: '1.0.0',
      memory_id: `knw_exp_${input.experience_id.slice(4)}`.slice(0, 128),
      mission_id: input.mission_id,
      brain_id: input.brain_id,
      kind: input.kind,
      outcome: input.outcome,
      strategy_id: input.strategy_id,
      capability_ids: [...input.capability_ids].sort(),
      plan_version: input.plan_version,
      summary: scrubSummary(input.summary),
      context: scrubContext(input.context),
      evidence_ids: [...new Set(input.evidence_ids)].sort(),
      attestations: input.attestations.map((attestation) => ({ ...attestation })),
      provenance: input.provenance,
      retention: input.retention ?? { class: 'mission', expires_at: null },
      captured_at: input.captured_at,
      quarantined: isQuarantined(input.attestations),
    };
    validateExperienceRecord(record);
    const status = await this.#store.appendExperience(record);
    return { record, status };
  }

  async proposeKnowledge(input: ProposeKnowledgeInput): Promise<{ record: KnowledgeRecord; status: 'created' | 'existing' }> {
    if (!this.#policy.enabled) throw new LearningError('policy_disabled', 'learning policy is disabled');
    const existing = await this.#store.getKnowledge(input.memory_id);
    if (existing) {
      if (existing.subject === input.subject && existing.statement === input.statement) return { record: existing, status: 'existing' };
      throw new LearningError('conflict', `knowledge ${input.memory_id} already holds a different statement`);
    }
    const now = this.#clock();
    const record: KnowledgeRecord = {
      memory_id: input.memory_id,
      contract_version: '1.0.0',
      revision: 1,
      tier: input.tier,
      state: input.state ?? 'hypothesis',
      subject: input.subject,
      statement: input.statement,
      attributes: {
        proposed_by: input.proposed_by,
        share_scope: input.share_scope ?? 'mission',
        ...input.attributes,
      },
      confidence: input.confidence,
      uncertainty: input.uncertainty,
      evidence_ids: [...new Set(input.evidence_ids)].sort(),
      provenance: input.provenance,
      relationships: [...(input.relationships ?? [])].sort((a, b) => `${a.type}:${a.target_id}`.localeCompare(`${b.type}:${b.target_id}`)),
      validation: null,
      contradictions: [],
      supersedes: null,
      mission_id: input.mission_id,
      brain_id: input.brain_id,
      retention: input.retention ?? { class: 'durable', expires_at: null },
      created_at: input.created_at,
      updated_at: now,
    };
    validateKnowledgeRecord(record);
    const result = await this.#store.appendKnowledgeRevision(record, 0);
    if (result === 'revision_conflict') throw new LearningError('revision_conflict', `knowledge ${input.memory_id} was written concurrently`);
    return { record, status: 'created' };
  }

  async validateKnowledge(memoryId: string, validation: KnowledgeValidation): Promise<KnowledgeRecord> {
    const current = await this.#require(memoryId);
    if (current.validation !== null && current.state === 'validated') {
      throw new LearningGuardError(`knowledge ${memoryId} is already validated; a re-validation is a new revision`);
    }
    const proposedBy = String(current.attributes.proposed_by ?? '');
    if (proposedBy && validation.validator_id === proposedBy) {
      throw new LearningGuardError('a producer cannot validate its own knowledge claim');
    }
    if (validation.independent_sources < this.#policy.min_independent_sources) {
      throw new LearningError(
        'insufficient_evidence',
        `validation carries ${validation.independent_sources} independent source(s); ${this.#policy.min_independent_sources} required`,
      );
    }
    if (!['hypothesis', 'candidate', 'contradicted'].includes(current.state)) {
      throw new LearningGuardError(`state "${current.state}" cannot become validated`);
    }
    const next = this.#nextRevision(current, {
      state: 'validated',
      validation,
      confidence: Math.max(current.confidence, validation.confidence),
      uncertainty: Math.min(current.uncertainty, 1 - validation.confidence),
    });
    await this.#append(next, current);
    return next;
  }

  /** A contradiction is new evidence, never an overwrite: the old statement stays in the chain. */
  async contradict(memoryId: string, evidenceIds: string[], contradictionId: string): Promise<KnowledgeRecord> {
    const current = await this.#require(memoryId);
    if (current.state === 'archived') throw new LearningGuardError(`knowledge ${memoryId} is archived`);
    const next = this.#nextRevision(current, {
      state: 'contradicted',
      confidence: Math.min(current.confidence, 0.5),
      uncertainty: Math.max(current.uncertainty, 0.5),
      contradictions: [...current.contradictions, contradictionId],
      evidence_ids: [...new Set([...current.evidence_ids, ...evidenceIds])].sort(),
      relationships: [...current.relationships, { type: 'contradicts' as const, target_id: contradictionId }],
    });
    await this.#append(next, current);
    return next;
  }

  async deprecate(memoryId: string, reason: string): Promise<KnowledgeRecord> {
    const current = await this.#require(memoryId);
    const next = this.#nextRevision(current, {
      state: 'deprecated',
      attributes: { ...current.attributes, deprecation_reason: reason },
    });
    await this.#append(next, current);
    return next;
  }

  async archive(memoryId: string): Promise<KnowledgeRecord> {
    const current = await this.#require(memoryId);
    const next = this.#nextRevision(current, { state: 'archived' });
    await this.#append(next, current);
    return next;
  }

  /** Expired retention is the only automatic cleanup path; durable knowledge never expires. */
  async pruneExpired(now: string): Promise<import('./contracts.js').KnowledgeTombstone[]> {
    const tombstones: import('./contracts.js').KnowledgeTombstone[] = [];
    const records = await this.#store.listKnowledge({ limit: this.#policy.retrieval_limit });
    for (const record of records) {
      const expires = record.retention.expires_at;
      if (record.retention.class === 'durable' || expires === null) continue;
      if (expires > now) continue;
      tombstones.push(await this.#tombstone(record, 'retention_expired', now));
    }
    return tombstones;
  }

  /** Explicit, governed deletion. The tombstone keeps the digest so the removal stays auditable. */
  async forget(memoryId: string, grant: MemoryDeletionGrant): Promise<import('./contracts.js').KnowledgeTombstone> {
    if (grant.scope !== 'memory_deletion' || !grant.granted_by) {
      throw new LearningGuardError('memory deletion requires an explicit governance grant');
    }
    const current = await this.#require(memoryId);
    return this.#tombstone(current, `governed_delete:${grant.reason}`, this.#clock());
  }

  async #tombstone(
    record: KnowledgeRecord,
    reason: string,
    at: string,
  ): Promise<import('./contracts.js').KnowledgeTombstone> {
    const tombstone: import('./contracts.js').KnowledgeTombstone = {
      tombstone_id: `tmb_${record.memory_id.slice(4)}_${record.revision}`.slice(0, 128),
      memory_id: record.memory_id,
      last_revision: record.revision,
      reason,
      record_digest: await digestOf(record),
      tombstoned_at: at,
    };
    await this.#store.appendTombstone(tombstone);
    return tombstone;
  }

  async get(memoryId: string): Promise<KnowledgeRecord | null> {
    return this.#store.getKnowledge(memoryId);
  }

  async revisions(memoryId: string): Promise<KnowledgeRecord[]> {
    return this.#store.listKnowledgeRevisions(memoryId);
  }

  async list(filter: KnowledgeFilter): Promise<KnowledgeRecord[]> {
    return this.#store.listKnowledge({ ...filter, limit: Math.min(filter.limit ?? this.#policy.retrieval_limit, this.#policy.retrieval_limit) });
  }

  async listExperiences(filter: ExperienceFilter): Promise<ExperienceRecord[]> {
    return this.#store.listExperiences({
      ...filter,
      limit: Math.min(filter.limit ?? this.#policy.retrieval_limit, this.#policy.retrieval_limit),
    });
  }

  /** Scope check used by every read path: a record is visible inside its mission or its brain. */
  visibleIn(record: KnowledgeRecord, scope: MemoryScope): boolean {
    if (record.mission_id === scope.mission_id && record.brain_id === scope.brain_id) return true;
    return record.attributes.share_scope === 'brain' && record.brain_id === scope.brain_id;
  }

  async #require(memoryId: string): Promise<KnowledgeRecord> {
    const record = await this.#store.getKnowledge(memoryId);
    if (!record) throw new LearningError('not_found', `knowledge ${memoryId} does not exist`);
    return record;
  }

  #nextRevision(current: KnowledgeRecord, patch: Partial<KnowledgeRecord>): KnowledgeRecord {
    if (current.revision >= this.#policy.max_knowledge_revisions) {
      throw new LearningError('limit_exceeded', `knowledge ${current.memory_id} reached its revision limit`);
    }
    const next: KnowledgeRecord = {
      ...current,
      ...patch,
      revision: current.revision + 1,
      supersedes: patch.supersedes === undefined ? current.memory_id : patch.supersedes,
      created_at: current.created_at,
      updated_at: this.#clock(),
    };
    validateKnowledgeRecord(next);
    return next;
  }

  async #append(next: KnowledgeRecord, current: KnowledgeRecord): Promise<void> {
    const result = await this.#store.appendKnowledgeRevision(next, current.revision);
    if (result === 'revision_conflict') {
      throw new LearningError('revision_conflict', `knowledge ${current.memory_id} changed concurrently`);
    }
  }
}

/** Retention for an ephemeral scratch note that the lifecycle prunes automatically. */
export function expiresAt(iso: string): LearningRetention {
  return { class: 'ephemeral', expires_at: iso };
}
