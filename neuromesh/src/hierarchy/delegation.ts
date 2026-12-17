/**
 * Scope-bound task delegation (Phase 3 §6).
 *
 * A Phase 3 delegation is not a second authority system. It is a typed record
 * that names an M2.1 grant (or the delegator's own right) as its basis, and it
 * is revalidated by the M2.1 enforcer before sensitive execution and after
 * recovery. Revocation, expiry and parent-delegation validity are checked from
 * current state every time; a checkpoint never proves a delegation valid.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectPositiveInteger,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import type { BrainContractV2 } from '../contracts/local-brain.js';
import type { DecisionRight } from '../contracts/brain.js';
import { isKnownRight, isNonDelegableRight } from '../authority/matrix.js';
import { AuthorityEnforcer, type AuthorityDecisionRecord } from '../authority/enforcer.js';
import type { DelegationGrantContract, DelegationRevocationContract } from '../authority/delegation.js';
import { evaluateGrant } from '../authority/delegation.js';
import type { Provenance } from '../contracts/common.js';
import { validateProvenance } from '../contracts/common.js';
import type { OrganizationalScope } from './contracts.js';
import { nodeHasAction } from './contracts.js';
import { OrganizationRegistry } from './registry.js';
import { HierarchyError } from './errors.js';

export const TASK_DELEGATION_VERSION = '1.0.0' as const;
export const MAX_TASK_DELEGATION_DEPTH = 4;
export const DELEGATION_STATUSES = ['active', 'revoked', 'expired', 'exhausted'] as const;
export type DelegationStatus = (typeof DELEGATION_STATUSES)[number];
export const DELEGATE_KINDS = ['brain', 'agent', 'unit', 'skill'] as const;
export type DelegateKind = (typeof DELEGATE_KINDS)[number];
export const EVIDENCE_REQUIREMENT_LEVELS = ['claimed', 'executed', 'verified'] as const;
export type EvidenceRequirementLevel = (typeof EVIDENCE_REQUIREMENT_LEVELS)[number];

const DELEGATION_ID = /^dlg_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface DelegateRef {
  kind: DelegateKind;
  id: string;
}

export interface DelegatedCapability {
  capability_id: string;
  actions: string[];
}

export interface EvidenceRequirement {
  min_evidence: number;
  required_level: EvidenceRequirementLevel;
  independent: boolean;
}

export interface TaskDelegation {
  delegation_id: string;
  contract_version: string;
  version: string;
  mission_id: string;
  task_id: string;
  delegator_brain_id: string;
  delegate: DelegateRef;
  authority_basis: { kind: 'grant' | 'right'; grant_id: string | null };
  decision_rights: DecisionRight[];
  authorized_capabilities: DelegatedCapability[];
  scope: OrganizationalScope;
  constraints: string[];
  evidence_requirements: EvidenceRequirement;
  issued_at: string;
  expires_at: string;
  revoked_at: string | null;
  revocation_reason: string | null;
  status: DelegationStatus;
  parent_delegation_id: string | null;
  depth: number;
  provenance: Provenance;
}

export interface DelegationContext {
  registry: OrganizationRegistry;
  brains: readonly BrainContractV2[];
  grants?: readonly DelegationGrantContract[];
  revocations?: readonly DelegationRevocationContract[];
  delegations?: readonly TaskDelegation[];
  now: string;
}

export interface IssueTaskDelegationInput {
  delegation_id: string;
  mission_id: string;
  task_id: string;
  delegator_brain_id: string;
  delegate: DelegateRef;
  authority_basis: { kind: 'grant' | 'right'; grant_id: string | null };
  decision_rights: readonly DecisionRight[];
  authorized_capabilities: readonly DelegatedCapability[];
  scope: OrganizationalScope;
  constraints?: readonly string[];
  evidence_requirements: EvidenceRequirement;
  issued_at: string;
  expires_at: string;
  parent_delegation_id?: string | null;
  provenance: Provenance;
}

export interface DelegationValidation {
  valid: boolean;
  reasons: string[];
  authority: AuthorityDecisionRecord | null;
}

function validateScope(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const scope = value as Partial<OrganizationalScope>;
  expectArray(issues, scope.domains, `${path}.domains`, { minLength: 1 });
  for (const key of ['mission_ids', 'team_ids', 'unit_ids'] as const) expectArray(issues, scope[key], `${path}.${key}`);
}

export function validateTaskDelegation(value: unknown): TaskDelegation {
  const issues: IssueList = [];
  const delegation = (expectRecord(issues, value, '$') ? value : {}) as Partial<TaskDelegation>;
  try {
    if (typeof delegation.delegation_id !== 'string' || !DELEGATION_ID.test(delegation.delegation_id)) {
      issues.push({ path: '$.delegation_id', message: 'must match dlg_<name>' });
    }
    expectString(issues, delegation.contract_version, '$.contract_version');
    if (typeof delegation.contract_version === 'string' && !isVersion(delegation.contract_version)) {
      issues.push({ path: '$.contract_version', message: 'must be a semver string' });
    }
    expectString(issues, delegation.version, '$.version');
    expectString(issues, delegation.mission_id, '$.mission_id');
    expectString(issues, delegation.task_id, '$.task_id');
    expectString(issues, delegation.delegator_brain_id, '$.delegator_brain_id');
    if (expectRecord(issues, delegation.delegate, '$.delegate')) {
      const delegate = delegation.delegate as Partial<DelegateRef>;
      expectEnum(issues, delegate.kind, '$.delegate.kind', DELEGATE_KINDS);
      expectString(issues, delegate.id, '$.delegate.id');
    }
    if (expectRecord(issues, delegation.authority_basis, '$.authority_basis')) {
      const basis = delegation.authority_basis as Partial<TaskDelegation['authority_basis']>;
      expectEnum(issues, basis.kind, '$.authority_basis.kind', ['grant', 'right'] as const);
      if (basis.kind === 'grant' && typeof basis.grant_id !== 'string') {
        issues.push({ path: '$.authority_basis.grant_id', message: 'a grant basis requires a grant_id' });
      }
      if (basis.kind === 'right' && basis.grant_id !== null && basis.grant_id !== undefined) {
        issues.push({ path: '$.authority_basis.grant_id', message: 'a right basis has no grant_id' });
      }
    }
    if (expectArray(issues, delegation.decision_rights, '$.decision_rights')) {
      for (const right of delegation.decision_rights) {
        if (!isKnownRight(right)) issues.push({ path: '$.decision_rights', message: `unknown decision right "${String(right)}"` });
        else if (isNonDelegableRight(right)) {
          issues.push({ path: '$.decision_rights', message: `"${right}" is non-delegable` });
        }
      }
    }
    if (expectArray(issues, delegation.authorized_capabilities, '$.authorized_capabilities', { minLength: 1 })) {
      delegation.authorized_capabilities.forEach((capability, index) => {
        const path = `$.authorized_capabilities[${index}]`;
        if (!expectRecord(issues, capability, path)) return;
        const entry = capability as Partial<DelegatedCapability>;
        expectString(issues, entry.capability_id, `${path}.capability_id`);
        expectArray(issues, entry.actions, `${path}.actions`, { minLength: 1 });
      });
    }
    validateScope(issues, delegation.scope, '$.scope');
    expectArray(issues, delegation.constraints, '$.constraints');
    if (expectRecord(issues, delegation.evidence_requirements, '$.evidence_requirements')) {
      const requirements = delegation.evidence_requirements as Partial<EvidenceRequirement>;
      expectNonNegativeNumber(issues, requirements.min_evidence, '$.evidence_requirements.min_evidence');
      expectEnum(issues, requirements.required_level, '$.evidence_requirements.required_level', EVIDENCE_REQUIREMENT_LEVELS);
      check(issues, typeof requirements.independent === 'boolean', '$.evidence_requirements.independent', 'must be a boolean');
    } else {
      issues.push({ path: '$.evidence_requirements', message: 'is required' });
    }
    expectIsoTimestamp(issues, delegation.issued_at, '$.issued_at');
    expectIsoTimestamp(issues, delegation.expires_at, '$.expires_at');
    if (typeof delegation.issued_at === 'string' && typeof delegation.expires_at === 'string') {
      if (Date.parse(delegation.expires_at) <= Date.parse(delegation.issued_at)) {
        issues.push({ path: '$.expires_at', message: 'must be after issued_at' });
      }
    }
    if (delegation.revoked_at !== null && delegation.revoked_at !== undefined) {
      expectIsoTimestamp(issues, delegation.revoked_at, '$.revoked_at');
    }
    expectEnum(issues, delegation.status, '$.status', DELEGATION_STATUSES);
    if (delegation.parent_delegation_id !== null && delegation.parent_delegation_id !== undefined) {
      if (typeof delegation.parent_delegation_id !== 'string' || !DELEGATION_ID.test(delegation.parent_delegation_id)) {
        issues.push({ path: '$.parent_delegation_id', message: 'must be null or match dlg_<name>' });
      }
    }
    if (typeof delegation.depth !== 'number' || !Number.isInteger(delegation.depth) || delegation.depth < 0) {
      issues.push({ path: '$.depth', message: 'must be a non-negative integer' });
    } else if (delegation.depth > MAX_TASK_DELEGATION_DEPTH) {
      issues.push({ path: '$.depth', message: `must not exceed ${MAX_TASK_DELEGATION_DEPTH}` });
    }
    validateProvenance(issues, delegation.provenance, '$.provenance');
  } finally {
    finish('TaskDelegation', issues);
  }
  return delegation as TaskDelegation;
}

function withinScope(child: OrganizationalScope, parent: OrganizationalScope): string[] {
  const violations: string[] = [];
  for (const domain of child.domains) if (!parent.domains.includes(domain)) violations.push(`domain:${domain}`);
  // An empty id list on the delegator means "not narrowed further"; domains are
  // the boundary that is always enforced.
  if (parent.team_ids.length > 0) {
    for (const id of child.team_ids) if (!parent.team_ids.includes(id)) violations.push(`team:${id}`);
  }
  if (parent.unit_ids.length > 0) {
    for (const id of child.unit_ids) if (!parent.unit_ids.includes(id)) violations.push(`unit:${id}`);
  }
  if (parent.mission_ids.length > 0) {
    for (const id of child.mission_ids) if (!parent.mission_ids.includes(id)) violations.push(`mission:${id}`);
  }
  return violations;
}

/** A delegate must be structurally under its delegator: no sideways delegation. */
function structurallyUnder(registry: OrganizationRegistry, childId: string, ancestorId: string): boolean {
  let cursor: string | null = childId;
  let hops = 0;
  while (cursor !== null && hops <= registry.limits.max_depth + 1) {
    if (cursor === ancestorId) return true;
    cursor = registry.get(cursor)?.parent_node_id ?? null;
    hops += 1;
  }
  return false;
}

