/**
 * Phase 2 — Connector Engineer specialist: identity, system prompt, role,
 * operating rules, tool strategy, Supervisor/Team integration and a real
 * engine call through the actual orchestrator + tool registry path.
 *
 * The integration test runs the real TeamOrchestrator with the real
 * ToolLoopSpecialistCaller and the real `terminal_exec` registry handler; only
 * the provider HTTP response and the bridge module runner are controlled by the
 * test, exactly as the production Worker injects them (setModuleRunner).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry, renderDefaultPrompt } from '../src/agent-core/prompt-registry';
import { assemblePrompt, roleSections } from '../src/agent-core/prompt-engine';
import { TeamOrchestrator, ToolLoopSpecialistCaller, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan, PlannedTask } from '../src/agent-core/contracts';
import { listTools, setModuleRunner } from '../src/tools/registry';
import { scrubSecrets } from '../src/connect/vault';
import { sealKey } from '../src/crypto';
import type { OrchestratorEvent } from '../src/tools/protocol';

const runtimeKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
const CONNECTOR_PROMPT_FILE = join(__dirname, '../src/agent-core/personas.ts');
const REVIEW_APPROVED = JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] });

function connectorProfile() {
  const p = defaultProfiles().find((x) => x.id === 'connector_engineer');
  if (!p) throw new Error('connector_engineer is not registered');
  return p;
}

function setup(): { registry: AgentRegistry; prompts: PromptRegistry } {
  const registry = new AgentRegistry();
  const prompts = new PromptRegistry();
  for (const p of defaultProfiles()) {
    registry.register(p);
    prompts.register(p);
  }
  return { registry, prompts };
}

function fakeD1(key: Awaited<ReturnType<typeof sealKey>>): D1Database {
  return {
    prepare(sql: string) {
      const q = sql.toLowerCase();
      return {
        bind() {
          return {
            first: async <T>() => {
              if (q.includes('from models')) return { id: 1, platform: 'groq', model_id: 'test-model', display_name: 'Test' } as unknown as T;
              if (q.includes('from api_keys')) return { id: 1, platform: 'groq', ...key } as unknown as T;
              return null;
            },
            all: async () => ({
              results: q.includes('from models') ? [{ id: 1, platform: 'groq', model_id: 'test-model', display_name: 'Test' }] : [],
            }),
            run: async () => ({ success: true }),
          };
        },
      };
    },
  } as unknown as D1Database;
}

function makeCache() {
  const store = new Map<string, string>();
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
  } as unknown as KVNamespace;
}

function upstream(content: string | null, toolCalls: { id: string; name: string; arguments: string }[] = []) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content, tool_calls: toolCalls.length ? toolCalls.map((t) => ({ id: t.id, function: { name: t.name, arguments: t.arguments } })) : undefined } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/** Fake provider that answers the connector task with one terminal_exec call. */
function connectorFetch(allowToolCall: boolean, systems: string[]): typeof fetch {
  let call = 0;
  return (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content: string }[] };
    const system = body.messages?.find((m) => m.role === 'system')?.content ?? '';
    if (!system.includes('independent quality reviewer')) systems.push(system);
    if (system.includes('independent quality reviewer')) return upstream(REVIEW_APPROVED);
    call += 1;
    if (call === 1 && allowToolCall) {
      return upstream(null, [{ id: 'c1', name: 'terminal_exec', arguments: '{"argv":["echo","pong"]}' }]);
    }
    return upstream('Connection verified: echo pong returned exit code 0.');
  }) as unknown as typeof fetch;
}

