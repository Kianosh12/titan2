/**
 * Gateway tests (Phase 1C/1E): runThroughGateway must block SSRF destinations
 * and prepared-only resources BEFORE the runtime runs, and delegate everything
 * else unchanged to executeToolCall.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { runThroughGateway, type GatewayContext } from '../src/tools/gateway';
import { setModuleRunner } from '../src/tools/registry';
import type { ToolCallRequest } from '../src/tools/protocol';

vi.mock('../src/tools/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tools/runtime')>();
  return { ...actual, executeToolCall: vi.fn(actual.executeToolCall) };
});
import { executeToolCall } from '../src/tools/runtime';

const baseCtx: GatewayContext = { runId: 'run-gw', agentId: 'free', allowSensitive: false };

function req(toolId: string, args: Record<string, unknown>): ToolCallRequest {
  return { call_id: 'gw-1', tool_id: toolId, agent_id: 'free', arguments: args };
}

describe('runThroughGateway', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks a private destination before the runtime sees the call', async () => {
    const result = await runThroughGateway(req('web_fetch', { url: 'http://169.254.169.254/latest/meta-data/' }), baseCtx);
    expect(result.gatewayCode).toBe('blocked_destination');
    expect(result.record.status).toBe('error');
    expect(result.record.error).toContain('blocked_destination');
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('blocks private destinations in endpoint/base_url arguments too', async () => {
    for (const key of ['endpoint', 'base_url']) {
      const result = await runThroughGateway(req('web_fetch', { [key]: 'http://127.0.0.1:6379/' }), baseCtx);
      expect(result.gatewayCode).toBe('blocked_destination');
    }
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('allows a public destination through to the runtime', async () => {
    setModuleRunner(null);
    const result = await runThroughGateway(req('web_fetch', { url: 'https://example.com/' }), baseCtx);
    expect(result.gatewayCode).toBeUndefined();
    // The real runtime ran (no module runner configured in the test env, so
    // the tool itself errors loudly — but that is the runtime's own verdict).
    expect(result.record.status).toBe('error');
    expect(String(result.record.error)).not.toContain('blocked_destination');
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });

  it('refuses prepared-only resources with resource_not_authorized', async () => {
    const result = await runThroughGateway(req('terminal_exec', { resource_id: 'res-ssh-01', command: 'ls' }), {
      ...baseCtx,
      preparedOnlyResourceIds: ['res-ssh-01'],
    });
    expect(result.gatewayCode).toBe('resource_not_authorized');
    expect(result.record.status).toBe('error');
    expect(result.record.error).toContain('resource_not_authorized');
    expect(result.record.error).toContain('prepared only');
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('delegates unknown resource ids to the runtime unchanged', async () => {
    setModuleRunner(null);
    const result = await runThroughGateway(req('now', {}), { ...baseCtx, preparedOnlyResourceIds: ['res-ssh-01'] });
    expect(result.gatewayCode).toBeUndefined();
    expect(result.record.status).toBe('ok');
    expect(executeToolCall).toHaveBeenCalledTimes(1);
  });
});
