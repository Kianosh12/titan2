import { describe, expect, it } from 'vitest';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import type { AuthorityDecisionRecord } from '../src/authority/enforcer.js';
import type { BrainDecision } from '../src/contracts/decision.js';
import {
  DECISION_TYPE_AUTHORITY,
  crossCheckDecisionAuthority,
  verifyDecisionAuthority,
} from '../src/authority/decision-binding.js';
import type { DecisionAuthorityVerificationContext } from '../src/authority/decision-binding.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import { NOW, brainDecision, centralBrain, grant, localBrain, revocation } from './m2-fixtures.js';
import { teamBrain } from './fixtures.js';

const brains = [centralBrain(), teamBrain(), localBrain()];

function context(overrides: Partial<DecisionAuthorityVerificationContext> = {}): DecisionAuthorityVerificationContext {
  return { brains, grants: [], revocations: [], known_mission_ids: ['msn_test'], now: NOW, ...overrides };
}

function authorized(
  decision: BrainDecision,
  request: Record<string, unknown> = {},
  config: { grants?: readonly import('../src/authority/delegation.js').DelegationGrantContract[] } = {},
): AuthorityDecisionRecord {
  const brain = (request.brain as BrainContractV2 | undefined) ?? localBrain();
  return new AuthorityEnforcer({ brains, ...config }).check({
    request_id: 'req_bind_1',
    mission_id: String(decision.mission_id),
    decision_id: String(decision.decision_id),
    brain,
    area: 'local_planning',
    action: 'decide',
    target: decision.scope,
    now: NOW,
    ...request,
  });
}

function reasonCodes(result: { reasons: { code: string }[] }): string[] {
  return result.reasons.map((reason) => reason.code);
}

