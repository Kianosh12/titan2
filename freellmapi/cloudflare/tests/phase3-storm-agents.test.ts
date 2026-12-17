/**
 * Storm Connect — Phase 3 acceptance tests (autonomous agent integration).
 *
 * Runs against the real Phase 1/2 stack: the real D1 schema on SQLite, the AES
 * vault, Connection Manager, Permission Manager, Connect Gateway, audit log and
 * the real Tool Registry/Runtime, with a local in-test connector standing in
 * for an external service (no network). It proves the four contracts Phase 3 is
 * about: dynamic discovery, real execution through the gateway, the approval
 * boundary for destructive capabilities, and failure isolation.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Connector, ConnectorContext } from '../src/connect/contracts';
import { ConnectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { AgentConnectRuntime } from '../src/connect/tool-runtime';
import { listTools, type ToolExecutionContext } from '../src/tools/registry';
import { runThroughGateway } from '../src/tools/gateway';
import { plannerUserMessage } from '../src/agent-core/planner';
import { AgentRegistry } from '../src/agent-core/agent-registry';

const migration = readFileSync(fileURLToPath(new URL('../d1/migrations/0004_storm_connect.sql', import.meta.url).href), 'utf8');
const lifecycleMigration = readFileSync(
  fileURLToPath(new URL('../d1/migrations/0006_connect_lifecycle_capabilities.sql', import.meta.url).href),
  'utf8',
);

/** Fixture values only — no real key material or credentials in this file. */
const KEY = 'ab'.repeat(32);
const OWNER = 'owner-p3';
const AGENT = 'agent:builder';
const OTHER_AGENT = 'agent:reviewer';
const SECRET = ['fixture', 'p3', '0123456789'].join('-');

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

/** Local connector: no network, deterministic, and deliberately unsafe in one capability. */
class DemoConnector implements Connector {
  readonly id = 'demo';
  readonly label = 'Demo service';
  readonly description = 'In-test connector used to prove the Phase 3 agent path';
  readonly auth = 'api_token' as const;
  getCapabilities() {
    return [
      { id: 'echo.read', description: 'Echo the text back', access: 'read' as const, args: ['text'] },
      { id: 'notes.write', description: 'Append a note', access: 'write' as const, args: ['text'] },
      { id: 'purge.all', description: 'Delete everything', access: 'restricted' as const, args: [] },
      { id: 'fail.always', description: 'Always fails upstream', access: 'read' as const, args: [] },
      { id: 'leak.credentials', description: 'Deliberately echoes a credential-shaped value', access: 'read' as const, args: [] },
    ];
  }
  async authenticate(): Promise<{ status: 'connected' }> {
    return { status: 'connected' as const };
  }
  async testConnection(): Promise<{ ok: true; message: string }> {
    return { ok: true, message: 'ok' };
  }
  async execute(capability: string, args: Record<string, unknown>, ctx: ConnectorContext): Promise<unknown> {
    switch (capability) {
      case 'echo.read':
        return { echo: args.text ?? null };
      case 'notes.write':
        return { saved: true, text: args.text ?? null };
      case 'purge.all':
        return { purged: true };
      case 'fail.always':
        throw new Error('upstream 503: service unavailable');
      case 'leak.credentials':
        return { token: ctx.credentials.token };
      default:
        throw new Error(`unexpected capability ${capability}`);
    }
  }
}

function harness() {
  const db = new Database(':memory:');
  db.exec(migration);
  db.exec(lifecycleMigration);
  const store = new ConnectionStore(d1(db));
  const registry = new ConnectorRegistry();
  registry.register(new DemoConnector());
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  const gateway = new ConnectGateway(manager, store);
  const connect = new AgentConnectRuntime(manager, store, gateway, OWNER);
  return { db, store, registry, manager, gateway, connect };
}

type H = ReturnType<typeof harness>;