function planOf(tasks: ExecutionPlan['tasks']): ExecutionPlan {
  return { objective: 'connect the requested service and prove the connection', mode: 'team_workflow', direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

function connectorTask(overrides: Partial<PlannedTask> = {}): PlannedTask {
  return {
    task_id: 't1',
    agent_id: 'connector_engineer' as never,
    objective: 'Connect the external service with the least-privilege method and verify it with a real call.',
    expected_output: 'a verified connection',
    depends_on: [],
    acceptance_criteria: ['the connection is verified by a real call'],
    required_tools: ['terminal_exec'],
    ...overrides,
  } as PlannedTask;
}

function planner(plan: ExecutionPlan) {
  return {
    complete: async () => ({ content: JSON.stringify(plan), usage: { prompt_tokens: 10, completion_tokens: 5 }, model_id: 'test', platform: 'test' }),
  } as never;
}

describe('connector_engineer identity and persona', () => {
  it('is a registered, enabled Specialist Agent with an independent identity', () => {
    const p = connectorProfile();
    expect(p.id).toBe('connector_engineer');
    expect(p.name).toBe('Coupler');
    expect(p.role).toBe('Universal Connector & Integration Specialist');
    expect(p.enabled).toBe(true);
    expect(p.identity).toMatch(/full lifecycle of connecting external services/i);
    expect(p.identity).toMatch(/not a key-entry form/i);
    expect(p.domain_expertise.join(' ')).toMatch(/service discovery/);
    expect(p.domain_expertise.join(' ')).toMatch(/OAuth 2\.0/);
  });

  it('keeps the system prompt in one place and renders every required section', () => {
    const p = connectorProfile();
    const prompt = renderDefaultPrompt(p);
    for (const heading of [
      '# Identity',
      '# Mission & Responsibilities',
      '# Operating Rules',
      '# Service Discovery Rules',
      '# Authentication Strategy',
      '# Integration Engineering',
      '# Testing & Diagnostics',
      '# Error Recovery',
      '# Execution Lifecycle',
      '# Specialized Roles You Cover',
      '# Tool Strategy',
      '# Decision Rules',
      '# Operating Rules',
    ]) {
      expect(prompt).toContain(heading);
    }
    const sections = roleSections(p);
    expect(sections.slice(0, 12).map((s) => s.key)).toEqual([
      'identity',
      'expertise',
      'mission',
      'responsibilities',
      'operational_rules',
      'decision_rules',
      'tool_policy',
      'collaboration',
      'communication',
      'output_contract',
      'quality',
      'limitations',
    ]);
    expect(sections.length).toBe(20);

    const assembled = assemblePrompt({ profile: p, task: null, plan: null, sharedContext: null, authorizedTools: p.allowed_tools, customPrompt: null }).system;
    expect(assembled).toContain('Choose by what the service officially supports');
    expect(assembled).toContain('CONNECTION_REQUIRED');
  });

  it('does not duplicate the system prompt into another source file', () => {
    const copies: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') && !full.includes('node_modules')) {
          if (readFileSync(full, 'utf8').includes('Universal Connector & Integration Specialist')) copies.push(full);
        }
      }
    };
    walk(join(__dirname, '../src'));
    expect(copies).toEqual([CONNECTOR_PROMPT_FILE]);
  });

  it('defines role, responsibilities, decision logic and the operating rules', () => {
    const p = connectorProfile();
    const rules = p.work_principles.join(' | ');
    expect(p.primary_responsibilities.length).toBeGreaterThanOrEqual(8);
    expect(rules).toMatch(/never duplicate a connection/i);
    expect(rules).toMatch(/untrusted data/i);
    expect(rules).toMatch(/Vault/i);
    expect(rules).toMatch(/real call/i);
    expect(p.decision_making).toMatch(/Check for an existing usable connection first/);
    expect(p.decision_making).toMatch(/Report only what the test proved/);
    expect(p.problem_solving).toMatch(/No unbounded retries/);
    const headings = (p.role_playbook ?? []).map((s) => s.heading);
    expect(headings).toContain('Specialized Roles You Cover');
    expect((p.role_playbook ?? []).find((s) => s.heading === 'Specialized Roles You Cover')!.bullets.join(' ')).toMatch(/OAuth Integration Specialist/);
  });

  it('declares the structured communication contract without credentials', () => {
    const p = connectorProfile();
    for (const field of ['Service Name', 'Connection ID', 'Operation', 'Execution Status', 'Authentication Status', 'Verification Status', 'Capabilities', 'Error Category', 'Retryability', 'Next Recommended Action']) {
      expect(p.output_schema).toContain(field);
    }
    expect(p.output_schema).toMatch(/no credential values/i);
    expect(p.communication_style).toMatch(/Never paste tokens/i);
  });
});

