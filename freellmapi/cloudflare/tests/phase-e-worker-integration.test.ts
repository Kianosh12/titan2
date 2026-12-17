/**
 * Phase E — production integration for the team run.
 *
 * The real Worker handler is exercised end to end:
 *   Worker (/v1/team/run) → Mission Engine (Brief + Specification) → Planner →
 *   Phase D plan validation → Team Orchestrator → Mission Supervisor.
 *
 * Only the external model channel is a stand-in (a fake BridgeHub namespace,
 * the same seam the default-route tests use); every internal component —
 * registry, personas, planner, validator, orchestrator, supervisor, event bus —
 * is the production implementation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const MISSION = 'mission-worker-e';

const BRIEF = {
  mission_id: MISSION,
  version: 1,
  created_at: '2026-11-28T00:00:00.000Z',
  goal: 'Ship the rate limiter with tests',
  expected_outcomes: ['The limiter rejects over-limit requests'],
  constraints: ['No new dependencies'],
  non_goals: [],
  assumptions: [],
  open_questions: [],
  success_signals: ['Integration test is green'],
};

function spec(criterionVerification: 'manual' | 'test') {
  const criterion = (id: string, text: string) => ({ id, text, verification: criterionVerification });
  return {
    mission_id: MISSION,
    version: 1,
    created_at: '2026-11-28T00:00:00.000Z',
    requirements: [
      {
        id: 'REQ-limiter',
        statement: 'Reject over-limit requests',
        priority: 'must',
        goal_ref: 'goal',
        depends_on: [],
        constraints: ['No new dependencies'],
        source_refs: ['brief:goal'],
        acceptance_criteria: [criterion('REQ-limiter.AC-1', 'the limiter returns 429 after the limit')],
      },
      {
        id: 'REQ-tests',
        statement: 'Cover the limiter with a test',
        priority: 'must',
        goal_ref: 'outcome:1',
        depends_on: ['REQ-limiter'],
        constraints: [],
        source_refs: ['brief:outcome:1'],
        acceptance_criteria: [criterion('REQ-tests.AC-1', 'the limiter suite exists and passes')],
      },
    ],
  };
}

function plan(agentId = 'documentation_engineer') {
  return {
    objective: 'ship the limiter',
    mode: 'single_agent',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [
      {
        task_id: 't1',
        agent_id: agentId,
        objective: 'write the README section for the limiter',
        expected_output: 'a README section',
        depends_on: [],
        acceptance_criteria: ['a README section exists'],
        requirement_ids: ['REQ-limiter', 'REQ-tests'],
        acceptance_criterion_refs: ['REQ-limiter.AC-1', 'REQ-tests.AC-1'],
      },
    ],
  };
}

const DIRECT_PLAN = {
  objective: 'answer directly',
  mode: 'direct_response',
  direct_response: 'ZANBURAK',
  tasks: [],
  synthesis_agent: 'project_manager',
};

function fakeD1(): D1Database {
  return {
    prepare() {
      return {
        bind() {
          return {
            first: async () => null,
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ success: true }),
      };
    },
  } as unknown as D1Database;
}

/** BridgeHub stand-in: routes each forwarded prompt to a scripted reply. */
function fakeHub(prompts: string[], replies: { brief?: unknown; spec?: unknown; plan?: unknown; fallback?: string }) {
  const answer = (prompt: string): string => {
    if (prompt.includes('You are the Mission Analyst')) return JSON.stringify(replies.brief ?? BRIEF);
    if (prompt.includes('You are the Specification Engineer')) return JSON.stringify(replies.spec ?? spec('manual'));
    if (prompt.includes('You are the Task Planner')) return JSON.stringify(replies.plan ?? plan());
    if (prompt.includes('"verdict"') || prompt.includes('independent quality reviewer')) {
      return JSON.stringify({ verdict: 'approved', reasons: ['evidence holds'], corrections: [] });
    }
    return JSON.stringify({ final: replies.fallback ?? 'Delivered the limiter README section.' });
  };
  const stub = {
    fetch: async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { prompt?: string };
      const prompt = body.prompt ?? '';
      prompts.push(prompt);
      return Response.json({
        ok: true,
        text: answer(prompt),
        model: 'freepi:particle',
        usage: null,
        tool_calls: [],
        latency_ms: 1,
        channel: 'cli-bridge',
      });
    },
  };
  return { idFromName: () => 'primary', get: () => stub } as unknown as DurableObjectNamespace;
}

function teamRunRequest(body: Record<string, unknown>): Request {
  return new Request('https://worker.test/v1/team/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
    body: JSON.stringify(body),
  });
}

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

async function runTeam(
  body: Record<string, unknown>,
  replies: { brief?: unknown; spec?: unknown; plan?: unknown; fallback?: string },
): Promise<{ status: number; result: Record<string, unknown>; prompts: string[] }> {
  const worker = (await import('../src/worker')).default;
  const prompts: string[] = [];
  const res = await worker.fetch(teamRunRequest({ stream: false, ...body }), {
    DB: fakeD1(),
    UNIFIED_API_KEY: 'test-key',
    FREEPI_BRIDGE_HUB: fakeHub(prompts, replies),
  } as never);
  return { status: res.status, result: (await res.json()) as Record<string, unknown>, prompts };
}

