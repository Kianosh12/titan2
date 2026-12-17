/**
 * Stage 6.1 — multi-turn continuation contract of the FreePi specialist caller.
 *
 * Measured evidence this file pins (real Agent Pro mission, 2026-12-11,
 * transcript 2026-12-11T05-54-44-727Z):
 *   turn 1   context 19 543 tok, 0 tool calls     → the model answered with a plan
 *   turns 2-4 context 22k→126k, 27-45 tool calls  → the file was really written
 *   turns 9-11 context 280k→288k, 0 tool calls    → the SAME plan came back and
 *   every turn ended with stop=stop, so "the turn ended" was mistaken for
 *   "the deliverable is ready" and the verifier refused the mission.
 *
 * The channel is mocked here (a real model is never called from a unit test);
 * everything below is deterministic.
 */
import { describe, expect, it, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FreepiSpecialistCaller } from '../src/agent-core/freepi-caller';
import { listTools } from '../src/tools/registry';
import { createNodeWorkspace } from '../src/tools/workspace';
import type { SpecialistProgress } from '../src/agent-core/team-orchestrator';
import type { NativeToolCall } from '../src/providers/freepi-bridge';

vi.mock('../src/providers/freepi-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/providers/freepi-bridge')>();
  return { ...actual, runFreepiViaBridge: vi.fn() };
});
import { runFreepiViaBridge } from '../src/providers/freepi-bridge';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-continuation-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

let workspace: import('../src/tools/workspace').WorkspaceRuntime;

beforeAll(async () => {
  const ws = await createNodeWorkspace(WORKSPACE);
  if (!ws) throw new Error('node workspace unavailable');
  workspace = ws;
});

afterEach(() => {
  vi.mocked(runFreepiViaBridge).mockReset();
});

afterAll(() => {
  rmSync(WORKSPACE, { recursive: true, force: true });
});

const writeFileTool = () => listTools().filter((t) => t.id === 'write_file');

const callerFor = () => new FreepiSpecialistCaller({}, { allowSensitive: true, workspace });

const opts = (over: Record<string, unknown> = {}) => ({
  profile: { id: 'frontend_engineer' } as never,
  system: 's',
  user: 'u',
  tools: writeFileTool(),
  requestedModel: null,
  maxToolCalls: 8,
  requiredTools: ['write_file'],
  ...over,
});

/** A CLI turn that executed a native tool (the path the real harness takes). */
const toolTurn = (contextTokens: number, name: string, args: Record<string, unknown>, id: string) => ({
  text: '(working)',
  model: 'particle',
  usage: { input: contextTokens, output: 120 },
  latency_ms: 5,
  channel: 'cli-bridge' as const,
  tool_calls: [{ id, name, arguments: args, result: '', is_error: false, executed: false } as NativeToolCall],
  turn: { stop_reason: 'stop', context_tokens: contextTokens, output_tokens: 120 },
});

const proseTurn = (text: string, contextTokens: number | null = null) => ({
  text,
  model: 'particle',
  usage: { input: contextTokens ?? 0, output: 100 },
  latency_ms: 5,
  channel: 'cli-bridge' as const,
  tool_calls: [] as NativeToolCall[],
  turn: { stop_reason: 'stop', context_tokens: contextTokens, output_tokens: 100 },
});

const PLAN = 'Here is my plan:\n1. Create index.html\n2. Add CSS\n3. Verify';

describe('a turn ending is not the deliverable', () => {
  it('narration with stop=stop is not returned while a required work tool never ran', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(proseTurn("I'll build the login form now.", 19_543))
      .mockResolvedValueOnce(
        toolTurn(20_500, 'write', { path: 'login.html', content: '<form><input name="user"></form>' }, 'c1'),
      )
      .mockResolvedValueOnce(proseTurn('Login form written to login.html.', 21_000));

    const res = await callerFor().call(opts());

    expect(res.content).toBe('Login form written to login.html.');
    expect(readFileSync(path.join(WORKSPACE, 'login.html'), 'utf8')).toContain('name="user"');
    // Turn 1 (narration) + turn 2 (real tool) + turn 3 (real final).
    expect(vi.mocked(runFreepiViaBridge)).toHaveBeenCalledTimes(3);
    expect(res.tool_events.some((e) => e.type === 'tool_result')).toBe(true);
  });

  it('the correction that rejects narration asks for a tool call, not for prose', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(proseTurn(PLAN))
      .mockResolvedValueOnce(toolTurn(20_000, 'write', { path: 'a.html', content: 'x' }, 'c2'))
      .mockResolvedValueOnce(proseTurn('done', 20_100));

    await callerFor().call(opts());

    // Second argument is the request; the first is the env.
    const secondCall = vi.mocked(runFreepiViaBridge).mock.calls[1];
    expect(secondCall).toBeDefined();
    const sent = JSON.stringify(secondCall?.[1]);
    expect(sent).toContain('CORRECTION');
    expect(sent).toContain('write_file');
  });
});

