/**
 * Regression tests for the team run's default execution route.
 *
 * Root cause being guarded: /v1/team/run only wired the FreePi CLI channel
 * when the caller named a `freepi:*` model. Agent UI sends no model, so every
 * team run fell through to the naive HTTP pool and failed as soon as those
 * upstream providers were unreachable (the 502 the user saw), even though
 * FreePi is the documented default route (same rule /v1/chat/completions
 * already applies).
 *
 * The worker handler is exercised end to end with a fake BridgeHub namespace;
 * no model or bridge is mocked away in the request path itself.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const PLANNER_PLAN = JSON.stringify({
  objective: 'answer directly',
  mode: 'direct_response',
  direct_response: 'ZANBURAK',
  tasks: [],
  synthesis_agent: 'project_manager',
});

function fakeD1(): D1Database {
  return {
    prepare() {
      return {
        bind() {
          return {
            first: async () => null,
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ success: true }),
      };
    },
  } as unknown as D1Database;
}

/** BridgeHub stand-in: records the forwarded prompts and answers the planner. */
function fakeHub(prompts: string[], reply: string = PLANNER_PLAN) {
  const stub = {
    fetch: async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { prompt?: string };
      prompts.push(body.prompt ?? '');
      return Response.json({
        ok: true,
        text: reply,
        model: 'freepi:particle',
        usage: null,
        tool_calls: [],
        latency_ms: 1,
        channel: 'cli-bridge',
      });
    },
  };
  return {
    idFromName: () => 'primary',
    get: () => stub,
  } as unknown as DurableObjectNamespace;
}

function teamRunRequest(body: Record<string, unknown>): Request {
  return new Request('https://worker.test/v1/team/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
    body: JSON.stringify(body),
  });
}

/** Read rows from the in-memory D1 fixture through its public prepare/bind surface. */
async function sqliteAll(db: D1Database, sql: string): Promise<Record<string, unknown>[]> {
  const result = await db.prepare(sql).all();
  return result.results as Record<string, unknown>[];
}

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('POST /v1/team/run default route', () => {
  // A live FreePi round trip that queues behind another turn exceeds the 5 s
  // default; this asserts the routing decision, not the latency.
  it('runs an auto (no model) request on the FreePi CLI channel, not the HTTP pool', async () => {
    const worker = (await import('../src/worker')).default;
    const prompts: string[] = [];
    const upstream = vi.fn(async () => {
      throw new Error('HTTP pool must not be called for the default FreePi route');
    });
    globalThis.fetch = upstream as unknown as typeof fetch;

    const res = await worker.fetch(teamRunRequest({ request: 'answer directly' }), {
      DB: fakeD1(),
      UNIFIED_API_KEY: 'test-key',
      FREEPI_BRIDGE_HUB: fakeHub(prompts),
    } as never);

    const text = await res.text();
    expect(res.status).toBe(200);
    expect(prompts.length).toBeGreaterThan(0);
    expect(text).toContain('ZANBURAK');
    expect(upstream).not.toHaveBeenCalled();
  }, 60_000);

  it('treats an explicit model:"auto" the same way', async () => {
    const worker = (await import('../src/worker')).default;
    const prompts: string[] = [];

    const res = await worker.fetch(teamRunRequest({ request: 'answer directly', model: 'auto' }), {
      DB: fakeD1(),
      UNIFIED_API_KEY: 'test-key',
      FREEPI_BRIDGE_HUB: fakeHub(prompts),
    } as never);

    expect(res.status).toBe(200);
    expect(prompts.length).toBeGreaterThan(0);
  });

  it('stores the run under the host mission id the caller sent, so the read API finds it', async () => {
    const worker = (await import('../src/worker')).default;
    const { createMemoryDb } = await import('./helpers/d1-memory');
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const migration = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8');
    const d1 = createMemoryDb(
      ['0001_missions.sql', '0002_mission_recovery.sql', '0003_mission_tool_budget.sql', '0016_mission_cli_sessions.sql', '0017_mission_budget_ledger.sql', '0018_mission_execution_lease.sql'].map(migration),
    );
    const prompts: string[] = [];
    const hostMissionId = 'msn_regression_host_id';

    // First run: the body carries the host's public mission id.
    const run = await worker.fetch(
      teamRunRequest({ request: 'answer directly', mission_id: hostMissionId }),
      { DB: d1, UNIFIED_API_KEY: 'test-key', FREEPI_BRIDGE_HUB: fakeHub(prompts) } as never,
    );
    expect(run.status).toBe(200);

    // The engine row and the host id are the same mission: the read handler
    // projects the id the caller returned, not a second `mission-<runId>` row.
    const stored = await sqliteAll(d1, 'SELECT mission_id FROM missions');
    expect(stored.map((row) => row.mission_id)).toContain(hostMissionId);
    expect(stored.filter((row) => row.mission_id.startsWith('mission-'))).toHaveLength(0);
  }, 60_000);

  it('reports the real bridge failure instead of silently rerouting to the HTTP pool', async () => {
    const worker = (await import('../src/worker')).default;
    const offline = {
      fetch: async () => Response.json({ error: { code: 'bridge_offline', message: 'no bridge connected' } }, { status: 503 }),
    };
    const upstream = vi.fn(async () => {
      throw new Error('HTTP pool must not be called when the CLI channel fails');
    });
    globalThis.fetch = upstream as unknown as typeof fetch;
    const res = await worker.fetch(teamRunRequest({ request: 'answer directly' }), {
      DB: fakeD1(),
      UNIFIED_API_KEY: 'test-key',
      FREEPI_BRIDGE_HUB: { idFromName: () => 'primary', get: () => offline } as unknown as DurableObjectNamespace,
    } as never);

    const text = await res.text();
    expect(text.toLowerCase()).toContain('bridge');
    expect(upstream).not.toHaveBeenCalled();
  });
});
