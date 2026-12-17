/**
 * Stage 1 — autonomous execution.
 *
 * The normal mission cycle executes registered tools without a human grant.
 * The only stop is the central execution policy, which refuses destructive,
 * secret-reading and remote-mutating calls with a code the agent can act on —
 * on the JSON path and the native path alike, and never as an approval park.
 */
import { describe, expect, it, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BridgeHub } from '../src/bridge-hub';
import { listTools, setModuleRunner } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';
import { createBridgeWorkspace } from '../src/tools/bridge-fs';
import { recoverNativeToolCalls } from '../src/agent-core/native-tools';
import { evaluateToolPolicy } from '../src/tools/policy';
import { createNodeWorkspace } from '../src/tools/workspace';
import type { NativeToolCall } from '../src/providers/freepi-bridge';

vi.mock('../src/providers/freepi-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/providers/freepi-bridge')>();
  return { ...actual, runFreepiViaBridge: vi.fn() };
});
import { runFreepiViaBridge } from '../src/providers/freepi-bridge';
import { FreepiSpecialistCaller } from '../src/agent-core/freepi-caller';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-autonomous-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const { runModuleOp } = await import('../../bridge/module-ops.mjs');

type EngineFn = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
const ENGINE_FNS: Record<string, Record<string, EngineFn>> = {
  terminal: { terminal_exec: (a) => runModuleOp('terminal', 'terminal_exec', a) },
  test_runner: { test_run: (a) => runModuleOp('test_runner', 'test_run', a) },
};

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
        .then(() => (fn ? fn(msg.args ?? {}) : Promise.reject(new Error(`unknown engine/op ${msg.engine}/${msg.op}`))))
        .then((result) => hub.handleBridgeMessage(JSON.stringify({ type: 'module_response', id: msg.id, ok: true, result }), fakeBridge as unknown as WebSocket))
        .catch((err) => hub.handleBridgeMessage(JSON.stringify({ type: 'module_response', id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }), fakeBridge as unknown as WebSocket));
    },
  };
  (hub as unknown as { bridge: Stub | null }).bridge = fakeBridge;
  return hub;
}

let hub: BridgeHub;
let workspace: Awaited<ReturnType<typeof createNodeWorkspace>>;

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

// A mission call: autonomous policy, and deliberately NO allowSensitive grant.
const missionCtx = (extra: Record<string, unknown> = {}) => ({
  runId: 'run_auto',
  agentId: 'backend_engineer',
  allowSensitive: false,
  policy: 'autonomous' as const,
  cache: undefined,
  workspace: workspace!,
  ...extra,
});

