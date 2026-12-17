/**
 * Recovery manager (M2.3).
 *
 * Recovery is a decision, not an action: `assess` classifies a stalled mission
 * from storage, and `begin` records the attempt before any execution restarts.
 * Repeating a request never starts a second execution.
 */

import type {
  CheckpointEnvelopeV2,
  CheckpointTrustContext,
  CheckpointTrustDecision,
  DurablePersistence,
  ExecutionLease,
  MissionSnapshot,
  RecoveryMetadata,
  RecoveryState,
  StoredCheckpoint,
} from './contracts.js';
import { evaluateCheckpointForResume } from './trust.js';
import { fail, ok, durableError, type DurableResult } from './errors.js';

export const DEFAULT_MAX_RECOVERY_ATTEMPTS = 3;

const TERMINAL_RECOVERY_STATES: readonly RecoveryMetadata['state'][] = [
  'recovered',
  'recovery_rejected',
  'permanently_failed',
];

export type TrustFacts = Omit<
  CheckpointTrustContext,
  'expected_revision' | 'last_event_sequence' | 'previous_digest' | 'now'
>;

export interface RecoveryAssessment {
  mission_id: string;
  state: RecoveryState;
  mission: MissionSnapshot | null;
  lease: ExecutionLease | null;
  checkpoint: StoredCheckpoint | null;
  envelope: CheckpointEnvelopeV2 | null;
  trust: CheckpointTrustDecision | null;
  metadata: RecoveryMetadata | null;
  reasons: string[];
  requires_new_decision: boolean;
  safe_to_retry: boolean;
}

export interface BeginRecoveryRequest {
  mission_id: string;
  request_id: string;
  owner_id: string;
  now: string;
}

export interface RecoveryManagerConfig {
  persistence: DurablePersistence;
  now?: () => string;
  max_attempts?: number;
}

export class RecoveryManager {
  readonly #persistence: DurablePersistence;
  readonly #now: () => string;
  readonly #maxAttempts: number;

  constructor(config: RecoveryManagerConfig) {
    this.#persistence = config.persistence;
    this.#now = config.now ?? (() => new Date().toISOString());
    this.#maxAttempts = config.max_attempts ?? DEFAULT_MAX_RECOVERY_ATTEMPTS;
  }

  async assess(mission_id: string, facts: TrustFacts, owner_id: string): Promise<DurableResult<RecoveryAssessment>> {
    const persistence = this.#persistence;
    const mission = await persistence.loadMission(mission_id);
    if (!mission.ok) return mission;
    if (mission.value === null) return fail('not_found', `mission ${mission_id} does not exist`);

    const lease = await persistence.readLease(mission_id);
    if (!lease.ok) return lease;
    const journalHead = await persistence.lastJournalSequence(mission_id);
    if (!journalHead.ok) return journalHead;
    const history = await persistence.listCheckpoints(mission_id, 2);
    if (!history.ok) return history;
    const target = history.value[0] ?? null;
    const previous = history.value[1] ?? null;
    const metadata = await persistence.readRecovery(mission_id);
    if (!metadata.ok) return metadata;

    const now = this.#now();
    const base: RecoveryAssessment = {
      mission_id,
      state: 'recovery_pending',
      mission: mission.value,
      lease: lease.value,
      checkpoint: target,
      envelope: null,
      trust: null,
      metadata: metadata.value,
      reasons: [],
      requires_new_decision: false,
      safe_to_retry: true,
    };

    if (mission.value.state === 'completed' || mission.value.state === 'failed' || mission.value.state === 'cancelled') {
      return ok({
        ...base,
        state: 'permanently_failed',
        reasons: [`mission is already terminal (${mission.value.state})`],
        safe_to_retry: false,
      });
    }

    const liveLease = lease.value;
    if (liveLease !== null && liveLease.owner_id !== owner_id && Date.parse(liveLease.expires_at) > Date.parse(now)) {
      return ok({
        ...base,
        state: 'recovery_conflict',
        reasons: [`mission is leased by ${liveLease.owner_id} until ${liveLease.expires_at}`],
        safe_to_retry: true,
      });
    }

    if (target === null) {
      return ok({
        ...base,
        state: 'recovery_pending',
        reasons: ['no checkpoint is available to resume'],
        safe_to_retry: true,
      });
    }

    let envelope: CheckpointEnvelopeV2;
    try {
      envelope = JSON.parse(target.envelope_json) as CheckpointEnvelopeV2;
    } catch {
      return ok({
        ...base,
        state: 'recovery_rejected',
        reasons: ['checkpoint envelope is not valid JSON'],
        safe_to_retry: false,
      });
    }

    const trust = await evaluateCheckpointForResume(envelope, {
      mission: facts.mission,
      brains: facts.brains,
      ownership: facts.ownership,
      grants: facts.grants,
      revocations: facts.revocations,
      expected_revision: mission.value.revision,
      last_event_sequence: journalHead.value,
      previous_digest: previous?.digest ?? null,
      now,
    });

    return ok({
      ...base,
      state: trust.state,
      envelope,
      trust,
      reasons: trust.reasons,
      requires_new_decision: trust.state === 'recovery_rejected' && envelope.decision !== null,
      safe_to_retry: trust.state === 'recovery_conflict',
    });
  }

