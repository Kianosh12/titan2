/**
 * Phase 6 unified memory contracts.
 *
 * Adds five memory categories and a full lifecycle on top of the accepted M2.6
 * knowledge states. A stored or frequently retrieved memory is never thereby
 * validated: validation is a separate, evidence-checked revision.
 */
import type { Provenance } from '../contracts/common.js';
import type { MemoryRelationship } from '../learning/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const MEMORY_CONTRACT_VERSION = '1.0.0' as const;

export const MEMORY_CATEGORIES = ['working', 'episodic', 'semantic', 'procedural', 'reflective'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const MEMORY_STAGES = [
  'captured',
  'normalized',
  'provenance_attached',
  'classified',
  'deduplicated',
  'evaluated',
  'stored',
  'reconciled',
  'consolidated',
  'superseded',
  'expired',
  'archived',
] as const;
export type MemoryStage = (typeof MEMORY_STAGES)[number];

/**
 * What the record currently is, independent of where it sits in the pipeline.
 * Storing or frequently retrieving a record never moves it to `validated`.
 */
export const MEMORY_LIFECYCLE_STATES = [
  'observation',
  'hypothesis',
  'candidate',
  'validated',
  'superseded',
  'rejected',
  'archived',
] as const;
export type MemoryLifecycleState = (typeof MEMORY_LIFECYCLE_STATES)[number];

export const SHARE_SCOPES = ['brain', 'team', 'mission', 'global'] as const;
export type ShareScope = (typeof SHARE_SCOPES)[number];

export const MEMORY_LIMITS = {
  max_records: 4096,
  max_evidence: 64,
  max_sources: 32,
  max_attributes: 32,
  max_statement: 4000,
  max_candidates_per_scan: 8,
} as const;

export interface MemoryScopeV1 {
  mission_id: string;
  brain_id: string;
  team_ids: string[];
  domains: string[];
  share: ShareScope;
}

export interface MemoryValidationV1 {
  validator_id: string;
  validator_kind: 'evaluator' | 'human' | 'external';
  validated_at: string;
  evidence_ids: string[];
  confidence: number;
  independent_sources: number;
}

export interface MemoryRecordV1 {
  memory_id: string;
  contract_version: string;
  revision: number;
  category: MemoryCategory;
  stage: MemoryStage;
  lifecycle: MemoryLifecycleState;
  subject: string;
  statement: string;
  attributes: Record<string, string | number | boolean>;
  confidence: number;
  uncertainty: number;
  evidence_ids: string[];
  source_memory_ids: string[];
  provenance: Provenance;
  validation: MemoryValidationV1 | null;
  owner_brain_id: string;
  mission_id: string;
  scope: MemoryScopeV1;
  retention: { class: 'ephemeral' | 'mission' | 'durable'; expires_at: string | null };
  retrieval: { priority: number; usage_count: number; last_used_at: string | null };
  relationships: MemoryRelationship[];
  contradictions: string[];
  supersedes: string | null;
  content_digest: string;
  archived_reason: string | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface MemoryTombstoneV1 {
  tombstone_id: string;
  memory_id: string;
  last_revision: number;
  reason: string;
  record_digest: string;
  granted_by: string;
  tombstoned_at: string;
}

export interface MemoryLifecyclePolicy {
  policy_id: string;
  max_records: number;
  max_pending: number;
  min_independent_sources: number;
  /** Unvalidated captures are capped here; validation may raise it later. */
  unvalidated_confidence_cap: number;
  /** Priority decays by this factor per day since last use; floor keeps it retrievable. */
  priority_decay_per_day: number;
  priority_floor: number;
}

export const DEFAULT_MEMORY_POLICY: MemoryLifecyclePolicy = {
  policy_id: 'mem_policy_v1',
  max_records: 2048,
  max_pending: 512,
  min_independent_sources: 2,
  unvalidated_confidence_cap: 0.5,
  priority_decay_per_day: 0.05,
  priority_floor: 0.1,
};

/** Stages whose records may answer a retrieval, always with their real state. */
export const RETRIEVABLE_STAGES: readonly MemoryStage[] = ['stored', 'reconciled', 'consolidated', 'superseded', 'expired'];

function fail(message: string): never {
  throw new HierarchyError('invalid_contract', message);
}

function clamp01(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0 || value > 1) fail(`${field} must be 0..1`);
  return value;
}

export function normalizeStatement(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function memoryContentDigest(
  subject: string,
  statement: string,
  evidenceIds: readonly string[],
  category = '',
): string {
  const input = `${category}|${normalizeStatement(subject)}|${normalizeStatement(statement)}|${[...new Set(evidenceIds)].sort().join(',')}`;
  let hash = 5381;
  for (let index = 0; index < input.length; index += 1) hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0;
  return `mdg_${hash.toString(16).padStart(8, '0')}`;
}

export function validateMemoryRecord(value: unknown): MemoryRecordV1 {
  if (typeof value !== 'object' || value === null) fail('memory record must be an object');
  const record = value as Partial<MemoryRecordV1>;
  if (record.contract_version !== MEMORY_CONTRACT_VERSION) fail(`unsupported memory contract ${String(record.contract_version)}`);
  if (typeof record.memory_id !== 'string' || !/^mry_[A-Za-z0-9._:-]{1,80}$/.test(record.memory_id)) fail('$.memory_id must match mry_<name>');
  if (!Number.isInteger(record.revision) || (record.revision as number) < 1) fail('$.revision must be positive');
  if (!MEMORY_CATEGORIES.includes(record.category as MemoryCategory)) fail('$.category is unknown');
  if (!MEMORY_STAGES.includes(record.stage as MemoryStage)) fail('$.stage is unknown');
  if (!MEMORY_LIFECYCLE_STATES.includes(record.lifecycle as MemoryLifecycleState)) fail('$.lifecycle is unknown');
  if (record.lifecycle === 'validated' && !record.validation) fail('$.lifecycle=validated requires a validation record');
  if (typeof record.subject !== 'string' || record.subject.trim().length === 0) fail('$.subject is required');
  if (typeof record.statement !== 'string' || record.statement.trim().length === 0) fail('$.statement is required');
  if (record.statement.length > MEMORY_LIMITS.max_statement) fail(`$.statement exceeds ${MEMORY_LIMITS.max_statement}`);
  clamp01(record.confidence, '$.confidence');
  clamp01(record.uncertainty, '$.uncertainty');
  if (!Array.isArray(record.evidence_ids) || record.evidence_ids.length === 0) fail('$.evidence_ids must not be empty');
  if (record.evidence_ids.length > MEMORY_LIMITS.max_evidence) fail(`$.evidence_ids exceeds ${MEMORY_LIMITS.max_evidence}`);
  if (!Array.isArray(record.source_memory_ids) || record.source_memory_ids.length > MEMORY_LIMITS.max_sources) fail('$.source_memory_ids is invalid');
  if (!record.scope || !SHARE_SCOPES.includes(record.scope.share)) fail('$.scope.share is unknown');
  if (!record.retrieval || typeof record.retrieval.priority !== 'number') fail('$.retrieval.priority is required');
  clamp01(record.retrieval.priority, '$.retrieval.priority');
  if (record.validation !== null && record.validation !== undefined) {
    const validation = record.validation;
    if (!Array.isArray(validation.evidence_ids) || validation.evidence_ids.length === 0) fail('$.validation.evidence_ids must not be empty');
    if (validation.independent_sources < 1) fail('$.validation.independent_sources must be positive');
    if (validation.validator_kind === 'evaluator' && validation.validator_id.length === 0) fail('$.validation.validator_id is required');
  }
  return record as MemoryRecordV1;
}

export function isLegacyValidated(record: Pick<MemoryRecordV1, 'validation' | 'stage'>): boolean {
  return record.validation !== null && (record.stage === 'evaluated' || record.stage === 'stored' || record.stage === 'reconciled' || record.stage === 'consolidated');
}
