import { describe, expect, it } from 'vitest';
import {
  MAX_DELEGATION_DEPTH,
  effectiveDelegatedAuthority,
  evaluateGrant,
  validateDelegationChain,
  validateDelegationGrant,
  validateDelegationRevocation,
} from '../src/authority/delegation.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import { centralBrain, grant, localBrain, revocation } from './m2-fixtures.js';
import { NOW, teamBrain } from './fixtures.js';

function chainOf(...brains: BrainContractV2[]): BrainContractV2[] {
  return [centralBrain(), ...brains];
}

describe('delegation grant contract', () => {
  it('accepts a well-formed grant', () => {
    expect(validateDelegationGrant(grant()).grant_id).toBe('dgr_1');
  });

  it('rejects a grant carrying a non-delegable right', () => {
    expect(() => validateDelegationGrant(grant({ decision_rights: ['mission.cancel'] }))).toThrow(/not delegable/);
  });

  it('rejects an expiry that is not after issue', () => {
    expect(() =>
      validateDelegationGrant(grant({ issued_at: '2026-12-05T00:00:00.000Z', expires_at: '2026-12-04T00:00:00.000Z' })),
    ).toThrow(/later than issued_at/);
  });

  it('rejects a revocation without a reason', () => {
    expect(() => validateDelegationRevocation(revocation({ reason: 'x' }))).toThrow(/reason/);
  });
});

