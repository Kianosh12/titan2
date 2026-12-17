/**
 * Storm Connect — dual-entry live acceptance (real network, real token).
 *
 * One shared connector stack, entered two ways, both executed here:
 *
 *  A. Agent Lite: the tool gateway called directly (`connect_execute`), with
 *     the per-call attribution Lite supplies.
 *  B. NeuroMesh: a real `TeamOrchestrator` run whose Agent Connector specialist
 *     executes the same tool through the gateway, using the mission context the
 *     orchestrator itself stamps on the specialist call (mission → team → task
 *     → execution). The connector transport is the same Connect stack: nothing
 *     is re-implemented for NeuroMesh.
 *
 * Read-only against GitHub; it never writes, merges or deletes. Runs only when
 * the Vault exports GITHUB_TOKEN, and only under vitest.live.config.ts.
 */
import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import { defaultProfiles } from '../src/agent-core/personas';
import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { ConnectorRegistry } from '../src/connect/registry';
import { ConnectionStore } from '../src/connect/store';
import { ConnectionManager } from '../src/connect/connection-manager';
import { ConnectGateway } from '../src/connect/gateway';
import { AgentConnectRuntime } from '../src/connect/tool-runtime';
import { GitHubConnector } from '../src/connect/connectors/github';
import { runThroughGateway } from '../src/tools/gateway';
import type { ToolExecutionContext } from '../src/tools/registry';
import { teamIdForSpecialist } from '../src/neuromesh/catalog';
import type { ExecutionPlan, PlannedTask } from '../src/agent-core/contracts';
import type { MissionEngine } from '../src/agent-core/mission-engine';
import type { MissionBrief, Specification } from '../src/agent-core/mission-contracts';

const TOKEN = process.env.GITHUB_TOKEN ?? '';
const REPO_OWNER = 'Kianosh12';
const REPO_NAME = 'freellmapi';
const REPO = `${REPO_OWNER}/${REPO_NAME}`;
const REPO_LOWER = REPO.toLowerCase();
const OWNER = 'owner-dual-live';
const AGENT = 'connector_engineer';
const MISSION = 'mission-dual-entry';
const TASK = 't-connect';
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
  return { db, store, manager, gateway, connect };
}

type Harness = ReturnType<typeof harness>;

function liteCtx(h: Harness): ToolExecutionContext {
  return {
    runId: 'run-dual-lite',
    agentId: AGENT,
    allowSensitive: true,
    policy: 'autonomous',
    connect: h.connect,
    connectContext: {
      mission_id: MISSION,
      task_id: `${TASK}-lite`,
      team_id: teamIdForSpecialist(AGENT) ?? undefined,
      run_id: 'run-dual-lite',
      execution_id: 'run-dual-lite',
    },
  };
}

async function connectGithub(h: Harness) {
  return h.manager.create({
    ownerId: OWNER,
    connectorId: 'github',
    name: 'dual-entry live github (test connection)',
    credentials: { token: TOKEN },
    validate: true,
  });
}

function executeRead(h: Harness, ctx: ToolExecutionContext, connectionId: string, callId: string) {
  return runThroughGateway(
    {
      call_id: callId,
      tool_id: 'connect_execute',
      agent_id: AGENT,
      arguments: { connection_id: connectionId, capability: 'repo.get', arguments: { owner: REPO_OWNER, repo: REPO_NAME } },
    },
    ctx,
  );
}

function executeMerge(h: Harness, ctx: ToolExecutionContext, connectionId: string, callId: string) {
  return runThroughGateway(
    {
      call_id: callId,
      tool_id: 'connect_execute',
      agent_id: AGENT,
      arguments: {
        connection_id: connectionId,
        capability: 'pull.merge',
        arguments: { owner: REPO_OWNER, repo: REPO_NAME, number: 1 },
      },
    },
    ctx,
  );
}

function auditDetail(row: { detail?: string | null }): Record<string, unknown> {
  return JSON.parse(row.detail ?? '{}') as Record<string, unknown>;
}