describe('decision–authority binding', () => {
  it('accepts the record the enforcer produced for this decision and preserves provenance', () => {
    const decision = brainDecision();
    const record = authorized(decision);
    const snapshot = structuredClone(decision);
    const result = verifyDecisionAuthority(decision, record, context());
    expect(result.outcome).toBe('allowed');
    expect(result.record).toBe(record);
    expect(result.request_id).toBe('req_bind_1');
    expect(result.decision_provenance).toEqual(decision.provenance);
    expect(decision).toEqual(snapshot);
  });

  it('refuses a record with no decision/mission identity (the M2.1 legacy shape)', () => {
    const decision = brainDecision();
    const legacy = new AuthorityEnforcer({ brains }).check({
      request_id: 'req_legacy',
      brain: localBrain(),
      area: 'local_planning',
      action: 'decide',
      target: decision.scope,
      now: NOW,
    });
    expect(legacy.decision_id).toBeNull();
    expect(legacy.mission_id).toBeNull();
    expect(reasonCodes(verifyDecisionAuthority(decision, legacy, context()))).toEqual([
      'decision_identity_mismatch',
    ]);
  });

  it('refuses a missing record and a non-allowed record', () => {
    const decision = brainDecision();
    expect(reasonCodes(verifyDecisionAuthority(decision, null, context()))).toEqual(['unbound_record']);

    const escalated = new AuthorityEnforcer({ brains }).check({
      request_id: 'req_esc',
      mission_id: String(decision.mission_id),
      decision_id: String(decision.decision_id),
      brain: localBrain(),
      area: 'local_planning',
      action: 'decide',
      target: { domains: ['finance'] },
      now: NOW,
    });
    expect(escalated.outcome).toBe('requires_escalation');
    expect(reasonCodes(verifyDecisionAuthority(decision, escalated, context()))).toEqual(['record_outcome_not_allowed']);
  });

  it('does not trust caller-supplied authority metadata: every mutation is refused', () => {
    const base = brainDecision();
    const record = authorized(base);

    const mutations: { label: string; decision: BrainDecision; code: string }[] = [
      {
        label: 'brain_id',
        decision: brainDecision({ brain_id: 'brn_team' as never }),
        code: 'brain_identity_mismatch',
      },
      {
        label: 'area',
        decision: brainDecision({ authority_context: { right: 'mission.plan', area: 'mission_evaluation' } }),
        code: 'area_decision_type_mismatch',
      },
      {
        label: 'right',
        decision: brainDecision({ authority_context: { right: 'mission.approve', area: 'local_planning' } }),
        code: 'right_area_mismatch',
      },
      {
        label: 'grant_id',
        decision: brainDecision({
          authority_context: { right: 'mission.plan', area: 'local_planning', grant_id: 'dgr_forged' },
        }),
        code: 'grant_mismatch',
      },
      {
        label: 'action (decision type)',
        decision: brainDecision({ decision_type: 'assignment' }),
        code: 'area_decision_type_mismatch',
      },
      {
        label: 'scope',
        decision: brainDecision({
          scope: { domains: ['core', 'finance'], mission_ids: [], unit_ids: [], team_ids: [] },
        }),
        code: 'decision_scope_exceeds_target',
      },
    ];
    for (const mutation of mutations) {
      const result = verifyDecisionAuthority(mutation.decision, record, context());
      expect(result.outcome, mutation.label).toBe('denied');
      expect(reasonCodes(result), mutation.label).toContain(mutation.code);
    }
  });

  it('refuses a record naming another mission or another brain type', () => {
    const decision = brainDecision();
    const otherMission = authorized(decision, { mission_id: 'msn_other' });
    expect(reasonCodes(verifyDecisionAuthority(decision, otherMission, context()))).toContain('mission_identity_mismatch');

    const wrongType = { ...authorized(decision), brain_type: 'central' } as AuthorityDecisionRecord;
    expect(reasonCodes(verifyDecisionAuthority(decision, wrongType, context()))).toContain('brain_identity_mismatch');
  });

  it('refuses an unregistered brain and an unregistered mission', () => {
    const decision = brainDecision();
    const record = authorized(decision);
    expect(reasonCodes(verifyDecisionAuthority(decision, record, context({ brains: [centralBrain()] })))).toContain(
      'brain_identity_mismatch',
    );
    expect(reasonCodes(verifyDecisionAuthority(decision, record, context({ known_mission_ids: ['msn_other'] })))).toContain(
      'mission_identity_mismatch',
    );
  });

  it('refuses a record that evaluated a different action, area or right', () => {
    const decision = brainDecision();
    const record = authorized(decision);
    for (const [mutation, code] of [
      [{ action: 'delegate' }, 'stale_authority_record'],
      [{ area: 'mission_evaluation' }, 'area_decision_type_mismatch'],
      [{ right: 'mission.approve' }, 'right_area_mismatch'],
    ] as const) {
      const forged = { ...record, ...mutation } as AuthorityDecisionRecord;
      const result = verifyDecisionAuthority(decision, forged, context());
      expect(result.outcome, JSON.stringify(mutation)).toBe('denied');
      expect(reasonCodes(result), JSON.stringify(mutation)).toContain(code);
    }
  });

  it('refuses a decision the contract rejects instead of guessing', () => {
    const decision = brainDecision();
    const record = authorized(decision);
    expect(reasonCodes(verifyDecisionAuthority({ ...decision, rationale_summary: '' }, record, context()))).toEqual([
      'invalid_decision',
    ]);
  });
});

