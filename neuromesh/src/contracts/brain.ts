import type { IssueList } from '../validation.js';
import { expectArray, expectEnum, expectRecord, expectString, finish } from '../validation.js';
import { isVersion } from '../version.js';
import type { AgentId, BrainId, MissionId, ResourceId, SkillId, TeamId, ToolId, UnitId } from '../ids.js';
import { assertIdOf } from '../ids.js';
import type { Extensions, Provenance } from './common.js';
import { validateProvenance } from './common.js';

export const DECISION_RIGHTS = [
  'mission.plan',
  'mission.assign',
  'mission.approve',
  'mission.cancel',
  'resource.allocate',
  'agent.define',
  'skill.register',
  'policy.set',
  'conflict.resolve',
] as const;
export type DecisionRight = (typeof DECISION_RIGHTS)[number];

export const BRAIN_TYPES = ['central', 'team'] as const;
export type BrainType = (typeof BRAIN_TYPES)[number];

export const AUTONOMY_LEVELS = ['supervised', 'bounded', 'autonomous'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const ARBITRATION_MODES = ['central_decides', 'peer_negotiation', 'escalate'] as const;
export type ArbitrationMode = (typeof ARBITRATION_MODES)[number];

export interface DelegationGrant {
  grantee_brain_id: BrainId;
  scopes: string[];
  max_depth: number;
  max_agents: number;
  requires_approval: boolean;
}

export interface DelegationPolicy {
  grants: DelegationGrant[];
  max_depth: number;
  revocable: boolean;
}

export interface BrainScope {
  domains: string[];
  mission_ids: MissionId[];
  unit_ids: UnitId[];
  team_ids: TeamId[];
}

export interface BrainGovernance {
  /** null only for a central brain. */
  parent_brain_id: BrainId | null;
  child_brain_ids: BrainId[];
  arbitration: ArbitrationMode;
  policy_inheritance: 'inherit_then_override' | 'isolated';
}

export interface BrainAutonomy {
  level: AutonomyLevel;
  decisions_within_budget: boolean;
  escalation_rules: string[];
}

export interface BrainContract {
  brain_id: BrainId;
  contract_version: string;
  version: string;
  type: BrainType;
  name: string;
  domain: string;
  charter: string;
  decision_rights: DecisionRight[];
  autonomy: BrainAutonomy;
  governance: BrainGovernance;
  scope: BrainScope;
  delegation: DelegationPolicy;
  owned_agent_ids: AgentId[];
  skill_ids: SkillId[];
  tool_ids: ToolId[];
  resource_ids: ResourceId[];
  prompt_layer_refs: string[];
  provenance: Provenance;
  extensions?: Extensions;
}

function checkId(issues: IssueList, kind: 'brain' | 'agent' | 'mission' | 'team' | 'unit' | 'skill' | 'tool' | 'resource', value: unknown, path: string): void {
  expectString(issues, value, path);
  if (typeof value === 'string') {
    try {
      assertIdOf(kind, value);
    } catch (error) {
      issues.push({ path, message: (error as Error).message });
    }
  }
}

export function validateBrainContract(value: unknown): BrainContract {
  const issues: IssueList = [];
  const brain = (expectRecord(issues, value, '$') ? value : {}) as Partial<BrainContract>;
  try {
    checkId(issues, 'brain', brain.brain_id, '$.brain_id');
    expectString(issues, brain.contract_version, '$.contract_version');
    expectString(issues, brain.version, '$.version');
    if (typeof brain.version === 'string' && !isVersion(brain.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectEnum(issues, brain.type, '$.type', BRAIN_TYPES);
    expectString(issues, brain.name, '$.name');
    expectString(issues, brain.domain, '$.domain');
    expectString(issues, brain.charter, '$.charter', { minLength: 12 });
    if (expectArray(issues, brain.decision_rights, '$.decision_rights', { minLength: 1 })) {
      for (const right of brain.decision_rights!) {
        if (!(DECISION_RIGHTS as readonly string[]).includes(right)) {
          issues.push({ path: '$.decision_rights', message: `unknown decision right "${String(right)}"` });
        }
      }
    }
    if (expectRecord(issues, brain.autonomy, '$.autonomy')) {
      expectEnum(issues, brain.autonomy.level, '$.autonomy.level', AUTONOMY_LEVELS);
      if (typeof brain.autonomy.decisions_within_budget !== 'boolean') {
        issues.push({ path: '$.autonomy.decisions_within_budget', message: 'must be a boolean' });
      }
      expectArray(issues, brain.autonomy.escalation_rules, '$.autonomy.escalation_rules', { minLength: 1 });
    }
    if (expectRecord(issues, brain.governance, '$.governance')) {
      const governance = brain.governance;
      if (governance.parent_brain_id !== null && governance.parent_brain_id !== undefined) {
        checkId(issues, 'brain', governance.parent_brain_id, '$.governance.parent_brain_id');
      }
      expectArray(issues, governance.child_brain_ids, '$.governance.child_brain_ids');
      expectEnum(issues, governance.arbitration, '$.governance.arbitration', ARBITRATION_MODES);
      expectEnum(issues, governance.policy_inheritance, '$.governance.policy_inheritance', [
        'inherit_then_override',
        'isolated',
      ]);
      if (brain.type === 'central' && governance.parent_brain_id) {
        issues.push({ path: '$.governance.parent_brain_id', message: 'a central brain cannot have a parent' });
      }
      if (brain.type === 'team' && !governance.parent_brain_id) {
        issues.push({ path: '$.governance.parent_brain_id', message: 'a team brain must be governed by a parent brain' });
      }
    }
    if (expectRecord(issues, brain.scope, '$.scope')) {
      expectArray(issues, brain.scope.domains, '$.scope.domains', { minLength: 1 });
    }
    if (expectRecord(issues, brain.delegation, '$.delegation')) {
      const delegation = brain.delegation;
      if (typeof delegation.max_depth !== 'number' || delegation.max_depth < 0) {
        issues.push({ path: '$.delegation.max_depth', message: 'must be a non-negative number' });
      }
      if (typeof delegation.revocable !== 'boolean') {
        issues.push({ path: '$.delegation.revocable', message: 'must be a boolean' });
      }
      if (expectArray(issues, delegation.grants, '$.delegation.grants')) {
        delegation.grants!.forEach((grant, index) => {
          const path = `$.delegation.grants[${index}]`;
          if (!expectRecord(issues, grant, path)) return;
          checkId(issues, 'brain', grant.grantee_brain_id, `${path}.grantee_brain_id`);
          expectArray(issues, grant.scopes, `${path}.scopes`, { minLength: 1 });
          if (!Number.isInteger(grant.max_depth) || grant.max_depth < 0) {
            issues.push({ path: `${path}.max_depth`, message: 'must be a non-negative integer' });
          }
        });
      }
    }
    if (expectArray(issues, brain.owned_agent_ids, '$.owned_agent_ids')) {
      brain.owned_agent_ids!.forEach((id, index) => checkId(issues, 'agent', id, `$.owned_agent_ids[${index}]`));
    }
    validateProvenance(issues, brain.provenance, '$.provenance');
  } finally {
    finish('BrainContract', issues);
  }
  return brain as BrainContract;
}

/**
 * Hierarchical governance invariants across a set of brains:
 * - exactly one central brain, and every team brain reaches it through parents;
 * - a child never claims a decision right its parent does not hold;
 * - a child's scope stays inside its parent's scope;
 * - delegation depth stays within the brain's own declared maximum.
 */
export function validateBrainHierarchy(brains: readonly BrainContract[]): void {
  const issues: IssueList = [];
  const central = brains.filter((b) => b.type === 'central');
  if (central.length !== 1) {
    issues.push({ path: '$', message: `expected exactly one central brain, found ${central.length}` });
  }
  const byId = new Map(brains.map((b) => [b.brain_id as string, b]));
  for (const brain of brains) {
    const seen = new Set<string>();
    let current: BrainContract | undefined = brain;
    let depth = 0;
    while (current && current.type === 'team') {
      const parentId = current.governance.parent_brain_id;
      if (!parentId) {
        issues.push({ path: brain.brain_id, message: 'team brain has no parent' });
        break;
      }
      if (seen.has(parentId)) {
        issues.push({ path: brain.brain_id, message: 'brain hierarchy contains a cycle' });
        break;
      }
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) {
        issues.push({ path: brain.brain_id, message: `unknown parent brain ${parentId}` });
        break;
      }
      const parentRights = new Set(parent.decision_rights);
      for (const right of brain.decision_rights) {
        if (!parentRights.has(right)) {
          issues.push({ path: `${brain.brain_id}.decision_rights`, message: `right "${right}" exceeds parent ${parentId}` });
        }
      }
      const parentScopes = new Set(parent.scope.domains);
      for (const domain of brain.scope.domains) {
        if (!parentScopes.has(domain)) {
          issues.push({ path: `${brain.brain_id}.scope.domains`, message: `domain "${domain}" exceeds parent ${parentId}` });
        }
      }
      if (depth + 1 > current.delegation.max_depth + 1) {
        issues.push({ path: `${brain.brain_id}.delegation.max_depth`, message: 'delegation depth exceeded' });
      }
      depth += 1;
      current = parent;
    }
  }
  finish('BrainHierarchy', issues);
}
