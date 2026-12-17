import { describe, expect, it } from 'vitest';
import { CognitiveRuntime } from '../src/cognitive/runtime.js';
import { createMemoryEntry, InMemoryCognitiveMemory } from '../src/cognitive/memory.js';
import type { CognitiveCycleRequest } from '../src/cognitive/runtime.js';
import { CognitiveRuntimeError } from '../src/cognitive/errors.js';
import { ExecutionCoordinator } from '../src/durable/coordinator.js';
import { RecoveryManager } from '../src/durable/recovery.js';
import { evaluateCheckpointForResume } from '../src/durable/trust.js';
import { checkpointEnvelopeDigest } from '../src/durable/checkpoint.js';
import { checkEventSequence } from '../src/durable/journal.js';
import { InMemoryDurablePersistence } from '../src/durable/adapters/memory.js';
import type { JournalEvent } from '../src/durable/contracts.js';
import type { CheckpointEnvelopeV2, CheckpointTrustContext } from '../src/durable/contracts.js';
import { DurableMissionRunner } from '../src/durable/runner.js';
import {
  NOW,
  authorityFor,
  baseCycleRequest,
  deterministicRegistry,
  testBrains,
  testMission,
  testOwnership,
} from './cognitive-fixtures.js';
import { localBrain } from './m2-fixtures.js';
import { commitInput, pausedCycle, preparedMission } from './durable-fixtures.js';

describe('durable mission runner', () => {
  it('creates a mission at revision 0 and commits a paused cycle at revision 1', async () => {
    const adapter = new InMemoryDurablePersistence({ now: () => NOW });
    const runtime = new CognitiveRuntime({
      engines: deterministicRegistry(),
      authority: authorityFor(),
      clock: { now: () => NOW },
    });
    const runner = new DurableMissionRunner({
      runtime,
      coordinator: new ExecutionCoordinator({ persistence: adapter, now: () => NOW }),
      now: () => NOW,
    });
    const cycle = await runner.start(baseCycleRequest({ pause_before_stage: 'execution' }), {
      owner_id: 'worker-a',
    });
    expect(cycle.ok).toBe(true);
    if (!cycle.ok) return;
    expect(cycle.value.status).toBe('paused');
    expect(cycle.value.revision).toBe(1);

    const mission = await adapter.loadMission('msn_test');
    expect(mission.ok && mission.value?.revision).toBe(1);
    const journal = await adapter.readJournal('msn_test');
    expect(journal.ok && journal.value.map((event) => event.event_type)).toEqual(['mission.paused']);
    const checkpoint = await adapter.latestCheckpoint('msn_test');
    expect(checkpoint.ok && checkpoint.value?.revision).toBe(1);
  });
});

