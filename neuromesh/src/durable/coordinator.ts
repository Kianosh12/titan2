/**
 * Execution coordinator (M2.3).
 *
 * Owns the order of a durable write: idempotency classification, checkpoint
 * sealing, event sequencing, lease fencing and the single backend commit. It
 * holds no state of its own, so a fresh coordinator can finish a paused mission
 * exactly where the previous process stopped.
 */

import type { CognitiveCycleCheckpoint } from '../cognitive/runtime.js';
import type {
  CheckpointDecisionReference,
  CheckpointEnvelopeV2,
  CheckpointRuntimeState,
  CommitConflictReason,
  CommitRequest,
  DurablePersistence,
  ExecutionLease,
  JournalEvent,
  JournalEventKind,
  JournalEventType,
  LeaseFence,
  MissionProgress,
  MissionSnapshot,
  RecoveryMetadata,
  StoredCheckpoint,
} from './contracts.js';
import {
  DEFAULT_LEASE_TTL_MS,
  JOURNAL_SCHEMA_VERSION,
  MAX_EVENTS_PER_COMMIT,
} from './contracts.js';
import { canonicalJson, digestOf, logicalOperationKey, sha256Hex } from './canonical.js';
import { sealCheckpointEnvelope } from './checkpoint.js';
import { checkEventSequence, redactPayload, validateJournalEvent } from './journal.js';
import { checkExpectedRevision, classifyIdempotency } from './revision.js';
import { fail, durableError, ok, type DurableResult } from './errors.js';

export interface CoordinatorConfig {
  persistence: DurablePersistence;
  now?: () => string;
  lease_ttl_ms?: number;
}

export interface EventDraft {
  event_kind: JournalEventKind;
  event_type: JournalEventType;
  stage_id: string | null;
  payload: Record<string, unknown>;
}

export interface CommitInput {
  mission_id: string;
  expected_revision: number;
  lease: LeaseFence;
  checkpoint: CognitiveCycleCheckpoint;
  runtime: CheckpointRuntimeState;
  plan_history: { plan_id: string; version: number }[];
  decision: CheckpointDecisionReference | null;
  required_capabilities: string[];
  authority_history: CheckpointEnvelopeV2['authority_history'];
  progress: MissionProgress;
  unit_index: number;
  events: EventDraft[];
  correlation_id?: string;
  recovery?: RecoveryMetadata;
}

export interface CommitReceipt {
  status: 'committed' | 'replayed';
  mission_id: string;
  revision: number;
  checkpoint_id: string;
  sequence: number;
  events: JournalEvent[];
}

export class ExecutionCoordinator {
  readonly #persistence: DurablePersistence;
  readonly #now: () => string;
  readonly #leaseTtlMs: number;

  constructor(config: CoordinatorConfig) {
    this.#persistence = config.persistence;
    this.#now = config.now ?? (() => new Date().toISOString());
    this.#leaseTtlMs = config.lease_ttl_ms ?? DEFAULT_LEASE_TTL_MS;
  }

  get persistence(): DurablePersistence {
    return this.#persistence;
  }

  async createMission(input: {
    mission_id: string;
    brain_id: string;
    plan_version?: number;
    state?: string;
  }): Promise<DurableResult<MissionSnapshot>> {
    const snapshot: MissionSnapshot = {
      mission_id: input.mission_id,
      revision: 0,
      commit_token: 'genesis',
      state: input.state ?? 'created',
      plan_version: input.plan_version ?? 0,
      next_unit_index: 0,
      brain_id: input.brain_id,
      updated_at: this.#now(),
    };
    return this.#persistence.createMission(snapshot);
  }

