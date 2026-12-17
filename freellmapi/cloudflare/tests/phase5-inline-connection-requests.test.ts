/**
 * Phase 5 — inline connector requests in the chat.
 *
 * An agent that needs a connector mid-mission asks once; the bridge tool
 * returns `connection_required`, the task is parked (never retried, never
 * failed), and the run reports `connection_required` with the request refs and
 * a resume id. The plan and the finished results are snapshotted under
 * `crq:<run_id>` so connecting the service resumes the SAME run.
 */
import { describe, expect, it } from 'vitest';

import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import {
  TeamOrchestrator,
  connectionRequestsFromToolEvents,
  type SpecialistCaller,
} from '../src/agent-core/team-orchestrator';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import type { OrchestratorEvent } from '../src/tools/protocol';

const REVIEW_APPROVED = JSON.stringify({ verdict: 'approved', reasons: ['ok'], corrections: [] });

function requestEvent(id: string, connector = 'slack'): OrchestratorEvent {
  return {
    seq: 1,
    run_id: 'run-test',
    at: new Date(0).toISOString(),
    agent_id: 'backend_engineer',
    model_id: 'm',
    platform: 'p',
    type: 'tool_result',
    data: {
      call_id: `c-${id}`,
      tool_id: 'connect_request',
      status: 'ok',
      output: {
        connection_required: true,
        request: {
          id,
          connector_id: connector,
          connector_label: connector === 'slack' ? 'Slack' : connector,
          agent_id: 'backend_engineer',
          reason: 'reads the incident channel',
          permissions: ['read'],
          status: 'pending',
        },
      },
    },
  } as OrchestratorEvent;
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

function planOf(tasks: ExecutionPlan['tasks']): ExecutionPlan {
  return { objective: 'objective', mode: 'team_workflow', direct_response: null, tasks, synthesis_agent: 'project_manager' };
}

function task(id: string) {
  return {
    task_id: id,
    agent_id: 'backend_engineer' as const,
    objective: `do ${id}`,
    expected_output: 'a deliverable',
    depends_on: [] as string[],
    acceptance_criteria: [`${id} done`],
  };
}

describe('connectionRequestsFromToolEvents', () => {
  it('keeps only real requests and dedupes by id', () => {
    const events: OrchestratorEvent[] = [
      requestEvent('crq_1'),
      requestEvent('crq_1'),
      {
        seq: 2,
        run_id: 'run-test',
        at: new Date(0).toISOString(),
        agent_id: 'backend_engineer',
        model_id: 'm',
        platform: 'p',
        type: 'tool_result',
        data: { tool_id: 'connect_request', output: { already_connected: true } },
      },
      {
        seq: 3,
        run_id: 'run-test',
        at: new Date(0).toISOString(),
        agent_id: 'backend_engineer',
        model_id: 'm',
        platform: 'p',
        type: 'tool_call',
        data: { tool_id: 'connect_request' },
      },
    ];
    const refs = connectionRequestsFromToolEvents(events);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toEqual({
      id: 'crq_1',
      connector_id: 'slack',
      connector_label: 'Slack',
      agent_id: 'backend_engineer',
      reason: 'reads the incident channel',
      permissions: ['read'],
    });
  });
});

describe('a connector block parks the run and resumes under the same id', () => {
  it('reports connection_required, snapshots crq:<run> and replays on resume', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1')]);
    const store = new Map<string, string>();
    const cache = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    };

    let connected = false;
    let modelCalls = 0;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'backend_engineer') {
          modelCalls += 1;
          if (!connected) {
            return {
              content: 'I need Slack first.',
              usage: { prompt_tokens: 1, completion_tokens: 1 },
              model_id: 'm',
              platform: 'p',
              tool_events: [requestEvent('crq_1')],
            };
          }
        }
        return {
          content: opts.profile.id === 'qa_engineer' ? REVIEW_APPROVED : 'deliverable',
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: [],
        };
      },
    };

    const first = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          model_id: 'test',
          platform: 'test',
        }),
      } as never,
      cache: cache as never,
    }).run();

    expect(first.status).toBe('blocked');
    expect(first.connection_required?.requests.map((r) => r.id)).toEqual(['crq_1']);
    expect(first.connection_required?.resume_run_id).toBe(first.run_id);
    expect(first.connection_required?.run_id).toBe(first.run_id);
    expect(first.connection_required?.status).toBe('pending');
    expect(first.task_results[0]!.status).toBe('blocked');
    expect(first.task_results[0]!.execution_status).toBe('not_executed_connection_required');
    const connectionEvent = first.events.find((e) => e.type === 'connection_required');
    expect(connectionEvent).toBeTruthy();
    expect(connectionEvent!.run_id).toBe(first.run_id);
    expect((connectionEvent!.data as Record<string, unknown>).status).toBe('pending');
    expect((connectionEvent!.data as Record<string, unknown>).resume_run_id).toBe(first.run_id);
    // Parked, not retried: exactly one specialist turn consumed.
    expect(modelCalls).toBe(1);

    const snapshot = store.get(`crq:${first.run_id}`);
    expect(snapshot).toBeTruthy();
    const saved = JSON.parse(snapshot!);
    expect(saved.plan.tasks[0].task_id).toBe('t1');

    // The user connects; the same run id resumes and finishes the task.
    connected = true;
    const resumed = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          model_id: 'test',
          platform: 'test',
        }),
      } as never,
      cache: cache as never,
      resumeRunId: first.run_id,
    }).run();

    expect(resumed.run_id).toBe(first.run_id);
    expect(resumed.status).toBe('completed');
    expect(resumed.task_results.find((r) => r.task_id === 't1')!.status).toBe('completed');
  });

  it('does not borrow an approval snapshot for a connector resume', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1')]);
    const store = new Map<string, string>();
    const cache = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    };
    // An approval snapshot for a *different* run id must not satisfy this one.
    store.set('apr:other-run', JSON.stringify({ request: 'x', plan, results: [], tool_calls_used: 0, started_at: Date.now() }));

    const caller: SpecialistCaller = {
      call: async (opts) => ({
        content: opts.profile.id === 'qa_engineer' ? REVIEW_APPROVED : 'deliverable',
        usage: { prompt_tokens: 1, completion_tokens: 1 },
        model_id: 'm',
        platform: 'p',
        tool_events: [],
      }),
    };
    const run = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          model_id: 'test',
          platform: 'test',
        }),
      } as never,
      cache: cache as never,
      resumeRunId: 'missing-run',
    }).run();

    // Unknown run id: an honest failed resume, never a silent fresh plan.
    expect(run.status).toBe('failed');
  });
});

