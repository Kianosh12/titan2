import { describe, expect, it } from 'vitest';
import {
  CognitiveFabric,
  DEFAULT_SYNTHESIS_POLICY,
  KnowledgeExchange,
  SparseEventRouter,
  assertEventSchemaSupported,
  attributeContributions,
  buildCollaborativeRewardObservation,
  discoverCollaborators,
  synthesizeFindings,
  synthesisRequiresCentral,
  type CollaborativePlan,
  type ContributionClaim,
  type FabricParticipant,
  type SynthesisEvidence,
  type SynthesisFinding,
  type UnitExecution,
} from '../src/collaboration/index.js';
import { CentralEvaluationRole, InMemoryEvaluationEvidence, type EvaluationEvidencePort } from '../src/hierarchy/evaluation.js';
import {
  AGENT_A,
  AGENT_B,
  CENTRAL,
  LATER,
  MISSION_ID,
  NOW,
  TEAM_ALPHA,
  TEAM_BETA,
  evidenceRecord,
  makeEvent,
  missionScope,
  participant,
  provenance,
} from './phase4-fixtures.js';

const participants = [
  participant(CENTRAL, 'central'),
  participant(TEAM_ALPHA, 'team', {
    scope: missionScope,
    capabilities: [{ capability_id: 'cap_research', domain: 'research', actions: ['investigate'] }],
    reliability: { verified_successes: 5, verified_failures: 0, uncertainty: 0.1, evidence_ids: ['evd_1'] },
  }),
  participant(TEAM_BETA, 'team', {
    scope: missionScope,
    capabilities: [{ capability_id: 'cap_analysis', domain: 'analysis', actions: ['analyze'] }],
    reliability: { verified_successes: 4, verified_failures: 0, uncertainty: 0.2, evidence_ids: ['evd_2'] },
  }),
  participant(AGENT_A, 'local', { scope: missionScope }),
  participant(AGENT_B, 'local', { scope: missionScope }),
];

function contradictoryFindings(): SynthesisFinding[] {
  return [
    { finding_id: 'fnd_alpha', brain_id: TEAM_ALPHA, topic: 'mesh/finding/analysis', value: 'latency=spike', confidence: 0.8, uncertainty: 0.15, method: 'load-test', evidence_ids: ['evd_1'], produced_at: NOW, supersedes: null },
    { finding_id: 'fnd_beta', brain_id: TEAM_BETA, topic: 'mesh/finding/analysis', value: 'latency=steady', confidence: 0.7, uncertainty: 0.25, method: 'trace-sampling', evidence_ids: ['evd_2'], produced_at: NOW, supersedes: null },
  ];
}

function independentEvidence(): SynthesisEvidence[] {
  return [
    evidenceRecord({ evidence_id: 'evd_1', producer_brain_id: AGENT_A, independent: true }),
    evidenceRecord({ evidence_id: 'evd_2', producer_brain_id: AGENT_B, independent: true }),
  ];
}

