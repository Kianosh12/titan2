import { describe, expect, it } from 'vitest';
import { CognitiveRuntime, CHECKPOINT_VERSION } from '../src/cognitive/runtime.js';
import { REQUIRED_COMPLETION_STAGES } from '../src/cognitive/cycle.js';
import type { CognitiveCycleRequest, CognitiveCycleResult } from '../src/cognitive/runtime.js';
import { COGNITIVE_STAGES, cognitiveError, defineEngine } from '../src/cognitive/contracts.js';
import type {
  CritiqueOutput,
  EvaluationOutput,
  PerceptionInput,
  PerceptionOutput,
} from '../src/cognitive/contracts.js';
import { CognitiveRuntimeError } from '../src/cognitive/errors.js';
import {
  NOW,
  authorityFor,
  baseCycleRequest,
  decisionEngine,
  deterministicRegistry,
  engineContract,
  perceptionEngine,
  planningEngine,
  testBrains,
  testMission,
  testOwnership,
} from './cognitive-fixtures.js';

function runtime(options: Parameters<typeof deterministicRegistry>[0] = {}): CognitiveRuntime {
  return new CognitiveRuntime({
    engines: deterministicRegistry(options),
    authority: authorityFor(),
    clock: { now: () => NOW },
  });
}

function request(overrides: Partial<CognitiveCycleRequest> = {}): CognitiveCycleRequest {
  return baseCycleRequest(overrides);
}

function decisionEntries(result: CognitiveCycleResult) {
  return result.trace.entries.filter((entry) => entry.stage_id === 'decision' && entry.status === 'ok');
}

