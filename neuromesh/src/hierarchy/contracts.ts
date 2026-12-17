/**
 * Phase 3 organizational contracts.
 *
 * The hierarchy is explicit and versioned: Central Brain, Team Brain, Specialist
 * Agent, Cognitive Unit and Skill all share one node contract shape, so a new
 * implementation is introduced by declaring `implementation.type_id`, not by
 * changing the orchestrator (scenario N).
 *
 * Authority never lives in an organizational node. A node's capabilities and
 * scope describe what it may be asked to do; the M2.1 authority layer decides
 * whether it may do it. Extensions that try to carry authority metadata are
 * refused at validation time.
 */
import type { IssueList } from '../validation.js';
import {
  check,
  expectArray,
  expectEnum,
  expectIsoTimestamp,
  expectNonNegativeNumber,
  expectRecord,
  expectString,
  finish,
} from '../validation.js';
import { isVersion } from '../version.js';
import type { Extensions, Provenance, ResourceBudget } from '../contracts/common.js';
import { validateBudget, validateProvenance } from '../contracts/common.js';
import { assertIdOf } from '../ids.js';

export const HIERARCHY_CONTRACT_VERSION = '1.0.0' as const;

export const NODE_KINDS = ['central_brain', 'team_brain', 'specialist_agent', 'cognitive_unit', 'skill'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const NODE_LIFECYCLE_STATES = ['proposed', 'active', 'suspended', 'draining', 'retired'] as const;
export type NodeLifecycleState = (typeof NODE_LIFECYCLE_STATES)[number];

export const NODE_HEALTH_STATES = ['healthy', 'degraded', 'failed', 'unknown'] as const;
export type NodeHealthState = (typeof NODE_HEALTH_STATES)[number];

export const FAILURE_MODES = [
  'timeout',
  'crash',
  'delegation_expired',
  'communication_lost',
  'capability_missing',
  'resource_exhausted',
  'contract_invalid',
] as const;
export type FailureMode = (typeof FAILURE_MODES)[number];

export const RECOVERY_STRATEGIES = ['retry', 'reassign', 'degrade', 'escalate', 'replace', 'none'] as const;
export type RecoveryStrategy = (typeof RECOVERY_STRATEGIES)[number];

export const COMMUNICATION_CHANNELS = ['mesh', 'direct', 'aggregate'] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

/** Structural parent rules. Dynamic membership is the registry's job, not this map's. */
export const ALLOWED_PARENT_KINDS: Readonly<Record<NodeKind, readonly NodeKind[]>> = {
  central_brain: [],
  team_brain: ['central_brain'],
  specialist_agent: ['team_brain', 'cognitive_unit'],
  cognitive_unit: ['team_brain', 'cognitive_unit'],
  skill: ['team_brain', 'cognitive_unit', 'specialist_agent'],
};

export const ID_KIND_FOR_NODE: Readonly<Record<NodeKind, Parameters<typeof assertIdOf>[0]>> = {
  central_brain: 'brain',
  team_brain: 'brain',
  specialist_agent: 'agent',
  cognitive_unit: 'unit',
  skill: 'skill',
};

/** Extension keys that would smuggle authority through the organizational door. */
export const FORBIDDEN_AUTHORITY_KEYS: readonly string[] = [
  'authority',
  'decision_rights',
  'permissions',
  'rights',
  'grants',
  'security_policy',
  'governance',
];

export interface CapabilityDeclaration {
  capability_id: string;
  domain: string;
  actions: string[];
  limitations: string[];
  /** Declared confidence in [0,1]; evidence about the declaration belongs to M2.5. */
  confidence: number;
}

export interface OrganizationalScope {
  domains: string[];
  mission_ids: string[];
  team_ids: string[];
  unit_ids: string[];
}

export interface CommunicationContract {
  accepts: string[];
  emits: string[];
  channels: CommunicationChannel[];
  max_messages_per_minute: number;
}

export interface FailureSemantics {
  modes: FailureMode[];
  recovery: RecoveryStrategy[];
  max_retries: number;
  escalate_after: number;
  preserves_evidence: boolean;
}

export interface ImplementationDeclaration {
  type_id: string;
  version: string;
  extensions?: Extensions;
}

export interface OrganizationalNode {
  node_id: string;
  node_kind: NodeKind;
  contract_version: string;
  version: string;
  name: string;
  parent_node_id: string | null;
  charter: string;
  lifecycle: NodeLifecycleState;
  health: NodeHealthState;
  capabilities: CapabilityDeclaration[];
  scope: OrganizationalScope;
  resource_limits: ResourceBudget;
  communication: CommunicationContract;
  failure: FailureSemantics;
  implementation: ImplementationDeclaration;
  delegation_depth_limit: number;
  provenance: Provenance;
  registered_at: string;
  extensions?: Extensions;
}

export function nodeIdKind(kind: NodeKind): Parameters<typeof assertIdOf>[0] {
  return ID_KIND_FOR_NODE[kind];
}

function checkId(issues: IssueList, kind: NodeKind, value: unknown, path: string): void {
  if (typeof value !== 'string') return;
  try {
    assertIdOf(nodeIdKind(kind), value);
  } catch (error) {
    issues.push({ path, message: (error as Error).message });
  }
}

function assertNoAuthorityKeys(value: unknown, path: string, issues: IssueList): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const entry of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUTHORITY_KEYS.includes(entry)) {
      issues.push({ path: `${path}.${entry}`, message: 'authority metadata is not part of an organizational contract' });
    }
  }
}

