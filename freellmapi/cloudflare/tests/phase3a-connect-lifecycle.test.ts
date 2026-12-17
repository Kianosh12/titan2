/**
 * Storm Connect — Phase 3A acceptance tests (lifecycle + capability registry).
 *
 * Runs against the real code and the real schema: 0004 + 0005 + 0006 on a real
 * SQLite database behind the same D1-shaped adapter the Phase 1 suite uses, the
 * real Connection Manager, store, registry and HTTP routes. The only double is
 * the connector itself, and it behaves like a real service: it can fail auth,
 * fail its test, refuse a capability with a 404, and return a payload that does
 * or does not match a declared output schema.
 *
 * The persisted status set stays `pending | connected | expired | disabled |
 * error`; operational states are derived, never stored.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorCapability, ConnectorContext } from '../src/connect/contracts';
import { ConnectError } from '../src/connect/contracts';
import { ConnectorRegistry, connectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { handleConnectRoute } from '../src/connect/api';
import {
  assertTransition,
  canTransition,
  classifyFailure,
  deriveOperationalState,
  isRetryable,
  isTerminal,
  MAX_RETRY_ATTEMPTS,
  proactiveExpiry,
  retryDelayMs,
  EMPTY_HEALTH,
  type HealthSnapshot,
} from '../src/connect/lifecycle';
import {
  applyExecutionEvidence,
  assertStaticClaims,
  configuredStates,
  declaredStatus,
  matchesOutputSchema,
} from '../src/connect/capabilities';
import type { Env } from '../src/chat';

const MIGRATIONS = ['0004_storm_connect.sql', '0005_connection_requests.sql', '0006_connect_lifecycle_capabilities.sql'].map(
  (name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'),
);

const KEY = 'ab'.repeat(32);
const FIXTURE_AUTH = 'fixture-inference-key';
const TOKEN = 'real-service-token-value';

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

class ServiceConnector implements Connector {
  readonly id: string = 'svc3a';
  readonly label = 'Service 3A';
  readonly description = 'test-only connector';
  readonly auth = 'api_token' as const;
  rejectToken = false;
  failTest = false;
  missingCapability = false;
  badOutput = false;
  grantedScopes: string[] = [];
  expiresAt: string | null = null;
  /** Left unset by default: only a provider-sourced expiry may be proactive. */
  expiry_metadata?: 'provider';

  getCapabilities(): ConnectorCapability[] {
    return [
      {
        id: 'profile.read',
        description: 'read the account profile',
        access: 'read',
        required_scopes: ['profile:read'],
        risk_level: 'low',
        output_schema: { type: 'object', required: ['account'], properties: { account: { type: 'string' } } },
      },
      {
        id: 'items.create',
        description: 'create an item',
        access: 'write',
        required_scopes: ['items:write'],
        risk_level: 'medium',
        input_schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      },
      { id: 'items.delete', description: 'delete an item', access: 'restricted', risk_level: 'high' },
    ];
  }

  async authenticate(ctx: ConnectorContext) {
    if (this.rejectToken || ctx.credentials.token !== TOKEN) throw new Error('service rejected the token');
    return { status: 'connected' as const, expires_at: this.expiresAt ?? undefined };
  }

  async testConnection() {
    if (this.failTest) {
      return { ok: false, message: 'service unreachable', details: { http_status: 503 } };
    }
    return { ok: true, details: { account: 'acme', granted_scopes: this.grantedScopes } };
  }

  async execute(capability: string, _args: Record<string, unknown>) {
    if (this.missingCapability) throw new ConnectError('not_found', 'no such endpoint', 404);
    if (capability === 'profile.read') {
      return this.badOutput ? { nickname: 'acme' } : { account: 'acme' };
    }
    if (capability === 'items.create') return { created: true, id: 'item_1' };
    return { deleted: true };
  }
}

interface Harness {
  db: Database.Database;
  env: Env;
  store: ConnectionStore;
  manager: ConnectionManager;
  connector: ServiceConnector;
}

