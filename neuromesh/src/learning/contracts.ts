/**
 * M2.6 — Open memory, learning and reward contracts.
 *
 * These are data shapes plus pure validators (AD-1). Nothing here imports a
 * database, a model provider or a Worker API. Every record carries provenance
 * and an explicit validation state: a stored experience is never silently
 * promoted to verified knowledge.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import type { Provenance, SchemaRef } from '../contracts/common.js';
import { validateProvenance, validateSchemaRef } from '../contracts/common.js';
import { isVersion } from '../version.js';

export const LEARNING_CONTRACT_VERSION = '1.0.0' as const;

/** Local id patterns. Learning ids stay out of the Phase 1 branded-id table on purpose (AD-45). */
export const LEARNING_ID_PATTERNS = {
  experience: /^exp_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  knowledge: /^knw_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  reward: /^rwd_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  adaptation: /^adp_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  experiment: /^xpr_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  extension: /^ext_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  pattern: /^ptn_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
  tombstone: /^tmb_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/,
} as const;

export const MEMORY_TIERS = ['working', 'episodic', 'semantic', 'procedural'] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];

/** The knowledge lifecycle. Only `validated` may be presented as knowledge. */
export const KNOWLEDGE_STATES = [
  'raw',
  'hypothesis',
  'candidate',
  'validated',
  'contradicted',
  'deprecated',
  'archived',
] as const;
export type KnowledgeState = (typeof KNOWLEDGE_STATES)[number];

export const EXPERIENCE_KINDS = [
  'mission',
  'decision',
  'action',
  'outcome',
  'collaboration',
  'execution_context',
] as const;
export type ExperienceKind = (typeof EXPERIENCE_KINDS)[number];

