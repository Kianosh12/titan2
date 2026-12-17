/**
 * Stage 4 — the execution context reaches engine tools on BOTH FreePi paths.
 *
 * The native Tool Calling path and the JSON `{"tool":...}` path are separate
 * code paths in FreepiSpecialistCaller. Before this test the CLI channel built
 * its context without the API Tuning runner and without mission/trace identity,
 * so `api_tuning` was unavailable and engine evidence carried an empty trace id
 * even though the HTTP orchestrator path had them.
 *
 * Here the API Tuning engine is the real D1 runner (no mock) and Storm Connect
 * is a capture runner that records the execution context the registry hands it.
 */
import { afterAll, beforeAll, describe, expect, it, vi, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'freepi-ctx-'));
process.env.FREEPI_WORKSPACE_ROOT = WORKSPACE;

vi.mock('../src/providers/freepi-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/providers/freepi-bridge')>();
  return { ...actual, runFreepiViaBridge: vi.fn() };
});
import { runFreepiViaBridge } from '../src/providers/freepi-bridge';
import { listTools } from '../src/tools/registry';
import { FreepiSpecialistCaller } from '../src/agent-core/freepi-caller';
import { createNodeWorkspace } from '../src/tools/workspace';
import { apiTuningRunner } from '../src/api-tuning';
import { createMemoryDb } from './helpers/d1-memory';
import type { ConnectExecuteRequest } from '../src/connect/tool-runtime';
import type { FreepiChannelResult, NativeToolCall } from '../src/providers/freepi-bridge';
import type { OrchestratorEvent } from '../src/tools/protocol';

let workspace: Awaited<ReturnType<typeof createNodeWorkspace>>;
let apiRunner: (op: string, args: Record<string, unknown>) => Promise<unknown>;
const captured: ConnectExecuteRequest[] = [];

const connectCapture = {
  discover: async () => [],
  execute: async (req: ConnectExecuteRequest) => {
    captured.push(req);
    return {
      ok: true as const,
      connection_id: req.connectionId,
      connector_id: 'github',
      capability: req.capability,
      access: 'read' as const,
      data: { operation: req.capability },
    };
  },
};

beforeAll(async () => {
  workspace = await createNodeWorkspace(WORKSPACE);
  if (!workspace) throw new Error('node workspace unavailable');
  const schema = readFileSync(path.join(process.cwd(), 'd1/schema.sql'), 'utf8');
  apiRunner = apiTuningRunner(createMemoryDb([schema]) as never, {} as never);
});

afterAll(() => {
  rmSync(WORKSPACE, { recursive: true, force: true });
});

beforeEach(() => {
  captured.length = 0;
  vi.mocked(runFreepiViaBridge).mockReset();
});

const turn = (text: string, tool_calls: NativeToolCall[] = []): FreepiChannelResult => ({
  text,
  model: null,
  usage: { input: 1, output: 1 },
  latency_ms: 5,
  channel: 'cli-bridge',
  tool_calls,
});

const native = (name: string, args: Record<string, unknown>) => ({
  id: `call_${name}`,
  name,
  arguments: args,
  result: '',
  is_error: false,
  executed: false,
});

const callerOpts = (toolIds: string[]) => ({
  profile: { id: 'backend_engineer' } as never,
  system: 's',
  user: 'u',
  tools: listTools().filter((t) => toolIds.includes(t.id)),
  requestedModel: null,
  maxToolCalls: 5,
  requiredTools: [],
});

const callerFor = () =>
  new FreepiSpecialistCaller({}, {
    allowSensitive: false,
    policy: 'autonomous',
    workspace,
    apiTuning: apiRunner,
    missionId: 'msn_ctx_native',
    traceId: 'trc_run_ctx',
    connect: connectCapture as never,
  } as never);

const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const toolResult = (res: { tool_events: OrchestratorEvent[] }): OrchestratorEvent => {
  const ev = res.tool_events.find((e) => e.type === 'tool_result');
  if (!ev) throw new Error('expected a tool_result event');
  return ev;
};

const statuses = (res: { tool_events: OrchestratorEvent[] }) =>
  res.tool_events
    .filter((e) => e.type === 'tool_result')
    .map((e) => asObject(e.data).status);

