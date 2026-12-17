/**
 * Stage 2 — the four execution engines, proven on the real engines.
 *
 * There is no engine mock: the module runner mirrors the bridge's own dispatch
 * (`moduleOps` runs real child processes, `browserOps` drives real headless
 * Chromium) and `apiTuningRunner` runs the real D1 op. Only the transport
 * between worker and bridge is replaced, which is what the production hub does.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { WorkspaceRuntime } from '../src/tools/workspace';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-engines-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

const CHROMIUM = '/vercel/sandbox/.mini/pw-browsers/chromium-1248/chrome-linux64/chrome';
if (!process.env.FREEPI_CHROMIUM_PATH && existsSync(CHROMIUM)) process.env.FREEPI_CHROMIUM_PATH = CHROMIUM;

const { setModuleRunner, TOOL_REGISTRY } = await import('../src/tools/registry');
const { createNodeWorkspace } = await import('../src/tools/workspace');
const { evaluateToolPolicy, classOfTool } = await import('../src/tools/policy');
const { invokeEngine, listEngineCapabilities, engineRegistryGaps, engineForTool } = await import(
  '../src/neuromesh/engines'
);
const { apiTuningRunner } = await import('../src/api-tuning');
const { createMemoryDb } = await import('./helpers/d1-memory');
const { runModuleOp } = await import('../../bridge/module-ops.mjs');
const { browserOps } = await import('../../bridge/browser-ops.mjs');

/** The same dispatch the bridge runs for a `module` message. */
async function dispatchModule(engine: string, op: string, args: Record<string, unknown>): Promise<unknown> {
  if (engine === 'browser') {
    const fn = (browserOps as unknown as Record<string, (a: Record<string, unknown>) => Promise<unknown>>)[op];
    if (!fn) throw new Error(`unknown browser op '${op}'`);
    return fn(args);
  }
  return runModuleOp(engine as never, op as never, args as never);
}

let workspace: WorkspaceRuntime;
let server: Server;
let pageUrl = '';
let apiRunner: ((op: string, args: Record<string, unknown>) => Promise<unknown>) | null = null;

beforeAll(async () => {
  setModuleRunner(dispatchModule);
  const created = await createNodeWorkspace(WORKSPACE);
  if (!created) throw new Error('node workspace unavailable');
  workspace = created;

  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><head><title>Engine Page</title></head><body><h1>real browser engine</h1></body></html>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  pageUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

  const schema = readFileSync(path.join(process.cwd(), 'd1/schema.sql'), 'utf8');
  apiRunner = apiTuningRunner(createMemoryDb([schema]) as never, {} as never);
});

afterAll(() => {
  server.close();
  rmSync(WORKSPACE, { recursive: true, force: true });
});

const ctx = (mission = 'msn_engine_test', agent = 'specialist-engineer') => ({
  mission_id: mission,
  trace_id: `trc_${mission}`,
  agent_id: agent,
  workspace,
});

describe('Stage 2 — capability discovery', () => {
  it('lists exactly the registry-tagged capabilities of all four engines', () => {
    const all = listEngineCapabilities();
    const byEngine = (id: string) => all.filter((c) => c.engine === id).map((c) => c.capability).sort();
    expect(byEngine('terminal')).toEqual(['runtime_exec', 'terminal_exec']);
    expect(byEngine('browser')).toEqual(['browser_eval', 'browser_navigate', 'browser_screenshot']);
    expect(byEngine('api-tuning')).toEqual(['api_tuning']);
    expect(byEngine('test-runner')).toEqual(['test_run']);
    // Discovery is the registry: nothing hand-listed, nothing missing.
    for (const c of all) {
      expect(TOOL_REGISTRY[c.capability]?.engine).toBe(c.engine);
      expect(engineForTool(c.capability)).toBe(c.engine);
      expect(c.registered).toBe(true);
      expect(Object.keys(c.input_schema).length).toBeGreaterThan(0);
      expect(c.timeout_ms).toBeGreaterThan(0);
    }
    expect(engineRegistryGaps()).toEqual([]);
  });

  it('reports real policy classes and every error class an engine can return', () => {
    const all = listEngineCapabilities();
    expect(all.find((c) => c.capability === 'runtime_exec')?.policy_class).toBe('process');
    expect(all.find((c) => c.capability === 'terminal_exec')?.policy_class).toBe(classOfTool('terminal_exec'));
    for (const c of all) {
      expect(c.error_classes).toContain('policy_blocked');
      expect(c.error_classes).toContain('timeout');
      expect(c.error_classes).toContain('cancelled');
    }
  });
});