describe('connector_engineer tool strategy', () => {
  it('grants only real registry tools plus the four existing engines', () => {
    const p = connectorProfile();
    const real = new Set(listTools().map((t) => t.id));
    for (const tool of p.allowed_tools) expect(real.has(tool), `unknown tool ${tool}`).toBe(true);
    for (const engine of ['terminal_exec', 'runtime_exec', 'test_run', 'browser_navigate', 'browser_screenshot', 'api_tuning']) {
      expect(p.allowed_tools).toContain(engine);
    }
    expect(p.allowed_tools).toContain('connect_discover');
    expect(p.allowed_tools).toContain('connect_request');
    expect(p.allowed_tools).toContain('connect_execute');
    expect(p.allowed_tools).not.toContain('llm');
  });

  it('is selected by capability, not by name matching', () => {
    const { registry } = setup();
    expect(registry.best({ text: 'connect the GitHub service with an API token and verify the connection works' }).id).toBe('connector_engineer');
    expect(registry.select({ text: 'set up an OAuth connection to the external service and test the API endpoint', required_tools: ['connect_execute'] })[0]!.id).toBe('connector_engineer');
    expect(registry.best({ text: 'design a safe reversible database migration and test it' }).id).toBe('database_engineer');
  });
});

describe('connector_engineer team execution and real engine call', () => {
  it('runs through the Supervisor and Team Orchestrator and really invokes a real engine', async () => {
    const { registry, prompts } = setup();
    const db = fakeD1(await sealKey('fake-provider-token', runtimeKey));
    const engineCalls: { engine: string; op: string; args: Record<string, unknown> }[] = [];
    setModuleRunner(async (engine, op, args) => {
      engineCalls.push({ engine, op, args: args as Record<string, unknown> });
      return { exit_code: 0, stdout: 'pong', stderr: '' };
    });
    const systems: string[] = [];
    const caller = new ToolLoopSpecialistCaller({ db, env: { ENCRYPTION_KEY: runtimeKey }, fetchImpl: connectorFetch(true, systems), allowSensitive: true });

    const run = await new TeamOrchestrator(registry, prompts, {
      db,
      env: { ENCRYPTION_KEY: runtimeKey },
      request: 'connect the service and verify it',
      requestedModel: null,
      allowSensitive: true,
      specialistCaller: caller,
      plannerModel: planner(planOf([connectorTask()])),
      cache: makeCache(),
      supervisor: { agents: registry },
    } as never).run();

    expect(run.status).toBe('completed');
    expect(run.task_results.find((r) => r.task_id === 't1')?.agent_id).toBe('connector_engineer');
    expect(engineCalls).toEqual([{ engine: 'terminal', op: 'terminal_exec', args: { argv: ['echo', 'pong'] } }]);
    const assigned = run.events.find((e) => e.type === 'task_assigned' && e.task_id === 't1');
    expect((assigned?.data as { agent_id?: string } | undefined)?.agent_id).toBe('connector_engineer');
    const started = run.events.find((e) => e.type === 'task_started' && e.task_id === 't1');
    expect(started).toBeDefined();
    expect((started?.data as { agent_id?: string } | undefined)?.agent_id).toBe('connector_engineer');
    // The supervisor must have observed the assignment itself (assigned_agent is
    // only written by the task_assigned branch of MissionSupervisor.observe) —
    // agent_completed / mission_state alone also pass without that wiring.
    const supervised = run.mission_state?.progress.tasks.find((t) => t.task_id === 't1');
    expect(supervised?.assigned_agent).toBe('connector_engineer');
    expect(supervised?.status).toBe('completed');
    expect(run.events.some((e) => e.type === 'agent_completed' && e.task_id === 't1')).toBe(true);
    expect(run.events.some((e) => e.type === 'tool_call' && (e.data as { tool_id?: string }).tool_id === 'terminal_exec')).toBe(true);
    expect(systems.some((s) => s.includes('Connector Engineer'))).toBe(true);
    expect(run.mission_state?.status).toBe('completed');
  });
});

