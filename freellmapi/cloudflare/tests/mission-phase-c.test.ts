/**
 * Phase C — Mission Brief & Specification Engine.
 *
 * Covers the request-analysis stage (Brief), the specification stage (REQ ids,
 * priorities, goal links, acceptance criteria), the validation gate, and the
 * bounded behaviour on invalid model output. All model calls are scripted, so
 * the suite is deterministic: no network, no clock, no sleeps.
 */

import { describe, expect, it } from 'vitest';
import {
  contradictoryRequirementPairs,
  isMeasurableCriterion,
  requirementCoverage,
  unaddressedConstraints,
  uncoveredGoals,
  validateMissionDocuments,
  validateSpecification,
  type MissionBrief,
  type Specification,
} from '../src/agent-core/mission-contracts';
import { BriefGenerator } from '../src/agent-core/mission-analysis';
import { SpecificationGenerator } from '../src/agent-core/mission-specification';
import { MissionEngine, MissionPreparationError } from '../src/agent-core/mission-engine';
import { MissionGenerationError } from '../src/agent-core/mission-model';
import type { PlannerModelCaller } from '../src/agent-core/planner';
import type { ExecutionPlan } from '../src/agent-core/contracts';

const REQUEST = 'Add rate limiting to /v1/chat and cover it with tests; no new dependencies.';
const MISSION_ID = 'mission-test-1';
const FIXED_NOW = new Date('2026-11-28T00:00:00.000Z');

type Reply = string | Error | Record<string, unknown>;

