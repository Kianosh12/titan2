import type { IssueList } from '../validation.js';
import { finish } from '../validation.js';
import type { BrainOwnership } from './ownership.js';

/**
 * Scope relations over a four-dimensional finite-set model.
 *
 * A scope is the product of four finite sets: domains × mission_ids ×
 * unit_ids × team_ids. An absent or empty dimension is the EMPTY SET, never a
 * wildcard, so no relation can silently widen a scope.
 *
 * Direction is part of the contract of every function here:
 * - `compareScopes(a, b)` describes `a` relative to `b`;
 *   `'contained_by'` means `a ⊂ b`, `'contains'` means `a ⊃ b`.
 * - `isScopeContained(a, b)` is true when `a ⊆ b` (every dimension of `a` is a
 *   subset of the same dimension of `b`).
 */
export const SCOPE_DIMENSIONS = ['domains', 'mission_ids', 'unit_ids', 'team_ids'] as const;
export type ScopeDimension = (typeof SCOPE_DIMENSIONS)[number];

export interface FiniteScope {
  domains: readonly string[];
  mission_ids?: readonly string[];
  unit_ids?: readonly string[];
  team_ids?: readonly string[];
}

export type ScopeRelation = 'equal' | 'contained_by' | 'contains' | 'overlaps' | 'disjoint';

export interface ScopeComparison {
  /** `a` relative to `b`; see the precedence table below. */
  relation: ScopeRelation;
  /** Every dimension of `a` is a subset of `b`. */
  a_in_b: boolean;
  /** Every dimension of `b` is a subset of `a`. */
  b_in_a: boolean;
  /** Set intersection per dimension (empty arrays for disjoint dimensions). */
  intersection: Record<ScopeDimension, string[]>;
  /** Only in `a`, per dimension. */
  a_only: Record<ScopeDimension, string[]>;
  /** Only in `b`, per dimension. */
  b_only: Record<ScopeDimension, string[]>;
  /** The product intersection is empty (some dimension has no shared member). */
  empty: boolean;
}

export type ScopeSetMap = Record<ScopeDimension, Set<string>>;

export function scopeSets(scope: FiniteScope): ScopeSetMap {
  return {
    domains: new Set(scope.domains),
    mission_ids: new Set(scope.mission_ids ?? []),
    unit_ids: new Set(scope.unit_ids ?? []),
    team_ids: new Set(scope.team_ids ?? []),
  };
}

function subset(left: Set<string>, right: Set<string>): boolean {
  for (const entry of left) if (!right.has(entry)) return false;
  return true;
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size && subset(left, right);
}

/**
 * Precedence: equal > contained_by > contains > overlaps > disjoint.
 * Containment is decided per dimension, so a scope that is broader in one
 * dimension and disjoint in another is never reported as `contains`.
 */
export function compareScopes(a: FiniteScope, b: FiniteScope): ScopeComparison {
  const left = scopeSets(a);
  const right = scopeSets(b);
  const intersection = {} as Record<ScopeDimension, string[]>;
  const aOnly = {} as Record<ScopeDimension, string[]>;
  const bOnly = {} as Record<ScopeDimension, string[]>;
  for (const dimension of SCOPE_DIMENSIONS) {
    const shared: string[] = [];
    for (const entry of left[dimension]) if (right[dimension].has(entry)) shared.push(entry);
    intersection[dimension] = shared;
    aOnly[dimension] = [...left[dimension]].filter((entry) => !right[dimension].has(entry));
    bOnly[dimension] = [...right[dimension]].filter((entry) => !left[dimension].has(entry));
  }
  const aInB = SCOPE_DIMENSIONS.every((dimension) => subset(left[dimension], right[dimension]));
  const bInA = SCOPE_DIMENSIONS.every((dimension) => subset(right[dimension], left[dimension]));
  const equal = SCOPE_DIMENSIONS.every((dimension) => sameSet(left[dimension], right[dimension]));
  // `empty` means the scopes share no member in any dimension. A dimension that
  // is empty on both sides simply contributes nothing; it never widens a scope.
  const empty = SCOPE_DIMENSIONS.every((dimension) => intersection[dimension].length === 0);
  const relation: ScopeRelation = equal
    ? 'equal'
    : aInB
      ? 'contained_by'
      : bInA
        ? 'contains'
        : empty
          ? 'disjoint'
          : 'overlaps';
  return { relation, a_in_b: aInB, b_in_a: bInA, intersection, a_only: aOnly, b_only: bOnly, empty };
}

