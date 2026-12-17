/**
 * Registered-resource allowlist wiring — a resource registered in the Resource
 * Manager must be usable by the Team/Mission path: its host feeds the gateway
 * SSRF gate and travels to the bridge's browser engine as `allowed_hosts`, the
 * same authorization FreePi Native gets. SQLite behind a D1-shaped adapter.
 */
import { describe, expect, it, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { allowedResourceHosts, registerResource, ResourceError } from '../src/resources/manager';
import { runThroughGateway } from '../src/tools/gateway';
import { setModuleRunner } from '../src/tools/registry';
import type { ToolCallRequest } from '../src/tools/protocol';

const schema = readFileSync(fileURLToPath(new URL('../d1/schema.sql', import.meta.url).href), 'utf8');

/** Minimal D1-shaped adapter over better-sqlite3 (prepare/bind/first). */
function d1(db: Database.Database): D1Database {
  return {
    prepare(sql: string) {
      const positional = sql.replace(/\?\d+/g, '?');
      let params: unknown[] = [];
      const stmt = {
        bind: (...args: unknown[]) => {
          params = args;
          return stmt;
        },
        first: async () => db.prepare(positional).get(...(params as never[])) ?? null,
        run: async () => ({ meta: { changes: db.prepare(positional).run(...(params as never[])).changes } }),
        all: async () => ({ results: db.prepare(positional).all(...(params as never[])) }),
      };
      return stmt;
    },
  } as unknown as D1Database;
}

function freshDb(): { db: D1Database; sqlite: Database.Database } {
  const sqlite = new Database(':memory:');
  sqlite.exec(schema);
  return { db: d1(sqlite), sqlite };
}

const moduleCalls: { engine: string; op: string; args: Record<string, unknown> }[] = [];
setModuleRunner(async (engine, op, args) => {
  moduleCalls.push({ engine, op, args });
  return { engine, op, ok: true };
});

afterEach(() => {
  moduleCalls.length = 0;
});

function request(toolId: string, args: Record<string, unknown>): ToolCallRequest {
  return { call_id: `c-${toolId}`, tool_id: toolId, agent_id: 'qa_engineer', arguments: args };
}

describe('registerResource keeps local project resources registerable', () => {
  it('accepts loopback and RFC1918 endpoints and feeds the allowlist', async () => {
    const { db } = freshDb();
    await registerResource({ db }, { id: 'res-local', category: 'http', name: 'local app', endpoint: 'http://127.0.0.1:8899' });
    await registerResource({ db }, { id: 'res-lan', category: 'web', name: 'lan app', endpoint: 'http://192.168.1.10:8080/' });
    expect(await allowedResourceHosts({ db })).toEqual(['127.0.0.1', '192.168.1.10']);
  });

  it('still refuses link-local and cloud-metadata endpoints', async () => {
    const { db } = freshDb();
    await expect(
      registerResource({ db }, { id: 'res-meta', category: 'http', name: 'metadata', endpoint: 'http://169.254.169.254/latest/meta-data' }),
    ).rejects.toBeInstanceOf(ResourceError);
    await expect(
      registerResource({ db }, { id: 'res-gcp', category: 'http', name: 'gcp', endpoint: 'http://metadata.google.internal/' }),
    ).rejects.toBeInstanceOf(ResourceError);
  });
});

describe('the gateway and browser engine receive the registered hosts', () => {
  it('lets a registered local resource through the gateway and forwards the allowlist', async () => {
    const { db } = freshDb();
    await registerResource({ db }, { id: 'res-local', category: 'http', name: 'local app', endpoint: 'http://127.0.0.1:8899' });
    const hosts = await allowedResourceHosts({ db });

    const result = await runThroughGateway(
      request('browser_screenshot', { url: 'http://127.0.0.1:8899/', path: 'shots/local.png' }),
      { runId: 'r1', agentId: 'qa_engineer', allowSensitive: true, allowedResourceHosts: hosts },
    );

    expect(result.gatewayCode).toBeUndefined();
    expect(result.record.status).toBe('ok');
    expect(moduleCalls).toEqual([
      { engine: 'browser', op: 'browser_screenshot', args: { url: 'http://127.0.0.1:8899/', path: 'shots/local.png', full_page: undefined, allowed_hosts: ['127.0.0.1'] } },
    ]);
  });

  it('still blocks an unregistered private destination', async () => {
    const result = await runThroughGateway(request('browser_navigate', { url: 'http://127.0.0.1:8899/' }), {
      runId: 'r2',
      agentId: 'qa_engineer',
      allowSensitive: false,
      allowedResourceHosts: [],
    });
    expect(result.gatewayCode).toBe('blocked_destination');
    expect(moduleCalls).toEqual([]);
  });
});