/** Scripted gateway: routes by system prompt, with per-role reply sequences. */
function scriptedModel(replies: { brief?: Reply[]; spec?: Reply[]; planner?: Reply[] }) {
  const calls = { brief: [] as string[], spec: [] as string[], planner: [] as string[] };
  const counters = { brief: 0, spec: 0, planner: 0 };
  const take = (role: keyof typeof calls, system: string, user: string): Reply => {
    calls[role].push(user);
    const list = replies[role];
    if (!list || list.length === 0) throw new Error(`unscripted ${role} call: ${system.slice(0, 40)}`);
    const index = Math.min(counters[role], list.length - 1);
    counters[role] += 1;
    return list[index]!;
  };
  const model: PlannerModelCaller = {
    complete: async ({ system, user }) => {
      let reply: Reply;
      if (system.includes('Mission Analyst')) reply = take('brief', system, user);
      else if (system.includes('Specification Engineer')) reply = take('spec', system, user);
      else reply = take('planner', system, user);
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

const BRIEF_JSON = {
  goal: 'Add rate limiting to /v1/chat and cover it with tests',
  expected_outcomes: ['Automated tests cover the limiter'],
  constraints: ['No new dependencies'],
  non_goals: ['Rate limiting other endpoints'],
  assumptions: ['The existing counter store can back the limiter'],
  open_questions: [],
  success_signals: ['Requests beyond the limit receive 429'],
};

const BASE_REQUIREMENTS = [
  {
    id: 'REQ-chat-rate-limit',
    statement: 'Reject requests to /v1/chat beyond the configured window limit',
    priority: 'must',
    goal_ref: 'goal',
    depends_on: [] as string[],
    constraints: ['No new dependencies'],
    source_refs: ['request#1', 'brief:constraint:1'],
    acceptance_criteria: [
      {
        id: 'REQ-chat-rate-limit.AC-1',
        text: 'POST /v1/chat returns 429 after 10 requests per minute from one key',
        verification: 'test',
      },
    ],
  },
  {
    id: 'REQ-rate-limit-tests',
    statement: 'Cover the limiter with automated tests',
    priority: 'should',
    goal_ref: 'outcome:1',
    depends_on: ['REQ-chat-rate-limit'],
    constraints: ['No new dependencies'],
    source_refs: ['request#1', 'brief:outcome:2'],
    acceptance_criteria: [
      {
        id: 'REQ-rate-limit-tests.AC-1',
        text: 'vitest suite includes a case that observes the 429 response',
        verification: 'test',
      },
    ],
  },
];

function specJson(requirements: unknown[] = BASE_REQUIREMENTS) {
  return { requirements };
}

function briefGenerator(model: PlannerModelCaller, maxAttempts = 2) {
  return new BriefGenerator(model, { now: () => FIXED_NOW, maxAttempts });
}

function specGenerator(model: PlannerModelCaller, maxAttempts = 2) {
  return new SpecificationGenerator(model, { now: () => FIXED_NOW, maxAttempts });
}

function briefOf(overrides: Partial<MissionBrief> = {}): MissionBrief {
  return {
    mission_id: MISSION_ID,
    version: 1,
    goal: BRIEF_JSON.goal,
    constraints: BRIEF_JSON.constraints,
    non_goals: BRIEF_JSON.non_goals,
    success_signals: BRIEF_JSON.success_signals,
    created_at: FIXED_NOW.toISOString(),
    expected_outcomes: BRIEF_JSON.expected_outcomes,
    assumptions: BRIEF_JSON.assumptions,
    open_questions: [],
    ...overrides,
  };
}

function specOf(requirements: unknown[] = BASE_REQUIREMENTS): Specification {
  return {
    mission_id: MISSION_ID,
    version: 1,
    created_at: FIXED_NOW.toISOString(),
    requirements: requirements as Specification['requirements'],
  };
}

describe('mission analysis — brief generation', () => {
  it('turns a simple request into a structured brief with the goal preserved', async () => {
    const { model, calls } = scriptedModel({ brief: [BRIEF_JSON] });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });

    expect(result.brief.goal).toBe(BRIEF_JSON.goal);
    expect(result.brief.expected_outcomes).toEqual(BRIEF_JSON.expected_outcomes);
    expect(result.brief.constraints).toEqual(['No new dependencies']);
    expect(result.brief.non_goals).toEqual(['Rate limiting other endpoints']);
    expect(result.brief.assumptions).toEqual(['The existing counter store can back the limiter']);
    expect(result.brief.open_questions).toEqual([]);
    expect(result.brief.mission_id).toBe(MISSION_ID);
    expect(result.brief.created_at).toBe(FIXED_NOW.toISOString());
    expect(result.generation.attempts).toBe(1);
    expect(calls.brief[0]).toContain(REQUEST);
  });

  it('handles a short conversational request without inventing assumptions', async () => {
    const { model } = scriptedModel({
      brief: [{ goal: 'Explain why water is H2O', expected_outcomes: [], constraints: [], non_goals: [], assumptions: [], open_questions: [], success_signals: [] }],
    });
    const result = await briefGenerator(model).generate('why is water H2O?', { mission_id: MISSION_ID });
    expect(result.brief.goal).toContain('water');
    expect(result.brief.assumptions).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('keeps an ambiguity that would change execution as an open question', async () => {
    const { model } = scriptedModel({
      brief: [{ ...BRIEF_JSON, open_questions: ['Which window limit applies: 10/min or 100/hour?'] }],
    });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });
    expect(result.brief.open_questions).toEqual(['Which window limit applies: 10/min or 100/hour?']);
    expect(result.warnings.join(' ')).toMatch(/open question/);
  });

  it('records a non-essential ambiguity as a revisable assumption instead of a question', async () => {
    const { model } = scriptedModel({ brief: [{ ...BRIEF_JSON, assumptions: ['The limiter uses in-memory counters'] }] });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });
    expect(result.brief.open_questions).toEqual([]);
    expect(result.brief.assumptions).toEqual(['The limiter uses in-memory counters']);
    expect(result.warnings.join(' ')).not.toMatch(/open question/);
  });

  it('flags a goal that shares no wording with the request as possibly invented', async () => {
    const { model } = scriptedModel({ brief: [{ ...BRIEF_JSON, goal: 'Write a haiku about latency' }] });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });
    expect(result.warnings.join(' ')).toMatch(/shares no wording/);
  });

  it('retries once on an invalid brief and succeeds with the corrected answer', async () => {
    const { model, calls } = scriptedModel({ brief: [{ goal: '' }, BRIEF_JSON] });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });
    expect(result.generation.attempts).toBe(2);
    expect(calls.brief).toHaveLength(2);
    expect(calls.brief[1]).toContain('Your previous answer was rejected');
    expect(result.brief.goal).toBe(BRIEF_JSON.goal);
  });

  it('fails loudly when the model never returns a valid brief', async () => {
    const { model } = scriptedModel({ brief: ['not json', { goal: 42 }] });
    await expect(briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID })).rejects.toBeInstanceOf(MissionGenerationError);
  });

  it('retries a transport failure and reports the real attempt count', async () => {
    const { model } = scriptedModel({ brief: [new Error('gateway timeout'), BRIEF_JSON] });
    const result = await briefGenerator(model).generate(REQUEST, { mission_id: MISSION_ID });
    expect(result.generation.attempts).toBe(2);
  });
});

