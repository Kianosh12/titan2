import { describe, expect, it } from 'vitest';
import {
  findOwnershipDisputes,
  validateBrainOwnership,
  validateOwnershipCoherence,
} from '../src/contracts/ownership.js';
import { domainScope, localBrain, ownershipFor } from './m2-fixtures.js';
import { teamBrain } from './fixtures.js';

describe('ownership contracts', () => {
  it('accepts a valid department ownership', () => {
    const ownership = ownershipFor('brn_team', {
      parent_brain_id: 'brn_core' as never,
      domain_scopes: [],
      department_scopes: [{ scope_id: 'scp_dept', department_id: 'dept_platform', domain: 'core', exclusive: true }],
    });
    expect(validateBrainOwnership(ownership).department_scopes).toHaveLength(1);
  });

  it('accepts a valid unit ownership', () => {
    const ownership = ownershipFor('brn_local', {
      parent_brain_id: 'brn_team' as never,
      domain_scopes: [],
      unit_scopes: [{ scope_id: 'scp_unit', unit_id: 'unt_frontend' as never, department_id: 'dept_platform', exclusive: true }],
    });
    expect(validateBrainOwnership(ownership).unit_scopes).toHaveLength(1);
  });

  it('accepts a valid team ownership', () => {
    const ownership = ownershipFor('brn_team', {
      parent_brain_id: 'brn_core' as never,
      domain_scopes: [],
      team_ownerships: [
        { team_id: 'tm_core' as never, managing_team_brain_id: 'brn_team' as never, member_agent_ids: [] },
      ],
    });
    expect(validateBrainOwnership(ownership).team_ownerships).toHaveLength(1);
  });

  it('rejects a brain without any scope', () => {
    const ownership = ownershipFor('brn_local', {
      domain_scopes: [],
      department_scopes: [],
      unit_scopes: [],
      team_ownerships: [],
    });
    expect(() => validateBrainOwnership(ownership)).toThrow(/at least one domain, department, unit or team/);
  });

  it('rejects a brain that is its own parent', () => {
    expect(() => validateBrainOwnership(ownershipFor('brn_local', { parent_brain_id: 'brn_local' as never }))).toThrow(
      /its own parent/,
    );
  });
});

describe('ownership coherence', () => {
  it('rejects two exclusive claims on one domain and names the claimants', () => {
    const first = ownershipFor('brn_local');
    const second = ownershipFor('brn_team', { parent_brain_id: 'brn_core' as never });
    expect(() => validateOwnershipCoherence([first, second])).toThrow(/conflicting_domain/);
    const disputes = findOwnershipDisputes([first, second]);
    expect(disputes[0]?.kind).toBe('conflicting_domain');
    expect(disputes[0]?.claimant_brain_ids).toEqual(['brn_local', 'brn_team']);
    expect(disputes[0]?.resolution).toBe('reject_or_arbitrate');
  });

  it('allows two non-exclusive readers of the same domain', () => {
    const shared = domainScope('core', false);
    const first = ownershipFor('brn_local', { domain_scopes: [shared] });
    const second = ownershipFor('brn_team', { parent_brain_id: null, domain_scopes: [shared] });
    expect(() => validateOwnershipCoherence([first, second])).not.toThrow();
  });

  it('rejects an orphan ownership record', () => {
    expect(() => validateOwnershipCoherence([ownershipFor('brn_local', { parent_brain_id: 'brn_missing' as never })])).toThrow(
      /unknown parent brain/,
    );
  });

  it('rejects a team managed by two different brains', () => {
    const first = ownershipFor('brn_local', {
      parent_brain_id: 'brn_core' as never,
      team_ownerships: [{ team_id: 'tm_core' as never, managing_team_brain_id: 'brn_local' as never, member_agent_ids: [] }],
    });
    const second = ownershipFor('brn_team', {
      parent_brain_id: 'brn_core' as never,
      team_ownerships: [{ team_id: 'tm_core' as never, managing_team_brain_id: 'brn_team' as never, member_agent_ids: [] }],
    });
    expect(() => validateOwnershipCoherence([first, second])).toThrow(/conflicting_team/);
  });

  it('keeps a team brain distinguishable from the local brain that owns no team', () => {
    expect(teamBrain().type).toBe('team');
    expect(localBrain().type).toBe('local');
    expect(findOwnershipDisputes([])).toEqual([]);
  });
});
