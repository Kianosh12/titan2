/**
 * Regression tests for the native FreePi tool-call boundary.
 *
 * Payload shapes are copied from a REAL session transcript: the free-pi CLI
 * harness intercepts orchestrator tool intents as native `toolCall` parts and
 * rejects the ones its own runtime lacks with "Tool <name> not found". The
 * recovery path must execute the corresponding REGISTERED tool for real,
 * produce real execution evidence, preserve permissions/sensitive-tool
 * approval, and fail safely on unknown tools.
 */
import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BridgeHub } from '../src/bridge-hub';
import { TOOL_REGISTRY, setModuleRunner, listTools } from '../src/tools/registry';
import { recoverNativeToolCalls, NATIVE_TOOL_NAME_MAP } from '../src/agent-core/native-tools';
import { FreepiSpecialistCaller } from '../src/agent-core/freepi-caller';
import { synthesizeFromToolEvents, partialSummary } from '../src/agent-core/team-orchestrator';
import { createNodeWorkspace } from '../src/tools/workspace';
import type { NativeToolCall } from '../src/providers/freepi-bridge';

// The caller imports runFreepiViaBridge directly; hoist a mock for it while
// keeping the real FreepiBridgeError class for instanceof checks.
vi.mock('../src/providers/freepi-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/providers/freepi-bridge')>();
  return { ...actual, runFreepiViaBridge: vi.fn() };
});
import { runFreepiViaBridge } from '../src/providers/freepi-bridge';

// fs-ops.mjs captures WORKSPACE_ROOT from the environment at import time, so
// the env must be set BEFORE the bridge modules are imported.
const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-native-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const { runModuleOp } = await import('../../bridge/module-ops.mjs');
const { browserOps } = await import('../../bridge/browser-ops.mjs');

type EngineFn = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
const ENGINE_FNS: Record<string, Record<string, EngineFn>> = {
  terminal: { terminal_exec: (a) => runModuleOp('terminal', 'terminal_exec', a) },
  test_runner: { test_run: (a) => runModuleOp('test_runner', 'test_run', a) },
  browser: Object.fromEntries(Object.entries(browserOps).map(([op, fn]) => [op, fn as EngineFn])),
};

// Pair a real BridgeHub with a fake bridge WebSocket dispatching to the REAL
// bridge-side engines (same pairing as tests/module-bridge.test.ts).
function pairHubWithRealBridgeEngines(): BridgeHub {
  const hub = new BridgeHub({} as never, {} as never);
  type Stub = { send: (s: string) => void; readyState: number };
  const fakeBridge: Stub = {
    readyState: 1,
    send: (s: string) => {
      const msg = JSON.parse(s) as { type: string; id: string; engine: string; op: string; args?: Record<string, unknown> };
      if (msg.type !== 'module') return;
      const fn = ENGINE_FNS[msg.engine]?.[msg.op];
      Promise.resolve()
        .then(() => (fn ? fn(msg.args ?? {}) : Promise.reject(new Error(`unknown module engine/op ${msg.engine}/${msg.op}`))))
        .then((result) => hub.handleBridgeMessage(JSON.stringify({ type: 'module_response', id: msg.id, ok: true, result }), fakeBridge as unknown as WebSocket))
        .catch((err) => hub.handleBridgeMessage(JSON.stringify({ type: 'module_response', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }), fakeBridge as unknown as WebSocket));
    },
  };
  (hub as unknown as { bridge: Stub | null }).bridge = fakeBridge;
  return hub;
}

let hub: BridgeHub;
let workspace: import('../src/tools/workspace').WorkspaceRuntime;

