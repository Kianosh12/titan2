/**
 * Stage 5 P2 — evolution control plane (Library half).
 *
 * The rules the plane must keep, each pinned by its own test: a diagnosis needs
 * independent origins, task volume proves nothing, healthy samples contradict,
 * quarantined evidence never confirms, competing proposals keep their rejection
 * reasons, a candidate is judged without touching the active organization, and
 * nothing reaches `activated` without a human grant and a policy that allows it.
 */
import { describe, expect, it } from 'vitest';
import { TEAMS } from '../src/engineering-org/teams.js';
import { EXPECTED_SPECIALTY_COUNT, SPECIALTIES } from '../src/engineering-org/specialties/index.js';
import {
  ORGANIZATION_VERSION_SCHEMA,
  canonicalOrganizationVersion,
  organizationDigest,
  organizationVersionId,
} from '../src/organization/version.js';
import {
  EVOLUTION_POLICY_V1,
  EvolutionAggregate,
  EvolutionError,
  assertParentOrganizationVersion,
  classifyAuthorization,
  compareProposals,
  deriveObservations,
  diagnose,
  evaluateProposal,
  generateProposals,
  validateCandidateOrganization,
  type CandidateOrganization,
  type EvolutionDecision,
  type EvolutionDiagnosis,
  type EvolutionEvidenceRef,
  type EvolutionProposal,
  type MissionTaskRecord,
} from '../src/evolution/index.js';

const CLOCK = '2026-12-10T22:30:00.000Z';
const GRANT = { scope: 'activation' as const, granted_by: 'owner', granted_at: '2026-12-10T22:00:00.000Z', reason: 'stage5-p2-test' };

function evidence(id: string, input?: { level?: EvolutionEvidenceRef['level']; quarantined?: boolean; mission?: string }): EvolutionEvidenceRef {
  return {
    kind: 'mission_evidence',
    id,
    mission_id: input?.mission ?? 'msn_a',
    task_id: 'tsk_1',
    level: input?.level ?? 'verified',
    quarantined: input?.quarantined ?? false,
    recorded_at: CLOCK,
  };
}

function task(input: Partial<MissionTaskRecord> & { mission_id: string; task_id: string; root_id: string }): MissionTaskRecord {
  return {
    plan_version: 1,
    agent_id: 'agent-a',
    team: 'backend',
    specialty: 'backend.api',
    capability: 'cap.deploy',
    status: 'completed',
    attempts: 1,
    duration_ms: 1000,
    evidence: [evidence(`ev_${input.mission_id}_${input.task_id}`, { mission: input.mission_id })],
    specialty_known: true,
    capability_known: true,
    help_requests: 0,
    failed_handoffs: 0,
    recorded_at: CLOCK,
    ...input,
  };
}

async function confirmedDiagnosis(records: readonly MissionTaskRecord[]): Promise<EvolutionDiagnosis> {
  const observations = deriveObservations(records);
  const diagnoses = await diagnose(observations, { policy: EVOLUTION_POLICY_V1, diagnosed_at: CLOCK });
  const confirmed = diagnoses.find((diagnosis) => diagnosis.status === 'confirmed');
  if (!confirmed) throw new Error(`expected a confirmed diagnosis, got ${JSON.stringify(diagnoses.map((d) => d.status))}`);
  return confirmed;
}

async function canonicalCandidate(overrides?: Partial<CandidateOrganization>): Promise<CandidateOrganization> {
  const payload = {
    revision: 1,
    default_route: null,
    units: [{ unit_id: 'unit_root', teams: TEAMS.map((team) => ({ domain: team.domain })) }],
  };
  const digest = await organizationDigest(payload);
  const versionId = await organizationVersionId({ revision: 4, source: 'persisted', digest });
  return {
    version_id: versionId,
    revision: 4,
    schema_version: ORGANIZATION_VERSION_SCHEMA,
    digest,
    parent_version_id: (await canonicalOrganizationVersion()).version_id,
    payload,
    ...overrides,
  };
}

