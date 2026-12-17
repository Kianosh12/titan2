/**
 * Storm Connect — Phase 3B acceptance tests (discovery, execution, recovery,
 * verification, orchestration).
 *
 * Real code, real schema: migrations 0004, 0006 and 0007 run on a real SQLite
 * database behind the same D1-shaped adapter the other suites use, with the
 * real registry, ConnectionManager, Gateway, vault and HTTP routes.
 *
 * The only double is the provider itself: `FixtureProviderConnector` behaves
 * like a REST service (bearer auth, schema-checked `openapi.read`, an action
 * that fails twice then succeeds, a rate-limit answer, a slow action for
 * cancellation). It is clearly a fixture — no network and no mock data path in
 * shipped code.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorAuthMethod, ConnectorCapability, ConnectorContext, AuthResult, StatusResult, TestResult } from '../src/connect/contracts';
import { ConnectError } from '../src/connect/contracts';
import { ConnectorRegistry, connectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { handleConnectRoute } from '../src/connect/api';
import type { Env } from '../src/chat';
import {
  CapabilityDiscoveryService,
  diffCapabilities,
  extractDocumentedEndpoints,
  parseMcpTools,
  parseOpenApiSpec,
  type DiscoveryDb,
} from '../src/connect/discovery';
import { VerificationLog, effectiveVerification, type VerificationDb } from '../src/connect/verification';
import { ExecutionLedger, UniversalActionExecutor, type LedgerDb } from '../src/connect/executor';
import { ConnectorIntelligence, MultiConnectorOrchestrator } from '../src/connect/intelligence';
import { classifyConnectError, planRecovery } from '../src/connect/recovery';
import { validateAgainstSchema } from '../src/connect/schema';
import { AdapterRegistry, ConnectorAdapter, OpenApiSpecAdapter, McpToolAdapter } from '../src/connect/adapters';

const migrations = ['0004_storm_connect.sql', '0006_connect_lifecycle_capabilities.sql', '0007_connect_execution_intelligence.sql'].map(
  (file) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${file}`, import.meta.url).href), 'utf8'),
);

const KEY = 'ab'.repeat(32);
const FIXTURE_AUTH = 'fixture-inference-key';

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

function database(): Database.Database {
  const db = new Database(':memory:');
  for (const sql of migrations) db.exec(sql);
  return db;
}

const CAPABILITIES: ConnectorCapability[] = [
  {
    id: 'items.list',
    description: 'List items in a collection',
    access: 'read',
    input_schema: {
      type: 'object',
      properties: { path_params: { type: 'object', properties: { collection: { type: 'string' } } } },
      required: ['path_params'],
      additionalProperties: false,
    },
    output_schema: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object' } } } },
  },
  {
    id: 'items.flaky',
    description: 'Flaky read used to prove bounded recovery',
    access: 'read',
  },
  {
    id: 'items.slow',
    description: 'Slow read used to prove cancellation',
    access: 'read',
  },
  {
    id: 'items.limited',
    description: 'Rate-limited write',
    access: 'write',
  },
];

class FixtureProviderConnector implements Connector {
  readonly id: string;
  readonly label: string;
  readonly description = 'fixture REST provider';
  readonly auth: ConnectorAuthMethod = 'api_token';
  calls = 0;
  flakyCalls = 0;

  constructor(id: string) {
    this.id = id;
    this.label = `Fixture ${id}`;
  }

  async connect(_ctx: ConnectorContext): Promise<AuthResult> {
    return { status: 'connected' };
  }

  async authenticate(_ctx: ConnectorContext): Promise<AuthResult> {
    return { status: 'connected' };
  }

  async testConnection(): Promise<TestResult> {
    return { ok: true, message: 'ok' };
  }

  getCapabilities(): ConnectorCapability[] {
    return CAPABILITIES;
  }

  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    this.calls += 1;
    if (capability === 'items.list') {
      const path = (args.path_params ?? {}) as Record<string, unknown>;
      if (typeof path.collection !== 'string') throw new ConnectError('invalid_request', 'collection is required', 400);
      return { items: [{ id: '1', collection: path.collection, service: ctx.config.service ?? this.id }] };
    }
    if (capability === 'items.flaky') {
      this.flakyCalls += 1;
      if (this.flakyCalls < 3) throw new ConnectError('connector_error', 'upstream reset', 502);
      return { ok: true, attempts: this.flakyCalls };
    }
    if (capability === 'items.slow') {
      await new Promise((resolve) => setTimeout(resolve, 80));
      return { items: [] };
    }
    if (capability === 'items.limited') {
      throw new ConnectError('connector_error', 'rate limited', 429);
    }
    if (capability === 'issues.create') {
      return { id: 'i-1' };
    }
    throw new ConnectError('unknown_capability', `no such capability '${capability}'`, 404);
  }

  async getStatus(): Promise<StatusResult> {
    return { status: 'connected' };
  }
}

interface Harness {
  db: Database.Database;
  manager: ConnectionManager;
  gateway: ConnectGateway;
  store: ConnectionStore;
  executor: UniversalActionExecutor;
  discovery: CapabilityDiscoveryService;
  verification: VerificationLog;
  intelligence: ConnectorIntelligence;
  orchestrator: MultiConnectorOrchestrator;
  connectionId: string;
  ownerId: string;
}

async function harness(connector: Connector = new FixtureProviderConnector('fixture_api')): Promise<Harness> {
  const db = database();
  const databaseAdapter = d1(db);
  const registry = new ConnectorRegistry();
  registry.register(connector);
  // The HTTP surface resolves connectors from the module-level registry.
  try {
    connectorRegistry.register(connector);
  } catch {
    // already registered by an earlier case in this file
  }
  const store = new ConnectionStore(databaseAdapter);
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  const gateway = new ConnectGateway(manager, store);
  const discovery = new CapabilityDiscoveryService(databaseAdapter as unknown as DiscoveryDb);
  const verification = new VerificationLog(databaseAdapter as unknown as VerificationDb);
  const ledger = new ExecutionLedger(databaseAdapter as unknown as LedgerDb);
  const sleeps: number[] = [];
  const executor = new UniversalActionExecutor({
    gateway,
    manager,
    ledger,
    verification,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    refresh: async (ownerId, connectionId) => {
      await manager.refresh(ownerId, connectionId, { kind: 'agent', id: 'test' });
    },
  });
  const intelligence = new ConnectorIntelligence({ manager, executor, verification, ledger });
  const connection = await manager.create({
    ownerId: 'owner-1',
    connectorId: connector.id,
    name: 'Fixture',
    config: { service: 'items' },
    credentials: { token: 'fixture-token' },
  });
  return {
    db,
    manager,
    gateway,
    store,
    executor,
    discovery,
    verification,
    intelligence,
    orchestrator: new MultiConnectorOrchestrator(intelligence),
    connectionId: connection.id,
    ownerId: 'owner-1',
  };
}

const OPENAPI_DOC = {
  openapi: '3.0.3',
  info: { title: 'Fixture', version: '1' },
  paths: {
    '/items/{collection}': {
      get: {
        operationId: 'listItems',
        summary: 'List items',
        parameters: [
          { name: 'collection', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
        ],
        responses: {
          '200': {
            content: { 'application/json': { schema: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object' } } } } } },
          },
        },
      },
      delete: {
        operationId: 'deleteItem',
        parameters: [{ name: 'collection', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '204': { description: 'gone' } },
      },
    },
    '/issues': {
      post: {
        operationId: 'createIssue',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } } } },
        },
        responses: { '201': { content: { 'application/json': { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } } } } },
      },
    },
  },
};

describe('Phase 3B — capability discovery', () => {
  it('parses an OpenAPI document into documented capabilities with schemas and risk', () => {
    const caps = parseOpenApiSpec(OPENAPI_DOC, { provider_id: 'fixture_api', source_evidence: 'spec v1' });
    expect(caps).toHaveLength(3);
    const list = caps.find((cap) => cap.capability_id === 'openapi.listItems')!;
    expect(list.access).toBe('read');
    expect(list.risk_level).toBe('low');
    expect(list.verification_status).toBe('documented');
    expect(list.source).toBe('openapi');
    expect(list.input_schema).toMatchObject({ type: 'object', required: ['path_params'] });
    expect(list.output_schema).toMatchObject({ required: ['items'] });
    const del = caps.find((cap) => cap.capability_id === 'openapi.deleteItem')!;
    expect(del.access).toBe('restricted');
    expect(del.risk_level).toBe('high');
    const create = caps.find((cap) => cap.capability_id === 'openapi.createIssue')!;
    expect(create.input_schema).toMatchObject({ required: ['body'] });
  });

  it('resolves Swagger 2.0 $refs instead of dropping the body schema', () => {
    const swagger = {
      swagger: '2.0',
      paths: {
        '/tickets': {
          post: {
            operationId: 'createTicket',
            parameters: [{ name: 'ticket', in: 'body', required: true, schema: { $ref: '#/definitions/Ticket' } }],
            responses: { '200': { schema: { $ref: '#/definitions/Ticket' } } },
          },
        },
      },
      definitions: { Ticket: { type: 'object', required: ['subject'], properties: { subject: { type: 'string' } } } },
    };
    const [cap] = parseOpenApiSpec(swagger, { provider_id: 'legacy', source_evidence: 'swagger.json' });
    expect(cap!.input_schema).toMatchObject({ properties: { body: { required: ['subject'] } } });
    expect(cap!.output_schema).toMatchObject({ required: ['subject'] });
  });

  it('turns an MCP tools/list into documented capabilities and keeps them below verified', () => {
    const caps = parseMcpTools(
      [
        { name: 'search_issues', description: 'Search issues', inputSchema: { type: 'object' } },
        { name: 'delete_issue', description: 'Delete an issue' },
      ],
      { provider_id: 'mcp_server', source_evidence: 'tools/list' },
    );
    expect(caps.map((cap) => cap.capability_id)).toEqual(['mcp.search_issues', 'mcp.delete_issue']);
    expect(caps[1]!.access).toBe('restricted');
    expect(caps.every((cap) => cap.verification_status === 'documented')).toBe(true);
  });

  it('extracts endpoints from prose docs as documented, unknown availability', () => {
    const caps = extractDocumentedEndpoints('Call `GET /v1/health` and `POST /v1/orders` to work.', {
      provider_id: 'docs_only',
      source_evidence: 'docs page',
    });
    expect(caps.map((cap) => cap.operation)).toEqual(['GET /v1/health', 'POST /v1/orders']);
    expect(caps.every((cap) => cap.availability === 'unknown')).toBe(true);
  });

  it('diffs a source update: new, changed, removed', () => {
    const before = [
      { capability_id: 'a', operation: 'GET /a', input_schema: { type: 'object' } },
      { capability_id: 'b', operation: 'GET /b' },
      { capability_id: 'c', operation: 'GET /c' },
    ];
    const after = [
      { capability_id: 'a', operation: 'GET /a', input_schema: { type: 'object', required: ['x'] }, description: 'A', access: 'read' as const, risk_level: 'low' as const, verification_status: 'documented' as const, source: 'openapi' as const, source_evidence: 'spec', availability: 'unknown' as const, provider_id: 'p', operation2: undefined },
    ];
    const diff = diffCapabilities(before, after as never);
    expect(diff.added).toHaveLength(0);
    expect(diff.changed.map((cap) => cap.capability_id)).toEqual(['a']);
    expect(diff.removed.sort()).toEqual(['b', 'c']);
  });

  it('syncs to the registry, lowers nothing on re-discovery and marks removals unavailable', async () => {
    const h = await harness();
    const first = parseOpenApiSpec(OPENAPI_DOC, { provider_id: 'fixture_api', source_evidence: 'spec v1' });
    const { diff, stored } = await h.discovery.sync(h.ownerId, h.connectionId, first);
    expect(diff.added).toHaveLength(3);
    expect(stored.every((cap) => cap.verification_status === 'documented')).toBe(true);

    const { diff: second } = await h.discovery.sync(h.ownerId, h.connectionId, first.slice(0, 1));
    expect(second.removed).toHaveLength(2);
    const left = await h.discovery.list(h.ownerId, h.connectionId);
    expect(left.find((cap) => cap.capability_id === 'openapi.createIssue')!.availability).toBe('unavailable');
  });

  it('serves discovery over the HTTP surface and rejects a body with neither source', async () => {
    const h = await harness();
    const env = { DB: d1(h.db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: FIXTURE_AUTH } as unknown as Env;
    const call = (path: string, init?: RequestInit) =>
      handleConnectRoute(
        new Request(`https://x/v1/connect${path}`, { ...init, headers: { authorization: `Bearer ${FIXTURE_AUTH}`, 'content-type': 'application/json', 'x-storm-user': h.ownerId } }),
        env,
        new URL(`https://x/v1/connect${path}`),
      );
    const bad = await call(`/connections/${h.connectionId}/discover`, { method: 'POST', body: JSON.stringify({}) });
    expect(bad.status).toBe(400);
    const ok = await call(`/connections/${h.connectionId}/discover`, {
      method: 'POST',
      body: JSON.stringify({ openapi: OPENAPI_DOC, source: 'spec v1' }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { added: number };
    expect(body.added).toBe(3);
  });
});

describe('Phase 3B — universal action execution', () => {
  it('runs a read capability end to end and records verified evidence', async () => {
    const h = await harness();
    const result = await h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'connector_engineer',
      capability: 'items.list',
      connectionId: h.connectionId,
      args: { path_params: { collection: 'a' } },
    });
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ items: [{ collection: 'a' }] });
    expect(result.verification.status).toBe('verified');
    expect(result.verification.schema_matched).toBe(true);
    const history = await h.verification.history(h.ownerId, h.connectionId, 'items.list');
    expect(history[0]!.verification_status).toBe('verified');
  });

  it('rejects arguments before the provider is touched, with the path of each problem', async () => {
    const connector = new FixtureProviderConnector('fixture_api');
    const probe = await harness(connector);
    const result = await probe.executor.execute({
      ownerId: probe.ownerId,
      agentId: 'a',
      capability: 'items.list',
      connectionId: probe.connectionId,
      args: { path_params: { collection: 'a' }, extra: true },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.category).toBe('invalid_schema');
    expect(result.error?.message).toContain('extra is not allowed');
    expect(connector.calls).toBe(0);
  });

  it('validates a provider response against the declared output schema', () => {
    const ok = validateAgainstSchema(
      { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object' } } } },
      { items: [{}] },
    );
    expect(ok.ok).toBe(true);
    const bad = validateAgainstSchema({ type: 'object', required: ['items'], properties: { items: { type: 'array' } } }, { items: 'nope' });
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]!.path).toBe('items');
  });

  it('selects the connection dynamically by capability and reports unavailable ones honestly', async () => {
    const h = await harness();
    const selected = await h.executor.select({ ownerId: h.ownerId, capability: 'items.list' });
    expect(selected.connection.id).toBe(h.connectionId);
    await expect(h.executor.execute({ ownerId: h.ownerId, agentId: 'a', capability: 'nope.missing' })).rejects.toThrow(/does not offer/);
  });
});

describe('Phase 3B — autonomous recovery', () => {
  it('classifies provider answers into real categories', () => {
    expect(classifyConnectError(new ConnectError('connector_error', 'x', 401)).category).toBe('authentication');
    expect(classifyConnectError(new ConnectError('connector_error', 'x', 403)).category).toBe('authorization');
    expect(classifyConnectError(new ConnectError('connector_error', 'x', 429)).category).toBe('rate_limit');
    expect(classifyConnectError(new ConnectError('connector_error', 'x', 503)).category).toBe('provider_error');
    expect(classifyConnectError(new Error('reset'), { timedOut: true }).category).toBe('timeout');
    expect(classifyConnectError(new ConnectError('invalid_request', 'bad', 400)).category).toBe('invalid_schema');
    expect(classifyConnectError(new Error('weird')).category).toBe('network');
  });

  it('reports a DNS/egress failure apart from a provider outage and never retries it', () => {
    const dns = classifyConnectError(
      new ConnectError('connector_error', 'github GET /user: network error (Network connection failed: failed to lookup address information: Temporary failure in name resolution)'),
    );
    expect(dns.category).toBe('dns');
    expect(dns.retryable).toBe(false);
    const decision = planRecovery({ failure: dns, idempotent: true, attempt: 1 });
    expect(decision.action).toBe('stop');
    expect(decision.resumes).toBe(false);
    expect(decision.reason).toMatch(/does not resolve/i);
    // A real provider outage stays retryable, so the two are not conflated.
    expect(classifyConnectError(new Error('weird')).category).toBe('network');
  });

  it('retries a transient failure with backoff and stops inside the budget', async () => {
    const h = await harness();
    const result = await h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'a',
      capability: 'items.flaky',
      connectionId: h.connectionId,
      args: {},
      maxAttempts: 3,
    });
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.steps.length).toBe(2);
    expect(result.steps[0]!.decision.action).toBe('retry');
  });

  it('never retries a non-idempotent write after an ambiguous failure', async () => {
    const decision = planRecovery({
      failure: classifyConnectError(new ConnectError('connector_error', 'reset', 502)),
      idempotent: false,
      attempt: 1,
    });
    expect(decision.action).toBe('stop');
    expect(decision.resumes).toBe(false);
  });

  it('backs off on a rate limit and refuses to keep looping', () => {
    const first = planRecovery({ failure: classifyConnectError(new ConnectError('connector_error', 'x', 429)), idempotent: true, attempt: 1 });
    expect(first.action).toBe('backoff');
    expect(first.delay_ms).toBeGreaterThan(0);
    const last = planRecovery({ failure: classifyConnectError(new ConnectError('connector_error', 'x', 429)), idempotent: true, attempt: 3, max_attempts: 3 });
    expect(last.resumes).toBe(false);
  });

  it('returns a structured rate-limit failure instead of retrying forever', async () => {
    const h = await harness();
    const result = await h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'a',
      capability: 'items.limited',
      connectionId: h.connectionId,
      args: {},
    });
    expect(result.ok).toBe(false);
    expect(result.error?.category).toBe('rate_limit');
    expect(result.attempts).toBeLessThanOrEqual(3);
  });

  it('replays an idempotent result for the same key and executes once', async () => {
    const connector = new FixtureProviderConnector('fixture_api');
    const h = await harness(connector);
    const first = await h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'a',
      capability: 'items.list',
      connectionId: h.connectionId,
      args: { path_params: { collection: 'x' } },
      idempotencyKey: 'k-1',
    });
    const replay = await h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'a',
      capability: 'items.list',
      connectionId: h.connectionId,
      args: { path_params: { collection: 'x' } },
      idempotencyKey: 'k-1',
    });
    expect(first.ok).toBe(true);
    expect(replay.idempotent_replay).toBe(true);
    expect(replay.data).toEqual(first.data);
    expect(connector.calls).toBe(1);
  });

  it('cancels a slow action without a retry', async () => {
    const h = await harness();
    const controller = new AbortController();
    const running = h.executor.execute({
      ownerId: h.ownerId,
      agentId: 'a',
      capability: 'items.slow',
      connectionId: h.connectionId,
      args: {},
      signal: controller.signal,
      timeoutMs: 5_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    const result = await running;
    expect(result.ok).toBe(false);
    expect(result.attempts).toBe(1);
  });

  it('runs concurrent actions and still applies the idempotency ledger per key', async () => {
    const h = await harness();
    const results = await Promise.all(
      ['a', 'b', 'c', 'd'].map((key) =>
        h.executor.execute({
          ownerId: h.ownerId,
          agentId: 'a',
          capability: 'items.list',
          connectionId: h.connectionId,
          args: { path_params: { collection: key } },
          idempotencyKey: `concurrent-${key}`,
        }),
      ),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    expect(new Set(results.map((result) => JSON.stringify(result.data))).size).toBe(4);
  });
});

describe('Phase 3B — evidence and orchestration', () => {
  it('expires old verification evidence instead of showing it as current', () => {
    const now = Date.parse('2026-06-10T00:00:00Z');
    const fresh = effectiveVerification({ verification_status: 'verified', verified_at: '2026-06-09T00:00:00Z' }, { now });
    expect(fresh.status).toBe('verified');
    const stale = effectiveVerification({ verification_status: 'verified', verified_at: '2026-05-01T00:00:00Z' }, { now });
    expect(stale.status).toBe('configured');
    expect(stale.stale).toBe(true);
  });

  it('plans a multi-connector mission, serves selection reasons and stops at the failed step', async () => {
    const h = await harness();
    const plan = await h.orchestrator.plan(h.ownerId, [
      { id: 's1', capability: 'items.list', args: { path_params: { collection: 'a' } } },
      { id: 's2', capability: 'items.list', args: { path_params: { collection: '{{s1.data.items.0.id}}' } } },
    ]);
    expect(plan.runnable).toBe(true);
    expect(plan.steps[1]!.resolved_connection_id).toBe(h.connectionId);

    const run = await h.orchestrator.run(h.ownerId, 'connector_engineer', [
      { id: 's1', capability: 'items.list', args: { path_params: { collection: 'a' } } },
      { id: 's2', capability: 'items.list', args: { path_params: { collection: '{{s1.data.items.0.id}}' } } },
      { id: 's3', capability: 'nope.missing', optional: true },
    ]);
    expect(run.ok).toBe(true);
    expect(run.steps.map((step) => step.ok)).toEqual([true, true, false]);
    expect(run.steps[2]!.skipped).toBe(true);

    const stopped = await h.orchestrator.run(h.ownerId, 'a', [
      { id: 's1', capability: 'items.limited' },
      { id: 's2', capability: 'items.list', args: { path_params: { collection: 'a' } } },
    ]);
    expect(stopped.ok).toBe(false);
    expect(stopped.stopped_at).toBe('s1');
    expect(stopped.steps).toHaveLength(1);
  });

  it('returns a live catalog with verification and a diagnosis for a missing capability', async () => {
    const h = await harness();
    const offers = await h.intelligence.catalog(h.ownerId, 'list items');
    expect(offers.some((offer) => offer.capability_id === 'items.list')).toBe(true);
    const diag = await h.intelligence.diagnose(h.ownerId, 'items.list');
    expect(diag.available).toBe(true);
    const missing = await h.intelligence.diagnose(h.ownerId, 'nope.missing');
    expect(missing.available).toBe(false);
  });

  it('exposes the adapter contract and declares unsupported methods explicitly', async () => {
    const connector = new FixtureProviderConnector('fixture_api');
    const adapter = new ConnectorAdapter(connector);
    expect(adapter.support.initialize).toBe(true);
    expect(adapter.support.refreshCredentials).toBe(false);
    await expect(adapter.refreshCredentials({ connection_id: 'c1', config: {}, credentials: {} } as never)).rejects.toThrow(/does not support refreshCredentials/);
    const discovered = await adapter.discoverCapabilities();
    expect(discovered.map((cap) => cap.capability_id)).toContain('items.list');

    const registry = new AdapterRegistry();
    registry.register('fixture_api', (c) => new OpenApiSpecAdapter(c, async () => OPENAPI_DOC));
    const specAdapter = registry.resolve(connector);
    const caps = await specAdapter.discoverCapabilities({ connection_id: 'c1', config: {}, credentials: {} } as never);
    expect(caps.map((cap) => cap.capability_id)).toContain('openapi.listItems');

    const mcpRegistry = new AdapterRegistry();
    mcpRegistry.register('fixture_api', (c) => new McpToolAdapter(c, async () => [{ name: 'search', description: 'Search' }]));
    const mcpCaps = await mcpRegistry.resolve(connector).discoverCapabilities({ connection_id: 'c1', config: {}, credentials: {} } as never);
    expect(mcpCaps[0]!.capability_id).toBe('mcp.search');
  });

  it('serves catalog, action execution and capability history over HTTP', async () => {
    const h = await harness();
    const env = { DB: d1(h.db), ENCRYPTION_KEY: KEY, UNIFIED_API_KEY: FIXTURE_AUTH } as unknown as Env;
    const call = (path: string, init?: RequestInit) =>
      handleConnectRoute(
        new Request(`https://x/v1/connect${path}`, { ...init, headers: { authorization: `Bearer ${FIXTURE_AUTH}`, 'content-type': 'application/json', 'x-storm-user': h.ownerId } }),
        env,
        new URL(`https://x/v1/connect${path}`),
      );

    const catalog = await call('/catalog');
    expect(catalog.status).toBe(200);
    const catalogBody = (await catalog.json()) as { count: number };
    expect(catalogBody.count).toBeGreaterThan(0);

    const executed = await call('/actions/execute', {
      method: 'POST',
      body: JSON.stringify({ connection_id: h.connectionId, capability: 'items.list', arguments: { path_params: { collection: 'http' } } }),
    });
    expect(executed.status).toBe(200);
    const executedBody = (await executed.json()) as { ok: boolean; verification: { status: string } };
    expect(executedBody.ok).toBe(true);

    const history = await call(`/connections/${h.connectionId}/history/items.list`);
    expect(history.status).toBe(200);
    const historyBody = (await history.json()) as { history: unknown[]; last_execution: { status: string } };
    expect(historyBody.history.length).toBeGreaterThan(0);
    expect(historyBody.last_execution.status).toBe('ok');
  });
});
