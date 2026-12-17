import type { Provenance } from '../src/contracts/common.js';
import type { MemoryLifecyclePolicy } from '../src/memory/contracts.js';
import { InMemoryMemoryPort, MemoryFabric, type CaptureRequest } from '../src/memory/fabric.js';
import { InMemoryLearningStore } from '../src/learning/memory.js';
import { NeuroplasticityController } from '../src/learning/plasticity.js';

export const NOW = '2026-12-06T00:00:00.000Z';
export const LATER = '2026-12-06T06:00:00.000Z';
export const MISSION_ID = 'msn_p6';
export const CENTRAL = 'brn_core';
export const TEAM_A = 'brn_team_alpha';
export const TEAM_B = 'brn_team_beta';

export function provenance(title = 'phase 6 fixture'): Provenance {
  return { origin: 'generated', sources: [{ kind: 'internal-note', title }] };
}

export function fabric(options: { central_brain_id?: string; policy?: MemoryLifecyclePolicy } = {}): {
  port: InMemoryMemoryPort;
  memory: MemoryFabric;
} {
  const port = new InMemoryMemoryPort();
  const memory = new MemoryFabric(port, { central_brain_id: options.central_brain_id ?? CENTRAL, ...(options.policy ? { policy: options.policy } : {}) });
  return { port, memory };
}

export function capture(overrides: Partial<CaptureRequest> & { memory_id: string }): CaptureRequest {
  return {
    category: 'episodic',
    subject: 'pipeline failure mode',
    statement: 'the retry queue drops jobs after three attempts',
    confidence: 0.4,
    uncertainty: 0.3,
    evidence_ids: ['ev_run_1'],
    provenance: provenance(),
    owner_brain_id: TEAM_A,
    mission_id: MISSION_ID,
    team_ids: ['tm_alpha'],
    domains: ['engineering'],
    share: 'brain',
    created_at: NOW,
    ...overrides,
  };
}

/** Synthetic M2.6 world used to prove Phase 6 does not fork plasticity. */
export function plasticityWorld() {
  const store = new InMemoryLearningStore();
  const plasticity = new NeuroplasticityController(store, undefined, () => NOW);
  return { store, plasticity };
}