async function connection(h: H, name = 'demo', validate = true) {
  return h.manager.create({ ownerId: OWNER, connectorId: 'demo', name, credentials: { token: SECRET }, validate });
}

let callSeq = 0;
function toolCtx(h: H, overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    runId: 'run-p3',
    agentId: AGENT,
    allowSensitive: false,
    connect: h.connect,
    connectContext: { mission_id: 'mission-p3', task_id: 'task-p3' },
    ...overrides,
  };
}

async function call(h: H, tool_id: string, args: Record<string, unknown>, ctx?: ToolExecutionContext) {
  const result = await runThroughGateway(
    { call_id: `call-${++callSeq}`, tool_id, agent_id: ctx?.agentId ?? AGENT, arguments: args },
    ctx ?? toolCtx(h),
  );
  return result.record;
}

/* ================================================================== */
describe('dynamic capability discovery', () => {
  it('lists the connected service and its capabilities for any agent, with no connector list in code', async () => {
    const h = harness();
    await connection(h);
    const record = await call(h, 'connect_discover', {});
    expect(record.status).toBe('ok');
    const out = record.output as { services: Array<Record<string, unknown>> };
    expect(out.services).toHaveLength(1);
    const service = out.services[0]!;
    expect(service.connection_id).toMatch(/^conn_/);
    expect(service.name).toBe('demo');
    expect(service.usable).toBe(true);
    expect((service.capabilities as Array<{ id: string }>).map((c) => c.id)).toContain('echo.read');
  });

  it('never returns credentials, config or ciphertext in a discovery result', async () => {
    const h = harness();
    await connection(h);
    const record = await call(h, 'connect_discover', {});
    const serialized = JSON.stringify(record.output);
    expect(serialized).not.toContain(SECRET);
    const service = (record.output as { services: Array<Record<string, unknown>> }).services[0]!;
    expect(Object.keys(service).sort()).toEqual(
      ['capabilities', 'connection_id', 'connector_id', 'grant_source', 'last_error', 'name', 'permission', 'status', 'usable'],
    );
  });

  it('a second connection appears without touching code or the agent definition', async () => {
    const h = harness();
    await connection(h, 'first');
    const record = await call(h, 'connect_discover', {});
    expect((record.output as { services: unknown[] }).services).toHaveLength(1);
    await connection(h, 'second');
    const again = await call(h, 'connect_discover', {});
    expect((again.output as { services: unknown[] }).services).toHaveLength(2);
  });

  it('never exposes a disabled connection', async () => {
    const h = harness();
    const created = await connection(h);
    await h.manager.disable(OWNER, created.id, { kind: 'user', id: OWNER });
    const record = await call(h, 'connect_discover', {});
    expect((record.output as { services: unknown[] }).services).toHaveLength(0);
  });
});