function validateCapability(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const capability = value as Partial<CapabilityDeclaration>;
  expectString(issues, capability.capability_id, `${path}.capability_id`);
  if (typeof capability.capability_id === 'string') {
    try {
      assertIdOf('capability', capability.capability_id);
    } catch (error) {
      issues.push({ path: `${path}.capability_id`, message: (error as Error).message });
    }
  }
  expectString(issues, capability.domain, `${path}.domain`);
  expectArray(issues, capability.actions, `${path}.actions`, { minLength: 1 });
  if (Array.isArray(capability.actions)) {
    capability.actions.forEach((action, index) => expectString(issues, action, `${path}.actions[${index}]`));
  }
  expectArray(issues, capability.limitations, `${path}.limitations`);
  if (typeof capability.confidence !== 'number' || capability.confidence < 0 || capability.confidence > 1) {
    issues.push({ path: `${path}.confidence`, message: 'must be a number in [0,1]' });
  }
}

function validateScope(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const scope = value as Partial<OrganizationalScope>;
  expectArray(issues, scope.domains, `${path}.domains`, { minLength: 1 });
  for (const key of ['mission_ids', 'team_ids', 'unit_ids'] as const) {
    expectArray(issues, scope[key], `${path}.${key}`);
  }
}

function validateCommunication(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const communication = value as Partial<CommunicationContract>;
  expectArray(issues, communication.accepts, `${path}.accepts`);
  expectArray(issues, communication.emits, `${path}.emits`);
  expectArray(issues, communication.channels, `${path}.channels`, { minLength: 1 });
  if (Array.isArray(communication.channels)) {
    communication.channels.forEach((channel, index) =>
      expectEnum(issues, channel, `${path}.channels[${index}]`, COMMUNICATION_CHANNELS),
    );
  }
  if (
    typeof communication.max_messages_per_minute !== 'number' ||
    !Number.isInteger(communication.max_messages_per_minute) ||
    communication.max_messages_per_minute <= 0
  ) {
    issues.push({ path: `${path}.max_messages_per_minute`, message: 'must be a positive integer' });
  }
}

function validateFailure(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const failure = value as Partial<FailureSemantics>;
  expectArray(issues, failure.modes, `${path}.modes`, { minLength: 1 });
  if (Array.isArray(failure.modes)) {
    failure.modes.forEach((mode, index) => expectEnum(issues, mode, `${path}.modes[${index}]`, FAILURE_MODES));
  }
  expectArray(issues, failure.recovery, `${path}.recovery`, { minLength: 1 });
  if (Array.isArray(failure.recovery)) {
    failure.recovery.forEach((strategy, index) =>
      expectEnum(issues, strategy, `${path}.recovery[${index}]`, RECOVERY_STRATEGIES),
    );
  }
  expectNonNegativeNumber(issues, failure.max_retries, `${path}.max_retries`);
  expectNonNegativeNumber(issues, failure.escalate_after, `${path}.escalate_after`);
  check(issues, failure.preserves_evidence === true, `${path}.preserves_evidence`, 'evidence must survive a failure');
}

