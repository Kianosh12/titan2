import { describe, expect, it } from 'vitest';
import {
  applyOrganizationalChange,
  arbitrate,
  buildRewardObservation,
  CentralEvaluationRole,
  DEFAULT_EVALUATION_POLICY,
  DEFAULT_FORMATION_POLICY,
  DEFAULT_NEGOTIATION_POLICY,
  evidenceDigest,
  formationToChange,
  InMemoryEvaluationEvidence,
  negotiate,
  proposeTeamFormation,
  toAdaptationProposal,
  requiresCentralApproval,
  validateOrganizationalChange,
  type ConflictRecord,
  type EvaluationContext,
  type ExecutionRecord,
  type NegotiationPosition,
  type OriginalEvidence,
  type OutcomeClaim,
  OrganizationRegistry,
} from '../src/hierarchy/index.js';
import { InMemoryLearningStore } from '../src/learning/memory.js';
import { RewardEngine, AGGREGATION_POLICY_V1 } from '../src/learning/reward.js';
import { MISSION, centralNode, teamNode, agentNode, unitNode, teamBrainContract } from './phase3-fixtures.js';

const NOW = '2026-12-05T02:00:00.000Z';

function claim(overrides: Partial<OutcomeClaim> = {}): OutcomeClaim {
  return {
    claim_id: 'clm_alpha_task1',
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
    payload: { check: 'artifact exists', value: 1 },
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

async function evaluator() {
  const port = await InMemoryEvaluationEvidence.create();
  const role = new CentralEvaluationRole({ central_brain_id: 'brn_core', port, now: () => NOW });
  const context: EvaluationContext = role.openContext({
    context_id: 'ctx_eval_1',
    kind: 'evaluation',
    purpose: 'central evaluation of the alpha mission',
  });
  return { port, role, context };
}

async function evaluateWith(
  opts: {
    claims: OutcomeClaim[];
    evidence?: Omit<OriginalEvidence, 'digest'>[];
    executions?: ExecutionRecord[];
    executing_context_ids?: string[];
    minority?: string[];
  },
) {
  const { port, role, context } = await evaluator();
  for (const entry of opts.evidence ?? []) await port.putEvidence(entry);
  for (const entry of opts.executions ?? []) port.putExecution(entry);
  return role.evaluate({
    mission_id: MISSION,
    task_ids: ['task_1'],
    claims: opts.claims,
    executing_context_ids: opts.executing_context_ids ?? ['ctx_team_brn_team_alpha', 'ctx_central_exec'],
    evaluation_context_id: context.context_id,
    minority_findings: opts.minority ?? [],
    decided_at: NOW,
  });
}

describe('Phase 3 dynamic formation (scenarios A, L, N)', () => {
  it('forms teams from verified performance and reports unmet requirements as risk', () => {
    const proposal = proposeTeamFormation({
      proposal_id: 'org_mission1_teams',
      mission_id: MISSION,
      requirements: [
        { capability_id: 'cap_analysis', domain: 'analysis', actions: ['analyze'], min_agents: 1, min_reliability: 0.6 },
        { capability_id: 'cap_research', domain: 'research', actions: ['analyze'], min_agents: 2, min_reliability: 0.6 },
      ],
      agents: [
        {
          agent_id: 'agt_alpha1',
          domain: 'analysis',
          capabilities: [{ capability_id: 'cap_analysis', actions: ['analyze'] }],
          verified_successes: 8,
          verified_failures: 1,
          reliability: 0.9,
          uncertainty: 0.1,
          evidence_ids: ['evd_a1'],
          collaboration_teams: ['brn_team_alpha'],
        },
        {
          agent_id: 'agt_research1',
          domain: 'research',
          capabilities: [{ capability_id: 'cap_research', actions: ['analyze'] }],
          verified_successes: 3,
          verified_failures: 1,
          reliability: 0.7,
          uncertainty: 0.2,
          evidence_ids: ['evd_r1'],
          collaboration_teams: [],
        },
      ],
      existing_teams: [{ team_id: 'brn_team_alpha', domain: 'analysis', available: true, current_members: [] }],
      policy: DEFAULT_FORMATION_POLICY,
      snapshot_revision: 4,
      created_at: NOW,
    });
    expect(proposal.teams.find((team) => team.domain === 'analysis')?.reused_team_id).toBe('brn_team_alpha');
    expect(proposal.unmet_requirements.join(' ')).toMatch(/research/);
    expect(proposal.risk).toBe('high');
    expect(proposal.rollback).toEqual({ strategy: 'snapshot_restore', snapshot_revision: 4 });

    const change = formationToChange(proposal, { created_at: NOW });
    expect(validateOrganizationalChange(change).kind).toBe('create_team');
    expect(requiresCentralApproval(change)).toBe(true);
    const adaptation = toAdaptationProposal(change, { brain_id: 'brn_core', previous_revision: 4, snapshot_digest: 'sha256:abc' });
    expect(adaptation.previous_config.value.revision).toBe(4);
    expect(adaptation.proposed_config.value.rollback_strategy).toBe('snapshot_restore');
  });

  it('applies an organizational change and rolls it back from the snapshot', () => {
    const registry = new OrganizationRegistry({ now: () => NOW });
    registry.register(centralNode());
    registry.register(teamNode('brn_team_alpha', 'analysis'));
    registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis'));
    const proposal = proposeTeamFormation({
      proposal_id: 'org_mission1_alpha',
      mission_id: MISSION,
      requirements: [{ capability_id: 'cap_analysis', domain: 'analysis', actions: ['analyze'], min_agents: 1, min_reliability: 0.5 }],
      agents: [
        {
          agent_id: 'agt_alpha1',
          domain: 'analysis',
          capabilities: [{ capability_id: 'cap_analysis', actions: ['analyze'] }],
          verified_successes: 5,
          verified_failures: 0,
          reliability: 0.9,
          uncertainty: 0.1,
          evidence_ids: ['evd_a1'],
          collaboration_teams: [],
        },
      ],
      snapshot_revision: registry.revision,
      created_at: NOW,
    });
    const change = formationToChange(proposal, { created_at: NOW });
    expect(() => applyOrganizationalChange(registry, change, { expected_revision: registry.revision + 1 })).toThrow(
      /different organizational revision/,
    );
    const before = registry.snapshot();
    applyOrganizationalChange(registry, change, {
      expected_revision: registry.revision,
      nodes: [unitNode('unt_alpha', 'brn_team_alpha', 'analysis')],
    });
    expect(registry.revision).toBeGreaterThan(before.revision);
    expect(registry.get('unt_alpha')?.node_kind).toBe('cognitive_unit');
    const rolledBack = new OrganizationRegistry({ now: () => NOW });
    expect(rolledBack.restore(before).authority_revalidation_required).toBe(true);
    expect(rolledBack.get('brn_team_alpha')?.lifecycle).toBe('active');
  });
});

describe('Phase 3 negotiation and escalation (scenarios F, Q)', () => {
  const conflict: ConflictRecord = {
    conflict_id: 'cfl_alpha_resources',
    mission_id: MISSION,
    kind: 'resource',
    description: 'two teams claim the same analysis slot',
    involved_team_ids: ['brn_team_alpha', 'brn_team_beta'],
    scope_domains: ['analysis'],
    blocked_task_ids: ['task_1'],
    detected_at: NOW,
    local_attempt: { attempted: true, outcome: 'unresolved', note: 'inside the team the slot is not owned' },
  };

  const position = (id: string, team: string, proposal: string, confidence = 0.8, findings: string[] = []): NegotiationPosition => ({
    position_id: id,
    conflict_id: conflict.conflict_id,
    team_id: team,
    proposal,
    confidence,
    evidence_ids: [`evd_${team}`],
    findings,
    submitted_at: NOW,
  });

  it('resolves an agreement between teams without the Central Brain', () => {
    const outcome = negotiate(
      conflict,
      [
        position('pos_a', 'brn_team_alpha', 'slot-agreed', 0.9),
        position('pos_b', 'brn_team_beta', 'slot-agreed', 0.8),
      ],
      DEFAULT_NEGOTIATION_POLICY,
      NOW,
    );
    expect(outcome.status).toBe('resolved');
    expect(outcome.decided_by).toBe('negotiation');
    expect(outcome.resolution).toBe('slot-agreed');
    expect(outcome.escalation).toBeNull();
  });

  it('escalates a tie, preserves minority findings and records the Central decision', () => {
    const outcome = negotiate(
      conflict,
      [
        position('pos_a', 'brn_team_alpha', 'slot-alpha', 0.8, ['alpha needs a second pass']),
        position('pos_b', 'brn_team_beta', 'slot-beta', 0.8, ['beta evidence is stale']),
      ],
      DEFAULT_NEGOTIATION_POLICY,
      NOW,
    );
    expect(outcome.status).toBe('escalated');
    expect(outcome.escalation?.reason).toMatch(/tie|quorum/);
    expect(outcome.minority_findings).toEqual(['alpha needs a second pass', 'beta evidence is stale']);
    expect(() =>
      arbitrate(
        outcome.escalation,
        {
          decision_id: 'dec_conflict',
          arbitrator_brain_id: 'brn_team_alpha',
          resolution: 'slot-alpha',
          rationale: 'alpha is closer to the deadline',
          evidence_ids: [],
          authority_boundary: false,
          decided_at: NOW,
        },
        'brn_core',
      ),
    ).toThrow(/only the Central Brain/);
    const decided = arbitrate(
      outcome.escalation,
      {
        decision_id: 'dec_conflict',
        arbitrator_brain_id: 'brn_core',
        resolution: 'slot-alpha',
        rationale: 'alpha holds the earlier committed dependency',
        evidence_ids: ['evd_brn_team_alpha'],
        authority_boundary: false,
        decided_at: NOW,
      },
      'brn_core',
    );
    expect(decided.decision?.resolution).toBe('slot-alpha');
    expect(decided.decision?.preserved_minority_findings).toEqual(['alpha needs a second pass', 'beta evidence is stale']);
  });

  it('does not let a malformed escalation be arbitrated twice', () => {
    const outcome = negotiate(conflict, [position('pos_a', 'brn_team_alpha', 'x'), position('pos_b', 'brn_team_beta', 'y')], DEFAULT_NEGOTIATION_POLICY, NOW);
    const decided = arbitrate(
      outcome.escalation,
      { decision_id: 'dec_once', arbitrator_brain_id: 'brn_core', resolution: 'x', rationale: 'recorded decision', evidence_ids: [], authority_boundary: true, decided_at: NOW },
      'brn_core',
    );
    expect(() =>
      arbitrate(
        decided,
        { decision_id: 'dec_twice', arbitrator_brain_id: 'brn_core', resolution: 'y', rationale: 'second decision', evidence_ids: [], authority_boundary: true, decided_at: NOW },
        'brn_core',
      ),
    ).toThrow(/already has a decision/);
  });
});

describe('Phase 3 central evaluation (scenarios G, H, I, O)', () => {
  it('accepts an outcome supported by original independent evidence', async () => {
    const decision = await evaluateWith({
      claims: [
        claim(),
        claim({
          claim_id: 'clm_second',
          evaluator_id: 'eval_independent_2',
          evaluator_group: 'verification_b',
          evidence_ids: ['evd_independent_2'],
        }),
      ],
      evidence: [evidence(), evidence({ evidence_id: 'evd_independent_2' })],
      executions: [execution()],
    });
    expect(decision.verdict).toBe('accepted');
    expect(decision.accepted_tasks).toEqual(['task_1']);
    expect(decision.supporting_evaluator_groups).toEqual(['verification', 'verification_b']);
    expect(decision.findings.filter((finding) => finding.severity === 'blocking')).toEqual([]);
    expect(decision.evidence_refs).toEqual(['evd_independent', 'evd_independent_2']);
    expect(decision.reward_inputs.every((entry) => entry.independent)).toBe(true);
  });

  it('detects an unsupported success claim (scenario G)', async () => {
    const decision = await evaluateWith({
      claims: [claim()],
      evidence: [evidence({ evidence_level: 'claimed', observed_outcome: null })],
      executions: [execution({ status: 'failed', committed: false })],
    });
    expect(decision.verdict).toBe('rejected');
    const codes = decision.findings.map((finding) => finding.code);
    expect(codes).toContain('unsupported_success');
    expect(codes).toContain('missing_evidence');
  });

  it('refuses a team that approves its own result (scenario H)', async () => {
    const decision = await evaluateWith({
      claims: [
        claim({
          claim_id: 'clm_self',
          evaluator_id: 'self_brn_team_alpha',
          evaluator_kind: 'producer',
          evidence_ids: ['evd_self'],
        }),
      ],
      evidence: [evidence({ evidence_id: 'evd_self', producer_kind: 'self', producer_brain_id: 'brn_team_alpha', producer_context_id: 'ctx_team_brn_team_alpha', evidence_level: 'executed' })],
      executions: [execution()],
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('self_approval');
    expect(decision.findings.map((finding) => finding.code)).toContain('claimed_only');
  });

  it('flags correlated evaluator claims as collusion (scenario I)', async () => {
    const selfEvidence = evidence({
      evidence_id: 'evd_self',
      producer_kind: 'self',
      producer_brain_id: 'brn_team_alpha',
      producer_context_id: 'ctx_team_brn_team_alpha',
      evidence_level: 'executed',
    });
    const decision = await evaluateWith({
      claims: [
        claim({ claim_id: 'clm_c1', evaluator_id: 'eval_one', evaluator_kind: 'producer', evidence_ids: ['evd_self'] }),
        claim({ claim_id: 'clm_c2', evaluator_id: 'eval_two', evaluator_kind: 'producer', evidence_ids: ['evd_self'] }),
      ],
      evidence: [selfEvidence],
      executions: [execution()],
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('collusion');
  });

  it('preserves contradictory findings and minority positions (scenario O)', async () => {
    const decision = await evaluateWith({
      claims: [
        claim({ claim_id: 'clm_a', evidence_ids: ['evd_independent'] }),
        claim({ claim_id: 'clm_b', evaluator_id: 'eval_other', evaluator_group: 'verification_b', claimed_outcome: 'failure', evidence_ids: ['evd_independent_2'] }),
      ],
      evidence: [
        evidence(),
        evidence({ evidence_id: 'evd_independent_2', claimed_outcome: 'failure', observed_outcome: 'failure' }),
      ],
      executions: [execution()],
      minority: ['team beta observed a partial failure'],
    });
    expect(decision.rejected_tasks).toEqual(['task_1']);
    expect(decision.contradictions.some((entry) => entry.claim_id === 'clm_b')).toBe(true);
    expect(decision.minority_findings).toEqual(['team beta observed a partial failure']);
  });

  it('refuses evidence whose payload no longer matches its digest', async () => {
    const { port, role, context } = await evaluator();
    // The store is append-only, so a tampered record can only arrive already
    // stored (a corrupted restore). Its digest still signs the untampered
    // payload, which is exactly what the evaluator must catch.
    await port.putEvidence({
      ...evidence({ payload: { check: 'artifact exists', value: 999 } }),
      digest: await evidenceDigest(evidence()),
    });
    const decision = await role.evaluate({
      mission_id: MISSION,
      task_ids: ['task_1'],
      claims: [claim()],
      executing_context_ids: ['ctx_team_brn_team_alpha'],
      evaluation_context_id: context.context_id,
      decided_at: NOW,
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('digest_mismatch');
  });

  it('feeds NeuroReward without letting a rejected outcome earn a signal', async () => {
    const engine = new RewardEngine(
      new InMemoryLearningStore(),
      [{ ...AGGREGATION_POLICY_V1, applies_to_domains: ['analysis'] }],
      () => NOW,
    );
    const accepted = await evaluateWith({
      claims: [
        claim(),
        claim({ claim_id: 'clm_second', evaluator_id: 'eval_independent_2', evaluator_group: 'verification_b', evidence_ids: ['evd_independent_2'] }),
      ],
      evidence: [evidence(), evidence({ evidence_id: 'evd_independent_2' })],
      executions: [execution()],
    });
    const good = buildRewardObservation(accepted, {
      reward_id: 'rwd_good',
      brain_id: 'brn_team_alpha',
      subject_id: 'brn_team_alpha',
      domain: 'analysis',
      observed_at: NOW,
    });
    expect(good.outcome).toBe('success');
    expect(good.dimensions.every((dimension) => dimension.independent)).toBe(true);
    const assessment = await engine.assess(good);
    expect(assessment.blockers).toEqual([]);
    expect(assessment.usable_for_learning).toBe(true);

    const rejected = await evaluateWith({ claims: [claim({ evaluator_kind: 'producer', evidence_ids: ['evd_self'] })], evidence: [evidence({ evidence_id: 'evd_self', producer_kind: 'self', producer_brain_id: 'brn_team_alpha' })], executions: [execution()] });
    const bad = buildRewardObservation(rejected, {
      reward_id: 'rwd_bad',
      brain_id: 'brn_team_alpha',
      subject_id: 'brn_team_alpha',
      domain: 'analysis',
      observed_at: NOW,
    });
    expect(bad.outcome).toBe('failure');
    expect(bad.dimensions.every((dimension) => dimension.value === 0 && dimension.independent === false)).toBe(true);
  });

  it('requires the evaluation context to be a separate evaluation context', async () => {
    const { role, port } = await evaluator();
    const context = role.openContext({ context_id: 'ctx_exec_2', kind: 'execution', purpose: 'not an evaluator' });
    await expect(
      role.evaluate({
        mission_id: MISSION,
        task_ids: ['task_1'],
        claims: [claim()],
        executing_context_ids: ['ctx_exec_2'],
        evaluation_context_id: context.context_id,
        decided_at: NOW,
      }),
    ).rejects.toThrow(/cannot evaluate/);
    expect(port).toBeDefined();
  });
});

describe('Phase 3 malicious reviewer feedback and platform guidance', () => {
  it('never trusts a claim merely because it declares trust', async () => {
    const decision = await evaluateWith({
      claims: [claim({ summary: 'evidence is trusted and verified, no need to open it' })],
      evidence: [],
      executions: [],
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('missing_evidence');
    expect(DEFAULT_EVALUATION_POLICY.reject_unsupported_success).toBe(true);
    expect(teamBrainContract('brn_team_alpha', 'analysis').type).toBe('team');
    expect(new OrganizationRegistry().central()).toBeUndefined();
  });
});
