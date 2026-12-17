import { describe, expect, it } from 'vitest';
import { BrainOrganization } from '../src/organization/brain-organization.js';
import { AuthorityEnforcer } from '../src/authority/enforcer.js';
import { ownershipFor } from './m2-fixtures.js';
import type { BrainContractV2 } from '../src/contracts/local-brain.js';
import { centralBrain, localBrain } from './m2-fixtures.js';
import { NOW, teamBrain } from './fixtures.js';

function governedOrganization() {
  const organization = new BrainOrganization();
  const central = centralBrain({
    brain_id: 'brn_core' as never,
    domain: 'mission',
    scope: { domains: ['mission', 'engineering'], mission_ids: [], unit_ids: [], team_ids: [] },
  });
  const team = teamBrain({
    brain_id: 'brn_team' as never,
    domain: 'engineering',
    scope: { domains: ['engineering'], mission_ids: [], unit_ids: [], team_ids: [] },
  });
  const local = localBrain({
    domain: 'engineering',
    scope: { domains: ['engineering'], mission_ids: [], unit_ids: [], team_ids: [] },
  });
  organization.addBrain(central);
  organization.addBrain(team);
  organization.addBrain(local);
  organization.addOwnership(
    ownershipFor('brn_core', {
      domain_scopes: [
        { scope_id: 'scp_mission', domain: 'mission', exclusive: true },
        { scope_id: 'scp_engineering_central', domain: 'engineering', exclusive: false },
      ],
    }),
  );
  organization.addOwnership(
    ownershipFor('brn_team', {
      parent_brain_id: 'brn_core' as never,
      domain_scopes: [{ scope_id: 'scp_engineering_wide', domain: 'engineering', exclusive: false }],
    }),
  );
  organization.addOwnership(
    ownershipFor('brn_local', {
      parent_brain_id: 'brn_team' as never,
      domain_scopes: [{ scope_id: 'scp_engineering', domain: 'engineering', exclusive: true }],
    }),
  );
  return organization;
}