function decision(overrides: Partial<EvolutionDecision> = {}): EvolutionDecision {
  return {
    decision_id: 'dec_1',
    proposal_id: 'prop_1',
    proposal_version: 1,
    decision: 'authorize',
    actor: { kind: 'human', id: 'owner' },
    grant: GRANT,
    reason: 'approved after review',
    evidence: [],
    decided_at: CLOCK,
    ...overrides,
  };
}

describe('observation derivation and diagnosis', () => {
  it('confirms a gap from two independent origins in two missions', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ];
    const diagnosis = await confirmedDiagnosis(records);
    expect(diagnosis.kind).toBe('capability_gap');
    expect(diagnosis.subject).toEqual({ kind: 'capability', id: 'cap.deploy' });
    expect(diagnosis.confidence.independent_origins).toBe(2);
    expect(diagnosis.confidence.missions).toBe(2);
    expect(diagnosis.confidence.rules).toContain('task_volume_is_not_evidence');
    expect(diagnosis.evidence.length).toBeGreaterThan(0);
    expect(diagnosis.reason).toBeNull();
  });

  it('refuses to diagnose from a single origin however many rows it carries', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_a', task_id: 'tsk_1_retry', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_a', task_id: 'tsk_1_retry2', root_id: 'run-a', status: 'failed' }),
    ];
    const diagnoses = await diagnose(deriveObservations(records), { policy: EVOLUTION_POLICY_V1, diagnosed_at: CLOCK });
    const capability = diagnoses.find((diagnosis) => diagnosis.subject.id === 'cap.deploy');
    expect(capability?.status).toBe('insufficient_data');
    expect(capability?.reason).toBe('single_origin');
    expect(capability?.confidence.independent_origins).toBe(1);
  });

  it('counts two failures with a shared root as one witness', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'shared', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'shared', status: 'failed' }),
    ];
    const diagnoses = await diagnose(deriveObservations(records), { policy: EVOLUTION_POLICY_V1, diagnosed_at: CLOCK });
    const capability = diagnoses.find((diagnosis) => diagnosis.subject.id === 'cap.deploy');
    expect(capability?.status).toBe('insufficient_data');
    expect(capability?.reason).toBe('single_origin');
  });

  it('rejects a gap when healthy samples dominate', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
      task({ mission_id: 'msn_c', task_id: 'tsk_3', root_id: 'run-c', status: 'completed' }),
      task({ mission_id: 'msn_d', task_id: 'tsk_4', root_id: 'run-d', status: 'completed' }),
    ];
    const diagnoses = await diagnose(deriveObservations(records), { policy: EVOLUTION_POLICY_V1, diagnosed_at: CLOCK });
    const capability = diagnoses.find((diagnosis) => diagnosis.subject.id === 'cap.deploy');
    expect(capability?.status).toBe('rejected');
    expect(capability?.reason).toBe('contradicted_by_healthy_samples');
  });

  it('derives no diagnosis from task volume alone', async () => {
    const records = Array.from({ length: 40 }, (_, index) =>
      task({ mission_id: 'msn_a', task_id: `tsk_${index}`, root_id: `run-${index}`, status: 'completed' }));
    const diagnosisForCapability = (await diagnose(deriveObservations(records), { diagnosed_at: CLOCK }))
      .filter((diagnosis) => diagnosis.kind === 'capability_gap');
    expect(diagnosisForCapability).toHaveLength(0);
  });

  it('does not confirm a diagnosis from claimed-only evidence', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed', evidence: [evidence('ev1', { level: 'claimed' })] }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed', evidence: [evidence('ev2', { level: 'claimed' })] }),
    ];
    const diagnoses = await diagnose(deriveObservations(records), { diagnosed_at: CLOCK });
    const capability = diagnoses.find((diagnosis) => diagnosis.subject.id === 'cap.deploy');
    expect(capability?.status).toBe('insufficient_data');
    expect(capability?.reason).toBe('claimed_evidence_only');
  });

  it('never builds an observation from fully quarantined evidence', () => {
    const quarantined = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed', evidence: [evidence('ev1', { quarantined: true })] }),
    ];
    expect(deriveObservations(quarantined)).toHaveLength(0);
  });

  it('keeps provenance on every observation', async () => {
    const records = [
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ];
    const observations = deriveObservations(records);
    for (const observation of observations) {
      expect(observation.origin_key).toContain(observation.subject.id);
      expect(observation.evidence.length).toBeGreaterThan(0);
      expect(observation.mission_id).toBeTruthy();
    }
  });
});