const call = (toolId: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  executeToolCall({ call_id: 'call_1', tool_id: toolId, agent_id: 'backend_engineer', arguments: args }, missionCtx(extra) as never);

describe('execution policy — the single decision point', () => {
  it('allows ordinary workspace and process work', () => {
    expect(evaluateToolPolicy('terminal_exec', { argv: ['node', '-e', 'console.log(1)'] }).decision).toBe('allow');
    expect(evaluateToolPolicy('write_file', { path: 'out/a.txt' }).decision).toBe('allow');
    expect(evaluateToolPolicy('test_run', { kind: 'tests' }).decision).toBe('allow');
    expect(evaluateToolPolicy('browser_navigate', { url: 'https://example.com' }).decision).toBe('allow');
  });

  it('refuses destruction, history rewrites, remote mutation and secret reads with codes', () => {    expect(evaluateToolPolicy('terminal_exec', { argv: ['rm', '-rf', '/'] }).code).toBe('POLICY_DESTRUCTIVE_COMMAND');
    expect(evaluateToolPolicy('terminal_exec', { argv: ['git', 'reset', '--hard', 'HEAD~3'] }).code).toBe('POLICY_HISTORY_REWRITE');
    expect(evaluateToolPolicy('terminal_exec', { argv: ['git', 'push', 'origin', 'main'] }).code).toBe('POLICY_REMOTE_MUTATION');
    expect(evaluateToolPolicy('terminal_exec', { argv: ['cat', '.env'] }).code).toBe('POLICY_SECRET_READ');
    expect(evaluateToolPolicy('read_file', { path: '.env' }).code).toBe('POLICY_SECRET_READ');
    // Every denial carries a remedy the agent can act on.
    const denied = evaluateToolPolicy('terminal_exec', { argv: ['rm', '-rf', '/'] });
    expect(denied.decision).toBe('deny');
    expect(denied.remedy).toBeTruthy();
  });

  it('cannot be bypassed by an allowSensitive grant or the autonomous policy', async () => {
    // The strongest grant a caller can pass: sensitive allowed AND autonomous.
    const granted = await executeToolCall(
      { call_id: 'call_grant', tool_id: 'terminal_exec', agent_id: 'backend_engineer', arguments: { argv: ['rm', '-rf', '/'] } },
      missionCtx({ allowSensitive: true }) as never,
    );
    expect(granted.record.status).toBe('blocked');
    expect(granted.record.error_code).toBe('POLICY_DESTRUCTIVE_COMMAND');
    expect(granted.record.engine?.error_class).toBe('policy_blocked');
    // And the same command through the shell-string runtime tool.
    const runtime = await executeToolCall(
      { call_id: 'call_runtime', tool_id: 'runtime_exec', agent_id: 'backend_engineer', arguments: { command: 'rm -rf /' } },
      missionCtx({ allowSensitive: true }) as never,
    );
    expect(runtime.record.status).toBe('blocked');
    expect(runtime.record.error_code).toBe('POLICY_DESTRUCTIVE_COMMAND');
  });
});

describe('tool runtime — a mission executes tools with no human approval', () => {
  it('runs terminal_exec with allowSensitive false', async () => {
    const { record } = await call('terminal_exec', { argv: ['node', '-e', 'console.log("autonomous-" + 7)'] });
    expect(record.status).toBe('ok');
    expect((record.output as { stdout: string }).stdout).toContain('autonomous-7');
  });

  it('runs write_file and create_directory with allowSensitive false', async () => {
    const dir = await call('create_directory', { path: 'auto-out' });
    expect(dir.record.status).toBe('ok');
    const file = await call('write_file', { path: 'auto-out/note.txt', content: 'real bytes' });
    expect(file.record.status).toBe('ok');
    expect(readFileSync(path.join(WORKSPACE, 'auto-out/note.txt'), 'utf8')).toBe('real bytes');
  });

  it('blocks a destructive command with a code and a remedy, never as permission_denied', async () => {
    const { record } = await call('terminal_exec', { argv: ['rm', '-rf', '/'] });
    expect(record.status).toBe('blocked');
    expect(record.error_code).toBe('POLICY_DESTRUCTIVE_COMMAND');
    expect(record.remedy).toBeTruthy();
    expect(record.status).not.toBe('permission_denied');
  });

  it('blocks a secret-file read on the file tools', async () => {
    mkdirSync(path.join(WORKSPACE, 'secret-dir'), { recursive: true });
    writeFileSync(path.join(WORKSPACE, '.env'), 'TOKEN=do-not-leak');
    const { record } = await call('read_file', { path: '.env' });
    expect(record.status).toBe('blocked');
    expect(record.error_code).toBe('POLICY_SECRET_READ');
    expect(JSON.stringify(record)).not.toContain('do-not-leak');
  });

  it('manual (chat) callers keep the explicit grant for approval-gated tools (delete stays blocked)', async () => {
    const { record } = await executeToolCall(
      { call_id: 'call_chat', tool_id: 'delete_file', agent_id: 'assistant', arguments: { path: 'auto-out/note.txt', confirm: true } },
      { runId: 'run_chat', agentId: 'assistant', allowSensitive: false, workspace: workspace! } as never,
    );
    expect(record.status).toBe('permission_denied');
  });
});

describe('native path — same policy, same verdict, no park', () => {
  const native = (name: string, args: Record<string, unknown>, executed = false): NativeToolCall =>
    ({ id: `call_${name}`, name, arguments: args, result: '', is_error: false, executed });

  it('a native call the CLI really executed is credited when policy allows it', async () => {
    const { outcomes, denied } = await recoverNativeToolCalls({
      calls: [native('write_file', { path: 'native-ok.txt', content: 'ok' }, true)],
      allowed: new Set(['write_file']),
      agentId: 'backend_engineer',
      allowSensitive: false,
      policy: 'autonomous',
      workspace: workspace!,
    });
    expect(outcomes[0]!.record?.status).toBe('ok');
    expect(denied).toEqual([]);
  });

  it('a native destructive call is blocked with a code and requests no approval', async () => {
    const { outcomes, events, denied } = await recoverNativeToolCalls({
      calls: [native('bash', { command: 'rm -rf /' }, true)],
      allowed: new Set(['terminal_exec']),
      agentId: 'backend_engineer',
      allowSensitive: false,
      policy: 'autonomous',
      workspace: workspace!,
    });
    expect(denied).toEqual([]);
    expect(outcomes[0]!.record).toBeNull();
    const result = events.find((e) => (e as { type: string }).type === 'tool_result') as unknown as {
      data: { status: string; error_code: string; remedy: string };
    };
    expect(result.data.status).toBe('blocked');
    expect(result.data.error_code).toBe('POLICY_DESTRUCTIVE_COMMAND');
    expect(result.data.remedy).toBeTruthy();
    expect(existsSync(path.join(WORKSPACE, 'never'))).toBe(false);
  });
});

describe('model identity — the reported model is the one that ran', () => {
  const callerOpts = () => ({
    profile: { id: 'backend_engineer' } as never,
    system: 's',
    user: 'u',
    tools: listTools().filter((t) => t.id === 'read_file'),
    requestedModel: null,
    maxToolCalls: 2,
    requiredTools: [],
  });

  it('reports the bridge model instead of the "freepi-cli" placeholder', async () => {
    vi.mocked(runFreepiViaBridge).mockResolvedValueOnce({
      text: '{"final":"done"}',
      model: 'freepi:glm-5.3-flash',
      usage: { input: 1, output: 1 },
      latency_ms: 5,
      channel: 'cli-bridge',
      tool_calls: [] as never,
    });
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, policy: 'autonomous', workspace: workspace! });
    const res = await caller.call(callerOpts());
    expect(res.model_id).toBe('freepi:glm-5.3-flash');
    expect(res.model_id).not.toBe('freepi-cli');
  });

  it('records "unknown" when the bridge announces no model', async () => {
    vi.mocked(runFreepiViaBridge).mockResolvedValueOnce({
      text: '{"final":"done"}',
      model: null,
      usage: { input: 1, output: 1 },
      latency_ms: 5,
      channel: 'cli-bridge',
      tool_calls: [] as never,
    });
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: true, policy: 'autonomous', workspace: workspace! });
    const res = await caller.call(callerOpts());
    expect(res.model_id).toBe('unknown');
  });
});

