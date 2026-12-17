import { describe, expect, it } from 'vitest';
import { AuthorityEnforcer, detectMetadataAuthorityEscalation } from '../src/authority/enforcer.js';
import { AUTHORITY_AREAS, AUTHORITY_MATRIX, NON_DELEGABLE_RIGHTS } from '../src/authority/matrix.js';
import { DECISION_RIGHTS } from '../src/contracts/brain.js';
import { centralBrain, grant, localBrain, revocation } from './m2-fixtures.js';
import { NOW, brain, teamBrain } from './fixtures.js';

function enforce(
  request: {
    brain: ReturnType<typeof localBrain>;
    area: (typeof AUTHORITY_AREAS)[number];
    action?: 'decide' | 'delegate' | 'assign' | 'escalate' | 'arbitrate';
    domains?: string[];
    units?: string[];
    teams?: string[];
    delegated_via?: string;
    evidence_ids?: string[];
  },
  config: ConstructorParameters<typeof AuthorityEnforcer>[0] = {},
) {
  return new AuthorityEnforcer(config).check({
    request_id: 'req_1',
    brain: request.brain,
    area: request.area,
    action: request.action ?? 'decide',
    target: {
      domains: request.domains ?? ['core'],
      ...(request.units ? { unit_ids: request.units } : {}),
      ...(request.teams ? { team_ids: request.teams } : {}),
    },
    ...(request.delegated_via ? { delegated_via: request.delegated_via } : {}),
    ...(request.evidence_ids ? { evidence_ids: request.evidence_ids } : {}),
    now: NOW,
  });
}

describe('authority matrix', () => {
  it('models every brief-mandated authority area over existing decision rights', () => {
    expect(AUTHORITY_AREAS.length).toBeGreaterThanOrEqual(10);
    for (const area of AUTHORITY_AREAS) {
      const rules = AUTHORITY_MATRIX[area];
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) {
        expect(DECISION_RIGHTS).toContain(rule.right);
      }
    }
  });

  it('keeps every non-delegable right central-only in the matrix', () => {
    for (const right of NON_DELEGABLE_RIGHTS) {
      const areas = AUTHORITY_AREAS.filter((area) => AUTHORITY_MATRIX[area].some((rule) => rule.right === right));
      for (const area of areas) {
        for (const rule of AUTHORITY_MATRIX[area].filter((candidate) => candidate.right === right)) {
          if (rule.owners.includes('central') && rule.owners.length === 1) continue;
          expect(rule.delegable).toBe(false);
        }
      }
    }
  });
});