describe('competing proposals', () => {
  it('produces several candidates for one diagnosis and no proposal for an unconfirmed one', async () => {
    const diagnosis = await confirmedDiagnosis([
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ]);
    const parent = (await canonicalOrganizationVersion()).version_id;
    const proposals = await generateProposals(diagnosis, { parentOrganizationVersion: parent, now: CLOCK, team: 'backend' });
    expect(proposals.length).toBeGreaterThanOrEqual(3);
    expect(new Set(proposals.map((proposal) => proposal.kind)).size).toBe(proposals.length);
    for (const proposal of proposals) {
      expect(proposal.parent_organization_version).toBe(parent);
      expect(proposal.requires_human_authorization).toBe(true);
      expect(proposal.state).toBe('proposed');
      expect(proposal.success_criteria.length).toBeGreaterThan(0);
      expect(proposal.failure_criteria.length).toBeGreaterThan(0);
      expect(proposal.evidence.length).toBe(diagnosis.evidence.length);
      expect(proposal.alternatives.length).toBeGreaterThan(0);
    }

    const insufficient: EvolutionDiagnosis = { ...diagnosis, status: 'insufficient_data', reason: 'single_origin' };
    expect(await generateProposals(insufficient, { parentOrganizationVersion: parent, now: CLOCK })).toHaveLength(0);
  });

  it('refuses a proposal that targets governance', async () => {
    const diagnosis = await confirmedDiagnosis([
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed', capability: 'governance.approvals' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed', capability: 'governance.approvals' }),
    ]);
    const parent = (await canonicalOrganizationVersion()).version_id;
    await expect(generateProposals(diagnosis, { parentOrganizationVersion: parent, now: CLOCK }))
      .rejects.toThrow(EvolutionError);
  });
});

