import { describe, expect, it } from 'vitest';
import {
  CentralEvaluationRole,
  DEFAULT_NEGOTIATION_POLICY,
  HierarchicalRuntime,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  negotiate,
  negotiationIdFor,
  validateNegotiationOutcome,
  type AgentExecution,
  type ConflictInput,
  type ConflictRecord,
  type MissionPlan,
  type NegotiationOutcome,
  type NegotiationPosition,
} from '../src/hierarchy/index.js';
import { MISSION, agentNode, centralBrainContract, centralNode, teamBrainContract, teamNode } from './phase3-fixtures.js';

const NOW = '2026-12-06T09:00:00.000Z';

async function runtimeFixture() {
  const registry = new OrganizationRegistry({ now: () => NOW });
  registry.register(centralNode());
  registry.register(teamNode('brn_team_alpha', 'analysis'));
  registry.register(teamNode('brn_team_beta', 'research'));
  registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze']));
  registry.register(agentNode('agt_beta1', 'brn_team_beta', 'research', ['analyze']));
  const evidence = await InMemoryEvaluationEvidence.create();
  const evaluation = new CentralEvaluationRole({ central_brain_id: 'brn_core', port: evidence, now: () => NOW });
  const brains = [
    centralBrainContract(),
    teamBrainContract('brn_team_alpha', 'analysis'),
    teamBrainContract('brn_team_beta', 'research'),
  ];
  const runtime = new HierarchicalRuntime({
    mission_id: MISSION,
    central_brain: brains[0]!,
    registry,
    brain_contracts: brains,
    evidence,
    evaluation,
    run_agent: async (task): Promise<AgentExecution> => ({
      status: 'succeeded',
      observed_outcome: 'success',
      self_claimed_outcome: 'success',
      payload: { artifact: `${task.task_id}.txt` },
      committed: true,
    }),
    now: () => NOW,
    max_parallel: 2,
  });
  return { runtime };
}

