import { describe, expect, it } from 'vitest';
import { InMemoryMemoryPort, MemoryFabric, type CaptureRequest } from '../src/memory/fabric.js';
import { MemoryRetriever } from '../src/memory/retrieval.js';
import { DEFAULT_MEMORY_POLICY } from '../src/memory/contracts.js';

const BRAIN = 'brn_phase6_perf';
const MISSION = 'msn_phase6_perf';
const NOW = '2026-12-07T12:00:00.000Z';

function captureInput(index: number): CaptureRequest {
  return {
    memory_id: `mry_perf_${String(index).padStart(4, '0')}`,
    category: index % 2 === 0 ? 'semantic' : 'episodic',
    subject: `subject-${index % 20}`,
    statement: `measured memory ${index} about deploy policy and retry behaviour`,
    confidence: 0.6,
    uncertainty: 0.2,
    evidence_ids: ['ev_perf_1', 'ev_perf_2'],
    provenance: {
      origin: 'generated',
      sources: [{ kind: 'internal-note', title: 'Phase 6 performance suite' }],
      notes: 'capture latency measurement',
    },
    owner_brain_id: BRAIN,
    mission_id: MISSION,
    created_at: NOW,
  };
}

async function measure(size: number): Promise<{ captureMean: number; captureTotal: number; searchMs: number; listMs: number }> {
  const fabric = new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: BRAIN, policy: DEFAULT_MEMORY_POLICY });
  const retriever = new MemoryRetriever(fabric);

  const started = performance.now();
  for (let index = 0; index < size; index += 1) await fabric.capture(captureInput(index));
  const captureTotal = performance.now() - started;

  const searchStart = performance.now();
  const hits = await retriever.search({ brain_id: BRAIN, mission_id: MISSION, now: NOW, limit: 10 });
  const searchMs = performance.now() - searchStart;
  expect(hits.considered).toBe(size);
  expect(hits.results.length).toBe(10);

  const listStart = performance.now();
  const listed = await fabric.list({});
  const listMs = performance.now() - listStart;
  expect(listed.length).toBe(size);

  return { captureMean: captureTotal / size, captureTotal, searchMs, listMs };
}

describe('Phase 6 memory performance (measured, in-memory port)', () => {
  it('captures 100 and 1000 records within the documented envelope', async () => {
    const small = await measure(100);
    const large = await measure(1000);
    console.log('phase6-memory perf', JSON.stringify({ small, large }));

    for (const [label, result] of Object.entries({ small, large })) {
      expect(result.captureMean, `${label} mean capture ms`).toBeLessThan(10);
      expect(result.searchMs, `${label} retrieval ms`).toBeLessThan(500);
      expect(result.listMs, `${label} list ms`).toBeLessThan(250);
    }
    // Cost grows at most linearly: 10x records must not cost 60x the work.
    expect(large.captureTotal).toBeLessThan(60 * Math.max(small.captureTotal, 0.01));
  });
});
