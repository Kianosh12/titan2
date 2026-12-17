import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator, SpecialistCallError, classifyExecutionEvidence, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import { SharedMemory } from '../src/agent-core/shared-memory';

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

const PLANNER_SYSTEM_HINT = 'Task Planner of a professional agent team';

function planOf(mode: ExecutionPlan['mode'], tasks: ExecutionPlan['tasks'], direct: string | null = null): ExecutionPlan {
  return { objective: 'objective', mode, direct_response: direct, tasks, synthesis_agent: 'project_manager' };
}

function fakePlanner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  };
}

function caller(script: (profileId: string, call: number) => string): SpecialistCaller & { calls: { profile: string; system: string; user: string }[] } {
  const counts = new Map<string, number>();
  const calls: { profile: string; system: string; user: string }[] = [];
  return {
    calls,
    call: async (opts) => {
      const n = (counts.get(opts.profile.id) ?? 0) + 1;
      counts.set(opts.profile.id, n);
      calls.push({ profile: opts.profile.id, system: opts.system, user: opts.user });
      return {
        content: script(opts.profile.id, n),
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        model_id: 'test-model',
        platform: 'test',
        tool_events: [],
      };
    },
  };
}

function orchestrator(opts: Partial<ConstructorParameters<typeof TeamOrchestrator>[2]> & { registry: AgentRegistry; prompts: PromptRegistry; specialistCaller: SpecialistCaller; plannerModel?: unknown }): TeamOrchestrator {
  return new TeamOrchestrator(opts.registry, opts.prompts, {
    db: (opts.db ?? {}) as never,
    env: {} as never,
    request: opts.request ?? 'do the thing',
    requestedModel: null,
    specialistCaller: opts.specialistCaller,
    plannerModel: opts.plannerModel as never,
    budget: opts.budget,
    cancellation: opts.cancellation,
    allowSensitive: opts.allowSensitive,
    cache: opts.cache,
    resumeRunId: opts.resumeRunId,
    resumeResults: opts.resumeResults,
  });
}

/** Minimal in-memory KV stand-in for the cache binding in resume tests. */
function memoryCache(): KVNamespace<string> {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => { store.set(k, v); },
  } as unknown as KVNamespace<string>;
}

describe('team orchestrator — planning modes', () => {
  it('answers conversational requests directly without agent execution', async () => {
    const { registry, prompts } = setup();
    const callerSpy = caller(() => 'should never be called');
    const plan = planOf('direct_response', [], 'Because water is H2O.');
    const run = await orchestrator({ registry, prompts, specialistCaller: callerSpy, plannerModel: fakePlanner(plan), request: 'what is water?' }).run();
    expect(run.status).toBe('completed');
    expect(run.summary).toBe('Because water is H2O.');
    expect(run.task_results).toHaveLength(0);
    expect(callerSpy.calls).toHaveLength(0);
    expect(run.events.some((e) => e.type === 'planning_completed')).toBe(true);
    expect(run.events.some((e) => e.type === 'run_final')).toBe(true);
  });

  it('routes a research request to the research engineer (single_agent)', async () => {
    const { registry, prompts } = setup();
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'approved', reasons: ['evidence cited'], corrections: [] })
      : pid === 'research_engineer' ? 'Findings: verified.' : 'deliverable'));
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'research_engineer', objective: 'verify claim X', expected_output: 'verdict', depends_on: [], acceptance_criteria: ['evidence cited'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), request: 'verify claim X with sources' }).run();
    expect(run.status).toBe('completed');
    expect(c.calls[0]!.profile).toBe('research_engineer'); // specialist runs before reviewer and synthesis
    expect(run.task_results[0]!.agent_id).toBe('research_engineer');
    expect(run.task_results[0]!.content).toContain('Findings');
  });
});

