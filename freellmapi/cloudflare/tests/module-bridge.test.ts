/**
 * Stage 5 integration tests: Module Bridge + Tool Registry. The four module
 * tools are discovered through TOOL_REGISTRY, executed through the real Tool
 * Runtime (permission gates included), and their handlers call a module runner
 * wired to a real BridgeHub Durable Object paired with a real bridge module
 * dispatcher over an in-process WebSocket pair. The bridge side executes for
 * real inside the workspace sandbox.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BridgeHub } from '../src/bridge-hub';
import { TOOL_REGISTRY, setModuleRunner, listTools } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';
import type { ToolCallRequest } from '../src/tools/protocol';

// fs-ops.mjs captures WORKSPACE_ROOT from the environment at import time, so
// the env must be set BEFORE the bridge modules are imported (static imports
// hoist above the assignment below and would pin the wrong workspace).
const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-integration-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;
// The browser engine's SSRF gate (Phase 1B) blocks private addresses; this
// suite navigates a real local HTTP server, so declare it in-scope.
process.env.FREEPI_ALLOWED_HOSTS = '127.0.0.1';

const { runModuleOp } = await import('../../bridge/module-ops.mjs');
const { browserOps } = await import('../../bridge/browser-ops.mjs');

// Pair a real BridgeHub with a fake bridge WebSocket that dispatches module
// ops to the REAL bridge-side engines (module-ops.mjs / browser-ops.mjs).
type HubMessage = { type: string; id: string; engine: string; op: string; args?: Record<string, unknown> };
type EngineFn = (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
const ENGINE_FNS: Record<string, Record<string, EngineFn>> = {
  terminal: { terminal_exec: (a) => runModuleOp('terminal', 'terminal_exec', a) },
  test_runner: { test_run: (a) => runModuleOp('test_runner', 'test_run', a) },
  browser: Object.fromEntries(
    Object.entries(browserOps).map(([op, fn]) => [op, fn as EngineFn]),
  ),
};

function pairHubWithRealBridgeEngines(): BridgeHub {
  const hub = new BridgeHub({} as never, {} as never);
  type Stub = { send: (s: string) => void; readyState: number };
  const fakeBridge: Stub = {
    readyState: 1,
    send: (s: string) => {
      const msg = JSON.parse(s) as HubMessage;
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

const ctx = {
  runId: 'integration-run',
  agentId: 'test-agent',
  allowSensitive: true,
};

const call = async (toolId: string, args: Record<string, unknown>) => {
  const request: ToolCallRequest = { call_id: `c-${toolId}`, tool_id: toolId, agent_id: 'test-agent', arguments: args };
  return executeToolCall(request, ctx);
};

beforeAll(() => {
  const hub = pairHubWithRealBridgeEngines();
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

describe('module bridge + tool registry integration', () => {
  it('all four module tools are discoverable in the registry catalogue', () => {
    const ids = listTools().map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['terminal_exec', 'test_run', 'browser_navigate', 'browser_screenshot']));
    for (const id of ['terminal_exec', 'test_run', 'browser_navigate', 'browser_screenshot'] as const) {
      expect(TOOL_REGISTRY[id]!.description.length).toBeGreaterThan(20);
    }
  });

  it('terminal_exec runs a real command through hub -> bridge -> workspace', async () => {
    const { record } = await call('terminal_exec', { argv: ['node', '-e', 'console.log("integration-" + (20 + 22))'] });
    expect(record.status).toBe('ok');
    const out = record.output as { exit_code: number; stdout: string; engine: string };
    expect(out.exit_code).toBe(0);
    expect(out.stdout).toContain('integration-42');
    expect(out.engine).toBe('terminal');
  });

  it('terminal_exec reports a real failing command as error output, not a fake success', async () => {
    const { record } = await call('terminal_exec', { argv: ['node', '-e', 'process.exit(7)'] });
    expect(record.status).toBe('ok'); // the tool ran; the command failed
    expect((record.output as { exit_code: number }).exit_code).toBe(7);
  });

  it('test_run executes the workspace test script and reports pass/fail through the runtime', async () => {
    const { record } = await call('test_run', { kind: 'tests' });
    // No package.json in the temp workspace -> npm fails: an honest failure.
    expect(record.status).toBe('ok');
    expect((record.output as { passed: boolean }).passed).toBe(false);
  });

  it('browser_navigate reads a real local page through the full chain', async () => {
    const { createServer } = await import('node:http');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><head><title>Integration</title></head><body><p>full chain ok</p></body></html>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as { port: number }).port;
      const { record } = await call('browser_navigate', { url: `http://127.0.0.1:${port}/` });
      expect(record.status).toBe('ok');
      expect((record.output as { title: string; body_text: string }).title).toBe('Integration');
      expect((record.output as { body_text: string }).body_text).toContain('full chain ok');
    } finally {
      server.close();
    }
    // A cold real Chromium navigation needs ~4.5s on a 4-CPU box; vitest's
    // 5s default is the only thing that ever fails here, not the assertion.
  }, 20000);

  it('runtime permission gate blocks terminal_exec without approval', async () => {
    const request: ToolCallRequest = { call_id: 'c-deny', tool_id: 'terminal_exec', agent_id: 'test-agent', arguments: { argv: ['pwd'] } };
    const { record } = await executeToolCall(request, { ...ctx, allowSensitive: false });
    expect(record.status).toBe('permission_denied');
  });

  it('hub rejects module forwards with missing fields and when offline', async () => {
    const hub = pairHubWithRealBridgeEngines();
    const bad = await hub.handleModuleForward(new Request('https://hub/module', { method: 'POST', body: JSON.stringify({ engine: 'terminal' }) }));
    expect(bad.status).toBe(400);
    const hubOffline = new BridgeHub({} as never, {} as never);
    const off = await hubOffline.handleModuleForward(new Request('https://hub/module', { method: 'POST', body: JSON.stringify({ engine: 'terminal', op: 'terminal_exec' }) }));
    expect(off.status).toBe(503);
  });
});
