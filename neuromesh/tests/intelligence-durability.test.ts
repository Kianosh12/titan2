import { describe, expect, it } from 'vitest';
import { ExecutionCoordinator } from '../src/durable/coordinator.js';
import { RecoveryManager } from '../src/durable/recovery.js';
import { InMemoryDurablePersistence } from '../src/durable/adapters/memory.js';
import type { Plan } from '../src/cognitive/contracts.js';
import type { CheckpointEnvelopeV2 } from '../src/durable/contracts.js';
import { AdaptivePlanner } from '../src/intelligence/replanning.js';
import { ModelInvocationTrace, invokeModel } from '../src/intelligence/runtime.js';
import type {
  ModelExecutionAdapter,
  ModelInvocationRequest,
  ModelResponseEnvelope,
} from '../src/intelligence/runtime.js';
import { NOW, testBrains, testMission, testOwnership } from './cognitive-fixtures.js';
import { commitInput, pausedCycle, preparedMission } from './durable-fixtures.js';
import { M25_NOW, testPlan } from './m2.5-fixtures.js';

const REQUEST: ModelInvocationRequest = {
  mission_id: 'msn_test',
  step_id: 's1',
  prompt: 'summarise the fixture',
  payload: { temperature: 0 },
};

function response(adapter: ModelExecutionAdapter): ModelResponseEnvelope {
  return {
    model_id: adapter.model_id,
    model_version: adapter.model_version,
    output: { summary: 'fixture output' },
    tool_calls: [],
    usage: { tokens: 12, cost_usd: 0.001, latency_ms: 8 },
  };
}

class MockAdapter implements ModelExecutionAdapter {
  readonly model_id = 'mdl_mock';
  readonly model_version = '1.0.0';
  readonly state: 'available' | 'degraded' | 'unavailable';
  readonly fail: boolean;
  readonly validator: 'pass' | 'fail' | 'none';

  constructor(options: { state?: 'available' | 'degraded' | 'unavailable'; fail?: boolean; validator?: 'pass' | 'fail' | 'none' } = {}) {
    this.state = options.state ?? 'available';
    this.fail = options.fail ?? false;
    this.validator = options.validator ?? 'pass';
  }

  availability(): 'available' | 'degraded' | 'unavailable' {
    return this.state;
  }

  async invoke(): Promise<ModelResponseEnvelope> {
    if (this.fail) throw new Error('adapter transport failure');
    return response(this);
  }

  validate?: (request: ModelInvocationRequest, candidate: ModelResponseEnvelope) => { passed: boolean; detail: string };
}

function tracedAdapter(options: ConstructorParameters<typeof MockAdapter>[0]): MockAdapter {
  const adapter = new MockAdapter(options);
  if (options?.validator === 'fail') {
    adapter.validate = () => ({ passed: false, detail: 'output schema mismatch' });
  } else if (options?.validator !== 'none') {
    adapter.validate = () => ({ passed: true, detail: 'output schema ok' });
  }
  return adapter;
}

function trace(): ModelInvocationTrace {
  return new ModelInvocationTrace({
    mission_id: 'msn_test',
    step_id: 's1',
    model_id: 'mdl_mock',
    model_version: '1.0.0',
  });
}

describe('Scenario F — durable recovery of a revised plan', () => {
  it('commits a revision, recovers the right revision and replays without duplicating work', async () => {
    const prepared = await preparedMission();
    const firstCycle = await pausedCycle(prepared.brain);
    const planV1 = firstCycle.checkpoint!.plans.at(-1)!;

    const planner = new AdaptivePlanner();
    const revised = planner.revise({
      parent: planV1,
      changes: {
        changed_steps: [
          { ...planV1.steps.at(-1)!, action: `${planV1.steps.at(-1)!.action} (revised for recovery)` },
        ],
      },
      completed_step_ids: planV1.steps.slice(0, -1).map((step) => step.step_id),
      context: {
        trigger: 'quality_below_threshold',
        reason: 'evaluation of the last step fell below the quality threshold',
        evidence_ids: ['evd_quality_gate'],
        observed_at: M25_NOW,
      },
      risk: { level: 'low', notes: ['single step revision'] },
    });
    expect(revised.status).toBe('accepted');
    if (revised.status !== 'accepted') return;
    expect(revised.plan.version).toBe(planV1.version + 1);

    const first = await prepared.coordinator.commit(commitInput(firstCycle, { revision: 0, lease: prepared.lease }));
    expect(first.ok).toBe(true);

    const secondCycle = await pausedCycle(prepared.brain);
    const secondInput = commitInput(secondCycle, {
      revision: 1,
      lease: prepared.lease,
      mutate: (input) => ({
        ...input,
        checkpoint: { ...input.checkpoint, plans: [...input.checkpoint.plans, revised.plan] },
        runtime: { ...input.runtime, working: { ...input.runtime.working, plan: revised.plan } },
        plan_history: [...input.plan_history, { plan_id: revised.plan.plan_id, version: revised.plan.version }],
        progress: { ...input.progress, plan_version: revised.plan.version },
      }),
    });
    const second = await prepared.coordinator.commit(secondInput);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.status).toBe('committed');
    expect(second.value.revision).toBe(2);

    const mission = await prepared.adapter.loadMission('msn_test');
    expect(mission.ok && mission.value?.revision).toBe(2);
    const stored = await prepared.adapter.latestCheckpoint('msn_test');
    if (!stored.ok || stored.value === null) throw new Error('no checkpoint stored');
    const envelope = JSON.parse(stored.value.envelope_json) as CheckpointEnvelopeV2;
    expect(envelope.plan.version).toBe(revised.plan.version);
    expect(envelope.plan_history.at(-1)?.version).toBe(revised.plan.version);

    // Replay the same operation before the lease changes: it must not commit twice.
    const commitsAfterRevision = prepared.adapter.commitCount;
    const journalBefore = await prepared.adapter.readJournal('msn_test');
    const replay = await prepared.coordinator.commit(secondInput);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.value.status).toBe('replayed');
    expect(replay.value.revision).toBe(2);
    expect(prepared.adapter.commitCount).toBe(commitsAfterRevision);
    const journalAfter = await prepared.adapter.readJournal('msn_test');
    expect(journalAfter.ok && journalBefore.ok && journalAfter.value.length).toBe(
      journalBefore.ok ? journalBefore.value.length : 0,
    );

    // Interruption: the original worker disappears, a new worker takes the lease.
    await prepared.adapter.releaseLease('msn_test', prepared.lease.lease_id);
    const nextWorker = new ExecutionCoordinator({ persistence: prepared.adapter, now: () => NOW });
    const nextLease = await nextWorker.acquire('msn_test', 'worker-b');
    expect(nextLease.ok).toBe(true);

    const recovery = new RecoveryManager({ persistence: prepared.adapter, now: () => NOW });
    const assessed = await recovery.assess(
      'msn_test',
      {
        mission: testMission(),
        brains: testBrains(),
        ownership: testOwnership(),
        grants: [],
        revocations: [],
      },
      'worker-b',
    );
    expect(assessed.ok).toBe(true);
    if (!assessed.ok) return;
    expect(assessed.value.state).toBe('recoverable');
    expect(assessed.value.envelope?.plan.version).toBe(revised.plan.version);
    expect(assessed.value.checkpoint?.revision).toBe(2);

    const reloaded = await prepared.adapter.loadMission('msn_test');
    expect(reloaded.ok && reloaded.value?.revision).toBe(2);
  });

  it('keeps revision history and ledger state per mission', async () => {
    const planner = new AdaptivePlanner();
    const revised = planner.revise({
      parent: testPlan(),
      changes: { removed_step_ids: ['s3'] },
      completed_step_ids: [],
      context: {
        trigger: 'budget_exceeded',
        reason: 'budget reached',
        evidence_ids: ['evd_budget'],
        observed_at: M25_NOW,
      },
      risk: { level: 'medium', notes: ['deferred work'] },
    });
    expect(revised.status).toBe('accepted');
    expect(planner.history('msn_test')).toHaveLength(1);
    expect(planner.history('msn_other')).toHaveLength(0);
  });
});

