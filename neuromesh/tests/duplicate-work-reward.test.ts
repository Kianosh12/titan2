/**
 * Duplicate work and evidence-based reward (Mission step 2.8).
 *
 * The fabric refuses the same work twice, keeps deliberate hand-offs, and
 * reports graph parallelism separately from real execution overlap. The
 * evaluation feeds NeuroReward from execution facts (retries, rework,
 * competing commits), never from how many agents or tool calls showed up.
 */
import { describe, expect, it } from 'vitest';
import {
  CognitiveFabric,
  SparseEventRouter,
  findDuplicateWork,
  type CollaborativePlan,
  type FabricParticipant,
  type UnitExecution,
} from '../src/collaboration/index.js';
import {
  buildRewardObservation,
  CentralEvaluationRole,
  InMemoryEvaluationEvidence,
  type ExecutionRecord,
  type OriginalEvidence,
  type OutcomeClaim,
} from '../src/hierarchy/index.js';
import { InMemoryLearningStore } from '../src/learning/memory.js';
import { AGGREGATION_POLICY_V1, RewardEngine } from '../src/learning/reward.js';
import {
  CENTRAL,
  MISSION_ID,
  NOW,
  TEAM_ALPHA,
  TEAM_BETA,
  missionScope,
  participant,
  provenance,
} from './phase4-fixtures.js';

const participants = [
  participant(CENTRAL, 'central'),
  participant(TEAM_ALPHA, 'team'),
  participant(TEAM_BETA, 'team'),
];

function fabricWith(executors: Record<string, () => Promise<UnitExecution>>) {
  const router = new SparseEventRouter({ isActive: () => true, now: () => NOW });
  return InMemoryEvaluationEvidence.create().then(
    (evidence) =>
      new CognitiveFabric({
        mission_id: MISSION_ID,
        central_brain_id: CENTRAL,
        participants: () => participants as FabricParticipant[],
        executor: (brainId) => executors[brainId],
        router,
        evidence,
        now: () => NOW,
        provenance,
      }),
  );
}

const success: UnitExecution = {
  status: 'succeeded',
  observed_outcome: 'success',
  self_claimed_outcome: 'success',
  payload: {},
};

function unit(overrides: Partial<CollaborativePlan['units'][number]> & { unit_id: string; brain_id: string }) {
  return {
    task_id: 'tsk_frontend',
    capability_id: 'cap_ui',
    action: 'implement',
    domain: 'research',
    ...overrides,
  };
}

function plan(units: CollaborativePlan['units']): CollaborativePlan {
  return { mission_id: MISSION_ID, correlation_id: 'cor_dup', scope: missionScope, units };
}

