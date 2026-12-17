/**
 * Collaborative cognitive fabric (Phase 4 §3, §7, §9, §13).
 *
 * This is coordination, not a second orchestrator: units are executed by the
 * participant that owns them, events go through the sparse router, and the
 * Phase 3 Central Brain keeps final evaluation. Every committed unit is
 * idempotent by unit/attempt; recovery restores subscriptions only for
 * participants that are still active and never restores authority.
 */
import { digestOf } from '../durable/canonical.js';
import type { Provenance } from '../contracts/common.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import type { BrainTypeV2 } from '../contracts/local-brain.js';
import type { EvaluationDecision, EvaluationInput, EvaluationEvidencePort, OutcomeClaim } from '../hierarchy/evaluation.js';
import { CentralEvaluationRole, InMemoryEvaluationEvidence } from '../hierarchy/evaluation.js';
import type { CognitiveEvent, CognitiveEventKind, EventClaim } from './events.js';
import { createCognitiveEvent, eventHasExpired, validateCognitiveEvent } from './events.js';
import { SparseEventRouter, type Subscription, type SubscriptionInput } from './router.js';
import { findDuplicateWork } from './overlap.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const FABRIC_LIMITS = {
  max_units: 32,
  max_parallel: 8,
  max_attempts: 2,
  max_events: 256,
} as const;

export interface FabricParticipant {
  brain_id: string;
  brain_type: BrainTypeV2;
  scope: FiniteScope;
}

export interface CollaborativeUnit {
  unit_id: string;
  brain_id: string;
  task_id: string;
  capability_id: string;
  action: string;
  domain: string;
  depends_on?: string[];
}

export interface CollaborativePlan {
  mission_id: string;
  correlation_id: string;
  scope: FiniteScope;
  units: CollaborativeUnit[];
}

export interface UnitExecution {
  status: 'succeeded' | 'failed' | 'partial';
  observed_outcome: 'success' | 'failure' | 'partial' | 'unknown';
  self_claimed_outcome: 'success' | 'failure' | 'partial' | 'unknown';
  payload: Record<string, unknown>;
  evidence_ids?: string[];
  claims?: EventClaim[];
  contradiction?: boolean;
  failure_reason?: string;
}

export type BrainExecutor = (unit: CollaborativeUnit, context: { mission_id: string; correlation_id: string; attempt: number }) => Promise<UnitExecution>;

export interface FabricOptions {
  mission_id: string;
  central_brain_id: string;
  participants: () => readonly FabricParticipant[];
  executor: (brainId: string) => BrainExecutor | undefined;
  router: SparseEventRouter;
  evidence: InMemoryEvaluationEvidence;
  now?: () => string;
  max_parallel?: number;
  provenance: Provenance;
}

export interface UnitOutcome {
  unit_id: string;
  brain_id: string;
  task_id: string;
  attempt: number;
  status: 'succeeded' | 'failed' | 'partial' | 'blocked' | 'skipped_duplicate';
  evidence_ids: string[];
  event_ids: string[];
  failure_reason: string | null;
}

export interface CollaborativeRun {
  mission_id: string;
  correlation_id: string;
  units: UnitOutcome[];
  events: CognitiveEvent[];
  evidence_ids: string[];
  failures: { unit_id: string; reason: string }[];
  blocked: string[];
  duplicate_prevented: string[];
  /**
   * Task-graph parallelism (`graph_width`) is what the plan allows; the
   * observed value is how many model executions actually overlapped.
   */
  parallelism: {
    graph_width: number;
    observed_max_concurrency: number;
    executed_units: number;
    duplicate_units: number;
  };
  evaluated: EvaluationDecision | null;
}

export interface FabricCheckpoint {
  contract_version: string;
  mission_id: string;
  completed_unit_ids: string[];
  attempts: Record<string, number>;
  event_ids: string[];
  subscriptions: Subscription[];
  taken_at: string;
}

export interface FabricRecoveryResult {
  mission_id: string;
  completed_unit_ids: string[];
  resumable_unit_ids: string[];
  restored_subscriptions: string[];
  dropped_subscriptions: string[];
  authority_revalidated: true;
  reasons: string[];
}

const CHECKPOINT_VERSION = '1.0.0';