describe('candidate evaluation and comparison', () => {
  it('validates the canonical team/specialty candidate without touching the active organization', async () => {
    const active = await canonicalOrganizationVersion();
    const candidate = await canonicalCandidate();
    const validation = await validateCandidateOrganization(candidate, active.version_id);
    expect(validation.status).toBe('valid');
    expect(validation.team_count).toBe(TEAMS.length);
    expect(validation.specialty_count).toBe(EXPECTED_SPECIALTY_COUNT);
    expect(TEAMS).toHaveLength(11);
    expect(SPECIALTIES).toHaveLength(119);
    // The active version is unchanged by evaluation.
    expect((await canonicalOrganizationVersion()).version_id).toBe(active.version_id);
  });

  it('rejects a candidate whose team set, digest, identity or parent does not match', async () => {
    const active = await canonicalOrganizationVersion();
    const base = await canonicalCandidate();
    const payload = base.payload as { units: { teams: { domain: string }[] }[] };
    const missingTeam = structuredClone(payload);
    missingTeam.units[0]!.teams = missingTeam.units[0]!.teams.slice(1);

    const shapeBroken = await validateCandidateOrganization(
      await canonicalCandidate({ payload: missingTeam, digest: base.digest }),
      active.version_id,
    );
    expect(shapeBroken.violations.map((violation) => violation.code)).toContain('shape_mismatch');
    expect(shapeBroken.violations.map((violation) => violation.code)).toContain('digest_mismatch');

    const digestBroken = await validateCandidateOrganization({ ...base, digest: 'a'.repeat(64) }, active.version_id);
    expect(digestBroken.violations.map((violation) => violation.code)).toContain('digest_mismatch');

    const parentConflict = await validateCandidateOrganization(base, 'orgv_someone_else');
    expect(parentConflict.violations.map((violation) => violation.code)).toContain('parent_version_conflict');

    const identityBroken = await validateCandidateOrganization({ ...base, version_id: 'orgv_forged' }, active.version_id);
    expect(identityBroken.violations.map((violation) => violation.code)).toContain('identity_mismatch');
  });

  it('refuses a candidate that re-homes a specialty', async () => {
    const active = await canonicalOrganizationVersion();
    const base = await canonicalCandidate();
    const payload = structuredClone(base.payload) as Record<string, unknown>;
    const victim = SPECIALTIES[0]!;
    const otherTeam = TEAMS.find((team) => team.key !== victim.team && team.key !== 'quality')!;
    payload.specialties = [{ id: victim.id, team: otherTeam.key }];
    const digest = await organizationDigest(payload);
    const candidate = await canonicalCandidate({
      payload,
      digest,
      version_id: await organizationVersionId({ revision: 4, source: 'persisted', digest }),
    });
    const validation = await validateCandidateOrganization(candidate, active.version_id);
    expect(validation.status).toBe('invalid');
    expect(validation.violations.some((violation) => violation.detail.includes('mapped to'))).toBe(true);
  });

  it('compares competitors by dominance then declared tie-breaks, keeping every reason', async () => {
    const diagnosis = await confirmedDiagnosis([
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ]);
    const parent = (await canonicalOrganizationVersion()).version_id;
    const proposals = await generateProposals(diagnosis, { parentOrganizationVersion: parent, now: CLOCK, team: 'backend' });
    const candidate = await validateCandidateOrganization(await canonicalCandidate(), parent);
    const evaluations = proposals.map((proposal) =>
      evaluateProposal({ proposal, diagnosis, candidate, evaluated_at: CLOCK }));
    const comparison = compareProposals({ diagnosis, evaluations, compared_at: CLOCK });

    expect(comparison.activation).toBe('requires_human_authorization');
    expect(comparison.policy).toBe('dominance_then_lexicographic');
    expect(comparison.evaluations).toHaveLength(proposals.length);
    const totalRejected = comparison.rejected.length + (comparison.recommended_proposal_id ? 1 : 0);
    expect(totalRejected).toBe(proposals.length);
    for (const rejection of comparison.rejected) expect(rejection.reason.length).toBeGreaterThan(0);
    expect(comparison.recommended_proposal_id).not.toBeNull();
  });

  it('selects no candidate and says why when every candidate is invalid', async () => {
    const diagnosis = await confirmedDiagnosis([
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ]);
    const parent = (await canonicalOrganizationVersion()).version_id;
    const proposals = await generateProposals(diagnosis, { parentOrganizationVersion: parent, now: CLOCK });
    const invalid = await validateCandidateOrganization({ ...(await canonicalCandidate()), parent_version_id: 'orgv_other' }, parent);
    const evaluations = proposals.map((proposal) => evaluateProposal({ proposal, diagnosis, candidate: invalid, evaluated_at: CLOCK }));
    const comparison = compareProposals({ diagnosis, evaluations, compared_at: CLOCK });
    expect(comparison.recommended_proposal_id).toBeNull();
    expect(comparison.rejected).toHaveLength(proposals.length);
    expect(comparison.selection_rationale).toContain('no valid candidate survived');
  });
});