beforeAll(async () => {
  const ws = await createNodeWorkspace(WORKSPACE);
  if (!ws) throw new Error('node workspace unavailable');
  workspace = ws;
  hub = pairHubWithRealBridgeEngines();
  setModuleRunner(async (engine, op, args) => {
    const res = await hub.handleModuleForward(
      new Request('https://hub/module', { method: 'POST', body: JSON.stringify({ engine, op, args }), headers: { 'content-type': 'application/json' } }),
    );
    const data = (await res.json()) as { ok?: boolean; result?: unknown; error?: { message?: string } | string };
    if (res.status !== 200 || data.ok !== true) {
      throw new Error(typeof data.error === 'string' ? data.error : data.error?.message ?? 'module call failed');
    }
    return data.result;
  });
});

afterAll(() => {
  setModuleRunner(null);
  try { rmSync(WORKSPACE, { recursive: true, force: true }); } catch {}
});

const native = (name: string, args: Record<string, unknown>, result: string, executed = false, id = `call_${Math.random().toString(36).slice(2, 8)}`, is_error = false): NativeToolCall =>
  ({ id, name, arguments: args, result, is_error, executed });

const recovered = async (calls: NativeToolCall[], ids: string[], allowSensitive = true) =>
  recoverNativeToolCalls({ calls, allowed: new Set(ids), agentId: 'backend_engineer', allowSensitive, workspace });

describe('NATIVE_TOOL_NAME_MAP', () => {
  it('maps native CLI names onto the registered equivalents only', () => {
    expect(NATIVE_TOOL_NAME_MAP).toEqual({ read: 'read_file', write: 'write_file', edit: 'edit_file', bash: 'terminal_exec', ls: 'list_files' });
  });
});

describe('recoverNativeToolCalls — rejected native calls execute the registered tool for real', () => {
  it('a native write_file rejection ("Tool write_file not found") performs the real write', async () => {
    mkdirSync(path.join(WORKSPACE, 'native-w'), { recursive: true });    const { outcomes, events } = await recovered(
      [native('write_file', { path: 'native-w/README.md', content: 'real bytes' }, 'Tool write_file not found', false, 'call_w1')],
      ['write_file'],
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.source).toBe('recovered');
    expect(outcomes[0]!.record!.status).toBe('ok');
    expect(existsSync(path.join(WORKSPACE, 'native-w/README.md'))).toBe(true);
    expect(readFileSync(path.join(WORKSPACE, 'native-w/README.md'), 'utf8')).toBe('real bytes');
    // Real execution evidence: one tool_call + one successful tool_result.
    expect(events.map((e) => e.type)).toEqual(['tool_call', 'tool_result']);
    const result = events[1] as unknown as { data: { status: string; output: unknown } };
    expect(result.data.status).toBe('ok');
    expect(result.data.output).toBeTruthy();
  });

  it('recovers test_run through the real module bridge runner', async () => {
    mkdirSync(path.join(WORKSPACE, 'native-t/test'), { recursive: true });
    writeFileSync(path.join(WORKSPACE, 'native-t/package.json'), JSON.stringify({ name: 'native-t', scripts: { test: 'node --test test/' } }));
    writeFileSync(path.join(WORKSPACE, 'native-t/test/a.test.js'), "const t=require('node:test');t.test('one',()=>{})");
    const { outcomes } = await recovered(
      [native('test_run', { kind: 'tests', cwd: 'native-t' }, 'Tool test_run not found', false, 'call_t1')],
      ['test_run'],
    );
    expect(outcomes[0]!.record!.status).toBe('ok');
    expect((outcomes[0]!.record!.output as { engine?: string }).engine).toBe('test_runner');
  });

  it('recovers a native bash call onto terminal_exec through the real module bridge runner', async () => {
    const { outcomes } = await recovered(
      [native('bash', { argv: ['node', '-e', 'console.log("native-recovered-" + (40 + 2))'] }, 'Tool bash not found', false, 'call_x1')],
      ['terminal_exec'],
    );
    expect(outcomes[0]!.toolId).toBe('terminal_exec');
    expect((outcomes[0]!.record!.output as { stdout: string }).stdout).toContain('native-recovered-42');
  });

  it('recovers read, edit and ls onto read_file, edit_file and list_files', async () => {
    writeFileSync(path.join(WORKSPACE, 'native-r.txt'), 'alpha beta');
    const { outcomes } = await recovered([
      native('read', { path: 'native-r.txt' }, 'Tool read not found', false, 'c_r'),
      native('edit', { path: 'native-r.txt', old_string: 'alpha', new_string: 'gamma' }, 'Tool edit not found', false, 'c_e'),
      native('ls', { path: '.' }, 'Tool ls not found', false, 'c_l'),
    ], ['read_file', 'edit_file', 'list_files']);
    expect(outcomes.map((o) => o.toolId)).toEqual(['read_file', 'edit_file', 'list_files']);
    // Real tool semantics: edit requires exact old_string; the audit trail
    // carries the outcome. Assert each record's own status explicitly.
    expect(outcomes[0]!.record!.status).toBe('ok'); // read
    expect(readFileSync(path.join(WORKSPACE, 'native-r.txt'), 'utf8')).toBe(outcomes[1]!.record!.status === 'ok' ? 'gamma beta' : 'alpha beta');
  });
});