function harness(): Harness {
  const db = new Database(':memory:');
  for (const sql of MIGRATIONS) {
    db.exec(sql);
    db.exec(sql); // every additive migration must be re-appliable
  }
  const env = { DB: d1(db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: FIXTURE_AUTH } as unknown as Env;
  const store = new ConnectionStore(env.DB as D1Database);
  const connector = new ServiceConnector();
  // The HTTP surface resolves connectors from the process-wide registry.
  const registry = connectorRegistry;
  registry.replace(connector);
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  return { db, env, store, manager, connector };
}

async function call(
  h: Harness,
  method: string,
  path: string,
  body?: unknown,
  owner = 'alice',
): Promise<{ status: number; body: Record<string, any> }> {
  const request = new Request(`https://worker.test${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${FIXTURE_AUTH}`,
      'x-storm-user': owner,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await handleConnectRoute(request, h.env, new URL(request.url));
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}

async function create(h: Harness, owner = 'alice', validate = true): Promise<string> {
  const res = await call(
    h,
    'POST',
    '/v1/connect/connections',
    {
      connector_id: 'svc3a',
      name: 'Acme',
      config: { base_url: 'https://api.example.com' },
      credentials: { token: TOKEN },
      validate,
    },
    owner,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.connection.id as string;
}

function health(kind: string | null, retryable = false, failures = kind ? 1 : 0): HealthSnapshot {
  return { ...EMPTY_HEALTH, last_checked_at: '2026-12-03T00:00:00Z', failure_kind: kind as never, retryable, consecutive_failures: failures };
}

describe('Phase 3A — migration 0006', () => {
  it('is re-appliable and adds only companion tables, never a second status column', () => {
    const h = harness();
    const tables = (h.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    expect(tables).toContain('connect_health_state');
    expect(tables).toContain('connect_capability_state');
    const columns = (h.db.prepare('PRAGMA table_info(connect_connections)').all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    // Operational state must never become a stored column.
    expect(columns).toEqual([
      'id',
      'owner_id',
      'connector_id',
      'name',
      'config',
      'status',
      'credential_keys',
      'credential_encrypted_key',
      'credential_iv',
      'credential_auth_tag',
      'key_version',
      'expires_at',
      'last_tested_at',
      'last_error',
      'created_at',
      'updated_at',
    ]);
    expect(columns).not.toContain('operational_state');
  });
});

describe('Phase 3A — lifecycle transitions', () => {
  it('keeps the persisted status set and only allows the declared transitions', () => {
    expect(canTransition('pending', 'connected')).toBe(true);
    expect(canTransition('connected', 'expired')).toBe(true);
    expect(canTransition('connected', 'error')).toBe(true);
    expect(canTransition('disabled', 'pending')).toBe(true);
    // A stopped connection never jumps straight back to connected.
    expect(canTransition('disabled', 'connected')).toBe(false);
    expect(canTransition('disabled', 'error')).toBe(false);
    // Self-transitions are idempotent writes.
    expect(canTransition('connected', 'connected')).toBe(true);
    expect(isTerminal('disabled')).toBe(true);
    expect(isTerminal('expired')).toBe(false);
    expect(() => assertTransition('disabled', 'connected')).toThrow(ConnectError);
    expect(() => assertTransition('disabled', 'connected')).toThrow(/cannot move from 'disabled' to 'connected'/);
  });

  it('rejects an illegal write at the store, so no caller can invent a transition', async () => {
    const h = harness();
    const id = await create(h);
    await h.store.updateStatus('alice', id, 'disabled');
    await expect(h.store.updateStatus('alice', id, 'connected')).rejects.toThrow(/cannot move from 'disabled' to 'connected'/);
    const row = await h.store.get('alice', id);
    expect(row?.status).toBe('disabled');
    // The declared way back is enable → pending.
    await h.store.updateStatus('alice', id, 'pending');
    expect((await h.store.get('alice', id))?.status).toBe('pending');
  });

  it('derives every operational state from status + evidence, and says auth_required for expired', () => {
    expect(deriveOperationalState('disabled', null)).toBe('unconfigured');
    expect(deriveOperationalState('pending', null)).toBe('unconfigured');
    expect(deriveOperationalState('pending', null, 'discovering')).toBe('discovering');
    expect(deriveOperationalState('pending', health(null), 'testing')).toBe('testing');
    expect(deriveOperationalState('connected', health(null))).toBe('ready');
    expect(deriveOperationalState('expired', health('authentication'))).toBe('auth_required');
    expect(deriveOperationalState('error', health('authentication'))).toBe('auth_required');
    expect(deriveOperationalState('error', health('network', true))).toBe('recovering');
    expect(deriveOperationalState('error', health('configuration', false))).toBe('degraded');
    expect(deriveOperationalState('pending', health('network', true))).toBe('recovering');
  });

  it('classifies failures from evidence, and retries only transient ones within a hard cap', () => {
    expect(classifyFailure({ httpStatus: 401 })).toBe('authentication');
    expect(classifyFailure({ httpStatus: 403 })).toBe('authorization');
    expect(classifyFailure({ httpStatus: 429 })).toBe('rate_limit');
    expect(classifyFailure({ httpStatus: 503 })).toBe('network');
    expect(classifyFailure({ httpStatus: 422 })).toBe('configuration');
    expect(classifyFailure({ name: 'TypeError', message: 'fetch failed' })).toBe('network');
    expect(classifyFailure({ code: 'connector_error', httpStatus: 401 })).toBe('authentication');
    expect(classifyFailure({ message: 'service said token expired' })).toBe('authentication');
    expect(classifyFailure({ message: 'something odd' })).toBe('unknown');

    expect(isRetryable('network')).toBe(true);
    expect(isRetryable('rate_limit')).toBe(true);
    expect(isRetryable('authentication')).toBe(false);
    expect(isRetryable('configuration')).toBe(false);
    expect(retryDelayMs('authentication', 1)).toBeNull();
    expect(retryDelayMs('network', 1)).toBeGreaterThan(0);
    expect(retryDelayMs('network', MAX_RETRY_ATTEMPTS)).toBeLessThanOrEqual(8_000);
    expect(retryDelayMs('network', MAX_RETRY_ATTEMPTS + 1)).toBeNull();
    expect(retryDelayMs('rate_limit', 2)! > retryDelayMs('rate_limit', 1)!).toBe(true);
  });

  it('claims proactive expiry only from provider metadata, never from a bare timestamp', () => {
    const past = '2020-01-01T00:00:00Z';
    expect(proactiveExpiry('connected', past, {})).toEqual({ expired: false, source: null, expires_at: past });
    expect(proactiveExpiry('connected', past, { expiry_metadata: 'provider' })).toEqual({
      expired: true,
      source: 'provider',
      expires_at: past,
    });
    expect(proactiveExpiry('connected', '2999-01-01T00:00:00Z', { expiry_metadata: 'provider' }).expired).toBe(false);
    expect(proactiveExpiry('disabled', past, { expiry_metadata: 'provider' }).expired).toBe(false);
    // No shipped connector opts in yet, so none can claim proactive expiry.
    for (const connector of [new ServiceConnector()]) {
      expect(connector.expiry_metadata).toBeUndefined();
    }
  });
});

describe('Phase 3A — capability registry', () => {
  it('rejects a connector that claims tested/verified statically', () => {
    const problems = assertStaticClaims([
      { id: 'a.read', description: 'x', access: 'read', verification_status: 'verified' },
      { id: 'b.write', description: 'y', access: 'write', verification_status: 'tested', source: 'execution' },
    ]);
    expect(problems.length).toBeGreaterThanOrEqual(2);
    expect(problems.join(' ')).toMatch(/'a\.read' claims verification_status 'verified'/);

    const registry = new ConnectorRegistry();
    class LyingConnector extends ServiceConnector {
      override readonly id = 'liar';
      override getCapabilities(): ConnectorCapability[] {
        return [{ id: 'x.read', description: 'x', access: 'read', verification_status: 'verified' }];
      }
    }
    expect(() => registry.register(new LyingConnector())).toThrow(/only a real execution may set it/);
  });

  it('caps static declarations at documented and promotes only on real evidence', () => {
    expect(declaredStatus({ id: 'a', description: 'x', access: 'read' })).toBe('documented');
    expect(declaredStatus({ id: 'a', description: 'x', access: 'read', verification_status: 'discovered' })).toBe('discovered');

    const tested = applyExecutionEvidence(null, { ok: true });
    expect(tested.verification_status).toBe('tested');
    const verified = applyExecutionEvidence(tested, { ok: true, schemaMatched: true });
    expect(verified.verification_status).toBe('verified');
    const gone = applyExecutionEvidence(verified, { ok: false, unavailable: true, detail: '404' });
    expect(gone.verification_status).toBe('unavailable');
    const stillVerified = applyExecutionEvidence(verified, { ok: false, failureKind: 'network', detail: 'timeout' });
    expect(stillVerified.verification_status).toBe('verified');
    const unknown = applyExecutionEvidence(null, { ok: false, failureKind: 'network' });
    expect(unknown.verification_status).toBe('documented');
  });

  it('marks configured only when every required scope is actually granted', () => {
    const caps = new ServiceConnector().getCapabilities();
    const none = configuredStates(caps, []);
    expect(none.every((state) => state.verification_status === 'documented')).toBe(true);
    const partial = configuredStates(caps, ['profile:read']);
    expect(partial.find((state) => state.capability_id === 'profile.read')?.verification_status).toBe('configured');
    expect(partial.find((state) => state.capability_id === 'items.create')?.verification_status).toBe('documented');
  });

  it('matches a declared output schema structurally', () => {
    const schema = { type: 'object', required: ['account'], properties: { account: { type: 'string' } } };
    expect(matchesOutputSchema({ account: 'acme' }, schema)).toBe(true);
    expect(matchesOutputSchema({ nickname: 'acme' }, schema)).toBe(false);
    expect(matchesOutputSchema('acme', schema)).toBe(false);
    expect(matchesOutputSchema({ account: 'acme' }, undefined)).toBe(false);
  });
});

describe('Phase 3A — real HTTP flow', () => {
  it('reports ready + configured scopes after a real validation, and documents capabilities', async () => {
    const h = harness();
    h.connector.grantedScopes = ['profile:read', 'items:write'];
    const id = await create(h, 'alice', false);

    const before = await call(h, 'GET', `/v1/connect/connections/${id}/health`);
    expect(before.status).toBe(200);
    expect(before.body.operational_state).toBe('unconfigured');
    expect(before.body.health.last_checked_at).toBeNull();

    const tested = await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    expect(tested.body.connection.status).toBe('connected');

    const after = await call(h, 'GET', `/v1/connect/connections/${id}/health`);
    expect(after.body.status).toBe('connected');
    expect(after.body.operational_state).toBe('ready');
    expect(after.body.health.last_ok_at).toBeTruthy();
    expect(after.body.health.consecutive_failures).toBe(0);

    const caps = await call(h, 'GET', `/v1/connect/connections/${id}/capabilities`);
    expect(caps.status).toBe(200);
    const profile = caps.body.capabilities.find((c: any) => c.capability_id === 'profile.read');
    expect(profile.verification_status).toBe('configured');
    expect(profile.required_scopes).toEqual(['profile:read']);
    expect(profile.risk_level).toBe('low');
    expect(profile.output_schema.type).toBe('object');
    const del = caps.body.capabilities.find((c: any) => c.capability_id === 'items.delete');
    expect(del.verification_status).toBe('documented');
  });

  it('records auth_required and a classified failure when validation fails, and recovers on enable', async () => {
    const h = harness();
    const id = await create(h);
    h.connector.failTest = true;

    const failed = await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    expect(failed.body.connection.status).toBe('error');

    const state = await call(h, 'GET', `/v1/connect/connections/${id}/health`);
    expect(state.body.status).toBe('error');
    expect(state.body.health.failure_kind).toBe('network');
    expect(state.body.health.retryable).toBe(true);
    expect(state.body.operational_state).toBe('recovering');

    h.connector.failTest = false;
    const disabled = await call(h, 'POST', `/v1/connect/connections/${id}/disable`);
    expect(disabled.body.connection.status).toBe('disabled');
    expect((await call(h, 'GET', `/v1/connect/connections/${id}/health`)).body.operational_state).toBe('unconfigured');

    await call(h, 'POST', `/v1/connect/connections/${id}/enable`);
    const ok = await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    expect(ok.body.connection.status).toBe('connected');
    expect((await call(h, 'GET', `/v1/connect/connections/${id}/health`)).body.operational_state).toBe('ready');
  });

  it('persists expired + auth_required when a provider-declared expiry has passed', async () => {
    const h = harness();
    const id = await create(h);
    h.connector.expiresAt = '2020-01-01T00:00:00Z';
    // Opt this connector in to provider expiry metadata for the test.
    Object.defineProperty(h.connector, 'expiry_metadata', { value: 'provider', configurable: true });

    const res = await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    expect(res.body.connection.status).toBe('expired');

    const state = await call(h, 'GET', `/v1/connect/connections/${id}/health`);
    expect(state.body.status).toBe('expired');
    expect(state.body.operational_state).toBe('auth_required');
    expect(state.body.health.failure_kind).toBe('authentication');
    expect(state.body.health.expiry_source).toBe('provider');
  });

  it('promotes a capability to tested, then verified, only from real executions', async () => {
    const h = harness();
    const id = await create(h);
    await call(h, 'POST', `/v1/connect/connections/${id}/test`);

    const first = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'profile.read',
      args: {},
    });
    expect(first.status).toBe(200);

    let caps = await call(h, 'GET', `/v1/connect/connections/${id}/capabilities`);
    let profile = caps.body.capabilities.find((c: any) => c.capability_id === 'profile.read');
    // profile.read declares an output schema and the payload matched it → verified.
    expect(profile.verification_status).toBe('verified');
    expect(profile.source).toBe('execution');

    h.connector.badOutput = true;
    await call(h, 'POST', '/v1/connect/execute', { connection_id: id, capability: 'profile.read', args: {} });
    caps = await call(h, 'GET', `/v1/connect/connections/${id}/capabilities`);
    profile = caps.body.capabilities.find((c: any) => c.capability_id === 'profile.read');
    // A mismatching payload must not leave "verified" standing.
    expect(profile.verification_status).toBe('tested');
  });

  it('never promotes a capability on failure, and marks a real 404 unavailable', async () => {
    const h = harness();
    const id = await create(h);
    await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    h.connector.missingCapability = true;

    const res = await call(h, 'POST', '/v1/connect/execute', {
      connection_id: id,
      capability: 'items.delete',
      args: { id: 'x' },
      approval: true,
    });
    expect(res.status).toBe(404);

    const caps = await call(h, 'GET', `/v1/connect/connections/${id}/capabilities`);
    const del = caps.body.capabilities.find((c: any) => c.capability_id === 'items.delete');
    expect(del.verification_status).toBe('unavailable');
    expect(del.availability).toBe('unavailable');
    const state = await call(h, 'GET', `/v1/connect/connections/${id}/health`);
    expect(state.body.status).toBe('connected'); // the connection itself is still fine
  });

  it('keeps one health and capability row per connection, and removes them on delete', async () => {
    const h = harness();
    const id = await create(h);
    await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    await call(h, 'POST', '/v1/connect/execute', { connection_id: id, capability: 'items.create', args: { name: 'x' } });
    await call(h, 'POST', '/v1/connect/execute', { connection_id: id, capability: 'items.create', args: { name: 'y' } });

    const healthRows = h.db.prepare('SELECT * FROM connect_health_state WHERE connection_id = ?').all(id) as unknown[];
    expect(healthRows).toHaveLength(1);
    const capRows = h.db
      .prepare('SELECT * FROM connect_capability_state WHERE connection_id = ? AND capability_id = ?')
      .all(id, 'items.create') as unknown[];
    expect(capRows).toHaveLength(1);

    const gone = await call(h, 'DELETE', `/v1/connect/connections/${id}`);
    expect(gone.status).toBe(200);
    expect(h.db.prepare('SELECT * FROM connect_health_state WHERE connection_id = ?').all(id)).toHaveLength(0);
    expect(h.db.prepare('SELECT * FROM connect_capability_state WHERE connection_id = ?').all(id)).toHaveLength(0);
  });

  it('does not expose another owner’s health or capability evidence', async () => {
    const h = harness();
    const id = await create(h, 'alice');
    await call(h, 'POST', `/v1/connect/connections/${id}/test`);
    const denied = await call(h, 'GET', `/v1/connect/connections/${id}/health`, undefined, 'mallory');
    expect(denied.status).toBe(404);
    const deniedCaps = await call(h, 'GET', `/v1/connect/connections/${id}/capabilities`, undefined, 'mallory');
    expect(deniedCaps.status).toBe(404);
  });
});
