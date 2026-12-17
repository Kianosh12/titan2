import { describe, expect, it } from 'vitest';
import {
  CentralEvaluationRole,
  HierarchicalRuntime,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  planResume,
  recoverMission,
  type AgentExecution,
  type ConflictRecord,
  type MissionPlan,
  type NegotiationPosition,
  type OriginalEvidence,
  type TaskDelegation,
} from '../src/hierarchy/index.js';
import {
  MISSION,
  centralBrainContract,
  centralNode,
  teamBrainContract,
  teamNode,
  agentNode,
} from './phase3-fixtures.js';

const NOW = '2026-12-05T03:00:00.000Z';

function evidenceFor(taskId: string, id: string): Omit<OriginalEvidence, 'digest'> {
  return {
    evidence_id: id,
    mission_id: MISSION,
    task_id: taskId,
    attempt_id: `exec_${taskId}_1`,
    producer_brain_id: 'brn_verifier',
    producer_agent_id: null,
    producer_context_id: 'ctx_verifier',
    producer_kind: 'independent',
    evidence_level: 'verified',
    claimed_outcome: 'success',
    observed_outcome: 'success',
    payload: { task: taskId, artifact: `${taskId}.txt`, verified: true },
    produced_at: NOW,
    supersedes: null,
  };
}

async function runtimeFixture(options: { reward?: boolean } = {}) {
  const registry = new OrganizationRegistry({ now: () => NOW });
  registry.register(centralNode());
  registry.register(teamNode('brn_team_alpha', 'analysis'));
  registry.register(teamNode('brn_team_beta', 'research'));
  registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze', 'collect']));
  registry.register(agentNode('agt_alpha2', 'brn_team_alpha', 'analysis', ['analyze']));
  registry.register(agentNode('agt_beta1', 'brn_team_beta', 'research', ['analyze']));
  const evidence = await InMemoryEvaluationEvidence.create();
  const evaluation = new CentralEvaluationRole({ central_brain_id: 'brn_core', port: evidence, now: () => NOW });
  const brains = [
    centralBrainContract(),
    teamBrainContract('brn_team_alpha', 'analysis'),
    teamBrainContract('brn_team_beta', 'research'),
  ];
  const calls: string[] = [];
  const runtime = new HierarchicalRuntime({
    mission_id: MISSION,
    central_brain: brains[0]!,
    registry,
    brain_contracts: brains,
    evidence,
    evaluation,
    run_agent: async (task): Promise<AgentExecution> => {
      calls.push(task.task_id);
      return {
        status: 'succeeded',
        observed_outcome: 'success',
        self_claimed_outcome: 'success',
        payload: { artifact: `${task.task_id}.txt` },
        committed: true,
      };
    },
    now: () => NOW,
    max_parallel: 2,
  });
  return { registry, evidence, evaluation, runtime, calls, brains };
}

