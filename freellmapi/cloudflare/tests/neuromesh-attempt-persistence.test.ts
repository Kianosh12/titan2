/**
 * Stage 3 persistence follow-up — attempt identity across graph revisions.
 *
 * One `mission_attempts` row per real execution attempt, keyed by
 * `(mission_id, plan_version, task_id, attempt_no)`. A revision re-queues the
 * task inside the same plan version, so the attempt number must keep counting
 * instead of restarting at 1: otherwise the retried attempt collides with the
 * failed one and is discarded.
 *
 * Everything here is production code (real orchestrator, adaptive controller,
 * MissionStore) on an isolated in-memory D1; only the specialist turns are
 * scripted, because the identity question is about persistence, not models.
 */
import { describe, expect, it } from 'vitest';

import { TeamOrchestrator, type SpecialistCaller } from '../src/agent-core/team-orchestrator';
import { MissionStore, MissionAttemptConflictError } from '../src/agent-core/mission-store';
import type { ExecutionPlan } from '../src/agent-core/contracts';
import { freshDb, planFor as sharedPlanFor, registries } from './helpers/adaptive-fixtures';

function planFor(tasks: { task_id: string; agent_id: ExecutionPlan['tasks'][number]['agent_id'] }[]): ExecutionPlan {
  return sharedPlanFor(tasks, { objective: 'exercise attempt persistence across a graph revision' });
}

function planner(plan: ExecutionPlan) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  } as never;
}

/** Fails the first `n` specialist task turns, then succeeds. */
function flakyCaller(n = 3): SpecialistCaller {
  let calls = 0;
  return {
    call: async (opts) => {
      const isTaskTurn = opts.tools.length > 0;
      if (isTaskTurn) calls += 1;
      const failed = isTaskTurn && calls <= n;
      const content =
        opts.tools.length === 0
          ? JSON.stringify({ verdict: 'approved', reasons: ['deliverable matches the criteria'], corrections: [] })
          : `task done by ${opts.profile.id} (turn ${calls})`;
      return {
        content: failed ? '' : content,
        usage: { prompt_tokens: 5, completion_tokens: 5 },
        model_id: 'test-model',
        platform: 'test',
        tool_events:
          isTaskTurn && !failed
            ? ([
                { type: 'tool_call', data: { call_id: 'c1', tool: 'now', arguments: {} } },
                { type: 'tool_result', data: { call_id: 'c1', status: 'success', output: 'ok' } },
              ] as never)
            : [],
        error: failed ? 'model unavailable' : null,
        latency_ms: 1,
      };
    },
  };
}

