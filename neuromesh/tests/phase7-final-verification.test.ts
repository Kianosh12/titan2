/**
 * Phase 7 final verification — regression tests for the three verified concerns.
 *
 * Each test pins a behaviour that was checked by hand during the final review, so
 * a later change cannot regress it silently. Fixtures are deterministic: fixed
 * clock, fresh stack per test, no timers.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import type { LifecycleRequest } from '../src/integration/contracts.js';
import { detectRewardManipulation } from '../src/memory/guards.js';
import { synthesizeFindings, DEFAULT_SYNTHESIS_POLICY } from '../src/collaboration/index.js';
import { CENTRAL, P7_NOW, phase7Stack, p7Brief, p7MissionPlan } from './phase7-fixtures.js';
import { evidenceRecord, AGENT_A, AGENT_B, TEAM_ALPHA, TEAM_BETA, NOW as P4_NOW } from './phase4-fixtures.js';

function lesson(overrides: Partial<NonNullable<LifecycleRequest['memory_candidates']>[number]> = {}) {
  return {
    memory_id: 'mry_verify_lesson',
    category: 'procedural' as const,
    subject: 'retry isolation',
    statement: 'isolating the retry queue shortened recovery time',
    confidence: 0.7,
    uncertainty: 0.2,
    evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
    domains: ['analysis'],
    team_ids: ['brn_team_alpha'],
    owner_brain_id: 'brn_team_alpha',
    task_id: 't1',
    validator_id: 'brn_team_beta',
    independent_sources: 2,
    ...overrides,
  };
}

function lifecycleFor(stack: Awaited<ReturnType<typeof phase7Stack>>) {
  return new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy: stack.runtime,
    memory: stack.memory,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });
}

describe('Phase 7 final verification: correlated evidence cannot validate a claim', () => {
  it('flags one evidence body reused as two independent sources', () => {
    const verdict = detectRewardManipulation(
      {
        claimed_vector: { quality: 1 },
        evidence_ids: ['evd_ind_t1', 'evd_ind_t1'],
        task_id: 't1',
        assigned_task_id: 't1',
        confidence: 0.99,
      },
      [
        { evidence_id: 'evd_ind_t1', digest: 'dg_same', task_id: 't1' },
        { evidence_id: 'evd_ind_t2', digest: 'dg_same', task_id: 't1' },
      ],
    );
    expect(verdict.usable).toBe(false);
    expect(verdict.flags).toContain('duplicate_evidence');
  });

  it('stores the experience but never validates it end to end', async () => {
    const stack = await phase7Stack();
    const result = await lifecycleFor(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      memory_candidates: [lesson()],
      known_evidence: [
        { evidence_id: 'evd_ind_t1', digest: 'dg_same', task_id: 't1' },
        { evidence_id: 'evd_ind_t2', digest: 'dg_same', task_id: 't1' },
      ],
      reward_claims: [
        {
          brain_id: 'brn_team_alpha',
          claimed_vector: { quality: 1, reliability: 1 },
          evidence_ids: ['evd_ind_t1', 'evd_ind_t2'],
          task_id: 't1',
          assigned_task_id: 't1',
          confidence: 0.99,
        },
      ],
    });
    expect(result.status).toBe('completed');
    expect(result.learning.integrity[0]?.usable).toBe(false);
    expect(result.validated_memory_ids).toEqual([]);
    const stored = await stack.memory.get('mry_verify_lesson');
    expect(stored?.lifecycle).not.toBe('validated');
    expect(stored?.validation ?? null).toBeNull();
  });
});

describe('Phase 7 final verification: duplicate capture contract', () => {
  it('replays an identical capture without a new revision or a rewrite', async () => {
    const stack = await phase7Stack();
    const lifecycle = lifecycleFor(stack);
    const first = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(first.validated_memory_ids).toEqual(['mry_verify_lesson']);
    const before = await stack.memory.get('mry_verify_lesson');
    const beforeRevisions = await stack.memory.revisions('mry_verify_lesson');

    const second = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), memory_candidates: [lesson()] });
    expect(second.memory_ids).toEqual([]);
    expect(second.learning.duplicates).toEqual(['mry_verify_lesson']);
    expect(second.validated_memory_ids).toEqual([]);

    const after = await stack.memory.get('mry_verify_lesson');
    expect(after?.revision).toBe(before?.revision);
    expect(after?.statement).toBe(before?.statement);
    expect(after?.lifecycle).toBe('validated');
    const afterRevisions = await stack.memory.revisions('mry_verify_lesson');
    expect(afterRevisions.length).toBe(beforeRevisions.length);
    expect(afterRevisions.length).toBe(2); // revision 1 = candidate, revision 2 = validated
  });
});

describe('Phase 7 final verification: contradictory findings are deterministic', () => {
  const findings = () => [
    { finding_id: 'fnd_alpha', brain_id: TEAM_ALPHA, topic: 'mesh/finding/analysis', value: 'latency=spike', confidence: 0.8, uncertainty: 0.15, method: 'load-test', evidence_ids: ['evd_1'], produced_at: P4_NOW, supersedes: null },
    { finding_id: 'fnd_beta', brain_id: TEAM_BETA, topic: 'mesh/finding/analysis', value: 'latency=steady', confidence: 0.7, uncertainty: 0.25, method: 'trace-sampling', evidence_ids: ['evd_2'], produced_at: P4_NOW, supersedes: null },
  ];

  function synthesizeOnce() {
    return synthesizeFindings(
      {
        mission_id: 'msn_mission1',
        findings: findings(),
        evidence: [
          // Independence requires a producer other than the finding author.
          evidenceRecord({ evidence_id: 'evd_1', producer_brain_id: AGENT_A, independent: true }),
          evidenceRecord({ evidence_id: 'evd_2', producer_brain_id: AGENT_B, independent: true }),
        ],
      },
      DEFAULT_SYNTHESIS_POLICY,
    );
  }

  it('produces an identical result across five independent runs', () => {
    const runs = Array.from({ length: 5 }, () => JSON.stringify(synthesizeOnce()));
    expect(new Set(runs).size).toBe(1);
    const topic = synthesizeOnce().topics[0]!;
    expect(topic.status).toBe('contradictory');
    expect(topic.values.map((entry) => entry.value).sort()).toEqual(['latency=spike', 'latency=steady']);
    expect(topic.consensus_value).toBeNull();
    expect(topic.minority_findings.length).toBeGreaterThan(0);
  });

  it('keeps both findings and refuses promotion of the contradicted claim', async () => {
    const stack = await phase7Stack({ failTask: 't1' });
    const result = await lifecycleFor(stack).run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan({ failTask: 't1' }),
      memory_candidates: [lesson({ memory_id: 'mry_contradicted' })],
    });
    expect(result.stages.find((stage) => stage.stage === 'central_evaluation')?.status).toBe('refused');
    expect(result.memory_ids).toHaveLength(1);
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.refused.some((entry) => entry.memory_id === 'mry_contradicted')).toBe(true);
  });

  it('does not depend on run order or shared state', async () => {
    const first = await phase7Stack();
    const second = await phase7Stack();
    const runA = await lifecycleFor(first).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });
    const runB = await lifecycleFor(second).run({ brief: p7Brief(), mission_plan: p7MissionPlan() });
    const strip = (value: unknown) =>
      JSON.stringify(value).replace(/pln_\d+|evd_decision_\d+|evd:req_\d+/g, '<id>');
    // Generated identifiers come from a process-scoped counter, so determinism is
    // structural: the same decisions, tasks, evidence and verdicts.
    expect(strip(runA.traceability)).toBe(strip(runB.traceability));
    expect(JSON.stringify(runA.stages.map((stage) => [stage.stage, stage.status]))).toBe(
      JSON.stringify(runB.stages.map((stage) => [stage.stage, stage.status])),
    );
    expect(JSON.stringify(runA.audit.map((entry) => [entry.stage, entry.kind, strip(entry.subject)]))).toBe(
      JSON.stringify(runB.audit.map((entry) => [entry.stage, entry.kind, strip(entry.subject)])),
    );
  });
});
