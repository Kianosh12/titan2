/**
 * Phase 5 planning contracts.
 *
 * These sit above the accepted M2.5 `Plan` (cognitive/contracts.ts) and never
 * replace it: a Phase 5 plan is versioned, hierarchical and traceable, and it
 * converts down to an M2.5 plan for execution without changing M2.5 behaviour.
 */
import type { Provenance } from '../contracts/common.js';
import type { FiniteScope } from '../contracts/scope-relations.js';
import type { DecisionScope } from '../contracts/decision.js';
import type { QualityDimension } from '../intelligence/contracts.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const PLANNING_CONTRACT_VERSION = '1.0.0' as const;

export const PLAN_NODE_KINDS = ['mission', 'team', 'specialist', 'subtask', 'verification'] as const;
export type PlanNodeKind = (typeof PLAN_NODE_KINDS)[number];

export const PLAN_STATUSES = ['proposed', 'accepted', 'rejected', 'superseded'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const REVISION_TRIGGERS = [
  'new_evidence',
  'model_failure',
  'participant_loss',
  'contradiction',
  'resource_change',
  'deadline_change',
  'assumption_invalidated',
  'recovery',
] as const;
export type RevisionTrigger = (typeof REVISION_TRIGGERS)[number];

export const RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const PLAN_LIMITS = {
  max_nodes: 64,
  max_depth: 8,
  max_parallel: 8,
  max_revisions: 8,
  max_branches: 16,
  max_candidates: 5,
} as const;

export interface ResourceBudget {
  max_nodes: number;
  max_parallel: number;
  max_models: number;
  max_tokens: number | null;
}

export interface PlanNode {
  node_id: string;
  kind: PlanNodeKind;
  parent_node_id: string | null;
  objective: string;
  assigned_team: string | null;
  assigned_brain: string | null;
  required_capabilities: QualityDimension[];
  depends_on: string[];
  parallel_group: string | null;
  inputs: string[];
  outputs: string[];
  expected_evidence: string[];
  constraints: string[];
  failure_conditions: string[];
  completion_criteria: string[];
  verification: { required: boolean; method: string | null };
  recovery: { strategy: 'none' | 'retry' | 'reassign' | 'escalate'; fallback_node_id: string | null };
  requires_actions: string[];
  reversible: boolean;
}

export interface ConditionalBranch {
  branch_id: string;
  node_id: string;
  when: 'on_failure' | 'on_contradiction' | 'on_uncertainty';
  target_node_id: string;
  detail: string;
}

export interface PlanRevision {
  parent_version: number;
  trigger: RevisionTrigger;
  reason: string;
  evidence_ids: string[];
  changed_node_ids: string[];
  committed_node_ids: string[];
  superseded_node_ids: string[];
  at: string;
}

export interface CognitivePlan {
  contract_version: string;
  plan_id: string;
  mission_id: string;
  version: number;
  status: PlanStatus;
  strategy_id: string;
  objective: string;
  scope: FiniteScope;
  risk: RiskLevel;
  budget: ResourceBudget;
  nodes: PlanNode[];
  branches: ConditionalBranch[];
  revision: PlanRevision | null;
  created_at: string;
  provenance: Provenance;
}

export interface PlanAlternative {
  plan_id: string;
  strategy_id: string;
  nodes: number;
  score: number | null;
  rejected_reason: string | null;
}

function fail(message: string): never {
  throw new HierarchyError('invalid_contract', message);
}

function assertStringArray(value: unknown, field: string): asserts value is string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) fail(`${field} must be a string array`);
}

export function validatePlanNode(value: unknown, path = '$'): PlanNode {
  if (typeof value !== 'object' || value === null) fail(`${path} must be an object`);
  const node = value as Partial<PlanNode>;
  if (typeof node.node_id !== 'string' || !/^nod_[A-Za-z0-9._:-]{1,80}$/.test(node.node_id)) fail(`${path}.node_id must match nod_<name>`);
  if (!PLAN_NODE_KINDS.includes(node.kind as PlanNodeKind)) fail(`${path}.kind is unknown`);
  if (node.parent_node_id !== null && typeof node.parent_node_id !== 'string') fail(`${path}.parent_node_id must be a string or null`);
  if (typeof node.objective !== 'string' || node.objective.trim().length === 0) fail(`${path}.objective is required`);
  assertStringArray(node.depends_on, `${path}.depends_on`);
  assertStringArray(node.required_capabilities ?? [], `${path}.required_capabilities`);
  if ((node.required_capabilities ?? []).some((entry) => typeof entry !== 'string')) fail(`${path}.required_capabilities must be strings`);
  for (const field of ['inputs', 'outputs', 'expected_evidence', 'constraints', 'failure_conditions', 'completion_criteria', 'requires_actions'] as const) {
    assertStringArray(node[field] ?? [], `${path}.${field}`);
  }
  if (node.parallel_group !== null && node.parallel_group !== undefined && typeof node.parallel_group !== 'string') fail(`${path}.parallel_group must be a string or null`);
  if (!node.verification || typeof node.verification.required !== 'boolean') fail(`${path}.verification.required must be a boolean`);
  if (!node.recovery || !['none', 'retry', 'reassign', 'escalate'].includes(node.recovery.strategy)) fail(`${path}.recovery.strategy is unknown`);
  if (typeof node.reversible !== 'boolean') fail(`${path}.reversible must be a boolean`);
  return node as PlanNode;
}

