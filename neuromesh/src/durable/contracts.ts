/**
 * Asynchronous durable persistence contracts (M2.3, L0).
 *
 * Phase 1 persistence stays synchronous and untouched; this is a separate,
 * additive boundary. Nothing here imports a database, a driver or a Worker API,
 * so every adapter is replaceable without touching cognitive logic.
 */

import type { AuthorityDecisionRecord } from '../authority/enforcer.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import type { BrainDecision } from '../contracts/decision.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import type { MissionDefinition } from '../contracts/mission.js';
import type { CognitivePolicy } from '../cognitive/runtime.js';
import type { CognitiveStage, Plan } from '../cognitive/contracts.js';
import type { CycleStatus } from '../cognitive/cycle.js';
import type { AvailableEvidence, DecisionOption, EvaluationOutput, KnowledgeQuery, MemoryEntry } from '../cognitive/contracts.js';
import type { CycleState, StageRunSummary } from '../cognitive/cycle.js';
import type { CycleWorkingState } from '../cognitive/runtime.js';
import type { CycleTraceEntry } from '../cognitive/trace.js';
import type { DurableError, DurableResult } from './errors.js';

export const DURABLE_CONTRACT_VERSION = '1.0.0' as const;
export const CHECKPOINT_ENVELOPE_VERSION = '2.0.0' as const;
export const JOURNAL_SCHEMA_VERSION = '1.0.0' as const;

/** Payloads are bounded so a checkpoint or an event stays a small D1 row. */
export const MAX_EVENT_PAYLOAD_BYTES = 8_192;
export const MAX_EVENTS_PER_COMMIT = 16;
export const MAX_JOURNAL_PAGE = 500;

export const DEFAULT_LEASE_TTL_MS = 30_000;
export const MAX_LEASE_TTL_MS = 300_000;
export const MAX_LEASE_RENEWALS = 10;

/* ------------------------------------------------------------------ */
/* Mission snapshot and revision                                       */
/* ------------------------------------------------------------------ */

/**
 * `revision` starts at 0 on creation and increases by exactly one per commit.
 * Every commit is a compare-and-swap on this value.
 */
export interface MissionSnapshot {
  mission_id: string;
  revision: number;
  commit_token: string;
  state: string;
  plan_version: number;
  next_unit_index: number;
  brain_id: string;
  updated_at: string;
}

export interface MissionProgress {
  state: string;
  plan_version: number;
  next_unit_index: number;
  updated_at: string;
}

/* ------------------------------------------------------------------ */
/* Checkpoint                                                          */
/* ------------------------------------------------------------------ */

/**
 * The persisted form of a checkpoint envelope: the envelope is JSON, and its
 * digest is stored beside it so a loader can reject tampering before parsing.
 */
export interface StoredCheckpoint {
  checkpoint_id: string;
  mission_id: string;
  revision: number;
  sequence: number;
  idempotency_key: string;
  commit_token: string;
  schema_version: string;
  contract_version: string;
  envelope_json: string;
  digest: string;
}

/** The decision a checkpoint was committed under, kept as historical evidence. */
export interface CheckpointDecisionReference {
  decision_id: string;
  selected_plan_id: string;
  area: string;
  /** The validated BrainDecision exactly as the decision stage produced it. */
  decision: BrainDecision;
  /** Historical evidence only; never current authorization. */
  authority_record: AuthorityDecisionRecord;
}

export interface EvidenceReference {
  evidence_id: string;
  digest: string;
  producer: string;
  captured_at: string;
}

/**
 * Validated runtime state for resumption. Mission and brain are NOT stored: a
 * loader supplies the current trusted definitions, so a stale or widened
 * contract can never ride along inside a checkpoint.
 */
export interface CheckpointRuntimeState {
  cycle_id: string;
  deterministic_key: string;
  stage: CognitiveStage;
  order: number;
  revisions: number;
  plans: Plan[];
  evaluations: EvaluationOutput[];
  stage_runs: StageRunSummary[];
  transitions: CycleState['transitions'];
  working: CycleWorkingState;
  memory: { working: MemoryEntry[]; durable: MemoryEntry[] };
  evidence: AvailableEvidence[];
  knowledge_queries: KnowledgeQuery[];
  decision_options: DecisionOption[];
  policy: CognitivePolicy;
  trace_entries: CycleTraceEntry[];
  trace_order: number;
}