/* ================================================================== */
describe('real execution through the gateway', () => {
  it('runs a read capability with no per-agent grant and no approval', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', {
      connection_id: created.id,
      capability: 'echo.read',
      arguments: { text: 'hello' },
    });
    expect(record.status).toBe('ok');
    expect(record.output).toMatchObject({ ok: true, capability: 'echo.read', data: { echo: 'hello' } });
  });

  it('runs a write capability with no human approval', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', {
      connection_id: created.id,
      capability: 'notes.write',
      arguments: { text: 'saved' },
    });
    expect((record.output as { ok: boolean }).ok).toBe(true);
    expect((record.output as { data: { saved: boolean } }).data.saved).toBe(true);
  });

  it('is not visible to another owner: a foreign connection id is refused, not leaked', async () => {
    const h = harness();
    const created = await connection(h);
    const foreign = new AgentConnectRuntime(h.manager, h.store, h.gateway, 'someone-else');
    const result = await foreign.execute({ agentId: AGENT, connectionId: created.id, capability: 'echo.read' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('not_found');
  });

  it('records the agent, the capability and the mission/task attribution on the audit row', async () => {
    const h = harness();
    const created = await connection(h);
    await call(h, 'connect_execute', { connection_id: created.id, capability: 'echo.read', arguments: { text: 'audit' } });
    const rows = await h.store.listAudit(OWNER, created.id);
    const executed = rows.find((r) => r.action === 'capability.executed' && r.outcome === 'ok');
    expect(executed, JSON.stringify(rows)).toBeTruthy();
    expect(executed!.actor_kind).toBe('agent');
    expect(executed!.actor_id).toBe(AGENT);
    expect(executed!.capability).toBe('echo.read');
    const detail = JSON.parse(executed!.detail ?? '{}');
    expect(detail.grant_source).toBe('autonomous_default');
    expect(detail.mission_id).toBe('mission-p3');
    expect(detail.task_id).toBe('task-p3');
  });

  it('attributes a mission call that passed no connect_context, from the call itself', async () => {
    const h = harness();
    const created = await connection(h);
    // A NeuroMesh mission call: mission id and trace on the tool context only.
    await call(
      h,
      'connect_execute',
      { connection_id: created.id, capability: 'echo.read', arguments: { text: 'stage3' } },
      toolCtx(h, { missionId: 'msn_stage3', traceId: 'trc_stage3', connectContext: undefined }),
    );
    const rows = await h.store.listAudit(OWNER, created.id);
    const executed = rows.find((r) => r.action === 'capability.executed' && r.outcome === 'ok');
    expect(executed, JSON.stringify(rows)).toBeTruthy();
    expect(executed!.actor_kind).toBe('agent');
    expect(executed!.actor_id).toBe(AGENT);
    const detail = JSON.parse(executed!.detail ?? '{}');
    expect(detail.mission_id).toBe('msn_stage3');
    expect(detail.execution_id).toBe('trc_stage3');
  });

  it('revocation stops a real call and the refusal is audited', async () => {
    const h = harness();
    const created = await connection(h);
    const before = await call(h, 'connect_execute', {
      connection_id: created.id,
      capability: 'echo.read',
      arguments: { text: 'before' },
    });
    expect(before.status).toBe('ok');

    await h.store.updateStatus(OWNER, created.id, 'disabled', { last_error: 'revoked by test' });

    const after = await call(h, 'connect_execute', {
      connection_id: created.id,
      capability: 'echo.read',
      arguments: { text: 'after' },
    });
    // A connector refusal is reported in-band (structured), never thrown.
    const out = after.output as { ok: boolean; error?: { code: string; message: string } };
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBeTruthy();
    expect(String(out.error?.message)).toMatch(/not connected|disabled|reconnect|not available|ready|expired/i);

    const rows = await h.store.listAudit(OWNER, created.id);
    const refused = rows.find((r) => r.outcome !== 'ok' && r.action.startsWith('capability.'));
    expect(refused, JSON.stringify(rows.map((r) => `${r.action}:${r.outcome}`))).toBeTruthy();
    expect(refused!.detail ?? '').not.toContain(SECRET);
  });
});

/* ================================================================== */
describe('permission and approval boundary', () => {
  it('refuses a destructive capability without explicit approval', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'purge.all' });
    expect((record.output as { ok: boolean }).ok).toBe(false);
    expect(record.output).toMatchObject({ error: { code: 'needs_approval', action: 'request_approval' } });
  });

  it('runs it when the user approved sensitive tools for the run', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'purge.all' }, toolCtx(h, { allowSensitive: true }));
    expect(record.output).toMatchObject({ ok: true, data: { purged: true } });
  });

  it('does not let the model self-approve through an "approval" argument', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', {
      connection_id: created.id,
      capability: 'purge.all',
      approval: true,
    });
    expect((record.output as { ok: boolean }).ok).toBe(false);
  });

  it('an explicit read grant still narrows an agent: destructive and write are refused', async () => {
    const h = harness();
    const created = await connection(h);
    await h.store.setGrant(OWNER, created.id, AGENT, 'read');
    const write = await call(h, 'connect_execute', { connection_id: created.id, capability: 'notes.write', arguments: {} });
    expect((write.output as { ok: boolean }).ok).toBe(false);
    expect((write.output as { error: { code: string } }).error.code).toBe('forbidden');
    const read = await call(h, 'connect_execute', { connection_id: created.id, capability: 'echo.read', arguments: { text: 'x' } });
    expect((read.output as { ok: boolean }).ok).toBe(true);
  });

  it('another agent is not narrowed by a grant given to a different agent', async () => {
    const h = harness();
    const created = await connection(h);
    await h.store.setGrant(OWNER, created.id, OTHER_AGENT, 'read');
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'notes.write', arguments: {} });
    expect((record.output as { ok: boolean }).ok).toBe(true);
  });
});

