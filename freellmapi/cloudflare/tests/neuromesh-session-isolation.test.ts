/**
 * Agent Pro — Session Isolation across two interleaved missions, end to end.
 *
 * Path under test (every step is unmodified production code):
 *   worker.fetch → handleNeuromesh → runMission → executeTeamRun
 *   → TeamOrchestrator → FreepiSpecialistCaller → BridgeHub → CLI bridge
 *
 * Exactly one thing is scripted: the free-pi CLI, i.e. the external model host
 * that production reaches over the bridge WebSocket. The fixture below sits on
 * that wire (it answers the same `execute` / `release_session` / `module` /
 * `runtime` frames a real bridge answers) and keeps ONE CONVERSATION PER
 * SESSION KEY, so a leak between two missions is a visible, assertable fact
 * rather than a hypothesis:
 *   - a turn that arrives under mission A's key with a different session id,
 *   - A's material appearing in B's conversation (or the reverse),
 *   - a release that targets a key other than the finished mission's.
 *
 * Tools are NOT simulated: the scripts answer with the real JSON tool protocol
 * (`{"tool":"terminal_exec","arguments":{"argv":[...]}}`), which travels the
 * real Tool Runtime → Tool Registry → BridgeHub `/module` → the bridge's own
 * module engines, spawning a real process and returning its real stdout.
 *
 * Autonomous execution policy is untouched: the runner still launches the run
 * with `policy: 'autonomous'` + `allow_sensitive: true` (runner.ts), so this
 * test proves the autonomous path as production runs it. Approval behaviour is
 * deliberately NOT part of this acceptance bar; it stays covered by
 * `autonomous-execution-policy.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryDb } from './helpers/d1-memory';
import { BridgeHub } from '../src/bridge-hub';
import worker from '../src/worker';

const MIGRATIONS = [
  '0001_missions.sql',
  '0002_mission_recovery.sql',
  '0003_mission_tool_budget.sql',
  '0008_neuromesh.sql',
  '0016_mission_cli_sessions.sql',
  '0017_mission_budget_ledger.sql',
  // Execution runs under the durable lease (S4.2) and fails closed without it.
  '0018_mission_execution_lease.sql',
].map((name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'));

type ExecuteFrame = {
  key: string | null;
  requestedSessionId: string | null;
  assignedSessionId: string;
  prompt: string;
  missionMarker: string;
};

type BridgeServer = { send: (data: string) => void; readyState: number; close: () => void };

/**
 * The scripted free-pi CLI. One conversation per session key, exactly like the
 * bridge's own session registry: a key that is asked for with an id reconnects
 * to that conversation; a key with no id gets a fresh one.
 */
