import { describe, expect, it } from 'vitest';
import {
  CentralEvaluationRole,
  checkEvidence,
  EVIDENCE_DIGEST_VERSION,
  evidenceDigest,
  evidenceDigestMaterial,
  HierarchicalRuntime,
  InMemoryEvaluationEvidence,
  OrganizationRegistry,
  type EvaluationContext,
  type MissionPlan,
  type OriginalEvidence,
  type OutcomeClaim,
} from '../src/hierarchy/index.js';
import { digestOf } from '../src/durable/canonical.js';
import { MISSION, agentNode, centralBrainContract, centralNode, teamBrainContract, teamNode } from './phase3-fixtures.js';

const NOW = '2026-12-07T00:00:00.000Z';

function record(overrides: Partial<Omit<OriginalEvidence, 'digest'>> = {}): Omit<OriginalEvidence, 'digest'> {
  return {
    evidence_id: 'evd_probe',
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
    evidence_ids: ['evd_probe'],
    summary: 'independent verification',
    claimed_at: NOW,
    ...overrides,
  };
}

async function evaluator() {
  const port = await InMemoryEvaluationEvidence.create();
  const role = new CentralEvaluationRole({ central_brain_id: 'brn_core', port, now: () => NOW });
  const context: EvaluationContext = role.openContext({
    context_id: 'ctx_eval_provenance',
    kind: 'evaluation',
    purpose: 'provenance integrity checks',
  });
  return { port, role, context };
}