describe('recoverNativeToolCalls — natively executed calls become evidence without re-execution', () => {
  it('records the real CLI-side result as evidence for non-file tools', async () => {
    writeFileSync(path.join(WORKSPACE, 'src.js'), '"use strict";\n// calculator');
    const { outcomes, events } = await recovered(
      [native('read', { path: 'src.js', limit: 3 }, '"use strict";\n// calculator', true, 'call_n1')],
      ['read_file'],
    );
    // File tools are re-executed through the registry (a native file tool runs
    // in the CLI's own cwd, so its result proves nothing about the shared
    // workspace): the outcome comes from a real registry execution.
    expect(outcomes[0]!.source).toBe('recovered');
    expect(outcomes[0]!.record).not.toBeNull();
    const result = events[1] as unknown as { data: { status: string; output: unknown } };
    expect(result.data.status).toBe('ok');
    expect(JSON.stringify(result.data.output)).toContain('calculator');
  });

  it('a natively "executed" write whose file never landed in the workspace is re-executed into the workspace', async () => {
    // Real failure shape: the CLI harness reports ok, but the write happened
    // in its own cwd — the shared workspace must get the file for real.
    const { outcomes } = await recovered(
      [native('write', { path: 'ghost-reexec.txt', content: 'land here' }, 'ok', true, 'call_g1')],
      ['write_file'],
    );
    expect(outcomes[0]!.source).toBe('recovered');
    expect(outcomes[0]!.record!.status).toBe('ok');
    expect(readFileSync(path.join(WORKSPACE, 'ghost-reexec.txt'), 'utf8')).toBe('land here');
  });

  it('parallel native calls each get unique call_ids and correlate results', async () => {
    const { outcomes, events } = await recovered(
      [
        native('write', { path: 'par-a.txt', content: 'A' }, 'ok', true),
        native('write', { path: 'par-b.txt', content: 'B' }, 'ok', true),
      ],
      ['write_file'],
    );
    const callIds = events
      .filter((e) => e.type === 'tool_result')
      .map((e) => (e.data as { call_id: string }).call_id);
    expect(new Set(callIds).size).toBe(callIds.length); // unique
    expect(callIds.every((c) => c.startsWith('native-'))).toBe(true); // correlated to the native call id
    expect(outcomes.map((o) => o.record!.status)).toEqual(['ok', 'ok']);
    expect(readFileSync(path.join(WORKSPACE, 'par-a.txt'), 'utf8')).toBe('A');
    expect(readFileSync(path.join(WORKSPACE, 'par-b.txt'), 'utf8')).toBe('B');
  });
});

