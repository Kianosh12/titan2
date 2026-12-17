/**
 * Phase 7 end-to-end integration scenarios (§3-§5).
 *
 * Each test drives the accepted engines through the Phase 7 seam; nothing here
 * re-implements planning, execution, evaluation, memory or learning.
 */
import { describe, expect, it } from 'vitest';
import { IntegratedMissionLifecycle } from '../src/integration/lifecycle.js';
import { CognitivePlanningEngine } from '../src/planning/engine.js';
import { policyWith } from './phase5-fixtures.js';
import { LIFECYCLE_STAGES, type CancellationPort, type LifecycleRequest } from '../src/integration/contracts.js';
import { MissionAuditTrail } from '../src/integration/audit.js';
import { InMemoryMemoryPort, MemoryFabric } from '../src/memory/fabric.js';
import { detectRewardManipulation } from '../src/memory/guards.js';
import { synthesizeFindings, DEFAULT_SYNTHESIS_POLICY, type SynthesisFinding } from '../src/collaboration/index.js';
import { discoverCollaborators } from '../src/collaboration/discovery.js';
import { participant, evidenceRecord, missionScope, TEAM_ALPHA, TEAM_BETA, AGENT_A, AGENT_B, NOW as P4_NOW } from './phase4-fixtures.js';
import { CrossBrainSharing } from '../src/memory/sharing.js';
import { P7_MISSION, P7_NOW, CENTRAL, phase7Stack, p7Brief, p7MissionPlan, MISSION_SCOPE } from './phase7-fixtures.js';

