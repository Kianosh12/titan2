/**
 * Stage 3 criterion B — a real NeuroMesh mission that recovers from one
 * controlled Specialist-call failure through the REAL FreePi provider.
 *
 * Everything except the plan fixture and the fault decorator is production
 * code: the real TeamOrchestrator, the real TeamPlanner contract, the real
 * Production specialist caller (`FreepiSpecialistCaller`), the real reviewer,
 * the real AdaptiveExecutionRun and a real MissionStore/NeuromeshStore on an
 * isolated in-memory D1. The plan is a deterministic test input (test fixtures
 * are allowed; no provider answer is); every provider turn is real.
 *
 * The two test-only elements, both unreachable from production:
 * - `createFaultInjectionHarness` fails exactly the first three Specialist task
 *   turns with a transient `provider_error` (attempt 1, the in-task reassign and
 *   the retry after it — the real retry budget) and delegates every later turn.
 * - `createLiveFreepiTransport` supplies the BridgeHub-shaped transport the
 *   caller needs outside a Worker; each `/forward` is a real CLI turn performed
 *   by the dev Worker's own FreePi path (`runFreepiViaBridge` → BridgeHub →
 *   bridge → CLI). It records reply text, the CLI-reported model and latency,
 *   and throws instead of inventing a reply when the provider is unreachable.
 *
 * Anti-scripting: the task objective carries a random per-run token. The
 * successful deliverable must contain it, and the recorded prompt hash must be
 * the exact prompt sent — a fixture cannot produce either.
 *
 * Run preconditions (fails loudly, never skips): wrangler dev on :8787 with the
 * CLI bridge connected, and `UNIFIED_API_KEY` in env or cloudflare/.dev.vars.
 */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MissionStore } from '../src/agent-core/mission-store';
import { NeuromeshStore } from '../src/neuromesh/store';
import { TeamOrchestrator } from '../src/agent-core/team-orchestrator';
import type { AgentEvent } from '../src/agent-core/events';
import { createFaultInjectionHarness } from './helpers/fault-injection-harness';
import { freshDb, planFor, registries } from './helpers/adaptive-fixtures';
import { assertLiveFreepiReachable, createLiveFreepiTransport } from './helpers/live-freepi-transport';

const TOKEN = `vt-${randomUUID().replace(/-/g, '').slice(0, 6)}`;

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

