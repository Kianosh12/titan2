/**
 * Worker learning bridge — mission A → persisted ValidatedLessons → Worker
 * retrieval → planner → mission B.
 *
 * The route, the store, the runner and the planner are the production ones;
 * only the model gateway is scripted and storage is a real SQLite database
 * behind the Worker's D1-shaped adapter, with the real 0008 and 0009
 * migrations. Nothing here fakes the learning rules: the lesson is captured
 * and validated through the Library's own `MemoryFabric`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { NeuromeshDeps } from '../src/neuromesh/api';
import { handleNeuromesh } from '../src/neuromesh/api';
import { NeuromeshStore } from '../src/neuromesh/store';
import { loadWorkerLearning } from '../src/neuromesh/learning-bridge';
import { TaskPlanner, type PlanLearningContext, type PlannerModelCaller } from '../src/agent-core/planner';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { TeamOrchestrator } from '../src/agent-core/team-orchestrator';
import type { SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { AgentEvent } from '../src/agent-core/events';

const DOMAIN = 'backend-distributed-systems';

const migrations = [
  '0008_neuromesh.sql',
  '0009_phase6_memory.sql',
  '0010_memory_sources.sql',
  '0011_learning_lifecycle.sql',
  // The Agent Pro launch gate fails closed without the durable budget ledger,
  // so the fixture applies the migration the production schema has.
  '0017_mission_budget_ledger.sql',
  // Execution runs under the durable lease (S4.2) and fails closed without it.
  '0018_mission_execution_lease.sql',
].map((name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'));

function d1(db: Database.Database): D1Database {
  const make = (sql: string, params: unknown[]) => {
    const positional = sql.replace(/\?\d+/g, '?');
    const execute = () => db.prepare(positional).run(...(params as never[]));
    return {
      bind: (...args: unknown[]) => make(sql, args),
      first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
      run: async () => ({ success: true, meta: { changes: execute().changes } }),
      all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      _execute: () => ({ success: true, meta: { changes: execute().changes } }),
    };
  };
  return {
    prepare: (sql: string) => make(sql, []),
    batch: async (statements: { _execute: () => unknown }[]) => statements.map((statement) => statement._execute()),
  } as unknown as D1Database;
}

function freshDb(): { db: D1Database; store: NeuromeshStore; sqlite: Database.Database } {
  const sqlite = new Database(':memory:');
  for (const migration of migrations) sqlite.exec(migration);
  const db = d1(sqlite);
  return { db, store: new NeuromeshStore(db), sqlite };
}

function sse(...frames: { type: string; data: Record<string, unknown> }[]): Response {
  const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

/** A run that the Worker settles as completed: two completed tasks, verification ok. */
function completedRun(runId: string): Response {
  return sse(
    { type: 'run_started', data: { run_id: runId } },
    {
      type: 'planning_completed',
      data: { plan: { objective: 'ship the limiter', tasks: [] }, tasks: [{ task_id: 't1', status: 'planned' }] },
    },
    { type: 'task_completed', data: { task_id: 't1', status: 'completed', artifact: 'limiter' } },
    { type: 'task_completed', data: { task_id: 't2', status: 'completed', artifact: 'tests' } },
    { type: 'verification_completed', data: { task_id: 't2', status: 'verified', evidence: { ok: true } } },
    {
      type: 'run_final',
      data: {
        result: {
          run_id: runId,
          status: 'completed',
          model_id: 'freepi:particle',
          plan: { objective: 'ship the limiter', mode: 'team_workflow', direct_response: null, tasks: [] },
          task_results: [
            { task_id: 't1', status: 'completed', agent_id: 'backend_engineer' },
            { task_id: 't2', status: 'completed', agent_id: 'qa_engineer' },
          ],
          review: { verdict: 'approved', reasons: [], review_received: true },
          mission_state: { status: 'completed', verification: { ok: true, plan_valid: true } },
        },
      },
    },
  );
}

const CORS = { 'access-control-allow-origin': '*' };
const BASE = 'http://worker.test';

function deps(db: D1Database, launch: NeuromeshDeps['launch'], pending: Promise<unknown>[]): NeuromeshDeps {
  return {
    cors: CORS,
    freepi: { connected: true, cli: { ready: true, cli_running: true, tmux_session: true } },
    learningDb: db,
    launch,
    waitUntil: (promise) => {
      pending.push(promise);
    },
  };
}