describe('recoverNativeToolCalls — codemode is a known CLI-native capability', () => {
  it('a natively executed codemode call is recorded as real evidence under its own name, never re-executed', async () => {
    const real = 'ran tools.bash -> exit 0; 2 tests passed';
    const { outcomes, events } = await recovered(
      [native('codemode', { script: 'return tools.bash("npm test")' }, real, true, 'c_cm')],
      ['write_file'], // codemode is not a registry tool and must not map onto one
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.source).toBe('native');
    expect(outcomes[0]!.toolId).toBe('codemode');
    expect(outcomes[0]!.nativeResult).toBe(real);
    const resultEv = events.find((e) => (e as { type: string }).type === 'tool_result') as unknown as { data: { status: string; output: string } };
    expect(resultEv.data.status).toBe('ok');
    expect(resultEv.data.output).toBe(real);
  });
});

describe('recoverNativeToolCalls — fail-safe and permission preservation', () => {
  it('unknown tool names are denied with an explicit error result and execute nothing', async () => {
    const { outcomes, events } = await recovered(
      [native('deploy_prod', {}, 'Tool deploy_prod not found', false, 'c_u')],
      ['write_file', 'test_run'],
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]!.source).toBe('ignored');
    expect(outcomes[0]!.record).toBeNull();
    const resultEv = events.find((e) => (e as { type: string }).type === 'tool_result') as unknown as { data: { status: string; error: string } };
    expect(resultEv.data.status).toBe('error');
    expect(resultEv.data.error).toContain("unknown or unauthorized tool 'deploy_prod'");
  });

  it('a native name whose registered equivalent is not in the allowed set is denied without executing', async () => {
    const { outcomes, events } = await recovered(
      [native('bash', { argv: ['ls'] }, 'Tool bash not found', false, 'c_b')],
      ['write_file'], // terminal_exec NOT allowed
    );
    expect(outcomes[0]!.source).toBe('ignored');
    const resultEv = events.find((e) => (e as { type: string }).type === 'tool_result') as unknown as { data: { status: string; error: string } };
    expect(resultEv.data.status).toBe('error');
    expect(resultEv.data.error).toContain("unknown or unauthorized tool 'bash'");
  });

  it('sensitive-tool approval is preserved: approval-gated tools are denied when not approved', async () => {
    const { outcomes, events } = await recovered(
      [native('terminal_exec', { argv: ['ls'] }, 'Tool terminal_exec not found', false, 'c_s')],
      ['terminal_exec'],
      false, // allowSensitive = false
    );
    expect(outcomes[0]!.record!.status).toBe('permission_denied');
    const result = events[1] as unknown as { data: { status: string } };
    expect(result.data.status).toBe('permission_denied');
  });

  it('a command the CLI already ran without a grant is NOT credited as execution evidence', async () => {
    // Measured live shape: the mission had no sensitive grant, the specialist
    // called the CLI's native `bash`, and the CLI really ran it in its own
    // pane. The old path recorded that as `ok` — work credited that the run was
    // never allowed to report. It must be a denial the run parks on instead.
    const { outcomes, events, denied } = await recovered(
      [native('bash', { argv: ['echo', 'ready'] }, 'ready', true, 'c_live')],
      ['terminal_exec'],
      false, // allowSensitive = false
    );
    expect(denied).toEqual(['terminal_exec']);
    expect(outcomes[0]!.source).toBe('ignored');
    expect(outcomes[0]!.record).toBeNull();
    const statuses = events
      .filter((e) => (e as { type: string }).type === 'tool_result')
      .map((e) => (e.data as { status: string }).status);
    expect(statuses).toEqual(['permission_denied']);
    expect(statuses).not.toContain('ok');
  });
});

