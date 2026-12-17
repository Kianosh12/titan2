/**
 * Run budget, retry classification, file ownership and approval — the four
 * behaviours that decided the failing multi-turn mission.
 *
 * The budget half proves the inverse of the old contract: no elapsed time and
 * no plan `timeout_ms` stops a task, and a retry is governed by its count.
 * The filesystem and approval half runs the real tool handlers against a real
 * temporary workspace (no mocks, no simulated writes).
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultProfiles } from '../src/agent-core/personas';
import { AgentRegistry } from '../src/agent-core/agent-registry';
import { PromptRegistry } from '../src/agent-core/prompt-registry';
import {
  TeamOrchestrator,
  SpecialistCallError,
  type SpecialistCaller,
  classifySpecialistFailure,
  isRetryableFailure,
} from '../src/agent-core/team-orchestrator';
import { TOOL_REGISTRY, type ToolExecutionContext } from '../src/tools/registry';
import { executeToolCall } from '../src/tools/runtime';
import {
  createNodeWorkspace,
  getWorkspaceAudit,
  resetFileOwners,
  type WorkspaceRuntime,
} from '../src/tools/workspace';

describe('run budget — no clock gates execution', () => {
  const setup = () => {
    const registry = new AgentRegistry();
    const prompts = new PromptRegistry();
    for (const p of defaultProfiles()) {
      registry.register(p);
      prompts.register(p);
    }
    return { registry, prompts };
  };

  const plan = {
    objective: 'build the page',
    mode: 'team_workflow' as const,
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [{
      task_id: 't1',
      agent_id: 'frontend_engineer',
      objective: 'write the page',
      expected_output: 'files',
      depends_on: [],
      acceptance_criteria: ['index.html exists'],
      required_tools: [],
      policy: { timeout_ms: 50, max_retries: 1 },
    }],
  };

  it('completes a task that runs far past max_duration_ms and timeout_ms', async () => {
    let clock = 5_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const caller: SpecialistCaller = {
        call: async () => {
          clock += 900_000;
          return { content: 'wrote it', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        },
      };
      const { registry, prompts } = setup();
      const result = await new TeamOrchestrator(registry, prompts, {
        db: {} as never,
        env: {} as never,
        request: 'build the page',
        requestedModel: null,
        specialistCaller: caller,
        plannerModel: {
          complete: async () => ({ content: JSON.stringify(plan), usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 't', platform: 't' }),
        } as never,
        budget: { max_duration_ms: 1_000 },
      }).run();

      expect(result.task_results[0]!.status).toBe('completed');
      expect(result.task_results[0]!.attempts).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe('retry classification', () => {
  it('retries only recoverable failures', () => {
    expect(isRetryableFailure('provider_error')).toBe(true);
    expect(isRetryableFailure('empty_response')).toBe(true);
    expect(isRetryableFailure('malformed_output')).toBe(true);
    // A request that timed out is recoverable: its duration is not evidence
    // that the task cannot finish.
    expect(isRetryableFailure('task_timeout')).toBe(true);
    expect(isRetryableFailure(null)).toBe(false);
    expect(isRetryableFailure('cost_budget_exceeded')).toBe(false);
    expect(isRetryableFailure('permission_denied')).toBe(false);
    expect(isRetryableFailure('validation_error')).toBe(false);
  });

  it('classifies permanent refusals before generic provider patterns', () => {
    expect(classifySpecialistFailure(new Error('permission denied: tool not approved'))).toBe('permission_denied');
    expect(classifySpecialistFailure(new Error('refusing to overwrite it implicitly'))).toBe('permission_denied');
    expect(classifySpecialistFailure(new Error('invalid argument: path is required'))).toBe('validation_error');
    expect(classifySpecialistFailure(new Error('attempt deadline passed before the bridge could dispatch this turn'))).toBe('task_timeout');
    expect(classifySpecialistFailure(new Error('provider returned http 502'))).toBe('provider_error');
  });

  it('treats network and provider timeouts as retryable, never terminal', () => {
    expect(classifySpecialistFailure(new Error('read timeout while calling the provider'))).toBe('task_timeout');
    expect(isRetryableFailure('task_timeout')).toBe(true);
    expect(isRetryableFailure('provider_error')).toBe(true);
  });
});

describe('workspace file ownership and approval', () => {
  let root: string;
  let ws: WorkspaceRuntime;

  const ctx = (over: Partial<ToolExecutionContext> = {}): ToolExecutionContext => ({
    runId: 'run-a',
    agentId: 'frontend_engineer',
    allowSensitive: true,
    workspace: ws,
    ...over,
  });

  const call = (id: string, args: Record<string, unknown>, context = ctx()) => {
    const tool = TOOL_REGISTRY[id];
    if (!tool) throw new Error(`registry has no tool '${id}'`);
    return tool.handler(args, context);
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'freellmapi-budget-'));
    ws = (await createNodeWorkspace(root))!;
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetFileOwners();
  });

  it('lets the same run revise a file it created', async () => {
    const first = (await call('write_file', { path: 'site/index.html', content: '<h1>one</h1>' }).catch((e) => e)) as Error;
    // Parent directory does not exist yet: the real error must say so.
    expect(first).toBeInstanceOf(Error);
    await call('create_directory', { path: 'site' });
    await call('write_file', { path: 'site/index.html', content: '<h1>one</h1>' });
    const second = (await call('write_file', { path: 'site/index.html', content: '<h1>two</h1>' })) as { overwritten: boolean; owned_by_run: boolean };
    expect(second.overwritten).toBe(true);
    expect(second.owned_by_run).toBe(true);
    expect(await readFile(join(root, 'site/index.html'), 'utf8')).toBe('<h1>two</h1>');
  });

  it('refuses to overwrite a file another run created', async () => {
    await call('write_file', { path: 'shared.txt', content: 'from run a' }, ctx({ runId: 'run-a' }));
    await expect(
      call('write_file', { path: 'shared.txt', content: 'from run b' }, ctx({ runId: 'run-b' })),
    ).rejects.toThrow(/refusing to overwrite/i);
    expect(await readFile(join(root, 'shared.txt'), 'utf8')).toBe('from run a');
  });

  it('refuses to overwrite a file that existed before any run', async () => {
    await writeFile(join(root, 'legacy.txt'), 'pre-existing');
    await expect(call('write_file', { path: 'legacy.txt', content: 'replaced' })).rejects.toThrow(/refusing to overwrite/i);
    expect(await readFile(join(root, 'legacy.txt'), 'utf8')).toBe('pre-existing');
  });

  it('an external edit revokes the implicit rewrite right', async () => {
    await call('write_file', { path: 'owned.txt', content: 'ours' });
    await writeFile(join(root, 'owned.txt'), 'edited outside the run');
    await expect(call('write_file', { path: 'owned.txt', content: 'ours again' })).rejects.toThrow(/refusing to overwrite/i);
  });

  it('records an approval_granted audit entry for an owned rewrite', async () => {
    await call('write_file', { path: 'audited.txt', content: 'v1' });
    await call('write_file', { path: 'audited.txt', content: 'v2' });
    const grants = getWorkspaceAudit().filter((e) => e.event === 'approval_granted' && e.path === 'audited.txt');
    expect(grants).toHaveLength(1);
    expect(grants[0]!.run_id).toBe('run-a');
  });

  it('blocks a sensitive tool with no explicit approval', async () => {
    await writeFile(join(root, 'keep.txt'), 'keep');
    const { record } = await executeToolCall(
      { call_id: 'c1', tool_id: 'delete_file', agent_id: 'frontend_engineer', arguments: { path: 'keep.txt', confirm: true } },
      ctx({ allowSensitive: false }),
    );
    expect(record.status).toBe('permission_denied');
    expect(await readFile(join(root, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('blocks a sensitive tool that is not in the run allowlist', async () => {
    await writeFile(join(root, 'y.txt'), 'yes');
    const denied = await executeToolCall(
      { call_id: 'c2', tool_id: 'delete_file', agent_id: 'frontend_engineer', arguments: { path: 'y.txt', confirm: true } },
      ctx({ approvedTools: ['terminal_exec'] }),
    );
    expect(denied.record.status).toBe('permission_denied');
    const allowed = await executeToolCall(
      { call_id: 'c3', tool_id: 'delete_file', agent_id: 'frontend_engineer', arguments: { path: 'y.txt', confirm: true } },
      ctx({ approvedTools: ['delete_file'] }),
    );
    expect(allowed.record.status).toBe('ok');
    await expect(readFile(join(root, 'y.txt'), 'utf8')).rejects.toThrow();
  });
});

/**
 * Orchestrator-level proof: no deadline reaches the specialist and a
 * timeout-shaped failure is retried within the task's retry count.
 */