async function seal(
  options: FabricOptions,
  sequence: number,
  kind: CognitiveEventKind,
  input: {
    producer: FabricParticipant;
    task_id: string | null;
    scope: FiniteScope;
    correlation_id: string;
    causation_id: string | null;
    topic: string;
    summary: string;
    refs?: string[];
    data?: Record<string, unknown>;
    evidence_refs?: string[];
    claims?: EventClaim[];
    idempotency_key: string;
  },
): Promise<CognitiveEvent> {
  const payload = {
    topic: input.topic,
    summary: input.summary,
    refs: [...(input.refs ?? [])],
    data: { ...(input.data ?? {}) },
  };
  return createCognitiveEvent({
    event_id: `cev_${options.mission_id.replace(/^msn_/, '')}_${String(sequence).padStart(4, '0')}`,
    kind,
    producer: { brain_id: input.producer.brain_id, brain_type: input.producer.brain_type },
    mission_id: options.mission_id,
    task_id: input.task_id,
    scope: input.scope,
    correlation_id: input.correlation_id,
    causation_id: input.causation_id,
    sequence,
    payload,
    evidence_refs: input.evidence_refs ?? [],
    claims: input.claims ?? [],
    created_at: (options.now ?? (() => new Date().toISOString()))(),
    idempotency_key: input.idempotency_key,
    digest: await digestOf(payload),
    provenance: options.provenance,
  });
}

export class CognitiveFabric {
  readonly #options: FabricOptions;
  readonly #completed = new Set<string>();
  readonly #attempts = new Map<string, number>();
  readonly #events: CognitiveEvent[] = [];
  readonly #evidenceIds = new Set<string>();
  #sequence = 0;

  constructor(options: FabricOptions) {
    if (options.max_parallel !== undefined && (options.max_parallel < 1 || options.max_parallel > FABRIC_LIMITS.max_parallel)) {
      throw new HierarchyError('invalid_contract', `max_parallel must be in [1,${FABRIC_LIMITS.max_parallel}]`);
    }
    this.#options = options;
  }

  get router(): SparseEventRouter {
    return this.#options.router;
  }

