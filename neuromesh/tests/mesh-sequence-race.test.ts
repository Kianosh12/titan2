/**
 * Mesh publication ordering (regression, deterministic).
 *
 * Authoring awaits a real SHA-256 digest. Sequence numbers used to be drawn
 * before that await, so when a later unit's digest completed first, its message
 * was published with a higher sequence and the earlier unit's message was then
 * refused as `sequence_regression` — a lost contribution.
 *
 * This test controls digest completion order directly (no timers, no sleeps):
 * both request digests are parked, then released in reverse dispatch order.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MESH_LIMITS } from '../src/mesh/contracts.js';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import {
  runMeshCollaboration,
  type MeshContribution,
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

function contribution(brainId: string, unitId: string): MeshContribution {
  return {
    brain_id: brainId,
    unit_id: unitId,
    status: 'succeeded',
    claims: [
      {
        claim_id: `clm_${brainId.replace(/^brn_/, '')}`,
        topic: 'throughput',
        value: '100',
        confidence: 'high',
        evidence_ids: [`ev_${brainId}`],
      },
    ],
    evidence_refs: [`ev_${brainId}`],
    failure_reason: null,
    uncertainty: 'low',
  };
}

function worker(brainId: string, unitId: string): MeshWorker {
  return { brain_id: brainId, work: async () => contribution(brainId, unitId) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('publication ordering under out-of-order digests', () => {
  it('publishes every contribution when a later digest completes first', async () => {
    const { world, runtime, authority } = worldWithRuntime({ max_concurrent_tasks: 2 });
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    type DigestCall = Parameters<typeof crypto.subtle.digest>;
    const parked: Array<{ text: string; release: () => void }> = [];

    vi.spyOn(crypto.subtle, 'digest').mockImplementation(((
      algorithm: DigestCall[0],
      data: DigestCall[1],
    ): Promise<ArrayBuffer> => {
      const text = new TextDecoder().decode(data as ArrayBuffer);
      if (text.includes('unit/unit_')) {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          parked.push({
            text,
            release: () => {
              realDigest(algorithm, data).then(resolve, reject);
            },
          });
        });
      }
      return realDigest(algorithm, data);
    }) as typeof crypto.subtle.digest);

    const run = runMeshCollaboration({
      plan: {
        mission_id: MISSION,
        correlation_id: 'corr-sequence-race',
        coordinator_brain_id: 'brn_core',
        units: [UNIT_CORE, UNIT_OPS],
      },
      coordinator: world.membership.require('brn_core'),
      membership: world.membership,
      runtime,
      authority,
      workers: new Map<string, MeshWorker>([
        ['brn_local', worker('brn_local', 'unit_core')],
        ['brn_ops', worker('brn_ops', 'unit_ops')],
      ]),
      now: () => NOW,
    });

    const flush = async (until: () => boolean) => {
      // Yield to the event loop (the real digest resolves off the microtask
      // queue). The test never asserts on elapsed time — only on which side of
      // a released digest the run has reached — so this stays deterministic.
      for (let turn = 0; turn < 400 && !until(); turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(until()).toBe(true);
    };

    // Both requests are authored but neither digest has completed.
    await flush(() => parked.length === 2);
    const ops = parked.find((entry) => entry.text.includes('unit_ops'));
    const core = parked.find((entry) => entry.text.includes('unit_core'));
    expect(ops && core).toBeTruthy();

    // Release in reverse dispatch order: the second unit publishes first.
    ops!.release();
    await flush(() => runtime.snapshot().published >= 1);
    core!.release();

    const result = await run;

    expect(result.dispatch.failed).toBe(0);
    expect(result.dispatch.units.map((unit) => unit.status)).toEqual(['completed', 'completed']);
    expect(result.contributions.map((entry) => entry.unit_id).sort()).toEqual(['unit_core', 'unit_ops']);
    expect(result.aggregate.status).toBe('complete');

    // Publication order is digest order, and the published sequences follow it
    // strictly: the later-completing digest takes the higher number.
    const requests = result.messages.filter((message) => message.type === 'request');
    expect(requests.map((message) => message.sequence)).toEqual([1, 2]);
    expect(requests.map((message) => message.payload.ref)).toEqual(['unit/unit_ops', 'unit/unit_core']);
    expect(result.dispatch.units.flatMap((unit) => unit.reasons ?? [])).not.toContain('sequence_regression');
  });
});
