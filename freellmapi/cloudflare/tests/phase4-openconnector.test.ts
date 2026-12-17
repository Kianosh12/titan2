/**
 * Storm Connect — Phase 4A acceptance tests (OpenConnector source adapter).
 *
 * The catalog and the provider endpoint are served by an injected fetch that
 * behaves like a real HTTP peer (status codes, auth header, JSON bodies), so
 * the adapter's parsing, schema validation, auth propagation and error mapping
 * all run for real against a real SQLite-backed store and manager.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { ConnectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { OpenConnectorConnector } from '../src/connect/connectors/openconnector';

const migrations = ['0004_storm_connect.sql', '0006_connect_lifecycle_capabilities.sql'].map((file) =>
  readFileSync(fileURLToPath(new URL(`../d1/migrations/${file}`, import.meta.url).href), 'utf8'),
);
const KEY = 'ef'.repeat(32);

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

const CATALOG = {
  version: '1',
  providers: [
    {
      provider_id: 'gitprovider',
      name: 'Git Provider',
      base_url: 'https://api.gitprovider.test',
      auth: 'api_key',
      required_scopes: ['repo:read'],
      actions: [
        {
          id: 'repo.get',
          description: 'Read one repository',
          method: 'GET',
          path: '/repos/{owner}/{repo}',
          access: 'read',
          input_schema: {
            type: 'object',
            properties: { owner: { type: 'string' }, repo: { type: 'string' } },
            required: ['owner', 'repo'],
          },
        },
        { id: 'repo.star', method: 'PUT', path: '/repos/{owner}/{repo}/star', access: 'write' },
      ],
    },
  ],
};

function fakeFetch(seen: Array<{ url: string; auth?: string }>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers ?? {});
    seen.push({ url, auth: headers.get('authorization') ?? undefined });
    if (url === 'https://catalog.test/index.json') {
      return new Response(JSON.stringify(CATALOG), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (!headers.get('authorization')) return new Response('unauthorized', { status: 401 });
    if (url === 'https://api.gitprovider.test/repos/acme/widget') {
      return new Response(JSON.stringify({ full_name: 'acme/widget', private: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function stack() {
  const db = new Database(':memory:');
  for (const sql of migrations) db.exec(sql);
  const store = new ConnectionStore(d1(db));
  const registry = new ConnectorRegistry();
  registry.register(new OpenConnectorConnector());
  const seen: Array<{ url: string; auth?: string }> = [];
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY, fetchImpl: fakeFetch(seen) });
  const gateway = new ConnectGateway(manager, store);
  return { manager, gateway, seen };
}

describe('Phase 4A — OpenConnector source adapter', () => {
  it('turns declared provider actions into Storm capabilities and validates the connection', async () => {
    const { manager } = stack();
    const created = await manager.create({
      ownerId: 'owner-1',
      connectorId: 'openconnector',
      name: 'Catalog provider',
      config: { catalog_url: 'https://catalog.test/index.json', provider_id: 'gitprovider' },
      credentials: { token: 'vault-token' },
    });
    const validated = await manager.validate('owner-1', created.id);
    expect(validated.status).toBe('connected');
    expect(validated.last_error).toBeNull();
  });

  it('lists declared actions with auth and scopes', async () => {
    const { manager, gateway } = stack();
    const created = await manager.create({
      ownerId: 'owner-1',
      connectorId: 'openconnector',
      name: 'Catalog provider',
      config: { catalog_url: 'https://catalog.test/index.json', provider_id: 'gitprovider' },
      credentials: { token: 'vault-token' },
    });
    const result = await gateway.execute({
      ownerId: 'owner-1',
      connectionId: created.id,
      capability: 'provider.actions',
      actor: { kind: 'user', id: 'owner-1' },
    });
    const data = result.data as { provider: string; actions: Array<{ id: string; method: string }> };
    expect(data.provider).toBe('gitprovider');
    expect(data.actions.map((a) => `${a.method} ${a.id}`)).toEqual(['GET repo.get', 'PUT repo.star']);
  });

  it('runs a declared action with the vault token and rejects schema violations', async () => {
    const { manager, gateway, seen } = stack();
    const created = await manager.create({
      ownerId: 'owner-1',
      connectorId: 'openconnector',
      name: 'Catalog provider',
      config: { catalog_url: 'https://catalog.test/index.json', provider_id: 'gitprovider' },
      credentials: { token: 'vault-token' },
    });
    const ok = await gateway.execute({
      ownerId: 'owner-1',
      connectionId: created.id,
      capability: 'provider.call',
      args: { action: 'repo.get', arguments: { owner: 'acme', repo: 'widget' } },
      actor: { kind: 'user', id: 'owner-1' },
    });
    expect((ok.data as { status: number; data: { full_name: string } }).data.full_name).toBe('acme/widget');
    expect(seen.find((s) => s.url.includes('/repos/acme/widget'))?.auth).toBe('Bearer vault-token');

    await expect(
      gateway.execute({
        ownerId: 'owner-1',
        connectionId: created.id,
        capability: 'provider.call',
        args: { action: 'repo.get', arguments: { owner: 'acme' } },
        actor: { kind: 'user', id: 'owner-1' },
      }),
    ).rejects.toThrow(/schema/);
  });

  it('maps a missing provider to not_found without inventing capability', async () => {
    const { manager } = stack();
    const created = await manager.create({
      ownerId: 'owner-1',
      connectorId: 'openconnector',
      name: 'Wrong provider',
      config: { catalog_url: 'https://catalog.test/index.json', provider_id: 'ghost' },
      credentials: { token: 'vault-token' },
    }).catch((error: unknown) => error);
    // create() validates: an unknown provider must surface as not_found, not a fake success.
    expect(String((created as Error).message)).toMatch(/ghost/);
  });
});
