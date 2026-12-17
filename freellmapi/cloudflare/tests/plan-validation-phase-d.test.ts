/**
 * Phase D — Specification-backed plan acceptance and ExecutionPolicy
 * enforcement, exercised through the real TeamOrchestrator path (planning →
 * gate → task graph → review → synthesis). A rejected plan must leave no
 * specialist call behind.
 */
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { validatePlanAgainstSpecification } from '../src/agent-core/plan-validation';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan, PlannedTask, RunBudget, TaskResult } from '../src/agent-core/contracts';
import type { MissionEngine } from '../src/agent-core/mission-engine';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';

const BRIEF: MissionBrief = {
  mission_id: 'mission-d',
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  goal: 'Ship the limiter with tests',
  expected_outcomes: ['Limiter tested'],
  constraints: ['No new dependencies'],
  non_goals: [],
  assumptions: [],
  open_questions: [],
  success_signals: [],
};

const REQUIREMENTS: Specification['requirements'] = [
  {
    id: 'REQ-a',
    statement: 'Reject over-limit requests',
    priority: 'must',
    goal_ref: 'goal',
    depends_on: [],
    constraints: [],
    source_refs: [],
    acceptance_criteria: [{ id: 'REQ-a.AC-1', text: '429 after the limit', verification: 'test' }],
  },
  {
    id: 'REQ-b',
    statement: 'Cover the limiter with tests',
    priority: 'should',
    goal_ref: 'outcome:1',
    depends_on: ['REQ-a'],
    constraints: [],
    source_refs: [],
    acceptance_criteria: [{ id: 'REQ-b.AC-1', text: 'suite observes the 429', verification: 'test' }],
  },
];

const SPECIFICATION: Specification = {
  mission_id: 'mission-d',
  version: 1,
  requirements: REQUIREMENTS,
  created_at: '2026-11-28T00:00:00.000Z',
};

/** A prepared Phase C handoff with no model work: this file tests Phase D. */
function specEngine(spec: Specification = SPECIFICATION): MissionEngine {
  return {
    prepare: async () => ({
      mission_id: spec.mission_id,
      brief: BRIEF,
      specification: spec,
      warnings: [],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
      generations: {
        brief: { attempts: 1, raw: '' } as never,
        specification: { attempts: 1, raw: '' } as never,
      },
    }),
  } as unknown as MissionEngine;
}

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function plannerFor(reply: unknown) {
  return {
    complete: async () => ({
      content: typeof reply === 'string' ? reply : JSON.stringify(reply),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'planner-test',
      platform: 'test',
    }),
  };
}

function task(overrides: Partial<PlannedTask> & Pick<PlannedTask, 'task_id'>): PlannedTask {
  return {
    agent_id: 'documentation_engineer',
    objective: `do ${overrides.task_id}`,
    expected_output: 'a written deliverable',
    depends_on: [],
    acceptance_criteria: ['done'],
    ...overrides,
  } as PlannedTask;
}

