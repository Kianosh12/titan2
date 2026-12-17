/**
 * Diagnostic probe (not part of the default suite: vitest.config.ts includes only tests/**).
 *
 * mesh-collaboration.test.ts showed an intermittent arbitration result once in an earlier run.
 * runMeshCollaboration allocates the coordinator sequence (src/mesh/collaboration.ts:465) before
 * awaiting crypto.subtle.digest, whose completion order is not part of the WebCrypto contract.
 * This probe delays the first digest to invert that order and shows the consequence: the
 * earlier-sequenced request publishes second, MeshRuntime.publish rejects it with
 * `sequence_regression`, and aggregation proceeds with a single contribution.
 *
 * Run: npx vitest run --config vitest.probe.config.ts probe/digest-order.probe.ts
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_MESH_LIMITS } from '../src/mesh/contracts.js';
import { MeshRuntime } from '../src/mesh/runtime.js';
import { LocalMeshTransport } from '../src/mesh/transport.js';
import { runMeshCollaboration, type MeshContribution, type MeshWorker, type MeshWorkUnit } from '../src/mesh/collaboration.js';
import type { CognitiveAuthorityConfig } from '../src/cognitive/authority-gate.js';
import { MISSION, NOW, meshWorld, scopeOf } from '../tests/mesh-fixtures.js';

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

function contribution(brain_id: string, unit_id: string, value: string, evidence: string[]): MeshContribution {
  return {
    brain_id,
    unit_id,
    status: 'succeeded',
    claims: [{ claim_id: `clm_${brain_id}`, topic: 'throughput', value, confidence: 'high', evidence_ids: evidence }],
    evidence_refs: evidence,
    failure_reason: null,
    uncertainty: 'low',
  };
}

describe('probe: digest completion order vs coordinator sequence', () => {
  it('rejects a unit with sequence_regression when digest 2 resolves before digest 1', async () => {
    const world = meshWorld();
    const transport = new LocalMeshTransport({ now: () => NOW });
    const runtime = new MeshRuntime({
      membership: world.membership,
      transport,
      mission_id: MISSION,
      limits: DEFAULT_MESH_LIMITS,
      now: () => NOW,
    });
    const authority = { brains: world.brains } satisfies CognitiveAuthorityConfig;

    const realDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    let call = 0;
    const patched = async (alg: AlgorithmIdentifier, data: BufferSource) => {
      call += 1;
      if (call === 1) await new Promise((resolve) => setTimeout(resolve, 40));
      return realDigest(alg, data);
    };
    Object.defineProperty(globalThis.crypto.subtle, 'digest', { value: patched, configurable: true, writable: true });

    try {
      const workers = new Map<string, MeshWorker>([
        ['brn_local', { brain_id: 'brn_local', work: () => contribution('brn_local', 'unit_core', '100', ['ev_local']) }],
        ['brn_ops', { brain_id: 'brn_ops', work: () => contribution('brn_ops', 'unit_ops', '80', ['ev_ops']) }],
      ]);
      const result = await runMeshCollaboration({
        plan: { mission_id: MISSION, correlation_id: 'corr-probe', coordinator_brain_id: 'brn_core', units: [UNIT_CORE, UNIT_OPS] },
        coordinator: world.membership.require('brn_core'),
        membership: world.membership,
        runtime,
        authority,
        workers,
        now: () => NOW,
      });
      console.log(
        JSON.stringify({
          digest_calls: call,
          units: result.dispatch.units.map((u) => ({ unit_id: u.unit_id, status: u.status, reasons: u.reasons })),
          aggregate_status: result.aggregate.status,
          conflicts: result.aggregate.conflicts.length,
        }),
      );
      const rejected = result.dispatch.units.filter((u) => u.status === 'rejected');
      expect(rejected.map((u) => u.reasons.join(' '))).toEqual(['sequence_regression']);
    } finally {
      Object.defineProperty(globalThis.crypto.subtle, 'digest', { value: realDigest, configurable: true, writable: true });
    }
  });
});
