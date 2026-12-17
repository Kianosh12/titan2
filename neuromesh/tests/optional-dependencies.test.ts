import { describe, expect, it } from 'vitest';
import {
  CentralEvaluationRole,
  HierarchicalRuntime,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  applyOptionalEdges,
  optionalEdgesOf,
  selectOptionalDependencies,
  validateDependencyGraph,
  type AgentExecution,
  type MissionPlan,
  type OptionalTaskMetadata,
} from '../src/hierarchy/index.js';
import { MISSION, centralBrainContract, centralNode, teamBrainContract, teamNode, agentNode } from './phase3-fixtures.js';

const NOW = '2026-12-07T04:00:00.000Z';

function task(task_id: string, team: string, overrides: Record<string, unknown> = {}) {
  return { task_id, agent_id: `agt_${team}1`, capability_id: `cap_${team}`, action: 'analyze', domain: team, ...overrides };
}

function plan(teams: { team_id: string; tasks: unknown[] }[]): MissionPlan {
  return { mission_id: MISSION, teams } as unknown as MissionPlan;
}

function meta(input: Partial<OptionalTaskMetadata> & Pick<OptionalTaskMetadata, 'task_id' | 'domain' | 'objective'>): OptionalTaskMetadata {
  return { kind: 'investigation', inputs: [], outputs: [], ...input };
}