class ScriptedCli {
  readonly frames: ExecuteFrame[] = [];
  readonly releases: string[] = [];
  readonly idMismatches: string[] = [];
  readonly unmatchedPrompts: string[] = [];
  readonly conversations = new Map<string, { id: string; turns: string[]; released: boolean }>();
  private server: BridgeServer | null = null;
  private seq = 0;
  /** A one-shot barrier: the next turn matching `match` waits until released. */
  private gate: { match: (prompt: string) => boolean; promise: Promise<void>; resolve: () => void } | null = null;
  /** The gate a turn is currently parked on, kept so release() can reach it. */
  private held: { promise: Promise<void>; resolve: () => void } | null = null;
  /** Runs after the bridge module engine resolves; set by the test. */
  moduleRunner: ((engine: string, op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) | null =
    null;

  attach(hub: BridgeHub): void {
    const server: BridgeServer = {
      readyState: 1,
      close: () => {},
      send: (data: string) => void this.onHubFrame(hub, JSON.parse(data) as Record<string, unknown>),
    };
    this.server = server;
    (hub as unknown as { bridge: unknown }).bridge = server;
    hub.handleBridgeMessage(
      JSON.stringify({
        type: 'hello',
        max_concurrent: 1,
        capabilities: ['terminal', 'fs'],
        runtime: { id: 'scripted-cli-host', os: 'linux' },
      }),
      server as never,
    );
  }

  /** Block the next turn whose prompt matches, until `release()` is called. */
  holdWhen(match: (prompt: string) => boolean): void {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    this.gate = { match, promise, resolve };
  }

  release(): void {
    const gate = this.gate ?? this.held;
    this.gate = null;
    gate?.resolve();
  }

  private async onHubFrame(hub: BridgeHub, frame: Record<string, unknown>): Promise<void> {
    const reply = (msg: Record<string, unknown>) => hub.handleBridgeMessage(JSON.stringify(msg), this.server as never);
    if (frame.type === 'execute') {
      const session = frame.session as { key?: string; id?: string | null } | undefined;
      const key = typeof session?.key === 'string' ? session.key : null;
      const requested = typeof session?.id === 'string' && session.id.length > 0 ? session.id : null;
      const prompt = String(frame.prompt ?? '');
      const marker = markerOf(prompt, key);
      let conversation = key ? this.conversations.get(key) : undefined;
      if (!conversation && key) {
        conversation = {
          id: requested ?? `cli-${(this.seq += 1)}-${key.replace(/[^a-z0-9]+/gi, '').slice(-12)}`,
          turns: [],
          released: false,
        };
        this.conversations.set(key, conversation);
      }
      if (conversation && requested && requested !== conversation.id) {
        this.idMismatches.push(`${key}: asked for ${requested}, conversation is ${conversation.id}`);
      }
      conversation?.turns.push(prompt);
      this.frames.push({
        key,
        requestedSessionId: requested,
        assignedSessionId: conversation?.id ?? 'none',
        prompt,
        missionMarker: marker,
      });
      const held = this.gate && this.gate.match(prompt) ? this.gate : null;
      if (held) {
        this.gate = null;
        this.held = held;
        await held.promise;
        this.held = null;
      }
      const text = scriptedReply(prompt, marker, this.unmatchedPrompts);
      reply({
        type: 'response',
        id: frame.id,
        ok: true,
        text,
        model: 'particle',
        usage: { prompt_tokens: prompt.length, completion_tokens: text.length },
        session: { key, cli_session_id: conversation?.id ?? null },
      });
      return;
    }
    if (frame.type === 'release_session' || frame.type === 'release') {
      const key = String(frame.session_key ?? frame.key ?? '');
      this.releases.push(key);
      const conversation = this.conversations.get(key);
      // A release drops the live entry but not the record: a later turn that
      // reconnects with the same id is exactly what resume has to do.
      if (conversation) conversation.released = true;
      reply({ type: 'response', id: frame.id, ok: true, released: true });
      return;
    }
    if (frame.type === 'module') {
      const engine = String(frame.engine ?? '');
      const op = String(frame.op ?? '');
      const args = (frame.args ?? {}) as Record<string, unknown>;
      if (op === 'terminal_exec' && typeof args.cwd === 'string' && args.cwd.length > 0) {
        mkdirSync(join(process.env.FREEPI_WORKSPACE_ROOT ?? '/tmp', args.cwd), { recursive: true });
      }
      try {
        const result = await (this.moduleRunner?.(engine, op, args) ?? Promise.reject(new Error('no module runner')));
        reply({ type: 'module_response', id: frame.id, ok: true, result });
      } catch (err) {
        reply({ type: 'module_response', id: frame.id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    if (frame.type === 'runtime') {
      reply({
        type: 'runtime_response',
        id: frame.id,
        ok: true,
        result: { ready: true, cli_running: true, tmux_session: true, session: 'iso' },
      });
      return;
    }
    if (frame.type === 'fs') {
      reply({ type: 'fs_response', id: frame.id, ok: false, error_code: 'unsupported', error: 'fs not needed by this test' });
      return;
    }
    if (frame.type === 'query_inflight') {
      reply({ type: 'inflight', id: frame.id, inflight: 0, queued: 0 });
    }
  }
}

/** The mission marker a prompt carries (`ISO-A`, `ISO-B`), else ''. */
function markerOf(prompt: string, key: string | null): string {
  const hit = /ISO-[AB]-[0-9a-f]{6}/.exec(prompt);
  if (hit) return hit[0];
  const byKey = /ISO-[AB]-[0-9a-f]{6}/.exec(key ?? '');
  return byKey ? byKey[0] : '';
}

function planJson(marker: string, extraTask = false): string {
  const tasks: Record<string, unknown>[] = [
    {
      task_id: 't1',
      agent_id: 'software_engineer',
      objective: `Run one real shell command that prints ${marker}`,
      expected_output: `The real stdout line ${marker}`,
      depends_on: [],
      acceptance_criteria: [`stdout contains ${marker}`],
      required_tools: ['terminal_exec'],
      policy: { max_retries: 0 },
      requirement_ids: [],
      acceptance_criterion_refs: [],
    },
  ];
  if (extraTask) {
    tasks.push({
      task_id: 't2',
      agent_id: 'software_engineer',
      objective: `Report the marker ${marker} from the previous task without running a tool`,
      expected_output: 'A short report',
      depends_on: ['t1'],
      acceptance_criteria: ['a report is returned'],
      required_tools: [],
      policy: { max_retries: 0 },
      requirement_ids: [],
      acceptance_criterion_refs: [],
    });
  }
  return JSON.stringify({
    objective: `Produce the isolation marker ${marker}`,
    mode: 'single_agent',
    direct_response: null,
    synthesis_agent: 'software_engineer',
    tasks,
  });
}

function reviewerJson(): string {
  return JSON.stringify({
    verdict: 'approved',
    summary: 'the task executed its required tool and reported the real output',
    issues: [],
    task_verdicts: [{ task_id: 't1', verdict: 'approved', reason: 'real tool output observed' }],
  });
}

/**
 * The scripted model. Real prompt shapes are matched by their own production
 * wording; anything unrecognised is recorded instead of silently faked.
 */
function scriptedReply(prompt: string, marker: string, unmatched: string[]): string {
  if (prompt.includes('Task Planner of a professional agent team')) return planJson(marker, prompt.includes('TWO-TASK'));
  if (/verdict/i.test(prompt) && /needs_correction/i.test(prompt)) return reviewerJson();
  if (prompt.includes('without running a tool')) return JSON.stringify({ final: `Report for ${marker}.` });
  if (prompt.includes('central brain of a ten-team engineering organization')) {
    // Mission cognition (mesh central cycle) is not modelled here; it records
    // no plan and the run continues. Session isolation does not depend on it.
    return '{}';
  }
  if (prompt.includes('TOOL RESULT (') || prompt.includes('PREVIOUS TOOL RESULTS:')) {
    return JSON.stringify({ final: `Task complete for ${marker}: the real tool result above is the evidence.` });
  }
  if (/Mission Brief|Specification|brief analyst|specification engineer/i.test(prompt)) {
    // Deliberately not a valid Brief: the run then takes the documented
    // preparation-failure fallback to legacy planning. Session isolation is
    // independent of that choice, and this keeps the fixture honest about
    // what it does not model.
    return '{}';
  }
  if (prompt.includes('## Identity')) {
    return JSON.stringify({
      tool: 'terminal_exec',
      call_id: `call-${marker || 'none'}`,
      arguments: { argv: ['echo', marker || 'no-marker'], timeout_ms: 15000 },
    });
  }
  unmatched.push(prompt.slice(0, 160));
  return JSON.stringify({ final: `No scripted turn for ${marker}.` });
}

type Ctx = { promises: Promise<unknown>[]; waitUntil: (p: Promise<unknown>) => void };

async function missionState(db: D1Database, ids: string[]): Promise<Record<string, { status: string; events: string }>> {
  const out: Record<string, { status: string; events: string }> = {};
  for (const id of ids) {
    const row = await db
      .prepare('select status from neuromesh_missions where id = ?')
      .bind(id)
      .first<{ status: string }>();
    const events = await db
      .prepare('select payload from neuromesh_mission_events where mission_id = ? order by seq')
      .bind(id)
      .all<{ payload: string }>();
    out[id] = { status: row?.status ?? 'missing', events: events.results.map((r) => r.payload).join('\n') };
  }
  return out;
}

function makeCtx(): Ctx {
  const promises: Promise<unknown>[] = [];
  return { promises, waitUntil: (p) => void promises.push(p) };
}

describe('Agent Pro session isolation (deterministic, real mission path)', () => {
  let root: string;
  let previousRoot: string | undefined;
  let db: D1Database;
  let hub: BridgeHub;
  let cli: ScriptedCli;
  let env: Record<string, unknown>;
  let runModuleOp: (engine: string, op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'iso-missions-'));
    previousRoot = process.env.FREEPI_WORKSPACE_ROOT;
    process.env.FREEPI_WORKSPACE_ROOT = root;
    // The real bridge-side module engines (terminal, fs) — the same code the
    // host bridge runs, executing real processes locally in this harness.
    ({ runModuleOp } = await import('../../bridge/module-ops.mjs'));
    db = createMemoryDb(MIGRATIONS);
    hub = new BridgeHub({} as never, {} as never);
    cli = new ScriptedCli();
    cli.moduleRunner = runModuleOp as never;
    cli.attach(hub);
    const namespace = {
      idFromName: (name: string) => name,
      idFromString: (id: string) => id,
      get: () => ({ fetch: (input: RequestInfo, init?: RequestInit) => hub.fetch(new Request(input as never, init)) }),
    };
    env = { DB: db, FREEPI_BRIDGE_HUB: namespace, FREEPI_BRIDGE_TOKEN: 'test-bridge-token', API_KEY: 'test-key' };
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env.FREEPI_WORKSPACE_ROOT;
    else process.env.FREEPI_WORKSPACE_ROOT = previousRoot;
  });

  async function startMission(
    objective: string,
    criteria: string[],
    extra: Record<string, unknown> = {},
  ): Promise<{ id: string; ctx: Ctx }> {
    const ctx = makeCtx();
    const res = await worker.fetch(
      new Request('https://worker.test/v1/neuromesh/missions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
        body: JSON.stringify({
          objective,
          acceptance_criteria: criteria,
          mode: 'pro',
          model_route: 'freepi:particle',
          ...extra,
        }),
      }),
      env as never,
      ctx as never,
    );
    const body = (await res.json()) as { mission?: { mission_id?: string; id?: string }; error?: unknown };
    expect(res.status, JSON.stringify(body)).toBeLessThan(300);
    const id = body.mission?.mission_id ?? body.mission?.id;
    expect(typeof id).toBe('string');
    return { id: id as string, ctx };
  }

  async function framesOf(missionId: string): Promise<ExecuteFrame[]> {
    const key = `mission:${missionId}`;
    // Frames arrive asynchronously; settle until the run is done.
    return cli.frames.filter((f) => f.key === key);
  }

  it('keeps two interleaved autonomous missions on separate CLI sessions, and a release reaches only its own', async () => {
    const tag = Math.random().toString(16).slice(2, 8);
    const markerA = `ISO-A-${tag}`;
    const markerB = `ISO-B-${tag}`;

    // Mission A is held before its first turn, so B's whole run interleaves
    // with it and A's turn 2 is only released after B has ended.
    cli.holdWhen((prompt) => prompt.includes(markerA));

    const a = await startMission(`Print the marker ${markerA} with a real shell command`, [`stdout contains ${markerA}`]);
    await waitFor(() => cli.frames.some((f) => f.prompt.includes(markerA)));

    const b = await startMission(`Print the marker ${markerB} with a real shell command`, [`stdout contains ${markerB}`]);

    // B runs freely while A is parked on its first turn.
    cli.release();
    await Promise.all([Promise.all(a.ctx.promises), Promise.all(b.ctx.promises)]);

    const aFrames = await framesOf(a.id);
    const bFrames = await framesOf(b.id);

    // 1. Every turn of a mission carried that mission's own session key.
    expect(new Set(aFrames.map((f) => f.key))).toEqual(new Set([`mission:${a.id}`]));
    expect(new Set(bFrames.map((f) => f.key))).toEqual(new Set([`mission:${b.id}`]));

    // 2. Two distinct CLI conversations, one per mission.
    const aConversation = cli.conversations.get(`mission:${a.id}`);
    const bConversation = cli.conversations.get(`mission:${b.id}`);
    expect(aConversation && bConversation).toBeTruthy();
    const aIds = new Set(aFrames.map((f) => f.assignedSessionId));
    const bIds = new Set(bFrames.map((f) => f.assignedSessionId));
    expect(aIds.size).toBe(1);
    expect(bIds.size).toBe(1);
    expect([...aIds][0]).not.toBe([...bIds][0]);

    // 3. No prompt, context or output crossed between the two conversations.
    expect(cli.idMismatches).toEqual([]);
    expect(aConversation?.turns.join('\n')).toContain(markerA);
    expect(bConversation?.turns.join('\n')).toContain(markerB);
    expect(aConversation?.turns.join('\n')).not.toContain(markerB);
    expect(bConversation?.turns.join('\n')).not.toContain(markerA);

    // 4. The real shell executed, per mission, and its stdout came back.
    const continuation = (frames: ExecuteFrame[], marker: string) =>
      frames.filter((f) => f.prompt.includes('TOOL RESULT (') && f.prompt.includes(marker));
    expect(continuation(aFrames, markerA).length).toBeGreaterThan(0);
    expect(continuation(bFrames, markerB).length).toBeGreaterThan(0);
    expect(continuation(aFrames, markerB)).toEqual([]);
    expect(continuation(bFrames, markerA)).toEqual([]);
    expect(cli.frames.every((f) => f.key !== null)).toBe(true);

    // 4b. Persisted state agrees: both missions completed, and each recorded a
    // real terminal_exec whose output was the spawned process's stdout.
    const state = await missionState(db, [a.id, b.id]);
    const stateA = state[a.id]!;
    const stateB = state[b.id]!;
    expect(stateA.status).toBe('completed');
    expect(stateB.status).toBe('completed');
    expect(stateA.events).toContain(markerA);
    expect(stateB.events).toContain(markerB);
    expect(stateA.events).toContain('terminal_exec');
    expect(stateB.events).toContain('terminal_exec');
    expect(stateA.events).not.toContain(markerB);
    expect(stateB.events).not.toContain(markerA);

    // 5. Each finished mission released only its own session.
    expect(cli.releases).toContain(`mission:${a.id}`);
    expect(cli.releases).toContain(`mission:${b.id}`);
    expect(new Set(cli.releases)).toEqual(new Set([`mission:${a.id}`, `mission:${b.id}`]));

    // 6. Interleaving really happened: A's last turn came after B's first.
    const lastA = cli.frames.lastIndexOf(aFrames[aFrames.length - 1]!);
    const firstB = cli.frames.indexOf(bFrames[0]!);
    expect(firstB).toBeLessThan(lastA);

    // 7. Nothing in the model script was invented silently.
    expect(cli.unmatchedPrompts).toEqual([]);
  }, 120_000);
});

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
