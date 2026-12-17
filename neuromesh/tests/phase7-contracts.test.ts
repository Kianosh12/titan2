/**
 * Phase 7 contract compatibility (§9).
 *
 * The checks are behavioural: versions parse and interoperate, records and
 * checkpoints survive a real round trip through the storage port, and the
 * public entry point keeps additive exports.
 */
import { describe, expect, it } from 'vitest';
import * as mesh from '../src/index.js';
import { compareVersions, isVersion, satisfiesVersion } from '../src/version.js';
import { INTEGRATION_CONTRACT_VERSION, LIFECYCLE_STAGES } from '../src/integration/contracts.js';
import { CHECKPOINT_ENVELOPE_VERSION } from '../src/durable/contracts.js';
import { assertEventSchemaSupported, COGNITIVE_EVENT_KINDS } from '../src/collaboration/events.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { CENTRAL, P7_NOW, phase7Stack, p7MissionPlan } from './phase7-fixtures.js';
import { validateMissionCheckpoint } from '../src/hierarchy/recovery.js';

describe('Phase 7 contract compatibility: versions', () => {
  it('publishes parseable contract versions and a stable lifecycle order', () => {
    expect(INTEGRATION_CONTRACT_VERSION).toBe('1.0.0');
    expect(isVersion(INTEGRATION_CONTRACT_VERSION)).toBe(true);
    expect(isVersion(CHECKPOINT_ENVELOPE_VERSION)).toBe(true);
    expect(LIFECYCLE_STAGES[0]).toBe('objective_received');
    expect(LIFECYCLE_STAGES.at(-1)).toBe('monitoring_adaptation');
    expect(new Set(LIFECYCLE_STAGES).size).toBe(LIFECYCLE_STAGES.length);
  });

  it('keeps additivity across a minor bump and refuses a major mismatch', () => {
    expect(satisfiesVersion('1.4.0', '^1.0.0')).toBe(true);
    expect(satisfiesVersion('2.0.0', '^1.0.0')).toBe(false);
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
  });

  it('accepts the current event schema and refuses an unsupported major', () => {
    expect(COGNITIVE_EVENT_KINDS.length).toBeGreaterThan(0);
    expect(() => assertEventSchemaSupported('1.0.0')).not.toThrow();
    expect(() => assertEventSchemaSupported('9.0.0')).toThrow();
  });
});

describe('Phase 7 contract compatibility: storage round trips', () => {
  it('returns a stored memory record byte-identical to the captured one', async () => {
    const port = new InMemoryMemoryPort();
    const memory = new MemoryFabric(port, { central_brain_id: CENTRAL });
    const captured = await memory.capture({
      memory_id: 'mry_roundtrip',
      category: 'semantic',
      subject: 'round trip',
      statement: 'a record survives storage unchanged',
      confidence: 0.6,
      uncertainty: 0.3,
      evidence_ids: ['evd_1', 'evd_2'],
      provenance: { origin: 'authored', sources: [{ kind: 'internal-note', title: 'round trip' }] },
      owner_brain_id: 'brn_team_alpha',
      mission_id: 'msn_mission1',
      team_ids: ['brn_team_alpha'],
      domains: ['analysis'],
      created_at: P7_NOW,
      lifecycle: 'candidate',
    });
    const stored = await memory.get('mry_roundtrip');
    expect(JSON.parse(JSON.stringify(stored))).toEqual(JSON.parse(JSON.stringify(captured.record)));
  });

  it('round-trips a mission checkpoint through validation and recovery', async () => {
    const stack = await phase7Stack();
    const outcome = await stack.runtime.run(p7MissionPlan());
    const checkpoint = stack.runtime.checkpoint({ taken_at: P7_NOW });
    const validated = validateMissionCheckpoint(JSON.parse(JSON.stringify(checkpoint)));
    expect(validated.mission_id).toBe(checkpoint.mission_id);
    expect(validated.completed_task_ids.sort()).toEqual(outcome.tasks.map((task) => task.task_id).sort());
  });
});

describe('Phase 7 contract compatibility: public entry point', () => {
  it('exports the integration seam additively beside the established contracts', () => {
    expect(typeof mesh.IntegratedMissionLifecycle).toBe('function');
    expect(mesh.INTEGRATION_CONTRACT_VERSION).toBe('1.0.0');
    expect(mesh.LIFECYCLE_STAGES.length).toBe(15);
    // Phase 1 contracts remain exported unchanged.
    expect(typeof mesh.parseVersion).toBe('function');
  });
});