function enforcerFor(context: DelegationContext): AuthorityEnforcer {
  return new AuthorityEnforcer({
    brains: context.brains,
    grants: context.grants ?? [],
    revocations: context.revocations ?? [],
  });
}

export function issueTaskDelegation(input: IssueTaskDelegationInput, context: DelegationContext): TaskDelegation {
  const registry = context.registry;
  const delegatorBrain = context.brains.find((brain) => brain.brain_id === input.delegator_brain_id);
  if (!delegatorBrain) throw new HierarchyError('not_found', `delegator brain ${input.delegator_brain_id} is not registered`);
  const delegatorNode = registry.get(input.delegator_brain_id);
  if (!delegatorNode) throw new HierarchyError('not_found', `delegator node ${input.delegator_brain_id} is not in the organization`);
  if (delegatorNode.lifecycle !== 'active' && delegatorNode.lifecycle !== 'draining') {
    throw new HierarchyError('unauthorized', `delegator ${input.delegator_brain_id} is ${delegatorNode.lifecycle}`);
  }
  const delegateNode = registry.require(input.delegate.id);
  if (delegateNode.lifecycle === 'retired') throw new HierarchyError('unauthorized', `delegate ${input.delegate.id} is retired`);
  if (input.delegate.kind === 'brain' && delegateNode.node_kind !== 'team_brain' && delegateNode.node_kind !== 'central_brain') {
    throw new HierarchyError('invalid_contract', 'brain delegates must be brain nodes');
  }
  if (!structurallyUnder(registry, delegateNode.node_id, delegatorNode.node_id)) {
    throw new HierarchyError('authority_escalation', `${delegateNode.node_id} is not under ${delegatorNode.node_id}`, {
      delegator: delegatorNode.node_id,
      delegate: delegateNode.node_id,
    });
  }
  for (const capability of input.authorized_capabilities) {
    for (const action of capability.actions) {
      if (!nodeHasAction(delegateNode, capability.capability_id, action)) {
        throw new HierarchyError('capability_missing', `${delegateNode.node_id} does not declare ${capability.capability_id}.${action}`);
      }
      if (!nodeHasAction(delegatorNode, capability.capability_id, action)) {
        throw new HierarchyError('authority_escalation', `${delegatorNode.node_id} cannot delegate ${capability.capability_id}.${action}`);
      }
    }
  }
  const scopeViolations = withinScope(input.scope, delegatorNode.scope);
  if (scopeViolations.length > 0) {
    throw new HierarchyError('authority_escalation', 'delegated scope exceeds the delegator scope', { violations: scopeViolations });
  }
  if (input.parent_delegation_id) {
    const parent = (context.delegations ?? []).find((entry) => entry.delegation_id === input.parent_delegation_id);
    if (!parent) throw new HierarchyError('not_found', `parent delegation ${input.parent_delegation_id} is not known`);
    if (parent.delegate.id !== delegatorNode.node_id) {
      throw new HierarchyError('authority_escalation', 'only the delegate of a delegation may delegate further');
    }
    const parentValidation = revalidateDelegation(parent, context);
    if (!parentValidation.valid) {
      throw new HierarchyError('delegation_revoked', 'the parent delegation is not valid', { reasons: parentValidation.reasons });
    }
    if (parent.depth + 1 > MAX_TASK_DELEGATION_DEPTH || parent.depth + 1 > delegatorNode.delegation_depth_limit) {
      throw new HierarchyError('delegation_depth_exceeded', 'delegation depth limit reached');
    }
    const parentScopeViolations = withinScope(input.scope, parent.scope);
    if (parentScopeViolations.length > 0) {
      throw new HierarchyError('authority_escalation', 'delegated scope exceeds the parent delegation', {
        violations: parentScopeViolations,
      });
    }
  }

  for (const right of input.decision_rights) {
    if (isNonDelegableRight(right)) {
      throw new HierarchyError('authority_escalation', `right "${right}" can never be delegated`);
    }
    if (!delegatorBrain.decision_rights.includes(right)) {
      throw new HierarchyError('authority_escalation', `delegator ${input.delegator_brain_id} does not hold "${right}"`);
    }
  }

  if (input.authority_basis.kind === 'grant') {
    const grantId = input.authority_basis.grant_id;
    const grant = (context.grants ?? []).find((entry) => entry.grant_id === grantId);
    if (!grant) throw new HierarchyError('unauthorized', `grant ${String(grantId)} is not known`);
    const evaluation = evaluateGrant(grant, context.revocations ?? [], context.now);
    if (!evaluation.active) {
      throw new HierarchyError('delegation_revoked', 'the authority basis is not active', { reasons: evaluation.reasons });
    }
    if (grant.grantee_brain_id !== input.delegator_brain_id) {
      throw new HierarchyError('unauthorized', `grant ${grant.grant_id} is not issued to ${input.delegator_brain_id}`);
    }
    const grantScope = withinScope(input.scope, {
      domains: grant.scope.domains,
      mission_ids: grant.scope.mission_ids ?? [],
      team_ids: grant.scope.team_ids ?? [],
      unit_ids: grant.scope.unit_ids ?? [],
    });
    if (grantScope.length > 0) {
      throw new HierarchyError('authority_escalation', 'delegated scope exceeds the grant scope', { violations: grantScope });
    }
    for (const right of input.decision_rights) {
      if (!grant.decision_rights.includes(right)) {
        throw new HierarchyError('authority_escalation', `grant ${grant.grant_id} does not cover "${right}"`);
      }
    }
  }

  const authority = enforcerFor(context).check({
    request_id: `delegation/${input.delegation_id}`,
    brain: delegatorBrain,
    area: 'delegation',
    action: 'delegate',
    target: input.scope,
    ...(input.authority_basis.grant_id ? { delegated_via: input.authority_basis.grant_id } : {}),
    mission_id: input.mission_id,
    now: context.now,
  });
  if (authority.outcome !== 'allowed') {
    const why = authority.reasons.map((reason) => `${reason.code}: ${reason.message}`).join('; ');
    throw new HierarchyError('unauthorized', `authority refused the delegation: ${authority.outcome}${why ? ` (${why})` : ''}`, {
      outcome: authority.outcome,
      reasons: authority.reasons,
    });
  }

  const delegation: TaskDelegation = {
    delegation_id: input.delegation_id,
    contract_version: TASK_DELEGATION_VERSION,
    version: '1.0.0',
    mission_id: input.mission_id,
    task_id: input.task_id,
    delegator_brain_id: input.delegator_brain_id,
    delegate: { ...input.delegate },
    authority_basis: { ...input.authority_basis },
    decision_rights: [...new Set(input.decision_rights)],
    authorized_capabilities: input.authorized_capabilities.map((capability) => ({
      capability_id: capability.capability_id,
      actions: [...capability.actions],
    })),
    scope: {
      domains: [...input.scope.domains],
      mission_ids: [...input.scope.mission_ids],
      team_ids: [...input.scope.team_ids],
      unit_ids: [...input.scope.unit_ids],
    },
    constraints: [...(input.constraints ?? [])],
    evidence_requirements: { ...input.evidence_requirements },
    issued_at: input.issued_at,
    expires_at: input.expires_at,
    revoked_at: null,
    revocation_reason: null,
    status: 'active',
    parent_delegation_id: input.parent_delegation_id ?? null,
    depth: input.parent_delegation_id
      ? (context.delegations ?? []).find((entry) => entry.delegation_id === input.parent_delegation_id)!.depth + 1
      : 0,
    provenance: input.provenance,
  };
  return validateTaskDelegation(delegation);
}