describe('optional dependency selection', () => {
  it('accepts a declared-input relationship across domains', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'collect pricing sources', outputs: ['pricing dataset'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'model revenue sensitivity', inputs: ['t1'] }),
      ],
    });
    expect(selection.accepted).toHaveLength(1);
    expect(selection.edges).toEqual([{ source_task: 't1', target_task: 't2' }]);
    expect(selection.accepted[0]!.signals[0]).toBe('declared_input');
    applyOptionalEdges(graph, selection);
    expect(validateDependencyGraph(graph).valid).toBe(true);
  });

  it('rejects a cross-domain pair whose only shared feature is the domain differential', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'benchmark latency budgets', outputs: ['latency table'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'draft migration policy', inputs: ['policy notes'] }),
      ],
    });
    expect(selection.edges).toEqual([]);
    expect(selection.rejected[0]!.reason).toBe('low_signal');
    expect(selection.rejected[0]!.signals).toEqual(['cross_domain']);
  });

  it('rejects a same-domain pair without a primary signal', () => {
    const graph = plan([{ team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha')] }]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'benchmark latency budgets', outputs: ['latency table'] }),
        meta({ task_id: 't2', domain: 'alpha', objective: 'draft migration policy', inputs: ['policy notes'] }),
      ],
    });
    expect(selection.edges).toEqual([]);
    expect(selection.rejected[0]!.reason).toBe('same_domain_no_signal');
  });

  it('rejects a candidate that duplicates context the target already receives', () => {
    const graph = plan([
      {
        team_id: 'alpha',
        tasks: [task('a3', 'alpha', { depends_on: ['z4'] })],
      },
      {
        team_id: 'beta',
        tasks: [task('z1', 'beta'), task('z4', 'beta')],
      },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 'z1', domain: 'beta', objective: 'supplier contract clause pricing inventory' }),
        meta({ task_id: 'z4', domain: 'beta', objective: 'supplier contract clause pricing ledger' }),
        meta({ task_id: 'a3', domain: 'alpha', objective: 'supplier contract clause pricing risk review' }),
      ],
    });
    const candidate = selection.rejected.find((entry) => entry.source_task === 'z1' && entry.target_task === 'a3');
    expect(candidate?.reason).toBe('redundant_context');
    expect(candidate?.signals).toContain('cross_domain');
  });

  it('rejects a candidate that would close a cycle and one that already flows transitively', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha'), task('t2', 'alpha', { depends_on: ['t1'] })] },
      { team_id: 'gamma', tasks: [task('t3', 'gamma', { depends_on: ['t2'] })] },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'collect regulatory filings', outputs: ['regulatory docket'] }),
        meta({ task_id: 't2', domain: 'alpha', objective: 'assess regulatory exposure', inputs: ['t1'] }),
        meta({ task_id: 't3', domain: 'gamma', objective: 'score regulatory exposure', inputs: ['regulatory docket'] }),
      ],
    });
    const byPair = new Map(selection.rejected.map((entry) => [`${entry.source_task}->${entry.target_task}`, entry.reason]));
    expect(byPair.get('t3->t1')).toBe('cycle');
    expect(byPair.get('t1->t2')).toBe('already_mandatory');
    expect(selection.edges).toEqual([]);
  });

  it('ignores tasks without metadata and never proposes a self edge', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
    ]);
    const selection = selectOptionalDependencies({ plan: graph, metadata: [meta({ task_id: 't1', domain: 'alpha', objective: 'collect pricing sources' })] });
    expect(selection.examined).toBe(0);
    expect(selection.edges).toEqual([]);

    const selfDeclared = plan([{ team_id: 'alpha', tasks: [task('t1', 'alpha', { optional_depends_on: ['t1'] })] }]);
    const report = validateDependencyGraph(selfDeclared);
    expect(report.valid).toBe(false);
    expect(report.errors.map((issue) => issue.code)).toContain('self_dependency');
  });

  it('bounds context per target and per plan, keeping the strongest candidates', () => {
    const tasks = [task('t0', 'alpha')];
    const metadata: OptionalTaskMetadata[] = [meta({ task_id: 't0', domain: 'alpha', objective: 'assemble the market model', inputs: ['s1', 's2', 's3', 's4'] })];
    for (const id of ['s1', 's2', 's3', 's4']) {
      tasks.push(task(id, 'beta'));
      metadata.push(meta({ task_id: id, domain: 'beta', objective: `produce ${id} evidence pack`, outputs: [`${id} dataset`] }));
    }
    const selection = selectOptionalDependencies({ plan: plan([{ team_id: 'alpha', tasks }, { team_id: 'beta', tasks: [] }]), metadata });
    expect(selection.edges).toHaveLength(2);
    expect(selection.edges.map((edge) => edge.source_task)).toEqual(['s1', 's2']);
    expect(selection.rejection_counts.limit_exceeded).toBe(2);
  });

  it('is idempotent across repeated planning and keeps mandatory edges untouched', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha', { depends_on: ['t3'] }), task('t2', 'alpha')] },
      { team_id: 'beta', tasks: [task('t3', 'beta')] },
    ]);
    const metadata = [
      meta({ task_id: 't1', domain: 'alpha', objective: 'model churn scenarios' }),
      meta({ task_id: 't2', domain: 'alpha', objective: 'review churn model assumptions', inputs: ['t1'] }),
      meta({ task_id: 't3', domain: 'beta', objective: 'collect subscription events', outputs: ['subscription events'] }),
    ];
    const first = selectOptionalDependencies({ plan: graph, metadata });
    applyOptionalEdges(graph, first);
    const afterFirst = JSON.stringify(graph);
    const second = selectOptionalDependencies({ plan: graph, metadata });
    applyOptionalEdges(graph, second);
    expect(second.edges).toEqual([]);
    expect(JSON.stringify(graph)).toBe(afterFirst);
    expect(first.rejection_counts.duplicate_edge ?? 0).toBe(0);
    expect(second.rejection_counts.duplicate_edge ?? 0).toBeGreaterThan(0);
    const t1 = graph.teams[0]!.tasks[0]! as unknown as { depends_on: string[] };
    expect(t1.depends_on).toEqual(['t3']);
    expect(optionalEdgesOf(graph).filter((edge) => edge.kind === 'mandatory')).toHaveLength(1);
  });

  it('produces a plan the shared validator accepts, with every new edge optional', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
      { team_id: 'gamma', tasks: [task('t3', 'gamma', { depends_on: ['t1'] })] },
    ]);
    const metadata = [
      meta({ task_id: 't1', domain: 'alpha', objective: 'collect vendor pricing', outputs: ['vendor pricing table'] }),
      meta({ task_id: 't2', domain: 'beta', objective: 'forecast margin impact', inputs: ['t1'] }),
      meta({ task_id: 't3', domain: 'gamma', objective: 'draft procurement memo' }),
    ];
    const selection = selectOptionalDependencies({ plan: graph, metadata });
    applyOptionalEdges(graph, selection);
    const report = validateDependencyGraph(graph);
    expect(report.valid).toBe(true);
    expect(report.edges.filter((edge) => edge.kind === 'optional').map((edge) => `${edge.from}->${edge.to}`)).toEqual(['t2->t1']);
  });
});

