import type { IssueList } from '../validation.js';
import { check, expectArray, expectIsoTimestamp, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { BrainId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import { DECISION_RIGHTS } from '../contracts/brain.js';
import type { Provenance } from '../contracts/common.js';
import { validateProvenance } from '../contracts/common.js';
import { ancestryOf } from '../contracts/brain-message.js';
import { isNonDelegableRight } from './matrix.js';

export const DELEGATION_STATUSES = ['active', 'revoked', 'expired'] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];

/** Hard ceiling for any delegation chain; traversal never exceeds it. */
export const MAX_DELEGATION_DEPTH = 3;

const GRANT_ID = /^dgr_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const REVOCATION_ID = /^dvr_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface DelegationScope {
  domains: string[];
  mission_ids: string[];
  unit_ids: string[];
  team_ids: string[];
  /** Further hops this grant may authorise below itself (0 = none). */
  max_depth: number;
}

export interface DelegationGrantContract {
  grant_id: string;
  grantor_brain_id: BrainId;
  grantee_brain_id: BrainId;
  decision_rights: string[];
  scope: DelegationScope;
  constraints: string[];
  issued_at: string;
  expires_at: string | null;
  status: DelegationStatus;
  version: string;
  provenance: Provenance;
}

export interface DelegationRevocationContract {
  revocation_id: string;
  grant_id: string;
  revoked_by_brain_id: BrainId;
  reason: string;
  revoked_at: string;
  provenance: Provenance;
}

export interface DelegationEvaluation {
  grant_id: string;
  active: boolean;
  reasons: string[];
}

export interface DelegationAudience {
  brains: readonly BrainContractV2[];
  grants: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  now: string;
}

export function validateDelegationGrant(value: unknown): DelegationGrantContract {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<DelegationGrantContract>;
  expectString(issues, record.grant_id, '$.grant_id', { pattern: GRANT_ID });
  for (const key of ['grantor_brain_id', 'grantee_brain_id'] as const) {
    try {
      assertIdOf('brain', String(record[key]));
    } catch (error) {
      issues.push({ path: `$.${key}`, message: (error as Error).message });
    }
  }
  if (record.grantor_brain_id === record.grantee_brain_id) {
    issues.push({ path: '$.grantee_brain_id', message: 'a grant must name two different brains' });
  }
  if (expectArray(issues, record.decision_rights, '$.decision_rights', { minLength: 1 })) {
    record.decision_rights!.forEach((right, index) => {
      const path = `$.decision_rights[${index}]`;
      if (typeof right !== 'string' || !(DECISION_RIGHTS as readonly string[]).includes(right)) {
        issues.push({ path, message: `must be one of: ${DECISION_RIGHTS.join(', ')}` });
        return;
      }
      if (isNonDelegableRight(right as (typeof DECISION_RIGHTS)[number])) {
        issues.push({ path, message: `"${right}" is not delegable` });
      }
    });
  }
  if (expectRecord(issues, record.scope, '$.scope')) {
    const scope = record.scope as Partial<DelegationScope>;
    for (const key of ['domains', 'mission_ids', 'unit_ids', 'team_ids'] as const) {
      if (expectArray(issues, scope[key], `$.scope.${key}`)) {
        (scope[key] as unknown[]).forEach((entry, index) => expectString(issues, entry, `$.scope.${key}[${index}]`));
      }
    }
    check(
      issues,
      typeof scope.max_depth === 'number' && Number.isInteger(scope.max_depth) && scope.max_depth >= 0 && scope.max_depth <= MAX_DELEGATION_DEPTH,
      '$.scope.max_depth',
      `must be an integer between 0 and ${MAX_DELEGATION_DEPTH}`,
    );
  }
  if (expectArray(issues, record.constraints, '$.constraints')) {
    record.constraints!.forEach((constraint, index) => expectString(issues, constraint, `$.constraints[${index}]`));
  }
  expectIsoTimestamp(issues, record.issued_at, '$.issued_at');
  if (record.expires_at !== null && record.expires_at !== undefined) {
    expectIsoTimestamp(issues, record.expires_at, '$.expires_at');
    if (typeof record.expires_at === 'string' && typeof record.issued_at === 'string' && Date.parse(record.expires_at) <= Date.parse(record.issued_at)) {
      issues.push({ path: '$.expires_at', message: 'must be later than issued_at' });
    }
  }
  check(
    issues,
    typeof record.status === 'string' && (DELEGATION_STATUSES as readonly string[]).includes(record.status),
    '$.status',
    `must be one of: ${DELEGATION_STATUSES.join(', ')}`,
  );
  expectString(issues, record.version, '$.version');
  if (typeof record.version === 'string' && !isVersion(record.version)) {
    issues.push({ path: '$.version', message: 'must be a semver string' });
  }
  validateProvenance(issues, record.provenance, '$.provenance');
  finish('delegation grant', issues);
  return value as DelegationGrantContract;
}

export function validateDelegationRevocation(value: unknown): DelegationRevocationContract {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<DelegationRevocationContract>;
  expectString(issues, record.revocation_id, '$.revocation_id', { pattern: REVOCATION_ID });
  expectString(issues, record.grant_id, '$.grant_id', { pattern: GRANT_ID });
  try {
    assertIdOf('brain', String(record.revoked_by_brain_id));
  } catch (error) {
    issues.push({ path: '$.revoked_by_brain_id', message: (error as Error).message });
  }
  expectString(issues, record.reason, '$.reason', { minLength: 8 });
  expectIsoTimestamp(issues, record.revoked_at, '$.revoked_at');
  validateProvenance(issues, record.provenance, '$.provenance');
  finish('delegation revocation', issues);
  return value as DelegationRevocationContract;
}

function revocationFor(grantId: string, revocations: readonly DelegationRevocationContract[]): DelegationRevocationContract | undefined {
  return revocations.find((revocation) => revocation.grant_id === grantId);
}

/** Time + status + revocation, exactly the three invalidating facts. */
export function evaluateGrant(
  grant: DelegationGrantContract,
  revocations: readonly DelegationRevocationContract[],
  now: string,
): DelegationEvaluation {
  const reasons: string[] = [];
  const revocation = revocationFor(grant.grant_id, revocations);
  if (revocation) reasons.push(`revoked by ${revocation.revoked_by_brain_id} at ${revocation.revoked_at}`);
  if (grant.status === 'revoked') reasons.push('grant status is revoked');
  if (grant.status === 'expired') reasons.push('grant status is expired');
  if (grant.expires_at !== null && Date.parse(grant.expires_at) <= Date.parse(now)) {
    reasons.push(`grant expired at ${grant.expires_at}`);
  }
  if (Date.parse(grant.issued_at) > Date.parse(now)) reasons.push('grant is not yet in effect');
  return { grant_id: grant.grant_id, active: reasons.length === 0, reasons };
}

function brainMap(brains: readonly BrainContractV2[]): Map<string, BrainContractV2> {
  return new Map(brains.map((brain) => [brain.brain_id, brain]));
}

function subsetOf(child: readonly string[], parent: readonly string[]): string[] {
  return child.filter((entry) => !parent.includes(entry));
}

export interface DelegationChainReport {
  grants: number;
  max_depth_used: number;
  active_grant_ids: string[];
}

/**
 * Validates shape, authority ceilings, direction, expiry, revocation, cycles and
 * bounded depth for a whole grant set. Throws on the first batch of issues.
 */
export function validateDelegationChain(audience: DelegationAudience): DelegationChainReport {
  const issues: IssueList = [];
  const brains = brainMap(audience.brains);
  const revocations = audience.revocations ?? [];
  const grants = audience.grants;

  const byId = new Map<string, DelegationGrantContract>();
  for (const grant of grants) {
    try {
      validateDelegationGrant(grant);
    } catch (error) {
      for (const issue of (error as { issues?: { path: string; message: string }[] }).issues ?? []) {
        issues.push({ path: `$.grants[${grant?.grant_id ?? '?'}]${issue.path.replace('$', '')}`, message: issue.message });
      }
      continue;
    }
    if (byId.has(grant.grant_id)) issues.push({ path: `$.grants[${grant.grant_id}]`, message: 'duplicate grant id' });
    byId.set(grant.grant_id, grant);
  }
  for (const revocation of revocations) {
    try {
      validateDelegationRevocation(revocation);
    } catch (error) {
      for (const issue of (error as { issues?: { path: string; message: string }[] }).issues ?? []) {
        issues.push({ path: `$.revocations[${revocation?.revocation_id ?? '?'}]${issue.path.replace('$', '')}`, message: issue.message });
      }
    }
  }

  const ancestryCache = new Map<string, string[]>();
  const ancestry = (id: string): string[] => {
    const cached = ancestryCache.get(id);
    if (cached) return cached;
    const map = new Map([...brains].map(([key, brain]) => [key, { brain_id: brain.brain_id, type: brain.type, governance: brain.governance, decision_rights: brain.decision_rights }]));
    const chain = ancestryOf(id, map);
    ancestryCache.set(id, chain);
    return chain;
  };

  for (const revocation of revocations) {
    const grant = byId.get(revocation.grant_id);
    if (!grant) {
      issues.push({ path: `$.revocations[${revocation.revocation_id}]`, message: 'revocation names an unknown grant' });
      continue;
    }
    if (!brains.has(revocation.revoked_by_brain_id)) {
      issues.push({ path: `$.revocations[${revocation.revocation_id}]`, message: 'unknown revoking brain' });
      continue;
    }
    const allowedRevoker =
      revocation.revoked_by_brain_id === grant.grantor_brain_id ||
      ancestry(grant.grantor_brain_id).includes(revocation.revoked_by_brain_id);
    if (!allowedRevoker) {
      issues.push({
        path: `$.revocations[${revocation.revocation_id}]`,
        message: 'only the grantor or one of its ancestors may revoke a grant',
      });
    }
  }

  for (const grant of grants) {
    const grantor = brains.get(grant.grantor_brain_id);
    const grantee = brains.get(grant.grantee_brain_id);
    if (!grantor) {
      issues.push({ path: `$.grants[${grant.grant_id}].grantor_brain_id`, message: 'unknown grantor brain' });
      continue;
    }
    if (!grantee) {
      issues.push({ path: `$.grants[${grant.grant_id}].grantee_brain_id`, message: 'unknown grantee brain' });
      continue;
    }
    if (!ancestry(grant.grantee_brain_id).includes(grant.grantor_brain_id)) {
      issues.push({
        path: `$.grants[${grant.grant_id}]`,
        message: 'delegation must flow from an ancestor to a descendant brain',
      });
    }
    const exceededRights = subsetOf(grant.decision_rights, grantor.decision_rights);
    if (exceededRights.length > 0) {
      issues.push({
        path: `$.grants[${grant.grant_id}].decision_rights`,
        message: `grantor does not hold: ${exceededRights.join(', ')}`,
      });
    }
    if (grantor.type !== 'central') {
      const exceededDomains = subsetOf(grant.scope.domains, grantor.scope.domains);
      if (exceededDomains.length > 0) {
        issues.push({
          path: `$.grants[${grant.grant_id}].scope.domains`,
          message: `grantor does not own: ${exceededDomains.join(', ')}`,
        });
      }
    }
  }

  // Cycle detection over grantor -> grantee edges (bounded by grant count).
  const edges = new Map<string, string[]>();
  for (const grant of byId.values()) {
    const list = edges.get(grant.grantor_brain_id) ?? [];
    list.push(grant.grantee_brain_id);
    edges.set(grant.grantor_brain_id, list);
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const cycles: string[] = [];
  const visit = (node: string, trail: string[]): void => {
    if (state.get(node) === 'done') return;
    if (state.get(node) === 'visiting') {
      cycles.push([...trail, node].join(' -> '));
      return;
    }
    state.set(node, 'visiting');
    for (const next of edges.get(node) ?? []) visit(next, [...trail, node]);
    state.set(node, 'done');
  };
  for (const node of edges.keys()) visit(node, []);
  if (cycles.length > 0) {
    issues.push({ path: '$.grants', message: `circular delegation: ${cycles.join('; ')}` });
  }

  // Depth: 1 + longest active inbound chain, capped hard.
  const depthCache = new Map<string, number>();
  const depthOf = (brainId: string, seen: Set<string> = new Set()): number => {
    const cached = depthCache.get(brainId);
    if (cached !== undefined) return cached;
    if (seen.has(brainId)) return MAX_DELEGATION_DEPTH + 1;
    seen.add(brainId);
    const inbound = [...byId.values()].filter(
      (grant) => grant.grantee_brain_id === brainId && evaluateGrant(grant, revocations, audience.now).active,
    );
    let depth = 0;
    for (const grant of inbound) depth = Math.max(depth, 1 + depthOf(grant.grantor_brain_id, new Set(seen)));
    depthCache.set(brainId, depth);
    return depth;
  };
  let maxDepthUsed = 0;
  for (const grant of byId.values()) {
    const depth = depthOf(grant.grantee_brain_id);
    maxDepthUsed = Math.max(maxDepthUsed, depth);
    if (depth > MAX_DELEGATION_DEPTH) {
      issues.push({ path: `$.grants[${grant.grant_id}]`, message: `delegation chain exceeds ${MAX_DELEGATION_DEPTH} links` });
    }
    const parents = [...byId.values()].filter((candidate) => candidate.grantee_brain_id === grant.grantor_brain_id);
    for (const parent of parents) {
      if (parent.scope.max_depth === 0) {
        issues.push({
          path: `$.grants[${grant.grant_id}]`,
          message: `grantor has no remaining delegation depth (grant "${parent.grant_id}" is at max_depth 0)`,
        });
      } else if (grant.scope.max_depth > parent.scope.max_depth - 1) {
        issues.push({
          path: `$.grants[${grant.grant_id}].scope.max_depth`,
          message: `must not exceed the parent grant's remaining depth (${parent.scope.max_depth - 1})`,
        });
      }
    }
  }
  finish('delegation chain', issues);
  return {
    grants: byId.size,
    max_depth_used: maxDepthUsed,
    active_grant_ids: [...byId.keys()].filter((id) => evaluateGrant(byId.get(id)!, revocations, audience.now).active).sort(),
  };
}

export interface EffectiveAuthority {
  brain_id: string;
  rights: string[];
  domains_by_right: Record<string, string[]>;
  grant_ids: string[];
  issues: string[];
}

/**
 * What a brain actually holds through delegation at `now`. Expired, revoked and
 * out-of-chain grants contribute nothing; the result is the union of valid ones.
 */
export function effectiveDelegatedAuthority(
  brainId: string,
  audience: Omit<DelegationAudience, 'brains'> & { brains: readonly BrainContractV2[] },
): EffectiveAuthority {
  const revocations = audience.revocations ?? [];
  const issues: string[] = [];
  try {
    validateDelegationChain({ ...audience, revocations, now: audience.now });
  } catch (error) {
    for (const issue of (error as { issues?: { path: string; message: string }[] }).issues ?? []) {
      issues.push(`${issue.path}: ${issue.message}`);
    }
  }
  const domainsByRight: Record<string, string[]> = {};
  const grantIds: string[] = [];
  for (const grant of audience.grants) {
    if (grant.grantee_brain_id !== brainId) continue;
    if (!evaluateGrant(grant, revocations, audience.now).active) continue;
    grantIds.push(grant.grant_id);
    for (const right of grant.decision_rights) {
      const existing = domainsByRight[right] ?? [];
      domainsByRight[right] = [...new Set([...existing, ...grant.scope.domains])].sort();
    }
  }
  return {
    brain_id: brainId,
    rights: Object.keys(domainsByRight).sort(),
    domains_by_right: domainsByRight,
    grant_ids: grantIds.sort(),
    issues,
  };
}