export function validateCognitivePlan(value: unknown): CognitivePlan {
  if (typeof value !== 'object' || value === null) fail('plan must be an object');
  const plan = value as Partial<CognitivePlan>;
  if (plan.contract_version !== PLANNING_CONTRACT_VERSION) fail(`unsupported planning contract version ${String(plan.contract_version)}`);
  if (typeof plan.plan_id !== 'string' || !/^pln_[A-Za-z0-9._:-]{1,80}$/.test(plan.plan_id)) fail('$.plan_id must match pln_<name>');
  if (!Number.isInteger(plan.version) || (plan.version as number) < 1) fail('$.version must be a positive integer');
  if (!PLAN_STATUSES.includes(plan.status as PlanStatus)) fail('$.status is unknown');
  if (!Array.isArray(plan.nodes) || plan.nodes.length === 0) fail('$.nodes must be a non-empty array');
  if (plan.nodes.length > PLAN_LIMITS.max_nodes) fail(`$.nodes exceeds ${PLAN_LIMITS.max_nodes}`);
  const ids = new Set<string>();
  for (const [index, node] of plan.nodes.entries()) {
    const checked = validatePlanNode(node, `$.nodes[${index}]`);
    if (ids.has(checked.node_id)) fail(`duplicate node ${checked.node_id}`);
    ids.add(checked.node_id);
  }
  for (const node of plan.nodes as PlanNode[]) {
    for (const dependency of node.depends_on) {
      if (!ids.has(dependency)) fail(`node ${node.node_id} depends on unknown ${dependency}`);
      if (dependency === node.node_id) fail(`node ${node.node_id} depends on itself`);
    }
  }
  assertAcyclic(plan.nodes as PlanNode[]);
  if (!Array.isArray(plan.branches) || plan.branches.length > PLAN_LIMITS.max_branches) fail(`$.branches exceeds ${PLAN_LIMITS.max_branches}`);
  if (plan.budget === undefined || typeof plan.budget !== 'object') fail('$.budget is required');
  return plan as CognitivePlan;
}

export function assertAcyclic(nodes: readonly PlanNode[]): void {
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (nodeId: string, depth: number): void => {
    if (depth > PLAN_LIMITS.max_depth) fail(`plan depth exceeds ${PLAN_LIMITS.max_depth} at ${nodeId}`);
    const current = state.get(nodeId);
    if (current === 'done') return;
    if (current === 'visiting') fail(`dependency cycle at ${nodeId}`);
    state.set(nodeId, 'visiting');
    const node = byId.get(nodeId);
    if (node) for (const dependency of node.depends_on) visit(dependency, depth + 1);
    state.set(nodeId, 'done');
  };
  for (const node of nodes) visit(node.node_id, 0);
}

export function topoOrder(plan: CognitivePlan): PlanNode[] {
  const byId = new Map(plan.nodes.map((node) => [node.node_id, node]));
  const order: PlanNode[] = [];
  const seen = new Set<string>();
  const stack = new Set<string>();
  const visit = (nodeId: string): void => {
    if (seen.has(nodeId)) return;
    if (stack.has(nodeId)) fail(`dependency cycle at ${nodeId}`);
    stack.add(nodeId);
    const node = byId.get(nodeId);
    if (node) {
      for (const dependency of [...node.depends_on].sort()) visit(dependency);
      order.push(node);
    }
    stack.delete(nodeId);
    seen.add(nodeId);
  };
  for (const node of [...plan.nodes].sort((a, b) => (a.node_id < b.node_id ? -1 : 1))) visit(node.node_id);
  return order;
}

/** Downward conversion to the accepted M2.5 plan; execution code stays untouched. */
export function toLegacyPlan(plan: CognitivePlan, brain_id: string): import('../cognitive/contracts.js').Plan {
  return {
    plan_id: plan.plan_id,
    version: plan.version,
    mission_id: plan.mission_id,
    brain_id,
    origin: plan.version === 1 ? 'initial' : 'revision',
    steps: topoOrder(plan).map((node) => ({
      step_id: node.node_id,
      action: node.objective,
      depends_on: [...node.depends_on],
      expected_outcome: node.outputs.join('; ') || node.objective,
      constraints: [...node.constraints],
      verification: node.verification.method ?? 'none',
      scope: { domains: [...plan.scope.domains], mission_ids: [plan.mission_id] as unknown as DecisionScope['mission_ids'], unit_ids: [], team_ids: [] },
    })),
    created_at: plan.created_at,
    provenance: plan.provenance,
  };
}
