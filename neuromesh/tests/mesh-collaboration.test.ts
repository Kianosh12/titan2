import { describe, expect, it } from 'vitest';
import { DEFAULT_MESH_LIMITS } from '../src/mesh/contracts.js';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import {
  aggregateContributions,
  authorizeMeshExecution,
  detectConflicts,
  runMeshCollaboration,
  type MeshContribution,
  type MeshCritique,
  type MeshWorker,
  type MeshWorkUnit,
} from '../src/mesh/collaboration.js';
import type { CognitiveAuthorityConfig } from '../src/cognitive/authority-gate.js';
import { MISSION, NOW, meshWorld, scopeOf } from './mesh-fixtures.js';

const UNIT_CORE: MeshWorkUnit = {
  unit_id: 'unit_core',
  capability: { capability_id: 'analysis', action: 'analyze' },
  scope: scopeOf('core'),
  description: 'analyze the core domain',
};

const UNIT_OPS: MeshWorkUnit = {
  unit_id: 'unit_ops',
  capability: { capability_id: 'analysis', action: 'analyze' },
  scope: scopeOf('ops'),
  description: 'analyze the ops domain',
};

function worldWithRuntime(limits: Partial<typeof DEFAULT_MESH_LIMITS> = {}) {
  const world = meshWorld();
  const transport = new LocalMeshTransport({ now: () => NOW });
  const runtime = new MeshRuntime({
    membership: world.membership,
    transport,
    mission_id: MISSION,
    limits,
    now: () => NOW,
  });
  return { world, runtime, authority: { brains: world.brains } satisfies CognitiveAuthorityConfig };
}

function contribution(input: {
  brain_id: string;
  unit_id: string;
  value: string;
  confidence?: 'low' | 'medium' | 'high';
  evidence?: string[];
  status?: 'succeeded' | 'failed';
}): MeshContribution {
  return {
    brain_id: input.brain_id,
    unit_id: input.unit_id,
    status: input.status ?? 'succeeded',
    claims:
      input.status === 'failed'
        ? []
        : [
            {
              claim_id: `clm_${input.brain_id.replace(/^brn_/, '')}`,
              topic: 'throughput',
              value: input.value,
              confidence: input.confidence ?? 'high',
              evidence_ids: input.evidence ?? [],
            },
          ],
    evidence_refs: input.evidence ?? [],
    failure_reason: input.status === 'failed' ? 'engine crashed' : null,
    uncertainty: input.status === 'failed' ? 'high' : 'low',
  };
}

function worker(brainId: string, body: MeshWorker['work']): MeshWorker {
  return { brain_id: brainId, work: body };
}

describe('deterministic aggregation', () => {
  it('keeps contradictory evidence visible instead of choosing a winner', () => {
    const contributions = [
      contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100', evidence: ['ev_a'] }),
      contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '80', evidence: ['ev_b'] }),
    ];
    const aggregate = aggregateContributions({ mission_id: MISSION, correlation_id: 'corr-agg-0001', contributions });
    expect(aggregate.status).toBe('conflicted');
    expect(aggregate.uncertainty).toBe('high');
    expect(aggregate.conflicts).toHaveLength(1);
    expect(aggregate.conflicts[0]?.values.map((value) => value.value)).toEqual(['100', '80']);
    expect(aggregate.conflicts[0]?.values.flatMap((value) => value.evidence_refs)).toEqual(['ev_a', 'ev_b']);
    expect(aggregate.provenance.evidence_refs).toEqual(['ev_a', 'ev_b']);
  });

  it('reports partial success when one contribution failed', () => {
    const aggregate = aggregateContributions({
      mission_id: MISSION,
      correlation_id: 'corr-agg-0002',
      contributions: [
        contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100' }),
        contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '0', status: 'failed' }),
      ],
    });
    expect(aggregate.status).toBe('partial');
    expect(aggregate.failures).toEqual([{ brain_id: 'brn_ops', unit_id: 'unit_ops', reason: 'engine crashed' }]);
  });

  it('is byte-for-byte deterministic for the same input', () => {
    const contributions = [
      contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '80' }),
      contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '80' }),
    ];
    const first = aggregateContributions({ mission_id: MISSION, correlation_id: 'corr-agg-0003', contributions });
    const second = aggregateContributions({ mission_id: MISSION, correlation_id: 'corr-agg-0003', contributions });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.status).toBe('complete');
    expect(detectConflicts(contributions)).toEqual([]);
  });
});

describe('execution-time authority', () => {
  it('allows a brain that genuinely holds mission.approve in its area', () => {
    const world = meshWorld();
    const authorization = authorizeMeshExecution({
      mission_id: MISSION,
      unit: UNIT_CORE,
      brain: world.local,
      ownership: world.ownerships.get('brn_local')!,
      authority: { brains: world.brains },
      now: NOW,
    });
    expect(authorization.allowed).toBe(true);
    expect(authorization.authority_record_id).not.toBeNull();
  });

  it('refuses an accepted peer request when the receiver lacks the right', () => {
    const world = meshWorld();
    const stripped = { ...world.team, decision_rights: ['mission.plan'] };
    const authorization = authorizeMeshExecution({
      mission_id: MISSION,
      unit: UNIT_CORE,
      brain: stripped as typeof world.team,
      ownership: world.ownerships.get('brn_team')!,
      authority: { brains: [stripped as typeof world.team] },
      now: NOW,
    });
    expect(authorization.allowed).toBe(false);
    expect(authorization.reasons.join(' ')).toContain('right_not_held');
  });

  it('refuses a local brain that tries to own another domain through the unit scope', () => {
    const world = meshWorld();
    const authorization = authorizeMeshExecution({
      mission_id: MISSION,
      unit: UNIT_OPS,
      brain: world.local,
      ownership: world.ownerships.get('brn_local')!,
      authority: { brains: world.brains },
      now: NOW,
    });
    expect(authorization.allowed).toBe(false);
  });
});

