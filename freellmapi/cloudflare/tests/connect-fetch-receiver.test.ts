/**
 * Storm Connect — `fetch` receiver binding across every connector.
 *
 * In the Workers runtime `fetch` is an own method of the global object: calling
 * it detached (`options.fetchImpl(...)` where the function sits on a plain
 * object) throws `TypeError: Illegal invocation`. Arrow-function stubs never
 * catch that, so the double here is a *method* that enforces the runtime
 * contract — it refuses to run unless `this` is the global scope — and it is
 * reached through the real path: ConnectionManager → ConnectorContext → the
 * GitHub / Cloudflare / generic-HTTP / TeleBotHost connectors → `httpCall`.
 *
 * One extra case runs the *real* runtime `fetch` through the same binding
 * helper against a `data:` URL, so the fix is proven against a genuine fetch
 * implementation and not only a double.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { ConnectorRegistry } from '../src/connect/registry';
import { registerBuiltinConnectors } from '../src/connect/connectors';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { bindFetch, httpCall } from '../src/connect/connectors/http';

const MIGRATIONS = [
  '0004_storm_connect.sql',
  '0005_connection_requests.sql',
  '0006_connect_lifecycle_capabilities.sql',
].map((name) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

const KEY = 'ef'.repeat(32);
const OWNER = 'owner-fetch';
const GH_TOKEN = ['ghp', 'fetchreceiverfixture', '0123456789'].join('_');
const CF_TOKEN = ['cf', 'fetchreceiverfixture', '0123456789abcdef'].join('_');
const TBH_KEY = ['sk', 'fetchreceiverfixture', '0123456789'].join('_');
const ACCOUNT = 'a'.repeat(32);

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

/**
 * Mirrors workerd: the function only runs when it is invoked with the global
 * scope as receiver. `input`/`init` match the runtime fetch signature.
 */
const workerScope = {
  seen: [] as string[],
  fetch(this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (this !== globalThis) {
      throw new TypeError('Illegal invocation: function called with incorrect `this` reference');
    }
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    workerScope.seen.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`);
    if (url.startsWith('https://api.github.com/user')) {
      return Promise.resolve(new Response(JSON.stringify({ login: 'octo', id: 1 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    if (url.startsWith('https://api.cloudflare.com/client/v4/user/tokens/verify')) {
      return Promise.resolve(new Response(JSON.stringify({ success: true, result: { status: 'active' } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    }
    if (url.includes('/client/v4/accounts')) {
      return Promise.resolve(
        new Response(JSON.stringify({ success: true, result: [{ id: ACCOUNT, name: 'Acme' }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
  },
};

function harness(impl: typeof fetch) {
  const db = new Database(':memory:');
  for (const sql of MIGRATIONS) db.exec(sql);
  const store = new ConnectionStore(d1(db));
  const registry = registerBuiltinConnectors(new ConnectorRegistry());
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY, fetchImpl: impl });
  return { db, store, registry, manager };
}

describe('fetch receiver binding', () => {
  it('runs a receiver-sensitive fetch (the Workers contract) through ConnectionManager.create', async () => {
    workerScope.seen.length = 0;
    // Detached method, exactly how ConnectorContext hands it to the connectors.
    const detached = { fetch: workerScope.fetch }.fetch as typeof fetch;
    const h = harness(detached);

    const connection = await h.manager.create({
      ownerId: OWNER,
      connectorId: 'github',
      name: 'gh',
      credentials: { token: GH_TOKEN },
    });

    expect(connection.status).toBe('connected');
    expect(workerScope.seen.some((line) => line.includes('api.github.com'))).toBe(true);
  });

  it('covers cloudflare and telebothost on the same context path', async () => {
    const detached = { fetch: workerScope.fetch }.fetch as typeof fetch;
    const h = harness(detached);

    const cf = await h.manager.create({
      ownerId: OWNER,
      connectorId: 'cloudflare',
      name: 'cf',
      credentials: { token: CF_TOKEN },
      config: { account_id: ACCOUNT },
    });
    expect(cf.status).toBe('connected');

    const tbh = await h.manager.create({
      ownerId: OWNER,
      connectorId: 'telebothost',
      name: 'tbh',
      credentials: { api_key: TBH_KEY },
    });
    expect(tbh.status).toBe('connected');
  });

  it('httpCall rebinds the receiver instead of letting the runtime throw', async () => {
    // The bare detached call is what used to reach the runtime: it throws there.
    expect(() => ({ fetch: workerScope.fetch }).fetch('https://api.github.com/user')).toThrow(/Illegal invocation/);

    const response = await httpCall({
      fetchImpl: { fetch: workerScope.fetch }.fetch as typeof fetch,
      url: 'https://api.github.com/user',
      method: 'GET',
      label: 'bound',
    });
    expect(response.status).toBe(200);
  });

  it('drives the real runtime fetch through bindFetch (data: URL, no network)', async () => {
    const bound = bindFetch(globalThis.fetch);
    const response = await bound('data:text/plain,hello-receiver');
    expect(await response.text()).toBe('hello-receiver');
  });
});
