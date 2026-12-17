/**
 * Bounded collaboration (M2.4).
 *
 * Dispatch, execution authorization, deterministic aggregation and authorized
 * conflict resolution. Nothing in this module performs model inference: a
 * `MeshWorker` is an injected deterministic engine, and the doc calls it that.
 *
 * Authority is re-checked at execution time. A peer request (even one the
 * runtime accepted) does not authorize work: the receiving brain must hold the
 * right for the declared area in its own registered contract, and the existing
 * M2.1 enforcer + decision binding decide that, not this module.
 */

import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { BrainDecision } from '../contracts/decision.js';
import type { BrainOwnership } from '../contracts/ownership.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import { evaluateDecisionAuthority, type CognitiveAuthorityConfig } from '../cognitive/authority-gate.js';
import type { MeshBrainRecord, MeshCapabilityRef, MeshClaim, MeshMessage } from './contracts.js';
import { authorMeshMessage } from './messages.js';
import type { MeshMembership } from './membership.js';
import type { MeshRuntime } from './runtime.js';

export interface MeshWorkUnit {
  unit_id: string;
  capability: MeshCapabilityRef;
  scope: FiniteScope;
  description: string;
}

export interface MeshCollaborationPlan {
  mission_id: string;
  correlation_id: string;
  coordinator_brain_id: string;
  units: readonly MeshWorkUnit[];
}

export interface MeshContribution {
  brain_id: string;
  unit_id: string;
  status: 'succeeded' | 'failed';
  claims: readonly MeshClaim[];
  evidence_refs: readonly string[];
  failure_reason: string | null;
  uncertainty: 'low' | 'medium' | 'high';
}

export interface MeshContributionRequest {
  mission_id: string;
  correlation_id: string;
  unit: MeshWorkUnit;
  request_message_id: string;
}

/** A deterministic engine. It is not, and must not be described as, an LLM. */
export interface MeshWorker {
  brain_id: string;
  work(unit: MeshWorkUnit, request: MeshContributionRequest): Promise<MeshContribution> | MeshContribution;
}

export interface MeshCritique {
  brain_id: string;
  verdict: 'agree' | 'deficient' | 'contradiction';
  reason: string;
  target_unit_ids: readonly string[];
}

export interface MeshCritic {
  brain_id: string;
  review(input: { units: readonly MeshWorkUnit[]; contributions: readonly MeshContribution[] }): MeshCritique;
}

export interface ExecutionAuthorization {
  allowed: boolean;
  reasons: readonly string[];
  authority_record_id: string | null;
}

function decisionFor(input: {
  mission_id: string;
  brain_id: string;
  decision_id: string;
  type: BrainDecision['decision_type'];
  area: string;
  right: string;
  scope: FiniteScope;
  action: string;
  rationale: string;
  now: string;
  evidence?: readonly string[];
}): BrainDecision {
  return {
    decision_id: input.decision_id as BrainDecision['decision_id'],
    mission_id: input.mission_id as BrainDecision['mission_id'],
    brain_id: input.brain_id as BrainDecision['brain_id'],
    decision_type: input.type,
    authority_context: { right: input.right as never, area: input.area as never },
    scope: {
      domains: [...input.scope.domains],
      mission_ids: [...(input.scope.mission_ids ?? [])],
      unit_ids: [...(input.scope.unit_ids ?? [])],
      team_ids: [...(input.scope.team_ids ?? [])],
    } as unknown as BrainDecision['scope'],
    input_references: [{ kind: 'mission', id: input.mission_id as never }],
    evidence_references: (input.evidence ?? []) as never,
    rationale_summary: input.rationale,
    selected_action: input.action,
    alternatives: [],
    confidence: 0.5,
    created_at: input.now,
    version: '1.0.0',
    provenance: { origin: 'authored', sources: [] },
  };
}

/** Receiver-side execution authorization: the request is not the permission. */
export function authorizeMeshExecution(input: {
  mission_id: string;
  unit: MeshWorkUnit;
  brain: BrainContractV2;
  ownership: BrainOwnership | null;
  authority: CognitiveAuthorityConfig;
  now: string;
}): ExecutionAuthorization {
  const decision = decisionFor({
    mission_id: input.mission_id,
    brain_id: input.brain.brain_id,
    decision_id: `dec_exec_${input.unit.unit_id}`.replace(/[^A-Za-z0-9_]/g, '_'),
    type: 'execution_authorization',
    area: 'local_execution_authorization',
    right: 'mission.approve',
    scope: input.unit.scope,    action: `execute ${input.unit.unit_id}`,
    rationale: `bounded work unit ${input.unit.unit_id} belongs to this brain's registered ownership`,
    now: input.now,
  });
  const evaluation = evaluateDecisionAuthority(input.authority, {
    request_id: `req_exec_${input.unit.unit_id}`.replace(/[^A-Za-z0-9_]/g, '_'),
    mission_id: input.mission_id,
    decision,
    ownership: input.ownership,
    now: input.now,
  });
  return {
    allowed: evaluation.allowed,
    reasons: evaluation.allowed ? [] : evaluation.reasons,
    authority_record_id: evaluation.record?.request_id ?? null,
  };
}