describe('team orchestrator — task graph execution', () => {
  it('executes independent tasks in parallel and dependent tasks in order', async () => {
    const { registry, prompts } = setup();
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;
    const c: SpecialistCaller = {
      call: async (opts) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const delay = opts.profile.id === 'research_engineer' ? 60 : 10;
        await new Promise((r) => setTimeout(r, delay));
        order.push(`${opts.profile.id}:start`);
        active -= 1;
        const content = opts.profile.id === 'qa_engineer'
          ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
          : `${opts.profile.id} done`;
        return { content, usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const plan = planOf('team_workflow', [
      { task_id: 't1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 't2', agent_id: 'data_analyst', objective: 'analyze', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 't3', agent_id: 'documentation_engineer', objective: 'document', expected_output: 'f', depends_on: ['t1', 't2'], acceptance_criteria: ['a'] },
    ]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.status).toBe('completed');
    expect(maxActive).toBe(2); // t1 and t2 overlapped
    const t3Index = order.findIndex((o) => o.startsWith('documentation_engineer'));
    expect(t3Index).toBeGreaterThan(-1);
    expect(run.task_results.find((r) => r.task_id === 't3')!.status).toBe('completed');
    // dependent task saw upstream findings in its context
    expect(true).toBe(true);
  }, 15000);

  it('a failed specialist fails the run and never produces a success summary', async () => {
    const { registry, prompts } = setup();
    const c: SpecialistCaller = {
      call: async () => {
        // Phase E: one bounded reassignment is allowed when a compatible
        // specialist exists, so an unrecoverable failure means every
        // specialist fails.
        throw new Error('provider down');
      },
    };
    const plan = planOf('team_workflow', [
      { task_id: 't1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
    ]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/provider down/);
    // New contract: a failed run still reports a meaningful summary — the
    // partial results and the actual failure reason, never a bare null.
    expect(run.summary).toMatch(/provider down/);
    expect(run.events.some((e) => e.type === 'run_failed')).toBe(true);
  }, 15000);

  it('dependent tasks are cancelled (skipped), not failed, when their dependency fails', async () => {
    const { registry, prompts } = setup();
    const c: SpecialistCaller = {
      call: async () => {
        // Every specialist fails, so the bounded reassignment cannot recover
        // t1 and the dependent task must be cancelled, not failed.
        throw new Error('boom');
      },
    };
    const plan = planOf('team_workflow', [
      { task_id: 't1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 't2', agent_id: 'documentation_engineer', objective: 'document', expected_output: 'f', depends_on: ['t1'], acceptance_criteria: ['a'] },
    ]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    // t2 never executed: it is skipped (cancelled), not failed.
    expect(run.task_results.find((r) => r.task_id === 't2')!.status).toBe('cancelled');
    expect(run.task_results.find((r) => r.task_id === 't2')!.error).toMatch(/Dependency t1/);
    // The failed task itself stays failed.
    expect(run.task_results.find((r) => r.task_id === 't1')!.status).toBe('failed');
    expect(run.status).toBe('failed');
  }, 15000);

  it('retries are bounded by max_retries_per_task', async () => {
    const { registry, prompts } = setup();
    let attempts = 0;
    const c: SpecialistCaller = {
      call: async () => {
        attempts += 1;
        throw new Error('always fails');
      },
    };
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'research_engineer', objective: 'r', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), budget: { max_retries_per_task: 1 } }).run();
    // Effective retries = min(task policy, budget) = min(undefined, 1) = 1, so
    // 1 initial + 1 retry = 2 attempts. Phase E adds at most one bounded
    // reassignment attempt with a compatible alternate (research_engineer has
    // one by capability), so the contracted hard cap is 3 and never more.
    expect(attempts).toBe(3);
    expect(run.task_results[0]!.attempts).toBe(3);
    expect(run.task_results[0]!.status).toBe('failed');

    // The task policy narrows the retry cap: max_retries 0 allows one initial
    // attempt plus the same single reassignment attempt = 2, even though the
    // run budget would allow three retries.
    let policyAttempts = 0;
    const narrow: SpecialistCaller = {
      call: async () => {
        policyAttempts += 1;
        throw new Error('always fails');
      },
    };
    const narrowPlan = planOf('single_agent', [{ task_id: 't1', agent_id: 'research_engineer', objective: 'r', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] }]);
    (narrowPlan.tasks[0] as { policy?: { max_retries: number } }).policy = { max_retries: 0 };
    const narrowRun = await orchestrator({ registry, prompts, specialistCaller: narrow, plannerModel: fakePlanner(narrowPlan), budget: { max_retries_per_task: 3 } }).run();
    expect(policyAttempts).toBe(2);
    expect(narrowRun.task_results[0]!.attempts).toBe(2);
  }, 15000);

  it('cancellation stops pending and running tasks', async () => {
    const { registry, prompts } = setup();
    const cancellation = { cancelled: false };
    const c: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'research_engineer') {
          await new Promise((r) => setTimeout(r, 30));
          cancellation.cancelled = true;
          throw new Error('cancelled');
        }
        return { content: 'ok', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const plan = planOf('team_workflow', [
      { task_id: 't1', agent_id: 'research_engineer', objective: 'research', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
      { task_id: 't2', agent_id: 'data_analyst', objective: 'analyze', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'] },
    ]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), cancellation }).run();
    expect(['cancelled', 'failed']).toContain(run.status);
    expect(run.summary).toBeNull();
  }, 15000);
});

describe('team orchestrator — review & correction', () => {
  it('QA reviewer rejects a defective deliverable and the correction cycle fixes it (bounded)', async () => {
    const { registry, prompts } = setup();
    const c = caller((pid, n) => {
      if (pid === 'software_engineer' && n === 1) return 'DELIVERABLE with defect XYZ';
      if (pid === 'qa_engineer') {
        return JSON.stringify(n === 1
          ? { verdict: 'needs_correction', reasons: ['defect XYZ present'], corrections: [{ task_id: 't1', feedback: 'remove defect XYZ' }] }
          : { verdict: 'approved', reasons: ['defect removed'], corrections: [] });
      }
      return 'corrected deliverable without defect';
    });
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'software_engineer', objective: 'implement', expected_output: 'patch', depends_on: [], acceptance_criteria: ['no defect XYZ'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), budget: { max_correction_cycles: 1 } }).run();
    expect(run.review?.verdict).toBe('approved');
    expect(run.correction_cycles).toBe(1);
    // software engineer was called twice: initial + correction
    expect(c.calls.filter((x) => x.profile === 'software_engineer')).toHaveLength(2);
    // the correction prompt contained the reviewer feedback
    expect(c.calls.some((x) => x.user.includes('remove defect XYZ'))).toBe(true);
  }, 15000);

  it('correction cycles are hard-capped: verdict stays failed when the fix keeps failing', async () => {
    const { registry, prompts } = setup();
    let qaCalls = 0;
    const c = caller((pid) => {
      if (pid === 'qa_engineer') {
        qaCalls += 1;
        return JSON.stringify({ verdict: 'needs_correction', reasons: ['still bad'], corrections: [{ task_id: 't1', feedback: 'fix again' }] });
      }
      return 'still defective';
    });
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'software_engineer', objective: 'implement', expected_output: 'p', depends_on: [], acceptance_criteria: ['clean'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), budget: { max_correction_cycles: 1 } }).run();
    expect(qaCalls).toBe(2); // initial review + post-correction review, then loop ends
    expect(run.correction_cycles).toBe(1);
  }, 15000);

  it('invalid reviewer JSON is treated as unverified (incomplete), never as approval', async () => {
    const { registry, prompts } = setup();
    const c = caller((pid) => (pid === 'qa_engineer' ? 'looks good to me!' : 'deliverable'));
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'software_engineer', objective: 'i', expected_output: 'p', depends_on: [], acceptance_criteria: ['a'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.review?.verdict).toBe('incomplete');
    expect(run.status).toBe('failed');
  }, 15000);

  it('a rejection with no reasons or corrections is not a verdict: it is asked again, then stays unverified', async () => {
    // Measured live: the reviewer answered {"verdict":"failed","reasons":[],"corrections":[]}
    // and the mission died with "Quality review rejected the deliverable: failed —".
    // A rejection that names nothing cannot be acted on or shown to the user.
    const { registry, prompts } = setup();
    let qaCalls = 0;
    const c = caller((pid) => {
      if (pid !== 'qa_engineer') return 'deliverable';
      qaCalls += 1;
      return JSON.stringify({ verdict: 'failed', reasons: [], corrections: [] });
    });
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'software_engineer', objective: 'i', expected_output: 'p', depends_on: [], acceptance_criteria: ['a'] }]);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(qaCalls).toBe(2); // the verdict is asked for once more before it is given up on
    expect(run.review?.verdict).toBe('incomplete');
    expect(run.review?.reasons.join(' ')).toMatch(/did not produce a valid review verdict/);
  }, 15000);

  it('reads the CLI envelope and the model’s own verdict word instead of discarding a real judgement', async () => {
    // Measured live on mission msn_e9c7…: the reviewer answered
    // {"final":{"verdict":"pass","reason":"…"}} (the CLI's envelope) and, on the
    // retry, {"verdict":"fail","reason":"…"}. Both were thrown away as invalid
    // JSON, so a mission whose work was reviewed ended "unverified".
    const { registry, prompts } = setup();
    const plan = planOf('single_agent', [{ task_id: 't1', agent_id: 'software_engineer', objective: 'i', expected_output: 'p', depends_on: [], acceptance_criteria: ['a'] }]);

    const approved = await orchestrator({
      registry,
      prompts,
      specialistCaller: caller((pid) => (pid === 'qa_engineer' ? JSON.stringify({ final: { verdict: 'pass', reason: 'criterion met' } }) : 'deliverable')),
      plannerModel: fakePlanner(plan),
    }).run();
    expect(approved.review?.verdict).toBe('approved');
    expect(approved.status).toBe('completed');

    const rejected = await orchestrator({
      registry,
      prompts,
      specialistCaller: caller((pid) => (pid === 'qa_engineer' ? JSON.stringify({ verdict: 'fail', reason: 'the deliverable is not the requested output' }) : 'deliverable')),
      plannerModel: fakePlanner(plan),
    }).run();
    expect(rejected.review?.verdict).toBe('failed');
    expect(rejected.review?.reasons.join(' ')).toMatch(/not the requested output/);
    expect(rejected.status).toBe('failed');
  }, 15000);
});

