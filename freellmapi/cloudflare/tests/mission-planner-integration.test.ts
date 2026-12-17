/**
 * Phase C integration — the real path Request → Brief → Specification →
 * Validation → existing Task Planner, plus the bounded Supervisor wiring.
 *
 * The planner is the real TaskPlanner; only the model gateway is scripted. The
 * tests assert what the planner actually received (requirement ids in its user
 * message) and what the plan claims back (requirement_coverage).
 */

import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TaskPlanner } from '../src/agent-core/planner';
import { MissionEngine } from '../src/agent-core/mission-engine';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { PlannerModelCaller } from '../src/agent-core/planner';
import type { AgentEvent } from '../src/agent-core/events';

const REQUEST = 'Add rate limiting to /v1/chat and cover it with tests; no new dependencies.';
const MISSION_ID = 'mission-integration-1';
const FIXED_NOW = new Date('2026-11-28T00:00:00.000Z');

const BRIEF_JSON = {
  goal: 'Add rate limiting to /v1/chat and cover it with tests',
  expected_outcomes: ['Automated tests cover the limiter'],
  constraints: ['No new dependencies'],
  non_goals: ['Rate limiting other endpoints'],
  assumptions: ['The existing counter store can back the limiter'],
  open_questions: [],
  success_signals: ['Requests beyond the limit receive 429'],
};

const REQUIREMENTS = [
  {
    id: 'REQ-chat-rate-limit',
    statement: 'Reject requests to /v1/chat beyond the configured window limit',
    priority: 'must',
    goal_ref: 'goal',
    depends_on: [],
    constraints: ['No new dependencies'],
    source_refs: ['request#1'],
    acceptance_criteria: [
      { id: 'REQ-chat-rate-limit.AC-1', text: 'POST /v1/chat returns 429 after 10 requests per minute from one key', verification: 'test' },
    ],
  },
  {
    id: 'REQ-rate-limit-tests',
    statement: 'Cover the limiter with automated tests',
    priority: 'should',
    goal_ref: 'outcome:1',
    depends_on: ['REQ-chat-rate-limit'],
    constraints: ['No new dependencies'],
    source_refs: ['brief:outcome:2'],
    acceptance_criteria: [
      { id: 'REQ-rate-limit-tests.AC-1', text: 'vitest suite includes a case that observes the 429 response', verification: 'test' },
    ],
  },
];

/**
 * The single requirement a conversational brief yields. Its shape is the one
 * `validateSpecification` accepts (REQ-<slug> id, source_refs, a measurable
 * criterion with a declared verification); `manual` is the honest verification
 * for an answer, because there is no test or artifact behind it.
 */
const CONVERSATIONAL_REQUIREMENT = {
  id: 'REQ-answer-question',
  statement: 'Answer the user question in the response itself',
  priority: 'must',
  goal_ref: 'goal',
  depends_on: [],
  constraints: [],
  source_refs: ['request#1'],
  acceptance_criteria: [
    { id: 'REQ-answer-question.AC-1', text: 'The reply contains the numeric answer 84', verification: 'manual' },
  ],
};

/**
 * A conversational brief is answer-only by contract: no expected outcomes and
 * no constraints (see `isConversationalBrief`). A constraint is not cosmetic —
 * the Specification has to trace every one of them, so it makes the brief work.
 */
const CONVERSATIONAL_BRIEF = {
  goal: 'Answer what 42 times 2 is',
  expected_outcomes: [],
  constraints: [],
  non_goals: [],
  assumptions: [],
  open_questions: [],
  success_signals: [],
};

/**
 * The same question, but specified with a criterion that only real execution
 * can prove; an answer alone can never satisfy it.
 */
const EXECUTED_REQUIREMENT = {
  ...CONVERSATIONAL_REQUIREMENT,
  acceptance_criteria: [
    { id: 'REQ-answer-question.AC-1', text: 'vitest reports a passing case that prints 84', verification: 'test' },
  ],
};

type Reply = string | Error | Record<string, unknown>;

function scriptedModel(replies: { brief?: Reply[]; spec?: Reply[]; planner?: Reply[] }) {
  const calls = { brief: [] as string[], spec: [] as string[], planner: [] as string[] };
  const counters = { brief: 0, spec: 0, planner: 0 };
  const take = (role: keyof typeof calls, user: string): Reply => {
    calls[role].push(user);
    const list = replies[role];
    if (!list || list.length === 0) throw new Error(`unscripted ${role} call`);
    const index = Math.min(counters[role], list.length - 1);
    counters[role] += 1;
    return list[index]!;
  };
  const model: PlannerModelCaller = {
    complete: async ({ system, user }) => {
      let reply: Reply;
      if (system.includes('Mission Analyst')) reply = take('brief', user);
      else if (system.includes('Specification Engineer')) reply = take('spec', user);
      else reply = take('planner', user);
      if (reply instanceof Error) throw reply;
      return {
        content: typeof reply === 'string' ? reply : JSON.stringify(reply),
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
      };
    },
  };
  return { model, calls };
}

