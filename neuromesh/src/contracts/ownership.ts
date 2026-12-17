import type { IssueList } from '../validation.js';
import { check, expectArray, expectRecord, expectString, finish } from '../validation.js';
import type { AgentId, BrainId, TeamId, UnitId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const OWNERSHIP_SCOPE_KINDS = ['domain', 'department', 'unit', 'team'] as const;
export type OwnershipScopeKind = (typeof OWNERSHIP_SCOPE_KINDS)[number];

const SCOPE_ID = /^scp_[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const OWNERSHIP_ID = /^own_[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface DomainScope {
  scope_id: string;
  domain: string;
  /** An exclusive domain belongs to exactly one brain. */
  exclusive: boolean;
}

export interface DepartmentScope {
  scope_id: string;
  department_id: string;
  domain: string;
  exclusive: boolean;
}

export interface UnitScope {
  scope_id: string;
  unit_id: UnitId;
  department_id: string;
  exclusive: boolean;
}

export interface TeamOwnership {
  team_id: TeamId;
  /** The team brain that manages this team; ownership never moves by delegation. */
  managing_team_brain_id: BrainId;
  member_agent_ids: AgentId[];
}

export interface BrainOwnership {
  ownership_id: string;
  brain_id: BrainId;
  parent_brain_id: BrainId | null;
  domain_scopes: DomainScope[];
  department_scopes: DepartmentScope[];
  unit_scopes: UnitScope[];
  team_ownerships: TeamOwnership[];
  provenance: Provenance;
}

function checkIdOf(issues: IssueList, kind: 'brain' | 'unit' | 'team' | 'agent', value: unknown, path: string): void {
  expectString(issues, value, path);
  if (typeof value !== 'string') return;
  try {
    assertIdOf(kind, value);
  } catch (error) {
    issues.push({ path, message: (error as Error).message });
  }
}

export function ownershipScopeCount(ownership: BrainOwnership): number {
  return (
    ownership.domain_scopes.length +
    ownership.department_scopes.length +
    ownership.unit_scopes.length +
    ownership.team_ownerships.length
  );
}

export function validateBrainOwnership(value: unknown): BrainOwnership {
  const issues: IssueList = [];
  const record = (expectRecord(issues, value, '$') ? value : {}) as Partial<BrainOwnership>;
  expectString(issues, record.ownership_id, '$.ownership_id', { pattern: OWNERSHIP_ID });
  checkIdOf(issues, 'brain', record.brain_id, '$.brain_id');
  if (record.parent_brain_id !== null && record.parent_brain_id !== undefined) {
    checkIdOf(issues, 'brain', record.parent_brain_id, '$.parent_brain_id');
  }
  if (record.parent_brain_id === record.brain_id) {
    issues.push({ path: '$.parent_brain_id', message: 'a brain cannot be its own parent' });
  }

  const domains = expectArray(issues, record.domain_scopes, '$.domain_scopes');
  const departments = expectArray(issues, record.department_scopes, '$.department_scopes');
  const units = expectArray(issues, record.unit_scopes, '$.unit_scopes');
  const teams = expectArray(issues, record.team_ownerships, '$.team_ownerships');

  if (domains) {
    record.domain_scopes!.forEach((scope, index) => {
      if (!expectRecord(issues, scope, `$.domain_scopes[${index}]`)) return;
      expectString(issues, scope.scope_id, `$.domain_scopes[${index}].scope_id`, { pattern: SCOPE_ID });
      expectString(issues, scope.domain, `$.domain_scopes[${index}].domain`);
      check(issues, typeof scope.exclusive === 'boolean', `$.domain_scopes[${index}].exclusive`, 'must be a boolean');
    });
  }
  if (departments) {
    record.department_scopes!.forEach((scope, index) => {
      if (!expectRecord(issues, scope, `$.department_scopes[${index}]`)) return;
      expectString(issues, scope.scope_id, `$.department_scopes[${index}].scope_id`, { pattern: SCOPE_ID });
      expectString(issues, scope.department_id, `$.department_scopes[${index}].department_id`);
      expectString(issues, scope.domain, `$.department_scopes[${index}].domain`);
      check(issues, typeof scope.exclusive === 'boolean', `$.department_scopes[${index}].exclusive`, 'must be a boolean');
    });
  }
  if (units) {
    record.unit_scopes!.forEach((scope, index) => {
      if (!expectRecord(issues, scope, `$.unit_scopes[${index}]`)) return;
      expectString(issues, scope.scope_id, `$.unit_scopes[${index}].scope_id`, { pattern: SCOPE_ID });
      checkIdOf(issues, 'unit', scope.unit_id, `$.unit_scopes[${index}].unit_id`);
      expectString(issues, scope.department_id, `$.unit_scopes[${index}].department_id`);
      check(issues, typeof scope.exclusive === 'boolean', `$.unit_scopes[${index}].exclusive`, 'must be a boolean');
    });
  }
  if (teams) {
    record.team_ownerships!.forEach((ownership, index) => {
      if (!expectRecord(issues, ownership, `$.team_ownerships[${index}]`)) return;
      checkIdOf(issues, 'team', ownership.team_id, `$.team_ownerships[${index}].team_id`);
      checkIdOf(issues, 'brain', ownership.managing_team_brain_id, `$.team_ownerships[${index}].managing_team_brain_id`);
      if (expectArray(issues, ownership.member_agent_ids, `$.team_ownerships[${index}].member_agent_ids`)) {
        ownership.member_agent_ids!.forEach((agent, agentIndex) =>
          checkIdOf(issues, 'agent', agent, `$.team_ownerships[${index}].member_agent_ids[${agentIndex}]`),
        );
      }
    });
  }
  validateProvenance(issues, record.provenance, '$.provenance');
  const scopeCount =
    (Array.isArray(record.domain_scopes) ? record.domain_scopes.length : 0) +
    (Array.isArray(record.department_scopes) ? record.department_scopes.length : 0) +
    (Array.isArray(record.unit_scopes) ? record.unit_scopes.length : 0) +
    (Array.isArray(record.team_ownerships) ? record.team_ownerships.length : 0);
  if (scopeCount === 0) {
    issues.push({ path: '$', message: 'a brain must own at least one domain, department, unit or team' });
  }
  finish('brain ownership', issues);
  return value as BrainOwnership;
}

export interface OwnershipDispute {
  kind: 'duplicate_brain' | 'conflicting_domain' | 'conflicting_department' | 'conflicting_unit' | 'conflicting_team';
  target: string;
  claimant_brain_ids: string[];
  resolution: 'reject_or_arbitrate';
}

/** Structured conflicts so a caller can raise an arbitration request instead of guessing. */
export function findOwnershipDisputes(ownerships: readonly BrainOwnership[]): OwnershipDispute[] {
  const disputes: OwnershipDispute[] = [];
  const seenBrains = new Set<string>();
  const domainOwners = new Map<string, Set<string>>();
  const departmentOwners = new Map<string, Set<string>>();
  const unitOwners = new Map<string, Set<string>>();
  const teamOwners = new Map<string, Set<string>>();
  for (const ownership of ownerships) {
    if (seenBrains.has(ownership.brain_id)) {
      disputes.push({
        kind: 'duplicate_brain',
        target: ownership.brain_id,
        claimant_brain_ids: [ownership.brain_id],
        resolution: 'reject_or_arbitrate',
      });
    }
    seenBrains.add(ownership.brain_id);
    for (const scope of ownership.domain_scopes) {
      if (!scope.exclusive) continue;
      const owners = domainOwners.get(scope.domain) ?? new Set<string>();
      owners.add(ownership.brain_id);
      domainOwners.set(scope.domain, owners);
    }
    for (const scope of ownership.department_scopes) {
      if (!scope.exclusive) continue;
      const owners = departmentOwners.get(scope.department_id) ?? new Set<string>();
      owners.add(ownership.brain_id);
      departmentOwners.set(scope.department_id, owners);
    }
    for (const scope of ownership.unit_scopes) {
      if (!scope.exclusive) continue;
      const owners = unitOwners.get(scope.unit_id) ?? new Set<string>();
      owners.add(ownership.brain_id);
      unitOwners.set(scope.unit_id, owners);
    }
    for (const team of ownership.team_ownerships) {
      const owners = teamOwners.get(team.team_id) ?? new Set<string>();
      owners.add(team.managing_team_brain_id);
      teamOwners.set(team.team_id, owners);
    }
  }
  const collect = (kind: OwnershipDispute['kind'], map: Map<string, Set<string>>): void => {
    for (const [target, owners] of map) {
      if (owners.size > 1) {
        disputes.push({ kind, target, claimant_brain_ids: [...owners].sort(), resolution: 'reject_or_arbitrate' });
      }
    }
  };
  collect('conflicting_domain', domainOwners);
  collect('conflicting_department', departmentOwners);
  collect('conflicting_unit', unitOwners);
  collect('conflicting_team', teamOwners);
  return disputes;
}

/**
 * Fail-closed coherence check. Every dispute is reported with the claimants so
 * the operator can arbitrate; nothing is silently resolved in one brain's favour.
 */
export function validateOwnershipCoherence(ownerships: readonly BrainOwnership[]): void {
  const issues: IssueList = [];
  const ids = new Set(ownerships.map((ownership) => ownership.brain_id));
  for (const ownership of ownerships) {
    if (ownership.parent_brain_id && !ids.has(ownership.parent_brain_id)) {
      issues.push({
        path: `$.ownerships[${ownership.brain_id}].parent_brain_id`,
        message: `unknown parent brain "${ownership.parent_brain_id}"`,
      });
    }
  }
  for (const dispute of findOwnershipDisputes(ownerships)) {
    issues.push({
      path: `$.ownerships[${dispute.target}]`,
      message: `${dispute.kind}: ${dispute.claimant_brain_ids.join(', ')}`,
    });
  }
  finish('brain ownership coherence', issues);
}