function plan(tasks: PlannedTask[], mode: ExecutionPlan['mode'] = 'single_agent'): ExecutionPlan {
  return { objective: 'ship the limiter', mode, direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

/** A plan that satisfies the default specification. */
function coveringPlan(): ExecutionPlan {
  return plan([
    task({
      task_id: 't1',
      agent_id: 'documentation_engineer',
      requirement_ids: ['REQ-a'],
      acceptance_criterion_refs: ['REQ-a.AC-1'],
    }),
    task({
      task_id: 't2',
      agent_id: 'data_analyst',
      depends_on: ['t1'],
      requirement_ids: ['REQ-b'],
      acceptance_criterion_refs: ['REQ-b.AC-1'],
    }),
  ]);
}

interface ScriptedCaller extends SpecialistCaller {
  calls: { profile: string; user: string }[];
}

function caller(script?: (profile: string, call: number) => string, usage = { prompt_tokens: 20, completion_tokens: 10 }): ScriptedCaller {
  const counts = new Map<string, number>();
  const calls: { profile: string; user: string }[] = [];
  return {
    calls,
    call: async (opts) => {
      const n = (counts.get(opts.profile.id) ?? 0) + 1;
      counts.set(opts.profile.id, n);
      calls.push({ profile: opts.profile.id, user: opts.user });
      const content = opts.profile.id === 'qa_engineer'
        ? JSON.stringify({ verdict: 'approved', reasons: ['criteria met'], corrections: [] })
        : script ? script(opts.profile.id, n) : `${opts.profile.id} deliverable`;
      return { content, usage, model_id: 'm', platform: 'p', tool_events: [] };
    },
  };
}

async function run(opts: {
  plan?: unknown;
  spec?: boolean | Specification;
  caller?: SpecialistCaller;
  allowSensitive?: boolean;
  budget?: Partial<RunBudget>;
}) {
  const { registry, prompts } = setup();
  const orchestrator = new TeamOrchestrator(registry, prompts, {
    db: {} as never,
    env: {} as never,
    request: 'ship the limiter with tests',
    requestedModel: null,
    specialistCaller: opts.caller ?? caller(),
    plannerModel: plannerFor(opts.plan ?? coveringPlan()),
    budget: opts.budget,
    allowSensitive: opts.allowSensitive,
    ...(opts.spec === false ? {} : { missionEngine: specEngine(typeof opts.spec === 'object' ? opts.spec : SPECIFICATION) }),
  } as never);
  return orchestrator.run();
}

function failedBeforeAnyRun(result: { status: string; task_results: TaskResult[]; events: { type: string }[] }) {
  expect(result.status).toBe('failed');
  expect(result.task_results).toHaveLength(0);
  expect(result.events.some((e) => e.type === 'plan_validation_failed')).toBe(true);
  expect(result.events.some((e) => e.type === 'agent_started')).toBe(false);
}

describe('Phase D — specification-backed plan rejection', () => {
  it('rejects a task with no expected_output before any specialist runs', async () => {
    const c = caller();
    const bad = coveringPlan();
    delete (bad.tasks[0] as Partial<PlannedTask>).expected_output;
    const res = await run({ plan: bad, caller: c });
    failedBeforeAnyRun(res);
    expect(c.calls).toHaveLength(0);
    expect(res.plan_validation?.issues.some((i) => i.code === 'missing_expected_output')).toBe(true);
  });

  it('rejects a dependency cycle at acceptance, not at execution', async () => {
    const c = caller();
    const cyclic = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'], depends_on: ['t2'] }),
      task({ task_id: 't2', requirement_ids: ['REQ-b'], acceptance_criterion_refs: ['REQ-b.AC-1'], depends_on: ['t1'] }),
    ]);
    const res = await run({ plan: cyclic, caller: c });
    failedBeforeAnyRun(res);
    expect(c.calls).toHaveLength(0);
    expect(res.plan_validation?.cycles.length).toBeGreaterThan(0);
    expect(res.plan_validation?.issues.some((i) => i.code === 'dependency_cycle')).toBe(true);
  });

  it('rejects a plan that requires a tool missing from the Tool Registry', async () => {
    const qa = coveringPlan();
    (qa.tasks[0] as PlannedTask).required_tools = ['does_not_exist'];
    const res = await run({ plan: qa });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.missing_tools).toEqual([{ task_id: 't1', tool_id: 'does_not_exist' }]);
  });

  it('rejects an acceptance criterion the specification never defined', async () => {
    const bad = coveringPlan();
    (bad.tasks[0] as PlannedTask).acceptance_criterion_refs = ['REQ-a.AC-9' as never];
    const res = await run({ plan: bad });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.unknown_criteria).toEqual([{ task_id: 't1', criterion_id: 'REQ-a.AC-9' }]);
  });

  it('rejects a requirement no task claims', async () => {
    const bad = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
    ]);
    const res = await run({ plan: bad });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.uncovered_requirements).toEqual(['REQ-b']);
  });

  it('rejects an acceptance criterion no task claims', async () => {
    const bad = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
      task({ task_id: 't2', requirement_ids: ['REQ-b'], acceptance_criterion_refs: [] }),
    ]);
    const res = await run({ plan: bad });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.uncovered_criteria).toEqual(['REQ-b.AC-1']);
  });

  it('rejects a specialist that is not authorised for the tools the task needs', async () => {
    // qa_engineer is registered and enabled but may not use kv_put.
    const bad = coveringPlan();
    (bad.tasks[1] as PlannedTask).agent_id = 'qa_engineer';
    (bad.tasks[1] as PlannedTask).required_tools = ['kv_put'];
    const res = await run({ plan: bad });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.incompatible_specialists).toEqual([
      { task_id: 't2', agent_id: 'qa_engineer', missing_tools: ['kv_put'] },
    ]);
  });

  it('rejects a task order that runs a requirement before its prerequisite', async () => {
    const bad = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-b'], acceptance_criterion_refs: ['REQ-b.AC-1'] }),
      task({ task_id: 't2', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
    ]);
    const res = await run({ plan: bad });
    failedBeforeAnyRun(res);
    expect(res.plan_validation?.invalid_dependencies.some((d) => d.includes("'REQ-b'") && d.includes("'REQ-a'"))).toBe(true);
  });

  it('never falls back to a single agent when a specification-backed plan is invalid', async () => {
    const c = caller();
    const res = await run({ plan: '{not a plan', caller: c });
    failedBeforeAnyRun(res);
    expect(c.calls).toHaveLength(0);
    expect(res.plan.tasks).toHaveLength(0);
    expect(res.error).toContain('plan rejected');
  });

  it('validates the plan before the first task starts (event order)', async () => {
    const res = await run({ plan: coveringPlan() });
    expect(res.status).toBe('completed');
    const types = res.events.map((e) => e.type);
    const validated = types.indexOf('plan_validated');
    const firstTask = types.indexOf('agent_started');
    expect(validated).toBeGreaterThan(-1);
    expect(firstTask).toBeGreaterThan(validated);
    expect(res.plan_validation?.valid).toBe(true);
  });

  it('keeps the validator itself pure and structured (unit level)', () => {
    const report = validatePlanAgainstSpecification(plan([task({ task_id: 't1' })]), SPECIFICATION);
    expect(report.valid).toBe(false);
    expect(report.uncovered_requirements).toEqual(['REQ-a', 'REQ-b']);
    expect(report.uncovered_criteria).toEqual(['REQ-a.AC-1', 'REQ-b.AC-1']);
  });
});