function evidenceFor(taskId: string) {
  return {
    evidence_id: `evd_ind_${taskId}`,
    mission_id: MISSION,
    task_id: taskId,
    attempt_id: `exec_${taskId}_1`,
    producer_brain_id: 'brn_verifier',
    producer_agent_id: null,
    producer_context_id: 'ctx_verifier',
    producer_kind: 'independent' as const,
    evidence_level: 'verified' as const,
    claimed_outcome: 'success' as const,
    observed_outcome: 'success' as const,
    payload: { task: taskId, artifact: `${taskId}.txt`, verified: true },
    produced_at: NOW,
    supersedes: null,
  };
}

function executablePlan(optional: Record<string, string[]>): MissionPlan {
  const withDeps = (id: string, team: string, agent: string) => ({
    task_id: id,
    agent_id: agent,
    capability_id: `cap_${team}`,
    action: 'analyze',
    domain: team,
    ...(optional[id] ? { optional_depends_on: optional[id] } : {}),
  });
  return {
    mission_id: MISSION,
    teams: [
      { team_id: 'brn_team_alpha', tasks: [withDeps('t1', 'analysis', 'agt_alpha1'), withDeps('t2', 'analysis', 'agt_alpha2')] },
      { team_id: 'brn_team_beta', tasks: [withDeps('t3', 'research', 'agt_beta1')] },
    ],
    independent_evidence: ['t1', 't2', 't3'].map(evidenceFor),
    independent_claims: ['t1', 't2', 't3'].map((id) => ({
      task_id: id,
      evidence_ids: [`evd_ind_${id}`],
      evaluator_id: `eval_${id}`,
      evaluator_group: 'verification',
      claimed_outcome: 'success',
      summary: `${id} verified`,
    })),
  } as unknown as MissionPlan;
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

describe('runtime semantics of selector-produced edges', () => {
  it('never blocks a consumer whose optional producer failed', async () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'collect pricing sources', outputs: ['pricing dataset'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'model revenue sensitivity', inputs: ['t1'] }),
      ],
    });
    expect(selection.edges).toHaveLength(1);
    const { runtime } = await runtimeFixture(['t1']);
    const planWithEdges = executablePlan({ t2: ['t1'] });
    const outcome = await runtime.run(planWithEdges);
    const byTask = new Map(outcome.tasks.map((entry) => [entry.task_id, entry]));
    expect(byTask.get('t2')?.status).toBe('succeeded');
    expect(byTask.get('t2')?.failure_reason ?? null).toBeNull();
  });

  it('does not change scheduler readiness semantics for mandatory edges', async () => {
    const { runtime, calls } = await runtimeFixture(['t1']);
    const planWithBoth = executablePlan({ t2: ['t1'] }) as unknown as { teams: { tasks: { task_id: string; depends_on?: string[] }[] }[] };
    planWithBoth.teams[0]!.tasks[1]!.depends_on = ['t1'];
    const outcome = await runtime.run(planWithBoth as unknown as MissionPlan);
    const byTask = new Map(outcome.tasks.map((entry) => [entry.task_id, entry]));
    expect(byTask.get('t2')?.status).toBe('blocked');
    expect(byTask.get('t2')?.failure_reason).toBe('dependency t1 did not succeed');
    expect([...calls].sort()).toEqual(['t1', 't3']);
  });
});