function basePlan(): MissionPlan {
  return {
    mission_id: MISSION,
    teams: [
      {
        team_id: 'brn_team_alpha',
        tasks: [{ task_id: 't1', agent_id: 'agt_alpha1', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' }],
      },
      {
        team_id: 'brn_team_beta',
        tasks: [{ task_id: 't2', agent_id: 'agt_beta1', capability_id: 'cap_research', action: 'analyze', domain: 'research' }],
      },
    ],
  };
}

function escalatedConflict(): ConflictRecord {
  return {
    conflict_id: 'cfl_global_slot',
    mission_id: MISSION,
    kind: 'resource',
    description: 'both teams need the shared verification slot',
    involved_team_ids: ['brn_team_alpha', 'brn_team_beta'],
    scope_domains: ['analysis', 'research'],
    blocked_task_ids: ['t1', 't2'],
    detected_at: NOW,
    local_attempt: { attempted: true, outcome: 'unresolved', note: 'slot is globally shared' },
  };
}

function resolvedConflict(): ConflictRecord {
  return {
    conflict_id: 'cfl_plan_owner',
    mission_id: MISSION,
    kind: 'plan',
    description: 'both teams want to own the shared checklist',
    involved_team_ids: ['brn_team_alpha', 'brn_team_beta'],
    scope_domains: ['analysis'],
    blocked_task_ids: [],
    detected_at: NOW,
    local_attempt: { attempted: true, outcome: 'unresolved', note: 'ownership is not obvious' },
  };
}

function position(conflict: ConflictRecord, id: string, team: string, proposal: string): NegotiationPosition {
  return {
    position_id: id,
    conflict_id: conflict.conflict_id,
    team_id: team,
    proposal,
    confidence: 0.8,
    evidence_ids: [`evd_${team}`],
    findings: [`${team} keeps its finding`],
    submitted_at: NOW,
  };
}

function splitPositions(conflict: ConflictRecord): NegotiationPosition[] {
  return [
    position(conflict, 'pos_a', 'brn_team_alpha', 'slot-alpha'),
    position(conflict, 'pos_b', 'brn_team_beta', 'slot-beta'),
  ];
}

function agreedPositions(conflict: ConflictRecord): NegotiationPosition[] {
  return [
    position(conflict, 'pos_a', 'brn_team_alpha', 'checklist-alpha'),
    position(conflict, 'pos_b', 'brn_team_beta', 'checklist-alpha'),
  ];
}

function committed(conflict: ConflictRecord, positions: NegotiationPosition[]): NegotiationOutcome {
  return negotiate(conflict, positions, DEFAULT_NEGOTIATION_POLICY, NOW);
}

const ARBITRATION = {
  resolution: 'slot-alpha',
  rationale: 'alpha holds the earlier committed dependency',
  evidence_ids: ['evd_ind_t1'],
  authority_boundary: true,
};

describe('committed negotiation outcomes', () => {
  it('negotiates when no outcome is committed (legacy path)', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = escalatedConflict();
    const plan: MissionPlan = {
      ...basePlan(),
      conflicts: [{ conflict, positions: splitPositions(conflict), arbitration: ARBITRATION }],
    };
    const outcome = await runtime.run(plan);
    expect(outcome.negotiation_sources).toEqual({ computed: 1, replayed: 0 });
    expect(outcome.negotiation).toHaveLength(1);
    expect(outcome.negotiation[0]?.status).toBe('escalated');
    expect(outcome.arbitration).toHaveLength(1);
    expect(outcome.arbitration[0]?.decision?.resolution).toBe('slot-alpha');
  });

  it('replays a committed outcome without renegotiating and still arbitrates centrally', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const committedOutcome = committed(conflict, positions);
    const plan: MissionPlan = {
      ...basePlan(),
      conflicts: [{ conflict, positions, negotiation: committedOutcome, arbitration: ARBITRATION }],
    };
    const outcome = await runtime.run(plan);
    expect(outcome.negotiation_sources).toEqual({ computed: 0, replayed: 1 });
    expect(outcome.negotiation[0]).toEqual(committedOutcome);
    // The runtime is still the only creator of the arbitration decision.
    expect(outcome.arbitration).toHaveLength(1);
    expect(outcome.arbitration[0]?.decision?.decision_id).toBe('dec_global_slot');
  });

  it('negotiates a conflict once across repeated passes and restores', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const first = await runtime.run({
      ...basePlan(),
      conflicts: [{ conflict, positions, arbitration: ARBITRATION }],
    });
    const restoredPlan: MissionPlan = JSON.parse(
      JSON.stringify({
        ...basePlan(),
        conflicts: [{ conflict, positions, negotiation: first.negotiation[0], arbitration: ARBITRATION }],
      }),
    );
    const second = await runtime.run(restoredPlan);
    const third = await runtime.run(restoredPlan);
    expect(first.negotiation_sources).toEqual({ computed: 1, replayed: 0 });
    expect(second.negotiation_sources).toEqual({ computed: 0, replayed: 1 });
    expect(third.negotiation_sources).toEqual({ computed: 0, replayed: 1 });
    expect(second.negotiation[0]).toEqual(first.negotiation[0]);
    expect(third.negotiation[0]).toEqual(first.negotiation[0]);
    expect(JSON.stringify(third.negotiation[0])).toBe(JSON.stringify(first.negotiation[0]));
  });

  it('commits a resolved negotiation without inventing arbitration', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = resolvedConflict();
    const positions = agreedPositions(conflict);
    const committedOutcome = committed(conflict, positions);
    expect(committedOutcome.status).toBe('resolved');
    expect(committedOutcome.escalation).toBeNull();
    const outcome = await runtime.run({
      ...basePlan(),
      conflicts: [{ conflict, positions, negotiation: committedOutcome }],
    });
    expect(outcome.negotiation_sources).toEqual({ computed: 0, replayed: 1 });
    expect(outcome.arbitration).toHaveLength(0);
    expect(outcome.negotiation[0]?.resolution).toBe('checklist-alpha');
  });

  it('refuses a committed outcome that belongs to another conflict', async () => {
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const other: ConflictRecord = { ...escalatedConflict(), conflict_id: 'cfl_other' };
    const foreign = committed(other, positions.map((entry) => ({ ...entry, conflict_id: 'cfl_other' })));
    expect(() => validateNegotiationOutcome(foreign, conflict, positions)).toThrow(/another conflict/);
  });

  it('refuses a committed outcome that does not cover the conflict positions', async () => {
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const narrow = committed(conflict, [positions[0]!, position(conflict, 'pos_c', 'brn_team_beta', 'slot-gamma')]);
    expect(() => validateNegotiationOutcome(narrow, conflict, positions)).toThrow(/does not cover/);
  });

  it('refuses a committed outcome that carries a Central Brain decision', async () => {
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const outcome = committed(conflict, positions);
    const preArbitrated = {
      ...outcome,
      escalation: {
        ...outcome.escalation!,
        decision: {
          decision_id: 'dec_smuggled',
          escalation_id: outcome.escalation!.escalation_id,
          arbitrator_brain_id: 'brn_core',
          resolution: 'slot-alpha',
          rationale: 'decided outside the runtime',
          evidence_ids: [],
          preserved_minority_findings: [],
          decided_at: NOW,
          authority_boundary: true,
        },
      },
    };
    expect(() => validateNegotiationOutcome(preArbitrated, conflict, positions)).toThrow(/Central Brain decision/);
  });

  it('refuses two conflicts with the same identity in one plan', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    const entry = (): ConflictInput => ({ conflict, positions, arbitration: ARBITRATION });
    await expect(runtime.run({ ...basePlan(), conflicts: [entry(), entry()] })).rejects.toThrow(
      /one conflict has one negotiation/,
    );
  });

  it('refuses to settle an escalated conflict without a Central Brain decision', async () => {
    const { runtime } = await runtimeFixture();
    const conflict = escalatedConflict();
    const positions = splitPositions(conflict);
    await expect(
      runtime.run({ ...basePlan(), conflicts: [{ conflict, positions, negotiation: committed(conflict, positions) }] }),
    ).rejects.toThrow(/needs a Central Brain decision/);
  });

  it('derives a stable negotiation id from the conflict id', () => {
    expect(negotiationIdFor('cfl_global_slot')).toBe('neg_global_slot');
    expect(negotiationIdFor('cfl_global_slot')).toBe(negotiationIdFor('cfl_global_slot'));
  });
});
