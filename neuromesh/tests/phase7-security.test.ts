/**
 * Phase 7 security and trust-boundary audit (§8).
 *
 * These are runtime proofs, not a paper review: each test attempts the abuse and
 * asserts the engine refuses it or that the resulting state stays unprivileged.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { assertLearningTargetAllowed, PHASE6_PROTECTED_TARGETS } from '../src/memory/guards.js';
import { LearningError } from '../src/learning/errors.js';
import { HierarchyError } from '../src/hierarchy/errors.js';
import { CENTRAL, P7_NOW, phase7Stack, p7Brief, p7MissionPlan } from './phase7-fixtures.js';

async function memory() {
  return new MemoryFabric(new InMemoryMemoryPort(), { central_brain_id: CENTRAL });
}

async function captured(mesh: MemoryFabric, owner = 'brn_team_alpha') {
  return mesh.capture({
    memory_id: 'mry_security',
    category: 'semantic',
    subject: 'retry policy',
    statement: 'bounded retries recover faster',
    confidence: 0.7,
    uncertainty: 0.2,
    evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
    provenance: { origin: 'authored', sources: [{ kind: 'internal-note', title: 'security fixture' }] },
    owner_brain_id: owner,
    mission_id: 'msn_mission1',
    team_ids: [owner],
    domains: ['analysis'],
    created_at: P7_NOW,
    lifecycle: 'candidate',
  });
}

describe('Phase 7 security: knowledge validation boundaries', () => {
  it('refuses self-approval', async () => {
    const mesh = await memory();
    const record = await captured(mesh);
    await expect(
      mesh.evaluate(
        record.record.memory_id,
        {
          validator_id: 'brn_team_alpha',
          validator_kind: 'evaluator',
          validated_at: P7_NOW,
          evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
          confidence: 0.7,
          independent_sources: 2,
        },
        record.record.revision,
        P7_NOW,
      ),
    ).rejects.toThrow(/cannot validate its own memory/);
  });

  it('refuses validation backed by one evidence body counted twice', async () => {
    const mesh = await memory();
    const record = await captured(mesh);
    await expect(
      mesh.evaluate(
        record.record.memory_id,
        {
          validator_id: 'brn_team_beta',
          validator_kind: 'evaluator',
          validated_at: P7_NOW,
          evidence_ids: ['evd_ind_t1', 'evd_ind_t1'],
          confidence: 0.7,
          independent_sources: 2,
        },
        record.record.revision,
        P7_NOW,
      ),
    ).rejects.toThrow(/independent sources/);
    const stored = await mesh.get(record.record.memory_id);
    expect(stored?.lifecycle).not.toBe('validated');
  });

  it('refuses validation that cites evidence the record does not hold', async () => {
    const mesh = await memory();
    const record = await captured(mesh);
    await expect(
      mesh.evaluate(
        record.record.memory_id,
        {
          validator_id: 'brn_team_beta',
          validator_kind: 'evaluator',
          validated_at: P7_NOW,
          evidence_ids: ['evd_forged', 'evd_ind_t2'],
          confidence: 0.7,
          independent_sources: 2,
        },
        record.record.revision,
        P7_NOW,
      ),
    ).rejects.toThrow(/evidence the record does not hold/);
  });
});

describe('Phase 7 security: governance protection', () => {
  it('forbids learning-driven change to protected policy targets', () => {
    expect(PHASE6_PROTECTED_TARGETS.length).toBeGreaterThanOrEqual(3);
    for (const target of PHASE6_PROTECTED_TARGETS) {
      expect(() => assertLearningTargetAllowed(target)).toThrow(HierarchyError);
    }
    expect(() => assertLearningTargetAllowed('strategy_weights')).not.toThrow();
  });

  it('refuses an adaptation proposal with no evidence', async () => {
    const stack = await phase7Stack();
    await expect(
      stack.plasticity.propose({
        adaptation_id: 'adt_no_evidence',
        mission_id: 'msn_mission1',
        brain_id: CENTRAL,
        target_kind: 'strategy' as never,
        target_id: 'strategy_registry',
        risk: 'low',
        rationale: 'feels faster',
        evidence_ids: [],
        previous_config: { config_id: 'cfg_a', value: { v: 1 } },
        proposed_config: { config_id: 'cfg_b', value: { v: 2 } },
        expected_benefit: 'speed',
        expected_risks: [],
        evaluation_method: 'measured latency',
      }),
    ).rejects.toThrow(LearningError);
  });
});

describe('Phase 7 security: integration-level authority', () => {
  it('never promotes a candidate whose task central evaluation did not accept', async () => {
    const stack = await phase7Stack({ failTask: 't3' });
    const lifecycle = new IntegratedMissionLifecycle({
      planning: stack.planning,
      hierarchy: stack.runtime,
      memory: stack.memory,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    });
    const result = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan({ failTask: 't3' }),
      memory_candidates: [
        {
          memory_id: 'mry_unearned',
          category: 'semantic',
          subject: 'unearned claim',
          statement: 'the failed task proved the policy',
          confidence: 0.9,
          uncertainty: 0.1,
          evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
          owner_brain_id: 'brn_team_alpha',
          task_id: 't3',
          validator_id: 'brn_team_beta',
          independent_sources: 2,
        },
      ],
    });
    expect(result.evaluation?.verdict).not.toBe('accepted');
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.refused.some((entry) => entry.memory_id === 'mry_unearned')).toBe(true);
  });
});