/**
 * Re-derives validity from current state. Never trusts the stored status alone:
 * the grant, the delegate's declaration and the parent chain are checked again.
 */
export function revalidateDelegation(delegation: TaskDelegation, context: DelegationContext): DelegationValidation {
  const reasons: string[] = [];
  try {
    validateTaskDelegation(delegation);
  } catch (error) {
    return { valid: false, reasons: [(error as Error).message], authority: null };
  }
  if (delegation.status !== 'active') reasons.push(`status is ${delegation.status}`);
  if (delegation.revoked_at !== null) reasons.push(`revoked at ${delegation.revoked_at}`);
  if (Date.parse(delegation.expires_at) <= Date.parse(context.now)) reasons.push(`expired at ${delegation.expires_at}`);
  if (Date.parse(delegation.issued_at) > Date.parse(context.now)) reasons.push('not yet in effect');

  const delegatorBrain = context.brains.find((brain) => brain.brain_id === delegation.delegator_brain_id);
  if (!delegatorBrain) reasons.push(`delegator ${delegation.delegator_brain_id} is not registered`);
  const delegateNode = context.registry.get(delegation.delegate.id);
  if (!delegateNode) reasons.push(`delegate ${delegation.delegate.id} left the organization`);
  else {
    if (delegateNode.lifecycle === 'retired' || delegateNode.lifecycle === 'suspended') {
      reasons.push(`delegate ${delegateNode.node_id} is ${delegateNode.lifecycle}`);
    }
    for (const capability of delegation.authorized_capabilities) {
      for (const action of capability.actions) {
        if (!nodeHasAction(delegateNode, capability.capability_id, action)) {
          reasons.push(`delegate no longer declares ${capability.capability_id}.${action}`);
        }
      }
    }
  }

  let authority: AuthorityDecisionRecord | null = null;
  if (delegatorBrain) {
    authority = enforcerFor(context).check({
      request_id: `delegation/${delegation.delegation_id}/revalidate`,
      brain: delegatorBrain,
      area: 'delegation',
      action: 'delegate',
      target: delegation.scope,
      ...(delegation.authority_basis.grant_id ? { delegated_via: delegation.authority_basis.grant_id } : {}),
      mission_id: delegation.mission_id,
      now: context.now,
    });
    if (authority.outcome !== 'allowed') {
      reasons.push(...authority.reasons.map((reason) => `${reason.code}: ${reason.message}`));
      if (authority.reasons.length === 0) reasons.push(`authority outcome ${authority.outcome}`);
    }
  }

  if (delegation.parent_delegation_id) {
    const parent = (context.delegations ?? []).find((entry) => entry.delegation_id === delegation.parent_delegation_id);
    if (!parent) reasons.push(`parent delegation ${delegation.parent_delegation_id} is unknown`);
    else {
      const parentValidation = revalidateDelegation(parent, context);
      if (!parentValidation.valid) reasons.push('parent delegation is not valid');
      if (parent.depth + 1 !== delegation.depth) reasons.push('delegation depth does not follow its parent');
    }
  }

  return { valid: reasons.length === 0, reasons, authority };
}

