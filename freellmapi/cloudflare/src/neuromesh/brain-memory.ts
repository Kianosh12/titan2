/**
 * The Worker's narrow, read-only brain memory interface (Stage 4).
 *
 * A brain or agent reads validated experience for its own scope; nothing here
 * writes, promotes or widens a scope. The view is built on the Library's
 * `MemoryRetriever` (provenance-aware ranking) and `createBrainMemoryView`
 * (validated-only, capped, provenance-summarised).
 */
import { D1MemoryPort } from '../../../../neuromesh/src/memory/durable.js';
import { MemoryFabric } from '../../../../neuromesh/src/memory/fabric.js';
import { MemoryRetriever } from '../../../../neuromesh/src/memory/retrieval.js';
import { createBrainMemoryView, type BrainMemoryScope, type BrainMemoryView } from '../../../../neuromesh/src/memory/brain-view.js';

type BrainDb = ConstructorParameters<typeof D1MemoryPort>[0];

export interface WorkerBrainScope {
  brain_id: string;
  mission_id: string;
  team_ids?: readonly string[];
  domain: string;
  /** Central brain id the memory fabric belongs to. */
  central_brain_id: string;
}

export function createWorkerBrainMemory(db: BrainDb, scope: WorkerBrainScope): BrainMemoryView {
  const port = new D1MemoryPort(db);
  const fabric = new MemoryFabric(port, { central_brain_id: scope.central_brain_id });
  const retriever = new MemoryRetriever(fabric);
  const brainScope: BrainMemoryScope = {
    brain_id: scope.brain_id,
    mission_id: scope.mission_id,
    team_ids: [...(scope.team_ids ?? [])],
    domain: scope.domain,
  };
  return createBrainMemoryView(retriever, brainScope, {
    missionsOf: async (memoryId) => {
      const rows = await port.sources(memoryId);
      return [...new Set(rows.map((row) => row.mission_id))];
    },
  });
}