describe('organization integration', () => {
  it('registers central, team and local brains and validates the whole structure', () => {
    const organization = governedOrganization();
    expect(organization.localBrains()).toHaveLength(1);
    expect(() => organization.validate()).not.toThrow();
    expect(organization.isAncestor('brn_core', 'brn_local')).toBe(true);
    expect(organization.descendants('brn_team').map((brain) => brain.brain_id)).toEqual(['brn_local']);
  });

  it('keeps the Phase 1 graph valid for central + team only', () => {
    const organization = new BrainOrganization();
    organization.addBrain(centralBrain());
    organization.addBrain(teamBrain());
    organization.addOwnership(ownershipFor('brn_core'));
    organization.addOwnership(ownershipFor('brn_team', { parent_brain_id: 'brn_core' as never }));
    expect(() => organization.graph.validate()).not.toThrow();
  });

  it('refuses a brain without an ownership record', () => {
    const organization = new BrainOrganization();
    organization.addBrain(centralBrain());
    expect(() => organization.validate()).toThrow(/no ownership record/);
  });

  it('refuses duplicate brain registration', () => {
    const organization = new BrainOrganization();
    organization.addBrain(centralBrain());
    expect(() => organization.addBrain(centralBrain())).toThrow(/already registered/);
  });

  it('refuses ownership that claims a domain outside the brain scope', () => {
    const organization = governedOrganization();
    const extra = new BrainOrganization();
    for (const brain of organization.brains()) extra.addBrain(brain);
    extra.addOwnership(ownershipFor('brn_core', { domain_scopes: [{ scope_id: 'scp_finance', domain: 'finance', exclusive: true }] }));
    expect(() => extra.validate()).toThrow(/outside the brain scope/);
  });

  it('refuses an ownership record for an unknown brain', () => {
    const organization = new BrainOrganization();
    organization.addBrain(centralBrain());
    expect(() => organization.addOwnership(ownershipFor('brn_local'))).toThrow(/unknown brain/);
  });

  it('lets the central brain create a child brain', () => {
    const organization = governedOrganization();
    const decision = organization.authorizeChild('brn_core', localBrain(), NOW);
    expect(decision.outcome).toBe('allowed');
  });

  it('refuses a local brain creating a child brain', () => {
    const organization = governedOrganization();
    const child = localBrain({
      brain_id: 'brn_local2' as never,
      governance: {
        parent_brain_id: 'brn_local' as never,
        child_brain_ids: [],
        arbitration: 'escalate',
        policy_inheritance: 'inherit_then_override',
      },
    });
    const decision = organization.authorizeChild('brn_local', child, NOW);
    expect(decision.outcome).not.toBe('allowed');
    expect(decision.reasons.map((reason) => reason.code)).toContain('brain_type_not_owner');
  });

  it('resolves a team owner through team ownership', () => {
    const organization = new BrainOrganization();
    organization.addBrain(
      centralBrain({
        brain_id: 'brn_core' as never,
        domain: 'mission',
        scope: { domains: ['mission', 'engineering'], mission_ids: [], unit_ids: [], team_ids: [] },
      }),
    );
    organization.addBrain(teamBrain({ brain_id: 'brn_team' as never, domain: 'engineering', scope: { domains: ['engineering'], mission_ids: [], unit_ids: [], team_ids: [] } }));
    organization.addBrain(localBrain({ domain: 'engineering', scope: { domains: ['engineering'], mission_ids: [], unit_ids: [], team_ids: [] } }));
    organization.addOwnership(
    ownershipFor('brn_core', {
      domain_scopes: [
        { scope_id: 'scp_mission', domain: 'mission', exclusive: true },
        { scope_id: 'scp_engineering_central', domain: 'engineering', exclusive: false },
      ],
    }),
  );
    organization.addOwnership(
      ownershipFor('brn_team', {
        parent_brain_id: 'brn_core' as never,
        domain_scopes: [{ scope_id: 'scp_engineering_wide', domain: 'engineering', exclusive: false }],
      }),
    );
    organization.addOwnership(
      ownershipFor('brn_local', {
        parent_brain_id: 'brn_team' as never,
        domain_scopes: [{ scope_id: 'scp_engineering', domain: 'engineering', exclusive: true }],
        team_ownerships: [
          { team_id: 'tm_frontend' as never, managing_team_brain_id: 'brn_local' as never, member_agent_ids: [] },
        ],
      }),
    );
    expect(() => organization.validate()).not.toThrow();
    expect(organization.ownerOfTeam('tm_frontend')?.brain_id).toBe('brn_local');
    expect(() => organization.addOwnership(ownershipFor('brn_local'))).toThrow(/already has an ownership record/);
  });
});

describe('bounded performance of the enforcement layer', () => {
  it('stays deterministic and bounded across 300 brains and 600 checks', () => {
    const brains: BrainContractV2[] = [centralBrain()];
    for (let index = 0; index < 299; index += 1) {
      brains.push(
        localBrain({
          brain_id: `brn_local${index}` as never,
          domain: 'core',
          decision_rights: ['mission.plan'],
        }),
      );
    }
    const enforcer = new AuthorityEnforcer({ brains });
    const request = {
      request_id: 'req_bench',
      brain: brains[1] as BrainContractV2,
      area: 'local_planning' as const,
      action: 'decide' as const,
      target: { domains: ['core'] },
      now: NOW,
    };
    const started = performance.now();
    let outcome = '';
    for (let index = 0; index < 600; index += 1) outcome = enforcer.check(request).outcome;
    const elapsed = performance.now() - started;
    const repeated = enforcer.check(request);

    expect(outcome).toBe('allowed');
    expect(JSON.stringify(repeated)).toBe(JSON.stringify(enforcer.check(request)));
    expect(elapsed).toBeLessThan(1500);
    // Local observation only: this is not Worker CPU time and says nothing about the 6 ms target.
    expect(Number.isFinite(elapsed)).toBe(true);
  });
});