describe('model invocation lifecycle states', () => {
  it('records selected, invoked, responded and validated as separate facts', async () => {
    const invocation = trace();
    const outcome = await invokeModel(tracedAdapter({ validator: 'pass' }), invocation, REQUEST, { now: () => M25_NOW });
    expect(outcome.status).toBe('validated');
    const snapshot = invocation.snapshot();
    expect(snapshot.status).toBe('validated');
    expect(snapshot.events.map((event) => event.kind)).toEqual([
      'availability_reported',
      'selected',
      'invoked',
      'responded',
      'validated',
    ]);
    expect(snapshot.selected && snapshot.available && snapshot.invoked && snapshot.responded && snapshot.validated).toBe(true);
  });

  it('never reports validated for an unvalidated response', async () => {
    const invocation = trace();
    const outcome = await invokeModel(tracedAdapter({ validator: 'none' }), invocation, REQUEST, { now: () => M25_NOW });
    expect(outcome.status).toBe('responded');
    if (outcome.status !== 'responded') return;
    expect(outcome.reason).toMatch(/unverified and not validated/);
    const snapshot = invocation.snapshot();
    expect(snapshot.validated).toBe(false);
    expect(snapshot.responded).toBe(true);
    expect(snapshot.status).toBe('responded');
  });

  it('records a failed validation without upgrading the state', async () => {
    const invocation = trace();
    const outcome = await invokeModel(tracedAdapter({ validator: 'fail' }), invocation, REQUEST, { now: () => M25_NOW });
    expect(outcome.status).toBe('responded');
    const snapshot = invocation.snapshot();
    expect(snapshot.validation_failed).toBe(true);
    expect(snapshot.validated).toBe(false);
    expect(snapshot.status).toBe('validation_failed');
  });

  it('does not invoke an unavailable model', async () => {
    const invocation = trace();
    const outcome = await invokeModel(
      tracedAdapter({ state: 'unavailable' }),
      invocation,
      REQUEST,
      { now: () => M25_NOW },
    );
    expect(outcome.status).toBe('unavailable');
    const snapshot = invocation.snapshot();
    expect(snapshot.selected).toBe(false);
    expect(snapshot.invoked).toBe(false);
    expect(snapshot.status).toBe('unknown');
  });

  it('records an adapter failure and refuses to invent a response', async () => {
    const invocation = trace();
    const outcome = await invokeModel(tracedAdapter({ fail: true }), invocation, REQUEST, { now: () => M25_NOW });
    expect(outcome.status).toBe('failed');
    const snapshot = invocation.snapshot();
    expect(snapshot.responded).toBe(false);
    expect(snapshot.invoked).toBe(true);
    expect(snapshot.status).toBe('failed');
  });

  it('refuses out-of-order transitions', () => {
    const invocation = trace();
    expect(() => invocation.invoke(M25_NOW)).toThrow(/requires a selection/);
    invocation.reportAvailability('available', M25_NOW);
    invocation.select(M25_NOW);
    invocation.reportAvailability('unavailable', M25_NOW, 'evicted');
    expect(() => invocation.invoke(M25_NOW)).toThrow(/requires an available model/);
    expect(invocation.snapshot().status).toBe('selected_unavailable');
    expect(() => invocation.respond(M25_NOW)).toThrow(/requires an invocation/);
  });
});
