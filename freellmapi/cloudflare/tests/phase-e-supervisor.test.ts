/**
 * Phase E — mission supervisor: lifecycle state machine, progress, specialist
 * monitoring, bounded recovery and the verification gate, driven both directly
 * and through the real TeamOrchestrator (planner → gate → graph → review).
 */
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { EventBus, type AgentEvent } from '../src/agent-core/events';
import {
  MISSION_LIFECYCLE_STATUSES,
  MISSION_TERMINAL_STATUSES,
  MissionGateError,
  MissionSupervisor,
  MissionTransitionError,
  canTransitionMission,
  toLegacyMissionStatus,
  type MissionSupervisorOptions,
} from '../src/agent-core/mission-supervisor';
import type { PlanValidationReport } from '../src/agent-core/plan-validation';
import { PlanRejectedError } from '../src/agent-core/plan-validation';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan, PlannedTask, RunBudget, TaskResult } from '../src/agent-core/contracts';
import type { MissionEngine } from '../src/agent-core/mission-engine';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';

// ---- fixtures --------------------------------------------------------------

const BRIEF: MissionBrief = {
  mission_id: 'mission-e',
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

const SPECIFICATION: Specification = {
  mission_id: 'mission-e',
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  requirements: [
    {
      id: 'REQ-a',
      statement: 'Reject over-limit requests',
      priority: 'must',
      source_refs: [],
      acceptance_criteria: [{ id: 'REQ-a.AC-1', text: '429 after the limit', verification: 'test' }],
    },
    {
      id: 'REQ-b',
      statement: 'Document the limiter',
      priority: 'should',
      source_refs: [],
      acceptance_criteria: [{ id: 'REQ-b.AC-1', text: 'README section exists', verification: 'manual' }],
    },
  ],
};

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

function planOf(tasks: PlannedTask[], mode: ExecutionPlan['mode'] = 'single_agent'): ExecutionPlan {
  return { objective: 'ship the limiter', mode, direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

function report(valid: boolean): PlanValidationReport {
  return {
    valid,
    mode: 'single_agent',
    graph_checked: true,
    structural_errors: [],
    graph_errors: [],
    missing_tools: [],
    incompatible_specialists: [],
    unavailable_capabilities: [],
    unknown_requirements: [],
    uncovered_requirements: [],
    unknown_criteria: [],
    uncovered_criteria: [],
    invalid_dependencies: [],
    cycles: [],
    invalid_policies: [],
    order: [],
    parallel_ready: [],
    issues: [],
    reasons: valid ? [] : ['REQ-a has no covering task'],
  };
}

function result(overrides: Partial<TaskResult> & Pick<TaskResult, 'task_id'>): TaskResult {
  return {
    agent_id: 'documentation_engineer',
    content: 'a deliverable',
    status: 'completed',
    error: null,
    attempts: 1,
    duration_ms: 5,
    execution_status: 'executed_and_verified',
    ...overrides,
  } as TaskResult;
}

interface Sink {
  bus: EventBus;
  events: AgentEvent[];
}

function sink(): Sink {
  const events: AgentEvent[] = [];
  return { bus: new EventBus('mission-e-run'), events };
}

function begin(opts: {
  plan?: ExecutionPlan;
  specification?: Specification | null;
  report?: PlanValidationReport | null;
  budget?: Partial<RunBudget>;
} = {}): { supervisor: MissionSupervisor; sink: Sink } {
  const s = sink();
  const supervisor = new MissionSupervisor({
    mission_id: 'mission-e',
    objective: 'ship the limiter',
    plan: opts.plan ?? planOf([]),
    specification: opts.specification ?? null,
    plan_validation: opts.report ?? null,
    budget: opts.budget as RunBudget | undefined,
  });
  supervisor.attach({ bus: s.bus, emit: (ev) => s.events.push(ev) });
  supervisor.beginMission();
  supervisor.recordPreparation({ ok: true });
  supervisor.acceptPlan(opts.report ?? null);
  return { supervisor, sink: s };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ---- lifecycle state machine ----------------------------------------------

describe('Phase E — mission lifecycle state machine', () => {
  it('walks created → ready → running and keeps a traceable history', () => {
    const { supervisor, sink: s } = begin();
    supervisor.beginRun();
    expect(supervisor.status).toBe('running');
    expect(supervisor.history.map((h) => h.to)).toEqual([
      'analyzing',
      'specifying',
      'planning',
      'validating',
      'ready',
      'running',
    ]);
    const started = s.events.find((e) => e.type === 'mission_started');
    expect(started?.data.mission_id).toBe('mission-e');
    expect(s.events.filter((e) => e.type === 'mission_status_changed')).toHaveLength(6);
    expect(MISSION_LIFECYCLE_STATUSES).toContain(supervisor.status);
  });

  it('rejects illegal transitions and never leaves a terminal state', () => {
    expect(canTransitionMission('created', 'running')).toBe(false);
    expect(canTransitionMission('completed', 'running')).toBe(false);
    const { supervisor } = begin();
    supervisor.cancel('user stop');
    expect(supervisor.status).toBe('cancelled');
    expect(MISSION_TERMINAL_STATUSES).toContain(supervisor.status);
    // Execution is gated first; any lifecycle move out of a terminal state is
    // rejected by the transition table itself.
    expect(() => supervisor.beginRun()).toThrow(MissionGateError);
    expect(() => supervisor.beginMission()).toThrow(MissionTransitionError);
  });

  it('accepts a Specification-backed plan only after the Phase D gate', () => {
    const s = sink();
    const supervisor = new MissionSupervisor({
      mission_id: 'mission-e',
      objective: 'obj',
      plan: planOf([task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] })]),
      specification: SPECIFICATION,
      plan_validation: null,
    });
    supervisor.attach({ bus: s.bus, emit: (ev) => s.events.push(ev) });
    supervisor.beginMission();
    supervisor.recordPreparation({ ok: true });
    expect(() => supervisor.acceptPlan(null)).toThrow(MissionGateError);
    expect(supervisor.status).toBe('validating');

    const invalid = new MissionSupervisor({
      mission_id: 'mission-e2',
      objective: 'obj',
      plan: planOf([task({ task_id: 't1' })]),
      specification: SPECIFICATION,
      plan_validation: report(false),
    });
    invalid.attach({ bus: s.bus, emit: (ev) => s.events.push(ev) });
    invalid.beginMission();
    invalid.recordPreparation({ ok: true });
    expect(() => invalid.acceptPlan(report(false))).toThrow(PlanRejectedError);
    expect(invalid.status).toBe('failed');
  });

  it('cannot start execution before a plan is accepted', () => {
    const supervisor = new MissionSupervisor({ mission_id: 'm', objective: 'o', plan: planOf([]) });
    supervisor.beginMission();
    expect(() => supervisor.beginRun()).toThrow(MissionGateError);
    expect(supervisor.status).toBe('analyzing');
  });
});

// ---- progress --------------------------------------------------------------

describe('Phase E — whole-graph progress', () => {
  it('computes progress and readiness from the graph, not the last task', () => {
    const plan = planOf([
      task({ task_id: 't1' }),
      task({ task_id: 't2', depends_on: ['t1'] }),
      task({ task_id: 't3', depends_on: ['t2'] }),
    ]);
    const { supervisor } = begin({ plan });
    supervisor.beginRun();
    supervisor.absorbResults([result({ task_id: 't1' })]);
    const mid = supervisor.progress();
    expect(mid.total).toBe(3);
    expect(mid.completed).toBe(1);
    expect(mid.percent).toBeCloseTo(33.3, 1);
    expect(mid.tasks.find((t) => t.task_id === 't2')?.status).toBe('ready');
    expect(mid.tasks.find((t) => t.task_id === 't3')?.status).toBe('pending');

    supervisor.absorbResults([
      result({ task_id: 't1' }),
      result({ task_id: 't2' }),
      result({ task_id: 't3' }),
    ]);
    expect(supervisor.progress().percent).toBe(100);
    expect(supervisor.progress().required_completed).toBe(3);
  });

  it('marks dependents of a failed task blocked and counts failures', () => {
    const plan = planOf([
      task({ task_id: 't1' }),
      task({ task_id: 't2', depends_on: ['t1'] }),
    ]);
    const { supervisor } = begin({ plan });
    supervisor.beginRun();
    supervisor.absorbResults([result({ task_id: 't1', status: 'failed', content: null, error: 'tool missing' })]);
    const p = supervisor.progress();
    expect(p.failed).toBe(1);
    expect(p.tasks.find((t) => t.task_id === 't2')?.status).toBe('blocked');
  });

  it('tracks observed parallelism against the budget limit', () => {
    const plan = planOf([task({ task_id: 't1' }), task({ task_id: 't2' })]);
    const { supervisor, sink: s } = begin({ plan, budget: { max_concurrency: 1 } });
    supervisor.beginRun();
    const ev = (type: AgentEvent['type'], taskId: string): AgentEvent =>
      ({ ...s.bus.next(type, {}, { task_id: taskId }), type }) as AgentEvent;
    supervisor.observe(ev('task_assigned', 't1'));
    supervisor.observe(ev('agent_completed', 't1'));
    supervisor.observe(ev('task_assigned', 't2'));
    supervisor.observe(ev('agent_completed', 't2'));
    const p = supervisor.progress();
    expect(p.concurrency).toEqual({ limit: 1, observed_max: 1 });
    expect(p.completed).toBe(2);
  });
});

// ---- pause / resume / cancel ----------------------------------------------

describe('Phase E — pause, resume and cancel', () => {
  it('blocks the execution gate while paused, opens on resume and closes on cancel', async () => {
    const { supervisor } = begin();
    supervisor.beginRun();

    supervisor.pause('maintenance');
    expect(supervisor.status).toBe('paused');
    const first = supervisor.gate();
    let firstGo: boolean | null = null;
    void first.then((go) => { firstGo = go; });
    await new Promise((r) => setTimeout(r, 10));
    expect(firstGo).toBeNull(); // still gated

    supervisor.resume();
    expect(await first).toBe(true);
    expect(supervisor.status).toBe('running');

    supervisor.pause('again');
    const second = supervisor.gate();
    supervisor.cancel('user cancelled');
    expect(await second).toBe(false);
    expect(supervisor.status).toBe('cancelled');
  });

  it('emits execution_paused/execution_resumed and mission_cancelled', () => {
    const { supervisor, sink: s } = begin();
    supervisor.beginRun();
    supervisor.pause('hold');
    supervisor.resume('go');
    supervisor.cancel('stop');
    const types = s.events.map((e) => e.type);
    expect(types).toContain('execution_paused');
    expect(types).toContain('execution_resumed');
    expect(types).toContain('mission_cancelled');
  });
});

// ---- recovery --------------------------------------------------------------

describe('Phase E — bounded recovery', () => {
  it('never exceeds min(task policy, run budget) retries', () => {
    const plan = planOf([task({ task_id: 't1', policy: { max_retries: 5 } })]);
    const { supervisor } = begin({ plan, budget: { max_retries_per_task: 2 } });
    supervisor.beginRun();

    const retryable = supervisor.recoveryPlan([
      result({ task_id: 't1', status: 'failed', content: null, error: 'provider timeout', attempts: 2, policy: { timed_out: true } as never }),
    ]);
    expect(retryable.decisions[0]!.failure_kind).toBe('timeout');
    expect(retryable.decisions[0]!.retries_allowed).toBe(2);
    expect(retryable.decisions[0]!.action).toBe('retry');

    const exhausted = supervisor.recoveryPlan([
      result({ task_id: 't1', status: 'failed', content: null, error: 'provider timeout', attempts: 3, policy: { timed_out: true } as never }),
    ]);
    expect(exhausted.decisions[0]!.action).toBe('stop');
    expect(exhausted.decisions[0]!.reason).toContain('exhausted');
  });

  it('stops on a capability gap, waits on approval and reassigns an unfit specialist', () => {
    const plan = planOf([
      task({ task_id: 't1' }),
      task({ task_id: 't2' }),
      task({ task_id: 't3' }),
    ]);
    const { supervisor } = begin({ plan, budget: { max_retries_per_task: 1 } });
    supervisor.beginRun();

    const gap = supervisor.recoveryPlan([
      result({ task_id: 't1', status: 'failed', content: null, error: 'no such tool', execution_status: 'not_executed_missing_tools' }),
    ]);
    expect(gap.decisions[0]!.action).toBe('fail_mission');

    const approval = supervisor.recoveryPlan([
      result({ task_id: 't2', status: 'blocked', content: null, error: 'needs grant', execution_status: 'not_executed_approval_required' }),
    ]);
    expect(approval.decisions[0]!.action).toBe('await_approval');

    const registryStub = {
      has: () => true,
      get: () => ({}) as never,
      reassign: () => 'technical_writer',
    };
    const withAgents = new MissionSupervisor({
      mission_id: 'mission-e',
      objective: 'o',
      plan,
      agents: registryStub,
      budget: { ...({ max_retries_per_task: 1 } as RunBudget) },
    });
    withAgents.attach({ bus: new EventBus('m'), emit: () => undefined });
    withAgents.beginMission();
    withAgents.recordPreparation({ ok: true });
    withAgents.acceptPlan(null);
    withAgents.beginRun();
    const unfit = withAgents.recoveryPlan([
      result({ task_id: 't3', status: 'failed', content: null, error: 'specialist cannot do this', attempts: 2 }),
    ]);
    expect(unfit.decisions[0]!.action).toBe('reassign');
    expect(unfit.decisions[0]!.reassign_to).toBe('technical_writer');
  });

  it('records recovery events only when tasks failed and returns to running', () => {
    const plan = planOf([task({ task_id: 't1' })]);
    const { supervisor, sink: s } = begin({ plan });
    supervisor.beginRun();
    const clean = supervisor.remediate([result({ task_id: 't1' })]);
    expect(clean.action).toBe('continue');
    expect(s.events.some((e) => e.type === 'recovery_started')).toBe(false);

    supervisor.remediate([result({ task_id: 't1', status: 'failed', content: null, error: 'no such tool', execution_status: 'not_executed_missing_tools' })]);
    expect(s.events.some((e) => e.type === 'recovery_started')).toBe(true);
    expect(s.events.some((e) => e.type === 'recovery_completed')).toBe(true);
  });
});

// ---- verification ----------------------------------------------------------

describe('Phase E — verification and mission completion', () => {
  function specPlan(): ExecutionPlan {
    return planOf([
      task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] }),
      task({ task_id: 't2', requirement_ids: ['REQ-b'], acceptance_criterion_refs: ['REQ-b.AC-1'], depends_on: ['t1'] }),
    ]);
  }

  it('refuses completion when a test criterion has no execution evidence', () => {
    const { supervisor, sink: s } = begin({ plan: specPlan(), specification: SPECIFICATION, report: report(true) });
    supervisor.beginRun();
    const results = [
      result({ task_id: 't1', execution_status: 'static_inspection_only' }),
      result({ task_id: 't2' }),
    ];
    const verification = supervisor.verify({ results, review: { verdict: 'approved', reasons: [], corrections: [] } });
    expect(verification.ok).toBe(false);
    expect(verification.unverified_criteria.map((c) => c.criterion_id)).toContain('REQ-a.AC-1');
    expect(verification.reasons.join(' ')).toContain('unverified must criteria');

    const settlement = supervisor.settle({ run_status: 'completed', results });
    expect(settlement.outcome).toBe('failed');
    expect(settlement.downgraded).toBe(true);
    expect(supervisor.status).toBe('failed');
    const types = s.events.map((e) => e.type);
    expect(types).toContain('verification_started');
    expect(types).toContain('verification_completed');
    expect(types).toContain('mission_failed');
    expect(types).not.toContain('mission_completed');
  });

  it('verifies criteria with real execution evidence and manual criteria', () => {
    const { supervisor, sink: s } = begin({ plan: specPlan(), specification: SPECIFICATION, report: report(true) });
    supervisor.beginRun();
    const results = [
      result({ task_id: 't1' }),
      result({ task_id: 't2', execution_status: 'static_inspection_only' }),
    ];
    const settlement = supervisor.settle({ run_status: 'completed', results, review: { verdict: 'approved', reasons: [], corrections: [] } });
    expect(settlement.outcome).toBe('completed');
    expect(settlement.status).toBe('completed');
    expect(settlement.legacy_status).toBe('completed');
    expect(supervisor.verify({ results }).unverified_criteria).toHaveLength(0);
    expect(s.events.some((e) => e.type === 'mission_completed')).toBe(true);
    expect(supervisor.progress().percent).toBe(100);
  });

  it('reports uncovered must requirements, failed tasks and missing deliverables', () => {
    const spec: Specification = {
      ...SPECIFICATION,
      requirements: [
        SPECIFICATION.requirements[0]!,
        { ...SPECIFICATION.requirements[1]!, priority: 'must' },
      ],
    };
    const plan = planOf([task({ task_id: 't1', requirement_ids: ['REQ-a'], acceptance_criterion_refs: ['REQ-a.AC-1'] })]);
    const { supervisor } = begin({ plan, specification: spec, report: report(true) });
    supervisor.beginRun();
    const verification = supervisor.verify({
      results: [
        result({ task_id: 't1' }),
        result({ task_id: 't9', status: 'failed', content: null, error: 'boom' }),
      ],
      review: { verdict: 'needs_correction', reasons: ['missing'], corrections: [] },
    });
    expect(verification.ok).toBe(false);
    expect(verification.uncovered_must_requirements).toContain('REQ-b');
    expect(verification.failed_tasks.map((t) => t.task_id)).toContain('t9');
    expect(verification.review_verdict).toBe('needs_correction');

    const missing = supervisor.verify({ results: [result({ task_id: 't1', content: '   ', execution_status: 'static_inspection_only' })] });
    expect(missing.missing_deliverables).toContain('t1');
  });

  it('keeps legacy (specification-less) missions completing as before', () => {
    const plan = planOf([task({ task_id: 't1' }), task({ task_id: 't2', depends_on: ['t1'] })]);
    const { supervisor } = begin({ plan });
    supervisor.beginRun();
    const settlement = supervisor.settle({
      run_status: 'completed',
      results: [result({ task_id: 't1', execution_status: 'static_inspection_only' }), result({ task_id: 't2', execution_status: 'static_inspection_only' })],
      review: { verdict: 'approved', reasons: [], corrections: [] },
    });
    expect(settlement.outcome).toBe('completed');
    expect(settlement.verification?.plan_valid).toBe(true);
  });

  it('pauses awaiting approval for a blocked run instead of claiming completion', () => {
    const plan = planOf([task({ task_id: 't1' })]);
    const { supervisor } = begin({ plan });
    supervisor.beginRun();
    const settlement = supervisor.settle({
      run_status: 'blocked',
      results: [result({ task_id: 't1', status: 'blocked', content: null, error: 'approval required', execution_status: 'not_executed_approval_required' })],
      approval_required: true,
    });
    expect(settlement.outcome).toBe('awaiting_approval');
    expect(settlement.legacy_status).toBe('blocked');
    expect(supervisor.status).toBe('paused');
  });
});