function planJson(requirementIds: string[] | null): Record<string, unknown> {
  return {
    objective: 'Add rate limiting to /v1/chat with tests',
    mode: 'single_agent',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [
      {
        task_id: 't1',
        agent_id: 'qa_engineer',
        objective: 'add and verify the /v1/chat limiter',
        depends_on: [],
        acceptance_criteria: ['POST /v1/chat returns 429 after 10 requests per minute'],
        required_tools: [],
        ...(requirementIds ? { requirement_ids: requirementIds } : {}),
      },
    ],
  };
}

function registry(): AgentRegistry {
  const agents = new AgentRegistry();
  for (const p of defaultProfiles()) agents.register(p);
  return agents;
}

describe('Phase C → existing planner', () => {
  it('passes the validated specification to the real planner and keeps requirement ids traceable', async () => {
    const { model, calls } = scriptedModel({
      brief: [BRIEF_JSON],
      spec: [{ requirements: REQUIREMENTS }],
      planner: [planJson(['REQ-chat-rate-limit', 'REQ-rate-limit-tests'])],
    });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const prepared = await engine.prepare(REQUEST);

    const planner = new TaskPlanner(registry(), model);
    const decision = await planner.plan(REQUEST, null, {
      allowFallback: true,
      brief: prepared.brief,
      specification: prepared.specification,
    });

    // The planner genuinely received the specification.
    const plannerPrompt = calls.planner[0]!;
    expect(plannerPrompt).toContain('Mission specification (validated)');
    expect(plannerPrompt).toContain('REQ-chat-rate-limit');
    expect(plannerPrompt).toContain('REQ-rate-limit-tests');
    expect(plannerPrompt).toContain('No new dependencies');
    expect(plannerPrompt).toContain('Map every executable requirement to at least one task');

    // …and its plan claims them back.
    expect(decision.plan.tasks[0]!.requirement_ids).toEqual(['REQ-chat-rate-limit', 'REQ-rate-limit-tests']);
    expect(decision.requirement_coverage).toEqual({
      covered: ['REQ-chat-rate-limit', 'REQ-rate-limit-tests'],
      uncovered: [],
      unknown: [],
    });
  });

  it('reports executable requirements the plan left uncovered instead of hiding them', async () => {
    const { model } = scriptedModel({
      brief: [BRIEF_JSON],
      spec: [{ requirements: REQUIREMENTS }],
      planner: [planJson(['REQ-chat-rate-limit'])],
    });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const prepared = await engine.prepare(REQUEST);
    const decision = await new TaskPlanner(registry(), model).plan(REQUEST, null, {
      allowFallback: true,
      brief: prepared.brief,
      specification: prepared.specification,
    });
    expect(decision.requirement_coverage?.uncovered).toEqual(['REQ-rate-limit-tests']);
  });

  it('keeps the legacy planner path byte-for-byte when no specification is supplied', async () => {
    const plan = planJson(null);
    plan.tasks = [];
    plan.mode = 'direct_response';
    plan.direct_response = 'Rate limiting is configured in the gateway.';
    const { model, calls } = scriptedModel({ planner: [plan] });
    const decision = await new TaskPlanner(registry(), model).plan('how do I rate limit?', null, { allowFallback: true });
    expect(calls.planner[0]).not.toContain('Mission specification');
    expect(decision.plan.mode).toBe('direct_response');
    expect(decision.requirement_coverage).toBeUndefined();
  });
});

function setupOrchestrator(
  model: PlannerModelCaller,
  missionEngine: MissionEngine | undefined,
  extra: { supervisor?: { agents?: never } } = {},
) {
  const agents = registry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) prompts.register(p);
  const specialist: SpecialistCaller = {
    call: async () => {
      throw new Error('no specialist may run in a direct_response integration test');
    },
  };
  return new TeamOrchestrator(agents, prompts, {
    db: {} as never,
    env: {} as never,
    request: REQUEST,
    requestedModel: null,
    specialistCaller: specialist,
    plannerModel: model,
    missionEngine,
    ...(extra.supervisor ? { supervisor: extra.supervisor } : {}),
    budget: { max_model_calls: 10, max_total_tokens: 100000, max_duration_ms: 60000, max_concurrency: 1, max_retries_per_task: 0, max_correction_cycles: 0 },
  });
}

function directAnswer(): Record<string, unknown> {
  return {
    objective: REQUEST,
    mode: 'direct_response',
    direct_response: 'Rate limiting is already documented; no code change is needed.',
    synthesis_agent: 'project_manager',
    tasks: [],
  };
}