describe('a connector request made in a correction cycle still parks the run', () => {
  it('parks on the request instead of completing the corrected task', async () => {
    const { registry, prompts } = setup();
    const plan = planOf([task('t1')]);
    const store = new Map<string, string>();
    const cache = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    };
    let specialistCalls = 0;
    const firstContext: Array<Record<string, unknown> | undefined> = [];
    const correctionContext: Array<Record<string, unknown> | undefined> = [];
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'qa_engineer') {
          const firstPass = specialistCalls < 2;
          return {
            content: firstPass
              ? JSON.stringify({ verdict: 'needs_correction', reasons: ['no connection request'], corrections: [{ task_id: 't1', feedback: 'ask for Slack' }] })
              : REVIEW_APPROVED,
            usage: { prompt_tokens: 1, completion_tokens: 1 },
            model_id: 'm',
            platform: 'p',
            tool_events: [],
          };
        }
        specialistCalls += 1;
        if (specialistCalls === 1) firstContext.push(opts.connect_context as Record<string, unknown> | undefined);
        if (specialistCalls === 2) correctionContext.push(opts.connect_context as Record<string, unknown> | undefined);
        return {
          content: specialistCalls === 1 ? 'deliverable v1' : 'I need Slack.',
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model_id: 'm',
          platform: 'p',
          tool_events: specialistCalls === 1 ? [] : [requestEvent('crq_2')],
        };
      },
    };
    const run = await new TeamOrchestrator(registry, prompts, {
      db: {} as never,
      env: {} as never,
      request: 'do the thing',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: {
        complete: async () => ({
          content: JSON.stringify(plan),
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          model_id: 'test',
          platform: 'test',
        }),
      } as never,
      cache: cache as never,
    }).run();

    expect(run.status).toBe('blocked');
    expect(run.connection_required?.requests.map((r) => r.id)).toEqual(['crq_2']);
    expect(run.connection_required?.resume_run_id).toBe(run.run_id);
    const parked = run.task_results.find((r) => r.task_id === 't1')!;
    expect(parked.status).toBe('blocked');
    expect(parked.execution_status).toBe('not_executed_connection_required');
    expect(run.events.some((e) => e.type === 'connection_required')).toBe(true);
    expect(store.get(`crq:${run.run_id}`)).toBeTruthy();
    // The correction-cycle call must carry the run identity, otherwise the
    // stored request row is orphaned and the card cannot reattach after reload.
    expect(correctionContext).toHaveLength(1);
    expect(correctionContext[0]).toMatchObject({ task_id: 't1', run_id: run.run_id });
    // Both attempts carry the specialist's canonical team, so the connect audit
    // and evidence attribute mission → team → agent for the whole correction
    // cycle, not only for the first pass.
    expect(firstContext[0]).toMatchObject({ task_id: 't1', team_id: 'tm_backend' });
    expect(correctionContext[0]).toMatchObject({ team_id: 'tm_backend' });
  });
});