describe('lifecycle and authorization', () => {
  async function oneProposal(): Promise<EvolutionProposal> {
    const diagnosis = await confirmedDiagnosis([
      task({ mission_id: 'msn_a', task_id: 'tsk_1', root_id: 'run-a', status: 'failed' }),
      task({ mission_id: 'msn_b', task_id: 'tsk_2', root_id: 'run-b', status: 'failed' }),
    ]);
    const parent = (await canonicalOrganizationVersion()).version_id;
    const proposals = await generateProposals(diagnosis, { parentOrganizationVersion: parent, now: CLOCK, team: 'backend' });
    return proposals.find((proposal) => proposal.kind === 'add_skill') ?? proposals[0]!;
  }

  it('walks proposed → evaluated → … → awaiting_authorization and records each step', async () => {
    const proposal = await oneProposal();
    const aggregate = EvolutionAggregate.open(proposal);
    const steps: { to: 'evaluated' | 'simulated' | 'validated' | 'awaiting_authorization'; at: string }[] = [
      { to: 'evaluated', at: '2026-12-10T22:31:00.000Z' },
      { to: 'simulated', at: '2026-12-10T22:32:00.000Z' },
      { to: 'validated', at: '2026-12-10T22:33:00.000Z' },
      { to: 'awaiting_authorization', at: '2026-12-10T22:34:00.000Z' },
    ];
    for (const step of steps) {
      const transition = await aggregate.transition(
        { to: step.to, actor: { kind: 'system', id: 'evolution-control-plane' }, at: step.at, reason: `gate ${step.to} passed`, evidence: proposal.evidence },
        EVOLUTION_POLICY_V1,
      );
      expect(transition.from).toBe(aggregate.transitions[aggregate.transitions.length - 2]?.to ?? 'proposed');
      expect(transition.parent_organization_version).toBe(proposal.parent_organization_version);
    }
    expect(aggregate.state).toBe('awaiting_authorization');
    expect(aggregate.transitions).toHaveLength(4);
    expect(aggregate.lineage().proposal_id).toBe(proposal.proposal_id);
  });

  it('refuses to skip a gate', async () => {
    const aggregate = EvolutionAggregate.open(await oneProposal());
    await expect(aggregate.transition(
      { to: 'authorized', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'jump', decision: decision() },
      EVOLUTION_POLICY_V1,
    )).rejects.toThrow(/cannot become/);
  });

  it('refuses authorization without a human grant, and refuses a system actor', async () => {
    const proposal = await oneProposal();
    const aggregate = EvolutionAggregate.open(proposal);
    for (const to of ['evaluated', 'simulated', 'validated', 'awaiting_authorization'] as const) {
      await aggregate.transition({ to, actor: { kind: 'system', id: 'plane' }, at: CLOCK, reason: 'gate' }, EVOLUTION_POLICY_V1);
    }

    await expect(aggregate.transition(
      { to: 'authorized', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'no grant', decision: decision({ grant: null }) },
      EVOLUTION_POLICY_V1,
    )).rejects.toThrow(/no governance grant/);

    await expect(aggregate.transition(
      { to: 'authorized', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'self authorized', decision: decision({ actor: { kind: 'system', id: 'plane' } }) },
      EVOLUTION_POLICY_V1,
    )).rejects.toThrow(/only a human may authorize/);

    expect(aggregate.state).toBe('awaiting_authorization');
    const verdict = classifyAuthorization({ proposal, decision: decision({ actor: { kind: 'system', id: 'plane' } }) });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasons.join(' ')).toContain('human');
  });

  it('authorizes with a human grant, then refuses activation because the policy disables it', async () => {
    const proposal = await oneProposal();
    const aggregate = EvolutionAggregate.open(proposal);
    for (const to of ['evaluated', 'simulated', 'validated', 'awaiting_authorization'] as const) {
      await aggregate.transition({ to, actor: { kind: 'system', id: 'plane' }, at: CLOCK, reason: 'gate' }, EVOLUTION_POLICY_V1);
    }
    await aggregate.transition(
      { to: 'authorized', actor: { kind: 'human', id: 'owner' }, at: '2026-12-10T22:40:00.000Z', reason: 'approved', decision: decision({ proposal_id: proposal.proposal_id }) },
      EVOLUTION_POLICY_V1,
    );
    expect(aggregate.state).toBe('authorized');
    await expect(aggregate.transition(
      { to: 'activated', actor: { kind: 'policy', id: 'evolution-policy/1' }, at: '2026-12-10T22:41:00.000Z', reason: 'activate' },
      EVOLUTION_POLICY_V1,
    )).rejects.toThrow(/does not permit activation/);
    expect(aggregate.lineage().decisions).toHaveLength(1);
  });

  it('never activates a structural change, even with a grant and a permissive policy', async () => {
    const base = await oneProposal();
    const structural: EvolutionProposal = { ...base, kind: 'new_specialty', structural_diff: { ...base.structural_diff, op: 'add_specialty', structural: true } };
    const aggregate = EvolutionAggregate.open(structural);
    for (const to of ['evaluated', 'simulated', 'validated', 'awaiting_authorization'] as const) {
      await aggregate.transition({ to, actor: { kind: 'system', id: 'plane' }, at: CLOCK, reason: 'gate' }, EVOLUTION_POLICY_V1);
    }
    await aggregate.transition(
      { to: 'authorized', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'approved', decision: decision({ proposal_id: structural.proposal_id }) },
      EVOLUTION_POLICY_V1,
    );
    await expect(aggregate.transition(
      { to: 'activated', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'activate' },
      { allow_activation: true, allow_structural_activation: false },
    )).rejects.toThrow(/structural organization changes/);
  });

  it('keeps a rejection reason and a supersede link in lineage', async () => {
    const base = await oneProposal();
    const rejected = EvolutionAggregate.open(base);
    const transition = await rejected.transition(
      { to: 'rejected', actor: { kind: 'human', id: 'owner' }, at: CLOCK, reason: 'too invasive for the observed evidence' },
      EVOLUTION_POLICY_V1,
    );
    expect(transition.reason).toBe('too invasive for the observed evidence');
    const lineage = rejected.lineage();
    expect(lineage.state).toBe('rejected');
    expect(lineage.transitions[0]?.reason).toContain('invasive');

    const newer: EvolutionProposal = { ...base, proposal_id: 'prop_newer', version: 2 };
    const aggregate = EvolutionAggregate.open(newer, { supersedes: base.proposal_id });
    await aggregate.transition(
      { to: 'superseded', actor: { kind: 'system', id: 'plane' }, at: CLOCK, reason: `superseded by ${newer.proposal_id}` },
      EVOLUTION_POLICY_V1,
    );
    const supersededLineage = aggregate.lineage({ superseded_by: 'prop_even_newer' });
    expect(supersededLineage.supersedes).toBe(base.proposal_id);
    expect(supersededLineage.superseded_by).toBe('prop_even_newer');
  });

  it('refuses a proposal computed against another parent organization', async () => {
    const proposal = await oneProposal();
    expect(() => assertParentOrganizationVersion(proposal, 'orgv_other')).toThrow(/derived from/);
    expect(() => assertParentOrganizationVersion(proposal, proposal.parent_organization_version)).not.toThrow();
  });

  it('keeps QA, Quality, Tester and Deployment as independent areas', () => {
    const keys = TEAMS.map((team) => team.key);
    expect(keys).toContain('quality');
    expect(keys).toContain('test');
    expect(keys).toContain('deployment');
    const qa = SPECIALTIES.filter((profile) => profile.team === 'quality');
    const tester = SPECIALTIES.filter((profile) => profile.team === 'test');
    expect(qa.length).toBeGreaterThan(0);
    expect(tester.length).toBeGreaterThan(0);
    expect(qa.map((profile) => profile.id)).not.toEqual(tester.map((profile) => profile.id));
  });
});