describe('Evidence provenance integrity', () => {
  it('signs producer identity and payload with the v2 digest', async () => {
    const port = await InMemoryEvaluationEvidence.create();
    const signed = await port.putEvidence(record());
    expect(signed.digest).toBe(await evidenceDigest(record()));
    expect((evidenceDigestMaterial(record()) as { schema: string }).schema).toBe(EVIDENCE_DIGEST_VERSION);

    const swappedIdentity = { ...signed, producer_brain_id: 'brn_impostor' };
    const identityCheck = await checkEvidence(
      { read: async () => swappedIdentity, listForTask: async () => [], executionsForTask: async () => [] },
      signed.evidence_id,
      claim(),
      new Set(['brn_team_alpha']),
    );
    expect(identityCheck.digestValid).toBe(false);
    expect(identityCheck.digest_version).toBe('invalid');

    const swappedPayload = { ...signed, payload: { check: 'artifact exists', value: 999 } };
    const payloadCheck = await checkEvidence(
      { read: async () => swappedPayload, listForTask: async () => [], executionsForTask: async () => [] },
      signed.evidence_id,
      claim(),
      new Set(['brn_team_alpha']),
    );
    expect(payloadCheck.digestValid).toBe(false);
    expect(payloadCheck.digest_version).toBe('invalid');
  });

  it('recognises legacy payload-only digests and never counts them as valid', async () => {
    const { port, role, context } = await evaluator();
    const legacy = record();
    await port.putEvidence({ ...legacy, digest: await digestOf(legacy.payload) });

    const check = await checkEvidence(port, legacy.evidence_id, claim(), new Set(['brn_team_alpha']));
    expect(check.digest_version).toBe('legacy');
    expect(check.digestValid).toBe(false);

    const decision = await role.evaluate({
      mission_id: MISSION,
      task_ids: ['task_1'],
      claims: [claim()],
      executing_context_ids: ['ctx_team_brn_team_alpha'],
      evaluation_context_id: context.context_id,
      decided_at: NOW,
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('legacy_digest');
  });

  it('derives independence from lineage, not from the producer_kind label', async () => {
    const port = await InMemoryEvaluationEvidence.create();
    const impostor = await port.putEvidence(
      record({ evidence_id: 'evd_label_only', producer_kind: 'independent', producer_brain_id: 'brn_team_alpha', producer_context_id: 'ctx_team_brn_team_alpha' }),
    );
    const check = await checkEvidence(port, impostor.evidence_id, claim(), new Set(['brn_team_alpha']));
    expect(check.independent).toBe(false);
    expect(check.identity_confusion).toBe(true);

    const distinct = await port.putEvidence(record({ evidence_id: 'evd_distinct' }));
    const control = await checkEvidence(port, distinct.evidence_id, claim(), new Set(['brn_team_alpha']));
    expect(control.independent).toBe(true);
    expect(control.identity_confusion).toBe(false);
  });

  it('rejects independence claims contradicted by lineage during evaluation', async () => {
    const { port, role, context } = await evaluator();
    const impostor = await port.putEvidence(
      record({ evidence_id: 'evd_label_only', producer_kind: 'independent', producer_brain_id: 'brn_team_alpha', producer_context_id: 'ctx_team_brn_team_alpha' }),
    );
    const decision = await role.evaluate({
      mission_id: MISSION,
      task_ids: ['task_1'],
      claims: [claim({ evidence_ids: [impostor.evidence_id] })],
      executing_context_ids: ['ctx_team_brn_team_alpha'],
      evaluation_context_id: context.context_id,
      decided_at: NOW,
    });
    expect(decision.verdict).toBe('rejected');
    expect(decision.findings.map((finding) => finding.code)).toContain('identity_confusion');
  });

  it('refuses a second write under the same identity with different content', async () => {
    const port = await InMemoryEvaluationEvidence.create();
    const first = await port.putEvidence(record());
    await expect(port.putEvidence(record({ payload: { check: 'artifact exists', value: 999 } }))).rejects.toMatchObject({
      code: 'revision_conflict',
    });
    // Replaying the same execution (even with a later timestamp) is idempotent.
    const replay = await port.putEvidence({ ...record(), produced_at: '2026-12-07T00:10:00.000Z' });
    expect(replay.digest).toBe(first.digest);
    expect((await port.listForTask('task_1')).length).toBe(1);
  });

  it('gives a re-executed attempt its own evidence identity instead of overwriting', async () => {
    const registry = new OrganizationRegistry({ now: () => NOW });
    registry.register(centralNode());
    registry.register(teamNode('brn_team_alpha', 'analysis'));
    registry.register(agentNode('agt_alpha1', 'brn_team_alpha', 'analysis', ['analyze']));
    const evidence = await InMemoryEvaluationEvidence.create();
    const makeRuntime = () =>
      new HierarchicalRuntime({
        mission_id: MISSION,
        central_brain: centralBrainContract(),
        registry,
        brain_contracts: [centralBrainContract(), teamBrainContract('brn_team_alpha', 'analysis')],
        evidence,
        evaluation: new CentralEvaluationRole({ central_brain_id: 'brn_core', port: evidence, now: () => NOW }),
        run_agent: async (task) => ({
          status: 'succeeded',
          observed_outcome: 'success',
          self_claimed_outcome: 'success',
          payload: { artifact: `${task.task_id}.txt` },
          committed: true,
        }),
        now: () => NOW,
        max_parallel: 1,
      });
    const plan: MissionPlan = {
      mission_id: MISSION,
      teams: [
        {
          team_id: 'brn_team_alpha',
          tasks: [{ task_id: 't1', agent_id: 'agt_alpha1', capability_id: 'cap_analysis', action: 'analyze', domain: 'analysis' }],
        },
      ],
      local_decisions: [],
      independent_evidence: [],
      independent_claims: [],
    };

    const first = await makeRuntime().run(plan);
    const second = await makeRuntime().run(plan);
    expect(first.evidence_ids).toEqual(['evd_t1_1_self']);
    expect(second.evidence_ids).toEqual(['evd_t1_1_self_r2']);
    const stored = await evidence.listForTask('t1');
    expect(stored.map((entry) => entry.evidence_id).sort()).toEqual(['evd_t1_1_self', 'evd_t1_1_self_r2']);
    for (const entry of stored) expect(entry.digest).toBe(await evidenceDigest(entry));
  });
});
