// Characterisation baseline pinned before the M2.1 finalization changes.
// These assertions describe behaviour that must survive the finalization:
// the Phase 1/M2.1 decision contract, and the enforcer outcomes/reasons for
// an allowed local decision and an out-of-scope one. If a change below makes
// one of these fail, the change altered protected behaviour.
import { describe, expect, it } from 'vitest';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import { validateBrainDecision } from '../src/contracts/decision.js';
import { NOW, brainDecision, centralBrain, localBrain } from './m2-fixtures.js';

describe('legacy decision fixture (pinned)', () => {
  it('keeps the M2.1 decision document valid', () => {
        const decision = brainDecision();
    expect(validateBrainDecision(decision)).toEqual(decision);
    expect(decision.authority_context).toEqual({ right: 'mission.plan', area: 'local_planning' });
  });

  it('keeps the local planning evaluation allowed with the matrix right', () => {
    const record = new AuthorityEnforcer({ brains: [centralBrain(), localBrain()] }).check({
      request_id: 'req_baseline_local',
      brain: localBrain(),
      area: 'local_planning',
      action: 'decide',
      target: { domains: ['core'] },
      now: NOW,
    });
    expect(record.outcome).toBe('allowed');
    expect(record.right).toBe('mission.plan');
    expect(record.reasons).toEqual([]);
  });

  it('keeps an out-of-scope local decision on the escalation path with a reasoned record', () => {
    const record = new AuthorityEnforcer({ brains: [centralBrain(), localBrain()] }).check({
      request_id: 'req_baseline_out',
      brain: localBrain(),
      area: 'local_planning',
      action: 'decide',
      target: { domains: ['finance'] },
      now: NOW,
    });
    expect(record.outcome).toBe('requires_escalation');
    expect(record.right).toBe('mission.plan');
    expect(record.reasons.map((reason) => reason.code)).toEqual(['out_of_scope']);
  });
});