export interface MeshConflict {
  conflict_id: string;
  unit_id: string;
  topic: string;
  values: ReadonlyArray<{ brain_id: string; value: string; evidence_refs: readonly string[]; confidence: MeshClaim['confidence'] }>;
  message_ids: readonly string[];
}

function normalizeValue(value: string): string {
  return value.trim().toLowerCase();
}

/** Deterministic contradiction detection across contributions; nothing is discarded. */
export function detectConflicts(contributions: readonly MeshContribution[]): MeshConflict[] {
  const byTopic = new Map<string, { unit_id: string; topic: string; values: MeshConflict['values'][number][] }>();
  for (const contribution of [...contributions].sort((a, b) => a.brain_id.localeCompare(b.brain_id))) {
    for (const claim of [...contribution.claims].sort((a, b) => a.claim_id.localeCompare(b.claim_id))) {
      const key = claim.topic;
      const entry = byTopic.get(key) ?? { unit_id: contribution.unit_id, topic: claim.topic, values: [] };
      entry.values.push({
        brain_id: contribution.brain_id,
        value: claim.value,
        evidence_refs: [...claim.evidence_ids],
        confidence: claim.confidence,
      });
      byTopic.set(key, entry);
    }
  }
  const conflicts: MeshConflict[] = [];
  for (const [key, entry] of [...byTopic.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const distinct = new Set(entry.values.map((value) => normalizeValue(value.value)));
    if (distinct.size <= 1) continue;
    conflicts.push({
      conflict_id: `cnf_${key.replace(/[^A-Za-z0-9]/g, '_')}`,
      unit_id: entry.unit_id,
      topic: entry.topic,
      values: entry.values,
      message_ids: [],
    });
  }
  return conflicts;
}

export interface MeshArbitrationResult {
  status: 'resolved' | 'refused' | 'unresolved';
  conflict_id: string;
  value: string | null;
  authority_record_id: string | null;
  reasons: readonly string[];
}

export interface MeshArbiter {
  brain_id: string;
  decide(conflict: MeshConflict): { value: string; rationale: string };
}

/**
 * Conflict resolution through the existing governance rule
 * (`arbitration` → `cross_domain_coordination`, right `conflict.resolve`,
 * central brains only, never delegable). Consensus is not consulted and
 * majority never decides.
 */
export function arbitrateConflict(input: {
  conflict: MeshConflict;
  arbitrator: BrainContractV2;
  ownership: BrainOwnership | null;
  authority: CognitiveAuthorityConfig;
  mission_id: string;
  scope: FiniteScope;
  decision: { value: string; rationale: string };
  now: string;
}): MeshArbitrationResult {
  const decision = decisionFor({
    mission_id: input.mission_id,
    brain_id: input.arbitrator.brain_id,
    decision_id: `dec_arb_${input.conflict.conflict_id}`.replace(/[^A-Za-z0-9_]/g, '_'),
    type: 'arbitration',
    area: 'cross_domain_coordination',
    right: 'conflict.resolve',
    scope: input.scope,
    action: `resolve ${input.conflict.topic} as ${input.decision.value}`,
    rationale: input.decision.rationale,
    now: input.now,
  });
  const evaluation = evaluateDecisionAuthority(input.authority, {
    request_id: `req_arb_${input.conflict.conflict_id}`.replace(/[^A-Za-z0-9_]/g, '_'),
    mission_id: input.mission_id,
    decision,
    ownership: input.ownership,
    now: input.now,
  });
  if (!evaluation.allowed) {
    return {
      status: 'refused',
      conflict_id: input.conflict.conflict_id,
      value: null,
      authority_record_id: evaluation.record?.request_id ?? null,
      reasons: evaluation.reasons,
    };
  }
  return {
    status: 'resolved',
    conflict_id: input.conflict.conflict_id,
    value: input.decision.value,
    authority_record_id: evaluation.record?.request_id ?? null,
    reasons: [],
  };
}

export interface MeshAgreement {
  unit_id: string;
  topic: string;
  value: string;
  supporters: readonly string[];
  evidence_refs: readonly string[];
}

export interface MeshAggregate {
  mission_id: string;
  correlation_id: string;
  status: 'complete' | 'partial' | 'conflicted';
  contributions: readonly MeshContribution[];
  agreements: readonly MeshAgreement[];
  conflicts: readonly MeshConflict[];
  failures: readonly { brain_id: string; unit_id: string; reason: string }[];
  uncertainty: 'low' | 'medium' | 'high';
  provenance: { contributors: readonly string[]; evidence_refs: readonly string[] };
}

/** Pure, deterministic synthesis. Disagreement stays visible as `conflicted`. */
export function aggregateContributions(input: {
  mission_id: string;
  correlation_id: string;
  contributions: readonly MeshContribution[];
  conflicts?: readonly MeshConflict[];
}): MeshAggregate {
  const contributions = [...input.contributions].sort(
    (a, b) => a.unit_id.localeCompare(b.unit_id) || a.brain_id.localeCompare(b.brain_id),
  );
  const conflicts = input.conflicts ? [...input.conflicts] : detectConflicts(contributions);
  const failures = contributions
    .filter((contribution) => contribution.status === 'failed')
    .map((contribution) => ({
      brain_id: contribution.brain_id,
      unit_id: contribution.unit_id,
      reason: contribution.failure_reason ?? 'unspecified failure',
    }));
  const byTopic = new Map<string, MeshAgreement>();
  for (const contribution of contributions) {
    for (const claim of [...contribution.claims].sort((a, b) => a.claim_id.localeCompare(b.claim_id))) {
      const key = `${contribution.unit_id}|${claim.topic}|${normalizeValue(claim.value)}`;
      const agreement = byTopic.get(key) ?? {
        unit_id: contribution.unit_id,
        topic: claim.topic,
        value: claim.value,
        supporters: [],
        evidence_refs: [],
      };
      agreement.supporters = [...agreement.supporters, contribution.brain_id].sort();
      agreement.evidence_refs = [...new Set([...agreement.evidence_refs, ...claim.evidence_ids])].sort();
      byTopic.set(key, agreement);
    }
  }
  const conflictingTopics = new Set(conflicts.map((conflict) => conflict.topic));
  const agreements = [...byTopic.entries()]
    .filter(([, agreement]) => !conflictingTopics.has(agreement.topic))
    .map(([, agreement]) => agreement)
    .sort((a, b) => a.unit_id.localeCompare(b.unit_id) || a.topic.localeCompare(b.topic));

  const status = conflicts.length > 0 ? 'conflicted' : failures.length > 0 ? 'partial' : 'complete';
  const lowConfidence = contributions.some(
    (contribution) => contribution.uncertainty === 'high' || contribution.claims.some((claim) => claim.confidence === 'low'),
  );
  const uncertainty = conflicts.length > 0 || failures.length > 0 ? 'high' : lowConfidence ? 'medium' : 'low';
  return {
    mission_id: input.mission_id,
    correlation_id: input.correlation_id,
    status,
    contributions,
    agreements,
    conflicts,
    failures,
    uncertainty,
    provenance: {
      contributors: [...new Set(contributions.map((contribution) => contribution.brain_id))].sort(),
      evidence_refs: [...new Set(contributions.flatMap((contribution) => contribution.evidence_refs))].sort(),
    },
  };
}

export interface DispatchUnitResult {
  unit_id: string;
  recipient_brain_id: string | null;
  request_message_id: string | null;
  contribution: MeshContribution | null;
  status: 'completed' | 'worker_failed' | 'unauthorized' | 'no_recipient' | 'rejected' | 'budget_exhausted';
  reasons: readonly string[];
}

export interface DispatchReport {
  mission_id: string;
  correlation_id: string;
  dispatched: number;
  failed: number;
  units: readonly DispatchUnitResult[];
  peak_concurrency: number;
}

export interface CollaborationRunInput {
  plan: MeshCollaborationPlan;
  coordinator: MeshBrainRecord;
  membership: MeshMembership;
  runtime: MeshRuntime;
  authority: CognitiveAuthorityConfig;
  workers: ReadonlyMap<string, MeshWorker>;
  critic?: MeshCritic;
  arbiter?: MeshArbiter;
  now: () => string;
}

export interface CollaborationRunResult {
  dispatch: DispatchReport;
  contributions: readonly MeshContribution[];
  aggregate: MeshAggregate;
  critique: MeshCritique | null;
  arbitrations: readonly MeshArbitrationResult[];
  messages: readonly MeshMessage[];
}

async function runPool<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<number> {
  let cursor = 0;
  let peak = 0;
  let active = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      active += 1;
      peak = Math.max(peak, active);
      try {
        await worker(item);
      } finally {
        active -= 1;
      }
    }
  });
  await Promise.all(runners);
  return peak;
}