  get completedUnitIds(): string[] {
    return [...this.#completed].sort();
  }

  private nextSequence(): number {
    this.#sequence += 1;
    return this.#sequence;
  }

  private participant(brainId: string): FabricParticipant {
    const participant = this.#options.participants().find((entry) => entry.brain_id === brainId);
    if (!participant) throw new HierarchyError('not_found', `${brainId} is not an active mesh participant`);
    return participant;
  }

  /** Emits and sparsely dispatches one event; returns the delivered decision. */
  async emit(input: {
    kind: CognitiveEventKind;
    producer_brain_id: string;
    task_id?: string | null;
    topic: string;
    summary: string;
    refs?: string[];
    data?: Record<string, unknown>;
    evidence_refs?: string[];
    claims?: EventClaim[];
    idempotency_key: string;
    correlation_id: string;
    causation_id?: string | null;
  }): Promise<{ event: CognitiveEvent; recipients: string[]; duplicates: number; backpressured: number }> {
    const producer = this.participant(input.producer_brain_id);
    const event = await seal(this.#options, this.nextSequence(), input.kind, {
      producer,
      task_id: input.task_id ?? null,
      scope: producer.scope,
      correlation_id: input.correlation_id,
      causation_id: input.causation_id ?? null,
      topic: input.topic,
      summary: input.summary,
      refs: input.refs ?? [],
      data: input.data ?? {},
      evidence_refs: input.evidence_refs ?? [],
      claims: input.claims ?? [],
      idempotency_key: input.idempotency_key,
    });
    this.#events.push(event);
    if (this.#events.length > FABRIC_LIMITS.max_events) this.#events.shift();
    const decision = this.#options.router.dispatch(event);
    return {
      event,
      recipients: decision.recipients,
      duplicates: decision.duplicates,
      backpressured: decision.backpressured,
    };
  }

  /** Temporary collaboration: a bounded, expiring topic link for one participant. */
  joinCollaboration(input: { brain_id: string; link_id: string; topic: string; ttl_ms: number }): Subscription {
    this.participant(input.brain_id);
    const now = (this.#options.now ?? (() => new Date().toISOString()))();
    return this.#options.router.subscribe({
      subscription_id: `sub_tmp_${input.link_id}_${input.brain_id.replace(/[^A-Za-z0-9]/g, '_')}`,
      subscriber_brain_id: input.brain_id,
      kind: 'temporary',
      topics: [input.topic],
      domains: [],
      mission_ids: [this.#options.mission_id],
      capability_ids: [],
      created_at: now,
      expires_at: new Date(Date.parse(now) + input.ttl_ms).toISOString(),
    });
  }

  leaveCollaboration(brainId: string): string[] {
    const removed = this.#options.router
      .subscriptions()
      .filter((subscription) => subscription.subscriber_brain_id === brainId && subscription.kind === 'temporary')
      .map((subscription) => subscription.subscription_id);
    for (const id of removed) this.#options.router.unsubscribe(id);
    return removed.sort();
  }

  private validatePlan(plan: CollaborativePlan): void {
    if (plan.mission_id !== this.#options.mission_id) throw new HierarchyError('invalid_contract', 'plan belongs to another mission');
    if (plan.units.length > FABRIC_LIMITS.max_units) {
      throw new HierarchyError('limit_exceeded', `a plan may contain at most ${FABRIC_LIMITS.max_units} units`);
    }
    const ids = new Set<string>();
    for (const unit of plan.units) {
      if (ids.has(unit.unit_id)) throw new HierarchyError('invalid_contract', `unit ${unit.unit_id} is planned twice`);
      ids.add(unit.unit_id);
      this.participant(unit.brain_id);
      for (const dependency of unit.depends_on ?? []) {
        if (!plan.units.some((entry) => entry.unit_id === dependency)) {
          throw new HierarchyError('invalid_contract', `unit ${unit.unit_id} depends on unknown unit ${dependency}`);
        }
      }
    }
  }

  async run(plan: CollaborativePlan): Promise<CollaborativeRun> {
    this.validatePlan(plan);
    const units = new Map(plan.units.map((unit) => [unit.unit_id, unit]));
    const outcomes = new Map<string, UnitOutcome>();
    const failures: { unit_id: string; reason: string }[] = [];
    const blocked: string[] = [];
    const duplicatePrevented: string[] = [];
    const executedOnce = new Set<string>();
    const runEvents: CognitiveEvent[] = [];
    const overlaps = findDuplicateWork(plan.units);
    const duplicateOf = new Map(overlaps.map((finding) => [finding.duplicate_unit_id, finding]));
    let graphWidth = 0;
    let activeExecutions = 0;
    let observedMaxConcurrency = 0;
    let executedUnits = 0;

    const announced = await this.emit({
      kind: 'mission_announced',
      producer_brain_id: this.#options.central_brain_id,
      topic: `mesh/mission/${plan.mission_id}`,
      summary: 'mission announced to the collaboration fabric',
      data: { mission_id: plan.mission_id, unit_count: plan.units.length },
      idempotency_key: `${plan.mission_id}:announce:${plan.correlation_id}`,
      correlation_id: plan.correlation_id,
    });
    runEvents.push(announced.event);

    const runUnit = async (unit: CollaborativeUnit): Promise<void> => {
      if (executedOnce.has(unit.unit_id) || this.#completed.has(unit.unit_id)) {
        duplicatePrevented.push(unit.unit_id);
        outcomes.set(unit.unit_id, {
          unit_id: unit.unit_id,
          brain_id: unit.brain_id,
          task_id: unit.task_id,
          attempt: this.#attempts.get(unit.unit_id) ?? 1,
          status: 'skipped_duplicate',
          evidence_ids: [],
          event_ids: [],
          failure_reason: 'already committed; duplicate execution refused',
        });
        return;
      }
      executedOnce.add(unit.unit_id);
      const attempt = (this.#attempts.get(unit.unit_id) ?? 0) + 1;
      this.#attempts.set(unit.unit_id, attempt);
      const producer = this.participant(unit.brain_id);
      const proposed = await this.emit({
        kind: 'task_proposed',
        producer_brain_id: producer.brain_id,
        task_id: unit.task_id,
        topic: `mesh/task/${unit.unit_id}`,
        summary: `unit ${unit.unit_id} proposed for ${unit.brain_id}`,
        data: { unit_id: unit.unit_id, capability_id: unit.capability_id, action: unit.action, target: unit.brain_id },
        idempotency_key: `${unit.unit_id}:proposed:${attempt}`,
        correlation_id: plan.correlation_id,
        causation_id: announced.event.event_id,
      });
      runEvents.push(proposed.event);
      const executor = this.#options.executor(unit.brain_id);
      if (!executor) throw new HierarchyError('not_found', `no executor is registered for ${unit.brain_id}`);
      activeExecutions += 1;
      executedUnits += 1;
      observedMaxConcurrency = Math.max(observedMaxConcurrency, activeExecutions);
      let execution: UnitExecution;
      try {
        execution = await executor(unit, {
          mission_id: this.#options.mission_id,
          correlation_id: plan.correlation_id,
          attempt,
        });
      } finally {
        activeExecutions -= 1;
      }
      const at = (this.#options.now ?? (() => new Date().toISOString()))();
      const evidenceLevel = execution.status === 'succeeded' ? 'executed' : execution.status === 'partial' ? 'verified' : 'failed';
      const record = await this.#options.evidence.putEvidence({
        evidence_id: `evd_${unit.unit_id}_${attempt}_fabric`,
        mission_id: this.#options.mission_id,
        task_id: unit.task_id,
        attempt_id: `fabric_${unit.unit_id}_${attempt}`,
        producer_brain_id: unit.brain_id,
        producer_agent_id: null,
        producer_context_id: `ctx_mesh_${unit.brain_id}`,
        producer_kind: 'self',
        evidence_level: evidenceLevel as 'claimed' | 'executed' | 'verified' | 'failed',
        claimed_outcome: execution.self_claimed_outcome,
        observed_outcome: execution.observed_outcome,
        payload: { unit_id: unit.unit_id, attempt, ...execution.payload, produced_at: at },
        produced_at: at,
        supersedes: null,
      });
      this.#evidenceIds.add(record.evidence_id);
      const eventIds: string[] = [];
      const published = await this.emit({
        kind: 'evidence_published',
        producer_brain_id: unit.brain_id,
        task_id: unit.task_id,
        topic: `mesh/evidence/${unit.domain}`,
        summary: `evidence for unit ${unit.unit_id}`,
        refs: [record.evidence_id],
        evidence_refs: [record.evidence_id],
        claims: execution.claims ?? [],
        data: { unit_id: unit.unit_id, observed_outcome: execution.observed_outcome, target: unit.brain_id },
        idempotency_key: `${unit.unit_id}:evidence:${attempt}`,
        correlation_id: plan.correlation_id,
        causation_id: proposed.event.event_id,
      });
      eventIds.push(published.event.event_id);
      runEvents.push(published.event);
      const finding = await this.emit({
        kind: 'finding_published',
        producer_brain_id: unit.brain_id,
        task_id: unit.task_id,
        topic: `mesh/finding/${unit.domain}`,
        summary: `finding for unit ${unit.unit_id}: ${execution.observed_outcome}`,
        refs: [record.evidence_id],
        evidence_refs: [record.evidence_id],
        claims: execution.claims ?? [],
        data: { unit_id: unit.unit_id, observed_outcome: execution.observed_outcome, target: unit.brain_id },
        idempotency_key: `${unit.unit_id}:finding:${attempt}`,
        correlation_id: plan.correlation_id,
        causation_id: published.event.event_id,
      });
      eventIds.push(finding.event.event_id);
      runEvents.push(finding.event);
      if (execution.contradiction) {
        const contradiction = await this.emit({
          kind: 'contradiction_detected',
          producer_brain_id: unit.brain_id,
          task_id: unit.task_id,
          topic: `mesh/contradiction/${unit.domain}`,
          summary: `contradiction detected for unit ${unit.unit_id}`,
          refs: [record.evidence_id],
          data: { unit_id: unit.unit_id },
          idempotency_key: `${unit.unit_id}:contradiction:${attempt}`,
          correlation_id: plan.correlation_id,
          causation_id: finding.event.event_id,
        });
        eventIds.push(contradiction.event.event_id);
        runEvents.push(contradiction.event);
      }
      const status = execution.status === 'succeeded' ? 'succeeded' : execution.status === 'partial' ? 'partial' : 'failed';
      if (status === 'succeeded') this.#completed.add(unit.unit_id);
      outcomes.set(unit.unit_id, {
        unit_id: unit.unit_id,
        brain_id: unit.brain_id,
        task_id: unit.task_id,
        attempt,
        status,
        evidence_ids: [record.evidence_id],
        event_ids: eventIds,
        failure_reason: execution.failure_reason ?? (status === 'failed' ? 'execution failed' : null),
      });
      if (status === 'failed') failures.push({ unit_id: unit.unit_id, reason: execution.failure_reason ?? 'failed' });
      const completed = await this.emit({
        kind: status === 'failed' ? 'task_failed' : 'task_completed',
        producer_brain_id: unit.brain_id,
        task_id: unit.task_id,
        topic: `mesh/task/${unit.unit_id}/${status}`,
        summary: `unit ${unit.unit_id} ${status}`,
        refs: [record.evidence_id],
        data: { unit_id: unit.unit_id, status },
        idempotency_key: `${unit.unit_id}:${status}:${attempt}`,
        correlation_id: plan.correlation_id,
        causation_id: finding.event.event_id,
      });
      eventIds.push(completed.event.event_id);
      runEvents.push(completed.event);
    };

    for (const finding of overlaps) {
      const duplicate = units.get(finding.duplicate_unit_id);
      if (!duplicate) continue;
      outcomes.set(duplicate.unit_id, {
        unit_id: duplicate.unit_id,
        brain_id: duplicate.brain_id,
        task_id: duplicate.task_id,
        attempt: 0,
        status: 'skipped_duplicate',
        evidence_ids: [],
        event_ids: [],
        failure_reason: `duplicate of ${finding.kept_unit_id} (${finding.reason})`,
      });
      duplicatePrevented.push(`${finding.duplicate_unit_id}=${finding.kept_unit_id}`);
    }
    const pending = new Map([...units].filter(([unitId]) => !duplicateOf.has(unitId)));
    while (pending.size > 0) {
      const ready: CollaborativeUnit[] = [];
      for (const unit of [...pending.values()].sort((left, right) => left.unit_id.localeCompare(right.unit_id))) {
        const dependencies = unit.depends_on ?? [];
        if (!dependencies.every((dependency) => outcomes.has(dependency))) continue;
        const failed = dependencies.find((dependency) => {
          const status = outcomes.get(dependency)?.status;
          return status !== 'succeeded' && status !== 'skipped_duplicate';
        });
        if (failed) {
          outcomes.set(unit.unit_id, {
            unit_id: unit.unit_id,
            brain_id: unit.brain_id,
            task_id: unit.task_id,
            attempt: 0,
            status: 'blocked',
            evidence_ids: [],
            event_ids: [],
            failure_reason: `dependency ${failed} did not succeed`,
          });
          blocked.push(unit.unit_id);
          failures.push({ unit_id: unit.unit_id, reason: `dependency ${failed} did not succeed` });
          pending.delete(unit.unit_id);
          continue;
        }
        ready.push(unit);
      }
      if (ready.length === 0) {
        if (pending.size > 0) throw new HierarchyError('invalid_contract', 'unit dependencies contain a cycle');
        break;
      }
      const limit = this.#options.max_parallel ?? 4;
      graphWidth = Math.max(graphWidth, ready.length);
      const queue = [...ready];
      let cursor = 0;
      const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (cursor < queue.length) {
          const index = cursor;
          cursor += 1;
          const unit = queue[index]!;
          pending.delete(unit.unit_id);
          await runUnit(unit);
        }
      });
      await Promise.all(workers);
    }

    return {
      mission_id: plan.mission_id,
      correlation_id: plan.correlation_id,
      units: [...outcomes.values()].sort((left, right) => left.unit_id.localeCompare(right.unit_id)),
      events: runEvents,
      evidence_ids: [...this.#evidenceIds].sort(),
      failures,
      blocked: blocked.sort(),
      duplicate_prevented: [...new Set(duplicatePrevented)].sort(),
      parallelism: {
        graph_width: graphWidth,
        observed_max_concurrency: observedMaxConcurrency,
        executed_units: executedUnits,
        duplicate_units: duplicatePrevented.length,
      },
      evaluated: null,
    };
  }

  /**
   * Central handoff: the Phase 3 evaluation role decides on original evidence.
   * The fabric only supplies claims and context; it cannot approve itself.
   */
  async handToCentralEvaluation(input: {
    role: CentralEvaluationRole;
    evaluation_context_id: string;
    task_ids: string[];
    claims: OutcomeClaim[];
    executing_context_ids: string[];
  }): Promise<EvaluationDecision> {
    const request: EvaluationInput = {
      mission_id: this.#options.mission_id,
      task_ids: [...input.task_ids].sort(),
      claims: [...input.claims],
      executing_context_ids: [...input.executing_context_ids],
      evaluation_context_id: input.evaluation_context_id,
      decided_at: (this.#options.now ?? (() => new Date().toISOString()))(),
    };
    return input.role.evaluate(request);
  }

  checkpoint(): FabricCheckpoint {
    return {
      contract_version: CHECKPOINT_VERSION,
      mission_id: this.#options.mission_id,
      completed_unit_ids: [...this.#completed].sort(),
      attempts: Object.fromEntries([...this.#attempts.entries()].sort(([left], [right]) => left.localeCompare(right))),
      event_ids: this.#events.map((event) => event.event_id),
      subscriptions: this.#options.router.subscriptions(),
      taken_at: (this.#options.now ?? (() => new Date().toISOString()))(),
    };
  }

  /**
   * Restores collaboration state. Subscriptions of departed participants are
   * dropped, expired links are pruned, completed units are kept. No authority is
   * restored: `authority_revalidated` is always true and callers re-check grants.
   */
  recover(checkpoint: FabricCheckpoint, options: { isActive: (brainId: string) => boolean; now: string; plan?: CollaborativePlan }): FabricRecoveryResult {
    if (checkpoint.contract_version !== CHECKPOINT_VERSION) {
      throw new HierarchyError('invalid_contract', 'unsupported fabric checkpoint version');
    }
    if (checkpoint.mission_id !== this.#options.mission_id) {
      throw new HierarchyError('recovery_rejected', 'the checkpoint belongs to another mission');
    }
    const reasons: string[] = [];
    const restored: string[] = [];
    const dropped: string[] = [];
    for (const subscription of checkpoint.subscriptions) {
      if (!options.isActive(subscription.subscriber_brain_id)) {
        dropped.push(subscription.subscription_id);
        reasons.push(`participant ${subscription.subscriber_brain_id} is no longer active`);
        continue;
      }
      if (subscription.expires_at !== null && Date.parse(subscription.expires_at) <= Date.parse(options.now)) {
        dropped.push(subscription.subscription_id);
        reasons.push(`subscription ${subscription.subscription_id} expired`);
        continue;
      }
      this.#options.router.subscribe({
        subscription_id: subscription.subscription_id,
        subscriber_brain_id: subscription.subscriber_brain_id,
        kind: subscription.kind,
        topics: [...subscription.topics],
        domains: [...subscription.domains],
        mission_ids: [...subscription.mission_ids],
        capability_ids: [...subscription.capability_ids],
        created_at: subscription.created_at,
        expires_at: subscription.expires_at,
      });
      restored.push(subscription.subscription_id);
    }
    for (const unitId of checkpoint.completed_unit_ids) this.#completed.add(unitId);
    for (const [unitId, attempt] of Object.entries(checkpoint.attempts)) this.#attempts.set(unitId, attempt);
    const resumable = options.plan
      ? options.plan.units
          .filter((unit) => !this.#completed.has(unit.unit_id))
          .map((unit) => unit.unit_id)
          .sort()
      : [];
    return {
      mission_id: checkpoint.mission_id,
      completed_unit_ids: [...checkpoint.completed_unit_ids].sort(),
      resumable_unit_ids: resumable,
      restored_subscriptions: restored.sort(),
      dropped_subscriptions: dropped.sort(),
      authority_revalidated: true,
      reasons,
    };
  }
}

export function validateFabricPlan(value: unknown): CollaborativePlan {
  if (!value || typeof value !== 'object') throw new HierarchyError('invalid_contract', 'fabric plan must be an object');
  const plan = value as Partial<CollaborativePlan>;
  if (typeof plan.mission_id !== 'string' || typeof plan.correlation_id !== 'string' || !Array.isArray(plan.units)) {
    throw new HierarchyError('invalid_contract', 'fabric plan is malformed');
  }
  if (!plan.scope || !Array.isArray(plan.scope.domains) || plan.scope.domains.length === 0) {
    throw new HierarchyError('invalid_contract', 'fabric plan needs a scope');
  }
  return plan as CollaborativePlan;
}

export function assertEventFresh(event: CognitiveEvent, now: string): void {
  if (eventHasExpired(validateCognitiveEvent(event), now)) {
    throw new HierarchyError('delegation_expired', `event ${event.event_id} has expired`);
  }
}

export function subscriptionInputForBrain(input: {
  subscription_id: string;
  brain_id: string;
  mission_id: string;
  topic: string;
  created_at: string;
  expires_at?: string | null;
}): SubscriptionInput {
  return {
    subscription_id: input.subscription_id,
    subscriber_brain_id: input.brain_id,
    kind: input.expires_at ? 'temporary' : 'mission',
    topics: [input.topic],
    domains: [],
    mission_ids: [input.mission_id],
    capability_ids: [],
    created_at: input.created_at,
    expires_at: input.expires_at ?? null,
  };
}

export { InMemoryEvaluationEvidence, CentralEvaluationRole };
