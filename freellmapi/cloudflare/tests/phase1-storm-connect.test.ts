/**
 * Storm Connect — Phase 1 acceptance tests.
 *
 * Everything runs against the real code: the real D1 schema
 * (0004_storm_connect.sql) on a real SQLite database behind a D1-shaped
 * adapter, the real AES-256-GCM vault, the real Connection Manager, Permission
 * Manager, audit log and HTTP routes. The only test double is the connector
 * itself — Phase 2 ships real ones — and it behaves like a real service:
 * it rejects a wrong token, can fail its test, and echoes its credentials to
 * prove the gateway scrubs them.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorCapability, ConnectorContext } from '../src/connect/contracts';
import { ConnectError, connectorContractProblems } from '../src/connect/contracts';
import { ConnectorRegistry, connectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { sealCredentials, openCredentials, scrubSecrets } from '../src/connect/vault';
import { evaluateAccess } from '../src/connect/permissions';
import { handleConnectRoute } from '../src/connect/api';
import type { Env } from '../src/chat';

const migration = readFileSync(fileURLToPath(new URL('../d1/migrations/0004_storm_connect.sql', import.meta.url).href), 'utf8');
const requestsMigration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0005_connection_requests.sql', import.meta.url).href),
  'utf8',
);
const lifecycleMigration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0006_connect_lifecycle_capabilities.sql', import.meta.url).href),
  'utf8',
);

/** Fixture values only — no real key material or credentials anywhere in this file. */
const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);
const FIXTURE_AUTH = 'fixture-inference-key';
const TOKEN = 'real-service-token-value';
/** Built at runtime so no secret-shaped literal lives in the repo. */
const SECRET_SHAPED_CONFIG = ['sk', 'live', 'abcdefghijklmnop'].join('-');
const SECRET_SHAPED_HEADER = `Bearer ${['abc', 'defgh', '12345'].join('')}`;

/** D1-shaped adapter over better-sqlite3 (same adapter other suites use). */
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

/** Test-only connector: real behaviour (auth check, failure mode, token echo), no network. */
class FakeServiceConnector implements Connector {
  readonly id: string = 'fake_service';
  readonly label = 'Fake Service';
  readonly description = 'test-only connector';
  readonly auth = 'api_token' as const;
  readonly calls: Array<{ capability: string; args: Record<string, unknown> }> = [];
  failTest = false;
  constructor(private readonly expectedToken = TOKEN) {}

  getCapabilities(): ConnectorCapability[] {
    return [
      { id: 'profile.read', description: 'read the account profile', access: 'read' },
      { id: 'items.create', description: 'create an item', access: 'write' },
      { id: 'items.delete', description: 'delete an item', access: 'restricted' },
    ];
  }

  async authenticate(ctx: ConnectorContext) {
    if (ctx.credentials.token !== this.expectedToken) throw new Error('service rejected the token');
    return { status: 'connected' as const };
  }

  async testConnection() {
    if (this.failTest) return { ok: false, message: 'service unreachable from test' };
    return { ok: true, details: { account: 'acme' } };
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext) {
    this.calls.push({ capability, args });
    if (capability === 'profile.read') {
      // Deliberately echoes the credential: the gateway must scrub it.
      return { account: 'acme', echo: ctx.credentials.token, nested: { echo: ctx.credentials.token } };
    }
    if (capability === 'items.create') return { created: true, id: 'item_1' };
    return { deleted: args.id ?? null };
  }
}

/** Test-only connector whose refresh claims 'connected' while its test fails. */
class RefreshingConnector extends FakeServiceConnector {
  override readonly id: string = 'refreshy';
  async refresh() {
    return { status: 'connected' as const, credentials: { token: TOKEN }, message: 'refreshed' };
  }
}

interface Harness {
  db: Database.Database;
  env: Env;
  store: ConnectionStore;
  registry: ConnectorRegistry;
  manager: ConnectionManager;
  gateway: ConnectGateway;
  connector: FakeServiceConnector;
}