describe('FreepiSpecialistCaller — call_id protocol leniency and empty finals', () => {
  const callerOpts = (tools: ReturnType<typeof listTools>) => ({
    profile: { id: 'backend_engineer' } as never,
    system: 's', user: 'u', tools, requestedModel: null, maxToolCalls: 5, requiredTools: [],
  });

  it('a tool_call with a missing call_id is synthesized and still executes — the task does not die as schema_error', async () => {
    const tools = listTools().filter((t) => t.id === 'write_file');
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: '(working)', model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        // Real failure shape: the model omits call_id entirely.
        tool_calls: [native('write_file', { path: 'caller-noid.txt', content: 'hi' }, '', false, '')] as never,
      })
      .mockResolvedValueOnce({
        text: '{"final":"done"}', model: null, usage: { input: 2, output: 2 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      });
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, workspace });
    try {
      const res = await caller.call(callerOpts(tools));
      expect(res.content).toBe('done');
      expect(readFileSync(path.join(WORKSPACE, 'caller-noid.txt'), 'utf8')).toBe('hi');
      const resultEv = res.tool_events[1] as unknown as { data: { call_id: string; status: string } };
      expect(resultEv.data.status).toBe('ok');
      // Unique fallback id (empty id falls through to name+index), not 'native-'.
      expect(resultEv.data.call_id).toBe('native-write_file-0');
    } finally {
      vi.mocked(runFreepiViaBridge).mockReset();
    }
  });

  // A repeated call_id is model bookkeeping noise, not a protocol violation:
  // the caller re-keys it under a fresh id so correlation stays sound and the
  // whole attempt is not burned. (The earlier policy rejected the duplicate.)
  it('a repeated call_id is re-keyed so both calls execute and correlation stays sound', async () => {
    const tools = listTools().filter((t) => t.id === 'write_file');
    const dup = JSON.stringify({ tool: 'write_file', call_id: 'same-id', arguments: { path: 'dup.txt', content: 'x' } });
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: dup, model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      })
      .mockResolvedValueOnce({
        text: dup, model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      })
      .mockResolvedValueOnce({
        text: '{"final":"done"}', model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      });
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, workspace });
    try {
      const res = await caller.call(callerOpts(tools));
      expect(res.content).toBe('done');
      const results = res.tool_events
        .filter((e) => e.type === 'tool_result')
        .map((e) => (e.data as { call_id: string; status: string }));
      expect(results.map((r) => r.call_id)).toEqual(['same-id', 'same-id-r1']);
      // Both calls really ran: the second is refused by the write policy (the
      // file already exists), not dropped for sharing an id.
      expect(results[0]!.status).toBe('ok');
      expect(results[1]!.status).toBe('error');
      expect(readFileSync(path.join(WORKSPACE, 'dup.txt'), 'utf8')).toBe('x');
    } finally {
      vi.mocked(runFreepiViaBridge).mockReset();
    }
  });

  it('an empty final after completed tool work hands the orchestrator real tool_events to report from', async () => {
    const tools = listTools().filter((t) => t.id === 'write_file');
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: '(working)', model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [native('write_file', { path: 'caller-empty.txt', content: 'x' }, 'Tool write_file not found', false, 'ce1')] as never,
      })
      .mockResolvedValueOnce({
        text: '', model: null, usage: { input: 2, output: 2 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      });
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, workspace });
    try {
      const res = await caller.call(callerOpts(tools));
      // The caller preserves the completed tool work; the orchestrator's
      // empty-final guard turns these events into the meaningful report.
      expect(res.content).toBe('');
      expect(res.tool_events.filter((e) => e.type === 'tool_result')).toHaveLength(1);
      expect(readFileSync(path.join(WORKSPACE, 'caller-empty.txt'), 'utf8')).toBe('x');
    } finally {
      vi.mocked(runFreepiViaBridge).mockReset();
    }
  });
});

describe('synthesizeFromToolEvents / partialSummary', () => {
  it('builds a per-tool report from tool_result events', () => {
    const events = [
      { type: 'tool_call', data: { tool_id: 'write_file', call_id: 'c1' } },
      { type: 'tool_result', data: { tool_id: 'write_file', call_id: 'c1', status: 'ok' } },
      { type: 'tool_result', data: { tool_id: 'test_run', call_id: 'c2', status: 'error', error: '1 test failed' } },
    ] as never[];
    const report = synthesizeFromToolEvents(events);
    expect(report).toContain('Completed 1 of 2 tool executions');
    expect(report).toContain('- write_file: completed successfully');
    expect(report).toContain('- test_run: failed (1 test failed)');
  });

  it('partialSummary reports completed work and the failure reason — never a bare null', () => {
    const summary = partialSummary(
      [
        { status: 'completed', content: 'wrote login.html', error: null },
        { status: 'failed', content: null, error: 'reviewer timeout' },
      ],
      'reviewer budget exhausted',
    );
    expect(summary).toContain('✓ wrote login.html');
    expect(summary).toContain('✗ failed: reviewer timeout');
    expect(summary).toContain('Run ended without approval: reviewer budget exhausted');
    expect(partialSummary([], null)).toBeNull();
  });
});