describe.skipIf(!TOKEN)('Storm Connect dual entry (real network)', () => {
  it('A. Agent Lite: a real repo.get is audited with its mission attribution', async () => {
    const h = harness();
    const created = await connectGithub(h);
    const ctx = liteCtx(h);
    const result = await executeRead(h, ctx, created.id, 'call-dual-lite-read');
    const output = result.record.output as { ok: boolean; data?: { full_name?: string } };
    if (!output.ok) throw new Error(`lite repo.get failed: ${result.record.error ?? JSON.stringify(output)}`);

    expect(output.data?.full_name?.toLowerCase()).toBe(REPO_LOWER);
    const rows = await h.store.listAudit(OWNER, created.id);
    const executed = rows.find((row) => row.action === 'capability.executed' && row.outcome === 'ok');
    expect(executed, JSON.stringify(rows)).toBeTruthy();
    expect(executed!.actor_id).toBe(AGENT);
    const detail = auditDetail(executed!);
    expect(detail.mission_id).toBe(MISSION);
    expect(detail.task_id).toBe(`${TASK}-lite`);
    expect(detail.team_id).toBe('tm_connector');
    expect(detail.execution_id).toBe('run-dual-lite');
    for (const row of rows) expect(JSON.stringify(row)).not.toContain(TOKEN);
  }, 60_000);

  it('B. NeuroMesh: the Agent Connector specialist reaches GitHub through the same stack', async () => {
    const h = harness();
    const created = await connectGithub(h);

    const brief: MissionBrief = {
      mission_id: MISSION,
      version: 1,
      created_at: '2026-12-12T00:00:00.000Z',
      goal: `Read ${REPO} through the connected GitHub account`,
      expected_outcomes: ['the repository record is returned by the connector'],
      constraints: ['read-only, no writes'],
      non_goals: [],
      assumptions: [],
      open_questions: [],
      success_signals: [],
    };
    const specification: Specification = {
      mission_id: MISSION,
      version: 1,
      created_at: '2026-12-12T00:00:00.000Z',
      requirements: [
        {
          id: 'REQ-conn',
          statement: `The connector returns ${REPO}`,
          priority: 'must',
          goal_ref: 'goal',
          depends_on: [],
          constraints: [],
          source_refs: [],
          acceptance_criteria: [{ id: 'REQ-conn.AC-1', text: 'repo.get returned the repository', verification: 'artifact' }],
        },
      ],
    };
    const missionEngine = {
      prepare: async () => ({
        mission_id: MISSION,
        brief,
        specification,
        warnings: [],
        usage: { prompt_tokens: 0, completion_tokens: 0 },
        generations: {
          brief: { attempts: 1, raw: '' } as never,
          specification: { attempts: 1, raw: '' } as never,
        },
      }),
    } as unknown as MissionEngine;

    const planned: PlannedTask = {
      task_id: TASK,
      agent_id: AGENT,
      objective: `read ${REPO} through the github connection`,
      expected_output: 'the repository full_name and the refusal of a restricted capability',
      depends_on: [],
      acceptance_criteria: ['repo.get returned the repository'],
      required_tools: ['connect_execute'],
      requirement_ids: ['REQ-conn'],
      acceptance_criterion_refs: ['REQ-conn.AC-1'],
    } as PlannedTask;
    const plan: ExecutionPlan = {
      objective: brief.goal,
      mode: 'single_agent',
      direct_response: null,
      tasks: [planned],
      synthesis_agent: 'project_manager',
    };

    const contexts: Record<string, unknown>[] = [];
    const seen: { full_name?: string; blocked?: string; revoked?: string } = {};
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id !== AGENT) {
          // Reviewer + synthesis turns stay scripted: this test proves the
          // connector leg, not the model's prose.
          const verdict = opts.profile.id === 'qa_engineer' ? { verdict: 'approved', reasons: ['repo.get returned the repository'], corrections: [] } : null;
          return {
            content: verdict ? JSON.stringify(verdict) : `connector task ${TASK} completed`,
            usage: { prompt_tokens: 5, completion_tokens: 5 },
            model_id: 'scripted-reviewer',
            platform: 'test',
            tool_events: [],
          };
        }
        const context = (opts.connect_context ?? {}) as Record<string, unknown>;
        contexts.push(context);
        const ctx: ToolExecutionContext = {
          runId: String(context.execution_id ?? ''),
          agentId: AGENT,
          allowSensitive: true,
          policy: 'autonomous',
          connect: h.connect,
          connectContext: context as ToolExecutionContext['connectContext'],
        };

        const read = await executeRead(h, ctx, created.id, 'call-dual-mesh-read');
        const readOut = read.record.output as { ok: boolean; data?: { full_name?: string }; error?: { message?: string } };
        if (!readOut.ok) throw new Error(`mesh repo.get failed: ${read.record.error ?? JSON.stringify(readOut)}`);
        seen.full_name = readOut.data?.full_name;

        const merge = await executeMerge(h, ctx, created.id, 'call-dual-mesh-merge');
        const mergeOut = merge.record.output as { ok: boolean; error?: { code: string } };
        seen.blocked = mergeOut.ok ? 'allowed' : mergeOut.error?.code;

        await h.store.updateStatus(OWNER, created.id, 'disabled', { last_error: 'revoked by dual-entry live test' });
        const revoked = await executeRead(h, ctx, created.id, 'call-dual-mesh-revoked');
        const revokedOut = revoked.record.output as { ok: boolean; error?: { code: string } };
        seen.revoked = revokedOut.ok ? 'allowed' : revokedOut.error?.code;

        return {
          content: `${REPO} returned by repo.get; pull.merge refused (${seen.blocked}); post-revocation read refused (${seen.revoked}).`,
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'scripted-connector-specialist',
          platform: 'test',
          tool_events: [
            { type: 'tool_call', data: { tool: 'connect_execute', arguments: { capability: 'repo.get' } } },
            { type: 'tool_result', data: { tool: 'connect_execute', ok: true } },
          ] as never,
        };
      },
    };

    const registry = new AgentRegistry();
    const prompts = new PromptRegistry();
    for (const profile of defaultProfiles()) {
      registry.register(profile);
      prompts.register(profile);
    }

    const orch = new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: brief.goal,
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 5, completion_tokens: 5 },
          model_id: 'planner-test',
          platform: 'test',
        }),
      } as never,
      missionEngine,
    });
    const run = await orch.run();

    // The specialist turn is executed, the mission completes, the reviewer approved.
    expect(run.status).toBe('completed');
    expect(run.task_results[0]?.status).toBe('completed');
    expect(run.review?.verdict).toBe('approved');
    expect(run.mission?.mission_id).toBe(MISSION);

    // The orchestrator's own context — not a test-supplied label — carried the ids.
    expect(contexts.length).toBeGreaterThan(0);
    expect(contexts[0]!.team_id).toBe('tm_connector');
    expect(contexts[0]!.task_id).toBe(TASK);
    expect(contexts[0]!.mission_id).toBe(MISSION);
    expect(contexts[0]!.execution_id).toBe(run.run_id);

    // Real GitHub data through the shared stack.
    expect(seen.full_name?.toLowerCase()).toBe(REPO_LOWER);
    expect(seen.blocked).toBe('POLICY_DESTRUCTIVE_CAPABILITY');
    expect(seen.revoked).toBe('connection_not_ready');

    const rows = await h.store.listAudit(OWNER, created.id);
    const executed = rows.find((row) => row.action === 'capability.executed' && row.outcome === 'ok' && row.capability === 'repo.get');
    expect(executed, JSON.stringify(rows)).toBeTruthy();
    expect(executed!.actor_id).toBe(AGENT);
    const detail = auditDetail(executed!);
    expect(detail.mission_id).toBe(MISSION);
    expect(detail.team_id).toBe('tm_connector');
    expect(detail.task_id).toBe(TASK);
    expect(detail.execution_id).toBe(run.run_id);
    expect(rows.some((row) => row.error_code === 'connection_not_ready')).toBe(true);

    // No credential in the audit log or in the run's own record.
    for (const row of rows) expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(JSON.stringify(run.task_results)).not.toContain(TOKEN);
    expect(JSON.stringify(run.events)).not.toContain(TOKEN);
  }, 60_000);
});