describe('specification generation', () => {
  it('produces requirements with stable ids, priorities, goal links and measurable criteria', async () => {
    const { model, calls } = scriptedModel({ spec: [specJson()] });
    const result = await specGenerator(model).generate(briefOf(), {});

    expect(result.specification.mission_id).toBe(MISSION_ID);
    expect(result.specification.requirements.map((r) => r.id)).toEqual(['REQ-chat-rate-limit', 'REQ-rate-limit-tests']);
    expect(result.specification.requirements[0]!.priority).toBe('must');
    expect(result.specification.requirements[1]!.goal_ref).toBe('outcome:1');
    expect(result.specification.requirements[0]!.acceptance_criteria[0]!.id).toBe('REQ-chat-rate-limit.AC-1');
    expect(result.generation.attempts).toBe(1);
    expect(calls.spec[0]).toContain(BRIEF_JSON.goal);
  });

  it('accepts a single-string source_refs as the one-element list it means', async () => {
    // The live Agent Pro mission failed all three specification attempts on
    // `source_refs must be an array of strings` and fell back to legacy
    // planning. A scalar carries the same provenance; only its shape is wrong.
    const scalar = specJson([
      { ...BASE_REQUIREMENTS[0], source_refs: 'request#1', constraints: 'No new dependencies' },
      { ...BASE_REQUIREMENTS[1], depends_on: 'REQ-chat-rate-limit' },
    ]);
    const { model } = scriptedModel({ spec: [scalar] });
    const result = await specGenerator(model).generate(briefOf(), {});
    expect(result.generation.attempts).toBe(1);
    expect(result.specification.requirements[0]!.source_refs).toEqual(['request#1']);
    expect(result.specification.requirements[0]!.constraints).toEqual(['No new dependencies']);
    expect(result.specification.requirements[1]!.depends_on).toEqual(['REQ-chat-rate-limit']);
  });

  it('still rejects a requirement with no provenance at all', async () => {
    const { source_refs: _omitted, ...withoutRefs } = BASE_REQUIREMENTS[0] as Record<string, unknown>;
    const noRefs = specJson([withoutRefs, BASE_REQUIREMENTS[1]]);
    const { model } = scriptedModel({ spec: [noRefs] });
    await expect(specGenerator(model).generate(briefOf(), {})).rejects.toBeInstanceOf(MissionGenerationError);
  });

  it('rejects a requirement without an acceptance criterion and retries', async () => {
    const broken = specJson([
      { ...BASE_REQUIREMENTS[0], acceptance_criteria: [] },
      BASE_REQUIREMENTS[1],
    ]);
    const { model, calls } = scriptedModel({ spec: [broken, specJson()] });
    const result = await specGenerator(model).generate(briefOf(), {});
    expect(result.generation.attempts).toBe(2);
    expect(calls.spec[1]).toContain('no acceptance criterion');
  });

  it('rejects a non-measurable criterion ("it works correctly")', async () => {
    const broken = specJson([
      { ...BASE_REQUIREMENTS[0], acceptance_criteria: [{ id: 'REQ-chat-rate-limit.AC-1', text: 'it works correctly', verification: 'test' }] },
      BASE_REQUIREMENTS[1],
    ]);
    const { model } = scriptedModel({ spec: [broken, specJson()] });
    await specGenerator(model).generate(briefOf(), {});
    const gate = validateSpecification(specOf([
      { ...BASE_REQUIREMENTS[0], acceptance_criteria: [{ id: 'REQ-chat-rate-limit.AC-1', text: 'it works correctly', verification: 'test' }] },
      BASE_REQUIREMENTS[1],
    ]));
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.error).toMatch(/not measurable/);
  });

  it('rejects duplicate requirement ids', async () => {
    const gate = validateSpecification(specOf([BASE_REQUIREMENTS[0], BASE_REQUIREMENTS[0], BASE_REQUIREMENTS[1]]));
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.error).toMatch(/Duplicate requirement id/);
  });

  it('rejects contradictory requirements', () => {
    const contradictions = specOf([
      {
        ...BASE_REQUIREMENTS[0],
        id: 'REQ-cache-on',
        statement: 'The limiter must cache counters between requests',
        goal_ref: 'goal',
        acceptance_criteria: [{ id: 'REQ-cache-on.AC-1', text: 'The limiter reuses a counter written by the previous request', verification: 'test' }],
      },
      {
        ...BASE_REQUIREMENTS[1],
        id: 'REQ-cache-off',
        statement: 'The limiter must not cache counters between requests',
        goal_ref: 'outcome:1',
        depends_on: [],
        acceptance_criteria: [{ id: 'REQ-cache-off.AC-1', text: 'Each request reads the counter from storage, not memory', verification: 'test' }],
      },
    ]);
    const gate = validateMissionDocuments(briefOf(), contradictions);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reasons.join(' ')).toMatch(/contradict/);
    expect(contradictoryRequirementPairs(specOf([BASE_REQUIREMENTS[0], BASE_REQUIREMENTS[1]]))).toEqual([]);
  });

  it('rejects a specification that leaves a brief goal uncovered', async () => {
    const onlyOutcome = [{ ...BASE_REQUIREMENTS[1], depends_on: [] }];
    const gate = validateMissionDocuments(briefOf(), specOf(onlyOutcome)); // only outcome:1
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reasons.join(' ')).toMatch(/goal 'goal' is not covered/);
    expect(uncoveredGoals(briefOf(), specOf(onlyOutcome))).toEqual(['goal']);
  });

  it('names the uncovered expected outcome in the repair prompt and recovers on the retry', async () => {
    const brief = briefOf({ expected_outcomes: ['Automated tests cover the limiter', 'Operators can see current limit usage'] });
    const missing = specJson([BASE_REQUIREMENTS[0]!]); // covers 'goal' only, no outcome:1/outcome:2
    const repaired = briefOf({ expected_outcomes: brief.expected_outcomes });
    const { model, calls } = scriptedModel({
      spec: [
        missing,
        {
          requirements: [
            BASE_REQUIREMENTS[0]!,
            { ...BASE_REQUIREMENTS[0], id: 'REQ-usage-endpoint', goal_ref: 'outcome:2', depends_on: [], acceptance_criteria: [{ id: 'REQ-usage-endpoint.AC-1', text: 'GET /v1/rate-limit/usage returns the current window count', verification: 'test' }] },
            { ...BASE_REQUIREMENTS[1], id: 'REQ-tests', goal_ref: 'outcome:1', depends_on: [], acceptance_criteria: [{ id: 'REQ-tests.AC-1', text: 'The test suite asserts a 429 response after the limit', verification: 'test' }] },
          ],
        },
      ],
    });
    const result = await specGenerator(model).generate(repaired, {});
    expect(result.generation.attempts).toBe(2);
    expect(calls.spec[1]).toContain("goal 'outcome:1' is not covered");
    expect(calls.spec[1]).toContain('outcome:1 = Automated tests cover the limiter');
    expect(calls.spec[1]).toContain('outcome:2 = Operators can see current limit usage');
    expect(result.specification.requirements.map((r) => r.goal_ref)).toEqual(['goal', 'outcome:2', 'outcome:1']);
  });

  it('rejects a dependency on a requirement the specification does not define', () => {
    const gate = validateSpecification(specOf([{ ...BASE_REQUIREMENTS[0], depends_on: ['REQ-ghost'] }, BASE_REQUIREMENTS[1]]));
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.error).toMatch(/unknown requirement 'REQ-ghost'/);
  });

  it('rejects a requirement that records none of the brief constraints', () => {
    const withoutConstraints = specOf([
      { ...BASE_REQUIREMENTS[0], constraints: [] },
      { ...BASE_REQUIREMENTS[1], constraints: [] },
    ]);
    expect(unaddressedConstraints(briefOf(), withoutConstraints)).toEqual(['No new dependencies']);
    const gate = validateMissionDocuments(briefOf(), withoutConstraints);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reasons.join(' ')).toMatch(/constraint is not recorded/);
  });

  it('fails the whole generation when no valid specification can be produced', async () => {
    const broken = specJson([{ ...BASE_REQUIREMENTS[0], acceptance_criteria: [] }]);
    const { model } = scriptedModel({ spec: [broken, broken] });
    await expect(specGenerator(model).generate(briefOf(), {})).rejects.toBeInstanceOf(MissionGenerationError);
  });
});