describe('authority enforcement', () => {
  it('lets the central brain govern the mission globally', () => {
    const decision = enforce({ brain: centralBrain(), area: 'mission_governance', domains: ['core', 'finance'] });
    expect(decision.outcome).toBe('allowed');
    expect(decision.right).toBe('mission.plan');
  });

  it('lets a local brain decide inside its own scope', () => {
    const decision = enforce({ brain: localBrain(), area: 'local_planning', domains: ['core'] });
    expect(decision.outcome).toBe('allowed');
  });

  it('sends a local decision outside its scope to escalation', () => {
    const decision = enforce({ brain: localBrain(), area: 'local_planning', domains: ['finance'] });
    expect(decision.outcome).toBe('requires_escalation');
    expect(decision.reasons.map((reason) => reason.code)).toContain('out_of_scope');
  });

  it('requires arbitration for a target spanning an owned and a foreign domain', () => {
    const decision = enforce({ brain: localBrain(), area: 'local_planning', domains: ['core', 'finance'] });
    expect(decision.outcome).toBe('requires_arbitration');
    expect(decision.reasons.map((reason) => reason.code)).toContain('cross_domain_requires_arbitration');
  });

  it('refuses authority claimed through extension metadata', () => {
    const brainWithClaim = localBrain({
      extensions: { capabilities: ['local_brain'], authority: { domains: ['finance'] } },
    });
    expect(detectMetadataAuthorityEscalation(brainWithClaim).escalated).toBe(true);
    const decision = enforce({ brain: brainWithClaim, area: 'local_planning' });
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('metadata_authority_conflict');
  });

  it('does not let a local brain form departments (central governance)', () => {
    const decision = enforce({ brain: localBrain(), area: 'department_formation' });
    expect(decision.outcome).toBe('requires_escalation');
    expect(decision.reasons.map((reason) => reason.code)).toContain('brain_type_not_owner');
  });

  it('does not let a central brain take a team-only area', () => {
    const decision = enforce({ brain: centralBrain(), area: 'agent_assignment' });
    expect(decision.outcome).toBe('denied');
  });

  it('refuses a non-delegable area even when the right is held', () => {
    const team = teamBrain({ decision_rights: ['conflict.resolve'] });
    const decision = enforce({ brain: team as never, area: 'escalation_handling' });
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('non_delegable_area');
  });

  it('denies a right the brain neither holds nor receives', () => {
    const team = teamBrain({ decision_rights: ['mission.plan'] });
    const decision = enforce({ brain: team as never, area: 'delegation' });
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('right_not_held');
  });

  it('allows a right exercised through an active grant', () => {
    const team = teamBrain({ decision_rights: ['mission.plan'] });
    const decision = enforce(
      { brain: team as never, area: 'delegation', delegated_via: 'dgr_1' },
      { brains: [centralBrain(), team as never], grants: [grant()] },
    );
    expect(decision.outcome).toBe('allowed');
    expect(decision.reasons.map((reason) => reason.code)).toContain('delegated_authority');
  });

  it('refuses a right exercised through a revoked grant', () => {
    const team = teamBrain({ decision_rights: ['mission.plan'] });
    const decision = enforce(
      { brain: team as never, area: 'delegation', delegated_via: 'dgr_1' },
      { brains: [centralBrain(), team as never], grants: [grant()], revocations: [revocation()] },
    );
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('invalid_delegation');
  });

  it('requires evidence before accepting evidence', () => {
    const local = localBrain({ decision_rights: ['mission.plan', 'mission.approve'] });
    const missing = enforce({ brain: local, area: 'evidence_acceptance' });
    expect(missing.outcome).toBe('denied');
    expect(missing.reasons.map((reason) => reason.code)).toContain('missing_evidence');

    const accepted = enforce({ brain: local, area: 'evidence_acceptance', evidence_ids: ['evd_1'] });
    expect(accepted.outcome).toBe('allowed');
  });

  it('denies an invalid brain contract with an explicit reason', () => {
    const broken = { ...brain(), charter: '' } as never;
    const decision = enforce({ brain: broken, area: 'mission_governance' });
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('invalid_brain');
  });

  it('refuses escalation from a brain with no parent', () => {
    const decision = enforce({ brain: centralBrain(), area: 'mission_governance', action: 'escalate' });
    expect(decision.outcome).toBe('denied');
    expect(decision.reasons.map((reason) => reason.code)).toContain('invalid_escalation');
  });

  it('refuses arbitration by a non-central brain', () => {
    const team = teamBrain({ decision_rights: ['conflict.resolve'] });
    const decision = enforce({ brain: team as never, area: 'escalation_handling', action: 'arbitrate' });
    expect(decision.outcome).toBe('requires_escalation');
    expect(decision.reasons.map((reason) => reason.code)).toContain('arbitration_requires_central');
  });

  it('records an auditable decision id, area and timestamp without payload bodies', () => {
    const decision = enforce({ brain: localBrain(), area: 'local_planning' });
    expect(decision.request_id).toBe('req_1');
    expect(decision.decided_at).toBe(NOW);
    expect(decision.area).toBe('local_planning');
    expect(JSON.stringify(decision)).not.toMatch(/chain_of_thought|scratchpad/);
  });
});
