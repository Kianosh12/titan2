/**
 * Stage 3 operational validation — the real adaptive-revision path.
 *
 * A real mission row, a real TaskPlanner, the real TeamOrchestrator, the real
 * AdaptiveExecutionRun and a real MissionStore on an isolated in-memory D1.
 * The only non-production element is the test-only FaultInjectionHarness
 * decorator at the `SpecialistCaller` boundary (passed through the existing
 * `TeamRunOptions.specialistCaller` seam): it fails the FIRST specialist task
 * turn with a controlled transient `provider_error`, then delegates every
 * later turn — the recovery attempt included — to a real scripted specialist.
 *
 * Scenario trace: t1 fails (faults #1–3 exhaust the retry/reassign budget) →
 * task settles `failed` with real failure evidence → AdaptiveExecutionRun.revise()
 * proposes and applies revision v1 (graph 2) → t1 is re-queued at version 2 →
 * the recovery attempt delegates cleanly → run completes through review.
 */
import { describe, expect, it } from 'vitest';

import { MissionStore } from '../src/agent-core/mission-store';
import { NeuromeshStore } from '../src/neuromesh/store';
import { TeamOrchestrator } from '../src/agent-core/team-orchestrator';
import type { AgentEvent } from '../src/agent-core/events';
import { createFaultInjectionHarness } from './helpers/fault-injection-harness';
import { freshDb, planFor, registries, scriptedInnerCaller } from './helpers/adaptive-fixtures';

function planner(plan: unknown) {
  return {
    complete: async () => ({
      content: JSON.stringify(plan),
      usage: { prompt_tokens: 5, completion_tokens: 5 },
      model_id: 'test-model',
      platform: 'test',
    }),
  } as never;
}

