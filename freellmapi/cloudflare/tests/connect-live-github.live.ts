/**
 * Storm Connect — live connector acceptance (real network, real token).
 *
 * Runs a real GitHub read through the full stack: D1 schema, AES vault,
 * Connection Manager, Permission Manager, Gateway, audit log and the Tool
 * Runtime, in an autonomous mission context — no human approval anywhere.
 *
 * Runs only when the Vault exports GITHUB_TOKEN; skipped otherwise, and it is
 * deliberately outside the default suite (`.live.ts` + vitest.live.config.ts).
 * It performs read-only calls; it never writes, merges or deletes anything.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { ConnectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { AgentConnectRuntime } from '../src/connect/tool-runtime';
import { GitHubConnector } from '../src/connect/connectors/github';
import { runThroughGateway } from '../src/tools/gateway';
import type { ToolExecutionContext } from '../src/tools/registry';

const TOKEN = process.env.GITHUB_TOKEN ?? '';
const REPO_OWNER = 'Kianosh12';
const REPO_NAME = 'freellmapi';
const OWNER = 'owner-live';
const AGENT = 'agent:builder';
/** Random per run; this is the vault key for the throwaway in-memory database. */
const KEY = randomBytes(32).toString('hex');

function migrations(): string {
  return ['0004_storm_connect.sql', '0006_connect_lifecycle_capabilities.sql']
    .map((name) => readFileSync(fileURLToPath(new URL(`../d1/migrations/${name}`, import.meta.url).href), 'utf8'))
    .join('\n');
}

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

function harness() {
  const db = new Database(':memory:');
  db.exec(migrations());
  const store = new ConnectionStore(d1(db));
  const registry = new ConnectorRegistry();
  registry.register(new GitHubConnector());
  const manager = new ConnectionManager({ store, registry, encryptionKey: KEY });
  const gateway = new ConnectGateway(manager, store);
  const connect = new AgentConnectRuntime(manager, store, gateway, OWNER);
  return { db, store, manager, connect };
}

function ctx(h: ReturnType<typeof harness>): ToolExecutionContext {
  return {
    runId: 'run-live-connect',
    agentId: AGENT,
    allowSensitive: true,
    policy: 'autonomous',
    connect: h.connect,
    connectContext: {
      mission_id: 'mission-live-connect',
      task_id: 'task-live-connect',
      // The canonical team that owns the connector engineers, exactly as the
      // orchestrator stamps it, plus the run id as the trace id.
      team_id: 'tm_connector',
      run_id: 'trace-live-connect',
      execution_id: 'trace-live-connect',
    },
  };
}

async function connectGithub(h: ReturnType<typeof harness>) {
  return h.manager.create({
    ownerId: OWNER,
    connectorId: 'github',
    name: 'live github (test connection)',
    credentials: { token: TOKEN },
    validate: true,
  });
}

describe.skipIf(!TOKEN)('Storm Connect live GitHub (real network)', () => {
  it('runs a real read capability autonomously and audits it without leaking the token', async () => {
    const h = harness();
    const created = await connectGithub(h);
    const result = await runThroughGateway(
      {
        call_id: 'call-live-read',
        tool_id: 'connect_execute',
        agent_id: AGENT,
        arguments: { connection_id: created.id, capability: 'repo.get', arguments: { owner: REPO_OWNER, repo: REPO_NAME } },
      },
      ctx(h),
    );
    const output = result.record.output as { ok: boolean; data?: { full_name?: string } };
    if (!output.ok) {
      throw new Error(`live repo.get failed: ${result.record.error ?? JSON.stringify(output)}`);
    }
    expect(result.record.status).toBe('ok');
    expect(output.data?.full_name?.toLowerCase()).toBe(`${REPO_OWNER}/${REPO_NAME}`.toLowerCase());

    const rows = await h.store.listAudit(OWNER, created.id);
    const executed = rows.find((r) => r.action === 'capability.executed' && r.outcome === 'ok');
    expect(executed, JSON.stringify(rows)).toBeTruthy();
    expect(executed!.actor_id).toBe(AGENT);
    expect(executed!.capability).toBe('repo.get');
    const detail = JSON.parse(executed!.detail ?? '{}');
    expect(detail.mission_id).toBe('mission-live-connect');
    // Mission, team, agent and trace are all attributable from the audit row:
    // the team id is the one the orchestrator stamps, not a run-level label.
    expect(detail.team_id).toBe('tm_connector');
    expect(detail.task_id).toBe('task-live-connect');
    expect(detail.execution_id).toBe('trace-live-connect');
    // The credential never lands in the audit log.
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain(TOKEN);
    }
  }, 60_000);

  it('blocks GitHub pull.merge (restricted) with the autonomous policy before any network call', async () => {
    const h = harness();
    const created = await connectGithub(h);
    const result = await runThroughGateway(
      {
        call_id: 'call-live-merge',
        tool_id: 'connect_execute',
        agent_id: AGENT,
        arguments: { connection_id: created.id, capability: 'pull.merge', arguments: { owner: REPO_OWNER, repo: REPO_NAME, number: 1 } },
      },
      ctx(h),
    );
    const output = result.record.output as { ok: boolean; error?: { code: string; action?: string } };
    expect(output.ok).toBe(false);
    expect(output.error?.code).toBe('POLICY_DESTRUCTIVE_CAPABILITY');
    expect(output.error?.action).toBeUndefined();
  }, 60_000);

  it('revocation stops the real connection and the refusal is audited', async () => {
    const h = harness();
    const created = await connectGithub(h);
    await h.store.updateStatus(OWNER, created.id, 'disabled', { last_error: 'revoked by live test' });
    const result = await runThroughGateway(
      {
        call_id: 'call-live-revoked',
        tool_id: 'connect_execute',
        agent_id: AGENT,
        arguments: { connection_id: created.id, capability: 'repo.get', arguments: { owner: REPO_OWNER, repo: REPO_NAME } },
      },
      ctx(h),
    );
    const output = result.record.output as { ok: boolean; error?: { code: string } };
    expect(output.ok).toBe(false);
    // A revoked (disabled) connection is refused before any call leaves the worker.
    expect(output.error?.code).toBe('connection_not_ready');
    const rows = await h.store.listAudit(OWNER, created.id);
    expect(rows.some((r) => r.capability === 'repo.get' && r.error_code === 'connection_not_ready')).toBe(true);
  }, 60_000);
});