describe('FreePi caller — engine context on the native and JSON paths', () => {
  it('native path: api_tuning runs the real D1 engine', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(turn('(working)', [native('api_tuning', { op: 'key_status' })]))
      .mockResolvedValueOnce(turn('{"final":"done"}'));
    const res = await callerFor().call(callerOpts(['api_tuning']));
    expect(statuses(res)).toEqual(['ok']);
    const data = asObject(toolResult(res).data);
    const output = asObject(data.output);
    expect(output.engine).toBe('api_tuning');
    expect(Array.isArray(output.data)).toBe(true);
  });

  it('JSON path: the same api_tuning engine runs with the same output shape', async () => {
    const line = JSON.stringify({ tool: 'api_tuning', call_id: 'json-api', arguments: { op: 'key_status' } });
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(turn(line))
      .mockResolvedValueOnce(turn('{"final":"done"}'));
    const res = await callerFor().call(callerOpts(['api_tuning']));
    expect(statuses(res)).toEqual(['ok']);
    const data = asObject(toolResult(res).data);
    const output = asObject(data.output);
    expect(output.engine).toBe('api_tuning');
    expect(Array.isArray(output.data)).toBe(true);
  });

  it('both paths stamp connect audit with the caller mission and trace', async () => {
    const args = { connection_id: 'conn_ctx', capability: 'repo.get', arguments: { repository: 'a/b' } };
    vi.mocked(runFreepiViaBridge)
      // native turn
      .mockResolvedValueOnce(turn('(w)', [native('connect_execute', args)]))
      .mockResolvedValueOnce(turn('{"final":"one"}'))
      // JSON turn
      .mockResolvedValueOnce(turn(JSON.stringify({ tool: 'connect_execute', call_id: 'json-conn', arguments: args })))
      .mockResolvedValueOnce(turn('{"final":"two"}'));

    const nativeRes = await callerFor().call(callerOpts(['connect_execute']));
    expect(statuses(nativeRes)).toEqual(['ok']);
    const jsonRes = await callerFor().call(callerOpts(['connect_execute']));
    expect(statuses(jsonRes)).toEqual(['ok']);

    expect(captured).toHaveLength(2);
    for (const req of captured) {
      expect(req.autonomous).toBe(true);
      expect(req.context?.mission_id).toBe('msn_ctx_native');
      expect(req.context?.execution_id).toBe('trc_run_ctx');
    }
  });

  it('a per-call connect_context (the orchestrator run id) overrides the run-level defaults on both paths', async () => {
    const args = { connection_id: 'conn_ctx', capability: 'repo.get' };
    const override = { mission_id: 'msn_per_call', execution_id: 'run_per_call', task_id: 'tsk_1' };
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(turn('(w)', [native('connect_execute', args)]))
      .mockResolvedValueOnce(turn('{"final":"one"}'))
      .mockResolvedValueOnce(turn(JSON.stringify({ tool: 'connect_execute', call_id: 'j2', arguments: args })))
      .mockResolvedValueOnce(turn('{"final":"two"}'));

    await callerFor().call({ ...callerOpts(['connect_execute']), connect_context: override } as never);
    await callerFor().call({ ...callerOpts(['connect_execute']), connect_context: override } as never);

    expect(captured).toHaveLength(2);
    for (const req of captured) {
      expect(req.context?.mission_id).toBe('msn_per_call');
      expect(req.context?.execution_id).toBe('run_per_call');
      expect(req.context?.task_id).toBe('tsk_1');
    }
  });

  it('an api_tuning call with no runner fails loudly instead of simulating', async () => {
    vi.mocked(runFreepiViaBridge)
      .mockResolvedValueOnce(turn('(w)', [native('api_tuning', { op: 'key_status' })]))
      .mockResolvedValueOnce(turn('{"final":"done"}'));
    const caller = new FreepiSpecialistCaller({}, { allowSensitive: false, policy: 'autonomous', workspace } as never);
    const res = await caller.call(callerOpts(['api_tuning']));
    expect(statuses(res)).toEqual(['error']);
    const data = asObject(toolResult(res).data);
    expect(String(data.error)).toContain('API Tuning engine is not available');
  });
});