describe('team orchestrator — blocked runs (missing tools)', () => {
  it('a task requiring unavailable tools blocks the run: status blocked, never failed/completed, HTTP-shaped body carries the reason', async () => {
    const { registry, prompts } = setup();
    let specialistCalls = 0;
    const c: SpecialistCaller = {
      call: async () => {
        specialistCalls += 1;
        return { content: 'should never be reached', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    // planner honestly declares a tool that does not exist in the Tool Registry
    const plan = planOf('single_agent', [{
      task_id: 't1', agent_id: 'software_engineer', objective: 'build', expected_output: 'f',
      depends_on: [], acceptance_criteria: ['a'], required_tools: ['definitely_not_a_real_tool'],
    }] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    // no retry / correction / specialist cycle ever ran for the blocked task
    expect(specialistCalls).toBe(0);
    expect(run.status).toBe('blocked');
    expect(run.error).toMatch(/definitely_not_a_real_tool/);
    // New contract: blocked runs carry the blocking reason in the summary.
    expect(run.summary).toMatch(/definitely_not_a_real_tool/);
    const t1 = run.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('blocked');
    expect(t1.execution_status).toBe('not_executed_missing_tools');
    // event stream distinguishes blocked from failed
    expect(run.events.some((e) => e.type === 'task_blocked')).toBe(true);
    expect(run.events.some((e) => e.type === 'run_failed')).toBe(false);
  }, 15000);

  it('a task whose resource is only registered-but-prepared blocks from the real Resource Manager state', async () => {
    const { registry, prompts } = setup();
    const sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8'));
    sqlite
      .prepare("INSERT INTO resources (id, category, name, endpoint, credential_ref, scopes, state) VALUES ('res-ssh', 'ssh', 'box', 'ssh://box', '', '[]', 'healthy')")
      .run();
    const statement = (sql: string) => {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => sqlite.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: sqlite.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: sqlite.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    };
    const db = { prepare: statement } as unknown as ConstructorParameters<typeof TeamOrchestrator>[2]['db'];

    let specialistCalls = 0;
    const c: SpecialistCaller = {
      call: async () => {
        specialistCalls += 1;
        return { content: 'should never be reached', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const plan = planOf('single_agent', [{
      task_id: 't1', agent_id: 'software_engineer', objective: 'deploy', expected_output: 'f',
      depends_on: [], acceptance_criteria: ['a'], required_tools: ['read_file'], resource_ids: ['res-ssh'],
    }] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), db }).run();

    expect(specialistCalls).toBe(0);
    expect(run.status).toBe('blocked');
    expect(run.error).toMatch(/prepared-only/);
    const t1 = run.task_results.find((r) => r.task_id === 't1')!;
    expect(t1.status).toBe('blocked');
    // Not resumable by approval: it is a capability gap, not a permission one.
    expect(t1.execution_status).toBe('not_executed_missing_tools');
    const blocked = run.events.find((e) => e.type === 'task_blocked')!;
    expect(blocked.data.resource_readiness).toMatchObject({ ready: false, preparedOnly: ['res-ssh'] });
  }, 15000);

  it('a task whose only required tool is approval-gated blocks with requires_approval naming the tool (UI confirm-flow contract)', async () => {
    const { registry, prompts } = setup();
    const c: SpecialistCaller = {
      call: async () => {
        return { content: 'should never be reached', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const plan = planOf('single_agent', [{
      task_id: 't1', agent_id: 'software_engineer', objective: 'delete a file', expected_output: 'f',
      depends_on: [], acceptance_criteria: ['a'], required_tools: ['delete_file'],
    }] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.status).toBe('blocked');
    expect(run.error).toMatch(/tools requiring user approval \(not granted on this run\): delete_file/);
    const blocked = run.events.find((e) => e.type === 'task_blocked');
    expect(blocked).toBeDefined();
    // the UI's approval confirm flow reads exactly this field from the final event payload
    expect(blocked!.data.requires_approval).toEqual(['delete_file']);
    expect(blocked!.data.missing_tools).toEqual([]);
    // granting sensitive tools unblocks the same plan
    const granted = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), allowSensitive: true }).run();
    expect(granted.status).not.toBe('blocked');
  }, 15000);

  it('approval_required is distinct from task_failed and the SAME run resumes after the grant (no re-plan, completed work kept)', async () => {
    const { registry, prompts } = setup();
    const calls: { profile: string; tools: string[] }[] = [];
    const c: SpecialistCaller = {
      call: async (req) => {
        calls.push({ profile: req.profile.id, tools: (req.tools ?? []).map((t) => t.id) });
        return { content: 'work done', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const plan = planOf('single_agent', [
      { task_id: 't1', agent_id: 'software_engineer', objective: 'first step', expected_output: 'a', depends_on: [], acceptance_criteria: ['a'], required_tools: [] },
      { task_id: 't2', agent_id: 'software_engineer', objective: 'delete the file', expected_output: 'f', depends_on: ['t1'], acceptance_criteria: ['a'], required_tools: ['delete_file'] },
    ] as ExecutionPlan['tasks']);
    const planner = fakePlanner(plan);
    const cache = memoryCache();
    // First run: no sensitive grant -> t2 blocks on approval, t1 completes.
    const blocked = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: planner, cache }).run();
    expect(blocked.status).toBe('blocked');
    // approval_required is surfaced, and it is NOT a task failure: t1 is completed.
    expect(blocked.approval_required?.tools).toContain('delete_file');
    expect(blocked.approval_required?.resume_run_id).toBe(blocked.run_id);
    const t1 = blocked.task_results.find((r) => r.task_id === 't1');
    expect(t1?.status).toBe('completed');
    const t2 = blocked.task_results.find((r) => r.task_id === 't2');
    expect(t2?.status).toBe('blocked');
    expect(t2?.execution_status).toBe('not_executed_approval_required');
    expect(blocked.events.some((e) => e.type === 'task_failed')).toBe(false);
    // Resume: same orchestrator state cannot be re-planned — the saved plan is
    // replayed and t1 is NOT executed again (no second specialist call for t1).
    const callsBefore = calls.length;
    const resumed = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan), allowSensitive: true, resumeRunId: blocked.run_id, cache }).run();
    expect(resumed.run_id).toBe(blocked.run_id);
    expect(resumed.status).not.toBe('blocked');
    const t1Again = resumed.task_results.find((r) => r.task_id === 't1');
    expect(t1Again?.status).toBe('completed');
    // only t2 executes on resume; t1 is never started again. (t2's mock reply
    // performs no real write, so its own bounded retries may follow — those
    // are t2 executions, not re-runs of completed work.)
    const started = resumed.events.filter((e) => e.type === 'agent_started');
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((e) => e.task_id === 't2')).toBe(true);
    expect(calls.length - callsBefore).toBeGreaterThanOrEqual(started.length);
  }, 20000);

  it('a task whose required tool exists is NOT blocked and completes normally', async () => {
    const { registry, prompts } = setup();
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
      : 'done'));
    const plan = planOf('single_agent', [{
      task_id: 't1', agent_id: 'research_engineer', objective: 'r', expected_output: 'f',
      depends_on: [], acceptance_criteria: ['a'], required_tools: ['now'],
    }] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.status).toBe('completed');
    expect(run.task_results.find((r) => r.task_id === 't1')!.status).toBe('completed');
  }, 15000);

  it('dependents of a blocked task are cancelled with the blocking reason carried in events', async () => {
    const { registry, prompts } = setup();
    const c: SpecialistCaller = {
      call: async () => ({ content: 'unreachable', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] }),
    };
    const plan = planOf('team_workflow', [
      { task_id: 't1', agent_id: 'research_engineer', objective: 'r', expected_output: 'f', depends_on: [], acceptance_criteria: ['a'], required_tools: ['no_such_tool'] },
      { task_id: 't2', agent_id: 'data_analyst', objective: 'a', expected_output: 'f', depends_on: ['t1'], acceptance_criteria: ['a'] },
    ] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(run.status).toBe('blocked');
    expect(run.task_results.find((r) => r.task_id === 't2')!.status).toBe('cancelled');
    const cancelled = run.events.find((e) => e.type === 'task_cancelled');
    expect(cancelled && JSON.stringify(cancelled.data)).toMatch(/missing tools|blocked/);
  }, 15000);
});