export interface CheckpointIntegrity {
  algorithm: 'sha-256';
  digest: string;
  previous_digest: string | null;
}

/**
 * Versioned checkpoint envelope. It carries validated runtime state only:
 * never raw chain-of-thought, secrets, credentials or the unrestricted mission
 * input.
 */
export interface CheckpointEnvelopeV2 {
  envelope_version: string;
  schema_version: string;
  contract_version: string;
  checkpoint_id: string;
  cycle_id: string;
  mission_id: string;
  brain_id: string;
  brain_type: string;
  sequence: number;
  revision: number;
  stage: CognitiveStage;
  cycle_status: CycleStatus;
  plan: Plan;
  plan_version: number;
  plan_history: { plan_id: string; version: number }[];
  decision: CheckpointDecisionReference | null;
  evidence_refs: EvidenceReference[];
  ownership: BrainOwnership | null;
  required_capabilities: string[];
  policy: CognitivePolicy;
  runtime: CheckpointRuntimeState;
  memory: {
    working_keys: string[];
    durable_keys: string[];
  };
  authority_history: {
    allowed: boolean;
    outcome: string;
    record_id: string | null;
    evaluated_at: string;
    reasons: string[];
  };
  created_logical_sequence: number;
  created_at: string;
  integrity: CheckpointIntegrity;
}

/* ------------------------------------------------------------------ */
/* Event journal                                                       */
/* ------------------------------------------------------------------ */

export const JOURNAL_EVENT_KINDS = ['command', 'domain_event', 'checkpoint', 'artifact'] as const;
export type JournalEventKind = (typeof JOURNAL_EVENT_KINDS)[number];

export const JOURNAL_EVENT_TYPES = [
  'mission.created',
  'mission.started',
  'mission.paused',
  'mission.resumed',
  'mission.completed',
  'mission.failed',
  'stage.completed',
  'stage.failed',
  'checkpoint.committed',
  'decision.made',
  'recovery.requested',
  'recovery.recovered',
  'recovery.rejected',
  'recovery.conflict',
  'artifact.produced',
] as const;
export type JournalEventType = (typeof JOURNAL_EVENT_TYPES)[number];

export interface JournalEvent {
  event_id: string;
  mission_id: string;
  revision: number;
  sequence: number;
  event_kind: JournalEventKind;
  event_type: JournalEventType;
  stage_id: string | null;
  brain_id: string;
  correlation_id: string;
  idempotency_key: string | null;
  recorded_at: string;
  logical_sequence: number;
  payload: Record<string, unknown>;
  schema_version: string;
}

export interface JournalReadOptions {
  from_sequence?: number;
  limit?: number;
}

/* ------------------------------------------------------------------ */
/* Idempotency                                                         */
/* ------------------------------------------------------------------ */

export interface IdempotencyRecord {
  mission_id: string;
  idempotency_key: string;
  plan_version: number;
  unit_index: number;
  stage_id: string;
  payload_digest: string;
  checkpoint_id: string;
  commit_token: string;
  revision: number;
  sequence: number;
  created_at: string;
}

export type IdempotencyClassification = 'fresh' | 'replay' | 'invariant_violation';

/* ------------------------------------------------------------------ */
/* Execution leases                                                    */
/* ------------------------------------------------------------------ */

export interface ExecutionLease {
  mission_id: string;
  lease_id: string;
  owner_id: string;
  fencing_token: number;
  revision: number;
  acquired_at: string;
  expires_at: string;
  renewals: number;
}

export interface LeaseFence {
  lease_id: string;
  fencing_token: number;
}

export interface LeaseRequest {
  mission_id: string;
  lease_id: string;
  owner_id: string;
  ttl_ms: number;
  now: string;
}

export interface LeaseRenewRequest {
  mission_id: string;
  lease_id: string;
  fencing_token: number;
  ttl_ms: number;
  now: string;
  max_renewals: number;
}

/* ------------------------------------------------------------------ */
/* Recovery                                                            */
/* ------------------------------------------------------------------ */

export const RECOVERY_STATES = [
  'recoverable',
  'recovery_pending',
  'recovering',
  'recovered',
  'recovery_rejected',
  'recovery_conflict',
  'permanently_failed',
] as const;
export type RecoveryState = (typeof RECOVERY_STATES)[number];

