/**
 * Durable mission runner (M2.3).
 *
 * The only place where the cognitive runtime and persistence meet. It creates
 * the mission row, takes a lease, drives the cycle, commits the checkpoint that
 * the runtime produced, and on resume re-validates the stored checkpoint before
 * any execution continues.
 */

import type { CognitiveCycleCheckpoint, CognitiveCycleRequest, CognitiveCycleResult, CognitiveRuntime } from '../cognitive/runtime.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { MissionDefinition } from '../contracts/mission.js';
import type { CheckpointDecisionReference, CheckpointRuntimeState, RecoveryMetadata } from './contracts.js';
import { ExecutionCoordinator, type EventDraft } from './coordinator.js';
import { RecoveryManager, type TrustFacts } from './recovery.js';
import { checkpointFromEnvelope, verifyEnvelopeIntegrity } from './checkpoint.js';
import { fail, ok, type DurableResult } from './errors.js';

export interface RunnerConfig {
  runtime: CognitiveRuntime;
  coordinator: ExecutionCoordinator;
  now?: () => string;
}

export interface StartOptions {
  owner_id: string;
  request_id?: string;
}

export interface ResumeOptions {
  owner_id: string;
  request_id?: string;
  mission: MissionDefinition;
  brain: BrainContractV2;
  ownership: BrainOwnership | null;
  brains: readonly BrainContractV2[];
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  registry_brains?: readonly BrainContractV2[];
}

export interface RunnerOutcome {
  mission_id: string;
  status: CognitiveCycleResult['status'];
  revision: number;
  checkpoint_id: string | null;
  cycle: CognitiveCycleResult;
}

export class DurableMissionRunner {
  readonly #runtime: CognitiveRuntime;
  readonly #coordinator: ExecutionCoordinator;
  readonly #recovery: RecoveryManager;
  readonly #now: () => string;

  constructor(config: RunnerConfig) {
    this.#runtime = config.runtime;
    this.#coordinator = config.coordinator;
    this.#recovery = new RecoveryManager({ persistence: config.coordinator.persistence });
    this.#now = config.now ?? (() => new Date().toISOString());
  }