describe('Phase D — execution policy is enforced, not stored', () => {
  it('treats timeout_ms as metadata and never stops the task on that clock', async () => {
    const slow: SpecialistCaller = {
      call: async (opts) => {
        await new Promise((r) => setTimeout(r, 400));
        return {
          content: opts.profile.id === 'qa_engineer'
            ? JSON.stringify({ verdict: 'approved', reasons: [], corrections: [] })
            : 'late',
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };
    const timed = coveringPlan();
    (timed.tasks[0] as PlannedTask).policy = { timeout_ms: 60 };
    const started = Date.now();
    const res = await run({ plan: timed, caller: slow });
    const elapsed = Date.now() - started;
    // The task ran for far longer than its plan timeout_ms and still completed:
    // the value is kept for the record and for the audit, never enforced.
    expect(res.task_results[0]!.status).toBe('completed');
    expect(res.task_results[0]!.policy?.timeout_ms).toBe(60);
    expect(elapsed).toBeGreaterThanOrEqual(400);
  });

  it('narrows retries to the task policy and never exceeds the run budget', async () => {
    const c = caller(() => {
      throw new Error('provider down');
    });
    const strict = coveringPlan();
    (strict.tasks[0] as PlannedTask).policy = { max_retries: 0 };
    const res = await run({ plan: strict, caller: c, budget: { max_retries_per_task: 3 } });
    const t1 = res.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('failed');
    // 1 attempt on the assigned specialist + at most one reassignment.
    expect(t1.policy?.max_attempts).toBe(2);
    expect(c.calls.filter((x) => x.profile === 'documentation_engineer')).toHaveLength(1);
  });

  it('enforces cost_budget_tokens when provider usage is real', async () => {
    const over = coveringPlan();
    (over.tasks[0] as PlannedTask).policy = { cost_budget_tokens: 10 };
    const res = await run({ plan: over, caller: caller(undefined, { prompt_tokens: 100, completion_tokens: 50 }) });
    const t1 = res.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('failed');
    expect(t1.error ?? '').toContain('cost_budget_exceeded');
    expect(t1.policy?.cost_measured).toBe(true);
  });

  it('reports an unmeasured token limit honestly instead of claiming enforcement', async () => {
    const budgeted = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
      task({
        task_id: 't2',
        agent_id: 'data_analyst',
        depends_on: ['t1'],
        requirement_ids: ['REQ-b'],
        acceptance_criterion_refs: ['REQ-b.AC-1'],
      }),
    ]);
    (budgeted.tasks[0] as PlannedTask).policy = { cost_budget_tokens: 10 };
    const res = await run({ plan: budgeted, caller: caller(undefined, { prompt_tokens: 0, completion_tokens: 0 }) });
    const t1 = res.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('completed');
    expect(t1.policy).toMatchObject({ cost_budget_tokens: 10, cost_measured: false });
  });

  it('blocks a requires_approval task instead of bypassing the approval gate', async () => {
    const c = caller();
    const gated = coveringPlan();
    (gated.tasks[0] as PlannedTask).policy = { requires_approval: true };
    const blocked = await run({ plan: gated, caller: c, allowSensitive: false });
    expect(blocked.status).toBe('blocked');
    expect(blocked.task_results[0]!.status).toBe('blocked');
    expect(blocked.task_results[0]!.execution_status).toBe('not_executed_approval_required');
    expect(c.calls.filter((x) => x.profile === 'documentation_engineer')).toHaveLength(0);
    // The same plan runs once the real grant exists; the policy granted nothing itself.
    const allowed = await run({ plan: gated, caller: caller(), allowSensitive: true });
    expect(allowed.status).toBe('completed');
  });
});