/** States that are persisted; `recoverable` is an assessment, not a record. */
export const PERSISTED_RECOVERY_STATES = [
  'recovery_pending',
  'recovering',
  'recovered',
  'recovery_rejected',
  'recovery_conflict',
  'permanently_failed',
] as const;
export type PersistedRecoveryState = (typeof PERSISTED_RECOVERY_STATES)[number];

export interface RecoveryMetadata {
  mission_id: string;
  request_id: string;
  state: PersistedRecoveryState;
  attempts: number;
  checkpoint_id: string | null;
  reasons: string[];
  updated_at: string;
}

/* ------------------------------------------------------------------ */
/* Commit protocol                                                     */
/* ------------------------------------------------------------------ */

export type CommitConflictReason =
  | 'stale_revision'
  | 'duplicate_key'
  | 'fence_violation'
  | 'lease_expired'
  | 'commit_token_consumed'
  | 'storage_failure';

export interface CommitRequest {
  mission_id: string;
  expected_revision: number;
  commit_token: string;
  progress: MissionProgress;
  checkpoint: StoredCheckpoint;
  events: JournalEvent[];
  idempotency: IdempotencyRecord;
  lease: LeaseFence;
  recovery?: RecoveryMetadata;
}

export type CommitOutcome =
  | { kind: 'committed'; revision: number }
  | { kind: 'conflict'; reason: CommitConflictReason; revision: number | null };

/* ------------------------------------------------------------------ */
/* Adapter boundary                                                    */
/* ------------------------------------------------------------------ */

/**
 * The persistence port. `durable` is `true` only for a backend whose state
 * survives the process that wrote it; the L1 in-memory adapter reports `false`
 * and must never be used as evidence of durability.
 */
export interface DurablePersistence {
  readonly backend: string;
  readonly durable: boolean;

  createMission(mission: MissionSnapshot): Promise<DurableResult<MissionSnapshot>>;
  loadMission(mission_id: string): Promise<DurableResult<MissionSnapshot | null>>;

  commit(request: CommitRequest): Promise<DurableResult<CommitOutcome>>;

  readCheckpoint(mission_id: string, checkpoint_id: string): Promise<DurableResult<StoredCheckpoint | null>>;
  latestCheckpoint(mission_id: string): Promise<DurableResult<StoredCheckpoint | null>>;
  listCheckpoints(mission_id: string, limit?: number): Promise<DurableResult<StoredCheckpoint[]>>;

  readJournal(mission_id: string, options?: JournalReadOptions): Promise<DurableResult<JournalEvent[]>>;
  lastJournalSequence(mission_id: string): Promise<DurableResult<number>>;

  getIdempotency(mission_id: string, key: string): Promise<DurableResult<IdempotencyRecord | null>>;

  readLease(mission_id: string): Promise<DurableResult<ExecutionLease | null>>;
  acquireLease(request: LeaseRequest): Promise<DurableResult<ExecutionLease>>;
  renewLease(request: LeaseRenewRequest): Promise<DurableResult<ExecutionLease>>;
  releaseLease(mission_id: string, lease_id: string): Promise<DurableResult<{ released: boolean }>>;

  readRecovery(mission_id: string): Promise<DurableResult<RecoveryMetadata | null>>;
  writeRecovery(metadata: RecoveryMetadata): Promise<DurableResult<RecoveryMetadata>>;
}

/* ------------------------------------------------------------------ */
/* Trust boundary input                                                */
/* ------------------------------------------------------------------ */

/**
 * Everything the validator is allowed to trust is injected here. Nothing is
 * read from the checkpoint itself except the state it claims to have had.
 */
export interface CheckpointTrustContext {
  mission: MissionDefinition;
  brains: readonly BrainContractV2[];
  ownership: BrainOwnership | null;
  grants: readonly DelegationGrantContract[];
  revocations: readonly DelegationRevocationContract[];
  registry_brains?: readonly BrainContractV2[];
  expected_revision: number;
  last_event_sequence: number;
  previous_digest: string | null;
  now: string;
}

export interface CheckpointTrustDecision {
  state: Extract<RecoveryState, 'recoverable' | 'recovery_rejected' | 'recovery_conflict'>;
  reasons: string[];
  decision: BrainDecision | null;
  plan: Plan | null;
  error: DurableError | null;
}

export type { DurableResult };
