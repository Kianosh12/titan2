import { CognitiveRuntime } from '../src/cognitive/runtime.js';
import type { CognitiveCycleRequest, CognitiveCycleResult } from '../src/cognitive/runtime.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import type { CommitInput } from '../src/durable/coordinator.js';
import { ExecutionCoordinator } from '../src/durable/coordinator.js';
import { InMemoryDurablePersistence } from '../src/durable/adapters/memory.js';
import { decisionReferenceOf, runtimeStateOf } from '../src/durable/runner.js';
import {
  NOW,
  authorityFor,
  baseCycleRequest,
  deterministicRegistry,
} from './cognitive-fixtures.js';
import { localBrain } from './m2-fixtures.js';

export function memoryRuntime(brain: BrainContractV2 = localBrain()): CognitiveRuntime {
  return new CognitiveRuntime({
    engines: deterministicRegistry(),
    authority: authorityFor([brain]),
    clock: { now: () => NOW },
  });
}

export function pausedRequest(brain: BrainContractV2 = localBrain()): CognitiveCycleRequest {
  return baseCycleRequest({ brain, pause_before_stage: 'execution' });
}

export async function pausedCycle(
  brain: BrainContractV2 = localBrain(),
): Promise<CognitiveCycleResult> {
  const result = await memoryRuntime(brain).runCycle(pausedRequest(brain));
  if (result.status !== 'paused' || result.checkpoint === null) {
    throw new Error(`expected a paused cycle, received ${result.status}: ${result.error?.message ?? ''}`);
  }
  return result;
}

export async function preparedMission(options: {
  adapter?: InMemoryDurablePersistence;
  brain?: BrainContractV2;
  owner?: string;
  ttl_ms?: number;
} = {}) {
  const adapter = options.adapter ?? new InMemoryDurablePersistence({ now: () => NOW });
  const brain = options.brain ?? localBrain();
  const coordinator = new ExecutionCoordinator({ persistence: adapter, now: () => NOW, ...(options.ttl_ms === undefined ? {} : { lease_ttl_ms: options.ttl_ms }) });
  const created = await coordinator.createMission({ mission_id: 'msn_test', brain_id: String(brain.brain_id) });
  if (!created.ok) throw new Error(created.error.message);
  const lease = await coordinator.acquire('msn_test', options.owner ?? 'worker-a');
  if (!lease.ok) throw new Error(lease.error.message);
  return { adapter, brain, coordinator, lease: lease.value };
}

export function commitInput(
  cycle: CognitiveCycleResult,
  options: {
    missionId?: string;
    revision: number;
    lease: { lease_id: string; fencing_token: number };
    brain?: BrainContractV2;
    state?: string;
    mutate?: (input: CommitInput) => CommitInput;
  },
): CommitInput {
  const checkpoint = cycle.checkpoint;
  if (checkpoint === null) throw new Error('cycle has no checkpoint');
  const brain = options.brain ?? localBrain();
  const planVersion = checkpoint.plans[checkpoint.plans.length - 1]?.version ?? 0;
  const input: CommitInput = {
    mission_id: options.missionId ?? 'msn_test',
    expected_revision: options.revision,
    lease: options.lease,
    checkpoint,
    runtime: runtimeStateOf(checkpoint),
    plan_history: checkpoint.plans.map((plan) => ({ plan_id: plan.plan_id, version: plan.version })),
    decision: decisionReferenceOf(cycle, checkpoint),
    required_capabilities: (brain.skill_ids ?? []).map((skill: unknown) => String(skill)),
    authority_history: {
      allowed: checkpoint.working.authority?.allowed === true,
      outcome: checkpoint.working.authority?.record?.outcome ?? 'not_evaluated',
      record_id: checkpoint.working.authority?.record?.request_id ?? null,
      evaluated_at: NOW,
      reasons: (checkpoint.working.authority?.reasons ?? []).map((reason) => String(reason)),
    },
    progress: {
      state: options.state ?? 'paused',
      plan_version: planVersion,
      next_unit_index: checkpoint.order,
      updated_at: NOW,
    },
    unit_index: checkpoint.order,
    events: [
      {
        event_kind: 'domain_event',
        event_type: 'mission.paused',
        stage_id: checkpoint.stage,
        payload: { cycle_id: cycle.cycle_id, stage: checkpoint.stage },
      },
    ],
  };
  return options.mutate === undefined ? input : options.mutate(input);
}