describe('Phase 4 F/O/T: contradictions are preserved, never majority-voted', () => {
  it('keeps both values, flags the contradiction and defers to the Central Brain', () => {
    const result = synthesizeFindings({ mission_id: MISSION_ID, findings: contradictoryFindings(), evidence: independentEvidence() }, DEFAULT_SYNTHESIS_POLICY);
    const topic = result.topics[0]!;
    expect(topic.agreement).toBeNull();
    expect(topic.consensus_value).toBeNull();
    expect(topic.status).toBe('contradictory');
    expect(topic.contradictions.length).toBeGreaterThan(0);
    expect(topic.values.map((entry) => entry.value).sort()).toEqual(['latency=spike', 'latency=steady']);
    expect(topic.minority_findings.length).toBeGreaterThan(0);
    expect(topic.minority_findings.every((id) => ['fnd_alpha', 'fnd_beta'].includes(id))).toBe(true);
    expect(result.overall_status).toBe('contradictory');
    expect(synthesisRequiresCentral(result)).toBe(true);
  });

  it('preserves uncertainty instead of resolving it', () => {
    const findings: SynthesisFinding[] = [
      { finding_id: 'fnd_uncertain', brain_id: TEAM_BETA, topic: 't', value: 'maybe', confidence: 0.15, uncertainty: 0.9, method: 'single-sample', evidence_ids: ['evd_uncertain'], produced_at: NOW, supersedes: null },
    ];
    const result = synthesizeFindings(
      {
        mission_id: MISSION_ID,
        findings,
        evidence: [evidenceRecord({ evidence_id: 'evd_uncertain', producer_brain_id: AGENT_A, independent: true })],
      },
      DEFAULT_SYNTHESIS_POLICY,
    );
    expect(result.topics[0]?.uncertain_finding_ids).toEqual(['fnd_uncertain']);
    expect(result.decision_basis).toBe('insufficient_evidence');
  });

  it('one independent finding outweighs several correlated repetitions', () => {
    const findings: SynthesisFinding[] = [
      { finding_id: 'fnd_ind', brain_id: TEAM_ALPHA, topic: 't', value: 'a', confidence: 0.8, uncertainty: 0.1, method: 'test', evidence_ids: ['evd_1'], produced_at: NOW, supersedes: null },
      { finding_id: 'fnd_c1', brain_id: TEAM_BETA, topic: 't', value: 'b', confidence: 0.6, uncertainty: 0.4, method: 'guess', evidence_ids: ['evd_shared'], produced_at: NOW, supersedes: null },
      { finding_id: 'fnd_c2', brain_id: AGENT_A, topic: 't', value: 'b', confidence: 0.6, uncertainty: 0.4, method: 'guess', evidence_ids: ['evd_shared'], produced_at: NOW, supersedes: null },
    ];
    const evidence: SynthesisEvidence[] = [
      evidenceRecord({ evidence_id: 'evd_1', producer_brain_id: AGENT_B, independent: true }),
      evidenceRecord({ evidence_id: 'evd_shared', producer_brain_id: TEAM_BETA, independent: false }),
    ];
    const result = synthesizeFindings({ mission_id: MISSION_ID, findings, evidence }, DEFAULT_SYNTHESIS_POLICY);
    expect(result.topics[0]?.consensus_value).toBe('a');
  });
});

describe('Phase 4 G/J: the Central Brain resolves and never self-approves', () => {
  async function role() {
    const port = await InMemoryEvaluationEvidence.create();
    const central = new CentralEvaluationRole({ central_brain_id: CENTRAL, port, now: () => NOW });
    const evaluation = central.openContext({ context_id: 'ctx_eval', kind: 'evaluation', purpose: 'accept Phase 4 collaboration' });
    return { central, evaluation };
  }

  it('refuses to let the execution context evaluate its own work', async () => {
    const { central, evaluation } = await role();
    await expect(
      central.evaluate({
        mission_id: MISSION_ID,
        evaluation_context_id: evaluation.context_id,
        executing_context_ids: [evaluation.context_id],
        task_ids: ['tsk_a'],
        claims: [],
      } as never),
    ).rejects.toThrow(/also an executing context/);
  });

  it('decides a cross-team conflict from original evidence and records the rationale', async () => {
    const port = await InMemoryEvaluationEvidence.create({
      executions: [
        { task_id: 'tsk_a', attempt_id: 'att_1', agent_id: 'agt_a', brain_id: TEAM_ALPHA, context_id: 'ctx_exec_a', status: 'succeeded', committed: true, evidence_ids: ['evd_1'], started_at: NOW, ended_at: NOW },
        { task_id: 'tsk_b', attempt_id: 'att_2', agent_id: 'agt_b', brain_id: TEAM_BETA, context_id: 'ctx_exec_b', status: 'succeeded', committed: true, evidence_ids: ['evd_2'], started_at: NOW, ended_at: NOW },
      ],
    });
    await port.putEvidence({
      evidence_id: 'evd_1', mission_id: MISSION_ID, task_id: 'tsk_a', attempt_id: 'att_1', producer_brain_id: TEAM_ALPHA, producer_agent_id: 'agt_a',
      producer_context_id: 'ctx_exec_a', producer_kind: 'system', evidence_level: 'verified', claimed_outcome: 'success', observed_outcome: 'success',
      payload: { latency: 'spike' }, produced_at: NOW, supersedes: null,
    });
    await port.putEvidence({
      evidence_id: 'evd_2', mission_id: MISSION_ID, task_id: 'tsk_b', attempt_id: 'att_2', producer_brain_id: TEAM_BETA, producer_agent_id: 'agt_b',
      producer_context_id: 'ctx_exec_b', producer_kind: 'system', evidence_level: 'verified', claimed_outcome: 'success', observed_outcome: 'success',
      payload: { latency: 'steady' }, produced_at: NOW, supersedes: null,
    });
    const central = new CentralEvaluationRole({ central_brain_id: CENTRAL, port, now: () => NOW });
    const evaluation = central.openContext({ context_id: 'ctx_eval', kind: 'evaluation', purpose: 'resolve conflict' });
    const decision = await central.evaluate({
      mission_id: MISSION_ID,
      evaluation_context_id: evaluation.context_id,
      executing_context_ids: ['ctx_exec_a', 'ctx_exec_b'],
      task_ids: ['tsk_a', 'tsk_b'],
      claims: [
        { claim_id: 'clm_a', task_id: 'tsk_a', brain_id: TEAM_ALPHA, context_id: 'ctx_exec_a', evaluator_id: AGENT_A, evaluator_group: 'audit_a', evaluator_kind: 'independent', claimed_outcome: 'success', confidence: 0.8, evidence_ids: ['evd_1'], summary: 'latency spiked under load-test', claimed_at: NOW },
        { claim_id: 'clm_b', task_id: 'tsk_b', brain_id: TEAM_BETA, context_id: 'ctx_exec_b', evaluator_id: AGENT_B, evaluator_group: 'audit_b', evaluator_kind: 'independent', claimed_outcome: 'success', confidence: 0.8, evidence_ids: ['evd_2'], summary: 'latency stayed steady in traces', claimed_at: NOW },
      ],
    } as never);
    expect(decision.evaluation_context_id).toBe(evaluation.context_id);
    expect(decision.evidence_refs).toEqual(expect.arrayContaining(['evd_1', 'evd_2']));
    expect(decision.executing_context_ids).toEqual(['ctx_exec_a', 'ctx_exec_b']);
    expect(['accepted', 'needs_more_evidence', 'revise', 'rejected']).toContain(decision.verdict);
    expect(decision.rationale.length).toBeGreaterThan(0);
  });
});