describe('bounded collaborative dispatch', () => {
  it('runs parallel work under the concurrency bound and aggregates it', async () => {
    const { world, runtime, authority } = worldWithRuntime({ max_concurrent_tasks: 1 });
    const workers = new Map<string, MeshWorker>([
      [
        'brn_local',
        worker('brn_local', async () => {
          await Promise.resolve();
          return contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100', evidence: ['ev_local'] });
        }),
      ],
      [
        'brn_ops',
        worker('brn_ops', async () => {
          await Promise.resolve();
          return contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '100', evidence: ['ev_ops'] });
        }),
      ],
    ]);
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0001', coordinator_brain_id: 'brn_core', units: [UNIT_CORE, UNIT_OPS] },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers,
      now: () => NOW,
    });
    expect(result.dispatch.peak_concurrency).toBe(1);
    expect(result.dispatch.dispatched).toBe(2);
    expect(result.contributions).toHaveLength(2);
    expect(result.aggregate.status).toBe('complete');
    expect(result.aggregate.provenance.contributors).toEqual(['brn_local', 'brn_ops']);
  });

  it('flags a contradiction, receives a critique, and resolves it only through central arbitration', async () => {
    const { world, runtime, authority } = worldWithRuntime();
    const workers = new Map<string, MeshWorker>([
      ['brn_local', worker('brn_local', () => contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100', evidence: ['ev_local'] }))],
      ['brn_ops', worker('brn_ops', () => contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '80', evidence: ['ev_ops'] }))],
    ]);
    const critic: MeshCritique = {
      brain_id: 'brn_team',
      verdict: 'contradiction',
      reason: 'throughput differs between verified contributions',
      target_unit_ids: ['unit_core', 'unit_ops'],
    };
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0002', coordinator_brain_id: 'brn_core', units: [UNIT_CORE, UNIT_OPS] },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers,
      critic: { brain_id: 'brn_team', review: () => critic },
      arbiter: { brain_id: 'brn_core', decide: () => ({ value: '100', rationale: 'local evidence is verified' }) },
      now: () => NOW,
    });
    expect(result.aggregate.status).toBe('conflicted');
    expect(result.critique?.verdict).toBe('contradiction');
    expect(result.arbitrations).toHaveLength(1);
    expect(result.arbitrations[0]?.status).toBe('resolved');
    expect(result.arbitrations[0]?.value).toBe('100');
    expect(result.messages.some((message) => message.type === 'critique')).toBe(true);
  });

  it('refuses arbitration attempted by a brain without conflict.resolve', async () => {
    const { world, runtime, authority } = worldWithRuntime();
    const workers = new Map<string, MeshWorker>([
      ['brn_local', worker('brn_local', () => contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100' }))],
      ['brn_ops', worker('brn_ops', () => contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '80' }))],
    ]);
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0003', coordinator_brain_id: 'brn_core', units: [UNIT_CORE, UNIT_OPS] },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers,
      arbiter: { brain_id: 'brn_ops', decide: () => ({ value: '80', rationale: 'ops prefers its own number' }) },
      now: () => NOW,
    });
    expect(result.aggregate.status).toBe('conflicted');
    expect(result.arbitrations[0]?.status).toBe('refused');
    expect(result.arbitrations[0]?.value).toBeNull();
  });

  it('isolates a failing worker as a partial result', async () => {
    const { world, runtime, authority } = worldWithRuntime();
    const workers = new Map<string, MeshWorker>([
      ['brn_local', worker('brn_local', () => contribution({ brain_id: 'brn_local', unit_id: 'unit_core', value: '100' }))],
      [
        'brn_ops',
        worker('brn_ops', () => {
          throw new Error('deterministic engine failure');
        }),
      ],
    ]);
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0004', coordinator_brain_id: 'brn_core', units: [UNIT_CORE, UNIT_OPS] },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers,
      now: () => NOW,
    });
    expect(result.dispatch.units.find((unit) => unit.unit_id === 'unit_ops')?.status).toBe('worker_failed');
    expect(result.aggregate.status).toBe('partial');
  });

  it('refuses a plan larger than the execution budget', async () => {
    const { world, runtime, authority } = worldWithRuntime({ max_execution_units: 2 });
    const units = [UNIT_CORE, UNIT_OPS, { ...UNIT_OPS, unit_id: 'unit_ops_b' }];
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0005', coordinator_brain_id: 'brn_core', units },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers: new Map(),
      now: () => NOW,
    });
    expect(result.dispatch.units.every((unit) => unit.status === 'budget_exhausted')).toBe(true);
    expect(result.dispatch.dispatched).toBe(0);
  });

  it('refuses a coordinator that cannot reach the unit scope', async () => {
    const { world, runtime, authority } = worldWithRuntime();
    const result = await runMeshCollaboration({
      plan: { mission_id: MISSION, correlation_id: 'corr-run-0006', coordinator_brain_id: 'brn_local', units: [UNIT_OPS] },
      coordinator: world.membership.require('brn_local'),
      membership: world.membership,
      runtime,
      authority,
      workers: new Map([['brn_ops', worker('brn_ops', () => contribution({ brain_id: 'brn_ops', unit_id: 'unit_ops', value: '80' }))]]),
      now: () => NOW,
    });
    expect(result.dispatch.units[0]?.status).toBe('rejected');
    expect(result.dispatch.units[0]?.reasons.join(' ')).toContain('scope');
  });
});