/** `a ⊆ b`. An empty scope is contained in every scope (the empty set rule). */
export function isScopeContained(a: FiniteScope, b: FiniteScope): boolean {
  return compareScopes(a, b).a_in_b;
}

export type ScopeIntersection = Record<ScopeDimension, string[]> & { empty: boolean };

/** The product intersection, with `empty` set when any dimension has no shared member. */
export function scopeIntersection(a: FiniteScope, b: FiniteScope): ScopeIntersection {
  const comparison = compareScopes(a, b);
  return { ...comparison.intersection, empty: comparison.empty };
}

/**
 * Throws unless `child ⊆ parent`. The message names every value that would
 * widen the child scope, dimension by dimension.
 */
export function validateScopeContainment(child: FiniteScope, parent: FiniteScope, path = '$'): void {
  const comparison = compareScopes(child, parent);
  if (comparison.a_in_b) return;
  const issues: IssueList = [];
  for (const dimension of SCOPE_DIMENSIONS) {
    const outside = comparison.a_only[dimension];
    if (outside.length > 0) {
      issues.push({ path: `${path}.${dimension}`, message: `outside the parent scope: ${outside.join(', ')}` });
    }
  }
  if (issues.length === 0) issues.push({ path, message: 'scope is not contained in the parent scope' });
  finish('scope', issues);
}

/** Maps a brain ownership record onto the four-dimensional model (teams are team_ids). */
export function ownershipScope(ownership: BrainOwnership): FiniteScope {
  return {
    domains: ownership.domain_scopes.map((scope) => scope.domain),
    mission_ids: [],
    unit_ids: ownership.unit_scopes.map((scope) => scope.unit_id),
    team_ids: ownership.team_ownerships.map((team) => team.team_id),
  };
}

export type OwnershipClaimKind = 'domain' | 'department' | 'unit' | 'team';

export interface OwnershipClaim {
  kind: OwnershipClaimKind;
  brain_id: string;
  exclusive: boolean;
  /** `domain:<domain>` / `department:<domain>/<department_id>` / `unit:<department_id>/<unit_id>` / `team:<team_id>`. */
  key: string;
  domain?: string;
  department_id?: string;
  unit_id?: string;
  team_id?: string;
}

export type OwnershipRelationIssueCode =
  | 'unknown_parent'
  | 'scope_expansion'
  | 'conflicting_exclusive_ownership'
  | 'ownership_cycle'
  | 'team_outside_hierarchy';

export interface OwnershipRelationIssue {
  code: OwnershipRelationIssueCode;
  path: string;
  message: string;
}

export function ownershipClaims(ownership: BrainOwnership): OwnershipClaim[] {
  const brainId = String(ownership.brain_id);
  return [
    ...ownership.domain_scopes.map<OwnershipClaim>((scope) => ({
      kind: 'domain',
      brain_id: brainId,
      exclusive: scope.exclusive,
      key: `domain:${scope.domain}`,
      domain: scope.domain,
    })),
    ...ownership.department_scopes.map<OwnershipClaim>((scope) => ({
      kind: 'department',
      brain_id: brainId,
      exclusive: scope.exclusive,
      key: `department:${scope.domain}/${scope.department_id}`,
      domain: scope.domain,
      department_id: scope.department_id,
    })),
    ...ownership.unit_scopes.map<OwnershipClaim>((scope) => ({
      kind: 'unit',
      brain_id: brainId,
      exclusive: scope.exclusive,
      key: `unit:${scope.department_id}/${scope.unit_id}`,
      department_id: scope.department_id,
      unit_id: String(scope.unit_id),
    })),
    ...ownership.team_ownerships.map<OwnershipClaim>((team) => ({
      kind: 'team',
      brain_id: brainId,
      exclusive: true,
      key: `team:${team.team_id}`,
      team_id: String(team.team_id),
    })),
  ];
}

/**
 * Containment ladder: domain ⊃ department ⊃ unit; teams are only covered by the
 * same team. A parent claim covers a child claim only through this ladder, so a
 * child can never be broader than its parent and departments do not imply the
 * whole domain.
 */