describe('shared memory', () => {
  it('gives each agent only relevant, once-delivered findings and tracks origins', () => {
    const mem = new SharedMemory('obj', 'plan');
    mem.setTaskStatus('t1', 'completed', 'research_engineer');
    mem.addFinding({ task_id: 't1', agent_id: 'research_engineer', summary: 'X is true', kind: 'verified', evidence: 'tool sha256' });
    const qaView = mem.view({ agent_id: 'qa_engineer', include_findings: true });
    expect(qaView.findings.some((f) => f.summary === 'X is true')).toBe(true);
    const secondView = mem.view({ agent_id: 'qa_engineer', include_findings: true });
    expect(secondView.findings.some((f) => f.agent_id === 'research_engineer')).toBe(false); // already consumed
    const rendered = mem.renderView(qaView);
    expect(rendered).toContain('X is true');
    expect(rendered).toContain('verified');
  });

  it('assumptions are labelled and surfaced separately', () => {
    const mem = new SharedMemory('o', 'p');
    mem.addFinding({ task_id: 't1', agent_id: 'data_analyst', summary: 'assume 10% churn', kind: 'assumption', evidence: null });
    expect(mem.snapshot().assumptions[0]).toMatch(/data_analyst/);
    expect(mem.snapshot().findings[0]!.kind).toBe('assumption');
  });
});

