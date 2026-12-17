/**
 * Test B — independent cognitive cycles wired to a mission.
 *
 * Runs the real Library cycle (ten stages, authority gate, trace) for the
 * central brain and two team brains through the Worker adapters, with a model
 * port that answers like the mission's planner model. What is pinned: distinct
 * cycle identities, per-cycle state, traceable input/output per brain, the
 * central brain consuming real team results, and no duplicated cycle on replay.
 */
import { describe, expect, it } from 'vitest';
import type { MissionDefinition } from '../../../neuromesh/src/contracts/mission.js';
import { CONTRACT_VERSION } from '../../../neuromesh/src/version.js';
import { runMissionCognition, type CognitionEvent } from '../src/neuromesh/cognitive/mission-cognition.js';

const NOW = '2026-12-09T00:00:00.000Z';

function mission(overrides: Partial<MissionDefinition> = {}): MissionDefinition {
  return {
    mission_id: 'msn_cognitive_test',
    contract_version: CONTRACT_VERSION,
    version: '1.0.0',
    title: 'Review the runtime path',
    objective: 'Identify the files that carry a mission from the Worker to the bridge and summarise the path.',
    constraints: ['read-only investigation'],
    ownership: { brain_id: 'brn_central' as never },
    priority: 'normal',
    budget: {
      max_tokens: 4000,
      max_cost_units: 20,
      max_wall_ms: 120000,
      max_tool_calls: 8,
      max_agents: 3,
      max_retries: 1,
    },
    criteria: [
      {
        criterion_id: 'path_named',
        description: 'The runtime path is named with its files',
        measure: 'binary',
        threshold: 1,
        weight: 1,
        required_evidence: 'verified',
      },
    ],
    ...overrides,
  } as MissionDefinition;
}

const CENTRAL_REPLY = {
  intent: 'name the mission runtime path',
  facts: ['the mission runs through the worker and the bridge'],
  unknowns: ['which bridge version the runtime uses'],
  concepts: ['mission runtime', 'bridge'],
  conflicts: [],
  hypotheses: [{ statement: 'the path is worker → orchestrator → bridge', assumptions: [], uncertainty: 0.2 }],
  steps: [
    {
      action: 'list the runtime entry points',
      expected_outcome: 'the entry points are listed',
      verification: 'each entry point is cited with its file',
    },
  ],
  risks: [],
  team_activations: [
    { team: 'quality', focus: 'check the verification gates on the path' },
    { team: 'backend', focus: 'name the worker route that starts a mission' },
    { team: 'unknown-team', focus: 'should be rejected' },
  ],
  rationale: 'the mission is a read-only review of an existing path',
};

const TEAM_REPLY = {
  intent: 'scope the team contribution',
  facts: ['the team owns its domain checks'],
  unknowns: [],
  concepts: ['team scope'],
  conflicts: [],
  hypotheses: [{ statement: 'the team can answer from the code', assumptions: [], uncertainty: 0.3 }],
  steps: [
    {
      action: 'collect the domain facts',
      expected_outcome: 'domain facts are collected',
      verification: 'each fact names its file',
    },
  ],
  risks: [],
  team_activations: [],
  rationale: 'work stays inside the team domain',
};

function stubModel(calls: { system: string; user: string }[] = []) {
  return {
    async complete(opts: { system: string; user: string; requestedModel: string | null }) {
      calls.push({ system: opts.system, user: opts.user });
      const central = opts.system.includes('central brain');
      return {
        content: `\`\`\`json\n${JSON.stringify(central ? CENTRAL_REPLY : TEAM_REPLY)}\n\`\`\``,
        model_id: central ? 'freepi-cli:particle' : 'freepi-cli:particle',
        platform: 'freepi:particle',
      };
    },
  };
}

async function run(options: { generation?: string; existing?: Set<string>; model?: ReturnType<typeof stubModel> } = {}) {
  const events: CognitionEvent[] = [];
  const result = await runMissionCognition({
    mission: mission(),
    model: options.model ?? stubModel(),
    generation: options.generation ?? 'run1',
    now: () => NOW,
    emit: (event) => {
      events.push(event);
    },
    ...(options.existing ? { existing_cycle_ids: options.existing } : {}),
  });
  return { result, events };
}

