/**
 * Tool discovery — the catalog a model is offered comes from the real registry,
 * and a lookup really searches it.
 *
 * The live mission showed a model writing "tool_search ... returned No matching
 * tools found" for `dev_server_start` while the tool was registered all along:
 * the harness had no tool by that name, so the lookup was invented. Now
 * `tool_search` is a real registry tool, every specialist profile may call it,
 * and both FreePi paths search the same registry the engines execute from.
 */
import { describe, expect, it } from 'vitest';
import { listTools, TOOL_REGISTRY, setModuleRunner } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';
import { defaultProfiles } from '../src/agent-core/personas';

const REQUIRED = ['dev_server_start', 'browser_navigate', 'api_tuning', 'test_run', 'connect_execute'];

const search = async (query: string) => {
  const { record } = await executeToolCall(
    { call_id: `search_${query}`, tool_id: 'tool_search', agent_id: 'specialist-backend', arguments: { query } },
    { policy: 'autonomous', agentId: 'specialist-backend', missionId: 'msn_discovery', traceId: 'trc_discovery' } as never,
  );
  expect(record.status).toBe('ok');
  return (record.output as { matches: { tool_id: string }[] }).matches.map((m) => m.tool_id);
};

describe('tool discovery is the real registry', () => {
  it('every required engine tool is registered and listed in the model catalog', () => {
    const listed = new Set(listTools().map((t) => t.id));
    for (const id of REQUIRED) {
      expect(TOOL_REGISTRY[id], `${id} registered`).toBeTruthy();
      expect(listed.has(id), `${id} in catalog`).toBe(true);
    }
  });

  it('tool_search really searches the registry for every required tool', async () => {
    expect(await search('preview server')).toContain('dev_server_start');
    expect(await search('browser')).toContain('browser_navigate');
    expect(await search('api tuning')).toContain('api_tuning');
    expect(await search('test runner')).toContain('test_run');
    expect(await search('connector execute')).toContain('connect_execute');
  });

  it('an exact id ranks first and the registry never invents a match', async () => {
    const { record: exact } = await executeToolCall(
      { call_id: 'exact', tool_id: 'tool_search', agent_id: 'specialist-backend', arguments: { query: 'dev_server_start' } },
      { policy: 'autonomous' } as never,
    );
    const matches = (exact.output as { matches: { tool_id: string; arguments: { name: string }[] }[] }).matches;
    expect(matches[0]!.tool_id).toBe('dev_server_start');
    expect(matches[0]!.arguments.map((a) => a.name)).toEqual(expect.arrayContaining(['cwd']));
    expect(await search('zzzz_no_such_engine')).toEqual([]);
  });

  it('the registry is the only source: every profile may discover, and nothing executes during a search', async () => {
    for (const p of defaultProfiles()) expect(p.allowed_tools).toContain('tool_search');
    let executed = 0;
    setModuleRunner(async () => {
      executed += 1;
      return {} as never;
    });
    try {
      await search('terminal');
      expect(executed).toBe(0);
    } finally {
      setModuleRunner(null);
    }
  });

  it('unknown tools are still rejected after a successful search', async () => {
    const { record } = await executeToolCall(
      { call_id: 'nope', tool_id: 'tool_search_and_execute', agent_id: 'specialist-backend', arguments: { query: 'browser' } },
      { policy: 'autonomous' } as never,
    );
    expect(record.status).toBe('error');
    expect(String(record.error)).toContain('Unknown tool');
  });
});