export function assertDelegationValid(delegation: TaskDelegation, context: DelegationContext): TaskDelegation {
  const validation = revalidateDelegation(delegation, context);
  if (!validation.valid) {
    throw new HierarchyError('delegation_revoked', `delegation ${delegation.delegation_id} is not valid`, {
      reasons: validation.reasons,
    });
  }
  return delegation;
}

export function revokeDelegation(
  delegation: TaskDelegation,
  input: { by_brain_id: string; at: string; reason: string },
): TaskDelegation {
  if (input.by_brain_id !== delegation.delegator_brain_id) {
    throw new HierarchyError('unauthorized', 'only the delegator may revoke a delegation');
  }
  if (delegation.revoked_at !== null) return delegation;
  return {
    ...delegation,
    status: 'revoked',
    revoked_at: input.at,
    revocation_reason: input.reason,
  };
}

export function expireDelegation(delegation: TaskDelegation, at: string): TaskDelegation {
  if (delegation.status !== 'active') return delegation;
  return { ...delegation, status: 'expired', revoked_at: at, revocation_reason: 'expired by clock' };
}

export function totalDelegatedCapabilities(delegation: TaskDelegation): number {
  return delegation.authorized_capabilities.reduce((total, capability) => total + capability.actions.length, 0);
}

export function assertPositiveEvidenceRequirement(requirement: EvidenceRequirement): void {
  const issues: IssueList = [];
  expectPositiveInteger(issues, requirement.min_evidence, '$.min_evidence');
  finish('EvidenceRequirement', issues);
}