describe('duplicate work detection', () => {
  it('reports two specialists doing the same task as one duplicate, keeping the first', () => {
    const findings = findDuplicateWork([
      unit({ unit_id: 'unt_a', brain_id: TEAM_ALPHA }),
      unit({ unit_id: 'unt_b', brain_id: TEAM_BETA }),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kept_unit_id: 'unt_a',
      duplicate_unit_id: 'unt_b',
      owner_brain_id: TEAM_ALPHA,
      duplicate_brain_id: TEAM_BETA,
      task_id: 'tsk_frontend',
      reason: 'same_task_same_work',
    });
  });

  it('leaves complementary work and deliberate hand-offs alone', () => {
    const findings = findDuplicateWork([
      unit({ unit_id: 'unt_ui', brain_id: TEAM_ALPHA, action: 'implement' }),
      unit({ unit_id: 'unt_api', brain_id: TEAM_BETA, action: 'expose-api' }),
      unit({ unit_id: 'unt_review', brain_id: TEAM_BETA, depends_on: ['unt_ui'] }),
    ]);
    expect(findings).toEqual([]);
  });

  it('refuses the duplicate at execution time and executes the keeper once', async () => {
    const calls: string[] = [];
    const execute = async (): Promise<UnitExecution> => {
      calls.push('run');
      return success;
    };
    const fabric = await fabricWith({ [TEAM_ALPHA]: execute, [TEAM_BETA]: execute });
    const run = await fabric.run(
      plan([unit({ unit_id: 'unt_a', brain_id: TEAM_ALPHA }), unit({ unit_id: 'unt_b', brain_id: TEAM_BETA })]),
    );
    expect(calls).toHaveLength(1);
    expect(run.duplicate_prevented).toEqual(['unt_b=unt_a']);
    expect(run.units.map((outcome) => outcome.status).sort()).toEqual(['skipped_duplicate', 'succeeded']);
    expect(run.parallelism).toMatchObject({ graph_width: 1, executed_units: 1, duplicate_units: 1 });
  });

  it('runs a deliberate hand-off on both sides', async () => {
    const calls: string[] = [];
    const execute = async (): Promise<UnitExecution> => {
      calls.push('run');
      return success;
    };
    const fabric = await fabricWith({ [TEAM_ALPHA]: execute, [TEAM_BETA]: execute });
    const run = await fabric.run(
      plan([
        unit({ unit_id: 'unt_a', brain_id: TEAM_ALPHA }),
        unit({ unit_id: 'unt_b', brain_id: TEAM_BETA, depends_on: ['unt_a'] }),
      ]),
    );
    expect(calls).toHaveLength(2);
    expect(run.duplicate_prevented).toEqual([]);
  });

  it('separates task-graph width from observed execution overlap', async () => {
    let started = 0;
    let release: () => void = () => undefined;
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = async (): Promise<UnitExecution> => {
      started += 1;
      if (started === 2) release();
      await bothStarted;
      return success;
    };
    const fabric = await fabricWith({ [TEAM_ALPHA]: execute, [TEAM_BETA]: execute });
    const run = await fabric.run(
      plan([
        unit({ unit_id: 'unt_ui', brain_id: TEAM_ALPHA, action: 'implement' }),
        unit({ unit_id: 'unt_api', brain_id: TEAM_BETA, action: 'expose-api' }),
      ]),
    );
    expect(run.parallelism).toMatchObject({ graph_width: 2, observed_max_concurrency: 2, executed_units: 2 });
  });
});

const MISSION = 'msn_reward';

function claim(overrides: Partial<OutcomeClaim> = {}): OutcomeClaim {
  return {
    claim_id: 'clm_task_1',
    task_id: 'task_1',
    brain_id: 'brn_team_alpha',
    context_id: 'ctx_team_brn_team_alpha',
    evaluator_id: 'eval_independent_1',
    evaluator_group: 'verification',
    evaluator_kind: 'independent',
    claimed_outcome: 'success',
    confidence: 1,
    evidence_ids: ['evd_independent'],
    summary: 'independent verification',
    claimed_at: NOW,
    ...overrides,
  };
}

function evidence(overrides: Partial<Omit<OriginalEvidence, 'digest'>> = {}): Omit<OriginalEvidence, 'digest'> {
  return {
    evidence_id: 'evd_independent',
    mission_id: MISSION,
    task_id: 'task_1',
    attempt_id: 'exec_task_1_1',
    producer_brain_id: 'brn_verifier',
    producer_agent_id: null,
    producer_context_id: 'ctx_verifier',
    producer_kind: 'independent',
    evidence_level: 'verified',
    claimed_outcome: 'success',
    observed_outcome: 'success',
    payload: { check: 'artifact exists' },
    produced_at: NOW,
    supersedes: null,
    ...overrides,
  };
}

function execution(overrides: Partial<ExecutionRecord> = {}): ExecutionRecord {
  return {
    task_id: 'task_1',
    attempt_id: 'exec_task_1_1',
    agent_id: 'agt_alpha1',
    brain_id: 'brn_team_alpha',
    context_id: 'ctx_team_brn_team_alpha',
    status: 'succeeded',
    committed: true,
    evidence_ids: ['evd_self'],
    started_at: NOW,
    ended_at: NOW,
    ...overrides,
  };
}