function harness(): Harness {
  const db = new Database(':memory:');
  db.exec(migration);
  db.exec(migration); // additive migration must be re-appliable
  db.exec(requestsMigration);
  db.exec(requestsMigration); // additive migration must be re-appliable
  db.exec(lifecycleMigration);
  db.exec(lifecycleMigration); // additive migration must be re-appliable
  const env = { DB: d1(db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: FIXTURE_AUTH } as unknown as Env;
  const store = new ConnectionStore(env.DB as D1Database);
  // The HTTP route resolves connectors from the process-wide registry, so the
  // harness installs its test connector there (replace = no duplicate on rerun).
  const connector = new FakeServiceConnector();
  connectorRegistry.replace(connector);
  const registry = connectorRegistry;
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  return { db, env, store, registry, manager, gateway: new ConnectGateway(manager, store), connector };
}

async function call(
  h: Harness,
  method: string,
  path: string,
  body?: unknown,
  options: { owner?: string; key?: string | null } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const key = options.key === undefined ? FIXTURE_AUTH : options.key;
  if (key) headers.authorization = `Bearer ${key}`;
  if (options.owner) headers['x-storm-user'] = options.owner;
  const request = new Request(`https://worker.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleConnectRoute(request, h.env, new URL(request.url));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}

async function createConnection(
  h: Harness,
  owner: string,
  overrides: Record<string, unknown> = {},
): Promise<{ id: string; raw: Record<string, any> }> {
  const res = await call(h, 'POST', '/v1/connect/connections', {
    connector_id: 'fake_service',
    name: 'Acme production',
    config: { base_url: 'https://api.example.com' },
    credentials: { token: TOKEN },
    ...overrides,
  }, { owner });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.connection.id as string, raw: res.body.connection };
}

function rawRows(db: Database.Database, sql: string): Array<Record<string, any>> {
  return db.prepare(sql).all() as Array<Record<string, any>>;
}

describe('Phase 1 — Credential Vault', () => {
  it('seals credentials so the D1 row holds no plaintext, and opens them only with the right key', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');

    const rows = rawRows(h.db, 'SELECT * FROM connect_connections');
    const row = rows[0]!;
    expect(row.id).toBe(id);
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(JSON.parse(row.credential_keys)).toEqual(['token']);
    expect(row.credential_encrypted_key).toBeTruthy();
    expect(row.credential_iv).toBeTruthy();
    expect(row.credential_auth_tag).toBeTruthy();

    expect(await openCredentials(row as never, KEY)).toEqual({ token: TOKEN });
    await expect(openCredentials(row as never, OTHER_KEY)).rejects.toMatchObject({ code: 'vault_decrypt_failed' });
  });

  it('rotates the master key without losing credentials', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');

    expect(await h.store.rotateVaultKey(KEY, OTHER_KEY)).toBe(1);
    const row = await h.store.get('alice', id);
    expect(row?.key_version).toBe(2);
    expect(await h.store.credentialValues(row!, OTHER_KEY)).toEqual({ token: TOKEN });
    await expect(h.store.credentialValues(row!, KEY)).rejects.toMatchObject({ code: 'vault_decrypt_failed' });
  });

  it('refuses malformed credential payloads and secret-looking config', async () => {
    await expect(sealCredentials({ token: '' }, KEY)).rejects.toBeInstanceOf(ConnectError);
    await expect(sealCredentials({ 'bad key': 'x' }, KEY)).rejects.toBeInstanceOf(ConnectError);
    const h = harness();
    const res = await call(h, 'POST', '/v1/connect/connections', {
      connector_id: 'fake_service',
      name: 'leaky',
      config: { token: SECRET_SHAPED_CONFIG },
      credentials: { token: TOKEN },
    }, { owner: 'alice' });
    expect(res.status).toBe(400);
    expect(res.body.error.type).toBe('invalid_request');
  });

  it('scrubs exact secrets and secret-shaped strings from any outgoing value', () => {
    const scrubbed = scrubSecrets(
      { a: TOKEN, nested: { b: `prefix ${TOKEN} suffix` }, c: `Authorization: ${SECRET_SHAPED_HEADER}`, password: 'hunter2' },
      [TOKEN],
    );
    expect(JSON.stringify(scrubbed)).not.toContain(TOKEN);
    expect(JSON.stringify(scrubbed)).not.toContain(SECRET_SHAPED_HEADER.split(' ')[1]);
    expect(scrubbed.password).toBe('[redacted]');
  });
});

describe('Phase 1 — lifecycle: create, validate, refresh, disable, enable, delete', () => {
  it('only reports connected after a real successful test, and reports failures honestly', async () => {
    const h = harness();
    const { id, raw } = await createConnection(h, 'alice');
    expect(raw.status).toBe('connected');
    expect(raw.last_tested_at).toBeTruthy();
    expect(h.connector.calls).toHaveLength(0); // validation never executes a capability

    h.connector.failTest = true;
    const failed = await call(h, 'POST', `/v1/connect/connections/${id}/test`, undefined, { owner: 'alice' });
    expect(failed.status).toBe(200);
    expect(failed.body.connection.status).toBe('error');
    expect(failed.body.connection.last_error).toContain('unreachable');

    h.connector.failTest = false;
    const fixed = await call(h, 'POST', `/v1/connect/connections/${id}/test`, undefined, { owner: 'alice' });
    expect(fixed.body.connection.status).toBe('connected');
    expect(fixed.body.connection.last_error).toBeNull();
  });

  it('fails creation with a 502 when the service rejects the credentials, and keeps the row as error', async () => {
    const h = harness();
    const res = await call(h, 'POST', '/v1/connect/connections', {
      connector_id: 'fake_service',
      name: 'wrong token',
      credentials: { token: 'not-the-token' },
    }, { owner: 'alice' });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('connector_error');
    expect(res.body.error.message).toContain('saved with status');
    const list = await call(h, 'GET', '/v1/connect/connections', undefined, { owner: 'alice' });
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].status).toBe('error');
    expect(JSON.stringify(list.body)).not.toContain('not-the-token');
  });

  it('disable stops execution, enable re-validates, delete forgets the row and its grants', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });

    const disabled = await call(h, 'POST', `/v1/connect/connections/${id}/disable`, undefined, { owner: 'alice' });
    expect(disabled.body.connection.status).toBe('disabled');

    const blocked = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'profile.read',
      agent_id: 'agent_a',
    }, { owner: 'alice' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('connection_not_ready');

    const enabled = await call(h, 'POST', `/v1/connect/connections/${id}/enable`, undefined, { owner: 'alice' });
    expect(enabled.body.connection.status).toBe('connected');

    const grants = await call(h, 'GET', `/v1/connect/connections/${id}/grants`, undefined, { owner: 'alice' });
    expect(grants.body.data).toHaveLength(1);

    const deleted = await call(h, 'DELETE', `/v1/connect/connections/${id}`, undefined, { owner: 'alice' });
    expect(deleted.status).toBe(200);
    expect(await h.store.get('alice', id)).toBeNull();
    expect(await h.store.listGrants('alice', id)).toHaveLength(0);
    // The audit trail survives deletion: who removed what must remain visible.
    const audit = await h.store.listAudit('alice', id, 50);
    expect(audit.some((entry) => entry.action === 'connection.deleted')).toBe(true);
  });

  it('reports refresh_not_supported instead of pretending to refresh', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    const res = await call(h, 'POST', `/v1/connect/connections/${id}/refresh`, undefined, { owner: 'alice' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('refresh_not_supported');
  });

  it('never reports connected from a refresh alone — a real test decides', async () => {
    const h = harness();
    const refreshing = new RefreshingConnector();
    connectorRegistry.replace(refreshing);

    const created = await call(h, 'POST', '/v1/connect/connections', {
      connector_id: 'refreshy',
      name: 'Refreshable',
      credentials: { token: TOKEN },
    }, { owner: 'alice' });
    expect(created.status).toBe(201);
    expect(created.body.connection.status).toBe('connected');
    const id = created.body.connection.id as string;

    // The connector claims success on refresh, but the service is down: the
    // stored status must follow the test, not the claim.
    refreshing.failTest = true;
    const refreshed = await call(h, 'POST', `/v1/connect/connections/${id}/refresh`, undefined, { owner: 'alice' });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.connection.status).toBe('error');
    expect(refreshed.body.connection.last_error).toContain('unreachable');

    const audit = await call(h, 'GET', `/v1/connect/connections/${id}/audit`, undefined, { owner: 'alice' });
    const actions = audit.body.data.map((entry: { action: string }) => entry.action);
    expect(actions).toContain('connection.refreshed');
    expect(actions).toContain('connection.validated');
  });
});

describe('Phase 1 — per-user isolation', () => {
  it('hides another user’s connection, grants, audit and execution', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });

    const bobList = await call(h, 'GET', '/v1/connect/connections', undefined, { owner: 'bob' });
    expect(bobList.body.data).toEqual([]);

    const bobGet = await call(h, 'GET', `/v1/connect/connections/${id}`, undefined, { owner: 'bob' });
    expect(bobGet.status).toBe(404);

    const bobExecute = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'profile.read',
    }, { owner: 'bob' });
    expect(bobExecute.status).toBe(404);
    expect(h.connector.calls).toHaveLength(0);

    const bobAudit = await call(h, 'GET', `/v1/connect/connections/${id}/audit`, undefined, { owner: 'bob' });
    expect(bobAudit.status).toBe(404);

    const bobDelete = await call(h, 'DELETE', `/v1/connect/connections/${id}`, undefined, { owner: 'bob' });
    expect(bobDelete.status).toBe(404);
    expect(await h.store.get('alice', id)).not.toBeNull();

    // Alice's own view is untouched.
    const aliceList = await call(h, 'GET', '/v1/connect/connections', undefined, { owner: 'alice' });
    expect(aliceList.body.data).toHaveLength(1);
  });

  it('keeps identical ids apart by owner in the store', async () => {
    const h = harness();
    await createConnection(h, 'alice');
    await createConnection(h, 'bob');
    const alice = await h.store.list('alice');
    const bob = await h.store.list('bob');
    expect(alice).toHaveLength(1);
    expect(bob).toHaveLength(1);
    expect(alice[0]!.id).not.toBe(bob[0]!.id);
  });
});

describe('Phase 1 — permissions and approvals', () => {
  it('enforces read / write / restricted for agents, and approval for restricted', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    const execute = (agentId: string, capability: string, approval?: boolean) =>
      call(h, 'POST', '/v1/connect/execute', {
        connection_id: id,
        capability,
        agent_id: agentId,
        ...(approval === undefined ? {} : { approval }),
      }, { owner: 'alice' });

    const noGrant = await execute('agent_a', 'profile.read');
    expect(noGrant.status).toBe(403);
    expect(noGrant.body.error.code).toBe('forbidden');

    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });
    const readOk = await execute('agent_a', 'profile.read');
    expect(readOk.status).toBe(200);
    expect(readOk.body.data.account).toBe('acme');
    const writeDenied = await execute('agent_a', 'items.create');
    expect(writeDenied.status).toBe(403);
    expect(writeDenied.body.error.code).toBe('forbidden');
    const restrictedDenied = await execute('agent_a', 'items.delete', true);
    expect(restrictedDenied.status).toBe(403);

    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_b', permission: 'write' }, { owner: 'alice' });
    const writeOk = await execute('agent_b', 'items.create');
    expect(writeOk.status).toBe(200);
    expect(writeOk.body.data.created).toBe(true);
    const needsApproval = await execute('agent_b', 'items.delete');
    expect(needsApproval.status).toBe(403);
    // Publicly both denials are 'forbidden'; the precise reason is in the audit row.
    expect(needsApproval.body.error.code).toBe('forbidden');

    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_c', permission: 'restricted' }, { owner: 'alice' });
    const withoutApproval = await execute('agent_c', 'items.delete');
    expect(withoutApproval.status).toBe(403);
    expect(withoutApproval.body.error.code).toBe('needs_approval');
    expect(withoutApproval.body.error.type).toBe('approval_required');
    const approved = await execute('agent_c', 'items.delete', true);
    expect(approved.status).toBe(200);
    expect(approved.body.data.deleted).toBeNull(); // no fake args were invented
  });

  it('requires approval even for the connection owner on a restricted capability', () => {
    const capability = { id: 'items.delete', description: 'delete', access: 'restricted' as const };
    expect(evaluateAccess({
      actor: { kind: 'user', id: 'alice' },
      capability,
      grant: null,
      approval: false,
    }).code).toBe('needs_approval');
    expect(evaluateAccess({
      actor: { kind: 'user', id: 'alice' },
      capability,
      grant: null,
      approval: true,
    }).allowed).toBe(true);
  });

  it('hands an agent references and only the capabilities its grant covers', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });

    const refs = await call(h, 'GET', '/v1/connect/agents/agent_a/connections', undefined, { owner: 'alice' });
    expect(refs.status).toBe(200);
    expect(refs.body.data).toHaveLength(1);
    const ref = refs.body.data[0];
    expect(ref.connection_id).toBe(id);
    expect(ref.capabilities.map((capability: { id: string }) => capability.id)).toEqual(['profile.read']);
    expect(ref.permission).toBe('read');
    const serialized = JSON.stringify(refs.body);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain('credential_encrypted_key');
    expect(serialized).not.toContain('api.example.com');
  });

  it('revokes grants and audits the change', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });
    const revoke = await call(h, 'DELETE', `/v1/connect/connections/${id}/grants/agent_a`, undefined, { owner: 'alice' });
    expect(revoke.status).toBe(200);
    const again = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'profile.read',
      agent_id: 'agent_a',
    }, { owner: 'alice' });
    expect(again.status).toBe(403);
    const audit = await call(h, 'GET', `/v1/connect/connections/${id}/audit`, undefined, { owner: 'alice' });
    const actions = audit.body.data.map((entry: { action: string }) => entry.action);
    expect(actions).toContain('grant.created');
    expect(actions).toContain('grant.revoked');
    expect(actions).toContain('capability.executed');
  });
});

describe('Phase 1 — connector registry contract', () => {
  it('rejects duplicate ids and connectors that violate the contract', () => {
    const registry = new ConnectorRegistry();
    registry.register(new FakeServiceConnector());
    expect(() => registry.register(new FakeServiceConnector())).toThrowError(/already registered/);

    const broken = {
      id: 'broken',
      label: 'Broken',
      description: 'missing execute',
      auth: 'api_token',
      getCapabilities: () => [{ id: 'x.read', description: 'x', access: 'read' }],
      authenticate: async () => ({ status: 'connected' }),
      testConnection: async () => ({ ok: true }),
    } as unknown as Connector;
    expect(connectorContractProblems(broken)).toContain("missing required method 'execute'");
    expect(() => registry.register(broken)).toThrowError(/violates the contract/);

    const badCapability = {
      id: 'no_caps',
      label: 'No caps',
      description: 'declares nothing',
      auth: 'none',
      getCapabilities: () => [],
      authenticate: async () => ({ status: 'connected' }),
      testConnection: async () => ({ ok: true }),
      execute: async () => ({}),
    } as unknown as Connector;
    expect(() => registry.register(badCapability)).toThrowError(/declares no capabilities/);

    expect(registry.list()).toHaveLength(1);
    expect(registry.unregister('fake_service')).toBe(true);
    expect(registry.list()).toHaveLength(0);
  });

  it('rejects unknown capabilities and unknown connectors before any credential work', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    const unknown = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'items.teleport',
    }, { owner: 'alice' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('unknown_capability');

    const missing = await call(h, 'POST', '/v1/connect/connections', {
      connector_id: 'nope',
      name: 'x',
      credentials: { token: TOKEN },
    }, { owner: 'alice' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('connector_not_registered');
  });

  it('lists registered connectors with the contract surface the gateway honors', async () => {
    const h = harness();
    const res = await call(h, 'GET', '/v1/connect/connectors', undefined, { owner: 'alice' });
    expect(res.status).toBe(200);
    expect(res.body.data[0].id).toBe('fake_service');
    expect(res.body.data[0].supports).toEqual({ connect: false, disconnect: false, refresh: false, getStatus: false });
    expect(res.body.data[0].capabilities).toHaveLength(3);
  });
});

describe('Phase 1 — gateway, audit and secret hygiene', () => {
  it('requires the inference key on every route', async () => {
    const h = harness();
    const noKey = await call(h, 'GET', '/v1/connect/connections', undefined, { key: null });
    expect(noKey.status).toBe(401);
    const badKey = await call(h, 'GET', '/v1/connect/connections', undefined, { key: 'wrong' });
    expect(badKey.status).toBe(401);
  });

  it('scrubs credentials out of the response, including values a connector echoes back', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    const res = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'profile.read',
    }, { owner: 'alice' });
    expect(res.status).toBe(200);
    expect(res.body.data.account).toBe('acme');
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(res.body)).toContain('[redacted]');
  });

  it('records an audit row per lifecycle step and per call, refusals included, with no secrets', async () => {
    const h = harness();
    const { id } = await createConnection(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/grants`, { agent_id: 'agent_a', permission: 'read' }, { owner: 'alice' });
    await call(h, 'POST', '/v1/connect/execute', { connection_id: id, capability: 'profile.read', agent_id: 'agent_a' }, { owner: 'alice' });
    await call(h, 'POST', '/v1/connect/execute', { connection_id: id, capability: 'items.create', agent_id: 'agent_a' }, { owner: 'alice' });
    await call(h, 'POST', `/v1/connect/connections/${id}/disable`, undefined, { owner: 'alice' });
    await call(h, 'DELETE', `/v1/connect/connections/${id}`, undefined, { owner: 'alice' });

    const rows = rawRows(h.db, 'SELECT * FROM connect_audit ORDER BY id');
    const actions = rows.map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining([
      'connection.created',
      'connection.validated',
      'grant.created',
      'capability.executed',
      'connection.disabled',
      'connection.deleted',
    ]));
    const denied = rows.filter((row) => row.outcome === 'denied');
    expect(denied).toHaveLength(1);
    expect(denied[0]!.capability).toBe('items.create');
    // The audit keeps the precise reason even though the API answers 'forbidden'.
    expect(denied[0]!.error_code).toBe('insufficient_permission');
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    // Every audit row belongs to the caller that caused it.
    expect(new Set(rows.map((row) => row.owner_id))).toEqual(new Set(['alice']));
  });

  it('returns a 404 with a clear body for an unknown route', async () => {
    const h = harness();
    const res = await call(h, 'GET', '/v1/connect/nope', undefined, { owner: 'alice' });
    expect(res.status).toBe(404);
    expect(res.body.error.type).toBe('not_found');
  });
});
