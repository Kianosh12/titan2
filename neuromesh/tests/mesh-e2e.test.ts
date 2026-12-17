import { describe, expect, it } from 'vitest';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import { runMeshCollaboration, type MeshWorker } from '../src/mesh/collaboration.js';
import { DurableCollaboration, InMemoryMeshStore, pendingUnits, storedMessageFromEnvelope } from '../src/mesh/durable.js';
import { MISSION, NOW, meshMessage, meshWorld, scopeOf } from './mesh-fixtures.js';

const LEASE = { lease_id: 'lease_mesh_e2e', fencing_token: 7 };

function runtimeFor(world: ReturnType<typeof meshWorld>) {
  return new MeshRuntime({
    membership: world.membership,
    transport: new LocalMeshTransport({ now: () => NOW }),
    mission_id: MISSION,
    now: () => NOW,
  });
}

describe('M2.4 end-to-end collaboration scenario', () => {
  it('dispatches, critiques, arbitrates, checkpoints and recovers without repeating work', async () => {
    const world = meshWorld();
    const store = new InMemoryMeshStore({ now: () => NOW });
    store.holdLease(MISSION, { ...LEASE, expires_at: '2026-12-05T01:00:00.000Z' });
    const runtime = runtimeFor(world);
    const contributions: Record<string, { value: string; evidence: string }> = {
      brn_local: { value: '100', evidence: 'ev_local' },
      brn_ops: { value: '80', evidence: 'ev_ops' },
    };
    const workers = new Map<string, MeshWorker>(
      Object.entries(contributions).map(([brainId, data]) => [
        brainId,
        {
          brain_id: brainId,
          work: (unit) => ({
            brain_id: brainId,
            unit_id: unit.unit_id,
            status: 'succeeded' as const,
            claims: [
              {
                claim_id: `clm_${brainId.replace(/^brn_/, '')}`,
                topic: 'throughput',
                value: data.value,
                confidence: 'high' as const,
                evidence_ids: [data.evidence],
              },
            ],
            evidence_refs: [data.evidence],
            failure_reason: null,
            uncertainty: 'low' as const,
          }),
        },
      ]),
    );
    const units = [
      { unit_id: 'unit_core', capability: { capability_id: 'analysis', action: 'analyze' }, scope: scopeOf('core'), description: 'core' },
      { unit_id: 'unit_ops', capability: { capability_id: 'analysis', action: 'analyze' }, scope: scopeOf('ops'), description: 'ops' },
    ];
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-e2e-0001', coordinator_brain_id: 'brn_core', units },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority: { brains: world.brains },
      workers,
      critic: {
        brain_id: 'brn_team',
        review: () => ({
          brain_id: 'brn_team',
          verdict: 'contradiction',
          reason: 'the two verified contributions disagree on throughput',
          target_unit_ids: ['unit_core', 'unit_ops'],
        }),
      },
      arbiter: { brain_id: 'brn_core', decide: () => ({ value: '100', rationale: 'the higher claim has the stronger evidence' }) },
      now: () => NOW,
    });

    // 1–8: discovery, parallel work, sparse typed events, critique, authorized resolution, aggregation.
    expect(result.dispatch.dispatched).toBe(2);
    expect(result.aggregate.status).toBe('conflicted');
    expect(result.aggregate.conflicts[0]?.values).toHaveLength(2);
    expect(result.critique?.verdict).toBe('contradiction');
    expect(result.arbitrations[0]?.status).toBe('resolved');
    expect(result.aggregate.provenance.evidence_refs).toEqual(['ev_local', 'ev_ops']);
    expect(result.aggregate.uncertainty).toBe('high');

    // 11: unauthorized cross-scope collaboration is refused.
    const intrusion = await meshMessage(world, {
      sender: 'brn_fin',
      recipient: 'brn_local',
      type: 'notification',
      key: 'e2e-intrusion',
      scope: scopeOf('finance'),
    });
    const refused = runtime.publish(intrusion);
    expect(refused.status).toBe('rejected');
    expect(refused.code).toBe('cross_scope');

    // 12: the trace shows causal message flow without content.
    const correlations = new Set(runtime.trace.entries().map((entry) => entry.correlation_id));
    expect(correlations.has('corr-e2e-0001')).toBe(true);
    expect(runtime.trace.entries().some((entry) => entry.outcome === 'published')).toBe(true);
    const traceJson = JSON.stringify(runtime.trace.entries());
    expect(traceJson).not.toContain('ev_local');
    expect(traceJson).not.toContain('throughput');

    // 9: durable checkpoint over the accepted messages.
    const durable = new DurableCollaboration({ persistence: store, runtime, mission_id: MISSION, lease: LEASE, now: () => NOW });
    for (const message of runtime.acceptedMessages()) {
      const recipient = message.route.kind === 'direct' ? message.route.brain_id : 'brn_core';
      const stored = await store.appendMessage(storedMessageFromEnvelope({ message, recipient_brain_id: recipient, delivery_attempt: 0 }, NOW));
      expect(stored.ok, stored.ok ? '' : stored.message).toBe(true);
    }
    const stale = await meshMessage(world, {
      sender: 'brn_core',
      recipient: 'brn_local',
      type: 'notification',
      key: 'e2e-refused',
      sequence: 99,
      created_at: '2026-12-04T00:00:00.000Z',
    });
    const refusedStore = await durable.accept({ message: stale, recipient_brain_id: 'brn_local', delivery_attempt: 0 });
    expect(refusedStore.stored).toBe('not_accepted');
    const storedRows = await store.readMessages(MISSION);
    expect(storedRows.ok && storedRows.value.some((row) => row.message_id === stale.message_id)).toBe(false);
    const checkpoint = await durable.checkpoint({
      completed_units: ['unit_core', 'unit_ops'],
      applied_messages: runtime.acceptedMessages().map((message) => message.message_id).sort(),
    });
    expect(checkpoint.ok, checkpoint.ok ? '' : checkpoint.message).toBe(true);
    if (checkpoint.ok) expect(checkpoint.value.revision).toBe(0);

    // 10: interruption and recovery do not duplicate completed work or corrupt state.
    const recovered = runtimeFor(world);
    const recoveredDurable = new DurableCollaboration({ persistence: store, runtime: recovered, mission_id: MISSION, lease: LEASE, now: () => NOW });
    const recoveredState = await recoveredDurable.recover();
    expect(recoveredState.replayed).toBe(runtime.acceptedMessages().length);
    expect(recoveredState.completed_units).toEqual(['unit_core', 'unit_ops']);
    expect(pendingUnits(units, recoveredState.completed_units)).toEqual([]);
    expect(recovered.snapshot().duplicates).toBe(0);

    // A second recovery replays the same records as duplicates, never as new work.
    const again = await recoveredDurable.recover();
    expect(again.replayed).toBe(0);
    expect(again.duplicates).toBe(recoveredState.replayed);
    const head = await store.latestCheckpoint(MISSION);
    expect(head.ok && head.value?.revision).toBe(0);
  });
});