async function createMission(db: D1Database, d: NeuromeshDeps, objective: string): Promise<string> {
  const response = await handleNeuromesh(
    new Request(`${BASE}/v1/neuromesh/missions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        objective,
        mode: 'pro',
        domains: [DOMAIN],
        acceptance_criteria: ['the limiter rejects over-limit requests'],
      }),
    }),
    db,
    d,
  );
  expect(response.status).toBe(202);
  const body = (await response.json()) as { mission?: { id?: string } };
  expect(typeof body.mission?.id).toBe('string');
  return body.mission!.id!;
}

describe('worker learning bridge', () => {
  it('keeps one mission’s lesson a candidate until a distinct mission corroborates it', async () => {
    const { db, sqlite } = freshDb();
    const pending: Promise<unknown>[] = [];
    const seen: (PlanLearningContext | null)[] = [];
    let run = 0;
    const launch: NeuromeshDeps['launch'] = async (_body, overrides) => {
      seen.push(overrides?.learning ?? null);
      run += 1;
      return completedRun(`run-learn-${run}`);
    };

    // Mission A: no lesson exists yet, so the planner gets none.
    const first = await createMission(db, deps(db, launch, pending), 'Ship the backend rate limiter with tests');
    await Promise.all(pending.splice(0));
    expect(seen[0]).toBeNull();

    // One mission's own artifacts are one lineage: the lesson is a candidate,
    // and every cited source is recorded with its producer and root.
    const lessonMemoryId = `mry_lesson_${first.replace(/[^A-Za-z0-9]/g, '')}_${DOMAIN.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, 80);
    const lessonRows = sqlite
      .prepare('SELECT memory_id, revision, lifecycle, mission_id, record_json FROM phase6_memory_records WHERE memory_id = ? ORDER BY revision')
      .all(lessonMemoryId) as { memory_id: string; revision: number; lifecycle: string; mission_id: string; record_json: string }[];
    expect(lessonRows).toHaveLength(1);
    const lessonRow = lessonRows[0]!;
    expect(lessonRow.lifecycle).toBe('candidate');
    expect(lessonRow.mission_id).toBe(first);
    const record = JSON.parse(lessonRow.record_json) as { attributes: Record<string, string> };
    expect(record.attributes.domain).toBe(DOMAIN);
    expect(record.attributes.lesson_kind).toBe('strategy');
    const sources = sqlite
      .prepare('SELECT source_digest, root_digest, producer_id, mission_id, model_id FROM phase6_memory_sources WHERE memory_id = ?')
      .all(lessonMemoryId) as { source_digest: string; root_digest: string; producer_id: string; mission_id: string; model_id: string | null }[];
    expect(sources.length).toBeGreaterThanOrEqual(3);
    expect(new Set(sources.map((row) => row.root_digest)).size).toBe(1);
    expect(new Set(sources.map((row) => row.mission_id))).toEqual(new Set([first]));
    expect(sources.some((row) => row.producer_id === 'backend_engineer' && row.model_id === 'freepi:particle')).toBe(true);
    expect(sources.some((row) => row.producer_id === 'qa_engineer')).toBe(true);
    const validatedNow = sqlite
      .prepare("SELECT COUNT(*) AS n FROM phase6_memory_records WHERE category = 'reflective' AND lifecycle = 'validated'")
      .get() as { n: number };
    expect(validatedNow.n).toBe(0);
    const firstEvents = sqlite
      .prepare('SELECT kind FROM neuromesh_mission_events WHERE mission_id = ?')
      .all(first) as { kind: string }[];
    expect(JSON.stringify(firstEvents)).toContain('"learning.candidate"');

    // Mission B: same verified value from a distinct mission and root.
    const second = await createMission(db, deps(db, launch, pending), 'Ship the backend rate limiter again');
    await Promise.all(pending.splice(0));
    expect(second).not.toBe(first);
    // B's planner still sees nothing: A's lesson was not yet corroborated.
    expect(seen[1]).toBeNull();
    const promoted = sqlite
      .prepare('SELECT memory_id, revision, lifecycle, record_json FROM phase6_memory_records WHERE memory_id = ? ORDER BY revision')
      .all(lessonMemoryId) as { memory_id: string; revision: number; lifecycle: string; record_json: string }[];
    const latest = promoted[promoted.length - 1]!;
    expect(latest.lifecycle).toBe('validated');
    const validation = (JSON.parse(latest.record_json) as {
      validation: { validator_id: string; independent_sources: number; evidence_ids: string[] } | null;
    }).validation;
    expect(validation).not.toBeNull();
    expect(validation!.validator_id).not.toBe('brain:worker-mission-engine');
    expect(validation!.independent_sources).toBe(2);
    const promotedSources = sqlite
      .prepare('SELECT DISTINCT mission_id FROM phase6_memory_sources WHERE memory_id = ?')
      .all(lessonMemoryId) as { mission_id: string }[];
    expect(new Set(promotedSources.map((row) => row.mission_id))).toEqual(new Set([first, second]));

    // Mission C: the corroborated lesson now reaches the planner exactly once.
    const third = await createMission(db, deps(db, launch, pending), 'Ship the backend rate limiter a third time');
    await Promise.all(pending.splice(0));
    expect(third).not.toBe(first);
    const learning = seen[2];
    expect(learning).not.toBeNull();
    expect(learning!.domain).toBe(DOMAIN);
    expect(learning!.lessons).toHaveLength(1);
    expect(learning!.lessons[0]!.mission_id).toBe(first);
    expect(learning!.lessons[0]!.memory_id).toBe(lessonMemoryId);
    expect(learning!.lessons[0]!.confidence).toBeLessThanOrEqual(0.8);
    expect(learning!.prompt).toContain(first);
    expect(learning!.prompt).toContain('corroborated');

    const retrieved = sqlite
      .prepare("SELECT COUNT(*) AS n FROM neuromesh_mission_events WHERE mission_id = ? AND kind = 'learning.retrieved'")
      .get(third) as { n: number };
    expect(retrieved.n).toBe(1);
    sqlite.close();
  });

  it('returns nothing when the mission domain has no validated lesson', async () => {
    const { db, sqlite } = freshDb();
    const learning = await loadWorkerLearning(db, ['frontend-ui-engineering']);
    expect(learning.status).toBe('empty');
    expect(learning.lessons).toEqual([]);
    expect(learning.prompt).toBeNull();
    sqlite.close();
  });
});