describe('validation primitives', () => {
  it('measures criteria by observable outcome, not by wording alone', () => {
    expect(isMeasurableCriterion('POST /v1/chat returns 429 after 10 requests')).toBe(true);
    expect(isMeasurableCriterion('works correctly under 100 concurrent users')).toBe(true);
    expect(isMeasurableCriterion('it works correctly')).toBe(false);
    expect(isMeasurableCriterion('the system works properly')).toBe(false);
    expect(isMeasurableCriterion('ok')).toBe(false);
    expect(isMeasurableCriterion('به‌درستی کار می‌کند')).toBe(false);
    expect(isMeasurableCriterion('بعد از ۱۰ درخواست کد ۴۲۹ برگردانده می‌شود')).toBe(true);
  });

  it('reports requirement coverage and unknown claims from a plan', () => {
    const plan: ExecutionPlan = {
      objective: 'rate limit',
      mode: 'single_agent',
      direct_response: null,
      synthesis_agent: 'project_manager',
      tasks: [
        {
          task_id: 't1',
          agent_id: 'backend_engineer',
          objective: 'add limiter',
          depends_on: [],
          acceptance_criteria: ['429 observed'],
          required_tools: [],
          expected_output: 'a limiter that returns 429',
          requirement_ids: ['REQ-chat-rate-limit', 'REQ-not-in-spec'],
        } as ExecutionPlan['tasks'][number],
      ],
    };
    const coverage = requirementCoverage(plan, specOf());
    expect(coverage.covered).toEqual(['REQ-chat-rate-limit']);
    expect(coverage.uncovered).toEqual(['REQ-rate-limit-tests']);
    expect(coverage.unknown).toEqual(['REQ-not-in-spec']);
  });
});