describe('workspace isolation — a mission only sees its own directory', () => {
  it('prefixes every filesystem call with the mission directory', async () => {
    const bodies: Record<string, unknown>[] = [];
    const env = {
      FREEPI_BRIDGE_HUB: {
        idFromName: () => 'primary',
        get: () => ({
          fetch: async (_url: string, init: { body: string }) => {
            bodies.push(JSON.parse(init.body) as Record<string, unknown>);
            return Response.json({ ok: true, result: null });
          },
        }),
      },
    } as never;
    const scoped = createBridgeWorkspace(env, '/root', 'missions/msn_one');
    await scoped.fs.writeFile('/root/a.txt', 'x');
    await scoped.fs.rename('/root/a.txt', '/root/b.txt');
    expect(bodies[0]).toMatchObject({ op: 'write_file', path: 'missions/msn_one/a.txt' });
    expect(bodies[1]).toMatchObject({ op: 'move_file', from: 'missions/msn_one/a.txt', to: 'missions/msn_one/b.txt' });
  });

  it('starts a mission terminal command inside the mission directory by default', async () => {
    const seen: Record<string, unknown>[] = [];
    setModuleRunner(async (_engine, _op, args) => {
      seen.push(args);
      return { stdout: 'ok', stderr: '', exit_code: 0 };
    });
    try {
      await call('terminal_exec', { argv: ['pwd'] }, { workspacePrefix: 'missions/msn_one' });
      expect(seen[0]!.cwd).toBe('missions/msn_one');
    } finally {
      // restore the real engine runner for the remaining tests
      setModuleRunner(async (engine, op, args) => {
        const res = await hub.handleModuleForward(
          new Request('https://hub/module', { method: 'POST', body: JSON.stringify({ engine, op, args }), headers: { 'content-type': 'application/json' } }),
        );
        const data = (await res.json()) as { ok?: boolean; result?: unknown; error?: { message?: string } | string };
        if (res.status !== 200 || data.ok !== true) throw new Error('module call failed');
        return data.result;
      });
    }
  });

  it('never lets a mission command leave its workspace directory', async () => {
    const seen: Record<string, unknown>[] = [];
    const real = async (engine: string, op: string, args: Record<string, unknown>) => {
      const res = await hub.handleModuleForward(
        new Request('https://hub/module', { method: 'POST', body: JSON.stringify({ engine, op, args }), headers: { 'content-type': 'application/json' } }),
      );
      const data = (await res.json()) as { ok?: boolean; result?: unknown };
      if (res.status !== 200 || data.ok !== true) throw new Error('module call failed');
      return data.result;
    };
    setModuleRunner(async (engine, op, args) => {
      seen.push(args);
      return { stdout: 'ok', stderr: '', exit_code: 0 } as never;
    });
    try {
      const ctx = { workspacePrefix: 'missions/msn_one' };
      await call('terminal_exec', { argv: ['pwd'], cwd: 'src' }, ctx);
      expect(seen[0]!.cwd).toBe('missions/msn_one/src');
      await call('terminal_exec', { argv: ['pwd'], cwd: 'missions/msn_one/sub' }, ctx);
      expect(seen[1]!.cwd).toBe('missions/msn_one/sub');
      await call('dev_server_start', {}, ctx);
      expect(seen[2]!.cwd).toBe('missions/msn_one');

      const up = await call('terminal_exec', { argv: ['pwd'], cwd: '..' }, ctx);
      expect(up.record.status).toBe('error');
      expect(up.record.error).toContain('outside the mission workspace');
      const sideways = await call('terminal_exec', { argv: ['pwd'], cwd: 'missions/msn_one/../msn_two' }, ctx);
      expect(sideways.record.status).toBe('error');
      expect(seen).toHaveLength(3);
    } finally {
      setModuleRunner(real);
    }
  });
});