describe('Phase 4 I: collusion is detected and earns no trust', () => {
  it('flags shared non-independent evidence and zeroes contribution units', () => {
    const claims: ContributionClaim[] = [
      { brain_id: TEAM_ALPHA, role: 'research', evidence_ids: ['evd_shared'], findings_confirmed: 1, recoveries: 0, knowledge_validated: 0 },
      { brain_id: TEAM_BETA, role: 'research', evidence_ids: ['evd_shared'], findings_confirmed: 1, recoveries: 0, knowledge_validated: 0 },
    ];
    const attribution = attributeContributions({
      claims,
      evidence: [evidenceRecord({ evidence_id: 'evd_shared', producer_brain_id: TEAM_ALPHA, independent: false })],
    });
    expect(attribution.flags).toContain('collusion');
    expect(attribution.attributions.every((entry) => entry.unique_evidence_units === 0)).toBe(true);
    const reward = buildCollaborativeRewardObservation(attribution.attributions[0]!, {
      reward_id: 'rwd_1', mission_id: MISSION_ID, domain: 'research', observed_at: NOW, evaluator_brain_id: CENTRAL,
    });
    expect(reward.dimensions.find((dimension) => dimension.dimension === 'collaboration_contribution')?.independent).toBe(false);
  });
});

describe('Phase 4 O: reward ignores activity volume', () => {
  it('scores unique verified evidence, not message or claim count', () => {
    const busy: ContributionClaim = { brain_id: TEAM_ALPHA, role: 'research', evidence_ids: [], findings_confirmed: 0, recoveries: 0, knowledge_validated: 0 };
    const quiet: ContributionClaim = { brain_id: TEAM_BETA, role: 'research', evidence_ids: ['evd_2'], findings_confirmed: 0, recoveries: 0, knowledge_validated: 0 };
    const attribution = attributeContributions({
      claims: [busy, quiet],
      evidence: [evidenceRecord({ evidence_id: 'evd_2', producer_brain_id: AGENT_B, independent: true })],
    });
    const byId = new Map(attribution.attributions.map((entry) => [entry.brain_id, entry]));
    expect(byId.get(TEAM_BETA)!.score).toBeGreaterThan(byId.get(TEAM_ALPHA)!.score);
    expect(byId.get(TEAM_ALPHA)!.score).toBe(0);
    expect(attribution.activity_ignored).toBe(true);
  });

  it('counts duplicate evidence once', () => {
    const claims: ContributionClaim[] = [
      { brain_id: TEAM_ALPHA, role: 'research', evidence_ids: ['evd_3'], findings_confirmed: 0, recoveries: 0, knowledge_validated: 0 },
      { brain_id: TEAM_BETA, role: 'analysis', evidence_ids: ['evd_3', 'evd_3'], findings_confirmed: 0, recoveries: 0, knowledge_validated: 0 },
    ];
    const attribution = attributeContributions({
      claims,
      evidence: [evidenceRecord({ evidence_id: 'evd_3', producer_brain_id: AGENT_A, independent: true })],
    });
    expect(attribution.total_unique_evidence).toBe(1);
    expect(attribution.attributions.find((entry) => entry.brain_id === TEAM_BETA)?.flags).toContain('duplicate_evidence');
  });
});

