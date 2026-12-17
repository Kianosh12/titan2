/**
 * Engine evidence contract. The docstring in `src/tools/engine-evidence.ts`
 * promises `record.engine` (mission/agent/trace correlation plus an error
 * class) on every execution path — the runtime, the Team Orchestrator gateway
 * and its own refusals. These tests pin each classification branch and assert
 * the gateway stamps evidence on the records it refuses before the runtime.
 */
import { describe, expect, it } from 'vitest';
import { classifyEngineFailure, engineEvidenceFor, readTimedOut } from '../src/tools/engine-evidence';
import { TOOL_REGISTRY } from '../src/tools/registry';
import type { RegisteredTool } from '../src/tools/registry';
import { runThroughGateway } from '../src/tools/gateway';
import type { ToolCallRecord } from '../src/tools/protocol';

const registeredTool = (id: string): RegisteredTool => {
  const found = TOOL_REGISTRY[id];
  if (!found) throw new Error(`${id} is not registered`);
  return found;
};

const record = (over: Partial<ToolCallRecord> = {}): ToolCallRecord => ({
  call_id: 'call_1',
  tool_id: 'browser_navigate',
  agent_id: 'eng-1',
  arguments: {},
  permission: 'open',
  permission_granted: true,
  status: 'ok',
  output: null,
  error: null,
  started_at: '2026-12-12T00:00:00.000Z',
  duration_ms: 1,
  ...over,
});

const ctx = {
  runId: 'run_1',
  agentId: 'eng-1',
  allowSensitive: false,
  policy: 'autonomous' as const,
  missionId: 'msn_evidence',
  traceId: 'trc_evidence',
};

describe('classifyEngineFailure', () => {
  it('maps statuses before looking at any message', () => {
    expect(classifyEngineFailure(record({ status: 'ok' }))).toBeNull();
    expect(classifyEngineFailure(record({ status: 'blocked' }))).toBe('policy_blocked');
    expect(classifyEngineFailure(record({ status: 'permission_denied' }))).toBe('permission');
    expect(classifyEngineFailure(record({ status: 'timeout' }))).toBe('timeout');
    expect(classifyEngineFailure(record({ status: 'pending' }))).toBeNull();
    expect(classifyEngineFailure(record({ status: 'approved' }))).toBeNull();
    expect(classifyEngineFailure(record({ status: 'running' }))).toBeNull();
  });

  it('classifies error shapes the engines actually emit', () => {
    const error = (message: string, over: Partial<ToolCallRecord> = {}) =>
      classifyEngineFailure(record({ status: 'error', error: message, ...over }));

    expect(error('terminal engine timed out after 120000ms')).toBe('timeout');
    expect(error('cancelled: mission stopped by user')).toBe('cancelled');
    expect(error('bridge disconnected', { error_code: 'CANCELLED' })).toBe('cancelled');
    expect(error('blocked_destination: 127.0.0.1 is a loopback address')).toBe('policy_blocked');
    expect(error('browser engine: blocked private network address 127.0.0.1')).toBe('policy_blocked');
    expect(error("blocked internal hostname 'metadata.local'")).toBe('policy_blocked');
    expect(error("resource_not_authorized: resource 'res_x' is prepared only")).toBe('permission');
    expect(error('playwright-core is not available in this environment')).toBe('not_configured');
    expect(error("api_tuning engine: unknown op 'nope'")).toBe('validation');
    expect(error("Argument 'url' must be an absolute http(s) URL")).toBe('validation');
    expect(error('bridge exploded')).toBe('engine_error');
  });

  it('reads the bridge deadline flag from a successful-looking output', () => {
    expect(readTimedOut({ timed_out: true })).toBe(true);
    expect(readTimedOut({ timed_out: false })).toBe(false);
    expect(readTimedOut('done')).toBe(false);
    expect(readTimedOut(null)).toBe(false);
  });
});

describe('engineEvidenceFor', () => {
  it('correlates engine calls with mission, trace and agent', () => {
    const tool = registeredTool('browser_navigate');
    const evidence = engineEvidenceFor(tool, record(), ctx);
    expect(evidence).toEqual({
      engine: 'browser',
      capability: 'browser_navigate',
      mission_id: 'msn_evidence',
      trace_id: 'trc_evidence',
      agent_id: 'eng-1',
      error_class: null,
    });
  });

  it('records a timeout from the tool output even when the status is ok', () => {
    const evidence = engineEvidenceFor(registeredTool('terminal_exec'), record({ tool_id: 'terminal_exec', output: { timed_out: true } }), ctx);
    expect(evidence?.error_class).toBe('timeout');
  });

  it('stays null for tools that own no engine', () => {
    expect(engineEvidenceFor(registeredTool('tool_search'), record({ tool_id: 'tool_search' }), ctx)).toBeNull();
  });
});

describe('gateway refusals carry engine evidence', () => {
  it('stamps a blocked destination with the engine, mission and policy class', async () => {
    const { record: denied, gatewayCode } = await runThroughGateway(
      { call_id: 'call_b', tool_id: 'browser_navigate', agent_id: 'eng-1', arguments: { url: 'http://127.0.0.1:3000/' } },
      ctx,
    );
    expect(gatewayCode).toBe('blocked_destination');
    expect(denied.status).toBe('error');
    expect(denied.engine).toMatchObject({
      engine: 'browser',
      capability: 'browser_navigate',
      mission_id: 'msn_evidence',
      trace_id: 'trc_evidence',
      agent_id: 'eng-1',
      error_class: 'policy_blocked',
    });
  });

  it('stamps a prepared-only refusal as a permission decision', async () => {
    const { record: denied, gatewayCode } = await runThroughGateway(
      { call_id: 'call_p', tool_id: 'terminal_exec', agent_id: 'eng-1', arguments: { resource_id: 'res_docker_daemon', argv: ['echo', 'x'] } },
      { ...ctx, preparedOnlyResourceIds: ['res_docker_daemon'] },
    );
    expect(gatewayCode).toBe('resource_not_authorized');
    expect(denied.engine).toMatchObject({ engine: 'terminal', error_class: 'permission' });
  });
});