describe('Phase C → team orchestrator wiring', () => {
  it('emits brief/specification events and exposes the documents the planner used', async () => {
    const { model } = scriptedModel({ brief: [BRIEF_JSON], spec: [{ requirements: REQUIREMENTS }], planner: [directAnswer()] });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const result = await setupOrchestrator(model, engine).run();

    const types = result.events.map((e: AgentEvent) => e.type);
    expect(types).toEqual(
      expect.arrayContaining(['brief_created', 'brief_validated', 'spec_created', 'spec_validated', 'planning_started']),
    );
    // Mission events arrive before planning starts.
    expect(types.indexOf('spec_validated')).toBeLessThan(types.indexOf('planning_started'));
    expect(result.status).toBe('completed');
    expect(result.summary).toContain('Rate limiting is already documented');
    expect(result.mission?.mission_id).toBe(MISSION_ID);
    expect(result.mission?.brief?.goal).toBe(BRIEF_JSON.goal);
    expect(result.mission?.specification?.requirements).toHaveLength(2);
    expect(result.mission?.error).toBeNull();

    const specEvent = result.events.find((e) => e.type === 'spec_validated')!;
    expect(specEvent.data).toMatchObject({ mission_id: MISSION_ID, valid: true, requirements: 2 });
  });

  it('refuses a direct answer as evidence for a criterion that needs execution', async () => {
    // `constraints` alone do not make a brief a work brief, so the answer is
    // accepted as the delivery — but a `test` criterion still needs a real run.
    const { model } = scriptedModel({
      brief: [CONVERSATIONAL_BRIEF],
      spec: [{ requirements: [EXECUTED_REQUIREMENT] }],
      planner: [directAnswer()],
    });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const result = await setupOrchestrator(model, engine, { supervisor: {} }).run();

    expect(result.mission?.error).toBeNull();
    expect(result.status).toBe('failed');
    expect(result.mission_state?.status).toBe('failed');
    const evidence = result.mission_state?.verification;
    expect(evidence?.criteria?.[0]?.verified).toBe(false);
    expect(evidence?.criteria?.[0]?.reason).toContain('execution evidence');
  });

  it('completes a conversational direct answer, whose brief has nothing to execute', async () => {
    const conversationalBrief = {
      goal: 'Answer what 42 times 2 is',
      expected_outcomes: [],
      constraints: [],
      non_goals: [],
      assumptions: [],
      open_questions: [],
      success_signals: [],
    };
    const { model } = scriptedModel({
      brief: [conversationalBrief],
      spec: [{ requirements: [CONVERSATIONAL_REQUIREMENT] }],
      planner: [directAnswer()],
    });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const result = await setupOrchestrator(model, engine, { supervisor: {} }).run();

    expect(result.status).toBe('completed');
    expect(result.mission?.error).toBeNull();
    expect(result.mission_state?.status).toBe('completed');
    const evidence = result.mission_state?.verification;
    expect(evidence?.reasons ?? []).toEqual([]);
    expect(evidence?.criteria?.[0]?.reason).toContain('direct_response');
  });

  it('still refuses a direct answer for a work brief with expected outcomes', async () => {
    const { model } = scriptedModel({ brief: [BRIEF_JSON], spec: [{ requirements: REQUIREMENTS }], planner: [directAnswer()] });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const result = await setupOrchestrator(model, engine, { supervisor: {} }).run();

    console.log('DBG', JSON.stringify({e: result.mission?.error, st: result.status, ms: result.mission_state?.status, v: result.mission_state?.verification}, null, 1));
    expect(result.status).toBe('failed');
    expect(result.mission_state?.status).toBe('failed');
    expect(result.mission_state?.verification?.criteria?.every((c) => !c.verified)).toBe(true);
  });

  it('keeps the legacy planning path when Phase C fails, and records why', async () => {
    const { model } = scriptedModel({
      brief: [{ goal: '' }, { goal: '' }],
      planner: [directAnswer()],
    });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const result = await setupOrchestrator(model, engine).run();

    const types = result.events.map((e: AgentEvent) => e.type);
    expect(types).toContain('spec_validation_failed');
    expect(types).not.toContain('spec_validated');
    expect(result.status).toBe('completed');
    expect(result.mission?.specification).toBeNull();
    expect(result.mission?.error).toContain('brief');
    const failed = result.events.find((e) => e.type === 'spec_validation_failed')!;
    expect(failed.data).toMatchObject({ stage: 'brief' });
  });

  it('never runs mission analysis without a wired engine (legacy requests unchanged)', async () => {
    const { model, calls } = scriptedModel({ planner: [directAnswer()] });
    const result = await setupOrchestrator(model, undefined).run();
    expect(result.mission).toBeNull();
    expect(calls.brief).toHaveLength(0);
    expect(calls.spec).toHaveLength(0);
    expect(result.events.map((e) => e.type)).not.toContain('brief_created');
  });
});