function requestEvent(id: string): OrchestratorEvent {
  return {
    seq: 1,
    run_id: 'run-test',
    at: new Date(0).toISOString(),
    agent_id: 'connector_engineer',
    model_id: 'm',
    platform: 'p',
    type: 'tool_result',
    data: {
      call_id: `c-${id}`,
      tool_id: 'connect_request',
      status: 'ok',
      output: {
        connection_required: true,
        request: { id, connector_id: 'github', connector_label: 'GitHub', agent_id: 'connector_engineer', reason: 'needs a repository token', permissions: ['read'], status: 'pending' },
      },
    },
  } as OrchestratorEvent;
}

describe('connector_engineer connection request, resume and approval', () => {
  it('parks on a real Connection Request and resumes the same run id after connecting', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([connectorTask({ required_tools: [] })]);
    let connected = false;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'connector_engineer' && !connected) {
          return { content: 'GitHub needs a connection first.', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [requestEvent('crq_github')] };
        }
        return {
          content: opts.profile.id === 'qa_engineer' ? REVIEW_APPROVED : 'GitHub connection verified.',
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };
    const base = { db: {} as never, env: {} as never, request: 'connect GitHub', requestedModel: null, specialistCaller: caller, plannerModel: planner(plan), cache: makeCache() } as never;

    const first = await new TeamOrchestrator(registry, prompts, base).run();
    expect(first.status).toBe('blocked');
    expect(first.connection_required?.requests.map((r) => r.id)).toEqual(['crq_github']);
    expect(first.connection_required?.resume_run_id).toBe(first.run_id);
    expect(first.task_results[0]!.status).toBe('blocked');

    connected = true;
    const resumed = await new TeamOrchestrator(registry, prompts, { ...(base as object), resumeRunId: first.run_id } as never).run();
    expect(resumed.run_id).toBe(first.run_id);
    expect(resumed.status).toBe('completed');
    expect(resumed.task_results[0]!.agent_id).toBe('connector_engineer');
  });

  it('cannot run an approval-gated engine without the explicit run grant', async () => {
    const { registry, prompts } = setup();
    const db = fakeD1(await sealKey('fake-provider-token', runtimeKey));
    const engineCalls: string[] = [];
    setModuleRunner(async (engine) => {
      engineCalls.push(engine);
      return { exit_code: 0, stdout: '', stderr: '' };
    });
    const caller = new ToolLoopSpecialistCaller({ db, env: { ENCRYPTION_KEY: runtimeKey }, fetchImpl: connectorFetch(true, []), allowSensitive: false });

    const run = await new TeamOrchestrator(registry, prompts, {
      db,
      env: { ENCRYPTION_KEY: runtimeKey },
      request: 'connect the service',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner(planOf([connectorTask()])),
      cache: makeCache(),
    } as never).run();

    expect(engineCalls).toEqual([]);
    expect(run.status).toBe('blocked');
    expect(run.approval_required?.tools).toEqual(['terminal_exec']);
  });
});

describe('connector_engineer secret redaction', () => {
  it('scrubs credential values from connector output', () => {
    const knownToken = ['gh', 'p_', 'live', 'Value', '123'].join('');
    const shapeToken = ['sk', '-', 'abcdef', '0123456789', 'abcdef'].join('');
    const scrubbed = scrubSecrets({ access_token: knownToken, nested: { password: 'hunter2' }, message: `Bearer ${shapeToken}` }, [knownToken]);
    const text = JSON.stringify(scrubbed);
    expect(text).not.toContain(knownToken);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain(shapeToken);
    expect(text).toContain('[redacted]');
  });
});