async function evaluateWith(executions: ExecutionRecord[], claims: OutcomeClaim[] = [
  claim(),
  claim({ claim_id: 'clm_second', evaluator_id: 'eval_independent_2', evaluator_group: 'verification_b', evidence_ids: ['evd_independent_2'] }),
]) {
  const port = await InMemoryEvaluationEvidence.create();
  await port.putEvidence(evidence());
  await port.putEvidence(evidence({ evidence_id: 'evd_independent_2' }));
  for (const entry of executions) port.putExecution(entry);
  const role = new CentralEvaluationRole({ central_brain_id: 'brn_core', port, now: () => NOW });
  const context = role.openContext({ context_id: 'ctx_eval_1', kind: 'evaluation', purpose: 'reward test' });
  return role.evaluate({
    mission_id: MISSION,
    task_ids: ['task_1'],
    claims,
    executing_context_ids: ['ctx_team_brn_team_alpha', 'ctx_central_exec'],
    evaluation_context_id: context.context_id,
    minority_findings: [],
    decided_at: NOW,
  });
}

function observe(decision: Awaited<ReturnType<typeof evaluateWith>>) {
  return buildRewardObservation(decision, {
    reward_id: 'rwd_retry',
    brain_id: 'brn_team_alpha',
    subject_id: 'brn_team_alpha',
    domain: 'analysis',
    observed_at: NOW,
  });
}

function values(observation: ReturnType<typeof buildRewardObservation>) {
  return Object.fromEntries(observation.dimensions.map((dimension) => [dimension.dimension, dimension.value]));
}

describe('evidence-based reward', () => {
  it('prices retries and rework from execution records', async () => {
    const clean = values(observe(await evaluateWith([execution()])));
    const retried = values(
      observe(
        await evaluateWith([
          execution({ attempt_id: 'exec_task_1_1', status: 'failed', committed: false }),
          execution({ attempt_id: 'exec_task_1_2', status: 'succeeded', committed: true }),
        ]),
      ),
    );
    expect(clean.reliability).toBe(1);
    expect(retried.reliability).toBeLessThan(clean.reliability!);
    expect(retried.recovery_quality).toBe(0.9);
  });

  it('prices competing commits by two specialists as weaker collaboration', async () => {
    const single = values(observe(await evaluateWith([execution()])));
    const competing = values(
      observe(
        await evaluateWith([
          execution(),
          execution({ attempt_id: 'exec_task_1_2', brain_id: 'brn_team_beta', agent_id: 'agt_beta1' }),
        ]),
      ),
    );
    expect(single.collaboration_quality).toBe(1);
    expect(competing.collaboration_quality).toBe(0.5);
  });

  it('ignores units and tool calls that carry no evidence for this task', async () => {
    const lean = values(observe(await evaluateWith([execution()])));
    const padded = values(
      observe(
        await evaluateWith([
          execution(),
          execution({ task_id: 'task_other', attempt_id: 'exec_other_1' }),
          execution({ task_id: 'task_other', attempt_id: 'exec_other_2', agent_id: 'agt_noise' }),
        ]),
      ),
    );
    expect(padded).toEqual(lean);
  });

  it('reports BLOCKED instead of a reward when evidence cannot support it', async () => {
    const engine = new RewardEngine(new InMemoryLearningStore(), [
      { ...AGGREGATION_POLICY_V1, applies_to_domains: ['analysis'] },
    ], () => NOW);
    const rejected = await evaluateWith(
      [execution()],
      [claim({ evaluator_kind: 'producer', evidence_ids: ['evd_self'] })],
    );
    const observation = observe(rejected);
    expect(observation.outcome).toBe('failure');
    const assessment = await engine.assess(observation);
    expect(assessment.learning_status).toBe('blocked');
    expect(assessment.usable_for_learning).toBe(false);
    expect(assessment.blockers.length).toBeGreaterThan(0);
  });

  it('keeps an independently evidenced success usable', async () => {
    const engine = new RewardEngine(new InMemoryLearningStore(), [
      { ...AGGREGATION_POLICY_V1, applies_to_domains: ['analysis'] },
    ], () => NOW);
    const assessment = await engine.assess(observe(await evaluateWith([execution()])));
    expect(assessment.learning_status).toBe('usable');
    expect(assessment.usable_for_learning).toBe(true);
  });
});