describe('SELECTOR-POLICY-001 artifact relevance', () => {
  const crossDomain = () =>
    plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
    ]);

  const artifactSignal = (selection: ReturnType<typeof selectOptionalDependencies>, index = 0) =>
    selection.accepted[index]?.signals.find((signal) => signal.startsWith('artifact_relevance'));

  it('accepts an explicitly named artifact with no shared content token', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'assemble the vendor ledger', outputs: ['pricing-ledger-v2'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'reconcile the ledger', inputs: ['pricing-ledger-v2'] }),
      ],
    });
    expect(selection.edges).toEqual([{ source_task: 't1', target_task: 't2' }]);
    expect(artifactSignal(selection)).toBe('artifact_relevance(pricing-ledger-v2,ledger,pricing)');
  });

  it('accepts two independent content tokens without an explicit identity', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'benchmark regional latency', outputs: ['latency budget table'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'compare latency budget across regions' }),
      ],
    });
    expect(selection.edges).toEqual([{ source_task: 't1', target_task: 't2' }]);
    expect(artifactSignal(selection)).toBe('artifact_relevance(budget,latency)');
  });

  it('treats a task id in the target inputs as explicit artifact identity on top of declared_input', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'collect pricing sources', outputs: ['pricing dataset'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'model revenue sensitivity', inputs: ['t1'] }),
      ],
    });
    expect(selection.accepted[0]!.signals).toEqual(['declared_input', 'artifact_relevance(t1)', 'cross_domain']);
    expect(selection.accepted[0]!.score).toBe(6);
  });

  it('rejects the single content token that accepted a merely topical producer before the policy', () => {
    // The real Phase 2B pair: "research comparison" vs "incorporates the research comparison".
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'collect the store inventory', outputs: ['research comparison'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'incorporate the research comparison', inputs: [] }),
      ],
    });
    expect(selection.accepted).toHaveLength(0);
    const decision = selection.rejected.find((entry) => entry.source_task === 't1' && entry.target_task === 't2');
    expect(decision?.reason).toBe('low_signal');
    expect(decision?.signals.some((signal) => signal.startsWith('artifact_relevance'))).toBe(false);
  });

  it('rejects two shared tokens that are both generic vocabulary', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'deploy the service', outputs: ['deployment status page'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'the status page lists each service', inputs: [] }),
      ],
    });
    expect(selection.accepted).toHaveLength(0);
    expect(selection.rejected.map((entry) => entry.reason)).toContain('low_signal');
  });

  it('rejects one content token propped up by one generic token', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'record the rollout', outputs: ['deployment status page'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'confirm the deployment status is green', inputs: [] }),
      ],
    });
    expect(selection.accepted).toHaveLength(0);
    expect(selection.rejected.map((entry) => entry.reason)).toContain('low_signal');
  });

  it('counts two morphological variants of one word as one concept, not two', () => {
    const selection = selectOptionalDependencies({
      plan: crossDomain(),
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'assemble the options', outputs: ['strategies', 'strategy'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'choose between strategy and strategies', inputs: [] }),
      ],
    });
    expect(selection.accepted).toHaveLength(0);
    expect(selection.rejected.map((entry) => entry.reason)).toContain('low_signal');
  });

  it('does not raise the per-target cap or lower the point floor', () => {
    const graph = plan([
      { team_id: 'alpha', tasks: [task('t1', 'alpha')] },
      { team_id: 'beta', tasks: [task('t2', 'beta')] },
      { team_id: 'gamma', tasks: [task('t3', 'gamma')] },
      { team_id: 'delta', tasks: [task('t4', 'delta')] },
    ]);
    const selection = selectOptionalDependencies({
      plan: graph,
      metadata: [
        meta({ task_id: 't1', domain: 'alpha', objective: 'audit vendor invoices', outputs: ['latency vector index'] }),
        meta({ task_id: 't2', domain: 'beta', objective: 'review supplier contracts', outputs: ['budget vector stores'] }),
        meta({ task_id: 't3', domain: 'gamma', objective: 'check regional quotas', outputs: ['latency budget ledger'] }),
        meta({ task_id: 't4', domain: 'delta', objective: 'compare latency budget across vector stores', inputs: [] }),
      ],
    });
    expect(selection.accepted).toHaveLength(2);
    expect(selection.rejected.map((entry) => entry.reason)).toContain('limit_exceeded');
  });
});
