import { describe, expect, it } from 'vitest';
import { LearningError } from '../src/learning/errors.js';
import { validateExperienceRecord, validateKnowledgeRecord } from '../src/learning/contracts.js';
import { attestation, experience, MISSION, NOW, provenance, SCOPE, world } from './learning-fixtures.js';

const VALIDATOR = {
  validator_id: 'eval_independent',
  validator_kind: 'evaluator' as const,
  validated_at: NOW,
  evidence_ids: ['ev_independent_1', 'ev_independent_2'],
  confidence: 0.85,
  independent_sources: 2,
};

describe('M2.6 memory fabric', () => {
  it('rejects a self attestation that claims independence', () => {
    const input = experience({
      attestations: [attestation({ producer_kind: 'self', producer_id: 'brn_architect', independent: true })],
    });
    const { memory } = world();
    return expect(memory.recordExperience(input)).rejects.toThrow(/self attestation cannot be independent/);
  });

  it('derives quarantine from evidence and never consolidates a claim-only experience', async () => {
    const { memory, engine } = world();
    const recorded = await memory.recordExperience(
      experience({
        attestations: [
          attestation({ producer_kind: 'self', producer_id: 'brn_architect', producer_group: 'brn_architect', independent: false, level: 'claimed' }),
        ],
      }),
    );
    expect(recorded.record.quarantined).toBe(true);
    const other = await memory.recordExperience(
      experience({
        attestations: [
          attestation({ producer_kind: 'self', producer_id: 'brn_architect', producer_group: 'brn_architect', independent: false, level: 'claimed' }),
        ],
      }),
    );
    expect(other.record.quarantined).toBe(true);
    const learned = await engine.learn(SCOPE);
    expect(learned.skipped_untrusted).toBe(2);
    expect(learned.proposed).toHaveLength(0);
  });

  it('is append-only: same id with another payload is a conflict, the same bytes are a replay', async () => {
    const { memory } = world();
    const input = experience();
    await memory.recordExperience(input);
    const replay = await memory.recordExperience(input);
    expect(replay.status).toBe('duplicate');
    await expect(memory.recordExperience({ ...input, summary: 'a different story entirely' })).rejects.toBeInstanceOf(LearningError);
    const listed = await memory.listExperiences({ mission_id: MISSION });
    expect(listed).toHaveLength(1);
  });

  it('keeps every revision when knowledge is validated and then contradicted', async () => {
    const { memory } = world();
    const proposed = await memory.proposeKnowledge({
      memory_id: 'knw_pattern_1',
      tier: 'semantic',
      subject: 'strategy:plan_first',
      statement: 'Planning before execution succeeds under low-risk analysis missions.',
      confidence: 0.7,
      uncertainty: 0.3,
      evidence_ids: ['ev_runner_1', 'ev_runner_2'],
      provenance: provenance('consolidated from repeated outcomes'),
      mission_id: MISSION,
      brain_id: SCOPE.brain_id,
      proposed_by: 'local.repeated_outcome',
      created_at: NOW,
    });
    expect(proposed.record.state).toBe('hypothesis');

    const validated = await memory.validateKnowledge('knw_pattern_1', VALIDATOR);
    expect(validated.state).toBe('validated');
    expect(validated.revision).toBe(2);

    const contradicted = await memory.contradict('knw_pattern_1', ['ev_counterexample'], 'ev_counterexample');
    expect(contradicted.state).toBe('contradicted');
    expect(contradicted.contradictions).toEqual(['ev_counterexample']);

    const chain = await memory.revisions('knw_pattern_1');
    expect(chain.map((record) => record.state)).toEqual(['hypothesis', 'validated', 'contradicted']);
    expect(chain[1]?.validation?.validator_id).toBe('eval_independent');
    expect(chain[1]?.state).toBe('validated');
  });

  it('refuses self-validation and validation without enough independent sources', async () => {
    const { memory } = world();
    await memory.proposeKnowledge({
      memory_id: 'knw_pattern_2',
      tier: 'procedural',
      subject: 'avoid:strategy.plan_last',
      statement: 'Avoid planning after execution starts under high-risk missions.',
      confidence: 0.6,
      uncertainty: 0.4,
      evidence_ids: ['ev_failure_1'],
      provenance: provenance(),
      mission_id: MISSION,
      brain_id: SCOPE.brain_id,
      proposed_by: 'local.repeated_outcome',
      created_at: NOW,
    });
    await expect(
      memory.validateKnowledge('knw_pattern_2', { ...VALIDATOR, validator_id: 'local.repeated_outcome' }),
    ).rejects.toThrow(/cannot validate its own/);
    await expect(
      memory.validateKnowledge('knw_pattern_2', { ...VALIDATOR, independent_sources: 1 }),
    ).rejects.toThrow(/independent source/);
    const stored = await memory.get('knw_pattern_2');
    expect(stored?.state).toBe('hypothesis');
  });

  it('scopes mission knowledge and shares brain knowledge deliberately', async () => {
    const { memory } = world();
    for (const [id, share] of [
      ['knw_scoped_mission', 'mission'],
      ['knw_scoped_brain', 'brain'],
    ] as const) {
      await memory.proposeKnowledge({
        memory_id: id,
        tier: 'semantic',
        subject: 'strategy:reuse',
        statement: `Knowledge recorded with ${share} sharing scope for the same brain.`,
        confidence: 0.5,
        uncertainty: 0.5,
        evidence_ids: ['ev_runner_1'],
        provenance: provenance(),
        mission_id: MISSION,
        brain_id: SCOPE.brain_id,
        proposed_by: 'local.repeated_outcome',
        share_scope: share,
        created_at: NOW,
      });
    }
    const missionRecord = await memory.get('knw_scoped_mission');
    const brainRecord = await memory.get('knw_scoped_brain');
    const otherMission = { mission_id: 'msn_other', brain_id: SCOPE.brain_id };
    expect(memory.visibleIn(missionRecord!, otherMission)).toBe(false);
    expect(memory.visibleIn(brainRecord!, otherMission)).toBe(true);
    const otherBrain = { mission_id: MISSION, brain_id: 'brn_other' };
    expect(memory.visibleIn(brainRecord!, otherBrain)).toBe(false);
  });

  it('prunes only expired retention and leaves an auditable tombstone', async () => {
    const { memory } = world();
    await memory.proposeKnowledge({
      memory_id: 'knw_ephemeral_1',
      tier: 'semantic',
      subject: 'scratch:fact',
      statement: 'A scratch observation that expires after the mission window.',
      confidence: 0.4,
      uncertainty: 0.6,
      evidence_ids: ['ev_runner_1'],
      provenance: provenance(),
      mission_id: MISSION,
      brain_id: SCOPE.brain_id,
      proposed_by: 'local.repeated_outcome',
      retention: { class: 'ephemeral', expires_at: '2026-12-04T00:00:00.000Z' },
      created_at: NOW,
    });
    const tombstones = await memory.pruneExpired(NOW);
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0]?.reason).toBe('retention_expired');
    expect(tombstones[0]?.record_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await memory.get('knw_ephemeral_1')).toBeNull();
    expect(await memory.revisions('knw_ephemeral_1')).toHaveLength(1);

    await memory.proposeKnowledge({
      memory_id: 'knw_durable_1',
      tier: 'semantic',
      subject: 'durable:fact',
      statement: 'Validated knowledge is not removed by the retention sweep.',
      confidence: 0.5,
      uncertainty: 0.5,
      evidence_ids: ['ev_runner_1'],
      provenance: provenance(),
      mission_id: MISSION,
      brain_id: SCOPE.brain_id,
      proposed_by: 'local.repeated_outcome',
      created_at: NOW,
    });
    expect(await memory.pruneExpired('2099-01-01T00:00:00.000Z')).toHaveLength(0);
  });

  it('deletes only under a governance grant and records the digest', async () => {
    const { memory } = world();
    await memory.proposeKnowledge({
      memory_id: 'knw_delete_1',
      tier: 'semantic',
      subject: 'subject:delete',
      statement: 'Knowledge that a governed operator explicitly removes.',
      confidence: 0.5,
      uncertainty: 0.5,
      evidence_ids: ['ev_runner_1'],
      provenance: provenance(),
      mission_id: MISSION,
      brain_id: SCOPE.brain_id,
      proposed_by: 'local.repeated_outcome',
      created_at: NOW,
    });
    await expect(
      memory.forget('knw_delete_1', { granted_by: '', scope: 'memory_deletion', reason: 'x', granted_at: NOW }),
    ).rejects.toThrow(/governance grant/);
    const tombstone = await memory.forget('knw_delete_1', {
      granted_by: 'human_operator',
      scope: 'memory_deletion',
      reason: 'subject requested removal',
      granted_at: NOW,
    });
    expect(tombstone.reason).toContain('governed_delete');
    expect(await memory.get('knw_delete_1')).toBeNull();
  });

  it('validates contract shapes at the boundary', () => {
    expect(() =>
      validateExperienceRecord({
        ...experience(),
        experience_id: 'not-an-id',
      }),
    ).toThrow(/exp_/);
    expect(() =>
      validateKnowledgeRecord({
        memory_id: 'knw_bad',
        contract_version: '1.0.0',
        revision: 1,
        tier: 'semantic',
        state: 'validated',
        subject: 'x',
        statement: 'a statement long enough',
        attributes: {},
        confidence: 0.5,
        uncertainty: 0.5,
        evidence_ids: ['ev_1'],
        provenance: provenance(),
        relationships: [],
        validation: null,
        contradictions: [],
        supersedes: null,
        mission_id: MISSION,
        brain_id: SCOPE.brain_id,
        retention: { class: 'durable', expires_at: null },
        created_at: NOW,
        updated_at: NOW,
      }),
    ).toThrow(/validated knowledge requires a validation record/);
  });
});