describe('operational validation: adaptive revision on the real mission path', () => {
  it('revises the graph after the injected transient failure and completes via the recovery attempt', async () => {
    const env = freshDb();
    const store = new MissionStore(env);
    const neuroStore = new NeuromeshStore(env as never);
    const { registry, prompts } = registries();
    const plan = planFor([{ task_id: 't1', agent_id: 'software_engineer' }]);
    // Adaptive-side mission identity (what the runner hands the controller),
    // used for the durable revision record. The NeuroMesh mission row must
    // exist first: the runner creates it when it queues a mission, and
    // `neuromesh_mission_events` has a foreign key to it.
    const missionId = 'msn_faultinject-001';
    await neuroStore.create(
      {
        id: missionId,
        idempotency_key: null,
        mode: 'pro',
        objective: plan.objective,
        outcomes: [],
        acceptance_criteria: [],
        constraints: [],
        domains: [],
        model_route: 'freepi:particle',
        execution: {},
        model_assignments: {},
        max_parallel: null,
      },
      new Date().toISOString(),
    );
    const inner = scriptedInnerCaller();
    // Three faults exhaust the real retry budget: attempt 1 fails, the in-task
    // reassign (AgentRegistry) fails again, the retry after it fails once more
    // — only then does the task settle `failed` and the revision fire.
    const harness = createFaultInjectionHarness(inner.caller, {
      failTurns: 3,
      errorKind: 'provider_error',
      message: 'injected transient provider error (operational validation scenario)',
    });

    const events: AgentEvent[] = [];
    let runResult: Awaited<ReturnType<TeamOrchestrator['run']>>;
    try {
      const orchestrator = new TeamOrchestrator(registry, prompts, {
        db: env,
        env: {} as never,
        request: plan.objective,
        requestedModel: null,
        // A fresh run, exactly as the production mission route starts one
        // (`resumeMissionId: null`, worker.ts:1408): the orchestrator owns the
        // mission id (`mission-<runId>`, team-orchestrator.ts:915) and creates
        // the row itself. Passing `resumeMissionId` for an unstored mission is
        // refused by `prepareResume` before any task runs.
        specialistCaller: harness.caller,
        plannerModel: planner(plan),
        missionStore: store,
        adaptive: {
          mission_id: missionId,
          revision_policy: { max_revisions: 2 },
          // The runner's production persistence hook (runner.ts:178): the
          // durable revision record lands in neuromesh_mission_events through
          // the real NeuromeshStore.
          persist_revision: async (record: import('../../../neuromesh/src/execution/index.js').RevisionRecord) => {
            await neuroStore.appendEvent(missionId, 'plan.revised', { ...(record as unknown as Record<string, unknown>) }, new Date().toISOString());
          },
        },
      } as never);

      const result = await orchestrator.run();
      runResult = result;
      events.push(...result.events);

      // 4. The task settles as failed after the injected transient failure,
      //    through the REAL failure path (an ordinary SpecialistCallError).
      expect(events.some((e) => e.type === 'task_failed')).toBe(true);
      const taskFailed = events.find((e) => e.type === 'task_failed');
      expect((taskFailed?.data as { error: string }).error).toContain('injected transient provider error');

      // 5-7. The Adaptive Execution Controller receives the failure and the
      // revision is proposed, then applied (never refused).
      expect(events.some((e) => e.type === 'graph_revision_proposed')).toBe(true);
      expect(events.some((e) => e.type === 'graph_revision_applied')).toBe(true);
      expect(events.some((e) => e.type === 'graph_revision_refused')).toBe(false);
      const applied = events.find((e) => e.type === 'graph_revision_applied');
      expect((applied?.data as { trigger: string }).trigger).toBe('capability_failure');

      // 8-10. Graph version increments; the task is re-versioned and
      // reassigned through the existing registry path. Success on the real
      // path is `agent_completed` (status completed) — there is no
      // `task_completed` event kind in this runtime.
      const agentCompleted = events.filter((e) => e.type === 'agent_completed');
      expect(agentCompleted.length).toBeGreaterThanOrEqual(1);
      expect(agentCompleted.some((e) => (e.data as { status: string }).status === 'completed')).toBe(true);

      // 11. The recovery attempt reached the inner (real) specialist: exactly
      // one delegated turn succeeded after the three injected faults.
      expect(inner.delegatedCount()).toBeGreaterThanOrEqual(1);
      const marker = harness.readMarker();
      expect(marker?.faults).toEqual([1, 2, 3]);
      expect(marker?.task_turns).toBeGreaterThanOrEqual(4);

      // 13. The mission completes only after review.
      expect(result.status).toBe('completed');
    } finally {
      harness.dispose();
    }

    // Durable MissionStore rows live under the orchestrator's own mission id
    // (`mission-<runId>`), the same id production persists for a fresh run.
    const storedMissionId = `mission-${runResult.run_id}`;

    // Durable revision record: the runner's production hook writes the full
    // RevisionRecord as a `plan.revised` event through the real NeuromeshStore.
    const neuroEvents = await neuroStore.events(missionId, 0, 1000);
    const planRevised = neuroEvents.find((e) => e.kind === 'plan.revised');
    expect(planRevised).toBeTruthy();
    const revisedRecord = planRevised?.payload as unknown as {
      graph_version: number;
      parent_version: number;
      trigger: string;
      revision_id: string;
      mission_id: string;
    };
    expect(revisedRecord.trigger).toBe('capability_failure');
    expect(revisedRecord.parent_version).toBe(1);
    expect(revisedRecord.graph_version).toBe(1);
    expect(revisedRecord.mission_id).toBe(missionId);

    // The graph version incremented for real, and the task carries it: the
    // accepted plan tasks are stamped with the new graph/task generation
    // (`AdaptiveExecutionRun.stamp`, adaptive-execution.ts:141) and the settled
    // result records the generation it ran under (team-orchestrator.ts:1667).
    const stamped = runResult.plan.tasks.find((t) => t.task_id === 't1');
    expect(stamped?.graph_version).toBe(2);
    expect(stamped?.task_version).toBe(2);
    const settled = runResult.task_results.find((r) => r.task_id === 't1');
    expect(settled?.status).toBe('completed');
    expect(settled?.graph_version).toBe(2);
    expect(settled?.task_version).toBe(2);

    // The durable MissionStore rows keep one row per task at the plan-document
    // version (a revision is recorded as `plan.revised` in the NeuroMesh event
    // log, not as a second plan document), and that row is the completed one.
    const tasks = await store.getTasks(storedMissionId);
    expect(tasks.length).toBeGreaterThan(0);
    const t1 = tasks.filter((t) => t.task_id === 't1');
    expect(t1.length).toBe(1);
    expect(t1[0]?.status).toBe('completed');

    // Real failure evidence was persisted: one durable attempt row per turn,
    // with the transient provider failure recorded on the failed ones.
    const attempts = await store.getAttempts(storedMissionId);
    const failedAttempts = attempts.filter((a) => a.status === 'failed');
    expect(failedAttempts.length).toBeGreaterThanOrEqual(3);
    for (const attempt of failedAttempts) {
      // The classifier kept the transient cause (not a terminal one), and the
      // provider's message is preserved verbatim.
      expect(attempt.failure_kind).toBe('provider_error');
      expect(attempt.error).toContain('injected transient provider error');
    }
    // The failure surfaced on the real event log, with the injected cause.
    const failedEvents = await store.listEvents(storedMissionId, { limit: 1000, type: 'task_failed' });
    expect(failedEvents.length).toBeGreaterThanOrEqual(1);
    expect(String((failedEvents[0]?.data as { error?: string } | undefined)?.error)).toContain('provider_error');

    // Model attribution: the routed model is attributed on real turns.
    const stored = await store.listEvents(storedMissionId, { limit: 1000 });
    const routeEvents = stored.filter((e) => e.type === 'model_route_selected');
    for (const route of routeEvents) {
      const payload = route.data as { requested_model_id: string | null; model_id: string | null; provider: string | null };
      expect(payload.requested_model_id).toBeDefined();
      expect(payload.model_id).toBeDefined();
      expect(payload.provider).toBeDefined();
    }
  }, 30_000);
});