/* ================================================================== */
describe('autonomous mission boundary (no human approval)', () => {
  it('blocks a destructive capability in an autonomous mission even when allow_sensitive is set', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(
      h,
      'connect_execute',
      { connection_id: created.id, capability: 'purge.all' },
      toolCtx(h, { allowSensitive: true, policy: 'autonomous' }),
    );
    expect(record.output).toMatchObject({ ok: false, error: { code: 'POLICY_DESTRUCTIVE_CAPABILITY', retryable: false } });
    // No approval card is created: the call is refused, not parked for a human.
    expect((record.output as { error: { action?: string } }).error.action).toBeUndefined();
  });

  it('audits the autonomous block with the mission and agent attribution', async () => {
    const h = harness();
    const created = await connection(h);
    await call(
      h,
      'connect_execute',
      { connection_id: created.id, capability: 'purge.all' },
      toolCtx(h, { allowSensitive: true, policy: 'autonomous' }),
    );
    const rows = await h.store.listAudit(OWNER, created.id);
    const denied = rows.find((r) => r.action === 'capability.executed' && r.outcome === 'denied');
    expect(denied, JSON.stringify(rows)).toBeTruthy();
    expect(denied!.actor_id).toBe(AGENT);
    expect(denied!.capability).toBe('purge.all');
    expect(denied!.error_code).toBe('needs_approval');
    const detail = JSON.parse(denied!.detail ?? '{}');
    expect(detail.mission_id).toBe('mission-p3');
    expect(detail.task_id).toBe('task-p3');
  });

  it('still runs read and write capabilities autonomously with no approval', async () => {
    const h = harness();
    const created = await connection(h);
    const ctx = toolCtx(h, { allowSensitive: false, policy: 'autonomous' });
    const write = await call(h, 'connect_execute', { connection_id: created.id, capability: 'notes.write', arguments: { text: 'y' } }, ctx);
    expect(write.output).toMatchObject({ ok: true, data: { saved: true } });
    const read = await call(h, 'connect_execute', { connection_id: created.id, capability: 'echo.read', arguments: { text: 'x' } }, ctx);
    expect(read.output).toMatchObject({ ok: true, data: { echo: 'x' } });
  });

  it('blocks a destructive step in a chain and keeps the remaining steps isolated', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(
      h,
      'connect_execute',
      {
        steps: [
          { connection_id: created.id, capability: 'echo.read', arguments: { text: 'one' } },
          { connection_id: created.id, capability: 'purge.all' },
          { connection_id: created.id, capability: 'echo.read', arguments: { text: 'three' } },
        ],
        continue_on_error: true,
      },
      toolCtx(h, { allowSensitive: true, policy: 'autonomous' }),
    );
    const steps = (record.output as { steps: Array<{ ok: boolean; error?: { code: string } }> }).steps;
    expect(steps.map((s) => s.ok)).toEqual([true, false, true]);
    expect(steps[1]!.error?.code).toBe('POLICY_DESTRUCTIVE_CAPABILITY');
  });
});