function validateImplementation(issues: IssueList, value: unknown, path: string): void {
  if (!expectRecord(issues, value, path)) return;
  const implementation = value as Partial<ImplementationDeclaration>;
  expectString(issues, implementation.type_id, `${path}.type_id`);
  expectString(issues, implementation.version, `${path}.version`);
  if (typeof implementation.version === 'string' && !isVersion(implementation.version)) {
    issues.push({ path: `${path}.version`, message: 'must be a semver string' });
  }
  assertNoAuthorityKeys(implementation.extensions, `${path}.extensions`, issues);
}

export function validateOrganizationalNode(value: unknown): OrganizationalNode {
  const issues: IssueList = [];
  const node = (expectRecord(issues, value, '$') ? value : {}) as Partial<OrganizationalNode>;
  try {
    if (!node.node_kind || !NODE_KINDS.includes(node.node_kind)) {
      issues.push({ path: '$.node_kind', message: `must be one of: ${NODE_KINDS.join(', ')}` });
    }
    const kind = (node.node_kind ?? 'central_brain') as NodeKind;
    checkId(issues, kind, node.node_id, '$.node_id');
    expectString(issues, node.contract_version, '$.contract_version');
    if (typeof node.contract_version === 'string' && !isVersion(node.contract_version)) {
      issues.push({ path: '$.contract_version', message: 'must be a semver string' });
    }
    if (typeof node.contract_version === 'string' && isVersion(node.contract_version) && node.contract_version.split('.')[0] !== '1') {
      issues.push({ path: '$.contract_version', message: 'unsupported major version' });
    }
    expectString(issues, node.version, '$.version');
    if (typeof node.version === 'string' && !isVersion(node.version)) {
      issues.push({ path: '$.version', message: 'must be a semver string' });
    }
    expectString(issues, node.name, '$.name');
    expectString(issues, node.charter, '$.charter', { minLength: 16 });
    expectEnum(issues, node.lifecycle, '$.lifecycle', NODE_LIFECYCLE_STATES);
    expectEnum(issues, node.health, '$.health', NODE_HEALTH_STATES);
    if (kind === 'central_brain') {
      check(issues, node.parent_node_id === null, '$.parent_node_id', 'the Central Brain has no parent');
    } else if (typeof node.parent_node_id !== 'string' || node.parent_node_id.length === 0) {
      issues.push({ path: '$.parent_node_id', message: 'a non-central node needs a parent' });
    }
    expectArray(issues, node.capabilities, '$.capabilities', { minLength: 1 });
    if (Array.isArray(node.capabilities)) {
      node.capabilities.forEach((capability, index) => validateCapability(issues, capability, `$.capabilities[${index}]`));
      const ids = node.capabilities.map((capability) => (capability as CapabilityDeclaration | undefined)?.capability_id);
      if (new Set(ids).size !== ids.length) issues.push({ path: '$.capabilities', message: 'capability ids must be unique' });
    }
    validateScope(issues, node.scope, '$.scope');
    validateBudget(issues, node.resource_limits, '$.resource_limits');
    validateCommunication(issues, node.communication, '$.communication');
    validateFailure(issues, node.failure, '$.failure');
    validateImplementation(issues, node.implementation, '$.implementation');
    if (node.delegation_depth_limit !== undefined) {
      if (
        typeof node.delegation_depth_limit !== 'number' ||
        !Number.isInteger(node.delegation_depth_limit) ||
        node.delegation_depth_limit < 0 ||
        node.delegation_depth_limit > 8
      ) {
        issues.push({ path: '$.delegation_depth_limit', message: 'must be an integer in [0,8]' });
      }
    } else {
      issues.push({ path: '$.delegation_depth_limit', message: 'is required' });
    }
    validateProvenance(issues, node.provenance, '$.provenance');
    expectIsoTimestamp(issues, node.registered_at, '$.registered_at');
    assertNoAuthorityKeys(node.extensions, '$.extensions', issues);
  } finally {
    finish('OrganizationalNode', issues);
  }
  return node as OrganizationalNode;
}

export function totalCapabilityActions(node: OrganizationalNode): number {
  return node.capabilities.reduce((total, capability) => total + capability.actions.length, 0);
}

export function nodeHasAction(node: OrganizationalNode, capabilityId: string, action: string): boolean {
  const capability = node.capabilities.find((entry) => entry.capability_id === capabilityId);
  if (!capability) return false;
  return capability.actions.includes(action) || capability.actions.includes('*');
}
