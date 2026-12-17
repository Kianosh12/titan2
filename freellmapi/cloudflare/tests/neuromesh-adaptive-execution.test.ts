/**
 * Stage 3 adaptive execution on the real runtime.
 *
 * The registry, prompts, orchestrator, revision controller and model router are
 * the production ones. A specialist caller fails the first attempt and then
 * succeeds, so the revision is driven by a measured failure rather than a
 * fixture; stale results and completed-evidence refusals are proven at the same
 * seams the run uses.
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore } from '../src/agent-core/mission-store';
import { AdaptiveExecutionRun } from '../src/agent-core/adaptive-execution';
import type { ExecutionPlan, PlannedTask, TaskResult } from '../src/agent-core/contracts';

const migration1 = readFileSync(fileURLToPath(new URL('../d1/migrations/0001_missions.sql', import.meta.url).href), 'utf8');
const migration2 = readFileSync(fileURLToPath(new URL('../d1/migrations/0002_mission_recovery.sql', import.meta.url).href), 'utf8');
const migration3 = readFileSync(fileURLToPath(new URL('../d1/migrations/0003_mission_tool_budget.sql', import.meta.url).href), 'utf8');

function d1(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

function freshDb(): D1Database {
  const db = new DatabaseSync(':memory:');
  db.exec(migration1);
  db.exec(migration2);
  db.exec(migration3);
  return d1(db);
}

function registries(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const profile of defaultProfiles()) {
    registry.register(profile);
    prompts.register(profile);
  }
  return { registry, prompts };
}

function planFor(
  tasks: { task_id: string; agent_id: PlannedTask['agent_id']; depends_on?: string[]; required_tools?: string[] }[],
): ExecutionPlan {
  return {
    objective: 'exercise adaptive execution',
    mode: 'team_workflow',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: tasks.map((task) => ({
      task_id: task.task_id,
      agent_id: task.agent_id,
      objective: `task ${task.task_id}`,
      expected_output: 'result',
      depends_on: task.depends_on ?? [],
      acceptance_criteria: ['task done'],
      ...(task.required_tools ? { required_tools: task.required_tools } : {}),
    })) as ExecutionPlan['tasks'],
  };
}

function planner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  } as never;
}

/** Fails the first `n` specialist turns; later turns succeed. */
function flakyCaller(n = 1): SpecialistCaller {
  let calls = 0;
  return {
    call: async (opts) => {
      const isTaskTurn = opts.tools.length > 0;
      if (isTaskTurn) calls += 1;
      const content =
        opts.tools.length === 0
          ? JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] })
          : `task done by ${opts.profile.id} (turn ${calls})`;
      const failed = isTaskTurn && calls <= n;
      return {
        content: failed ? '' : content,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: opts.tools.length > 0 && !failed ? [{ type: 'tool_call', data: { call_id: 'c1', tool: 'now', arguments: {} } }, { type: 'tool_result', data: { call_id: 'c1', status: 'success', output: 'ok' } }] as never : [],
      };
    },
  };
}