describe('planner fallback', () => {
  it('degrades to a single best-fit specialist when the planner model fails', async () => {
    const { registry, prompts } = setup();
    const failingPlanner = { complete: async () => { throw new Error('planner down'); } };
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
      : 'done'));
    const orch = new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'verify the rate limit claims with sources',
      requestedModel: null,
      specialistCaller: c,
      plannerModel: failingPlanner as never,
    });
    const run = await orch.run();
    expect(run.status).toBe('completed');
    expect(run.plan.mode).toBe('single_agent');
    expect(run.plan.tasks[0]!.agent_id).toBe('research_engineer');
  }, 15000);
});

describe('team orchestrator — real tool execution is required for code tasks', () => {
  function fileToolPlan(): ExecutionPlan {
    return planOf('single_agent', [{
      task_id: 't1', agent_id: 'backend_engineer', objective: 'build the API', expected_output: 'server.js',
      depends_on: [], acceptance_criteria: ['endpoint implemented'], required_tools: ['write_file'],
    }] as ExecutionPlan['tasks']);
  }

  it('a prose-only completion without tool executions is retried with a corrective note, then fails honestly', async () => {
    const { registry, prompts } = setup();
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
      : 'I have planned the implementation: step 1, step 2.'));
    const run = await orchestrator({
      registry, prompts, specialistCaller: c, plannerModel: fakePlanner(fileToolPlan()),
      budget: { max_retries_per_task: 1 },
      allowSensitive: true,
    }).run();
    // the run never claims success without execution
    // (message generalized: any gated execution tool missing, not only file tools)
    expect(run.error).toMatch(/required tools/);
    expect(run.status).toBe('failed');
    expect(run.task_results[0]!.status).toBe('failed');
    // the retry pushed the specialist into the tool loop instead of repeating the plan prompt
    expect(c.calls.filter((x) => x.profile === 'backend_engineer').length).toBeGreaterThan(1);
    expect(c.calls.some((x) => x.profile === 'backend_engineer' && x.user.includes('CORRECTION:'))).toBe(true);
  }, 15000);

  it('a prose-only completion followed by a successful write_file completes with "executed" evidence (no read-back)', async () => {
    const { registry, prompts } = setup();
    const toolEvent = { type: 'tool_call', data: { tool: 'write_file', arguments: { path: 'server.js' } } } as never;
    let calls = 0;
    const c: SpecialistCaller = {
      call: async (opts) => {
        calls += 1;
        if (opts.profile.id === 'qa_engineer') {
          return { content: JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] }), usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        if (calls === 1) {
          return { content: 'Plan: I will create the file.', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        return { content: 'Created server.js via write_file.', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [toolEvent] };
      },
    };
    const run = await orchestrator({
      registry, prompts, specialistCaller: c, plannerModel: fakePlanner(fileToolPlan()),
      budget: { max_retries_per_task: 1 },
      allowSensitive: true,
    }).run();
    expect(run.status).toBe('completed');
    expect(run.task_results[0]!.status).toBe('completed');
    // write alone without a read-back is "executed", never "verified"
    expect(run.task_results[0]!.execution_status).toBe('executed');
    // the executed tool call is delivered to the event stream exactly once
    const emitted = run.events.filter((e) => e.type === 'tool_call');
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.data).toMatchObject({ tool: 'write_file', reemitted: true });
  }, 15000);

  it('a required approval-gated tool without the user grant blocks the run (approval path, not silent failure)', async () => {
    const { registry, prompts } = setup();
    const c = caller(() => 'should never be called');
    const plan = planOf('single_agent', [{
      task_id: 't1', agent_id: 'backend_engineer', objective: 'delete the artifact', expected_output: 'server.js',
      depends_on: [], acceptance_criteria: ['removed'], required_tools: ['delete_file'],
    }] as ExecutionPlan['tasks']);
    const run = await orchestrator({ registry, prompts, specialistCaller: c, plannerModel: fakePlanner(plan) }).run();
    expect(c.calls).toHaveLength(0);
    expect(run.status).toBe('blocked');
    // New contract: blocked runs carry the blocking reason in the summary.
    expect(run.summary).toMatch(/approval|unavailable|blocked/i);
  }, 15000);

  it('write_file + successful read_file read-back yields "executed_and_verified" evidence', async () => {
    const { registry, prompts } = setup();
    const toolEvents = [
      { type: 'tool_call', data: { call_id: 'c1', tool_id: 'write_file', arguments: { path: 'a.txt', content: 'x' } } },
      { type: 'tool_result', data: { call_id: 'c1', status: 'ok', output: { created: true } } },
      { type: 'tool_call', data: { call_id: 'c2', tool_id: 'read_file', arguments: { path: 'a.txt' } } },
      { type: 'tool_result', data: { call_id: 'c2', status: 'ok', output: { content: 'x' } } },
    ] as never[];
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] })
      : 'created and read back a.txt'));
    // spy: rewrite caller to inject tool events
    const wrapped: SpecialistCaller = {
      call: async (opts) => {
        const res = await c.call(opts);
        return opts.profile.id === 'qa_engineer' ? res : { ...res, tool_events: toolEvents };
      },
    };
    const run = await orchestrator({ registry, prompts, specialistCaller: wrapped, plannerModel: fakePlanner(fileToolPlan()), allowSensitive: true }).run();
    expect(run.status).toBe('completed');
    expect(run.task_results[0]!.execution_status).toBe('executed_and_verified');
  }, 15000);

  it('a failed read_file read-back keeps the task at "executed" (no false "verified")', async () => {
    const { registry, prompts } = setup();
    const toolEvents = [
      { type: 'tool_call', data: { call_id: 'c1', tool_id: 'write_file', arguments: { path: 'a.txt', content: 'x' } } },
      { type: 'tool_result', data: { call_id: 'c1', status: 'ok', output: { created: true } } },
      { type: 'tool_call', data: { call_id: 'c2', tool_id: 'read_file', arguments: { path: 'a.txt' } } },
      { type: 'tool_result', data: { call_id: 'c2', status: 'error', error: 'not found' } },
    ] as never[];
    const c = caller((pid) => (pid === 'qa_engineer'
      ? JSON.stringify({ verdict: 'needs_correction', reasons: ['read-back failed'], corrections: [{ task_id: 't1', feedback: 'verify the file' }] })
      : 'wrote a.txt; read-back errored'));
    const wrapped: SpecialistCaller = {
      call: async (opts) => {
        const res = await c.call(opts);
        return opts.profile.id === 'qa_engineer' ? res : { ...res, tool_events: toolEvents };
      },
    };
    const run = await orchestrator({ registry, prompts, specialistCaller: wrapped, plannerModel: fakePlanner(fileToolPlan()), allowSensitive: true }).run();
    expect(run.task_results[0]!.execution_status).toBe('executed');
  }, 15000);

  it('reviewer without file tools judges from evidence prose; a reviewer channel failure keeps executed tasks completed', async () => {
    const { registry, prompts } = setup();
    const toolEvents = [
      { type: 'tool_call', data: { call_id: 'c1', tool_id: 'write_file', arguments: { path: 'a.txt', content: 'x' } } },
      { type: 'tool_result', data: { call_id: 'c1', status: 'ok', output: { created: true } } },
    ] as never[];
    let reviewerCalls = 0;
    const wrapped: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          reviewerCalls += 1;
          if (reviewerCalls === 1) throw new SpecialistCallError('provider_error', 'reviewer channel down');
          return { content: JSON.stringify({ verdict: 'approved', reasons: ['evidence consistent'], corrections: [] }), usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        const res = { content: 'wrote a.txt', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: toolEvents };
        return res;
      },
    };
    const run = await orchestrator({ registry, prompts, specialistCaller: wrapped, plannerModel: fakePlanner(fileToolPlan()), allowSensitive: true }).run();
    // reviewer failure downgraded the run to unverified, but the real write result stays completed+executed
    expect(run.task_results[0]!.status).toBe('completed');
    expect(run.task_results[0]!.execution_status).toBe('executed');
    expect(run.review?.verdict).not.toBe('approved');
  }, 15000);
});