// ---- events ----------------------------------------------------------------

describe('Phase E — mission events', () => {
  it('emits the mission event set with mission and task ids', () => {
    const plan = planOf([task({ task_id: 't1' })]);
    const { supervisor, sink: s } = begin({ plan });
    const ev = (type: AgentEvent['type'], taskId: string): AgentEvent =>
      ({ ...s.bus.next(type, {}, { task_id: taskId }), type }) as AgentEvent;
    supervisor.beginRun();
    supervisor.observe(ev('task_assigned', 't1'));
    supervisor.observe(ev('agent_started', 't1'));
    supervisor.observe(ev('agent_completed', 't1'));
    supervisor.settle({ run_status: 'completed', results: [result({ task_id: 't1' })] });

    const types = s.events.map((e) => e.type);
    for (const required of [
      'mission_started',
      'mission_status_changed',
      'task_started',
      'task_progress',
      'task_completed',
      'verification_started',
      'verification_completed',
      'mission_completed',
    ]) {
      expect(types).toContain(required);
    }
    for (const event of s.events) {
      expect(event.data.mission_id).toBe('mission-e');
      if (event.type.startsWith('task_')) expect(event.task_id).toBe('t1');
    }
    expect(toLegacyMissionStatus('paused')).toBe('running');
    expect(toLegacyMissionStatus('completed')).toBe('completed');
  });

  it('records a real task_blocked event and reports the task as blocked', () => {
    const plan = planOf([task({ task_id: 't1' }), task({ task_id: 't2', depends_on: ['t1'] })]);
    const { supervisor, sink: s } = begin({ plan });
    supervisor.beginRun();
    const blocked = s.bus.next('task_blocked', { reason: 'tool not granted' }, { task_id: 't2' });
    supervisor.observe(blocked);
    const progress = supervisor.progress();
    expect(progress.tasks.find((t) => t.task_id === 't2')?.status).toBe('blocked');
    expect(progress.blocked).toBe(1);
    expect(s.events.filter((e) => e.type === 'task_progress').length).toBeGreaterThan(0);
  });
});