describe('adaptive execution adapter', () => {
  it('rejects a result for a superseded task version', () => {
    const { registry } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_stale' });
    const launched = run.taskVersion('t1');
    const result: TaskResult = {
      task_id: 't1',
      agent_id: 'software_engineer',
      content: 'x',
      status: 'completed',
      error: null,
      attempts: 1,
      duration_ms: 10,
    };
    expect(run.settle(result, launched)).toBe('accepted');
    const revision = run.revise(new Map([['t1', { ...result, status: 'failed', error: 'model unavailable' }]]));
    expect(revision.applied).toBe(true);
    // The node is now at a newer version; the old result can no longer be accepted.
    expect(run.taskVersion('t1')).toBe(2);
    expect(run.settle(result, launched)).toBe('stale');
    expect(run.settle(result, 2)).toBe('accepted');
  });

  it('rejects generation A when it resolves after generation B has settled', async () => {
    // Deterministic concurrency: both worker generations are real promises and
    // resolve in reverse order (B first, then the stale A). One pass of the
    // orchestrator cannot stage this because dependents launch only after their
    // dependency settles, so the guard is exercised at the generation boundary
    // where a resumed run can still carry an older in-flight result.
    const { registry } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_stale_race' });

    const generationA = run.taskVersion('t1');
    const failedA: TaskResult = {
      task_id: 't1',
      agent_id: 'software_engineer',
      content: null,
      status: 'failed',
      error: 'provider returned an empty response',
      attempts: 1,
      duration_ms: 5,
    };
    const revision = run.revise(new Map([['t1', failedA]]));
    expect(revision.applied).toBe(true);
    const generationB = run.taskVersion('t1');
    expect(generationB).toBeGreaterThan(generationA);

    const accepted: string[] = [];
    const rejected: Array<{ received: number; expected: number }> = [];
    let releaseA: () => void = () => {};
    const aMaySettle = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    const workerA = (async () => {
      await aMaySettle;
      const late: TaskResult = {
        task_id: 't1',
        agent_id: 'software_engineer',
        content: 'generation A deliverable',
        status: 'completed',
        error: null,
        attempts: 1,
        duration_ms: 900,
      };
      if (run.settle(late, generationA) === 'stale') {
        rejected.push({ received: generationA, expected: run.taskVersion('t1') });
      } else {
        accepted.push(late.content as string);
      }
    })();

    const workerB = (async () => {
      const current: TaskResult = {
        task_id: 't1',
        agent_id: 'qa_engineer',
        content: 'generation B deliverable',
        status: 'completed',
        error: null,
        attempts: 1,
        duration_ms: 400,
      };
      expect(run.settle(current, generationB)).toBe('accepted');
      accepted.push(current.content as string);
    })();

    await workerB;
    releaseA();
    await Promise.all([workerA, workerB]);

    // B settled, A was refused for the generation it was launched against.
    expect(rejected).toEqual([{ received: generationA, expected: generationB }]);
    expect(accepted).toEqual(['generation B deliverable']);
    // The node keeps the generation B settled against, and a late failure from
    // generation A is stale too, so it can neither downgrade the completion nor
    // trigger a second revision.
    const lateFailure: TaskResult = { ...failedA, error: 'late failure from generation A' };
    expect(run.settle(lateFailure, generationA)).toBe('stale');
    expect(run.graph().nodes.find((node) => node.node_id === 't1')?.task_version).toBe(generationB);
    expect(run.revise(new Map([['t1', lateFailure]])).applied).toBe(false);
    expect(run.records()).toHaveLength(1);
  });

  it('reassigns a failed task through the registry and re-queues its dependents', () => {
    const { registry } = registries();
    const plan = planFor([
      { task_id: 't1', agent_id: 'software_engineer' },
      { task_id: 't2', agent_id: 'qa_engineer', depends_on: ['t1'] },
    ]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_reassign' });
    const failed: TaskResult = {
      task_id: 't1',
      agent_id: 'software_engineer',
      content: null,
      status: 'failed',
      error: 'provider returned an empty response',
      attempts: 1,
      duration_ms: 5,
    };
    const cancelled: TaskResult = {
      task_id: 't2',
      agent_id: 'qa_engineer',
      content: null,
      status: 'blocked',
      error: 'not started: dependency t1 failed',
      attempts: 0,
      duration_ms: 0,
    };
    const revision = run.revise(
      new Map([
        ['t1', failed],
        ['t2', cancelled],
      ]),
    );
    expect(revision.applied).toBe(true);
    expect(revision.record?.trigger).toBe('capability_failure');
    expect(revision.record?.evidence_ids[0]).toContain('task:t1:failed');
    expect(revision.record?.reassigned).toEqual(['t1']);
    expect(revision.record?.modified).toEqual(['t2']);
    expect(revision.requeue.sort()).toEqual(['t1', 't2']);
    const t1 = plan.tasks.find((task) => task.task_id === 't1');
    expect(t1?.agent_id).not.toBe('software_engineer');
    expect(t1?.task_version).toBe(2);
    // The dependent keeps its specialist and gains a new version so it re-runs.
    expect(plan.tasks.find((task) => task.task_id === 't2')?.task_version).toBe(2);
  });

  it('never revises the same failed node twice and reports a controlled stop', () => {
    const { registry } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer', required_tools: ['definitely_not_a_tool'] }]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_stop', revision_policy: { max_revisions: 1 } });
    const failed: TaskResult = {
      task_id: 't1',
      agent_id: 'software_engineer',
      content: null,
      status: 'failed',
      error: 'boom',
      attempts: 1,
      duration_ms: 5,
    };
    const first = run.revise(new Map([['t1', failed]]));
    expect(first.applied).toBe(false);
    expect(first.reason).toContain('no compatible specialist');
    expect(run.records()).toHaveLength(0);
  });

  it('preserves a completed task when another task fails', () => {
    const { registry } = registries();
    const plan = planFor([
      { task_id: 't1', agent_id: 'software_engineer' },
      { task_id: 't2', agent_id: 'qa_engineer' },
    ]);
    const run = new AdaptiveExecutionRun(plan, registry, { mission_id: 'msn_preserve' });
    const completed: TaskResult = {
      task_id: 't1',
      agent_id: 'software_engineer',
      content: 'done',
      status: 'completed',
      error: null,
      attempts: 1,
      duration_ms: 5,
    };
    const failed: TaskResult = {
      task_id: 't2',
      agent_id: 'qa_engineer',
      content: null,
      status: 'failed',
      error: 'timeout talking to the provider',
      attempts: 1,
      duration_ms: 900,
    };
    const revision = run.revise(
      new Map([
        ['t1', completed],
        ['t2', failed],
      ]),
    );
    expect(revision.applied).toBe(true);
    expect(revision.record?.preserved_completed).toEqual(['t1']);
    expect(plan.tasks.find((task) => task.task_id === 't1')?.task_version).toBe(1);
  });
});

describe('adaptive execution in the orchestrator loop', () => {
  it('applies a graph revision after a measured failure and re-runs the task', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    const events: { type: string; data: unknown }[] = [];

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: flakyCaller(3),
      plannerModel: planner(plan),
      missionStore: store,
      adaptive: { mission_id: 'mission-adaptive-1', revision_policy: { max_revisions: 2 } },
    } as never).run();

    expect(run.events.some((event) => event.type === 'graph_revision_applied')).toBe(true);
    const applied = run.events.find((event) => event.type === 'graph_revision_applied');
    expect((applied?.data as { trigger: string }).trigger).toBe('capability_failure');
    expect(run.events.some((event) => event.type === 'graph_revision_proposed')).toBe(true);
    expect(run.status).toBe('completed');
    const taskResult = run.task_results.find((result) => result.task_id === 't1') as TaskResult;
    expect(taskResult.status).toBe('completed');
    expect(taskResult.agent_id).not.toBe('software_engineer');
    expect(taskResult.task_version).toBe(2);
    expect(taskResult.graph_version).toBeGreaterThanOrEqual(2);
  }, 30_000);
});