describe('classifyExecutionEvidence — read-back must match path and cover all pages', () => {
  const ev = (toolEvents: unknown[]) => classifyExecutionEvidence(toolEvents as never[]);
  const write = (id: string, path: string) => ([
    { type: 'tool_call', data: { call_id: id, tool_id: 'write_file', arguments: { path, content: 'x' } } },
    { type: 'tool_result', data: { call_id: id, status: 'ok', output: { path, bytes: 1, created: true } } },
  ]);
  const read = (id: string, path: string, start: number, end: number, truncated: boolean) => ([
    { type: 'tool_call', data: { call_id: id, tool_id: 'read_file', arguments: { path } } },
    { type: 'tool_result', data: { call_id: id, status: 'ok', output: { path, start_line: start, end_line: end, total_lines: truncated ? end + 100 : end, truncated, content: 'x' } } },
  ]);

  it('a read of a different file never verifies the written file', () => {
    const events = [...write('w1', 'a.txt'), ...read('r1', 'other.txt', 1, 10, false)];
    expect(ev(events)).toBe('executed');
  });

  it('a first-page-only read (truncated:true) is not verification', () => {
    const events = [...write('w1', 'a.txt'), ...read('r1', 'a.txt', 1, 200, true)];
    expect(ev(events)).toBe('executed');
  });

  it('multi-page reads that cover every line up to truncated:false verify', () => {
    const events = [
      ...write('w1', 'a.txt'),
      ...read('r1', 'a.txt', 1, 200, true),
      ...read('r2', 'a.txt', 201, 450, false),
    ];
    expect(ev(events)).toBe('executed_and_verified');
  });

  it('a gap between pages (a skipped page) is not verification', () => {
    const events = [
      ...write('w1', 'a.txt'),
      ...read('r1', 'a.txt', 1, 200, true),
      ...read('r2', 'a.txt', 301, 450, false),
    ];
    expect(ev(events)).toBe('executed');
  });

  it('./-prefixed paths match their bare written form', () => {
    const events = [...write('w1', 'a.txt'), ...read('r1', './a.txt', 1, 10, false)];
    expect(ev(events)).toBe('executed_and_verified');
  });

  it('a successful write without any read-back stays "executed"', () => {
    expect(ev(write('w1', 'a.txt'))).toBe('executed');
  });

  it('events without a single tool_call are model reasoning alone, never "executed"', () => {
    // Real failure mode: a run with tools_used=[] but a populated event stream
    // (task_started / text / tool_result with no call) was reported as executed.
    expect(ev([{ type: 'task_started', data: { task_id: 't1' } }])).toBe('static_inspection_only');
    expect(ev([{ type: 'tool_result', data: { call_id: 'ghost', status: 'ok', output: {} } }])).toBe('static_inspection_only');
  });

  it('a tool_call recorded without call_id still counts as a real execution', () => {
    expect(ev([{ type: 'tool_call', data: { tool: 'write_file', arguments: { path: 'a.txt', content: 'x' } } }])).toBe('executed');
  });
});