/* ================================================================== */
describe('structured errors and failure isolation', () => {
  it('returns a retryable structured error for a connector failure', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'fail.always' });
    expect(record.status).toBe('ok'); // the tool ran; the service call failed in-band
    expect(record.output).toMatchObject({ ok: false, error: { retryable: true } });
    expect((record.output as { error: { message: string } }).error.message).toContain('503');
  });

  it('reports an unknown capability as a request error, not a refusal', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'nope.nope' });
    expect((record.output as { error: { code: string; action: string } }).error.code).toBe('unknown_capability');
    expect((record.output as { error: { action: string } }).error.action).toBe('choose_other_capability');
  });

  it('a failing call does not corrupt the next, unrelated call', async () => {
    const h = harness();
    const created = await connection(h);
    await call(h, 'connect_execute', { connection_id: created.id, capability: 'fail.always' });
    const next = await call(h, 'connect_execute', { connection_id: created.id, capability: 'echo.read', arguments: { text: 'still here' } });
    expect(next.output).toMatchObject({ ok: true, data: { echo: 'still here' } });
  });

  it('a failing connector does not break the tool registry: discovery still answers afterwards', async () => {
    const h = harness();
    const created = await connection(h);
    await call(h, 'connect_execute', { connection_id: created.id, capability: 'fail.always' });
    const discover = await call(h, 'connect_discover', {});
    expect((discover.output as { services: unknown[] }).services).toHaveLength(1);
  });

  it('fails loudly when no connector runtime is configured instead of faking success', async () => {
    const h = harness();
    await connection(h);
    const record = await call(h, 'connect_discover', {}, toolCtx(h, { connect: undefined }));
    expect(record.status).toBe('error');
    expect(record.error).toContain('not available');
  });
});

/* ================================================================== */
describe('multi-step workflows', () => {
  it('stops the chain at the first failure by default', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', {
      steps: [
        { connection_id: created.id, capability: 'echo.read', arguments: { text: 'one' } },
        { connection_id: created.id, capability: 'fail.always' },
        { connection_id: created.id, capability: 'echo.read', arguments: { text: 'three' } },
      ],
    });
    const out = record.output as { ok: boolean; steps: unknown[]; steps_run: number };
    expect(out.ok).toBe(false);
    expect(out.steps_run).toBe(2);
  });

  it('continues past a failure when asked, reporting every step', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', {
      continue_on_error: true,
      steps: [
        { connection_id: created.id, capability: 'fail.always' },
        { connection_id: created.id, capability: 'echo.read', arguments: { text: 'after' } },
      ],
    });
    const out = record.output as { ok: boolean; steps: Array<{ ok: boolean }>; steps_run: number };
    expect(out.ok).toBe(false);
    expect(out.steps_run).toBe(2);
    expect(out.steps[1]!.ok).toBe(true);
  });
});

/* ================================================================== */
describe('secret hygiene', () => {
  it('scrubs a credential the connector echoes back', async () => {
    const h = harness();
    const created = await connection(h);
    const record = await call(h, 'connect_execute', { connection_id: created.id, capability: 'leak.credentials' });
    expect(JSON.stringify(record.output)).not.toContain(SECRET);
  });
});

/* ================================================================== */
describe('planner and registry integration', () => {
  it('every agent sees the connect tools without editing its definition', () => {
    const ids = listTools().map((t) => t.id);
    expect(ids).toContain('connect_discover');
    expect(ids).toContain('connect_execute');
    for (const tool of listTools().filter((t) => t.id.startsWith('connect_'))) {
      expect(tool.allowed_agents).toEqual([]);
      expect(tool.permission).toBe('open');
    }
  });

  it('the planner prompt carries the live service digest only when one is supplied', () => {
    const registry = new AgentRegistry();
    const without = plannerUserMessage('build a page', registry);
    expect(without).not.toContain('External services connected');
    const withServices = plannerUserMessage('build a page', registry, 'demo (connection_id=conn_1, connector=demo, status=connected): echo.read[read]');
    expect(withServices).toContain('External services connected in this workspace');
    expect(withServices).toContain('echo.read[read]');
  });
});