describe('mission cognition', () => {
  it('runs the central brain and exactly the activated team brains', async () => {
    const { result, events } = await run();
    expect(result.applied).toBe(true);
    const completed = events.filter((event) => event.kind === 'cognition.cycle.completed');
    expect(completed).toHaveLength(3);
    expect(result.cycles.map((cycle) => cycle.brain_id)).toEqual([
      'brn_central',
      'brn_team_quality',
      'brn_team_backend',
    ]);
    const rejected = events.find((event) => event.kind === 'cognition.activation_rejected');
    expect(rejected?.payload.rejected).toEqual(['unknown-team']);
  });

  it('gives every brain a distinct cycle id and its own state', async () => {
    const { result } = await run();
    const ids = result.cycles.map((cycle) => cycle.cycle_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.includes('msn_cognitive_test'))).toBe(true);
    for (const cycle of result.cycles) {
      expect(cycle.plan_id).toContain(cycle.brain_id.replace(/^brn_/, ''));
      expect(cycle.evaluation?.verdict).toBe('pass');
    }
  });

  it('records traceable input, output and the central brain consuming team results', async () => {
    const { result, events } = await run();
    const started = events.filter((event) => event.kind === 'cognition.cycle.started');
    expect(started.map((event) => event.payload.brain_id)).toEqual([
      'brn_central',
      'brn_team_quality',
      'brn_team_backend',
    ]);
    const briefs = events.filter((event) => event.kind === 'cognition.team_brief');
    expect(briefs).toHaveLength(2);
    const completed = events.filter((event) => event.kind === 'cognition.cycle.completed');
    for (const event of completed) {
      expect(event.payload.cycle_id).toBeTypeOf('string');
      expect(event.payload.model).toMatchObject({ platform: 'freepi:particle' });
      expect(event.payload.evaluation).toMatchObject({ verdict: 'pass' });
    }
    expect(result.strategy).toContain('Mission strategy (NeuroMesh Central Brain)');
    expect(result.strategy).toContain('brn_team_quality');
  });

  it('asks the model once per brain, never per stage', async () => {
    const calls: { system: string; user: string }[] = [];
    await run({ model: stubModel(calls) });
    expect(calls).toHaveLength(3);
    expect(calls[0]!.user).toContain('Team catalog');
    expect(calls[1]!.user).toContain('Your assigned focus');
  });

  it('replays no cycle that is already recorded', async () => {
    const first = await run({ generation: 'run1' });
    const existing = new Set(first.result.cycles.map((cycle) => cycle.cycle_id));
    const second = await run({ generation: 'run1', existing });
    expect(second.result.applied).toBe(false);
    expect(second.result.cycles.every((cycle) => cycle.status === 'skipped')).toBe(true);
    expect(second.events.some((event) => event.kind === 'cognition.cycle.completed')).toBe(false);
    expect(second.events.some((event) => event.kind === 'cognition.cycle.started')).toBe(false);
  });

  it('keeps a resumed mission on fresh cycle ids', async () => {
    const first = await run({ generation: 'run1' });
    const second = await run({ generation: 'run2' });
    const firstIds = new Set(first.result.cycles.map((cycle) => cycle.cycle_id));
    for (const cycle of second.result.cycles) expect(firstIds.has(cycle.cycle_id)).toBe(false);
  });

  it('maps a brain’s own dependency vocabulary onto the plan step ids', async () => {
    const reply = {
      ...CENTRAL_REPLY,
      steps: [
        {
          action: 'list the runtime entry points',
          expected_outcome: 'the entry points are listed',
          verification: 'each entry point is cited with its file',
        },
        {
          action: 'name the bridge version',
          expected_outcome: 'the bridge version is named',
          verification: 'the version is quoted from the bridge package',
          depends_on: ['S1'],
        },
        {
          action: 'summarise the path',
          expected_outcome: 'the path is summarised',
          verification: 'each hop names its file',
          depends_on: ['name the bridge version', 'step 9'],
        },
      ],
    };
    const result = await runMissionCognition({
      mission: mission(),
      model: {
        async complete(opts: { system: string }) {
          const body = opts.system.includes('central brain') ? reply : TEAM_REPLY;
          return { content: JSON.stringify(body), model_id: 'freepi-cli:particle', platform: 'freepi:particle' };
        },
      },
      generation: 'run1',
      now: () => NOW,
      emit: () => {},
    });
    expect(result.applied).toBe(true);
    expect(result.cycles.filter((cycle) => cycle.status === 'completed')).toHaveLength(3);
    expect(result.cycles[0]!.plan_steps).toBe(3);
  });

  it('degrades without throwing when the model answers nonsense', async () => {
    const events: CognitionEvent[] = [];
    const result = await runMissionCognition({
      mission: mission(),
      model: { complete: async () => ({ content: 'not json at all', model_id: 'm', platform: 'p' }) },
      generation: 'run1',
      now: () => NOW,
      emit: (event) => {
        events.push(event);
      },
    });
    expect(result.applied).toBe(false);
    expect(result.strategy).toBeNull();
    expect(events.some((event) => event.kind === 'cognition.cycle.failed')).toBe(true);
  });
});