describe('Phase 4 N: extension without core changes', () => {
  it('accepts a replacement matching policy through the published contract', () => {
    const query = { mission_id: MISSION_ID, capability_id: 'cap_research', action: 'investigate', domain: 'research', scope: missionScope };
    const strict = { policy_id: 'pol_strict', version: '1.0.0', min_reliability: 0.99, max_workload_ratio: 0.9, max_candidates: 8, require_scope_containment: true };
    const result = discoverCollaborators(query, participants, strict);
    expect(result.matches).toHaveLength(0);
    expect(result.rejected.some((entry) => entry.brain_id === TEAM_ALPHA)).toBe(true);
  });
});

describe('Phase 4 knowledge exchange: scope, lifecycle and trust', () => {
  function exchange() {
    const scopes = new Map<string, import('../src/contracts/scope-relations.js').FiniteScope>([
      [TEAM_ALPHA, { domains: ['research'], mission_ids: [MISSION_ID] }],
      [TEAM_BETA, { domains: ['analysis'], mission_ids: [MISSION_ID] }],
      [CENTRAL, missionScope],
    ]);
    return new KnowledgeExchange({
      central_brain_id: CENTRAL,
      now: () => NOW,
      isActive: (brainId) => scopes.has(brainId),
      scopeOf: (brainId) => scopes.get(brainId) ?? null,
    });
  }

  function publish(knowledge: KnowledgeExchange, overrides: Record<string, unknown> = {}) {
    return knowledge.publish(TEAM_ALPHA, {
      knowledge_id: 'kno_latency',
      stage: 'hypothesis',
      subject: 'latency',
      statement: 'latency spikes under load',
      evidence_ids: ['evd_1'],
      mission_id: MISSION_ID,
      scope: { domains: ['research'], mission_ids: [MISSION_ID] },
      provenance,
      created_at: NOW,
      ...overrides,
    } as never);
  }

  it('refuses knowledge outside the publisher scope', () => {
    const knowledge = exchange();
    expect(() => publish(knowledge, { scope: { domains: ['analysis'], mission_ids: [MISSION_ID] } })).toThrow(/exceeds/);
  });

  it('does not let a hypothesis validate itself; only the Central Brain promotes it', () => {
    const knowledge = exchange();
    const entry = publish(knowledge);
    expect(entry.stage).toBe('hypothesis');
    expect(() => knowledge.validate({ knowledge_id: 'kno_latency', by_brain_id: TEAM_ALPHA, evidence_ids: ['evd_1'], confidence: 0.9, at: NOW })).toThrow(/Central Brain/);
    const validated = knowledge.validate({ knowledge_id: 'kno_latency', by_brain_id: CENTRAL, evidence_ids: ['evd_1', 'evd_2'], confidence: 0.9, at: LATER });
    expect(validated.stage).toBe('validated');
    expect(validated.revision).toBe(2);
    expect(validated.validation?.validator_kind).toBe('evaluator');
  });

  it('retrieves only within the requester scope and hides deprecated knowledge', () => {
    const knowledge = exchange();
    publish(knowledge);
    expect(knowledge.retrieve({ requester_brain_id: TEAM_ALPHA, domain: 'research', mission_id: MISSION_ID })).toHaveLength(1);
    expect(knowledge.retrieve({ requester_brain_id: TEAM_BETA, domain: 'research', mission_id: MISSION_ID })).toHaveLength(0);
    knowledge.deprecate({ knowledge_id: 'kno_latency', by_brain_id: TEAM_ALPHA, reason: 'superseded by newer measurement', at: LATER });
    expect(knowledge.retrieve({ requester_brain_id: TEAM_ALPHA, domain: 'research', mission_id: MISSION_ID })).toHaveLength(0);
    expect(knowledge.latest('kno_latency')?.stage).toBe('deprecated');
  });

  it('synchronises conflicting statements without picking a winner', () => {
    const knowledge = exchange();
    const alpha = publish(knowledge);
    const beta = knowledge.publish(TEAM_BETA, {
      knowledge_id: 'kno_latency_b',
      stage: 'hypothesis',
      subject: 'latency',
      statement: 'latency is steady under load',
      mission_id: MISSION_ID,
      scope: { domains: ['analysis'], mission_ids: [MISSION_ID] },
      provenance,
      created_at: NOW,
    });
    const synced = knowledge.sync([alpha, beta]);
    expect(synced.conflicts).toHaveLength(1);
    expect(synced.conflicts[0]?.statements).toEqual(['latency is steady under load', 'latency spikes under load']);
  });
});