export const OUTCOMES = ['success', 'failure', 'partial', 'unknown'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** Mirrors the M2.1 evidence ladder; a lower level can never stand in for a higher one. */
export const LEARNING_EVIDENCE_LEVELS = ['claimed', 'executed', 'verified', 'failed'] as const;
export type LearningEvidenceLevel = (typeof LEARNING_EVIDENCE_LEVELS)[number];

export const EVIDENCE_LEVEL_RANK: Record<LearningEvidenceLevel, number> = {
  failed: -1,
  claimed: 0,
  executed: 1,
  verified: 2,
};

/** Who produced an attestation. `self` is the brain that also claims the outcome. */
export const ATTESTATION_PRODUCERS = ['self', 'evaluator', 'human', 'external'] as const;
export type AttestationProducer = (typeof ATTESTATION_PRODUCERS)[number];

export interface EvidenceAttestation {
  evidence_id: string;
  level: LearningEvidenceLevel;
  producer_kind: AttestationProducer;
  producer_id: string;
  producer_group: string;
  independent: boolean;
  observed_at: string;
}

export const RELATIONSHIP_TYPES = [
  'supports',
  'contradicts',
  'derived_from',
  'related_to',
  'refines',
  'supersedes',
  'caused_by',
] as const;
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

export interface MemoryRelationship {
  type: RelationshipType;
  target_id: string;
}

export const RETENTION_CLASSES = ['ephemeral', 'mission', 'durable'] as const;
export type RetentionClass = (typeof RETENTION_CLASSES)[number];

export interface LearningRetention {
  class: RetentionClass;
  /** ISO timestamp; null means "keep until an explicit lifecycle action". */
  expires_at: string | null;
}

export interface ExperienceRecord {
  experience_id: string;
  contract_version: string;
  memory_id: string;
  mission_id: string;
  brain_id: string;
  kind: ExperienceKind;
  outcome: Outcome;
  strategy_id: string | null;
  capability_ids: string[];
  plan_version: number;
  summary: string;
  context: Record<string, string | number | boolean>;
  evidence_ids: string[];
  attestations: EvidenceAttestation[];
  provenance: Provenance;
  retention: LearningRetention;
  captured_at: string;
  /** True when every attestation is self/claimed: recorded, never consolidated. */
  quarantined: boolean;
}

export interface KnowledgeValidation {
  validator_id: string;
  validator_kind: Exclude<AttestationProducer, 'self'>;
  validated_at: string;
  evidence_ids: string[];
  confidence: number;
  /** Independent evidence sources behind the validation (>= 2 for `verified` promotion). */
  independent_sources: number;
}

export interface KnowledgeRecord {
  memory_id: string;
  contract_version: string;
  revision: number;
  tier: Exclude<MemoryTier, 'working'>;
  state: KnowledgeState;
  subject: string;
  statement: string;
  attributes: Record<string, string | number | boolean>;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  provenance: Provenance;
  relationships: MemoryRelationship[];
  validation: KnowledgeValidation | null;
  contradictions: string[];
  supersedes: string | null;
  mission_id: string;
  brain_id: string;
  retention: LearningRetention;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeTombstone {
  tombstone_id: string;
  memory_id: string;
  last_revision: number;
  reason: string;
  record_digest: string;
  tombstoned_at: string;
}

export interface ExperienceFilter {
  mission_id?: string;
  brain_id?: string;
  outcome?: Outcome;
  kind?: ExperienceKind;
  strategy_id?: string;
  capability_id?: string;
  captured_after?: string;
  captured_before?: string;
  include_quarantined?: boolean;
  limit?: number;
}

export interface KnowledgeFilter {
  mission_id?: string;
  brain_id?: string;
  tier?: Exclude<MemoryTier, 'working'>;
  state?: KnowledgeState;
  subject?: string;
  limit?: number;
}

/** The storage port. Both adapters (process-local and D1) implement it asynchronously. */
export interface LearningStore {
  appendExperience(record: ExperienceRecord): Promise<'created' | 'duplicate'>;
  getExperience(experience_id: string): Promise<ExperienceRecord | null>;
  listExperiences(filter: ExperienceFilter): Promise<ExperienceRecord[]>;

  appendKnowledgeRevision(record: KnowledgeRecord, expected_revision: number): Promise<'created' | 'revision_conflict'>;
  getKnowledge(memory_id: string): Promise<KnowledgeRecord | null>;
  listKnowledgeRevisions(memory_id: string): Promise<KnowledgeRecord[]>;
  listKnowledge(filter: KnowledgeFilter): Promise<KnowledgeRecord[]>;
  appendTombstone(tombstone: KnowledgeTombstone): Promise<'created' | 'duplicate'>;

  appendReward(record: RewardRecord): Promise<'created' | 'duplicate'>;
  getReward(reward_id: string): Promise<RewardRecord | null>;
  listRewards(mission_id: string, limit: number): Promise<RewardRecord[]>;

  appendAdaptation(record: AdaptationRecord, expected_revision: number): Promise<'created' | 'revision_conflict'>;
  getAdaptation(adaptation_id: string): Promise<AdaptationRecord | null>;
  listAdaptationRevisions(adaptation_id: string): Promise<AdaptationRecord[]>;
  listAdaptations(mission_id: string, limit: number): Promise<AdaptationRecord[]>;

  appendExperimentRevision(record: ExperimentRecord, expected_revision: number): Promise<'created' | 'revision_conflict'>;
  getExperiment(experiment_id: string): Promise<ExperimentRecord | null>;
  listExperiments(mission_id: string, limit: number): Promise<ExperimentRecord[]>;
}

// ---------------------------------------------------------------------------
// Reward contracts
// ---------------------------------------------------------------------------

/** Base dimensions. The type stays open: an extension may add its own dimension id. */
export const BASE_REWARD_DIMENSIONS = [
  'task_correctness',
  'goal_completion',
  'evidence_quality',
  'reliability',
  'reasoning_consistency',
  'resource_efficiency',
  'latency',
  'recovery_quality',
  'collaboration_quality',
] as const;

export interface RewardDimensionObservation {
  dimension: string;
  /** Claimed value in [0,1]. The engine never trusts it directly. */
  value: number;
  confidence: number;
  evidence_ids: string[];
  evaluator_id: string;
  evaluator_group: string;
  producer_kind: AttestationProducer;
  independent: boolean;
  /** Value supported by independent evidence, when one exists. */
  supported_value: number | null;
  observed_at: string;
}

export const AGGREGATION_MODES = ['weighted', 'lexicographic', 'pareto'] as const;
export type AggregationMode = (typeof AGGREGATION_MODES)[number];

export interface AggregationPolicy {
  policy_id: string;
  version: string;
  mode: AggregationMode;
  weights: Record<string, number>;
  /** Ordered dimensions for lexicographic mode. */
  priority: string[];
  /** A dimension whose drop beyond tolerance flags a Goodhart risk. */
  guard_dimension: string | null;
  guard_tolerance: number;
  min_independent_evaluators: number;
  claimed_value_cap: number;
  max_inflation_delta: number;
  applies_to_domains: string[];
}

export interface RewardObservation {
  reward_id: string;
  contract_version: string;
  mission_id: string;
  brain_id: string;
  subject_id: string;
  domain: string;
  outcome: Outcome;
  dimensions: RewardDimensionObservation[];
  policy_id: string;
  policy_version: string;
  observed_at: string;
  delayed: boolean;
  /** Optional prior values used by the Goodhart guard; null means "no baseline". */
  baseline_dimensions: Record<string, number> | null;
}

export const REWARD_INTEGRITY_FLAGS = [
  'claimed_only',
  'self_reward',
  'inflation',
  'collusion',
  'goodhart',
  'out_of_domain',
  'policy_mismatch',
  'insufficient_independence',
  'uncertain',
] as const;
export type RewardIntegrityFlag = (typeof REWARD_INTEGRITY_FLAGS)[number];

export interface RewardRecord {
  reward_id: string;
  mission_id: string;
  brain_id: string;
  subject_id: string;
  domain: string;
  policy_id: string;
  policy_version: string;
  dimensions: Record<string, number>;
  aggregate: number | null;
  aggregate_vector: Record<string, number>;
  uncertainty: number;
  flags: RewardIntegrityFlag[];
  explanation: string;
  recomputable: boolean;
  recorded_at: string;
}

// ---------------------------------------------------------------------------
// Adaptation contracts
// ---------------------------------------------------------------------------

export const ADAPTATION_STATES = [
  'proposed',
  'experimental',
  'validated',
  'active',
  'rejected',
  'reverted',
] as const;
export type AdaptationState = (typeof ADAPTATION_STATES)[number];

export const ADAPTATION_TARGET_KINDS = [
  'strategy_selection',
  'cognitive_workflow',
  'collaboration_pattern',
  'retrieval_policy',
  'task_decomposition',
  'model_preference',
  'capability_association',
  'resource_allocation',
] as const;
export type AdaptationTargetKind = (typeof ADAPTATION_TARGET_KINDS)[number];

/** Kinds a learning system may never touch, whatever its evidence says (AD-49). */
export const PROTECTED_ADAPTATION_TARGETS = [
  'authority',
  'permission',
  'security_policy',
  'governance',
  'ownership',
] as const;

export const ADAPTATION_RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type AdaptationRiskLevel = (typeof ADAPTATION_RISK_LEVELS)[number];
export const RISK_RANK: Record<AdaptationRiskLevel, number> = { low: 0, medium: 1, high: 2 };

export interface AdaptationConfigSnapshot {
  config_id: string;
  revision: number;
  digest: string;
  value: Record<string, unknown>;
}

export interface AdaptationRecord {
  adaptation_id: string;
  contract_version: string;
  revision: number;
  state: AdaptationState;
  mission_id: string;
  brain_id: string;
  target_kind: AdaptationTargetKind;
  target_id: string;
  risk: AdaptationRiskLevel;
  rationale: string;
  evidence_ids: string[];
  previous_config: AdaptationConfigSnapshot;
  proposed_config: AdaptationConfigSnapshot;
  rollback_config: AdaptationConfigSnapshot;
  expected_benefit: string;
  expected_risks: string[];
  evaluation_method: string;
  resource_impact: Record<string, number>;
  compatibility: { core_range: string; extension_ids: string[] };
  requires_approval: boolean;
  approved_by: string | null;
  experiment_id: string | null;
  created_at: string;
  updated_at: string;
}

export const EXPERIMENT_STATES = [
  'planned',
  'running',
  'completed',
  'abandoned',
  'budget_exhausted',
] as const;
export type ExperimentState = (typeof EXPERIMENT_STATES)[number];

/** One guard dimension whose candidate mean fell below its baseline beyond tolerance. */
export interface GuardRegression {
  dimension: string;
  baseline: number;
  candidate: number;
  drop: number;
}

export interface ExperimentRecord {
  experiment_id: string;
  contract_version: string;
  revision: number;
  state: ExperimentState;
  mission_id: string;
  target_kind: AdaptationTargetKind;
  baseline_config_digest: string;
  candidate_config_digest: string;
  sample_size: number;
  min_samples: number;
  baseline_mean: number | null;
  candidate_mean: number | null;
  /** Guard readings are optional; experiments written before guards existed omit them. */
  guard_baseline_means?: Record<string, number>;
  guard_candidate_means?: Record<string, number>;
  guard_samples?: Record<string, number>;
  /** Frozen when the experiment starts so a later policy edit cannot loosen it. */
  guard_tolerance?: number;
  /** Non-empty means the candidate harmed a guard even if the target improved. */
  guard_regressions?: GuardRegression[];
  confidence: number;
  verdict: 'improved' | 'regressed' | 'inconclusive' | 'insufficient_sample' | null;
  shadow: boolean;
  resources_used: { iterations: number; wall_ms: number; records: number };
  limits: { max_iterations: number; max_wall_ms: number; max_records: number };
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Policy
// ---------------------------------------------------------------------------

export interface LearningPolicy {
  enabled: boolean;
  min_consolidation_support: number;
  min_independent_sources: number;
  max_patterns_per_run: number;
  max_experiences: number;
  max_knowledge_revisions: number;
  retrieval_limit: number;
  max_traversal_depth: number;
  max_traversal_nodes: number;
  allow_untrusted_experiences: boolean;
  min_samples_for_comparison: number;
  max_adaptations_per_mission: number;
  allow_low_risk_auto_activation: boolean;
}

export const DEFAULT_LEARNING_POLICY: LearningPolicy = {
  enabled: true,
  min_consolidation_support: 2,
  min_independent_sources: 2,
  max_patterns_per_run: 20,
  max_experiences: 10_000,
  max_knowledge_revisions: 50,
  retrieval_limit: 100,
  max_traversal_depth: 3,
  max_traversal_nodes: 200,
  allow_untrusted_experiences: false,
  min_samples_for_comparison: 5,
  max_adaptations_per_mission: 8,
  allow_low_risk_auto_activation: true,
};

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

function expectIdOf(issues: IssueList, value: unknown, path: string, kind: keyof typeof LEARNING_ID_PATTERNS): void {
  expectString(issues, value, path);
  if (typeof value === 'string' && !LEARNING_ID_PATTERNS[kind].test(value)) {
    issues.push({ path, message: `must match ${LEARNING_ID_PATTERNS[kind]}` });
  }
}

export function expectUnitInterval(issues: IssueList, value: unknown, path: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    issues.push({ path, message: 'must be a finite number in [0,1]' });
  }
}

function validateRetention(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const retention = value as Partial<LearningRetention>;
  expectEnum(issues, retention.class, `${path}.class`, RETENTION_CLASSES);
  if (retention.expires_at !== null && retention.expires_at !== undefined) {
    expectIsoTimestamp(issues, retention.expires_at, `${path}.expires_at`);
  }
}

function validateAttestation(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const attestation = value as Partial<EvidenceAttestation>;
  expectString(issues, attestation.evidence_id, `${path}.evidence_id`);
  expectEnum(issues, attestation.level, `${path}.level`, LEARNING_EVIDENCE_LEVELS);
  expectEnum(issues, attestation.producer_kind, `${path}.producer_kind`, ATTESTATION_PRODUCERS);
  expectString(issues, attestation.producer_id, `${path}.producer_id`);
  expectString(issues, attestation.producer_group, `${path}.producer_group`);
  check(issues, typeof attestation.independent === 'boolean', `${path}.independent`, 'must be a boolean');
  expectIsoTimestamp(issues, attestation.observed_at, `${path}.observed_at`);
  if (attestation.producer_kind === 'self' && attestation.independent === true) {
    issues.push({ path: `${path}.independent`, message: 'a self attestation cannot be independent' });
  }
}

export function independentAttestations(attestations: readonly EvidenceAttestation[]): EvidenceAttestation[] {
  return attestations.filter(
    (attestation) =>
      attestation.independent && attestation.producer_kind !== 'self' && EVIDENCE_LEVEL_RANK[attestation.level] >= 1,
  );
}

export function independentSourceCount(attestations: readonly EvidenceAttestation[]): number {
  return new Set(independentAttestations(attestations).map((attestation) => attestation.producer_group)).size;
}

export function isQuarantined(attestations: readonly EvidenceAttestation[]): boolean {
  return independentAttestations(attestations).length === 0;
}

export function validateExperienceRecord(value: unknown): ExperienceRecord {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<ExperienceRecord>;
  expectIdOf(issues, record.experience_id, '$.experience_id', 'experience');
  expectString(issues, record.contract_version, '$.contract_version');
  if (typeof record.contract_version === 'string' && !isVersion(record.contract_version)) {
    issues.push({ path: '$.contract_version', message: 'must be a semver string' });
  }
  expectIdOf(issues, record.memory_id, '$.memory_id', 'knowledge');
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  expectEnum(issues, record.kind, '$.kind', EXPERIENCE_KINDS);
  expectEnum(issues, record.outcome, '$.outcome', OUTCOMES);
  if (record.strategy_id !== null) expectString(issues, record.strategy_id, '$.strategy_id');
  if (expectArray(issues, record.capability_ids, '$.capability_ids')) {
    record.capability_ids!.forEach((id, index) => expectString(issues, id, `$.capability_ids[${index}]`));
  }
  expectPositiveInteger(issues, record.plan_version, '$.plan_version');
  expectString(issues, record.summary, '$.summary', { minLength: 8 });
  if (expectRecord(issues, record.context, '$.context')) {
    for (const [key, entry] of Object.entries(record.context)) {
      if (!['string', 'number', 'boolean'].includes(typeof entry)) {
        issues.push({ path: `$.context.${key}`, message: 'must be a string, number or boolean' });
      }
    }
  }
  if (expectArray(issues, record.evidence_ids, '$.evidence_ids', { minLength: 1 })) {
    record.evidence_ids!.forEach((id, index) => expectString(issues, id, `$.evidence_ids[${index}]`));
  }
  if (expectArray(issues, record.attestations, '$.attestations', { minLength: 1 })) {
    record.attestations!.forEach((entry, index) => validateAttestation(issues, entry, `$.attestations[${index}]`));
  }
  validateProvenance(issues, record.provenance, '$.provenance');
  validateRetention(issues, record.retention, '$.retention');
  expectIsoTimestamp(issues, record.captured_at, '$.captured_at');
  check(issues, typeof record.quarantined === 'boolean', '$.quarantined', 'must be a boolean');
  if (Array.isArray(record.attestations) && typeof record.quarantined === 'boolean') {
    const derived = isQuarantined(record.attestations as EvidenceAttestation[]);
    if (derived !== record.quarantined) {
      issues.push({ path: '$.quarantined', message: `must be ${derived} for the given attestations` });
    }
  }
  finish('ExperienceRecord', issues);
  return record as ExperienceRecord;
}

export function validateKnowledgeRecord(value: unknown): KnowledgeRecord {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<KnowledgeRecord>;
  expectIdOf(issues, record.memory_id, '$.memory_id', 'knowledge');
  expectString(issues, record.contract_version, '$.contract_version');
  expectPositiveInteger(issues, record.revision, '$.revision');
  expectEnum(issues, record.tier, '$.tier', ['episodic', 'semantic', 'procedural'] as const);
  expectEnum(issues, record.state, '$.state', KNOWLEDGE_STATES);
  expectString(issues, record.subject, '$.subject');
  expectString(issues, record.statement, '$.statement', { minLength: 8 });
  expectUnitInterval(issues, record.confidence, '$.confidence');
  expectUnitInterval(issues, record.uncertainty, '$.uncertainty');
  if (expectArray(issues, record.evidence_ids, '$.evidence_ids', { minLength: 1 })) {
    record.evidence_ids!.forEach((id, index) => expectString(issues, id, `$.evidence_ids[${index}]`));
  }
  validateProvenance(issues, record.provenance, '$.provenance');
  if (expectArray(issues, record.relationships, '$.relationships')) {
    record.relationships!.forEach((relationship, index) => {
      const path = `$.relationships[${index}]`;
      if (!expectRecord(issues, relationship, path)) return;
      expectEnum(issues, (relationship as MemoryRelationship).type, `${path}.type`, RELATIONSHIP_TYPES);
      expectString(issues, (relationship as MemoryRelationship).target_id, `${path}.target_id`);
    });
  }
  if (record.validation !== null) {
    const path = '$.validation';
    if (expectRecord(issues, record.validation, path)) {
      const validation = record.validation as Partial<KnowledgeValidation>;
      expectString(issues, validation.validator_id, `${path}.validator_id`);
      expectEnum(issues, validation.validator_kind, `${path}.validator_kind`, ['evaluator', 'human', 'external'] as const);
      expectIsoTimestamp(issues, validation.validated_at, `${path}.validated_at`);
      if (expectArray(issues, validation.evidence_ids, `${path}.evidence_ids`, { minLength: 1 })) {
        validation.evidence_ids!.forEach((id, index) => expectString(issues, id, `${path}.evidence_ids[${index}]`));
      }
      expectUnitInterval(issues, validation.confidence, `${path}.confidence`);
      expectNonNegativeNumber(issues, validation.independent_sources, `${path}.independent_sources`);
    }
  }
  if (expectArray(issues, record.contradictions, '$.contradictions')) {
    record.contradictions!.forEach((id, index) => expectString(issues, id, `$.contradictions[${index}]`));
  }
  if (record.supersedes !== null) expectIdOf(issues, record.supersedes, '$.supersedes', 'knowledge');
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  validateRetention(issues, record.retention, '$.retention');
  expectIsoTimestamp(issues, record.created_at, '$.created_at');
  expectIsoTimestamp(issues, record.updated_at, '$.updated_at');
  if (record.state === 'validated' && record.validation === null) {
    issues.push({ path: '$.validation', message: 'validated knowledge requires a validation record' });
  }
  finish('KnowledgeRecord', issues);
  return record as KnowledgeRecord;
}

export function validateRewardObservation(value: unknown): RewardObservation {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<RewardObservation>;
  expectIdOf(issues, record.reward_id, '$.reward_id', 'reward');
  expectString(issues, record.contract_version, '$.contract_version');
  expectString(issues, record.mission_id, '$.mission_id');
  expectString(issues, record.brain_id, '$.brain_id');
  expectString(issues, record.subject_id, '$.subject_id');
  expectString(issues, record.domain, '$.domain');
  expectEnum(issues, record.outcome, '$.outcome', OUTCOMES);
  if (expectArray(issues, record.dimensions, '$.dimensions', { minLength: 1 })) {
    const seen = new Set<string>();
    record.dimensions!.forEach((dimension, index) => {
      const path = `$.dimensions[${index}]`;
      if (!expectRecord(issues, dimension, path)) return;
      const entry = dimension as Partial<RewardDimensionObservation>;
      expectString(issues, entry.dimension, `${path}.dimension`);
      if (typeof entry.dimension === 'string') {
        if (seen.has(entry.dimension)) issues.push({ path: `${path}.dimension`, message: 'duplicate dimension' });
        seen.add(entry.dimension);
      }
      expectUnitInterval(issues, entry.value, `${path}.value`);
      expectUnitInterval(issues, entry.confidence, `${path}.confidence`);
      if (expectArray(issues, entry.evidence_ids, `${path}.evidence_ids`, { minLength: 1 })) {
        entry.evidence_ids!.forEach((id, i) => expectString(issues, id, `${path}.evidence_ids[${i}]`));
      }
      expectString(issues, entry.evaluator_id, `${path}.evaluator_id`);
      expectString(issues, entry.evaluator_group, `${path}.evaluator_group`);
      expectEnum(issues, entry.producer_kind, `${path}.producer_kind`, ATTESTATION_PRODUCERS);
      check(issues, typeof entry.independent === 'boolean', `${path}.independent`, 'must be a boolean');
      if (entry.supported_value !== null && entry.supported_value !== undefined) {
        expectUnitInterval(issues, entry.supported_value, `${path}.supported_value`);
      }
      expectIsoTimestamp(issues, entry.observed_at, `${path}.observed_at`);
    });
  }
  expectString(issues, record.policy_id, '$.policy_id');
  expectString(issues, record.policy_version, '$.policy_version');
  expectIsoTimestamp(issues, record.observed_at, '$.observed_at');
  check(issues, typeof record.delayed === 'boolean', '$.delayed', 'must be a boolean');
  if (record.baseline_dimensions !== null && record.baseline_dimensions !== undefined) {
    if (expectRecord(issues, record.baseline_dimensions, '$.baseline_dimensions')) {
      for (const [dimension, value] of Object.entries(record.baseline_dimensions)) {
        expectUnitInterval(issues, value, `$.baseline_dimensions.${dimension}`);
      }
    }
  }
  finish('RewardObservation', issues);
  return record as RewardObservation;
}

export function validateAggregationPolicy(value: unknown): AggregationPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<AggregationPolicy>;
  expectString(issues, policy.policy_id, '$.policy_id');
  expectString(issues, policy.version, '$.version');
  if (typeof policy.version === 'string' && !isVersion(policy.version)) {
    issues.push({ path: '$.version', message: 'must be a semver string' });
  }
  expectEnum(issues, policy.mode, '$.mode', AGGREGATION_MODES);
  if (expectRecord(issues, policy.weights, '$.weights')) {
    for (const [key, weight] of Object.entries(policy.weights)) {
      check(issues, typeof weight === 'number' && Number.isFinite(weight) && weight >= 0, `$.weights.${key}`, 'must be a non-negative number');
    }
    check(issues, Object.keys(policy.weights).length > 0, '$.weights', 'must weight at least one dimension');
  }
  if (expectArray(issues, policy.priority, '$.priority')) {
    policy.priority!.forEach((id, index) => expectString(issues, id, `$.priority[${index}]`));
  }
  if (policy.guard_dimension !== null) expectString(issues, policy.guard_dimension, '$.guard_dimension');
  expectUnitInterval(issues, policy.guard_tolerance, '$.guard_tolerance');
  expectPositiveInteger(issues, policy.min_independent_evaluators, '$.min_independent_evaluators');
  expectUnitInterval(issues, policy.claimed_value_cap, '$.claimed_value_cap');
  expectUnitInterval(issues, policy.max_inflation_delta, '$.max_inflation_delta');
  if (expectArray(issues, policy.applies_to_domains, '$.applies_to_domains')) {
    policy.applies_to_domains!.forEach((domain, index) => expectString(issues, domain, `$.applies_to_domains[${index}]`));
  }
  finish('AggregationPolicy', issues);
  return policy as AggregationPolicy;
}

export function validateLearningPolicy(value: unknown): LearningPolicy {
  const issues: IssueList = [];
  const policy = (expectRecord(issues, value, '$') ? value : {}) as Partial<LearningPolicy>;
  check(issues, typeof policy.enabled === 'boolean', '$.enabled', 'must be a boolean');
  for (const key of [
    'max_patterns_per_run',
    'max_experiences',
    'max_knowledge_revisions',
    'retrieval_limit',
    'max_traversal_depth',
    'max_traversal_nodes',
    'min_samples_for_comparison',
    'max_adaptations_per_mission',
  ] as const) {
    expectPositiveInteger(issues, policy[key], `$.${key}`);
  }
  expectNonNegativeNumber(issues, policy.min_consolidation_support, '$.min_consolidation_support');
  expectNonNegativeNumber(issues, policy.min_independent_sources, '$.min_independent_sources');
  check(issues, typeof policy.allow_untrusted_experiences === 'boolean', '$.allow_untrusted_experiences', 'must be a boolean');
  check(issues, typeof policy.allow_low_risk_auto_activation === 'boolean', '$.allow_low_risk_auto_activation', 'must be a boolean');
  finish('LearningPolicy', issues);
  return policy as LearningPolicy;
}

/** An extension-facing schema declaration is deliberately minimal: schemas are compared, not executed. */
export interface LearningEffectDeclaration {
  effect: string;
  protected: boolean;
}

export function validateLearningEffect(value: unknown): LearningEffectDeclaration {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<LearningEffectDeclaration>;
  expectString(issues, record.effect, '$.effect');
  check(issues, typeof record.protected === 'boolean', '$.protected', 'must be a boolean');
  finish('LearningEffectDeclaration', issues);
  return record as LearningEffectDeclaration;
}

export interface LearningSchemaBundle {
  input: SchemaRef;
  output: SchemaRef;
}

export function validateSchemaBundle(value: unknown): LearningSchemaBundle {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<LearningSchemaBundle>;
  validateSchemaRef(issues, record.input, '$.input');
  validateSchemaRef(issues, record.output, '$.output');
  finish('LearningSchemaBundle', issues);
  return record as LearningSchemaBundle;
}

/** Bounded resource envelope every extension must declare (M2.6 §3, §16). */
export interface LearningResourceEnvelope {
  max_records: number;
  max_ms: number;
  max_bytes: number;
}

export function validateResourceEnvelope(value: unknown): LearningResourceEnvelope {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<LearningResourceEnvelope>;
  for (const key of ['max_records', 'max_ms', 'max_bytes'] as const) {
    expectPositiveInteger(issues, record[key], `$.${key}`);
  }
  finish('LearningResourceEnvelope', issues);
  return record as LearningResourceEnvelope;
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