describe('cognitive runtime end to end', () => {
  it('runs a real mission through critique, authority, execution failure and replanning', async () => {
    const result = await runtime({ unsafe_first_plan: true, fail_once: true }).runCycle(request());

    expect(result.status).toBe('completed');
    expect(result.error).toBeNull();
    expect(result.cycle_id).toMatch(/^cyc_/);

    // A deliberate flaw is caught by the critic, the plan is revised, then execution fails and replans.
    expect(result.plans.map((plan) => plan.version)).toEqual([1, 2, 3]);
    expect(result.plans[0]!.steps[1]!.verification).toBe('none');
    expect(result.plans[1]!.steps.map((step) => step.step_id)).not.toContain('stp_4');
    expect(result.plans[2]!.steps.map((step) => step.step_id)).toContain('stp_4');

    const critiques = result.state.stage_runs.filter((run) => run.stage === 'evidence_critique');
    expect(critiques).toHaveLength(3);
    expect(result.state.stage_runs.filter((run) => run.stage === 'evaluation')).toHaveLength(2);
    expect(result.state.evaluation_history.map((evaluation) => evaluation.verdict)).toEqual(['fail', 'pass']);
    expect(result.state.revisions).toBe(2);

    // Authority allowed both decisions that reached execution.
    expect(result.authority?.allowed).toBe(true);
    expect(result.authority?.decision_id).toBe('dec_3');
    const decisions = decisionEntries(result);
    expect(decisions).toHaveLength(2);
    expect(decisions.map((entry) => entry.decision_refs)).toEqual([['dec_2'], ['dec_3']]);

    // The trace covers every stage, in a legal order, with no raw reasoning or secrets.
    expect(result.trace.stages_executed).toEqual([...COGNITIVE_STAGES]);
    expect(result.trace.final_status).toBe('completed');
    for (const entry of result.trace.entries) {
      expect(entry.cycle_id).toBe(result.cycle_id);
      expect(entry.engine_version).toBe('1.0.0');
    }
    expect(result.trace.entries.some((entry) => entry.status === 'failed')).toBe(false);
    expect(result.trace.entries.some((entry) => entry.output_summary.includes('injected execution failure'))).toBe(true);
    expect(JSON.stringify(result.trace)).not.toMatch(/chain_of_thought|api_key|Bearer /);

    // Memory kept working context and durable decisions/evaluations apart.
    expect(result.memory.working.length).toBeGreaterThan(0);
    expect(result.memory.durable.filter((entry) => entry.key.startsWith('decision:'))).toHaveLength(2);
    expect(result.memory.durable.every((entry) => entry.tier === 'durable')).toBe(true);
    // M2.3: a terminal cycle records one final checkpoint so the completed
    // state is durable; it is never resumable.
    expect(result.checkpoint).not.toBeNull();
    expect(result.checkpoint!.status).toBe('completed');
  });

  it('is deterministic for identical inputs and dependencies', async () => {
    const run = () =>
      runtime({ unsafe_first_plan: true, fail_once: true }).runCycle(request({ cycle_seed: 'determinism' }));
    const first = await run();
    const second = await run();
    expect(second.status).toBe(first.status);
    expect(second.plans).toEqual(first.plans);
    expect(second.trace).toEqual(first.trace);
    expect(second.state.transitions).toEqual(first.state.transitions);
    expect(second.deterministic_key).toBe(first.deterministic_key);
  });

  it('blocks execution when the authority gate refuses the decision', async () => {
    const result = await runtime({ wrong_decision_area: true }).runCycle(request());
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('authority_denied');
    expect(result.state.stage).toBe('failed');
    expect(result.state.stage_runs.some((run) => run.stage === 'execution')).toBe(false);
    expect(result.authority?.allowed).toBe(false);
    const failedDecision = result.trace.entries.find((entry) => entry.stage_id === 'decision' && entry.status === 'failed');
    expect(failedDecision?.failure?.code).toBe('authority_denied');
  });

  it('refuses a decision whose brain is not registered', async () => {
    const rogue = defineEngine(
      engineContract('decision'),
      () =>
        ({
          status: 'ok',
          output: {
            decision: {
              decision_id: 'dec_1',
              mission_id: 'msn_test',
              brain_id: 'brn_unregistered',
              decision_type: 'planning',
              authority_context: { right: 'mission.plan', area: 'local_planning' },
              scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [] },
              input_references: [{ kind: 'mission', id: 'msn_test' }],
              evidence_references: [],
              rationale_summary: 'rogue decision outside the registry',
              selected_action: 'execute',
              alternatives: [],
              confidence: 0.5,
              created_at: NOW,
              version: '1.0.0',
              provenance: { origin: 'generated', sources: [] },
            },
            selected_plan_id: 'pln_test_1',
            rejected_plan_ids: [],
            criteria: [],
            action: 'execute',
          },
          capabilities_used: [],
          evidence_refs: [],
          confidence: 1,
          provenance: {
            engine_id: 'decision' as const,
            engine_version: '1.0.0',
            stage: 'decision' as const,
            attempt: 1,
            order: 1,
            at: NOW,
          },
        }) as never,
    );
    const result = await runtime({ overrides: { decision: rogue as never } }).runCycle(request());
    expect(result.status, JSON.stringify(result.error)).toBe('failed');
    expect(result.error?.code, result.error?.message).toBe('authority_denied');
    expect(result.authority?.reasons).toContain('brain_not_registered');
    expect(result.state.stage_runs.some((run) => run.stage === 'execution')).toBe(false);
  });

  it('enforces local brain ownership and fails closed without an ownership record', async () => {
    const outside = await runtime({ planning_domains: ['finance'] }).runCycle(request());
    expect(outside.status).toBe('failed');
    expect(outside.error?.code).toBe('ownership_violation');
    expect(outside.state.stage_runs.some((run) => run.stage === 'execution')).toBe(false);
    expect(outside.trace.entries.some((entry) => entry.failure?.code === 'ownership_violation')).toBe(true);

    const missing = await runtime().runCycle(request({ ownership: null }));
    expect(missing.status).toBe('failed');
    expect(missing.error?.code).toBe('ownership_violation');
  });

  it('refuses knowledge the catalog does not contain', async () => {
    const result = await runtime({ fabricate_evidence: 'evd_invented' }).runCycle(request());
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('fabricated_evidence');
    expect(result.error?.message).toContain('evd_invented');
    expect(result.state.stage_runs.some((run) => run.stage === 'planning')).toBe(false);
  });

  it('cancels before the first stage and reports it', async () => {
    const result = await runtime().runCycle(request({ control: { cancelled: true } }));
    expect(result.status).toBe('cancelled');
    expect(result.trace.entries).toHaveLength(0);
    expect(result.state.stage).toBe('cancelled');
  });

  it('retries a retryable engine failure and records both attempts', async () => {
    let calls = 0;
    const flaky = defineEngine<PerceptionInput, PerceptionOutput>(engineContract('perception'), (engineRequest) => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 'failed',
          error: cognitiveError('engine_unavailable', 'transient outage', true),
          capabilities_used: [],
          evidence_refs: [],
          provenance: {
            engine_id: 'perception',
            engine_version: '1.0.0',
            stage: engineRequest.stage,
            attempt: engineRequest.attempt,
            order: 1,
            at: NOW,
          },
        };
      }
      return perceptionEngine().run(engineRequest) as never;
    });
    const result = await runtime({ overrides: { perception: flaky as never } }).runCycle(request());
    expect(result.status).toBe('completed');
    const intentRuns = result.state.stage_runs.filter((run) => run.stage === 'intent_outcome');
    expect(intentRuns[0]!.attempts).toBe(2);
    const attempts = result.trace.entries.filter((entry) => entry.stage_id === 'intent_outcome');
    expect(attempts.map((entry) => entry.status)).toEqual(['failed', 'ok']);
    expect(attempts[1]!.retry_count).toBe(1);
  });

  it('bounds retries and fails with the last structured error', async () => {
    const alwaysFails = defineEngine<PerceptionInput, PerceptionOutput>(engineContract('perception'), (engineRequest) => ({
      status: 'failed',
      error: cognitiveError('engine_unavailable', 'still down', true),
      capabilities_used: [],
      evidence_refs: [],
      provenance: {
        engine_id: 'perception',
        engine_version: '1.0.0',
        stage: engineRequest.stage,
        attempt: engineRequest.attempt,
        order: 1,
        at: NOW,
      },
    }));
    const result = await runtime({ overrides: { perception: alwaysFails as never } }).runCycle(
      request({ policy: { max_attempts_per_stage: 3 } }),
    );
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('engine_unavailable');
    expect(result.state.stage_runs.find((run) => run.stage === 'intent_outcome')?.attempts).toBe(3);
    expect(result.trace.entries.filter((entry) => entry.stage_id === 'intent_outcome')).toHaveLength(3);
  });

  it('pauses at a checkpoint and resumes the same cycle to completion', async () => {
    const paused = await runtime().runCycle(request({ pause_before_stage: 'decision' }));
    expect(paused.status).toBe('paused');
    expect(paused.checkpoint).not.toBeNull();
    expect(paused.checkpoint!.checkpoint_version).toBe(CHECKPOINT_VERSION);
    expect(paused.checkpoint!.stage).toBe('decision');
    expect(paused.state.stage_runs.some((run) => run.stage === 'decision')).toBe(false);

    const resumed = await runtime().resumeCycle(paused.checkpoint!);
    expect(resumed.status).toBe('completed');
    expect(resumed.cycle_id).toBe(paused.cycle_id);
    expect(resumed.trace.entries.length).toBeGreaterThan(paused.trace.entries.length);
    expect(resumed.trace.stages_executed).toEqual([...REQUIRED_COMPLETION_STAGES]);
  });

  it('refuses to resume an invalid or tampered checkpoint', async () => {
    const paused = await runtime().runCycle(request({ pause_before_stage: 'planning' }));
    const checkpoint = paused.checkpoint!;
    await expect(runtime().resumeCycle({ ...checkpoint, checkpoint_version: '9.0.0' })).rejects.toThrow(
      CognitiveRuntimeError,
    );
    await expect(runtime().resumeCycle({ ...checkpoint, stage: 'completed' as never })).rejects.toThrow(/valid stage/);
  });

  it('substitutes an engine without changing the runtime or the cycle', async () => {
    const baseline = await runtime({ unsafe_first_plan: true }).runCycle(request());
    expect(baseline.status).toBe('completed');
    expect(baseline.plans).toHaveLength(2);
    expect(baseline.plans[0]!.steps[1]!.verification).toBe('none');

    const substituted = await runtime({
      unsafe_first_plan: true,
      overrides: { planning: planningEngine() as never },
    }).runCycle(request());
    expect(substituted.status).toBe('completed');
    expect(substituted.plans).toHaveLength(1);
    expect(substituted.plans[0]!.steps[1]!.verification).not.toBe('none');
  });

  it('supports an always-accepting critic without bypassing the authority gate', async () => {
    const permissiveCritic = defineEngine(engineContract('critic'), (engineRequest) => {
      const output =
        engineRequest.stage === 'evaluation'
          ? ({
              verdict: 'pass',
              findings: [],
              failed_steps: [],
              criteria: [],
              rationale: 'accepted by substitution',
            } satisfies EvaluationOutput)
          : ({
              verdict: 'accept',
              findings: [],
              missing_evidence: [],
              contradictions: [],
              risks: [],
              failure_conditions: [],
            } satisfies CritiqueOutput);
      return {
        status: 'ok',
        output,
        capabilities_used: [],
        evidence_refs: [],
        confidence: 1,
        provenance: {
          engine_id: 'critic',
          engine_version: '1.0.0',
          stage: engineRequest.stage,
          attempt: engineRequest.attempt,
          order: 1,
          at: NOW,
        },
      } as never;
    });
    const result = await runtime({
      unsafe_first_plan: true,
      fail_once: true,
      overrides: { critic: permissiveCritic as never },
    }).runCycle(request());
    // The permissive critic skips critique, but the failed execution is still evaluated by it as a pass.
    expect(result.status).toBe('completed');
    expect(result.plans).toHaveLength(1);
    expect(result.authority?.allowed).toBe(true);
  });

  it('keeps a central brain working without an ownership record but still gates authority', async () => {
    const result = await runtime({
      decision_area: 'mission_governance',
      overrides: { decision: decisionEngine({ area: 'mission_governance' }) as never },
    }).runCycle(
      request({
        brain: testBrains()[0]!,
        ownership: null,
        mission: testMission({ ownership: { brain_id: 'brn_core' as never } }),
      }),
    );
    expect(result.status, JSON.stringify(result.error)).toBe('completed');
    expect(result.authority?.allowed).toBe(true);
  });

  it('produces the same authority refusal for a decision outside its evaluated scope', async () => {
    const outsideScope = defineEngine(
      engineContract('decision'),
      (engineRequest) => {
        const output = (deterministicRegistry().get('decision')!.run(engineRequest) as { output: { decision: Record<string, unknown> } }).output;
        output.decision.scope = { domains: ['finance'], mission_ids: [], unit_ids: [], team_ids: [] };
        return { status: 'ok', output, capabilities_used: [], evidence_refs: [], confidence: 1, provenance: { engine_id: 'decision', engine_version: '1.0.0', stage: engineRequest.stage, attempt: engineRequest.attempt, order: 1, at: NOW } } as never;
      },
    );
    const result = await runtime({ overrides: { decision: outsideScope as never } }).runCycle(request());
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('ownership_violation');
    expect(result.state.stage_runs.some((run) => run.stage === 'execution')).toBe(false);
  });

  it('reports a missing engine as a structured failure instead of skipping the stage', async () => {
    const bare = new CognitiveRuntime({
      engines: deterministicRegistry().without('hypothesis'),
      authority: authorityFor(),
      clock: { now: () => NOW },
    });
    const result = await bare.runCycle(request());
    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('engine_unavailable');
    expect(result.trace.stages_executed).toContain('hypotheses');
    expect(result.state.stage_runs.some((run) => run.stage === 'planning')).toBe(false);
  });
});