  /**
   * Persist the attempt before execution restarts. A repeated request with the
   * same id returns the stored record and starts nothing.
   */
  async begin(request: BeginRecoveryRequest, assessment: RecoveryAssessment): Promise<DurableResult<RecoveryMetadata>> {
    const persistence = this.#persistence;
    const existing = await persistence.readRecovery(request.mission_id);
    if (!existing.ok) return existing;
    const prior = existing.value;

    if (prior !== null && prior.request_id === request.request_id && TERMINAL_RECOVERY_STATES.includes(prior.state)) {
      return ok(prior);
    }

    if (prior !== null && prior.request_id === request.request_id && prior.state === 'recovering') {
      // A second begin with the same id while the first is still marked
      // recovering must not create a parallel attempt.
      return ok(prior);
    }

    const attempts = (prior?.attempts ?? 0) + 1;
    const base: Omit<RecoveryMetadata, 'state' | 'reasons'> = {
      mission_id: request.mission_id,
      request_id: request.request_id,
      attempts,
      checkpoint_id: assessment.checkpoint?.checkpoint_id ?? null,
      updated_at: request.now,
    };

    if (attempts > this.#maxAttempts) {
      return persistence.writeRecovery({
        ...base,
        state: 'permanently_failed',
        reasons: [`recovery attempt ${attempts} exceeds the limit of ${this.#maxAttempts}`],
      });
    }

    if (assessment.state === 'recoverable') {
      return persistence.writeRecovery({
        ...base,
        state: 'recovering',
        reasons: [],
      });
    }

    if (assessment.state === 'recovery_rejected') {
      return persistence.writeRecovery({
        ...base,
        state: 'recovery_rejected',
        reasons: assessment.reasons,
      });
    }

    if (assessment.state === 'recovery_conflict') {
      return persistence.writeRecovery({
        ...base,
        state: 'recovery_conflict',
        reasons: assessment.reasons,
      });
    }

    if (assessment.state === 'permanently_failed') {
      return persistence.writeRecovery({
        ...base,
        state: 'permanently_failed',
        reasons: assessment.reasons,
      });
    }

    return persistence.writeRecovery({
      ...base,
      state: 'recovery_pending',
      reasons: assessment.reasons,
    });
  }

  buildRecoveredMetadata(request: BeginRecoveryRequest, checkpointId: string, attempts: number): RecoveryMetadata {
    return {
      mission_id: request.mission_id,
      request_id: request.request_id,
      state: 'recovered',
      attempts,
      checkpoint_id: checkpointId,
      reasons: [],
      updated_at: request.now,
    };
  }

  /** A recovery that finds nothing to resume still needs a stable error for callers. */
  static notResumable(assessment: RecoveryAssessment): DurableResult<never> {
    const code =
      assessment.state === 'recovery_conflict'
        ? 'recovery_conflict'
        : assessment.state === 'permanently_failed'
          ? 'attempts_exhausted'
          : 'recovery_rejected';
    return {
      ok: false,
      error: durableError(code, assessment.reasons.join('; ') || 'checkpoint is not resumable', {
        state: assessment.state,
      }),
    };
  }
}