describe('revision, idempotency and fencing', () => {
  it('replays the same operation instead of committing it twice', async () => {
    const prepared = await preparedMission();
    const cycle = await pausedCycle(prepared.brain);
    const input = commitInput(cycle, { revision: 0, lease: prepared.lease });
    const first = await prepared.coordinator.commit(input);
    expect(first.ok && first.value.status).toBe('committed');
    const commitsAfterFirst = prepared.adapter.commitCount;

    const replay = await prepared.coordinator.commit(input);
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;
    expect(replay.value.status).toBe('replayed');
    expect(replay.value.revision).toBe(1);
    expect(prepared.adapter.commitCount).toBe(commitsAfterFirst);
  });

  it('rejects the same key with a different payload as an invariant violation', async () => {
    const prepared = await preparedMission();
    const cycle = await pausedCycle(prepared.brain);
    const input = commitInput(cycle, { revision: 0, lease: prepared.lease });
    expect((await prepared.coordinator.commit(input)).ok).toBe(true);

    const tampered = commitInput(cycle, {
      revision: 0,
      lease: prepared.lease,
      mutate: (candidate) => ({
        ...candidate,
        runtime: {
          ...candidate.runtime,
          working: { ...candidate.runtime.working, revision_reason: 'different payload' },
        },
      }),
    });
    const result = await prepared.coordinator.commit(tampered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('idempotency_conflict');
  });

  it('rejects a stale expected revision for a different operation', async () => {
    const prepared = await preparedMission();
    const first = await pausedCycle(prepared.brain);
    expect((await prepared.coordinator.commit(commitInput(first, { revision: 0, lease: prepared.lease }))).ok).toBe(true);

    const later = await pausedCycle(prepared.brain);
    const other = commitInput(later, {
      revision: 0,
      lease: prepared.lease,
      state: 'completed',
      mutate: (candidate) => ({ ...candidate, unit_index: 99 }),
    });
    const result = await prepared.coordinator.commit(other);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('stale_revision');
  });

  it('refuses a commit from a lease holder that was replaced', async () => {
    const prepared = await preparedMission();
    const cycle = await pausedCycle(prepared.brain);
    await prepared.adapter.releaseLease('msn_test', prepared.lease.lease_id);
    const second = await prepared.coordinator.acquire('msn_test', 'worker-b');
    expect(second.ok).toBe(true);

    const result = await prepared.coordinator.commit(commitInput(cycle, { revision: 0, lease: prepared.lease }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('fence_violation');
  });

  it('flags a journal gap and a duplicate event id before any write', () => {
    const base: JournalEvent = {
      event_id: 'evt_1',
      mission_id: 'msn_test',
      revision: 1,
      sequence: 2,
      event_kind: 'domain_event',
      event_type: 'mission.paused',
      stage_id: 'execution',
      brain_id: 'brn_local',
      correlation_id: 'cyc_1',
      idempotency_key: null,
      recorded_at: NOW,
      logical_sequence: 2,
      payload: {},
      schema_version: '1.0.0',
    };
    expect(checkEventSequence([base], 0).reason).toBe('gap');
    const duplicate = { ...base, sequence: 1 };
    const duplicateId = { ...base, sequence: 2 };
    expect(checkEventSequence([duplicate, duplicateId], 0).reason).toBe('duplicate');
    expect(checkEventSequence([duplicate], 0).ok).toBe(true);
  });
});

function trustContext(overrides: Partial<CheckpointTrustContext> = {}): CheckpointTrustContext {
  return {
    mission: testMission(),
    brains: testBrains(),
    ownership: testOwnership(),
    grants: [],
    revocations: [],
    expected_revision: 1,
    last_event_sequence: 1,
    previous_digest: null,
    now: NOW,
    ...overrides,
  };
}

async function committedEnvelope(): Promise<{ adapter: InMemoryDurablePersistence; envelope: CheckpointEnvelopeV2 }> {
  const prepared = await preparedMission();
  const cycle = await pausedCycle(prepared.brain);
  expect((await prepared.coordinator.commit(commitInput(cycle, { revision: 0, lease: prepared.lease }))).ok).toBe(true);
  const stored = await prepared.adapter.latestCheckpoint('msn_test');
  if (!stored.ok || stored.value === null) throw new Error('no checkpoint stored');
  return { adapter: prepared.adapter, envelope: JSON.parse(stored.value.envelope_json) as CheckpointEnvelopeV2 };
}

describe('checkpoint trust boundary', () => {
  it('accepts an intact checkpoint when authority and ownership are unchanged', async () => {
    const { envelope } = await committedEnvelope();
    const decision = await evaluateCheckpointForResume(envelope, trustContext());
    expect(decision.state).toBe('recoverable');
    expect(decision.reasons).toEqual([]);
  });

  it('rejects a checkpoint whose content changed after it was sealed', async () => {
    const { envelope } = await committedEnvelope();
    const tampered: CheckpointEnvelopeV2 = { ...envelope, stage: 'evaluation' };
    const decision = await evaluateCheckpointForResume(tampered, trustContext());
    expect(decision.state).toBe('recovery_rejected');
    expect(decision.reasons.join(' ')).toContain('digest');
  });

  it('rejects a checkpoint after the brain lost registration or ownership changed', async () => {
    const { envelope } = await committedEnvelope();
    const unregistered = await evaluateCheckpointForResume(envelope, trustContext({ brains: [testBrains()[0]!] }));
    expect(unregistered.state).toBe('recovery_rejected');

    const changedOwnership = testOwnership();
    const moved = {
      ...changedOwnership,
      ownership_id: 'own_moved',
    };
    const movedDecision = await evaluateCheckpointForResume(envelope, trustContext({ ownership: moved }));
    expect(movedDecision.state).toBe('recovery_rejected');
    expect(movedDecision.reasons.join(' ')).toContain('ownership');
  });

  it('rejects a checkpoint at a changed revision or journal head as a conflict', async () => {
    const { envelope } = await committedEnvelope();
    const stale = await evaluateCheckpointForResume(envelope, trustContext({ expected_revision: 2 }));
    expect(stale.state).toBe('recovery_conflict');
    const gap = await evaluateCheckpointForResume(envelope, trustContext({ last_event_sequence: 4 }));
    expect(gap.state).toBe('recovery_conflict');
  });

  it('rejects a checkpoint whose stored digest chain does not match', async () => {
    const { envelope } = await committedEnvelope();
    const recomputed = await checkpointEnvelopeDigest(envelope);
    expect(recomputed).toBe(envelope.integrity.digest);
    const decision = await evaluateCheckpointForResume(envelope, trustContext({ previous_digest: 'a'.repeat(64) }));
    expect(decision.state).toBe('recovery_conflict');
  });
});

describe('recovery manager', () => {
  it('is idempotent for a repeated request and bounded across attempts', async () => {
    const { adapter, envelope } = await committedEnvelope();
    const manager = new RecoveryManager({ persistence: adapter, now: () => NOW, max_attempts: 3 });
    const facts = {
      mission: testMission(),
      brains: testBrains(),
      ownership: testOwnership(),
      grants: [],
      revocations: [],
    };
    const assessment = await manager.assess('msn_test', facts, 'worker-a');
    expect(assessment.ok && assessment.value.state).toBe('recoverable');
    if (!assessment.ok) return;
    expect(assessment.value.envelope?.checkpoint_id).toBe(envelope.checkpoint_id);

    const request = { mission_id: 'msn_test', request_id: 'rec-1', owner_id: 'worker-a', now: NOW };
    const first = await manager.begin(request, assessment.value);
    const again = await manager.begin(request, assessment.value);
    expect(first.ok && again.ok).toBe(true);
    if (!first.ok || !again.ok) return;
    expect(first.value.state).toBe('recovering');
    expect(again.value.attempts).toBe(1);

    const second = await manager.begin({ ...request, request_id: 'rec-2' }, assessment.value);
    expect(second.ok && second.value.attempts).toBe(2);
    const third = await manager.begin({ ...request, request_id: 'rec-3' }, assessment.value);
    expect(third.ok && third.value.state).toBe('recovering');
    const fourth = await manager.begin({ ...request, request_id: 'rec-4' }, assessment.value);
    expect(fourth.ok && fourth.value.state).toBe('permanently_failed');
  });

  it('detects a torn commit instead of resuming from it', async () => {
    const prepared = await preparedMission();
    const cycle = await pausedCycle(prepared.brain);
    prepared.adapter.injectFault('commit_partial_write');
    const result = await prepared.coordinator.commit(commitInput(cycle, { revision: 0, lease: prepared.lease }));
    expect(result.ok).toBe(false);

    const mission = await prepared.adapter.loadMission('msn_test');
    expect(mission.ok && mission.value?.revision).toBe(1);
    const head = await prepared.adapter.lastJournalSequence('msn_test');
    expect(head.ok && head.value).toBe(0);

    const manager = new RecoveryManager({ persistence: prepared.adapter, now: () => NOW });
    const assessment = await manager.assess(
      'msn_test',
      { mission: testMission(), brains: testBrains(), ownership: testOwnership(), grants: [], revocations: [] },
      'worker-a',
    );
    expect(assessment.ok && assessment.value.state).toBe('recovery_conflict');
  });
});

describe('memory integration and decision binding', () => {
  it('resolves scoped memory references and recalls notes through the engine', async () => {
    const store = new InMemoryCognitiveMemory();
    const scope = { mission_id: 'msn_test', brain_id: 'brn_local' };
    const entry = createMemoryEntry({
      tier: 'durable',
      mission_id: scope.mission_id,
      brain_id: scope.brain_id,
      key: 'prior-outcome',
      summary: 'the previous cycle failed on the verify step',
      created_at: NOW,
      provenance: { origin: 'generated', sources: [{ kind: 'repository', title: 'msn_test' }] },
    });
    store.write(entry, scope);

    const runtime = new CognitiveRuntime({
      engines: deterministicRegistry(),
      authority: authorityFor(),
      memory: store,
      clock: { now: () => NOW },
    });
    const request: CognitiveCycleRequest = baseCycleRequest({
      pause_before_stage: 'execution',
      memory_refs: [{ key: 'prior-outcome', tier: 'durable' }],
    });
    const result = await runtime.runCycle(request);
    expect(result.status).toBe('paused');
    expect(result.checkpoint?.working.memory_refs.map((item) => item.key)).toEqual(['prior-outcome']);
    expect(result.checkpoint?.working.memory_notes).toEqual([
      { key: 'prior-outcome', summary: 'the previous cycle failed on the verify step' },
    ]);
  });

  it('rejects a memory reference outside the mission and brain scope', async () => {
    const store = new InMemoryCognitiveMemory();
    store.write(
      createMemoryEntry({
        tier: 'working',
        mission_id: 'msn_other',
        brain_id: 'brn_local',
        key: 'foreign',
        summary: 'not yours',
        created_at: NOW,
        provenance: { origin: 'generated', sources: [] },
      }),
      { mission_id: 'msn_other', brain_id: 'brn_local' },
    );
    const runtime = new CognitiveRuntime({
      engines: deterministicRegistry(),
      authority: authorityFor(),
      memory: store,
      clock: { now: () => NOW },
    });
    await expect(
      runtime.runCycle(
        baseCycleRequest({ memory_refs: [{ key: 'foreign', tier: 'working' }] }),
      ),
    ).rejects.toBeInstanceOf(CognitiveRuntimeError);
  });

  it('rejects a decision that selects a plan other than the approved plan', async () => {
    const runtime = new CognitiveRuntime({
      engines: deterministicRegistry({ wrong_decision_plan: true }),
      authority: authorityFor(),
      clock: { now: () => NOW },
    });
    const result = await runtime.runCycle(baseCycleRequest());
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('decision_plan_mismatch');
    expect(result.trace.stages_executed).not.toContain('execution');
  });
});