describe('delegation chain', () => {
  it('accepts a valid ancestor-to-descendant chain and reports depth', () => {
    const report = validateDelegationChain({ brains: chainOf(teamBrain()), grants: [grant()], now: NOW });
    expect(report.grants).toBe(1);
    expect(report.max_depth_used).toBe(1);
    expect(report.active_grant_ids).toEqual(['dgr_1']);
  });

  it('treats an expired grant as invalid', () => {
    const expired = grant({ expires_at: '2026-12-04T23:59:59.000Z' });
    expect(evaluateGrant(expired, [], NOW).active).toBe(false);
    const authority = effectiveDelegatedAuthority('brn_team', { brains: chainOf(teamBrain()), grants: [expired], now: NOW });
    expect(authority.rights).toEqual([]);
  });

  it('treats a revoked grant as invalid and keeps the revocation auditable', () => {
    const authority = effectiveDelegatedAuthority('brn_team', {
      brains: chainOf(teamBrain()),
      grants: [grant()],
      revocations: [revocation()],
      now: NOW,
    });
    expect(authority.rights).toEqual([]);
    expect(evaluateGrant(grant(), [revocation()], NOW).reasons[0]).toMatch(/revoked by brn_core/);
  });

  it('rejects a grant broader than the grantor holds', () => {
    const team = teamBrain({ decision_rights: ['mission.plan'] });
    expect(() =>
      validateDelegationChain({
        brains: chainOf(team, localBrain()),
        grants: [grant({ grantor_brain_id: 'brn_team' as never, grantee_brain_id: 'brn_local' as never, decision_rights: ['mission.approve'] })],
        now: NOW,
      }),
    ).toThrow(/grantor does not hold/);
  });

  it('rejects a grant over a domain the grantor does not own', () => {
    expect(() =>
      validateDelegationChain({
        brains: chainOf(teamBrain(), localBrain()),
        grants: [
          grant({
            grantor_brain_id: 'brn_team' as never,
            grantee_brain_id: 'brn_local' as never,
            decision_rights: ['mission.plan'],
            scope: { domains: ['finance'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 },
          }),
        ],
        now: NOW,
      }),
    ).toThrow(/grantor does not own/);
  });

  it('rejects delegation flowing upward', () => {
    const local = localBrain();
    expect(() =>
      validateDelegationChain({
        brains: chainOf(teamBrain(), local),
        grants: [
          grant({
            grantor_brain_id: 'brn_local' as never,
            grantee_brain_id: 'brn_team' as never,
            decision_rights: ['mission.plan'],
            scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 },
          }),
        ],
        now: NOW,
      }),
    ).toThrow(/ancestor to a descendant/);
  });

  it('detects a circular delegation graph', () => {
    const local = localBrain();
    expect(() =>
      validateDelegationChain({
        brains: chainOf(teamBrain(), local),
        grants: [
          grant({ grant_id: 'dgr_a', grantor_brain_id: 'brn_team' as never, grantee_brain_id: 'brn_local' as never, decision_rights: ['mission.plan'], scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 1 } }),
          grant({ grant_id: 'dgr_b', grantor_brain_id: 'brn_local' as never, grantee_brain_id: 'brn_team' as never, decision_rights: ['mission.plan'], scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 } }),
        ],
        now: NOW,
      }),
    ).toThrow(/circular delegation/);
  });

  it('refuses a child grant when the parent grant keeps no remaining depth', () => {
    const local = localBrain();
    expect(() =>
      validateDelegationChain({
        brains: chainOf(teamBrain(), local),
        grants: [
          grant({ grant_id: 'dgr_root', scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 } }),
          grant({ grant_id: 'dgr_child', grantor_brain_id: 'brn_team' as never, grantee_brain_id: 'brn_local' as never, decision_rights: ['mission.plan'], scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 } }),
        ],
        now: NOW,
      }),
    ).toThrow(/no remaining delegation depth/);
  });

  it(`bounds a chain at ${MAX_DELEGATION_DEPTH} links`, () => {
    const brains: BrainContractV2[] = [centralBrain()];
    let parent = 'brn_core';
    for (let index = 1; index <= 5; index += 1) {
      const id = `brn_l${index}`;
      brains.push(
        teamBrain({
          brain_id: id as never,
          decision_rights: ['mission.plan'],
          governance: {
            parent_brain_id: parent as never,
            child_brain_ids: [],
            arbitration: 'escalate',
            policy_inheritance: 'inherit_then_override',
          },
        }) as never,
      );
      parent = id;
    }
    const grants = [1, 2, 3, 4, 5].map((index) =>
      grant({
        grant_id: `dgr_${index}`,
        grantor_brain_id: (index === 1 ? 'brn_core' : `brn_l${index - 1}`) as never,
        grantee_brain_id: `brn_l${index}` as never,
        decision_rights: ['mission.plan'],
        scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: Math.max(0, 4 - index) },
      }),
    );
    expect(() => validateDelegationChain({ brains, grants, now: NOW })).toThrow(/exceeds 3 links/);
  });

  it('rejects a revocation by a brain that is neither grantor nor ancestor', () => {
    expect(() =>
      validateDelegationChain({
        brains: chainOf(teamBrain(), localBrain()),
        grants: [grant()],
        revocations: [revocation({ revoked_by_brain_id: 'brn_local' as never })],
        now: NOW,
      }),
    ).toThrow(/only the grantor or one of its ancestors/);
  });

  it('unions the rights of several active grants and ignores revoked ones', () => {
    const team = teamBrain();
    const local = localBrain();
    const grants = [
      grant({ grant_id: 'dgr_a', grantee_brain_id: 'brn_team' as never }),
      grant({
        grant_id: 'dgr_b',
        grantor_brain_id: 'brn_team' as never,
        grantee_brain_id: 'brn_local' as never,
        decision_rights: ['mission.plan'],
        scope: { domains: ['core'], mission_ids: [], unit_ids: [], team_ids: [], max_depth: 0 },
      }),
      grant({ grant_id: 'dgr_c', grantee_brain_id: 'brn_team' as never, decision_rights: ['mission.plan'] }),
    ];
    const authority = effectiveDelegatedAuthority('brn_team', {
      brains: chainOf(team, local),
      grants,
      revocations: [revocation({ grant_id: 'dgr_c' })],
      now: NOW,
    });
    expect(authority.rights).toEqual(['mission.assign']);
    expect(authority.grant_ids).toEqual(['dgr_a']);
  });
});