describe('Phase E — Worker → Mission Engine → Planner → Gate → Orchestrator → Supervisor', () => {
  // A live FreePi round trip that queues behind another turn exceeds the 5 s
  // default; this asserts the prompts that travelled, not the latency.
  it('drives a specification-backed mission from Brief to a verified completion', async () => {
    const { status, result, prompts } = await runTeam({ request: 'ship the rate limiter with tests' }, {});

    expect(status).toBe(200);
    // Phase C ran in the production path: both documents came from the engine.
    const mission = result.mission as Record<string, any>;
    expect(mission.brief.goal).toBe(BRIEF.goal);
    expect(mission.specification.requirements[0].id).toBe('REQ-limiter');
    // Phase D gate accepted the plan.
    const validation = result.plan_validation as Record<string, any>;
    expect(validation.valid).toBe(true);
    // Supervisor settled the mission with the specification in hand.
    const state = result.mission_state as Record<string, any>;
    expect(state.status).toBe('completed');
    expect(state.progress.percent).toBe(100);
    expect(state.history.map((h: { to: string }) => h.to)).toEqual([
      'analyzing',
      'specifying',
      'planning',
      'validating',
      'ready',
      'running',
      'verifying',
      'completed',
    ]);
    expect(result.status).toBe('completed');

    // The Mission events carry the mission id and task id, on the one event bus.
    const events = result.events as Array<{ type: string; task_id?: string; data?: Record<string, unknown> }>;
    const types = events.map((e) => e.type);
    for (const required of [
      'mission_started',
      'mission_status_changed',
      'task_started',
      'task_completed',
      'verification_completed',
      'mission_completed',
    ]) {
      expect(types).toContain(required);
    }
    for (const event of events.filter((e) => e.type.startsWith('mission_'))) {
      expect(event.data?.mission_id).toBeTruthy();
    }
    // The Brief and Specification prompts really travelled the FreePi channel.
    expect(prompts.some((p) => p.includes('You are the Mission Analyst'))).toBe(true);
    expect(prompts.some((p) => p.includes('You are the Specification Engineer'))).toBe(true);
    expect(prompts.some((p) => p.includes('You are the Task Planner'))).toBe(true);
  }, 60_000);

  it('rejects an invalid plan before any specialist is called', async () => {
    const { status, result, prompts } = await runTeam(
      { request: 'ship the rate limiter with tests' },
      { plan: plan('ghost_engineer') },
    );

    expect(status).toBe(200);
    expect(result.status).toBe('failed');
    const validation = result.plan_validation as Record<string, any>;
    expect(validation.valid).toBe(false);
    expect((result.mission_state as Record<string, any>).status).toBe('failed');
    // The gate ran after Phase C and before execution: no specialist turn.
    expect(prompts.some((p) => p.includes('You are the Mission Analyst'))).toBe(true);
    expect(prompts.some((p) => p.includes('write the README section for the limiter'))).toBe(false);
    expect((result.task_results as unknown[]).length).toBe(0);
  });

  it('does not report completed for a direct answer that leaves must requirements unproven', async () => {
    // The planner answers directly instead of planning tasks; the supervisor
    // must refuse completion because no task covers the Specification.
    const { result } = await runTeam({ request: 'ship the rate limiter with tests' }, { plan: DIRECT_PLAN });

    expect(result.status).toBe('failed');
    expect(String(result.error)).toContain('verification refused completion');
    const state = result.mission_state as Record<string, any>;
    expect(state.status).toBe('failed');
    const types = (result.events as Array<{ type: string }>).map((e) => e.type);
    expect(types).not.toContain('mission_completed');
    expect(types).toContain('mission_failed');
  });

  it('never reports completed when a test-verified criterion has no execution evidence', async () => {
    // The reviewer approves, but the specialist only reasoned (no tool calls):
    // the `test` criterion is therefore unproven and the mission must fail.
    const { result } = await runTeam(
      { request: 'ship the rate limiter with tests' },
      { spec: spec('test') },
    );

    const state = result.mission_state as Record<string, any>;
    expect(state.status).toBe('failed');
    const verification = state.verification as Record<string, any>;
    const unverified = (verification.unverified_criteria as Array<{ criterion_id: string }>).map((c) => c.criterion_id);
    expect(unverified).toContain('REQ-limiter.AC-1');
    expect(unverified).toContain('REQ-tests.AC-1');
    const types = (result.events as Array<{ type: string }>).map((e) => e.type);
    expect(types).not.toContain('mission_completed');
    expect(types).toContain('mission_failed');
  });

  it('keeps the legacy specification-less path for mission:false', async () => {
    const { status, result, prompts } = await runTeam(
      { request: 'answer directly', mission: false },
      { plan: DIRECT_PLAN },
    );

    expect(status).toBe(200);
    expect(String((result.mission as Record<string, any> | undefined)?.brief ?? '')).not.toContain(BRIEF.goal);
    expect(prompts.some((p) => p.includes('You are the Mission Analyst'))).toBe(false);
    expect(prompts.some((p) => p.includes('You are the Specification Engineer'))).toBe(false);
    expect(prompts.some((p) => p.includes('You are the Task Planner'))).toBe(true);
    expect(JSON.stringify(result)).toContain('ZANBURAK');
  });
});