describe('Stage 2 — terminal engine (real process)', () => {
  it('runs a real command and returns stdout plus mission/trace/agent evidence', async () => {
    const result = await invokeEngine(
      { engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['echo', 'engine-live'] } },
      ctx(),
    );
    expect(result.ok).toBe(true);
    expect(String((result.output as { stdout: string }).stdout)).toContain('engine-live');
    expect(result.evidence.engine).toBe('terminal');
    expect(result.evidence.capability).toBe('terminal_exec');
    expect(result.evidence.mission_id).toBe('msn_engine_test');
    expect(result.evidence.trace_id).toBe('trc_msn_engine_test');
    expect(result.evidence.agent_id).toBe('specialist-engineer');
    expect(result.evidence.output_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(result.evidence.error_class).toBeNull();
  });

  it('produces one independent evidence record per invocation', async () => {
    const a = await invokeEngine({ engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['echo', 'a'] } }, ctx());
    const b = await invokeEngine({ engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['echo', 'b'] } }, ctx());
    expect(a.evidence.output_digest).not.toBe(b.evidence.output_digest);
    expect(a.evidence.started_at).not.toBeUndefined();
  });

  it('starts the command inside the mission workspace', async () => {
    mkdirSync(path.join(WORKSPACE, 'missions', 'msn_ws'), { recursive: true });
    const result = await invokeEngine(
      { engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['pwd'] } },
      { ...ctx('msn_ws'), workspace_prefix: 'missions/msn_ws' },
    );
    expect(result.ok).toBe(true);
    expect(String((result.output as { stdout: string }).stdout).trim()).toBe(path.join(WORKSPACE, 'missions', 'msn_ws'));
  });

  it('refuses to start outside the workspace (real filesystem boundary)', async () => {
    const result = await invokeEngine(
      { engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['pwd'] } },
      { ...ctx(), workspace_prefix: '../outside' },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('reports a real deadline as the timeout class', async () => {
    const result = await invokeEngine(
      {
        engine: 'terminal',
        capability: 'terminal_exec',
        arguments: { argv: ['node', '-e', 'setTimeout(()=>{},3000)'], timeout_ms: 250 },
      },
      ctx(),
    );
    expect(result.error_class).toBe('timeout');
    expect((result.output as { timed_out?: boolean }).timed_out).toBe(true);
  }, 30_000);

  it('reports a cancelled call as the cancelled class without running it', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await invokeEngine(
      { engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['echo', 'never'] } },
      { ...ctx(), signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('cancelled');
  });

  it('validates arguments at the boundary', async () => {
    const result = await invokeEngine({ engine: 'terminal', capability: 'terminal_exec', arguments: { argv: [] } }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('validation');
  });
});

describe('Stage 2 — central policy cannot be bypassed by the engine layer', () => {
  it('blocks a destructive terminal command with a policy code and remedy', async () => {
    const result = await invokeEngine(
      { engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['rm', '-rf', '/'] } },
      ctx(),
    );
    expect(result.status).toBe('blocked');
    expect(result.error_class).toBe('policy_blocked');
    expect(result.evidence.error_code).toBe('POLICY_DESTRUCTIVE_COMMAND');
    expect(String(result.error)).toContain('destructive');
  });

  it('blocks the same command arriving through runtime_exec', () => {
    const decision = evaluateToolPolicy('runtime_exec', { command: 'rm -rf /' });
    expect(decision.decision).toBe('deny');
    expect(decision.code).toBe('POLICY_DESTRUCTIVE_COMMAND');
  });

  it('blocks a destructive argv hidden in a JSON string (test_run custom)', () => {
    const decision = evaluateToolPolicy('test_run', { kind: 'custom', argv: '["rm","-rf","/"]' });
    expect(decision.decision).toBe('deny');
    expect(decision.code).toBe('POLICY_DESTRUCTIVE_COMMAND');
  });

  it('blocks remote mutation and secret reads on every process tool', () => {
    for (const toolId of ['terminal_exec', 'runtime_exec', 'test_run']) {
      const remote = evaluateToolPolicy(toolId, { command: 'git push origin main', argv: ['git', 'push', 'origin', 'main'] });
      expect(remote.code).toBe('POLICY_REMOTE_MUTATION');
      const secret = evaluateToolPolicy(toolId, { command: 'cat .dev.vars', argv: ['cat', '.dev.vars'] });
      expect(secret.code).toBe('POLICY_SECRET_READ');
    }
  });

  it('still allows ordinary workspace tools (no approval, no policy denial)', () => {
    expect(evaluateToolPolicy('test_run', { kind: 'tests' }).decision).toBe('allow');
    expect(evaluateToolPolicy('write_file', { path: 'missions/x/notes.md', content: 'hi' }).decision).toBe('allow');
    expect(evaluateToolPolicy('terminal_exec', { argv: ['npm', 'test'] }).decision).toBe('allow');
  });
});