  async acquire(mission_id: string, owner_id: string): Promise<DurableResult<ExecutionLease>> {
    const leaseId = `lease_${await sha256Hex(`${mission_id}:${owner_id}:${this.#now()}`)}`.slice(0, 48);
    return this.#persistence.acquireLease({
      mission_id,
      lease_id: leaseId,
      owner_id,
      ttl_ms: this.#leaseTtlMs,
      now: this.#now(),
    });
  }

  async commit(input: CommitInput): Promise<DurableResult<CommitReceipt>> {
    const persistence = this.#persistence;
    const mission = await persistence.loadMission(input.mission_id);
    if (!mission.ok) return mission;
    if (mission.value === null) return fail('not_found', `mission ${input.mission_id} does not exist`);
    const current = mission.value;

    const stageId = input.checkpoint.stage;
    const key = await logicalOperationKey({
      mission_id: input.mission_id,
      plan_version: input.progress.plan_version,
      unit_index: input.unit_index,
      stage_id: stageId,
    });
    // The canonical payload is a pure function of the operation's inputs and
    // outputs. It never contains a timestamp, a worker id or an invocation token.
    const payloadDigest = await digestOf({
      plan: input.runtime.working.plan,
      decision: input.decision === null ? null : input.decision.decision_id,
      stage: stageId,
      unit_index: input.unit_index,
      runtime: input.runtime,
      plan_history: input.plan_history,
      progress: { state: input.progress.state, plan_version: input.progress.plan_version },
    });

    // Replay is decided on the key and payload, before the revision check: a
    // retry after a successful commit must be recognised, not reported stale.
    const existing = await persistence.getIdempotency(input.mission_id, key);
    if (!existing.ok) return existing;
    const classification = classifyIdempotency(existing.value, payloadDigest);
    if (classification === 'replay') {
      const record = existing.value!;
      return ok({
        status: 'replayed',
        mission_id: input.mission_id,
        revision: record.revision,
        checkpoint_id: record.checkpoint_id,
        sequence: record.sequence,
        events: [],
      });
    }
    if (classification === 'invariant_violation') {
      return fail('idempotency_conflict', 'the same logical operation key is presented with a different payload', {
        idempotency_key: key,
        stored_digest: existing.value!.payload_digest,
        incoming_digest: payloadDigest,
      });
    }

    const revision = checkExpectedRevision(current, input.expected_revision);
    if (!revision.ok) return { ok: false, error: revision.error! };

    const lastSequence = await persistence.lastJournalSequence(input.mission_id);
    if (!lastSequence.ok) return lastSequence;
    const previous = await persistence.latestCheckpoint(input.mission_id);
    if (!previous.ok) return previous;
    const previousDigest = previous.value?.digest ?? null;

    if (input.events.length > MAX_EVENTS_PER_COMMIT) {
      return fail('invalid_input', `at most ${MAX_EVENTS_PER_COMMIT} events can be committed at once`);
    }

    const nextRevision = current.revision + 1;
    const now = this.#now();
    const correlationId = input.correlation_id ?? input.checkpoint.cycle_id;
    const events = await this.#buildEvents(input, key, nextRevision, lastSequence.value, correlationId, now);
    const sequenceCheck = checkEventSequence(events, lastSequence.value);
    if (!sequenceCheck.ok) {
      return fail(sequenceCheck.reason === 'duplicate' ? 'duplicate_event' : 'sequence_gap', sequenceCheck.detail);
    }

    const commitToken = await sha256Hex(
      canonicalJson(['commit', key, payloadDigest, input.expected_revision]),
    );
    const checkpointId = `ckp_${(await sha256Hex(canonicalJson([key, payloadDigest]))).slice(0, 32)}`;
    const sequence = lastSequence.value + events.length;

    const envelope = await sealCheckpointEnvelope({
      checkpoint_id: checkpointId,
      mission_id: input.mission_id,
      brain_id: String(input.checkpoint.brain_id),
      brain_type: input.checkpoint.brain_type,
      revision: nextRevision,
      sequence,
      plan_version: input.progress.plan_version,
      plan_history: input.plan_history,
      created_logical_sequence: sequence,
      created_at: now,
      previous_digest: previousDigest,
      checkpoint: input.checkpoint,
      runtime: input.runtime,
      decision: input.decision,
      evidence_refs: await Promise.all(
        input.runtime.evidence.map(async (entry) => ({
          evidence_id: entry.evidence_id,
          digest: await sha256Hex(canonicalJson(entry)),
          producer: `${entry.source.kind}:${entry.source.ref}`,
          captured_at: entry.observed_at,
        })),
      ),
      required_capabilities: input.required_capabilities,
      authority_history: input.authority_history,
    });

    const stored: StoredCheckpoint = {
      checkpoint_id: checkpointId,
      mission_id: input.mission_id,
      revision: nextRevision,
      sequence,
      idempotency_key: key,
      commit_token: commitToken,
      schema_version: envelope.schema_version,
      contract_version: envelope.contract_version,
      envelope_json: canonicalJson(envelope),
      digest: envelope.integrity.digest,
    };

    const request: CommitRequest = {
      mission_id: input.mission_id,
      expected_revision: input.expected_revision,
      commit_token: commitToken,
      progress: input.progress,
      checkpoint: stored,
      events,
      idempotency: {
        mission_id: input.mission_id,
        idempotency_key: key,
        plan_version: input.progress.plan_version,
        unit_index: input.unit_index,
        stage_id: stageId,
        payload_digest: payloadDigest,
        checkpoint_id: checkpointId,
        commit_token: commitToken,
        revision: nextRevision,
        sequence,
        created_at: now,
      },
      lease: input.lease,
      ...(input.recovery === undefined ? {} : { recovery: input.recovery }),
    };

    const outcome = await persistence.commit(request);
    if (!outcome.ok) return outcome;
    if (outcome.value.kind === 'conflict') {
      return { ok: false, error: conflictError(outcome.value.reason, outcome.value.revision) };
    }
    return ok({
      status: 'committed',
      mission_id: input.mission_id,
      revision: outcome.value.revision,
      checkpoint_id: checkpointId,
      sequence,
      events,
    });
  }

  async #buildEvents(
    input: CommitInput,
    key: string,
    revision: number,
    afterSequence: number,
    correlationId: string,
    now: string,
  ): Promise<JournalEvent[]> {
    const events: JournalEvent[] = [];
    for (const [index, draft] of input.events.entries()) {
      const sequence = afterSequence + index + 1;
      const eventId = `evt_${(await sha256Hex(`${key}:${sequence}`)).slice(0, 32)}`;
      const event: JournalEvent = {
        event_id: eventId,
        mission_id: input.mission_id,
        revision,
        sequence,
        event_kind: draft.event_kind,
        event_type: draft.event_type,
        stage_id: draft.stage_id,
        brain_id: String(input.checkpoint.brain_id),
        correlation_id: correlationId,
        idempotency_key: key,
        recorded_at: now,
        logical_sequence: sequence,
        payload: redactPayload(draft.payload),
        schema_version: JOURNAL_SCHEMA_VERSION,
      };
      const issues = validateJournalEvent(event);
      if (issues.length > 0) throw new Error(`invalid journal event: ${issues.join('; ')}`);
      events.push(event);
    }
    return events;
  }
}

function conflictError(reason: CommitConflictReason, revision: number | null) {
  const details = revision === null ? {} : { revision };
  switch (reason) {
    case 'stale_revision':
      return durableError('stale_revision', 'another worker advanced the mission revision', details);
    case 'duplicate_key':
      return durableError('idempotency_conflict', 'the idempotency key is already committed', details);
    case 'fence_violation':
      return durableError('fence_violation', 'a newer lease holder owns this mission', details);
    case 'lease_expired':
      return durableError('lease_expired', 'the execution lease expired before the commit', details);
    case 'commit_token_consumed':
      return durableError('idempotency_conflict', 'the commit token was already consumed', details);
    default:
      return durableError('storage_failure', 'the persistence backend refused the commit', details);
  }
}