describe('Phase D — behaviour that must survive', () => {
  it('still executes independent tasks in parallel', async () => {
    let active = 0;
    let maxActive = 0;
    const c: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id !== 'qa_engineer') {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 40));
          active -= 1;
        }
        return {
          content: opts.profile.id === 'qa_engineer'
            ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
            : 'done',
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };
    const parallel = plan([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
      task({ task_id: 't2', requirement_ids: ['REQ-b'], acceptance_criterion_refs: ['REQ-b.AC-1'] }),
    ]);
    // Two independent requirements: neither task waits for the other.
    const parallelSpec: Specification = {
      ...SPECIFICATION,
      requirements: REQUIREMENTS.map((r) => ({ ...r, depends_on: [] })),
    };
    const res = await run({ plan: parallel, caller: c, spec: parallelSpec });
    expect(res.status).toBe('completed');
    expect(maxActive).toBe(2);
    expect(res.plan_validation?.parallel_ready).toEqual(['t1', 't2']);
  }, 15000);

  it('keeps the legacy planning path when there is no specification', async () => {
    const c = caller();
    const brokenPlanner = {
      complete: async () => {
        throw new Error('planner model unavailable');
      },
    };
    const { registry, prompts } = setup();
    const res = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'write a short summary of the release',
      requestedModel: null,
      specialistCaller: c,
      plannerModel: brokenPlanner,
    } as never).run();
    expect(res.status).toBe('completed');
    expect(res.plan.tasks).toHaveLength(1);
    expect(res.plan_validation).toBeNull();
  });
});
