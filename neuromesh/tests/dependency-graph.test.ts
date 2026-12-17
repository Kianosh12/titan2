import { describe, expect, it } from 'vitest';
import {
  CentralEvaluationRole,
  HierarchicalRuntime,
  HierarchyError,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  assertDependencyGraph,
  validateDependencyGraph,
  type AgentExecution,
  type MissionPlan,
  type OriginalEvidence,
} from '../src/hierarchy/index.js';
import { MISSION, centralBrainContract, centralNode, teamBrainContract, teamNode, agentNode } from './phase3-fixtures.js';

const NOW = '2026-12-07T04:00:00.000Z';

function task(task_id: string, team: string, overrides: Record<string, unknown> = {}) {
  return { task_id, agent_id: `agt_${team}1`, capability_id: `cap_${team}`, action: 'analyze', domain: team, ...overrides };
}

function plan(teams: { team_id: string; tasks: unknown[] }[]): MissionPlan {
  return { mission_id: MISSION, teams } as unknown as MissionPlan;
}

function linear(extra: Record<string, unknown> = {}): MissionPlan {
  return plan([
    { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', extra)] },
    { team_id: 'beta', tasks: [task('t3', 'beta')] },
  ]);
}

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

async function runtimeFixture(failTaskIds: string[] = []) {
  const registry = new OrganizationRegistry({ now: () => NOW });
  registry.register(centralNode());
  registry.register(teamNode('brn_team_alpha', 'analysis'));
  registry.register(teamNode('brn_team_beta', 'research'));
  registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze', 'collect']));
  registry.register(agentNode('agt_alpha2', 'brn_team_alpha', 'analysis', ['analyze']));
  registry.register(agentNode('agt_beta1', 'brn_team_beta', 'research', ['analyze']));
  const evidence = await InMemoryEvaluationEvidence.create();
  const evaluation = new CentralEvaluationRole({ central_brain_id: 'brn_core', port: evidence, now: () => NOW });
  const calls: string[] = [];
  const runtime = new HierarchicalRuntime({
    mission_id: MISSION,
    central_brain: centralBrainContract(),
    registry,
    brain_contracts: [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis'), teamBrainContract('brn_team_beta', 'research')],
    evidence,
    evaluation,
    run_agent: async (planned): Promise<AgentExecution> => {
      calls.push(planned.task_id);
      const failed = failTaskIds.includes(planned.task_id);
      return {
        status: failed ? 'failed' : 'succeeded',
        observed_outcome: failed ? 'failure' : 'success',
        self_claimed_outcome: failed ? 'failure' : 'success',
        payload: failed ? { error: 'boom' } : { artifact: `${planned.task_id}.txt` },
        committed: true,
      };
    },
    now: () => NOW,
    max_parallel: 1,
  });
  return { runtime, calls };
}

function executablePlan(dependsOn: Record<string, string[]> = {}, optional: Record<string, string[]> = {}): MissionPlan {
  const ids = ['t1', 't2', 't3'];
  const withDeps = (id: string, team: string, agent: string) => ({
    task_id: id,
    agent_id: agent,
    capability_id: `cap_${team}`,
    action: 'analyze',
    domain: team,
    ...(dependsOn[id] ? { depends_on: dependsOn[id] } : {}),
    ...(optional[id] ? { optional_depends_on: optional[id] } : {}),
  });
  return {
    mission_id: MISSION,
    teams: [
      { team_id: 'brn_team_alpha', tasks: [withDeps('t1', 'analysis', 'agt_alpha1'), withDeps('t2', 'analysis', 'agt_alpha2')] },
      { team_id: 'brn_team_beta', tasks: [withDeps('t3', 'research', 'agt_beta1')] },
    ],
    independent_evidence: ids.map((id) => evidenceFor(id, `evd_ind_${id}`)),
    independent_claims: ids.map((id) => ({
      task_id: id,
      evidence_ids: [`evd_ind_${id}`],
      evaluator_id: `eval_${id}`,
      evaluator_group: 'verification',
      claimed_outcome: 'success',
      summary: `${id} verified`,
    })),
  } as unknown as MissionPlan;
}

describe('shared dependency graph validator', () => {
  it('rejects a mandatory-only cycle with a deterministic closed path', () => {
    const report = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['t2'] }), task('t2', 'alpha', { depends_on: ['t1'] })] },
      { team_id: 'beta', tasks: [task('t3', 'beta')] },
    ]));
    expect(report.valid).toBe(false);
    expect(report.cycles).toEqual([['t1', 't2', 't1']]);
    const cycle = report.errors.find((issue) => issue.code === 'dependency_cycle');
    expect(cycle).toBeDefined();
    expect(cycle!.task_ids).toEqual(['t1', 't2', 't1']);
    expect(cycle!.edge_kinds).toEqual(['mandatory', 'mandatory']);
    expect(cycle!.message).toBe('dependency cycle: t1 -> t2 -> t1 (mandatory -> mandatory)');
  });

  it('rejects an optional-only cycle', () => {
    const report = validateDependencyGraph(
      plan([
        { team_id: 'alpha', tasks: [task('t1', 'alpha', { optional_depends_on: ['t2'] }), task('t2', 'alpha', { optional_depends_on: ['t1'] })] },
        { team_id: 'beta', tasks: [task('t3', 'beta')] },
      ]),
    );
    expect(report.valid).toBe(false);
    expect(report.errors.map((issue) => issue.code)).toEqual(['dependency_cycle']);
    expect(report.errors[0]!.edge_kinds).toEqual(['optional', 'optional']);
  });

  it('rejects a cycle that mixes mandatory and optional edges', () => {
    const report = validateDependencyGraph(
      plan([
        { team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['t2'] }), task('t2', 'alpha', { optional_depends_on: ['t1'] })] },
        { team_id: 'beta', tasks: [task('t3', 'beta')] },
      ]),
    );
    expect(report.valid).toBe(false);
    expect(report.errors[0]!.message).toBe('dependency cycle: t1 -> t2 -> t1 (mandatory -> optional)');
  });

  it('rejects a self-dependency and names the kind', () => {
    const report = validateDependencyGraph(plan([{ team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['t1'] })] }]));
    expect(report.valid).toBe(false);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.code).toBe('self_dependency');
    expect(report.errors[0]!.message).toBe('task t1 cannot depend on itself (mandatory)');
    expect(report.errors[0]!.edge_kinds).toEqual(['mandatory']);
  });

  it('rejects an unknown target task and never reports an unknown source', () => {
    const report = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['ghost'] })] },
    ]));
    expect(report.valid).toBe(false);
    expect(report.errors[0]!.code).toBe('unknown_task');
    expect(report.errors[0]!.message).toBe('task t1 depends on unknown task ghost (mandatory)');
    const declared = new Set(report.task_ids);
    expect(report.edges.every((edge) => declared.has(edge.from))).toBe(true);
  });

  it('deduplicates identical edges and keeps the plan valid', () => {
    const report = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', { depends_on: ['t1', 't1', 't1'] })] },
    ]));
    expect(report.valid).toBe(true);
    expect(report.edges).toEqual([{ from: 't2', to: 't1', kind: 'mandatory' }]);
    const duplicate = report.issues.find((issue) => issue.code === 'duplicate_edge');
    expect(duplicate?.severity).toBe('normalized');
    expect(duplicate?.message).toBe('task t2 declares the mandatory dependency on t1 3 times; kept once');
  });

  it('lets the mandatory declaration win when a pair is declared both mandatory and optional', () => {
    const report = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', { depends_on: ['t1'], optional_depends_on: ['t1'] })] },
    ]));
    expect(report.valid).toBe(true);
    expect(report.edges).toEqual([{ from: 't2', to: 't1', kind: 'mandatory' }]);
    const precedence = report.issues.find((issue) => issue.code === 'mandatory_precedence');
    expect(precedence?.severity).toBe('normalized');
    expect(precedence?.edge_kinds).toEqual(['mandatory', 'optional']);
  });

  it('produces the same deterministic report regardless of declaration and team order', () => {
    const forward = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['ghost', 't2'] }), task('t2', 'alpha', { depends_on: ['t2'] })] },
      { team_id: 'beta', tasks: [task('t3', 'beta', { optional_depends_on: ['t3'] })] },
    ]));
    const reversed = validateDependencyGraph(plan([
      { team_id: 'beta', tasks: [task('t3', 'beta', { optional_depends_on: ['t3'] })] },
      { team_id: 'alpha', tasks: [task('t2', 'alpha', { depends_on: ['t2'] }), task('t1', 'alpha', { depends_on: ['t2', 'ghost'] })] },
    ]));
    expect(reversed).toEqual(forward);
    expect(validateDependencyGraph(plan([{ team_id: 'alpha', tasks: [task('t1', 'alpha')] }]))).toEqual(
      validateDependencyGraph(plan([{ team_id: 'alpha', tasks: [task('t1', 'alpha')] }])),
    );
  });

  it('keeps legacy plans without optional dependencies valid', () => {
    const report = validateDependencyGraph(linear({ depends_on: ['t1'] }));
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.edges).toEqual([{ from: 't2', to: 't1', kind: 'mandatory' }]);
  });

  it('refuses the alternate declaration form wherever it appears', () => {
    for (const declaration of [{ task_id: 't1', kind: 'mandatory' }, { task_id: 't1', kind: 'contextual' }]) {
      const report = validateDependencyGraph(plan([
        { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', { dependencies: [declaration] })] },
      ]));
      expect(report.valid).toBe(false);
      expect(report.errors).toHaveLength(1);
      expect(report.errors[0]!.code).toBe('alternate_dependency_form');
      expect(report.errors[0]!.task_ids).toEqual(['t2']);
      expect(report.errors[0]!.message).toBe(
        'task t2 declares dependencies as an alternate form; declare depends_on (mandatory) or optional_depends_on (optional)',
      );
      expect(report.edges).toEqual([]);
    }
    // An empty array is refused too: presence marks a producer off-contract.
    const empty = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', { dependencies: [] })] },
    ]));
    expect(empty.errors[0]!.code).toBe('alternate_dependency_form');
  });

  it('never validates an edge the scheduler would ignore', async () => {
    const canonical = executablePlan({ t2: ['t1'] });
    const first = await runtimeFixture();
    const outcome = await first.runtime.run(canonical);
    expect(outcome.tasks.filter((entry) => entry.status === 'succeeded')).toHaveLength(3);

    const alternate = executablePlan({ t2: ['t1'] });
    const t2 = alternate.teams[0]!.tasks[1] as unknown as Record<string, unknown>;
    delete t2.depends_on;
    t2.dependencies = [{ task_id: 't1', kind: 'mandatory' }];

    expect(() => assertDependencyGraph(alternate)).toThrow(HierarchyError);
    const second = await runtimeFixture();
    await expect(second.runtime.run(alternate)).rejects.toMatchObject({ code: 'invalid_contract' });
    expect(second.calls).toEqual([]);
  });

  it('rejects a task id planned twice within one team', () => {
    const report = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t1', 'alpha')] },
    ]));
    expect(report.valid).toBe(false);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]!.code).toBe('duplicate_task');
    expect(report.errors[0]!.task_ids).toEqual(['t1']);
    expect(report.errors[0]!.message).toBe('task t1 is planned 2 times (alpha)');
    expect(report.task_ids).toEqual(['t1']);
  });

  it('rejects a task id planned across two teams and names both deterministically', () => {
    const forward = validateDependencyGraph(plan([
      { team_id: 'beta', tasks: [task('t1', 'beta')] },
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
    ]));
    expect(forward.valid).toBe(false);
    expect(forward.errors[0]!.code).toBe('duplicate_task');
    expect(forward.errors[0]!.message).toBe('task t1 is planned 2 times (alpha, beta)');
    const reversed = validateDependencyGraph(plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t1', 'beta')] },
    ]));
    expect(reversed).toEqual(forward);
  });

  it('refuses duplicate task identity in the runtime before executing anything', async () => {
    const duplicated = plan([
      { team_id: 'brn_team_alpha', tasks: [task('t1', 'alpha'), task('t1', 'alpha')] },
    ]);
    expect(() => assertDependencyGraph(duplicated)).toThrow(HierarchyError);
    const { runtime, calls } = await runtimeFixture();
    await expect(runtime.run(duplicated)).rejects.toMatchObject({
      code: 'invalid_contract',
      message: 'task t1 is planned 2 times (brn_team_alpha)',
    });
    expect(calls).toEqual([]);
  });

  it('refuses malformed plan structure with a typed error, never a raw TypeError', async () => {
    const cases: { label: string; value: unknown; code: string; message: string }[] = [
      {
        label: 'plan.teams is not an array',
        value: { mission_id: MISSION, teams: { alpha: [] } },
        code: 'invalid_plan',
        message: 'plan.teams must be an array of teams; received object',
      },
      {
        label: 'a team is not an object',
        value: { mission_id: MISSION, teams: [null] },
        code: 'invalid_plan',
        message: 'plan team at position 1 must be an object; received null',
      },
      {
        label: 'team.tasks is not an array',
        value: { mission_id: MISSION, teams: [{ team_id: 'alpha', tasks: 't1' }] },
        code: 'invalid_plan',
        message: 'team alpha must declare tasks as an array; received string',
      },
      {
        label: 'a task is not an object',
        value: { mission_id: MISSION, teams: [{ team_id: 'alpha', tasks: [task('t1', 'alpha'), 7] }] },
        code: 'invalid_task',
        message: 'team alpha contains a task that is not an object; received number',
      },
      {
        label: 'a task has no task id',
        value: { mission_id: MISSION, teams: [{ team_id: 'alpha', tasks: [{ action: 'analyze' }, task('t1', 'alpha', { task_id: '  ' })] }] },
        code: 'invalid_task',
        message: 'team alpha contains a task without a task id',
      },
    ];
    for (const entry of cases) {
      const report = validateDependencyGraph(entry.value as MissionPlan);
      expect(report.valid).toBe(false);
      expect(report.errors[0]!.code).toBe(entry.code);
      expect(report.errors[0]!.message).toBe(entry.message);
      expect(report.task_ids.every((id) => typeof id === 'string' && id.trim().length > 0)).toBe(true);

      let thrown: unknown = null;
      try {
        assertDependencyGraph(entry.value as MissionPlan);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(HierarchyError);
      expect((thrown as HierarchyError).code).toBe('invalid_contract');

      const { runtime, calls } = await runtimeFixture();
      let refused: unknown = null;
      try {
        await runtime.run(entry.value as MissionPlan);
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(HierarchyError);
      expect(refused).not.toBeInstanceOf(TypeError);
      expect(calls).toEqual([]);
    }
  });

  it('lets the runtime refuse exactly what the validator refuses', async () => {
    const cyclic = plan([
      { team_id: 'brn_team_alpha', tasks: [task('t1', 'alpha', { depends_on: ['t2'] }), task('t2', 'alpha', { depends_on: ['t1'] })] },
      { team_id: 'brn_team_beta', tasks: [task('t3', 'beta')] },
    ]);
    let direct: HierarchyError | null = null;
    try {
      assertDependencyGraph(cyclic);
    } catch (error) {
      direct = error as HierarchyError;
    }
    expect(direct).not.toBeNull();
    expect(direct!.code).toBe('cycle');

    const { runtime, calls } = await runtimeFixture();
    await expect(runtime.run(cyclic)).rejects.toMatchObject({ code: 'cycle', message: direct!.message });
    expect(calls).toEqual([]);
  });

  it('gates on mandatory dependencies and never on optional ones', async () => {
    const { runtime, calls } = await runtimeFixture(['t1']);
    const outcome = await runtime.run(executablePlan({ t2: ['t1'] }));
    const byTask = new Map(outcome.tasks.map((entry) => [entry.task_id, entry]));
    expect(byTask.get('t2')?.status).toBe('blocked');
    expect(byTask.get('t2')?.failure_reason).toBe('dependency t1 did not succeed');
    expect(byTask.get('t3')?.status).toBe('succeeded');
    expect([...calls].sort()).toEqual(['t1', 't3']);
  });

  it('runs a task whose only optional dependency failed, and never waits for it', async () => {
    const { runtime, calls } = await runtimeFixture(['t1']);
    const outcome = await runtime.run(executablePlan({}, { t2: ['t1'], t3: ['t1'] }));
    const byTask = new Map(outcome.tasks.map((entry) => [entry.task_id, entry]));
    expect(byTask.get('t2')?.status).toBe('succeeded');
    expect(byTask.get('t3')?.status).toBe('succeeded');
    expect([...calls].sort()).toEqual(['t1', 't2', 't3']);
  });

  it('keeps a dependency mandatory when the same pair is also declared optional', async () => {
    const { runtime } = await runtimeFixture(['t1']);
    const outcome = await runtime.run(executablePlan({ t2: ['t1'] }, { t2: ['t1'] }));
    const t2 = outcome.tasks.find((entry) => entry.task_id === 't2');
    expect(t2?.status).toBe('blocked');
    expect(t2?.failure_reason).toBe('dependency t1 did not succeed');
  });
});