/**
 * The full collaboration loop over real mesh contracts:
 * discovery → bounded parallel dispatch → receiver-side execution authorization →
 * result exchange → optional critique → deterministic aggregation → optional
 * authorized arbitration.
 */
export async function runMeshCollaboration(input: CollaborationRunInput): Promise<CollaborationRunResult> {
  const { plan, membership, runtime, authority, workers } = input;
  const results = new Map<string, DispatchUnitResult>();
  const contributions: MeshContribution[] = [];
  const published: MeshMessage[] = [];
  const senderSequences = new Map<string, number>();
  const nextSequence = (brainId: string): number => {
    const next = (senderSequences.get(brainId) ?? 0) + 1;
    senderSequences.set(brainId, next);
    return next;
  };
  let coordinatorSequence = 0;

  if (plan.units.length > runtime.limits.max_execution_units) {
    for (const unit of plan.units) {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: null,
        request_message_id: null,
        contribution: null,
        status: 'budget_exhausted',
        reasons: [`plan has ${plan.units.length} units, limit is ${runtime.limits.max_execution_units}`],
      });
    }
    return {
      dispatch: {
        mission_id: plan.mission_id,
        correlation_id: plan.correlation_id,
        dispatched: 0,
        failed: plan.units.length,
        units: [...results.values()],
        peak_concurrency: 0,
      },
      contributions: [],
      aggregate: aggregateContributions({ mission_id: plan.mission_id, correlation_id: plan.correlation_id, contributions: [] }),
      critique: null,
      arbitrations: [],
      messages: [],
    };
  }

  const peak = await runPool(plan.units, runtime.limits.max_concurrent_tasks, async (unit) => {
    const candidates = membership
      .discover({ capability_id: unit.capability.capability_id, action: unit.capability.action, scope: unit.scope, exclude_brain_id: plan.coordinator_brain_id })
      .filter((candidate) => workers.has(candidate.brain_id));
    const recipient = candidates[0]?.brain_id;
    if (!recipient) {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: null,
        request_message_id: null,
        contribution: null,
        status: 'no_recipient',
        reasons: ['no eligible brain with a registered engine advertises this capability for the unit scope'],
      });
      return;
    }
    const request = await authorMeshMessage({
      type: 'request',
      mission_id: plan.mission_id,
      sender: input.coordinator,
      route: { kind: 'direct', brain_id: recipient },
      correlation_id: plan.correlation_id,
      sequence: () => {
        coordinatorSequence += 1;
        return coordinatorSequence;
      },
      scope: unit.scope,
      capability: unit.capability,
      unit_id: unit.unit_id,
      payload: { kind: 'inline', ref: `unit/${unit.unit_id}`, summary: unit.description.slice(0, 200) },
      created_at: input.now(),
      expires_at: null,
      idempotency_key: `idem_${plan.mission_id}_${unit.unit_id}_request`,
    });
    published.push(request);
    const dispatch = runtime.publish(request);
    if (dispatch.status !== 'dispatched') {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: recipient,
        request_message_id: request.message_id,
        contribution: null,
        status: 'rejected',
        reasons: [dispatch.code ?? dispatch.status],
      });
      return;
    }

    runtime.deliver(recipient);
    const brain = authority.brains.find((candidate) => candidate.brain_id === recipient);
    const record = membership.get(recipient);
    if (!brain || !record) {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: recipient,
        request_message_id: request.message_id,
        contribution: null,
        status: 'unauthorized',
        reasons: ['recipient has no trusted brain contract'],
      });
      return;
    }
    const authorization = authorizeMeshExecution({
      mission_id: plan.mission_id,
      unit,
      brain,
      ownership: record.ownership,
      authority,
      now: input.now(),
    });
    if (!authorization.allowed) {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: recipient,
        request_message_id: request.message_id,
        contribution: null,
        status: 'unauthorized',
        reasons: authorization.reasons,
      });
      return;
    }

    const worker = workers.get(recipient);
    if (!worker) {
      results.set(unit.unit_id, {
        unit_id: unit.unit_id,
        recipient_brain_id: recipient,
        request_message_id: request.message_id,
        contribution: null,
        status: 'no_recipient',
        reasons: ['recipient has no registered engine'],
      });
      return;
    }

    let contribution: MeshContribution;
    try {
      contribution = await worker.work(unit, {
        mission_id: plan.mission_id,
        correlation_id: plan.correlation_id,
        unit,
        request_message_id: request.message_id,
      });
    } catch (error) {
      contribution = {
        brain_id: recipient,
        unit_id: unit.unit_id,
        status: 'failed',
        claims: [],
        evidence_refs: [],
        failure_reason: (error as Error).message,
        uncertainty: 'high',
      };
    }
    contributions.push(contribution);
    const response = await authorMeshMessage({
      type: 'result',
      mission_id: plan.mission_id,
      sender: { brain_id: recipient as MeshBrainRecord['brain_id'], brain_type: record.brain_type },
      route: { kind: 'direct', brain_id: plan.coordinator_brain_id },
      correlation_id: plan.correlation_id,
      causation_id: request.message_id,
      depth: 1,
      sequence: () => nextSequence(recipient),
      scope: unit.scope,
      capability: unit.capability,
      unit_id: unit.unit_id,
      payload: {
        kind: 'result',
        ref: `result/${unit.unit_id}/${recipient}`,
        summary: contribution.status === 'succeeded' ? 'bounded unit completed' : 'bounded unit failed',
      },
      evidence_refs: contribution.evidence_refs,
      claims: contribution.claims,
      created_at: input.now(),
      expires_at: null,
      idempotency_key: `idem_${plan.mission_id}_${unit.unit_id}_${recipient}_result`,
    });
    published.push(response);
    runtime.publish(response);
    runtime.deliver(plan.coordinator_brain_id);

    results.set(unit.unit_id, {
      unit_id: unit.unit_id,
      recipient_brain_id: recipient,
      request_message_id: request.message_id,
      contribution,
      status: contribution.status === 'succeeded' ? 'completed' : 'worker_failed',
      reasons: contribution.failure_reason ? [contribution.failure_reason] : [],
    });
  });

  let critique: MeshCritique | null = null;
  if (input.critic) {
    const reviewed = input.critic.review({ units: plan.units, contributions });
    critique = reviewed;
    const criticRecord = membership.get(reviewed.brain_id);
    if (criticRecord) {
      const message = await authorMeshMessage({
        type: 'critique',
        mission_id: plan.mission_id,
        sender: criticRecord,
        route: { kind: 'direct', brain_id: plan.coordinator_brain_id },
        correlation_id: plan.correlation_id,
        causation_id: null,
        depth: 1,
        sequence: () => nextSequence(reviewed.brain_id),
        scope: plan.units[0]?.scope ?? { domains: [...criticRecord.scope.domains], mission_ids: [], unit_ids: [], team_ids: [] },
        capability: null,
        unit_id: reviewed.target_unit_ids[0] ?? null,
        payload: { kind: 'critique', ref: `critique/${reviewed.verdict}`, summary: reviewed.reason.slice(0, 200) },
        created_at: input.now(),
        expires_at: null,
        idempotency_key: `idem_${plan.mission_id}_critique_${reviewed.brain_id}`,
      });
      published.push(message);
      runtime.publish(message);
      runtime.deliver(plan.coordinator_brain_id);
    }
  }

  const aggregate = aggregateContributions({
    mission_id: plan.mission_id,
    correlation_id: plan.correlation_id,
    contributions,
  });

  const arbitrations: MeshArbitrationResult[] = [];
  if (input.arbiter && aggregate.conflicts.length > 0) {
    const arbiterRecord = membership.get(input.arbiter.brain_id);
    const arbiterBrain = authority.brains.find((brain) => brain.brain_id === input.arbiter?.brain_id);
    if (arbiterRecord && arbiterBrain) {
      for (const conflict of aggregate.conflicts) {
        arbitrations.push(
          arbitrateConflict({
            conflict,
            arbitrator: arbiterBrain,
            ownership: arbiterRecord.ownership,
            authority,
            mission_id: plan.mission_id,
            scope: plan.units.find((unit) => unit.unit_id === conflict.unit_id)?.scope ?? arbiterRecord.scope,
            decision: input.arbiter.decide(conflict),
            now: input.now(),
          }),
        );
      }
    }
  }

  return {
    dispatch: {
      mission_id: plan.mission_id,
      correlation_id: plan.correlation_id,
      dispatched: [...results.values()].filter((entry) => entry.request_message_id !== null).length,
      failed: [...results.values()].filter((entry) => entry.status !== 'completed').length,
      units: [...results.values()].sort((a, b) => a.unit_id.localeCompare(b.unit_id)),
      peak_concurrency: peak,
    },
    contributions,
    aggregate,
    critique,
    arbitrations,
    messages: published,
  };
}