// ---- real orchestrator integration ----------------------------------------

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

const FILE_TOOL_EVENTS = [
  { type: 'tool_call', data: { call_id: 'c1', tool_id: 'write_file', arguments: { path: 'out.md', content: 'x' } } },
  { type: 'tool_result', data: { call_id: 'c1', status: 'ok' } },
  { type: 'tool_call', data: { call_id: 'c2', tool_id: 'read_file', arguments: { path: 'out.md' } } },
  { type: 'tool_result', data: { call_id: 'c2', status: 'ok', output: { path: 'out.md', start_line: 1, end_line: 1, truncated: false } } },
] as never[];

function caller(script: (profile: string, call: number) => { content: string; tool_events?: unknown[] } | Promise<{ content: string; tool_events?: unknown[] }>): SpecialistCaller & { calls: string[] } {
  const counts = new Map<string, number>();
  const calls: string[] = [];
  return {
    calls,
    call: async (opts) => {
      const n = (counts.get(opts.profile.id) ?? 0) + 1;
      counts.set(opts.profile.id, n);
      calls.push(opts.profile.id);
      if (opts.profile.id === 'qa_engineer') {
        return {
          content: JSON.stringify({ verdict: 'approved', reasons: ['criteria met'], corrections: [] }),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      }
      const out = await script(opts.profile.id, n);
      return {
        content: out.content,
        usage: { prompt_tokens: 20, completion_tokens: 10 },
        model_id: 'm',
        platform: 'p',
        tool_events: (out.tool_events ?? []) as never,
      };
    },
  };
}

function build(opts: {
  plan: ExecutionPlan;
  spec?: Specification | false;
  caller: SpecialistCaller;
  budget?: Partial<RunBudget>;
  onSupervisor?: (s: MissionSupervisor) => void;
  supervised?: boolean;
  registrySetup?: (registry: AgentRegistry) => void;
}): TeamOrchestrator {
  const { registry, prompts } = setup();
  opts.registrySetup?.(registry);
  return new TeamOrchestrator(registry, prompts, {
    db: {} as never,
    env: {} as never,
    request: 'ship the limiter with tests',
    requestedModel: null,
    specialistCaller: opts.caller,
    plannerModel: plannerFor(opts.plan),
    budget: opts.budget,
    ...(opts.spec === false ? {} : { missionEngine: specEngine(opts.spec ?? SPECIFICATION) }),
    ...(opts.supervised === false ? {} : { supervisor: { onStart: opts.onSupervisor } }),
  } as never);
}

function specPlan(): ExecutionPlan {
  return planOf([
    task({
      task_id: 't1',
      requirement_ids: ['REQ-a'],
      acceptance_criterion_refs: ['REQ-a.AC-1'],
    }),
    task({
      task_id: 't2',
      depends_on: ['t1'],
      requirement_ids: ['REQ-b'],
      acceptance_criterion_refs: ['REQ-b.AC-1'],
    }),
  ]);
}

describe('Phase E — real TeamOrchestrator integration', () => {
  it('drives a legacy mission from mission_started to mission_completed', async () => {
    const plan = planOf([task({ task_id: 't1' }), task({ task_id: 't2', depends_on: ['t1'] })]);
    let sup: MissionSupervisor | null = null;
    const c = caller(() => ({ content: 'deliverable' }));
    const run = await build({ plan, spec: false, caller: c, onSupervisor: (s) => { sup = s; } }).run();

    expect(run.status).toBe('completed');
    expect(run.mission_state?.status).toBe('completed');
    expect(run.mission_state?.progress.percent).toBe(100);
    // No Mission Engine in this run: the existing architecture plans without a
    // Specification, and the supervisor records that as a degraded (legacy) path.
    expect(run.mission_state?.history.map((h) => h.to)).toEqual([
      'analyzing',
      'planning',
      'validating',
      'ready',
      'running',
      'verifying',
      'completed',
    ]);
    const types = run.events.map((e) => e.type);
    expect(types[0]).toBe('run_started');
    expect(types).toContain('mission_started');
    expect(types).toContain('task_completed');
    expect(types).toContain('verification_completed');
    expect(types).toContain('mission_completed');
    expect(sup!.status).toBe('completed');
  });

  it('refuses to report completed when the Phase D criteria lack evidence', async () => {
    const c = caller(() => ({ content: 'looks done to me' }));
    const run = await build({ plan: specPlan(), caller: c }).run();

    expect(run.status).toBe('failed');
    expect(run.error).toContain('verification refused completion');
    expect(run.mission_state?.status).toBe('failed');
    expect(run.mission_state?.verification?.ok).toBe(false);
    const types = run.events.map((e) => e.type);
    expect(types).toContain('mission_failed');
    expect(types).not.toContain('mission_completed');
    expect(run.events.find((e) => e.type === 'mission_failed')?.data.downgraded_from).toBe('completed');
  });

  it('completes a spec-backed mission whose criteria carry real execution evidence', async () => {
    const c = caller(() => ({ content: 'wrote and read back out.md', tool_events: FILE_TOOL_EVENTS }));
    const run = await build({ plan: specPlan(), caller: c }).run();

    expect(run.status).toBe('completed');
    expect(run.mission_state?.status).toBe('completed');
    expect(run.mission_state?.verification?.unverified_criteria).toHaveLength(0);
    expect(run.mission_state?.verification?.criteria.every((x) => x.verified)).toBe(true);
  });

  it('keeps a paused mission from launching the next task and does not re-run the completed one', async () => {
    const plan = planOf([
      task({ task_id: 't1', agent_id: 'documentation_engineer' }),
      task({ task_id: 't2', agent_id: 'data_analyst' }),
    ]);
    let sup: MissionSupervisor | null = null;
    let pausedOnFirst = false;
    const c = caller((profile) => {
      if (profile === 'documentation_engineer' && !pausedOnFirst) {
        pausedOnFirst = true;
        sup!.pause('test hold');
      }
      return { content: `${profile} deliverable` };
    });
    const runPromise = build({ plan, spec: false, caller: c, budget: { max_concurrency: 1 }, onSupervisor: (s) => { sup = s; } }).run();

    await waitFor(() => sup?.isPaused === true);
    expect(c.calls.filter((p) => p === 'data_analyst')).toHaveLength(0);

    sup!.resume('continue');
    const run = await runPromise;
    expect(run.status).toBe('completed');
    expect(c.calls.filter((p) => p === 'documentation_engineer')).toHaveLength(1);
    expect(c.calls.filter((p) => p === 'data_analyst')).toHaveLength(1);
    const types = run.events.map((e) => e.type);
    expect(types).toContain('execution_paused');
    expect(types).toContain('execution_resumed');
  });

  it('cancels a running mission and reports it as cancelled', async () => {
    const plan = planOf([
      task({ task_id: 't1', agent_id: 'documentation_engineer' }),
      task({ task_id: 't2', agent_id: 'data_analyst' }),
    ]);
    let sup: MissionSupervisor | null = null;
    let cancelledOnce = false;
    const c = caller((profile) => {
      if (profile === 'documentation_engineer' && !cancelledOnce) {
        cancelledOnce = true;
        sup!.cancel('user stopped the mission');
      }
      return { content: `${profile} deliverable` };
    });
    const run = await build({ plan, spec: false, caller: c, budget: { max_concurrency: 1 }, onSupervisor: (s) => { sup = s; } }).run();

    expect(run.status).toBe('cancelled');
    expect(run.mission_state?.status).toBe('cancelled');
    expect(c.calls.filter((p) => p === 'data_analyst')).toHaveLength(0);
    expect(run.events.some((e) => e.type === 'mission_cancelled')).toBe(true);
  });

  // The run pays the real retry backoff (2 s + 8 s) before the reassignment,
  // so it legitimately needs more than vitest's 5 s default.
  it('observes a bounded specialist reassignment', { timeout: 30_000 }, async () => {
    const plan = planOf([task({ task_id: 't1', agent_id: 'documentation_engineer' })]);
    const c = caller((profile, n) => {
      if (profile === 'documentation_engineer') throw new Error('specialist cannot reach the model');
      if (profile === 'project_manager') return { content: 'synthesis' };
      return { content: `deliverable from ${profile} on attempt ${n}` };
    });
    // Real registry, no override: the default profiles are scored by the same
    // stem-based capability matching as `select`, so a genuine alternate is
    // found (documentation_engineer shares expertise stems with other roles).
    const run = await build({
      plan,
      spec: false,
      caller: c,
      budget: { max_retries_per_task: 1 },
      registrySetup: (registry) => {
        // Prove no test double is installed: the real method stays in place.
        expect(Object.getOwnPropertyNames(Object.getPrototypeOf(registry)))
          .toContain('reassign');
      },
    }).run();

    expect(run.status).toBe('completed');
    const reassigned = run.events.find((e) => e.type === 'specialist_reassigned');
    expect(reassigned).toBeDefined();
    expect(reassigned!.data.from).toBe('documentation_engineer');
    expect(reassigned!.data.to).not.toBe('documentation_engineer');
    // The alternate is a real registered specialist with the required tools.
    const { registry } = setup();
    const alternate = registry.get(reassigned!.data.to as never);
    expect(registry.has(alternate.id as never)).toBe(true);
    expect(run.mission_state?.reassignments).toHaveLength(1);
    expect(run.task_results[0]!.attempts).toBeLessThanOrEqual(1 + 1 + 1);
  });

  it('stops with null when no compatible specialist holds the required tools', () => {
    const { registry } = setup();
    expect(
      registry.reassign('documentation_engineer' as never, new Set<string>(), {
        required_tools: ['definitely_not_a_real_tool'],
      }),
    ).toBeNull();
    // Excluding every role also yields a controlled stop, never a fake profile.
    expect(
      registry.reassign(
        'documentation_engineer' as never,
        new Set(registry.list().map((p) => p.id)),
      ),
    ).toBeNull();
  });

  it('fails the mission and blocks dependents after an unrecoverable task failure', async () => {
    const plan = planOf([
      task({ task_id: 't1', agent_id: 'documentation_engineer' }),
      task({ task_id: 't2', agent_id: 'data_analyst', depends_on: ['t1'] }),
    ]);
    const c = caller((profile) => {
      // Every execution specialist fails: retries and the bounded reassignment
      // both exhaust without a viable alternate, so the task (and mission) fail.
      if (profile !== 'project_manager') throw new Error('tool unavailable: workspace missing');
      return { content: 'synthesis' };
    });
    const run = await build({ plan, spec: false, caller: c, budget: { max_retries_per_task: 0 } }).run();

    expect(run.status).toBe('failed');
    expect(run.mission_state?.status).toBe('failed');
    const types = run.events.map((e) => e.type);
    expect(types).toContain('task_failed');
    // The existing scheduler skips a task whose dependency failed and records
    // it as cancelled (never executed) — the supervisor reports that honestly
    // rather than re-labelling it a failure.
    expect(types).toContain('task_cancelled');
    expect(types).toContain('recovery_started');
    expect(types).toContain('recovery_completed');
    expect(types).toContain('mission_failed');
    expect(types).not.toContain('mission_completed');
    expect(run.mission_state?.progress.failed).toBe(1);
    expect(run.mission_state?.progress.cancelled).toBe(1);
  });
});

// ---- waiting for a connector (Phase 6) --------------------------------------

describe('Phase E — waiting_for_connection lifecycle', () => {
  it('parks the mission in waiting_for_connection instead of an approval pause', () => {
    const { supervisor, sink: s } = begin();
    supervisor.beginRun();
    const settlement = supervisor.settle({
      run_status: 'blocked',
      results: [],
      reason: 'connection_required',
      // Approval and connection are different causes; connection wins.
      approval_required: true,
      connection_required: { request_ids: ['crq_1'] },
    });
    expect(settlement.outcome).toBe('awaiting_connection');
    expect(settlement.status).toBe('waiting_for_connection');
    expect(settlement.legacy_status).toBe('blocked');
    expect(supervisor.status).toBe('waiting_for_connection');
    expect(MISSION_LIFECYCLE_STATUSES).toContain('waiting_for_connection');
    expect(MISSION_TERMINAL_STATUSES).not.toContain('waiting_for_connection');
    expect(toLegacyMissionStatus('waiting_for_connection')).toBe('blocked');
    expect(s.events.map((e) => e.type)).toContain('mission_status_changed');
    // A parked mission can still be stopped by the user.
    expect(canTransitionMission('waiting_for_connection', 'cancelled')).toBe(true);
  });

  it('enters the state from the live run and leaves it only when the run resumes', () => {
    const { supervisor } = begin();
    supervisor.beginRun();
    supervisor.awaitingConnection([{ id: 'crq_9', connector_id: 'github' }]);
    expect(supervisor.status).toBe('waiting_for_connection');
    expect(canTransitionMission('waiting_for_connection', 'running')).toBe(true);
    expect(canTransitionMission('waiting_for_connection', 'completed')).toBe(false);
  });

  it('settling after the live run already parked does not re-transition (regression: live run_failed)', () => {
    const { supervisor } = begin();
    supervisor.beginRun();
    supervisor.awaitingConnection([{ id: 'crq_9', connector_id: 'github' }]);
    const settlement = supervisor.settle({
      run_status: 'blocked',
      results: [],
      reason: 'connection_required',
      connection_required: { request_ids: ['crq_9'] },
    });
    expect(settlement.outcome).toBe('awaiting_connection');
    expect(supervisor.status).toBe('waiting_for_connection');
  });

  it('ignores an empty request list (no invented request, no state change)', () => {
    const { supervisor } = begin();
    supervisor.beginRun();
    supervisor.awaitingConnection([]);
    expect(supervisor.status).toBe('running');
  });
});