describe('mission engine', () => {
  it('runs Request → Brief → Specification with one validated document pair', async () => {
    const { model, calls } = scriptedModel({ brief: [BRIEF_JSON], spec: [specJson()] });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const prepared = await engine.prepare(REQUEST);

    expect(prepared.mission_id).toBe(MISSION_ID);
    expect(prepared.brief.goal).toBe(BRIEF_JSON.goal);
    expect(prepared.specification.requirements).toHaveLength(2);
    expect(prepared.usage.prompt_tokens).toBe(20);
    expect(calls.brief).toHaveLength(1);
    expect(calls.spec).toHaveLength(1);
  });

  it('refuses to prepare documents when the specification fails validation', async () => {
    const broken = specJson([{ ...BASE_REQUIREMENTS[1], depends_on: [] }]); // primary goal uncovered
    const { model } = scriptedModel({ brief: [BRIEF_JSON], spec: [broken, broken] });
    const engine = new MissionEngine(model, { now: () => FIXED_NOW, missionId: () => MISSION_ID });
    const err = await engine.prepare(REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MissionPreparationError);
    if (err instanceof MissionPreparationError) {
      expect(err.stage).toBe('specification');
      expect(err.brief?.goal).toBe(BRIEF_JSON.goal);
      expect(err.reasons.join(' ')).toMatch(/not covered/);
    }
  });
});