describe('criterion B: real FreePi recovery after one controlled specialist failure', () => {
  it('fails once, revises the graph, retries through the real CLI and passes independent review', async () => {
    await assertLiveFreepiReachable();
    let currentTurn: { profile: string; tools: number; max_tool_calls: number } | null = null;
    const transport = createLiveFreepiTransport({ verificationToken: TOKEN, turnTag: () => currentTurn });
    const env = freshDb();
    const store = new MissionStore(env);
    const neuroStore = new NeuromeshStore(env as never);
    const { registry, prompts } = registries();
    const plan = planFor(
      [
        {
          task_id: 't1',
          agent_id: 'software_engineer',
          objective: `State the verification token ${TOKEN} verbatim in one short sentence. Do not call any tool.`,
          expected_output: 'One sentence containing the verification token.',
          acceptance_criteria: [`The final answer contains the token ${TOKEN}.`],
        },
      ],
      { objective: `Report the verification token ${TOKEN} in one sentence, without tools.` },
    );
    const missionId = `msn_live-${randomUUID().slice(0, 8)}`;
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

    // The REAL provider caller, unchanged, over the live transport. The thin
    // tagger only labels which production caller turn is in flight; it never
    // alters the request or the reply.
    const realCaller = transport.specialistCaller({ cliModel: 'particle' });
    const taggedInner: typeof realCaller = {
      call: async (opts) => {
        currentTurn = {
          profile: String((opts.profile as { id?: string }).id ?? opts.profile),
          tools: opts.tools.length,
          max_tool_calls: opts.maxToolCalls,
        };
        try {
          return await realCaller.call(opts);
        } finally {
          currentTurn = null;
        }
      },
    };
    const harness = createFaultInjectionHarness(taggedInner, {
      failTurns: 3,
      errorKind: 'provider_error',
      message: 'injected transient provider error (criterion B live scenario)',
    });

    const events: AgentEvent[] = [];
    let runResult: Awaited<ReturnType<TeamOrchestrator['run']>>;
    let marker: ReturnType<typeof harness.readMarker>;
    try {
      const orchestrator = new TeamOrchestrator(registry, prompts, {
        db: env,
        env: {} as never,
        request: plan.objective,
        requestedModel: null,
        specialistCaller: harness.caller,
        plannerModel: planner(plan),
        missionStore: store,
        adaptive: {
          mission_id: missionId,
          revision_policy: { max_revisions: 2 },
          persist_revision: async (record: import('../../../neuromesh/src/execution/index.js').RevisionRecord) => {
            await neuroStore.appendEvent(missionId, 'plan.revised', { ...(record as unknown as Record<string, unknown>) }, new Date().toISOString());
          },
        },
      } as never);

      runResult = await orchestrator.run();
      events.push(...runResult.events);
    } finally {
      marker = harness.readMarker();
      harness.dispose();
    }

    const calls = transport.calls();
    // --- 1. The injected failure hit exactly the first three task turns and
    //        never reached the provider (no fabricated provider turns).
    expect(marker?.faults).toEqual([1, 2, 3]);
    expect(marker?.task_turns).toBeGreaterThanOrEqual(4);

    // --- 2. The real execution path recorded the task as failed, with the
    //        injected cause preserved on the durable attempt rows.
    const storedMissionId = `mission-${runResult.run_id}`;
    const taskFailed = events.find((e) => e.type === 'task_failed');
    expect(taskFailed).toBeTruthy();
    expect(String((taskFailed?.data as { error?: string }).error)).toContain('injected transient provider error');
    const attempts = await store.getAttempts(storedMissionId);
    const failedAttempts = attempts.filter((a) => a.status === 'failed');
    expect(failedAttempts.map((a) => a.attempt_no).sort()).toEqual([1, 2, 3]);
    for (const attempt of failedAttempts) {
      expect(attempt.failure_kind).toBe('provider_error');
      expect(attempt.error).toContain('injected transient provider error');
    }
    // Attempt identity moved with the graph: attempts 1-2 belong to the original
    // specialist, attempt 3 already belongs to the reassigned one.
    expect(failedAttempts[0]?.agent_id).toBe('software_engineer');
    expect(failedAttempts[1]?.agent_id).toBe('software_engineer');
    expect(failedAttempts[2]?.agent_id).toBe('connector_engineer');
    // The attempt that finally executed the revised task is its own durable row,
    // numbered after the failures: a revision must not reuse their number.
    const succeeded = attempts.filter((a) => a.status === 'completed' && a.task_id === 't1');
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]?.attempt_no).toBe(4);
    expect(succeeded[0]?.agent_id).toBe('connector_engineer');
    expect(attempts.filter((a) => a.task_id === 't1').map((a) => a.attempt_no).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);

    // --- 3-5. Adaptive controller consumed the failure: revision proposed,
    //          validated and applied; graph_version increments; task identity
    //          and the owning agent are updated.
    expect(events.some((e) => e.type === 'graph_revision_proposed')).toBe(true);
    const applied = events.find((e) => e.type === 'graph_revision_applied');
    expect(applied).toBeTruthy();
    expect(events.some((e) => e.type === 'graph_revision_refused')).toBe(false);
    expect((applied?.data as { trigger: string }).trigger).toBe('capability_failure');
    const revision = applied?.data as { revision_id: string; reassigned?: string[]; evidence_ids?: string[] };
    expect(revision.reassigned).toContain('t1');
    expect((revision.evidence_ids ?? []).length).toBeGreaterThan(0);

    const stamped = runResult.plan.tasks.find((t) => t.task_id === 't1');
    expect(stamped?.graph_version).toBe(2);
    expect(stamped?.task_version).toBe(2);
    // AgentRegistry reassignment: t1 is owned by a different specialist now.
    expect(stamped?.agent_id).not.toBe('software_engineer');

    // --- 6-8. The reassigned specialist made a REAL FreePi invocation: the
    //         recovered turn reached the provider exactly once, and it is the
    //         first task turn (tools available) the transport ever saw — fault
    //         turns 1-3 were short-circuited and never reached the provider.
    const TASK_PROMPT = 'verbatim in one short sentence';
    const taskCalls = calls.filter((c) => ((c.turn?.tools as number | undefined) ?? 0) > 0);
    // The three faulted turns never became provider calls: the first provider
    // call of the whole run is a real specialist task turn.
    expect(taskCalls.length).toBeGreaterThanOrEqual(1);
    const taskCall = taskCalls[0]!;
    expect(taskCall.seq).toBe(1);
    for (const call of taskCalls) {
      expect(call.ok).toBe(true);
      expect(call.carries_token).toBe(true);
      expect(call.prompt).toContain(TASK_PROMPT);
      expect(call.requested_model).toBe('freepi:particle');
      expect(call.reported_model).toBe('particle');
    }
    expect(taskCall.latency_ms).toBeGreaterThan(200);
    expect(taskCall.prompt_chars).toBeGreaterThan(TOKEN.length * 4);

    // --- 9. Independent verification ran as a real, separate provider turn
    //        AFTER the specialist's (reviewer turn: no tools, no tool calls),
    //        and approved the evidence.
    const lastTaskSeq = taskCalls.at(-1)!.seq;
    const reviewCall = calls.find(
      (c) => c.seq > lastTaskSeq && ((c.turn?.tools as number | undefined) ?? 1) === 0 && c.turn?.max_tool_calls === 0,
    );
    expect(reviewCall).toBeTruthy();
    expect(reviewCall?.ok).toBe(true);
    expect(reviewCall?.reported_model).toBe('particle');
    expect(String(reviewCall?.turn?.profile)).toBe('qa_engineer');
    // The production review pipeline's final verdict is the verifier's answer:
    // the live reviewer may ask for a correction first and approve after it.
    expect(runResult.review?.verdict).toBe('approved');

    // --- 10. The completed deliverable is the live model's text, not a fixture:
    //         it carries the random token and the settled result is versioned.
    expect(runResult.status).toBe('completed');
    const settled = runResult.task_results.find((r) => r.task_id === 't1');
    expect(settled?.status).toBe('completed');
    expect(settled?.graph_version).toBe(2);
    expect(settled?.task_version).toBe(2);
    expect(String(settled?.content)).toContain(TOKEN);

    // --- Durable records: revision landed through the runner's real hook.
    const neuroEvents = await neuroStore.events(missionId, 0, 1000);
    const revised = neuroEvents.find((e) => e.kind === 'plan.revised')?.payload as unknown as {
      revision_id: string;
      graph_version: number;
      parent_version: number;
      trigger: string;
      mission_id: string;
    };
    expect(revised.trigger).toBe('capability_failure');
    expect(revised.parent_version).toBe(1);
    expect(revised.graph_version).toBe(1);
    expect(revised.mission_id).toBe(missionId);

    const taskRow = (await store.getTasks(storedMissionId)).find((t) => t.task_id === 't1');
    expect(taskRow?.status).toBe('completed');

    // Evidence bundle for the report (no secrets: prompt hashes only).
    console.log(
      'EVIDENCE',
      JSON.stringify(
        {
          mission_id: missionId,
          run_id: runResult.run_id,
          stored_mission_id: storedMissionId,
          status: runResult.status,
          graph_version: stamped?.graph_version,
          task_version: stamped?.task_version,
          reassigned_agent: stamped?.agent_id,
          revision_id: revised.revision_id,
          attempts,
          provider_calls: calls.map((c) => ({
            seq: c.seq,
            turn: c.turn,
            model: c.reported_model,
            prompt_sha256: c.prompt_sha256,
            prompt_chars: c.prompt_chars,
            latency_ms: c.latency_ms,
            ok: c.ok,
            reply_head: c.reply_head,
          })),
        },
        null,
        1,
      ),
    );
  }, 240_000);
});