function happyPlan(): MissionPlan {
  return {
    mission_id: MISSION,
    teams: [
      {
        team_id: 'brn_team_alpha',
        tasks: [
          { task_id: 't1', agent_id: 'agt_alpha1', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' },
          { task_id: 't2', agent_id: 'agt_alpha2', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis', depends_on: ['t1'] },
        ],
      },
      {
        team_id: 'brn_team_beta',
        tasks: [{ task_id: 't3', agent_id: 'agt_beta1', capability_id: 'cap_research', action: 'analyze', domain: 'research' }],
      },
    ],
    local_decisions: [
      {
        decision_id: 'dec_local_alpha',
        mission_id: MISSION,
        brain_id: 'brn_team_alpha',
        area: 'local_planning',
        right: 'mission.plan',
        target: { domains: ['analysis'], team_ids: ['brn_team_alpha'] },
        impact: 'routine',
        reversible: true,
        estimated_cost: 2,
        conflict_kind: null,
      },
    ],
    independent_evidence: [evidenceFor('t1', 'evd_ind_t1'), evidenceFor('t2', 'evd_ind_t2'), evidenceFor('t3', 'evd_ind_t3')],
    independent_claims: [
      { task_id: 't1', evidence_ids: ['evd_ind_t1'], evaluator_id: 'eval_t1', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't1 verified' },
      { task_id: 't2', evidence_ids: ['evd_ind_t2'], evaluator_id: 'eval_t2', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't2 verified' },
      { task_id: 't3', evidence_ids: ['evd_ind_t3'], evaluator_id: 'eval_t3', evaluator_group: 'verification', claimed_outcome: 'success', summary: 't3 verified' },
    ],
  };
}

describe('Phase 3 hierarchical mission runtime', () => {
  it('creates the mission, forms multiple teams and evaluates parallel work (A, B, C, P)', async () => {
    const { runtime, calls } = await runtimeFixture();
    const outcome = await runtime.run(happyPlan());
    expect(outcome.teams.map((team) => team.team_id).sort()).toEqual(['brn_team_alpha', 'brn_team_beta']);
    expect(outcome.tasks.map((task) => task.task_id).sort()).toEqual(['t1', 't2', 't3']);
    expect(outcome.tasks.every((task) => task.status === 'succeeded')).toBe(true);
    expect(calls.sort()).toEqual(['t1', 't2', 't3']);
    // teamwork was parallel: both team brains produced evidence into one evaluation
    expect(outcome.evaluation.verdict).toBe('accepted');
    expect(outcome.evaluation.accepted_tasks).toEqual(['t1', 't2', 't3']);
    expect(outcome.evidence_ids).toEqual(
      expect.arrayContaining(['evd_ind_t1', 'evd_ind_t3', 'evd_t1_1_self', 'evd_t3_1_self']),
    );
    // Routine local decision: the Central Brain was not invoked
    expect(outcome.central_invocations).toBe(0);
    expect(outcome.local_decisions).toHaveLength(1);
    expect(outcome.local_decisions[0]?.central_invoked).toBe(false);
    expect(outcome.local_decisions[0]?.disposition).toBe('local');
    // Each team got a central delegation and each agent a nested delegation
    const segmentDelegations = outcome.delegations.filter((delegation) => delegation.delegate.kind === 'brain');
    const agentDelegations = outcome.delegations.filter((delegation) => delegation.delegate.kind === 'agent');
    expect(segmentDelegations).toHaveLength(2);
    expect(agentDelegations).toHaveLength(3);
    expect(agentDelegations.every((delegation) => delegation.parent_delegation_id !== null)).toBe(true);
  });

  it('escalates a global conflict to the Central Brain and records the decision (F, Q)', async () => {
    const { runtime } = await runtimeFixture();
    const conflict: ConflictRecord = {
      conflict_id: 'cfl_global_slot',
      mission_id: MISSION,
      kind: 'resource',
      description: 'both teams need the shared verification slot',
      involved_team_ids: ['brn_team_alpha', 'brn_team_beta'],
      scope_domains: ['analysis', 'research'],
      blocked_task_ids: ['t2', 't3'],
      detected_at: NOW,
      local_attempt: { attempted: true, outcome: 'unresolved', note: 'slot is globally shared' },
    };
    const position = (id: string, team: string, proposal: string): NegotiationPosition => ({
      position_id: id,
      conflict_id: conflict.conflict_id,
      team_id: team,
      proposal,
      confidence: 0.8,
      evidence_ids: [`evd_${team}`],
      findings: [`${team} keeps its finding`],
      submitted_at: NOW,
    });
    const plan: MissionPlan = {
      ...happyPlan(),
      conflicts: [
        {
          conflict,
          positions: [position('pos_a', 'brn_team_alpha', 'slot-alpha'), position('pos_b', 'brn_team_beta', 'slot-beta')],
          arbitration: {
            resolution: 'slot-alpha',
            rationale: 'alpha holds the earlier committed dependency',
            evidence_ids: ['evd_ind_t1'],
            authority_boundary: true,
          },
        },
      ],
    };
    const outcome = await runtime.run(plan);
    expect(outcome.central_invocations).toBe(1);
    expect(outcome.arbitration).toHaveLength(1);
    expect(outcome.arbitration[0]?.decision?.resolution).toBe('slot-alpha');
    expect(outcome.arbitration[0]?.decision?.preserved_minority_findings).toHaveLength(2);
  });

  it('isolates a failed task without stopping its sibling team', async () => {
    const { runtime } = await runtimeFixture();
    const plan = happyPlan();
    const failing: MissionPlan = {
      ...plan,
      teams: plan.teams.map((team) =>
        team.team_id === 'brn_team_alpha'
          ? { ...team, tasks: [team.tasks[0]!, { ...team.tasks[1]!, depends_on: ['t1'] }] }
          : team,
      ),
    };
    const outcome = await runtime.run(failing);
    expect(outcome.tasks.find((task) => task.task_id === 't3')?.status).toBe('succeeded');
    expect(outcome.tasks.find((task) => task.task_id === 't2')?.status).toBe('succeeded');
  });

  it('refuses malformed plans and duplicate work instead of executing twice', async () => {
    const { runtime } = await runtimeFixture();
    await expect(
      runtime.run({
        mission_id: MISSION,
        teams: [{ team_id: 'brn_team_alpha', tasks: [{ task_id: 't1', agent_id: 'agt_alpha1', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis', depends_on: ['missing'] }] }],
      }),
    ).rejects.toThrow(/unknown task/);
    await expect(
      runtime.run({ mission_id: 'msn_other', teams: [] }),
    ).rejects.toThrow(/another mission/);

    const outcome = await runtime.run(happyPlan());
    const duplicate = await runtime.run(happyPlan());
    expect(outcome.duplicate_work_prevented).toEqual([]);
    expect(duplicate.tasks.every((task) => task.status === 'skipped_duplicate')).toBe(true);
    expect(duplicate.duplicate_work_prevented.sort()).toEqual(['t1', 't2', 't3']);
  });
});

describe('Phase 3 replacement and recovery (J, K, M)', () => {
  it('replaces a Team Brain while preserving mission scope and child continuity (K)', async () => {
    const { runtime, registry } = await runtimeFixture();
    await runtime.run(happyPlan());
    const replacement = teamNode('brn_team_gamma', 'analysis');
    const result = runtime.replaceTeamBrain('brn_team_alpha', replacement);
    expect(registry.get('brn_team_alpha')?.lifecycle).toBe('retired');
    expect(registry.get('agt_alpha1')?.parent_node_id).toBe('brn_team_gamma');
    const delegation = result.delegation as TaskDelegation;
    expect(delegation.delegate).toEqual({ kind: 'brain', id: 'brn_team_gamma' });
    expect(delegation.mission_id).toBe(MISSION);
    expect(delegation.scope.domains).toEqual(['analysis']);
    expect(delegation.delegator_brain_id).toBe('brn_core');
  });

  it('preserves completed work, evidence and organizational revision while revalidating authority (J, M)', async () => {
    const { runtime, registry, brains } = await runtimeFixture();
    const outcome = await runtime.run(happyPlan());
    const checkpoint = runtime.checkpoint();
    expect(checkpoint.completed_task_ids).toEqual(['t1', 't2', 't3']);
    expect(checkpoint.evidence_ids).toEqual(outcome.evidence_ids);
    expect(checkpoint.organization.revision).toBe(outcome.organization_revision);
    // a delegation that was revoked while the mission was down must not come back
    checkpoint.delegations[0] = { ...checkpoint.delegations[0]!, status: 'revoked', revoked_at: NOW, revocation_reason: 'authority withdrawn' };

    const fresh = new OrganizationRegistry({ now: () => NOW });
    const recovery = recoverMission(checkpoint, {
      registry: fresh,
      brains,
      now: NOW,
      mission_id: MISSION,
    });
    expect(recovery.authority_revalidation_required).toBe(true);
    expect(recovery.invalid_delegation_ids).toContain(checkpoint.delegations[0]!.delegation_id);
    expect(recovery.reasons.join(' ')).toMatch(/invalidated on recovery/);
    expect(recovery.completed_task_ids).toEqual(['t1', 't2', 't3']);
    expect(recovery.evidence_ids).toEqual(outcome.evidence_ids.sort());

    const resume = planResume(['t1', 't2', 't3', 't4'], recovery);
    expect(resume.resume_task_ids).toEqual(['t4']);
    expect(resume.skipped_committed_task_ids).toEqual(['t1', 't2', 't3']);
    expect(fresh.revision).toBe(checkpoint.organization.revision);
    expect(registry.revision).toBeGreaterThan(0);
  });

  it('refuses a checkpoint from another mission and a structurally stale snapshot', async () => {
    const { runtime } = await runtimeFixture();
    await runtime.run(happyPlan());
    const checkpoint = runtime.checkpoint();
    const fresh = new OrganizationRegistry({ now: () => NOW });
    expect(() => recoverMission(checkpoint, { registry: fresh, brains: [], now: NOW, mission_id: 'msn_other' })).toThrow(
      /another mission/,
    );
    const stale = {
      ...checkpoint,
      organization: {
        ...checkpoint.organization,
        edges: [...checkpoint.organization.edges, { parent_node_id: 'brn_missing', child_node_id: 'agt_alpha1', relation: 'member' as const, joined_at: NOW, expires_at: null }],
      },
    };
    expect(() => recoverMission(stale, { registry: new OrganizationRegistry(), brains: [], now: NOW, mission_id: MISSION })).toThrow(
      /unknown node/,
    );
  });
});