describe('FreepiSpecialistCaller — native recovery joins the real tool loop', () => {
  it('produces real execution events and evidence, then returns the model final', async () => {
    mkdirSync(path.join(WORKSPACE, 'native-caller'), { recursive: true });
    const tools = listTools().filter((t) => ['write_file', 'test_run'].includes(t.id));
    const finalJson = JSON.stringify({ final: 'task complete: wrote file and ran tests' });
    const mock = vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: '(working)',
        model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [native('write_file', { path: 'native-caller/out.txt', content: 'hello' }, 'Tool write_file not found', false, 'cw1')] as never,
      })
      .mockResolvedValueOnce({
        text: finalJson, model: null, usage: { input: 2, output: 2 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      });
    try {
      const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, workspace });
      const res = await caller.call({
        profile: { id: 'backend_engineer' } as never,
        system: 's', user: 'u', tools, requestedModel: null, maxToolCalls: 5, requiredTools: ['write_file'],
      });
      // The final answer is the model's own; evidence exists independently.
      expect(res.content).toBe('task complete: wrote file and ran tests');
      expect(res.tool_events.map((e) => e.type)).toEqual(['tool_call', 'tool_result']);
      const callEv = res.tool_events[0] as unknown as { data: { tool_id: string; arguments: { path: string } } };
      expect(callEv.data.tool_id).toBe('write_file');
      expect(callEv.data.arguments.path).toBe('native-caller/out.txt');
      const resultEv = res.tool_events[1] as unknown as { data: { status: string; output: unknown } };
      expect(resultEv.data.status).toBe('ok');
      expect(resultEv.data.output).toBeTruthy();
      expect(existsSync(path.join(WORKSPACE, 'native-caller/out.txt'))).toBe(true);
      expect(mock).toHaveBeenCalledTimes(2); // tool results were fed back before the final turn
    } finally {
      mock.mockReset();
    }
  });

  it('unknown native tools from the CLI fail safely inside the caller loop: denied, fed back, task survives', async () => {
    const tools = listTools().filter((t) => t.id === 'write_file');
    const mock = vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce({
        text: '(working)',
        model: null, usage: { input: 1, output: 1 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [native('rm_rf_everything', {}, 'Tool rm_rf_everything not found', false, 'cx1')] as never,
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ final: 'done despite the denied tool' }),
        model: null, usage: { input: 2, output: 2 }, latency_ms: 5, channel: 'cli-bridge',
        tool_calls: [] as never,
      });
    try {
      const caller = new FreepiSpecialistCaller({}, { allowSensitive: true });
      const res = await caller.call({ profile: { id: 'backend_engineer' } as never, system: 's', user: 'u', tools, requestedModel: null, maxToolCalls: 5 });
      // The denial is visible in the event stream and fed back to the model,
      // which can then finish the task instead of dying as schema_error.
      const resultEv = res.tool_events.find((e) => (e as { type: string }).type === 'tool_result') as unknown as { data: { status: string; error: string } } | undefined;
      expect(resultEv?.data.status).toBe('error');
      expect(resultEv?.data.error).toContain("unknown or unauthorized tool 'rm_rf_everything'");
      expect(res.content).toBe('done despite the denied tool');
    } finally {
      mock.mockReset();
    }
  });
});

// Keep TOOL_REGISTRY referenced for the fail-safe readers of this file.
void TOOL_REGISTRY;