function registry(): AgentRegistry {
  const agents = new AgentRegistry();
  for (const profile of defaultProfiles()) agents.register(profile);
  return agents;
}

function planJson(): Record<string, unknown> {
  return {
    objective: 'add and verify the /v1/chat limiter',
    mode: 'single_agent',
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [
      {
        task_id: 't1',
        agent_id: 'qa_engineer',
        objective: 'add and verify the limiter',
        depends_on: [],
        acceptance_criteria: ['over-limit requests are rejected'],
        required_tools: [],
      },
    ],
  };
}

function scriptedPlanner(): { model: PlannerModelCaller; prompts: string[] } {
  const prompts: string[] = [];
  const model: PlannerModelCaller = {
    complete: async ({ user }) => {
      prompts.push(user);
      return {
        content: JSON.stringify(planJson()),
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
      };
    },
  };
  return { model, prompts };
}

const LESSON: PlanLearningContext = {
  domain: DOMAIN,
  lessons: [
    {
      memory_id: 'mry_lesson_msnaparticle',
      mission_id: 'msn_mission-a',
      domain: DOMAIN,
      kind: 'strategy',
      value: 'teams:backend_engineer+qa_engineer route:freepi:particle',
      confidence: 0.8,
      evidence_ids: ['t1', 't2'],
      task_kinds: ['implementation', 'testing'],
    },
  ],
  prompt: [
    `Validated lessons from earlier missions in domain "${DOMAIN}" (use only where they apply; they never override the request, scope or acceptance criteria):`,
    '- [strategy] teams:backend_engineer+qa_engineer route:freepi:particle (confidence 0.80; verified by msn_mission-a; 2 evidence items)',
  ].join('\n'),
};

describe('planner consumption', () => {
  it('puts the lessons in the prompt and records their origin as decision refs', async () => {
    const { model, prompts } = scriptedPlanner();
    const decision = await new TaskPlanner(registry(), model).plan('Ship the limiter', null, {
      allowFallback: true,
      learning: LESSON,
    });
    expect(prompts[0]).toContain('Validated lessons from earlier missions');
    expect(prompts[0]).toContain('msn_mission-a');
    expect(decision.decision_refs).toEqual([
      {
        memory_id: 'mry_lesson_msnaparticle',
        mission_id: 'msn_mission-a',
        domain: DOMAIN,
        kind: 'strategy',
        value: LESSON.lessons[0]!.value,
        confidence: 0.8,
        evidence_ids: ['t1', 't2'],
        effect: 'informed_plan',
      },
    ]);
  });

  it('keeps the pre-learning planner prompt exactly as it was when no lesson exists', async () => {
    const { model, prompts } = scriptedPlanner();
    const decision = await new TaskPlanner(registry(), model).plan('Ship the limiter', null, { allowFallback: true });
    expect(prompts[0]).not.toContain('Validated lessons');
    expect(decision.decision_refs).toEqual([]);
  });

  it('emits the decision refs on planning_completed so the mission records their origin and effect', async () => {
    const { model } = scriptedPlanner();
    const prompts = new PromptRegistry();
    for (const profile of defaultProfiles()) prompts.register(profile);
    const specialist: SpecialistCaller = {
      call: async () => {
        throw new Error('no specialist may run in a direct_response integration test');
      },
    };
    const orchestrator = new TeamOrchestrator(registry(), prompts, {
      db: {} as never,
      env: {} as never,
      request: 'Ship the limiter',
      requestedModel: null,
      specialistCaller: specialist,
      plannerModel: model,
      learning: LESSON,
      budget: {
        max_model_calls: 10,
        max_total_tokens: 100000,
        max_duration_ms: 60000,
        max_concurrency: 1,
        max_retries_per_task: 0,
        max_correction_cycles: 0,
      },
    });
    const result = await orchestrator.run();
    const planned = result.events.find((event: AgentEvent) => event.type === 'planning_completed');
    expect(planned).toBeDefined();
    expect(planned!.data.decision_refs).toEqual([
      expect.objectContaining({ memory_id: 'mry_lesson_msnaparticle', mission_id: 'msn_mission-a', effect: 'informed_plan' }),
    ]);
  });
});