describe('authority area cross-check', () => {
  it('maps every decision type to exactly one action and a known area set', () => {
    for (const [type, entry] of Object.entries(DECISION_TYPE_AUTHORITY)) {
      expect(entry.allowed_areas.length, type).toBeGreaterThan(0);
      expect(['decide', 'delegate', 'assign', 'escalate', 'arbitrate']).toContain(entry.action);
    }
    expect(DECISION_TYPE_AUTHORITY.delegation.action).toBe('delegate');
    expect(DECISION_TYPE_AUTHORITY.assignment.action).toBe('assign');
    expect(DECISION_TYPE_AUTHORITY.escalation.action).toBe('escalate');
    expect(DECISION_TYPE_AUTHORITY.arbitration.action).toBe('arbitrate');
  });

  it('denies a decision whose area is not listed for its type', () => {
    const result = crossCheckDecisionAuthority(
      brainDecision({ decision_type: 'delegation' }),
      localBrain(),
    );
    expect(result.outcome).toBe('denied');
    expect(reasonCodes(result)[0]).toBe('area_decision_type_mismatch');
  });

  it('escalates only a brain-type ownership gap the matrix defines an escalation for', () => {
    const localEscalation = brainDecision({
      decision_type: 'escalation',
      brain_id: 'brn_local' as never,
      authority_context: { right: 'conflict.resolve', area: 'escalation_handling' },
    });
    const escalated = crossCheckDecisionAuthority(localEscalation, localBrain());
    expect(escalated.outcome).toBe('requires_escalation');
    expect(reasonCodes(escalated)[0]).toBe('brain_type_not_owner');

    const centralOnly = brainDecision({
      brain_id: 'brn_team' as never,
      authority_context: { right: 'mission.plan', area: 'mission_governance' },
    });
    expect(crossCheckDecisionAuthority(centralOnly, teamBrain()).outcome).toBe('denied');
    expect(verifyDecisionAuthority(localEscalation, null, context()).outcome).toBe('denied');
  });

  it('match the matrix right for the brain type and deny a mismatch', () => {
    const ok = crossCheckDecisionAuthority(brainDecision(), localBrain());
    expect(ok.expected_right).toBe('mission.plan');
    const wrongRight = crossCheckDecisionAuthority(
      brainDecision({ authority_context: { right: 'mission.assign', area: 'local_planning' } }),
      localBrain(),
    );
    expect(wrongRight.outcome).toBe('denied');
    expect(reasonCodes(wrongRight)[0]).toBe('right_area_mismatch');
  });
});

describe('grant-bound authority', () => {
  const grantFixture = grant({
    grant_id: 'dgr_1',
    grantor_brain_id: 'brn_core' as never,
    grantee_brain_id: 'brn_local' as never,
    decision_rights: ['mission.plan'],
    scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 1 },
  });
  const delegatedDecision = brainDecision({
    authority_context: { right: 'mission.plan', area: 'local_planning', grant_id: 'dgr_1' },
  });
  const delegatedRecord = authorized(delegatedDecision, { delegated_via: 'dgr_1' }, { grants: [grantFixture] });

  it('accepts an active grant from trusted state', () => {
    const result = verifyDecisionAuthority(delegatedDecision, delegatedRecord, context({ grants: [grantFixture] }));
    expect(result.outcome).toBe('allowed');
  });

  it('refuses a revoked grant even though the record allows the decision', () => {
    const result = verifyDecisionAuthority(
      delegatedDecision,
      delegatedRecord,
      context({ grants: [grantFixture], revocations: [revocation()] }),
    );
    expect(result.outcome).toBe('denied');
    expect(reasonCodes(result)[0]).toBe('stale_authority_record');
    expect(result.reasons.map((reason) => reason.message).join(' ')).toMatch(/revoked/);
  });

  it('refuses a grant that is absent from trusted state', () => {
    const result = verifyDecisionAuthority(delegatedDecision, delegatedRecord, context({ grants: [] }));
    expect(result.outcome).toBe('denied');
    expect(result.reasons.map((reason) => reason.message).join(' ')).toMatch(/unknown grant/);
  });

  it('refuses an expired grant even though the record allows the decision', () => {
    const expired = grant({ expires_at: '2026-12-04T00:00:00.000Z', status: 'active' });
    const result = verifyDecisionAuthority(delegatedDecision, delegatedRecord, context({ grants: [expired] }));
    expect(result.outcome).toBe('denied');
    expect(result.reasons.map((reason) => reason.message).join(' ')).toMatch(/expired/);
  });
});