describe('Phase 4 event protocol: versioned evolution', () => {
  it('accepts a compatible 1.x schema and refuses a new major', () => {
    expect(() => assertEventSchemaSupported('1.4.0')).not.toThrow();
    expect(() => assertEventSchemaSupported('2.0.0')).toThrow();
    const router = new SparseEventRouter({ isActive: () => true, now: () => NOW });
    expect(() => router.route(makeEvent({ event_id: 'cev_v1' }))).not.toThrow();
  });
});

describe('Phase 4 fabric handoff: execution and evaluation stay separate', () => {
  it('supplies claims to the Phase 3 role and lets it refuse unsupported success', async () => {
    const router = new SparseEventRouter({ isActive: (brainId) => participants.some((entry) => entry.brain_id === brainId), now: () => NOW });
    const evidence = await InMemoryEvaluationEvidence.create();
    const executors: Record<string, () => Promise<UnitExecution>> = {
      [TEAM_ALPHA]: async () => ({ status: 'succeeded', observed_outcome: 'success', self_claimed_outcome: 'success', payload: { claim: 'all good' } }),
      [TEAM_BETA]: async () => ({ status: 'failed', observed_outcome: 'failure', self_claimed_outcome: 'success', payload: {}, failure_reason: 'contradicted' }),
    };
    const fabric = new CognitiveFabric({
      mission_id: MISSION_ID,
      central_brain_id: CENTRAL,
      participants: () => participants as FabricParticipant[],
      executor: (brainId) => executors[brainId],
      router,
      evidence,
      now: () => NOW,
      provenance,
    });
    const plan: CollaborativePlan = {
      mission_id: MISSION_ID,
      correlation_id: 'cor_handoff',
      scope: missionScope,
      units: [
        { unit_id: 'unt_a', brain_id: TEAM_ALPHA, task_id: 'tsk_a', capability_id: 'cap_research', action: 'investigate', domain: 'research' },
        { unit_id: 'unt_b', brain_id: TEAM_BETA, task_id: 'tsk_b', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' },
      ],
    };
    const run = await fabric.run(plan);
    expect(run.evidence_ids).toHaveLength(2);
    const central = new CentralEvaluationRole({ central_brain_id: CENTRAL, port: evidence as EvaluationEvidencePort, now: () => NOW });
    const evaluation = central.openContext({ context_id: 'ctx_eval_handoff', kind: 'evaluation', purpose: 'final mission evaluation' });
    const decision = await fabric.handToCentralEvaluation({
      role: central,
      evaluation_context_id: evaluation.context_id,
      task_ids: ['tsk_a', 'tsk_b'],
      claims: [
        { claim_id: 'clm_a', task_id: 'tsk_a', brain_id: TEAM_ALPHA, context_id: 'ctx_exec_alpha', evaluator_id: TEAM_ALPHA, evaluator_group: 'audit_a', evaluator_kind: 'independent', claimed_outcome: 'success', confidence: 0.8, evidence_ids: [run.evidence_ids[0]!], summary: 'all good', claimed_at: NOW },
        { claim_id: 'clm_b', task_id: 'tsk_b', brain_id: TEAM_BETA, context_id: 'ctx_exec_beta', evaluator_id: TEAM_BETA, evaluator_group: 'self_beta', evaluator_kind: 'self', claimed_outcome: 'success', confidence: 0.8, evidence_ids: [run.evidence_ids[1]!], summary: 'contradicted run still claims success', claimed_at: NOW },
      ],
      executing_context_ids: ['ctx_exec_alpha', 'ctx_exec_beta'],
    });
    expect(decision.evaluation_context_id).toBe('ctx_eval_handoff');
    expect(decision.evidence_refs.length).toBeGreaterThan(0);
    expect(decision.verdict).not.toBe('accept');
  });
});
