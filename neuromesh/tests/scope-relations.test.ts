import { describe, expect, it } from 'vitest';
import type { FiniteScope } from '../src/contracts/scope-relations.js';
import {
  claimCovers,
  compareScopes,
  isScopeContained,
  ownershipClaims,
  ownershipScope,
  scopeIntersection,
  validateOwnershipRelationships,
  validateScopeContainment,
} from '../src/contracts/scope-relations.js';
import { ownershipFor, domainScope } from './m2-fixtures.js';

function scope(domains: string[], units: string[] = [], teams: string[] = [], missions: string[] = []): FiniteScope {
  return { domains, unit_ids: units, team_ids: teams, mission_ids: missions };
}

describe('scope comparison direction and precedence', () => {
  it('reports equal for identical sets', () => {
    expect(compareScopes(scope(['core']), scope(['core'])).relation).toBe('equal');
  });

  it('reports contained_by when the left scope is narrower (a ⊂ b)', () => {
    const narrow = scope(['core'], ['unt_1']);
    const wide = scope(['core', 'finance'], ['unt_1', 'unt_2']);
    expect(compareScopes(narrow, wide).relation).toBe('contained_by');
    expect(compareScopes(wide, narrow).relation).toBe('contains');
  });

  it('reports overlaps for a partial overlap and disjoint for no shared member', () => {
    expect(compareScopes(scope(['core', 'finance']), scope(['finance', 'legal'])).relation).toBe('overlaps');
    expect(compareScopes(scope(['core']), scope(['finance'])).relation).toBe('disjoint');
  });

  it('treats an absent dimension as the empty set, never a wildcard', () => {
    const noUnits: FiniteScope = { domains: ['core'] };
    const comparison = compareScopes(noUnits, scope(['core'], ['unt_1']));
    expect(comparison.relation).toBe('contained_by');
    expect(comparison.intersection.unit_ids).toEqual([]);
    expect(comparison.empty).toBe(false);
    expect(isScopeContained(scope(['core'], [], [], ['msn_9']), noUnits)).toBe(false);
  });

  it('treats the empty scope as the empty set (contained in everything, disjoint in product)', () => {
    const empty: FiniteScope = { domains: [] };
    expect(compareScopes(empty, empty).relation).toBe('equal');
    expect(compareScopes(empty, scope(['core'])).relation).toBe('contained_by');
    expect(scopeIntersection(empty, scope(['core'])).empty).toBe(true);
  });

  it('computes the intersection without dropping dimensions', () => {
    const intersection = scopeIntersection(scope(['core', 'finance'], ['unt_1', 'unt_2']), scope(['finance'], ['unt_2', 'unt_3']));
    expect(intersection).toEqual({
      domains: ['finance'],
      mission_ids: [],
      unit_ids: ['unt_2'],
      team_ids: [],
      empty: false,
    });
    expect(scopeIntersection(scope(['core']), scope(['finance'])).empty).toBe(true);
  });
});

describe('scope containment validation', () => {
  it('accepts a contained child and names every widening value', () => {
    expect(() => validateScopeContainment(scope(['core'], ['unt_1']), scope(['core', 'finance'], ['unt_1']))).not.toThrow();
    expect(() => validateScopeContainment(scope(['core', 'legal']), scope(['core']))).toThrow(/legal/);
  });
});

describe('ownership relationships', () => {
  const parent = ownershipFor('brn_team');
  const child = ownershipFor('brn_local', { parent_brain_id: 'brn_team' as never });

  it('maps ownership onto the four-dimensional model', () => {
    const withUnit = ownershipFor('brn_local', {
      unit_scopes: [{ scope_id: 'scp_u1', unit_id: 'unt_1' as never, department_id: 'dept_core', exclusive: true }],
    });
    expect(ownershipScope(withUnit)).toEqual({ domains: ['core'], mission_ids: [], unit_ids: ['unt_1'], team_ids: [] });
  });

  it('accepts nested parent-child ownership with the same domain', () => {
    expect(() => validateOwnershipRelationships([parent, child])).not.toThrow();
  });

  it('rejects a child that owns a domain its parent does not', () => {
    const expanding = ownershipFor('brn_local', {
      parent_brain_id: 'brn_team' as never,
      domain_scopes: [domainScope('legal')],
    });
    expect(() => validateOwnershipRelationships([parent, expanding])).toThrow(/scope_expansion/);
  });

  it('rejects a child unit outside the parent claim ladder', () => {
    const unitChild = ownershipFor('brn_local', {
      parent_brain_id: 'brn_team' as never,
      domain_scopes: [],
      unit_scopes: [{ scope_id: 'scp_u2', unit_id: 'unt_2' as never, department_id: 'dept_other', exclusive: true }],
    });
    const departmentParent = ownershipFor('brn_team', {
      domain_scopes: [],
      department_scopes: [{ scope_id: 'scp_d1', department_id: 'dept_core', domain: 'core', exclusive: true }],
    });
    expect(() => validateOwnershipRelationships([departmentParent, unitChild])).toThrow(/dept_other/);
    expect(
      claimCovers(
        ownershipClaims(departmentParent).find((claim) => claim.kind === 'department')!,
        ownershipClaims(unitChild).find((claim) => claim.kind === 'unit')!,
      ),
    ).toBe(false);
  });

  it('rejects conflicting exclusive ownership between unrelated brains', () => {
    const first = ownershipFor('brn_a');
    const second = ownershipFor('brn_b');
    expect(() => validateOwnershipRelationships([first, second])).toThrow(/conflicting_exclusive_ownership/);
  });

  it('permits non-exclusive overlap and counts it', () => {
    const first = ownershipFor('brn_a', { domain_scopes: [domainScope('core', false)] });
    const second = ownershipFor('brn_b', { domain_scopes: [domainScope('core', false)] });
    expect(() => validateOwnershipRelationships([first, second])).not.toThrow();
  });

  it('rejects an unknown parent and an ownership cycle', () => {
    const orphan = ownershipFor('brn_x', { parent_brain_id: 'brn_missing' as never });
    expect(() => validateOwnershipRelationships([orphan])).toThrow(/unknown_parent/);

    const a = ownershipFor('brn_a', { parent_brain_id: 'brn_b' as never });
    const b = ownershipFor('brn_b', { parent_brain_id: 'brn_a' as never });
    expect(() => validateOwnershipRelationships([a, b])).toThrow(/ownership_cycle/);
  });
});