export function claimCovers(parent: OwnershipClaim, child: OwnershipClaim): boolean {
  if (parent.kind === 'team' || child.kind === 'team') {
    return parent.kind === 'team' && child.kind === 'team' && parent.team_id === child.team_id;
  }
  if (child.kind === 'domain') {
    return parent.kind === 'domain' && parent.domain === child.domain;
  }
  if (child.kind === 'department') {
    if (parent.kind === 'department') {
      return parent.domain === child.domain && parent.department_id === child.department_id;
    }
    return parent.kind === 'domain' && parent.domain === child.domain;
  }
  if (parent.kind === 'unit') {
    return parent.department_id === child.department_id && parent.unit_id === child.unit_id;
  }
  if (parent.kind === 'department') return parent.department_id === child.department_id;
  return false;
}

function ancestry(ownerships: readonly BrainOwnership[], start: string): Set<string> {
  const parents = new Map<string, string | null>();
  for (const ownership of ownerships) {
    parents.set(String(ownership.brain_id), ownership.parent_brain_id ? String(ownership.parent_brain_id) : null);
  }
  const seen = new Set<string>();
  let cursor: string | null = start;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    cursor = parents.get(cursor) ?? null;
  }
  return seen;
}

/**
 * Deterministic ownership relationship validation.
 * - Parent-child containment over the claim ladder; a child cannot widen scope.
 * - Two brains claiming overlapping exclusive scope are a conflict unless one is
 *   an ancestor of the other (governed containment).
 * - Non-exclusive overlap is permitted and counted.
 */
export function findOwnershipRelationshipIssues(
  ownerships: readonly BrainOwnership[],
): { issues: OwnershipRelationIssue[]; allowed_overlaps: number } {
  const issues: OwnershipRelationIssue[] = [];
  const byBrain = new Map(ownerships.map((ownership) => [String(ownership.brain_id), ownership]));
  const claims = ownerships.flatMap(ownershipClaims);

  for (const ownership of ownerships) {
    const brainId = String(ownership.brain_id);
    if (!ownership.parent_brain_id) continue;
    const parentId = String(ownership.parent_brain_id);
    const parent = byBrain.get(parentId);
    if (!parent) {
      issues.push({
        code: 'unknown_parent',
        path: `$.ownerships[${brainId}].parent_brain_id`,
        message: `parent ownership "${parentId}" does not exist`,
      });
      continue;
    }
    if (ancestry(ownerships, parentId).has(brainId)) {
      issues.push({
        code: 'ownership_cycle',
        path: `$.ownerships[${brainId}].parent_brain_id`,
        message: `ownership parent chain returns to "${brainId}"`,
      });
      continue;
    }
    const parentClaims = ownershipClaims(parent);
    for (const claim of ownershipClaims(ownership)) {
      if (claim.kind === 'team') continue;
      if (!parentClaims.some((candidate) => claimCovers(candidate, claim))) {
        issues.push({
          code: 'scope_expansion',
          path: `$.ownerships[${brainId}]`,
          message: `"${claim.key}" is not covered by any claim of parent "${parentId}"`,
        });
      }
    }
  }

  let allowedOverlaps = 0;
  for (let i = 0; i < claims.length; i += 1) {
    for (let j = i + 1; j < claims.length; j += 1) {
      const left = claims[i] as OwnershipClaim;
      const right = claims[j] as OwnershipClaim;
      if (left.brain_id === right.brain_id) continue;
      const overlaps = claimCovers(left, right) || claimCovers(right, left);
      if (!overlaps) continue;
      const related = ancestry(ownerships, left.brain_id).has(right.brain_id) || ancestry(ownerships, right.brain_id).has(left.brain_id);
      if (left.exclusive && right.exclusive && !related) {
        issues.push({
          code: 'conflicting_exclusive_ownership',
          path: `$.ownerships[${left.brain_id}].${left.kind}`,
          message: `"${left.key}" (${left.brain_id}) and "${right.key}" (${right.brain_id}) claim overlapping exclusive scope`,
        });
      } else {
        allowedOverlaps += 1;
      }
    }
  }
  return { issues, allowed_overlaps: allowedOverlaps };
}

/** Throws ValidationError when any ownership relationship is invalid. */
export function validateOwnershipRelationships(ownerships: readonly BrainOwnership[]): void {
  const { issues } = findOwnershipRelationshipIssues(ownerships);
  finish('ownership_relationship', issues.map((issue) => ({ path: issue.path, message: `${issue.code}: ${issue.message}` })));
}