describe('orchestrator attempt slices', () => {
  const setup = () => {
    const registry = new AgentRegistry();
    const prompts = new PromptRegistry();
    for (const p of defaultProfiles()) {
      registry.register(p);
      prompts.register(p);
    }
    return { registry, prompts };
  };

  const plan = {
    objective: 'build the page',
    mode: 'team_workflow' as const,
    direct_response: null,
    synthesis_agent: 'project_manager',
    tasks: [{
      task_id: 't1',
      agent_id: 'frontend_engineer',
      objective: 'write the page',
      expected_output: 'files',
      depends_on: [],
      acceptance_criteria: ['index.html exists'],
      required_tools: [],
      policy: { timeout_ms: 300_000, max_retries: 1 },
    }],
  };

  const planner = {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 10, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  };

  const run = async (caller: SpecialistCaller, maxDuration: number) =>
    new TeamOrchestrator(setup().registry, setup().prompts, {
      db: {} as never,
      env: {} as never,
      request: 'build the page',
      requestedModel: null,
      specialistCaller: caller,
      plannerModel: planner as never,
      budget: { max_duration_ms: maxDuration, max_retries_per_task: 1 },
      retryBackoffMs: [0],
    }).run();

  it('hands the specialist no attempt window and no deadline', async () => {
    const windows: { timeoutMs: number; deadlineAt: number }[] = [];
    let n = 0;
    const caller: SpecialistCaller = {
      call: async (opts) => {
        n += 1;
        windows.push({ timeoutMs: (opts as unknown as { timeoutMs?: number }).timeoutMs ?? -1, deadlineAt: (opts as unknown as { deadlineAt?: number }).deadlineAt ?? -1 });
        if (n === 1) throw new Error('provider returned http 502');
        return { content: 'wrote it', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
      },
    };
    const result = await run(caller, 240_000);
    expect(result.task_results[0]!.status).toBe('completed');
    expect(windows.length).toBeGreaterThanOrEqual(2);
    // No call in the run is handed a slice of a clock.
    for (const w of windows) {
      expect(w.timeoutMs).toBe(-1);
      expect(w.deadlineAt).toBe(-1);
    }
  });

  it('retries a timeout-shaped failure instead of failing the task on it', async () => {
    const caller: SpecialistCaller = {
      call: async (opts) => {
        if (opts.profile.id === 'project_manager') {
          return { content: 'synthesis', usage: { prompt_tokens: 1, completion_tokens: 1 }, model_id: 'm', platform: 'p', tool_events: [] };
        }
        throw new SpecialistCallError('task_timeout', 'provider request timed out before the bridge could answer');
      },
    };
    const result = await run(caller, 240_000);
    expect(result.task_results[0]!.agent_id).toBe('frontend_engineer');
    expect(result.task_results[0]!.attempts).toBeGreaterThan(1);
    expect(result.events.some((e) => e.type === 'retry_skipped' && /task_timeout/.test(String((e.data as { reason?: string }).reason)))).toBe(false);
    expect(result.task_results[0]!.status).toBe('failed');
  });
});