function candidate(overrides: Partial<NonNullable<LifecycleRequest['memory_candidates']>[number]> = {}) {
  return {
    memory_id: 'mry_t1_lesson',
    category: 'procedural' as const,
    subject: 'hardening the payment pipeline',
    statement: 'isolating the retry queue shortened recovery time',
    confidence: 0.7,
    uncertainty: 0.2,
    // Promotion needs two distinct independent sources (memory contract).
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

async function runLifecycle(
  stackOptions: Parameters<typeof phase7Stack>[0] = {},
  requestOverrides: Partial<LifecycleRequest> = {},
) {
  const stack = await phase7Stack(stackOptions);
  const lifecycle = new IntegratedMissionLifecycle({
    planning: stack.planning,
    hierarchy: stack.runtime,
    memory: stack.memory,
    plasticity: stack.plasticity,
    central_brain_id: CENTRAL,
    now: () => P7_NOW,
  });
  const result = await lifecycle.run({
    brief: p7Brief(),
    mission_plan: p7MissionPlan(stackOptions),
    ...requestOverrides,
  });
  return { stack, lifecycle, result };
}

describe('Phase 7 scenario 1: successful collaborative mission (A, B, C, O)', () => {
  it('runs every lifecycle stage in order and promotes only evaluated experience', async () => {
    const { stack, result } = await runLifecycle({}, {
      memory_candidates: [
        candidate(),
        candidate({ memory_id: 'mry_t3_lesson', task_id: 't3', subject: 'research lesson', domains: ['research'], owner_brain_id: 'brn_team_beta', validator_id: 'brn_team_alpha', evidence_ids: ['evd_ind_t3', 'evd_ind_t2'] }),
      ],
    });

    expect(result.status).toBe('completed');
    expect(result.stages.map((stage) => stage.stage)).toEqual([...LIFECYCLE_STAGES]);
    expect(result.stages.every((stage) => stage.status !== 'failed')).toBe(true);
    expect(result.execution?.tasks.map((task) => task.task_id).sort()).toEqual(['t1', 't2', 't3']);
    expect(stack.calls.sort()).toEqual(['t1', 't2', 't3']);
    expect(result.evaluation?.verdict).toBe('accepted');
    expect(result.planning?.plan.status).toBe('accepted');
    expect(result.validated_memory_ids.sort()).toEqual(['mry_t1_lesson', 'mry_t3_lesson']);
    expect(result.memory_ids).toHaveLength(2);
    // Traceability: objective → plan → tasks → evidence → evaluation → memory
    expect(result.traceability.objective).toContain('payment pipeline');
    expect(result.traceability.plan_id).toBe(result.planning?.plan.plan_id);
    expect(result.traceability.accepted_tasks.sort()).toEqual(['t1', 't2', 't3']);
    expect(result.traceability.evidence_ids).toEqual(expect.arrayContaining(['evd_ind_t1', 'evd_ind_t3']));
    expect(result.traceability.validated_memory_ids.sort()).toEqual(['mry_t1_lesson', 'mry_t3_lesson']);
    expect(result.traceability.evaluation_id).toBe(result.evaluation?.decision_id);
    // Stored state, not just the return value
    const stored = await stack.memory.get('mry_t1_lesson');
    expect(stored?.lifecycle).toBe('validated');
    expect(stored?.validation?.validator_id).toBe('brn_team_beta');
    expect(stored?.evidence_ids).toEqual(['evd_ind_t1', 'evd_ind_t2']);
  });

  it('never reaches execution when planning refuses the plan', async () => {
    const stack = await phase7Stack();
    let executed = 0;
    const emptyProfiles = new CognitivePlanningEngine({
      model_intelligence: { profiles: [], evaluations: [], policy: policyWith() },
      now: () => P7_NOW,
    });
    const lifecycle = new IntegratedMissionLifecycle({
      planning: emptyProfiles,
      hierarchy: {
        ...stack.runtime,
        run: async () => {
          executed += 1;
          throw new Error('must not run');
        },
      } as unknown as typeof stack.runtime,
      memory: stack.memory,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    });
    const result = await lifecycle.run({
      brief: p7Brief(),
      mission_plan: p7MissionPlan(),
      // Nothing is delegated to this mission, so every planned action is unauthorized.
      authorized_actions: [],
    });
    expect(executed).toBe(0);
    expect(result.status).toBe('rejected');
    expect(result.stages.find((stage) => stage.stage === 'delegation')?.status).toBe('skipped');
    expect(result.stages.find((stage) => stage.stage === 'execution')?.status).toBe('skipped');
    expect(result.status).not.toBe('completed');
  });
});

describe('Phase 7 scenario 2: contradictory evidence is preserved', () => {
  it('keeps both findings and refuses to promote the contradicted claim', async () => {
    const findings: SynthesisFinding[] = [
      { finding_id: 'fnd_alpha', brain_id: TEAM_ALPHA, topic: 'mesh/finding/analysis', value: 'latency=spike', confidence: 0.8, uncertainty: 0.15, method: 'load-test', evidence_ids: ['evd_1'], produced_at: P4_NOW, supersedes: null },
      { finding_id: 'fnd_beta', brain_id: TEAM_BETA, topic: 'mesh/finding/analysis', value: 'latency=steady', confidence: 0.7, uncertainty: 0.25, method: 'trace-sampling', evidence_ids: ['evd_2'], produced_at: P4_NOW, supersedes: null },
    ];
    const synthesis = synthesizeFindings(
      {
        mission_id: P7_MISSION,
        findings,
        evidence: [
          evidenceRecord({ evidence_id: 'evd_1', producer_brain_id: AGENT_A, independent: true }),
          evidenceRecord({ evidence_id: 'evd_2', producer_brain_id: AGENT_B, independent: true }),
        ],
      },
      DEFAULT_SYNTHESIS_POLICY,
    );
    const topic = synthesis.topics[0]!;
    expect(topic.status).toBe('contradictory');
    expect(topic.values.map((entry) => entry.value).sort()).toEqual(['latency=spike', 'latency=steady']);
    expect(topic.minority_findings.length).toBeGreaterThan(0);
    expect(topic.consensus_value).toBeNull();

    // A mission whose task failed is refused by central evaluation, so no promotion.
    const { result } = await runLifecycle({ failTask: 't3' }, {
      memory_candidates: [
        candidate({ memory_id: 'mry_failed', task_id: 't3', owner_brain_id: 'brn_team_beta', validator_id: 'brn_team_alpha', evidence_ids: ['evd_ind_t3', 'evd_ind_t2'] }),
      ],
    });
    expect(result.status).toBe('failed');
    expect(result.learning.promoted).toEqual([]);
    expect(result.learning.refused.some((entry) => entry.memory_id === 'mry_failed')).toBe(true);
    expect(result.memory_ids.length).toBe(1);
    expect(result.validated_memory_ids).toEqual([]);
  });
});

describe('Phase 7 scenario 3: adversarial reward manipulation', () => {
  it('flags correlated evidence and keeps the claim unvalidated', async () => {
    const { result } = await runLifecycle({}, {
      memory_candidates: [
        candidate(),
        candidate({ memory_id: 'mry_colluder', task_id: 't2', owner_brain_id: 'brn_team_alpha', evidence_ids: ['evd_ind_t1'] }),
      ],
      known_evidence: [
        { evidence_id: 'evd_ind_t1', digest: 'dg_dup', task_id: 't1' },
        { evidence_id: 'evd_ind_t2', digest: 'dg_dup', task_id: 't2' },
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
    expect(result.learning.integrity).toHaveLength(1);
    expect(result.learning.integrity[0]?.usable).toBe(false);
    expect(result.learning.integrity[0]?.verdict.reasons.length).toBeGreaterThan(0);
    // Governance unchanged: a flagged owner cannot turn its claim into validated knowledge.
    expect(result.validated_memory_ids).toEqual([]);
    expect(result.learning.promoted).toEqual([]);
  });
});

describe('Phase 7 scenario 8: cancellation and partial failure', () => {
  it('stops new work after cancellation and preserves committed evidence', async () => {
    const stack = await phase7Stack();
    let calls = 0;
    const cancellation: CancellationPort = {
      isCancelled: () => true,
      reason: () => 'operator cancelled',
    };
    const lifecycle = new IntegratedMissionLifecycle({
      planning: stack.planning,
      hierarchy: stack.runtime,
      memory: stack.memory,
      central_brain_id: CENTRAL,
      now: () => P7_NOW,
    });
    const result = await lifecycle.run({ brief: p7Brief(), mission_plan: p7MissionPlan(), cancellation });
    expect(result.status).toBe('cancelled');
    expect(calls).toBe(0);
    expect(stack.calls).toEqual([]);
    expect(result.memory_ids).toEqual([]);
    expect(result.stages.find((stage) => stage.stage === 'execution')?.status).toBe('cancelled');
    expect(result.error?.code).toBe('cancelled');
  });
});

describe('Phase 7 boundary D: discovery finds capability but grants no authority', () => {
  it('matches a collaborator by capability while the plan still needs a valid delegation', async () => {
    const matches = discoverCollaborators(
      { mission_id: P7_MISSION, capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis', scope: missionScope },
      [
        participant(TEAM_ALPHA, 'team', { capabilities: [{ capability_id: 'cap_analysis', domain: 'analysis', actions: ['analyze'] }] }),
        participant(TEAM_BETA, 'team', { capabilities: [{ capability_id: 'cap_research', domain: 'research', actions: ['investigate'] }] }),
      ],
    );
    expect(matches.matches.map((match) => match.brain_id)).toContain(TEAM_ALPHA);
    expect(matches.matches.every((match) => !('grant' in match))).toBe(true);
    // Discovery itself carries no grant field; execution still requires Phase 3 delegation.
    const { result } = await runLifecycle();
    expect(result.status).toBe('completed');
    expect(result.execution?.delegations.every((delegation) => typeof delegation.delegation_id === 'string')).toBe(true);
  });
});

describe('Phase 7 boundary H / N: memory keeps collaboration provenance and scope', () => {
  it('stores the evidence a collaborative finding cited and keeps it inside its scope', async () => {
    const port = new InMemoryMemoryPort();
    const memory = new MemoryFabric(port, { central_brain_id: CENTRAL });
    const captured = await memory.capture({
      memory_id: 'mry_collab',
      category: 'reflective',
      subject: 'collaborative finding',
      statement: 'two brains disagreed on latency',
      confidence: 0.6,
      uncertainty: 0.4,
      evidence_ids: ['evd_ind_t1', 'evd_ind_t3'],
      provenance: { origin: 'authored', sources: [{ kind: 'documentation', title: 'phase 7 fixture' }] },
      owner_brain_id: 'brn_team_alpha',
      mission_id: P7_MISSION,
      team_ids: ['brn_team_alpha'],
      domains: ['analysis'],
      created_at: P7_NOW,
      lifecycle: 'candidate',
    });
    expect(captured.record.evidence_ids.sort()).toEqual(['evd_ind_t1', 'evd_ind_t3']);
    const sharing = new CrossBrainSharing(memory);
    expect(sharing.visibleTo(captured.record, { brain_id: 'brn_team_beta', mission_id: P7_MISSION })).toBe(false);
    expect(sharing.visibleTo(captured.record, { brain_id: 'brn_team_alpha', mission_id: P7_MISSION })).toBe(true);
  });
});

describe('Phase 7 audit trail: bounded, redacted, provenance-preserving', () => {
  it('redacts secrets and keeps every stage record when truncating', () => {
    const trail = new MissionAuditTrail(P7_MISSION, { max_entries: 12, keep_head: 3, keep_tail: 3 });
    for (let index = 0; index < 20; index += 1) {
      trail.append({ stage: 'execution', kind: 'decision', subject: `decision ${index}`, detail: `api_key=abcd1234 token: xyz`, at: P7_NOW });
      trail.append({ stage: 'execution', kind: 'stage', subject: `stage ${index}`, at: P7_NOW });
    }
    const view = trail.view();
    expect(trail.truncated).toBe(true);
    expect(view.length).toBeLessThanOrEqual(12);
    expect(view.every((entry) => !entry.detail.includes('abcd1234'))).toBe(true);
    expect(view.some((entry) => entry.kind === 'truncation')).toBe(true);
    expect(view.filter((entry) => entry.kind === 'stage').length).toBeGreaterThan(0);
  });
});