describe('Stage 2 — test-runner engine (real verification process)', () => {
  it('runs a real custom command and reports a structured pass', async () => {
    const result = await invokeEngine(
      {
        engine: 'test-runner',
        capability: 'test_run',
        arguments: { kind: 'custom', argv: '["node","-e","console.log(\'runner-ok\')"]' },
      },
      ctx(),
    );
    expect(result.ok).toBe(true);
    expect(result.evidence.engine).toBe('test-runner');
    const output = result.output as { passed: boolean; stdout: string };
    expect(output.passed).toBe(true);
    expect(String(output.stdout)).toContain('runner-ok');
  }, 60_000);

  it('rejects an unknown verification kind at the boundary', async () => {
    const result = await invokeEngine({ engine: 'test-runner', capability: 'test_run', arguments: { kind: 'nonsense' } }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('validation');
  });
});

describe('Stage 2 — browser engine (real headless Chromium)', () => {
  it('navigates a real page and returns its title and text', async () => {
    const result = await invokeEngine(
      { engine: 'browser', capability: 'browser_navigate', arguments: { url: pageUrl } },
      { ...ctx('msn_browser', 'specialist-reviewer'), allowed_hosts: ['127.0.0.1'] },
    );
    expect(result.ok).toBe(true);
    expect((result.output as { title: string }).title).toBe('Engine Page');
    expect(String((result.output as { body_text: string }).body_text)).toContain('real browser engine');
    expect(result.evidence.engine).toBe('browser');
    expect(result.evidence.agent_id).toBe('specialist-reviewer');
  }, 90_000);

  it('evaluates in the real page and validates a missing url', async () => {
    const evaluated = await invokeEngine(
      { engine: 'browser', capability: 'browser_eval', arguments: { url: pageUrl, script: 'document.querySelector("h1").textContent' } },
      { ...ctx(), allowed_hosts: ['127.0.0.1'] },
    );
    expect(evaluated.ok).toBe(true);
    expect((evaluated.output as { result: unknown }).result).toBe('real browser engine');

    const invalid = await invokeEngine({ engine: 'browser', capability: 'browser_navigate', arguments: {} }, ctx());
    expect(invalid.ok).toBe(false);
    expect(invalid.error_class).toBe('validation');
  }, 90_000);
});

describe('Stage 2 — API Tuning engine (real D1 op)', () => {
  it('runs the real key_status op against a real SQLite database', async () => {
    const result = await invokeEngine(
      { engine: 'api-tuning', capability: 'api_tuning', arguments: { op: 'key_status' } },
      { ...ctx(), api_tuning: apiRunner ?? undefined },
    );
    expect(result.ok).toBe(true);
    expect(result.evidence.engine).toBe('api-tuning');
    expect(result.output).toMatchObject({ engine: 'api_tuning', op: 'key_status', object: 'list' });
    expect(Array.isArray((result.output as { data: unknown[] }).data)).toBe(true);
  });

  it('reports not_configured — never a fake success — when the engine is absent', async () => {
    const result = await invokeEngine(
      { engine: 'api-tuning', capability: 'api_tuning', arguments: { op: 'key_status' } },
      ctx(),
    );
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('not_configured');
  });
});

describe('Stage 2 — engine/capability contract', () => {
  it('rejects a capability that belongs to another engine', async () => {
    const result = await invokeEngine({ engine: 'browser', capability: 'terminal_exec', arguments: { argv: ['echo', 'x'] } }, ctx());
    expect(result.ok).toBe(false);
    expect(result.error_class).toBe('unknown_capability');
    expect(result.evidence.error_code).toBe('ENGINE_CAPABILITY_MISMATCH');
  });

  it('digest is a real hash of the output', async () => {
    const result = await invokeEngine({ engine: 'terminal', capability: 'terminal_exec', arguments: { argv: ['echo', 'hash-me'] } }, ctx());
    const expected = createHash('sha256').update(JSON.stringify(result.output)).digest('hex');
    expect(result.evidence.output_digest).toBe(expected);
  });
});
