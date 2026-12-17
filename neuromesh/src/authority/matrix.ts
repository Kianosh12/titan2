import type { DecisionRight } from '../contracts/brain.js';
import { DECISION_RIGHTS } from '../contracts/brain.js';
import type { BrainTypeV2 } from '../contracts/local-brain.js';

/**
 * M2.1 authority areas. Each area is a named rule over an existing Phase 1
 * decision right; this is a taxonomy of *purposes*, not a second rights system.
 */
export const AUTHORITY_AREAS = [
  'mission_governance',
  'mission_evaluation',
  'department_formation',
  'global_resource_arbitration',
  'cross_domain_coordination',
  'policy_enforcement',
  'escalation_handling',
  'local_planning',
  'task_decomposition',
  'delegation',
  'agent_assignment',
  'local_execution_authorization',
  'evidence_acceptance',
] as const;
export type AuthorityArea = (typeof AUTHORITY_AREAS)[number];

export type AuthorityScopeKind = 'mission' | 'domain' | 'team';

export interface AuthorityRule {
  area: AuthorityArea;
  right: DecisionRight;
  owners: readonly BrainTypeV2[];
  scope: AuthorityScopeKind;
  delegable: boolean;
  escalation: 'parent' | 'central' | 'none';
}

/** Rights that never leave the central brain, grant or no grant. */
export const NON_DELEGABLE_RIGHTS: readonly DecisionRight[] = [
  'policy.set',
  'agent.define',
  'skill.register',
  'mission.cancel',
  'resource.allocate',
  'conflict.resolve',
] as const;

const centralOnly = (area: AuthorityArea, right: DecisionRight): AuthorityRule => ({
  area,
  right,
  owners: ['central'],
  scope: 'mission',
  delegable: false,
  escalation: 'none',
});

const localRule = (
  area: AuthorityArea,
  right: DecisionRight,
  scope: AuthorityScopeKind,
  owners: readonly BrainTypeV2[] = ['team', 'local'],
): AuthorityRule => ({ area, right, owners, scope, delegable: true, escalation: 'parent' });

export const AUTHORITY_MATRIX: Readonly<Record<AuthorityArea, readonly AuthorityRule[]>> = {
  mission_governance: [centralOnly('mission_governance', 'mission.plan')],
  mission_evaluation: [localRule('mission_evaluation', 'mission.approve', 'domain', ['central', 'team', 'local'])],
  department_formation: [centralOnly('department_formation', 'agent.define')],
  global_resource_arbitration: [centralOnly('global_resource_arbitration', 'resource.allocate')],
  cross_domain_coordination: [centralOnly('cross_domain_coordination', 'conflict.resolve')],
  policy_enforcement: [centralOnly('policy_enforcement', 'policy.set')],
  escalation_handling: [
    { area: 'escalation_handling', right: 'conflict.resolve', owners: ['central', 'team'], scope: 'domain', delegable: false, escalation: 'central' },
  ],
  local_planning: [localRule('local_planning', 'mission.plan', 'domain')],
  task_decomposition: [localRule('task_decomposition', 'mission.plan', 'domain')],
  delegation: [localRule('delegation', 'mission.assign', 'domain', ['central', 'team', 'local'])],
  agent_assignment: [localRule('agent_assignment', 'mission.assign', 'team')],
  local_execution_authorization: [localRule('local_execution_authorization', 'mission.approve', 'team')],
  evidence_acceptance: [localRule('evidence_acceptance', 'mission.approve', 'domain')],
};

export function rulesForArea(area: AuthorityArea): readonly AuthorityRule[] {
  return AUTHORITY_MATRIX[area] ?? [];
}

export function ruleFor(area: AuthorityArea, brainType: BrainTypeV2): AuthorityRule | undefined {
  return rulesForArea(area).find((rule) => rule.owners.includes(brainType));
}

export function isNonDelegableRight(right: DecisionRight): boolean {
  return NON_DELEGABLE_RIGHTS.includes(right);
}

export function isKnownRight(right: string): right is DecisionRight {
  return (DECISION_RIGHTS as readonly string[]).includes(right);
}