describe('repeated narration is bounded, not retried forever', () => {
  it('the same plan with no tool execution ends the loop with a typed reason', async () => {
    vi.mocked(runFreepiViaBridge).mockResolvedValue(proseTurn(PLAN));

    await expect(callerFor().call(opts())).rejects.toThrow(/repeated the same non-deliverable reply/);
    // Two identical replies are enough; the caller must not spend the whole turn cap.
    expect(vi.mocked(runFreepiViaBridge).mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('a different reply may still be prose — the bound is repetition, not style', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(proseTurn(PLAN))
      .mockResolvedValueOnce(proseTurn('Step 1: I will now write index.html with a form.'))
      .mockResolvedValueOnce(proseTurn('Step 2: the form now exists.'))
      .mockResolvedValueOnce(toolTurn(24_000, 'write', { path: 'b.html', content: 'y' }, 'c3'))
      .mockResolvedValueOnce(proseTurn('b.html written', 24_500));

    const res = await callerFor().call(opts());
    expect(res.content).toBe('b.html written');
  });
});

describe('context is measured, never guessed', () => {
  it('reports start/last/peak from the bridge turn report and stamps each progress event', async () => {
    const progress: SpecialistProgress[] = [];
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(toolTurn(19_543, 'write', { path: 'c.html', content: 'z' }, 'c4'))
      .mockResolvedValueOnce(proseTurn('c.html written', 20_900));

    const res = await callerFor().call(opts({ onProgress: (p: SpecialistProgress) => progress.push(p) }));

    expect(res.context).toEqual({ start_tokens: 19_543, last_tokens: 20_900, peak_tokens: 20_900 });
    const stamped = progress.filter((p) => typeof p.context_tokens === 'number');
    expect(stamped.map((p) => p.context_tokens)).toEqual([19_543, 20_900]);
  });

  it('an unmeasured channel leaves context null instead of zero', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: '(working)', model: null, usage: null, latency_ms: 1, channel: 'cli-bridge',
        tool_calls: [{ id: 'c5', name: 'write', arguments: { path: 'd.html', content: 'w' }, result: '', is_error: false, executed: false } as NativeToolCall],
      })
      .mockResolvedValueOnce({ text: 'd.html written', model: null, usage: null, latency_ms: 1, channel: 'cli-bridge', tool_calls: [] });

    const res = await callerFor().call(opts());
    expect(res.context).toEqual({ start_tokens: null, last_tokens: null, peak_tokens: null });
  });
});

/**
 * Isolated session-lifecycle comparison (item 3 of Stage 6.1).
 *
 * The fake bridge below models ONE property of the real CLI, measured from the
 * transcript: a session's prompt grows with everything that happened in it,
 * and a fresh session starts again from the base prompt. The caller's own
 * prompt is independent of the session (the tool transcript is re-sent either
 * way), which is why the deliverable survives a fresh session. This is a
 * MODELED experiment on a fake channel, not a live CLI measurement; the live
 * numbers are in the run report. Nothing here changes the product default.
 */
describe('session reuse versus a fresh CLI session (isolated comparison)', () => {
  // Measured on the real CLI: the reused session held 288 397 prompt tokens
  // when the next mission started against it; after `/new` it reported none.
  const PRIOR_RESIDUE: Record<'reuse' | 'fresh', number> = { reuse: 40_000, fresh: 0 };

  const runTask = async (mode: 'reuse' | 'fresh') => {
    let sessionTokens = PRIOR_RESIDUE[mode];
    const measured: number[] = [];
    let turns = 0;
    vi.mocked(runFreepiViaBridge).mockImplementation(async () => {
      turns += 1;
      const promptNow = sessionTokens + 2_000; // the worker prompt is re-sent each turn
      measured.push(promptNow);
      sessionTokens = promptNow + 600; // this turn's output joins the session
      const base = {
        model: 'particle', usage: { input: promptNow, output: 150 }, latency_ms: 5,
        channel: 'cli-bridge' as const, turn: { stop_reason: 'stop', context_tokens: promptNow, output_tokens: 150 },
      };
      if (turns === 1) {
        return { ...base, text: '(working)', tool_calls: [{ id: 'w1', name: 'write', arguments: { path: `${mode}.html`, content: '<form></form>' }, result: '', is_error: false, executed: false } as NativeToolCall] };
      }
      if (turns === 2) {
        return { ...base, text: '(working)', tool_calls: [{ id: 'r1', name: 'read', arguments: { path: `${mode}.html` }, result: '', is_error: false, executed: false } as NativeToolCall] };
      }
      return { ...base, text: `${mode}.html written and read back`, tool_calls: [] as NativeToolCall[] };
    });

    const tools = listTools().filter((t) => t.id === 'write_file' || t.id === 'read_file');
    const res = await callerFor().call(opts({ tools, requiredTools: ['write_file'] }));
    return {
      mode,
      turns: measured.length,
      peak_context: Math.max(...measured),
      context: measured,
      delivered: existsSync(path.join(WORKSPACE, `${mode}.html`)),
      content: res.content,
    };
  };

  it('a fresh session bounds context and still delivers — same task, same turns', async () => {
    const reuse = await runTask('reuse');
    const fresh = await runTask('fresh');

    expect(reuse.delivered).toBe(true);
    expect(fresh.delivered).toBe(true);
    expect(reuse.turns).toBe(fresh.turns);
    // The only difference is the residue the session carried in.
    expect(fresh.peak_context).toBeLessThan(reuse.peak_context);
    expect(reuse.peak_context - fresh.peak_context).toBe(PRIOR_RESIDUE.reuse);
  });
});