describe('mission_attempts identity', () => {
  it('rejects a duplicate attempt number that belongs to a different agent', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const mission_id = 'mission-identity-1';
    await store.startMission({
      mission_id,
      run_id: 'run-identity-1',
      objective: 'identity',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });
    await store.beginAttempt({ mission_id, plan_version: 0, task_id: 't1', attempt_no: 1, agent_id: 'software_engineer' });
    await store.finishAttempt({
      mission_id,
      plan_version: 0,
      task_id: 't1',
      attempt_no: 1,
      status: 'failed',
      failure_kind: 'provider_error',
      error: 'boom',
      duration_ms: 3,
    });
    // Same attempt number, different owner: that is a real collision, not a
    // duplicate delivery, so it must be surfaced instead of ignored.
    await expect(
      store.beginAttempt({ mission_id, plan_version: 0, task_id: 't1', attempt_no: 1, agent_id: 'connector_engineer' }),
    ).rejects.toBeInstanceOf(MissionAttemptConflictError);
    // The failed row is untouched.
    const rows = await store.getAttempts(mission_id, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.agent_id).toBe('software_engineer');
    expect(rows[0]?.status).toBe('failed');
  });

  it('keeps duplicate delivery of the same attempt idempotent', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const mission_id = 'mission-identity-2';
    await store.startMission({
      mission_id,
      run_id: 'run-identity-2',
      objective: 'idempotency',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });
    const attempt = { mission_id, plan_version: 0, task_id: 't1', attempt_no: 1, agent_id: 'software_engineer' };
    await store.beginAttempt(attempt);
    await store.beginAttempt(attempt);
    await store.finishAttempt({ ...attempt, status: 'failed', failure_kind: 'provider_error', error: 'boom', duration_ms: 2 });
    // Replay of the same attempt after it settled must not rewrite or duplicate.
    await store.beginAttempt(attempt);
    await store.finishAttempt({ ...attempt, status: 'completed', duration_ms: 9 });
    const rows = await store.getAttempts(mission_id, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('failed');
    expect(rows[0]?.error).toBe('boom');
  });

  it('allocates the next attempt number from the durable history', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const mission_id = 'mission-identity-3';
    await store.startMission({
      mission_id,
      run_id: 'run-identity-3',
      objective: 'allocation',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });
    expect(await store.nextAttemptNo(mission_id, 0, 't1')).toBe(1);
    await store.beginAttempt({ mission_id, plan_version: 0, task_id: 't1', attempt_no: 1, agent_id: 'software_engineer' });
    expect(await store.nextAttemptNo(mission_id, 0, 't1')).toBe(2);
    // Numbers are per task: a different task starts at 1.
    expect(await store.nextAttemptNo(mission_id, 0, 't2')).toBe(1);
    // And per plan version: a new plan version has its own history.
    expect(await store.nextAttemptNo(mission_id, 1, 't1')).toBe(1);
  });

  it('records the retried attempt after a graph revision instead of dropping it', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: flakyCaller(3),
      plannerModel: planner(plan),
      missionStore: store,
      adaptive: { mission_id: 'mission-adaptive-attempts', revision_policy: { max_revisions: 2 } },
    } as never).run();

    expect(run.status).toBe('completed');
    expect(run.events.some((event) => event.type === 'graph_revision_applied')).toBe(true);

    const mission_id = `mission-${run.run_id}`;
    const attempts = (await store.getAttempts(mission_id)).filter((a) => a.task_id === 't1');

    // Every execution the run performed is a durable row, in order, with no
    // number reused: the pre-revision failures and the post-revision success.
    const numbers = attempts.map((a) => a.attempt_no);
    expect(numbers).toEqual([1, 2, 3, 4]);
    expect(attempts.map((a) => a.status)).toEqual(['failed', 'failed', 'failed', 'completed']);
    const failed = attempts.filter((a) => a.status === 'failed');
    expect(failed.length).toBeGreaterThanOrEqual(1);
    const succeeded = attempts.filter((a) => a.status === 'completed');
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]!.attempt_no).toBeGreaterThan(Math.max(...failed.map((a) => a.attempt_no)));
    // The failed rows keep the original owner; the success belongs to the
    // reassigned specialist.
    expect(failed.every((a) => a.agent_id === 'software_engineer' || a.agent_id === 'connector_engineer')).toBe(true);
    expect(succeeded[0]!.agent_id).not.toBe('software_engineer');

    // Task state and history agree.
    const task = (await store.getTasks(mission_id)).find((t) => t.task_id === 't1');
    expect(task?.status).toBe('completed');
    expect(task?.attempts).toBe(run.task_results.find((r) => r.task_id === 't1')?.attempts);
    // A clean history leaves the mission un-degraded: the conflict surface
    // only fires when an identity could not be stored distinctly.
    const runtime = await store.getRuntime(mission_id);
    expect(runtime?.degraded).toBe(false);
  }, 30_000);

  it('flushes the finished attempt before run() resolves without a supervisor binding', async () => {
    const env = freshDb();
    // Slow the attempt write down so it is provably still in flight when the
    // run's task work is done: only the end-of-run flush can make it land
    // before run() resolves.
    class SlowAttemptStore extends MissionStore {
      override async finishAttempt(input: Parameters<MissionStore['finishAttempt']>[0]): Promise<void> {
        await new Promise((resolve) => setTimeout(resolve, 50));
        await super.finishAttempt(input);
      }
    }
    const store = new SlowAttemptStore(env);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);

    const run = await new TeamOrchestrator(registry, prompts, {
      db: env,
      env: {} as never,
      request: plan.objective,
      requestedModel: null,
      specialistCaller: flakyCaller(0),
      plannerModel: planner(plan),
      missionStore: store,
    } as never).run();
    expect(run.status).toBe('completed');

    // Read immediately: no supervisor binding means the settled mission is not
    // stored, but the attempt rows are execution history and must already be
    // durable when run() resolves.
    const mission_id = `mission-${run.run_id}`;
    const attempts = (await store.getAttempts(mission_id)).filter((a) => a.task_id === 't1');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.status).toBe('completed');
    expect(attempts[0]!.finished_at).not.toBeNull();
    expect(attempts[0]!.duration_ms).not.toBeNull();
  }, 30_000);

  it('continues a task history that already has attempts (revision or resume)', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const mission_id = 'mission-identity-4';
    await store.startMission({
      mission_id,
      run_id: 'run-identity-4',
      objective: 'history continuation',
      lifecycle_status: 'created',
      legacy_status: 'draft',
    });
    for (const attempt_no of [1, 2, 3]) {
      await store.beginAttempt({ mission_id, plan_version: 0, task_id: 't1', attempt_no, agent_id: 'software_engineer' });
      await store.finishAttempt({
        mission_id,
        plan_version: 0,
        task_id: 't1',
        attempt_no,
        status: 'failed',
        failure_kind: 'provider_error',
        error: `boom ${attempt_no}`,
        duration_ms: attempt_no,
      });
    }
    // The next execution of this task — re-queued after a revision or resumed
    // after a restart — continues the numbering, so its row cannot collide.
    const next = await store.nextAttemptNo(mission_id, 0, 't1');
    expect(next).toBe(4);
    await store.beginAttempt({ mission_id, plan_version: 0, task_id: 't1', attempt_no: next, agent_id: 'connector_engineer' });
    await store.finishAttempt({
      mission_id,
      plan_version: 0,
      task_id: 't1',
      attempt_no: next,
      status: 'completed',
      duration_ms: 5,
    });

    // A second plan version keeps its own identity space: same number, no collision.
    await store.beginAttempt({ mission_id, plan_version: 1, task_id: 't1', attempt_no: 1, agent_id: 'software_engineer' });

    const rows = await store.getAttempts(mission_id);
    expect(rows.filter((a) => a.plan_version === 0).map((a) => [a.attempt_no, a.status, a.agent_id])).toEqual([
      [1, 'failed', 'software_engineer'],
      [2, 'failed', 'software_engineer'],
      [3, 'failed', 'software_engineer'],
      [4, 'completed', 'connector_engineer'],
    ]);
    expect(rows.filter((a) => a.plan_version === 1).map((a) => a.attempt_no)).toEqual([1]);
    // The earlier failures still carry their own cause, untouched.
    expect(rows.filter((a) => a.plan_version === 0 && a.status === 'failed').map((a) => a.error)).toEqual([
      'boom 1',
      'boom 2',
      'boom 3',
    ]);
  });
});