  async start(request: CognitiveCycleRequest, options: StartOptions): Promise<DurableResult<RunnerOutcome>> {
    const missionId = String(request.mission.mission_id);
    const created = await this.#coordinator.createMission({
      mission_id: missionId,
      brain_id: String(request.brain.brain_id),
      plan_version: 0,
      state: 'created',
    });
    if (!created.ok) return created;

    const lease = await this.#coordinator.acquire(missionId, options.owner_id);
    if (!lease.ok) return lease;

    try {
      const cycle = await this.#runtime.runCycle(request);
      return await this.#commitCycle({
        cycle,
        missionId,
        revision: created.value.revision,
        ownerId: options.owner_id,
        fence: { lease_id: lease.value.lease_id, fencing_token: lease.value.fencing_token },
        requestId: options.request_id ?? `${missionId}:start`,
        recovery: undefined,
        eventForStatus: cycle.status,
        capabilities: (request.brain.skill_ids ?? []).map((skill) => String(skill)),
      });
    } finally {
      await this.#coordinator.persistence.releaseLease(missionId, lease.value.lease_id);
    }
  }

  async resume(options: ResumeOptions): Promise<DurableResult<RunnerOutcome>> {
    const missionId = String(options.mission.mission_id);
    const facts: TrustFacts = {
      mission: options.mission,
      brains: options.brains,
      ownership: options.ownership,
      grants: options.grants ?? [],
      revocations: options.revocations ?? [],
      ...(options.registry_brains === undefined ? {} : { registry_brains: options.registry_brains }),
    };
    const assessment = await this.#recovery.assess(missionId, facts, options.owner_id);
    if (!assessment.ok) return assessment;
    if (assessment.value.state !== 'recoverable' || assessment.value.envelope === null) {
      return RecoveryManager.notResumable(assessment.value);
    }
    const envelope = assessment.value.envelope;
    const integrity = await verifyEnvelopeIntegrity(envelope);
    if (!integrity.ok) {
      return fail('checkpoint_rejected', integrity.reasons.join('; '));
    }

    const lease = await this.#coordinator.acquire(missionId, options.owner_id);
    if (!lease.ok) return lease;

    const attempt = await this.#recovery.begin(
      {
        mission_id: missionId,
        request_id: options.request_id ?? `${missionId}:resume:rev${envelope.revision}`,
        owner_id: options.owner_id,
        now: this.#now(),
      },
      assessment.value,
    );
    if (!attempt.ok) return attempt;

    try {
      const checkpoint = checkpointFromEnvelope(envelope, options.mission, options.brain);
      const cycle = await this.#runtime.resumeCycle(checkpoint);
      const recovered: RecoveryMetadata = {
        mission_id: missionId,
        request_id: attempt.value.request_id,
        state: 'recovered',
        attempts: attempt.value.attempts,
        checkpoint_id: envelope.checkpoint_id,
        reasons: [],
        updated_at: this.#now(),
      };
      return await this.#commitCycle({
        cycle,
        missionId,
        revision: (assessment.value.mission?.revision ?? envelope.revision),
        ownerId: options.owner_id,
        fence: { lease_id: lease.value.lease_id, fencing_token: lease.value.fencing_token },
        requestId: attempt.value.request_id,
        recovery: recovered,
        eventForStatus: cycle.status,
        capabilities: (options.brain.skill_ids ?? []).map((skill) => String(skill)),
      });
    } finally {
      await this.#coordinator.persistence.releaseLease(missionId, lease.value.lease_id);
    }
  }

  async #commitCycle(input: {
    cycle: CognitiveCycleResult;
    missionId: string;
    revision: number;
    ownerId: string;
    fence: { lease_id: string; fencing_token: number };
    requestId: string;
    recovery: RecoveryMetadata | undefined;
    eventForStatus: CognitiveCycleResult['status'];
    capabilities: string[];
  }): Promise<DurableResult<RunnerOutcome>> {
    const checkpoint = input.cycle.checkpoint;
    if (checkpoint === null) {
      return fail(
        'checkpoint_rejected',
        `cycle ended as ${input.cycle.status} without a checkpoint; nothing durable to commit`,
      );
    }
    const runtimeState = runtimeStateOf(checkpoint);
    const decision = decisionReferenceOf(input.cycle, checkpoint);
    const progressState =
      input.cycle.status === 'paused'
        ? 'paused'
        : input.cycle.status === 'completed'
          ? 'completed'
          : input.cycle.status;
    const events: EventDraft[] = [
      {
        event_kind: 'domain_event',
        event_type:
          input.cycle.status === 'paused'
            ? 'mission.paused'
            : input.cycle.status === 'completed'
              ? 'mission.completed'
              : 'mission.failed',
        stage_id: checkpoint.stage,
        payload: {
          cycle_id: input.cycle.cycle_id,
          stage: checkpoint.stage,
          status: input.cycle.status,
          plan_id: input.cycle.plan?.plan_id ?? null,
          error_code: input.cycle.error?.code ?? null,
        },
      },
    ];

    const receipt = await this.#coordinator.commit({
      mission_id: input.missionId,
      expected_revision: input.revision,
      lease: input.fence,
      checkpoint,
      runtime: runtimeState,
      plan_history: checkpoint.plans.map((plan) => ({ plan_id: plan.plan_id, version: plan.version })),
      decision,
      required_capabilities: input.capabilities,
      authority_history: {
        allowed: checkpoint.working.authority?.allowed === true,
        outcome: checkpoint.working.authority?.record?.outcome ?? 'not_evaluated',
        record_id: checkpoint.working.authority?.record?.decision_id ?? checkpoint.working.authority?.record?.request_id ?? null,
        evaluated_at: checkpoint.working.authority?.record?.decided_at ?? this.#now(),
        reasons: (checkpoint.working.authority?.reasons ?? []).map((reason) => String(reason)),
      },
      progress: {
        state: progressState,
        plan_version: checkpoint.plans[checkpoint.plans.length - 1]?.version ?? 0,
        next_unit_index: checkpoint.order,
        updated_at: this.#now(),
      },
      unit_index: checkpoint.order,
      events,
      correlation_id: input.cycle.cycle_id,
      ...(input.recovery === undefined ? {} : { recovery: input.recovery }),
    });
    if (!receipt.ok) return receipt;
    return ok({
      mission_id: input.missionId,
      status: input.cycle.status,
      revision: receipt.value.revision,
      checkpoint_id: receipt.value.checkpoint_id,
      cycle: input.cycle,
    });
  }
}

export function runtimeStateOf(checkpoint: CognitiveCycleCheckpoint): CheckpointRuntimeState {
  return {
    cycle_id: checkpoint.cycle_id,
    deterministic_key: checkpoint.deterministic_key,
    stage: checkpoint.stage,
    order: checkpoint.order,
    revisions: checkpoint.revisions,
    plans: checkpoint.plans,
    evaluations: checkpoint.evaluations,
    stage_runs: checkpoint.stage_runs,
    transitions: checkpoint.transitions,
    working: checkpoint.working,
    memory: checkpoint.memory,
    evidence: checkpoint.evidence,
    knowledge_queries: checkpoint.knowledge_queries,
    decision_options: checkpoint.decision_options,
    policy: checkpoint.policy,
    trace_entries: checkpoint.trace_entries,
    trace_order: checkpoint.trace_order,
  };
}

export function decisionReferenceOf(
  cycle: CognitiveCycleResult,
  checkpoint: CognitiveCycleCheckpoint,
): CheckpointDecisionReference | null {
  const output = checkpoint.working.decision_output;
  const authority = checkpoint.working.authority;
  const plan = checkpoint.working.plan;
  if (output === null || authority === null || authority.record === null || plan === null) return null;
  if (cycle.status === 'paused' && plan.plan_id !== output.selected_plan_id) {
    throw new Error('decision does not reference the approved plan');
  }
  return {
    decision_id: String(output.decision.decision_id),
    selected_plan_id: output.selected_plan_id,
    area: output.decision.authority_context.area,
    decision: output.decision,
    authority_record: authority.record,
  };
}
