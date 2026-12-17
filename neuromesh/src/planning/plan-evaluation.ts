/**
 * Phase 5 plan evaluation and selection.
 *
 * Contract:
 * - Every mandatory requirement is evaluated on its own (one coverage entry per
 *   brief outcome); coverage is never inferred from a sibling requirement.
 * - Incomplete coverage is a hard failure: any `uncovered` requirement rejects
 *   the plan, so a partially covered plan can never be reported as complete.
 * - A `covered_unverified` requirement is covered but **not passed**: it is
 *   excluded from `coverage_summary.verified`, capped at the 0.5 coverage score
 *   and listed under `unverified`. Only a verification path makes it verified;
 *   plan evaluation runs before execution, so "verified" means the path exists,
 *   not that a result was observed.
 * - Graph validity is checked independently of requirement coverage:
 *   `validateCognitivePlan` rejects cycles, self-dependencies and unknown
 *   dependencies before any coverage is looked at. A plan that covers every
 *   mandatory requirement but has a cyclic graph is rejected, and a plan with
 *   any other hard failure is rejected no matter how high its soft scores are.
 *
 * Hard constraints reject a plan; nothing soft can override them. Soft
 * dimensions stay separate and named so trade-offs are visible rather than
 * collapsed into one opaque score.
 */
import type { CognitivePlan, PlanNode, RiskLevel } from './contracts.js';
import { PLAN_LIMITS, validateCognitivePlan } from './contracts.js';
import type { MissionBrief } from './understanding.js';
import { HierarchyError } from '../hierarchy/errors.js';

export const PLAN_EVALUATION_VERSION = '1.0.0' as const;

export const PLAN_FAILURE_CODES = [
  'requirement_uncovered',
  'capability_unassigned',
  'dependency_invalid',
  'resource_exceeded',
  'risk_above_policy',
  'verification_missing',
  'evidence_missing',
  'irreversible_action',
  'committed_node_removed',
  'authority_missing',
] as const;
export type PlanFailureCode = (typeof PLAN_FAILURE_CODES)[number];

export const PLAN_DIMENSIONS = [
  'requirement_coverage',
  'capability_compatibility',
  'dependency_validity',
  'resource_feasibility',
  'risk',
  'evidence_requirements',
  'expected_quality',
  'recovery_feasibility',
  'uncertainty',
  'reversibility',
] as const;
export type PlanDimension = (typeof PLAN_DIMENSIONS)[number];

export interface PlanFailure {
  code: PlanFailureCode;
  node_id: string | null;
  detail: string;
}

export interface DimensionScore {
  dimension: PlanDimension;
  score: number | null;
  detail: string;
}

export interface ModelAssignmentSummary {
  node_id: string;
  model_id: string | null;
  eligible: boolean;
  reason: string;
}

export type RequirementCoverageStatus = 'covered_verified' | 'covered_unverified' | 'uncovered';

export interface RequirementCoverage {
  requirement_id: string;
  statement: string;
  /** Mission outcomes are mandatory; the brief models no optional requirement. */
  mandatory: boolean;
  producing_node_ids: string[];
  verification_node_ids: string[];
  status: RequirementCoverageStatus;
}

export interface RequirementCoverageSummary {
  total: number;
  covered: number;
  verified: number;
  uncovered: string[];
  unverified: string[];
}

export interface PlanEvaluation {
  plan_id: string;
  accepted: boolean;
  hard_failures: PlanFailure[];
  dimensions: DimensionScore[];
  uncertainty: number | null;
  scored: boolean;
  /** Every mandatory requirement with its producing and verification nodes. */
  requirement_coverage: RequirementCoverage[];
  coverage_summary: RequirementCoverageSummary;
}

export interface EvaluationPolicy {
  policy_id: string;
  version: string;
  require_verification: boolean;
  require_evidence: boolean;
  allow_irreversible: boolean;
  max_risk: RiskLevel;
}

export const DEFAULT_EVALUATION_POLICY: EvaluationPolicy = {
  policy_id: 'pol_plan_default',
  version: PLAN_EVALUATION_VERSION,
  require_verification: true,
  require_evidence: true,
  allow_irreversible: false,
  max_risk: 'medium',
};

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

export function evaluatePlan(input: {
  plan: CognitivePlan;
  brief: MissionBrief;
  assignments: readonly ModelAssignmentSummary[];
  policy?: EvaluationPolicy;
  committed_node_ids?: readonly string[];
  authorized_actions?: readonly string[];
}): PlanEvaluation {
  const plan = validateCognitivePlan(input.plan);
  const policy = input.policy ?? DEFAULT_EVALUATION_POLICY;
  const failures: PlanFailure[] = [];
  const byNode = new Map(plan.nodes.map((node) => [node.node_id, node]));
  const assignmentByNode = new Map(input.assignments.map((assignment) => [assignment.node_id, assignment]));
  const committed = new Set(input.committed_node_ids ?? []);
  const authorized = new Set(input.authorized_actions ?? []);

  for (const node of plan.nodes) {
    if (committed.has(node.node_id) === false && input.committed_node_ids !== undefined && byNode.has(node.node_id)) {
      // committed ids must still exist; removal is checked below
    }
    const assignment = assignmentByNode.get(node.node_id);
    const needsModel = node.kind !== 'verification' && node.kind !== 'mission';
    if (needsModel && (assignment === undefined || !assignment.eligible)) {
      failures.push({ code: 'capability_unassigned', node_id: node.node_id, detail: assignment?.reason ?? 'no model assignment' });
    }
    for (const dependency of node.depends_on) {
      if (!byNode.has(dependency)) failures.push({ code: 'dependency_invalid', node_id: node.node_id, detail: `unknown dependency ${dependency}` });
    }
    if (node.verification.required && node.verification.method === null) {
      failures.push({ code: 'verification_missing', node_id: node.node_id, detail: 'verification required without a method' });
    }
    if (policy.require_evidence && node.kind !== 'mission' && node.expected_evidence.length === 0) {
      failures.push({ code: 'evidence_missing', node_id: node.node_id, detail: 'node declares no expected evidence' });
    }
    if (!policy.allow_irreversible && !node.reversible && node.kind !== 'mission') {
      failures.push({ code: 'irreversible_action', node_id: node.node_id, detail: 'irreversible node is not permitted by policy' });
    }
    for (const action of node.requires_actions) {
      if (!authorized.has(action)) {
        failures.push({ code: 'authority_missing', node_id: node.node_id, detail: `action ${action} is not delegated` });
      }
    }
  }
  for (const committedId of committed) {
    if (!byNode.has(committedId)) failures.push({ code: 'committed_node_removed', node_id: committedId, detail: 'a committed node is missing from the plan' });
  }
  if (plan.nodes.length > input.brief.resource_limits.max_nodes) {
    failures.push({ code: 'resource_exceeded', node_id: null, detail: `${plan.nodes.length} nodes exceeds budget ${input.brief.resource_limits.max_nodes}` });
  }
  const parallelWidth = maxParallelWidth(plan.nodes);
  if (parallelWidth > input.brief.resource_limits.max_parallel) {
    failures.push({ code: 'resource_exceeded', node_id: null, detail: `parallel width ${parallelWidth} exceeds ${input.brief.resource_limits.max_parallel}` });
  }
  const distinctModels = new Set(input.assignments.map((assignment) => assignment.model_id).filter((id): id is string => id !== null));
  if (distinctModels.size > input.brief.resource_limits.max_models) {
    failures.push({ code: 'resource_exceeded', node_id: null, detail: `${distinctModels.size} models exceeds budget ${input.brief.resource_limits.max_models}` });
  }
  if (RISK_ORDER[plan.risk] > RISK_ORDER[policy.max_risk]) {
    failures.push({ code: 'risk_above_policy', node_id: null, detail: `risk ${plan.risk} exceeds policy ${policy.max_risk}` });
  }
  const coverage = evaluateRequirementCoverage(plan, input.brief);
  if (plan.nodes.length > 0) {
    for (const entry of coverage) {
      if (entry.status === 'uncovered') {
        failures.push({
          code: 'requirement_uncovered',
          node_id: null,
          detail: `requirement ${entry.requirement_id} has no producing node: ${entry.statement.slice(0, 120)}`,
        });
      }
    }
  }
  const coverageSummary: RequirementCoverageSummary = {
    total: coverage.length,
    covered: coverage.filter((entry) => entry.status !== 'uncovered').length,
    verified: coverage.filter((entry) => entry.status === 'covered_verified').length,
    uncovered: coverage.filter((entry) => entry.status === 'uncovered').map((entry) => entry.requirement_id),
    unverified: coverage.filter((entry) => entry.status === 'covered_unverified').map((entry) => entry.requirement_id),
  };

  const dimensions = scoreDimensions(plan, input.assignments, failures, coverageSummary);
  return {
    plan_id: plan.plan_id,
    accepted: failures.length === 0,
    hard_failures: failures,
    dimensions,
    uncertainty: uncertaintyOf(plan),
    scored: true,
    requirement_coverage: coverage,
    coverage_summary: coverageSummary,
  };
}

function nodeReferences(node: PlanNode, requirementId: string): boolean {
  const values = [...node.outputs, ...node.expected_evidence, ...node.completion_criteria];
  return values.some((value) => value.split(/[^A-Za-z0-9_]+/).some((token) => token === requirementId));
}

/**
 * Per-requirement coverage. A mandatory requirement is covered only when a
 * producing node names its id exactly (token match, never substring), and
 * verified only when a verification node names it or verifies its producer —
 * plan evaluation runs before execution, so verification here means a
 * verification path exists, not that a result was observed.
 */
export function evaluateRequirementCoverage(plan: CognitivePlan, brief: MissionBrief): RequirementCoverage[] {
  return brief.outcomes.map((outcome) => {
    const producing = plan.nodes.filter((node) => node.kind !== 'verification' && nodeReferences(node, outcome.requirement_id));
    const verification = plan.nodes.filter(
      (node) =>
        node.kind === 'verification' &&
        (nodeReferences(node, outcome.requirement_id) ||
          producing.some((producer) => node.depends_on.includes(producer.node_id))),
    );
    const status: RequirementCoverageStatus =
      producing.length === 0 ? 'uncovered' : verification.length > 0 ? 'covered_verified' : 'covered_unverified';
    return {
      requirement_id: outcome.requirement_id,
      statement: outcome.statement,
      mandatory: true,
      producing_node_ids: [...new Set(producing.map((node) => node.node_id))].sort(),
      verification_node_ids: [...new Set(verification.map((node) => node.node_id))].sort(),
      status,
    };
  });
}

function maxParallelWidth(nodes: readonly PlanNode[]): number {
  const width = new Map<string, number>();
  for (const node of nodes) {
    const key = node.parallel_group ?? node.node_id;
    width.set(key, (width.get(key) ?? 0) + 1);
  }
  return Math.max(0, ...width.values());
}

function scoreDimensions(
  plan: CognitivePlan,
  assignments: readonly ModelAssignmentSummary[],
  failures: readonly PlanFailure[],
  coverage: RequirementCoverageSummary,
): DimensionScore[] {
  const has = (code: PlanFailureCode): boolean => failures.some((failure) => failure.code === code);
  const eligible = assignments.filter((assignment) => assignment.eligible).length;
  const parallel = plan.nodes.filter((node) => node.parallel_group !== null).length;
  const verifications = plan.nodes.filter((node) => node.kind === 'verification').length;
  const recoveries = plan.nodes.filter((node) => node.recovery.strategy !== 'none').length;
  const reversible = plan.nodes.filter((node) => node.reversible).length;
  return [
    {
      dimension: 'requirement_coverage',
      score: has('requirement_uncovered') ? 0 : coverage.verified === coverage.total ? 1 : 0.5,
      detail: has('requirement_uncovered')
        ? `${coverage.uncovered.length}/${coverage.total} outcome(s) have no producing node`
        : coverage.unverified.length > 0
          ? `${coverage.covered}/${coverage.total} outcome(s) covered; ${coverage.unverified.length} await verification evidence`
          : 'every outcome has a producing and a verification node',
    },
    { dimension: 'capability_compatibility', score: has('capability_unassigned') ? null : Math.min(1, eligible / Math.max(1, assignments.length)), detail: has('capability_unassigned') ? 'a node has no eligible model' : 'every node has an eligible model' },
    { dimension: 'dependency_validity', score: has('dependency_invalid') ? 0 : 1, detail: has('dependency_invalid') ? 'invalid dependency reference' : 'dependencies resolve' },
    { dimension: 'resource_feasibility', score: has('resource_exceeded') ? 0 : 1, detail: has('resource_exceeded') ? 'budget exceeded' : 'within budget' },
    { dimension: 'risk', score: plan.risk === 'low' ? 1 : plan.risk === 'medium' ? 0.5 : 0, detail: `plan risk is ${plan.risk}` },
    { dimension: 'evidence_requirements', score: has('evidence_missing') ? 0 : 1, detail: has('evidence_missing') ? 'a node has no expected evidence' : 'every node declares expected evidence' },
    { dimension: 'expected_quality', score: Math.min(1, (eligible + verifications) / Math.max(1, assignments.length + 1)), detail: 'eligible assignments plus verification coverage' },
    { dimension: 'recovery_feasibility', score: recoveries === 0 ? 0.5 : Math.min(1, recoveries / Math.max(1, plan.nodes.length / 2)), detail: `${recoveries} nodes have recovery paths` },
    { dimension: 'uncertainty', score: null, detail: 'uncertainty is reported separately; it is not a quality score' },
    { dimension: 'reversibility', score: Math.min(1, reversible / Math.max(1, plan.nodes.length)), detail: `${reversible}/${plan.nodes.length} nodes reversible` },
  ];
}

function uncertaintyOf(plan: CognitivePlan): number | null {
  const uncertain = plan.nodes.filter((node) => node.recovery.strategy === 'none' && !node.reversible).length;
  if (plan.nodes.length === 0) return null;
  return Math.round((uncertain / plan.nodes.length) * 100) / 100;
}

export interface PlanComparison {
  selected_plan_id: string;
  pareto_front: string[];
  dominated: { plan_id: string; by: string; tradeoff: string }[];
  tradeoffs: string[];
  rationale: string;
}

/**
 * Pareto comparison over the named soft dimensions, then a documented
 * lexicographic tie-break. No opaque aggregate score is produced.
 */
export function comparePlans(plans: readonly CognitivePlan[], evaluations: readonly PlanEvaluation[]): PlanComparison {
  if (plans.length === 0) throw new HierarchyError('invalid_contract', 'comparePlans needs at least one plan');
  if (plans.length > PLAN_LIMITS.max_candidates) throw new HierarchyError('limit_exceeded', `compare at most ${PLAN_LIMITS.max_candidates} plans`);
  const byId = new Map(evaluations.map((evaluation) => [evaluation.plan_id, evaluation]));
  for (const plan of plans) {
    if (!byId.has(plan.plan_id)) throw new HierarchyError('invalid_contract', `no evaluation for ${plan.plan_id}`);
  }
  const usable = plans.filter((plan) => byId.get(plan.plan_id)!.accepted);
  if (usable.length === 0) {
    return {
      selected_plan_id: plans[0]!.plan_id,
      pareto_front: [],
      dominated: plans.map((plan) => ({ plan_id: plan.plan_id, by: '', tradeoff: 'rejected by a hard constraint' })),
      tradeoffs: [],
      rationale: 'every candidate violated a hard constraint; none is selected',
    };
  }
  const vector = (planId: string): number[] => {
    const evaluation = byId.get(planId)!;
    return evaluation.dimensions.filter((dim) => dim.score !== null).map((dim) => dim.score as number);
  };
  const dominates = (a: string, b: string): boolean => {
    const left = vector(a);
    const right = vector(b);
    if (left.length !== right.length) return false;
    let strict = false;
    for (let index = 0; index < left.length; index += 1) {
      if (left[index]! < right[index]!) return false;
      if (left[index]! > right[index]!) strict = true;
    }
    return strict;
  };
  const pareto = usable.filter((plan) => !usable.some((other) => other.plan_id !== plan.plan_id && dominates(other.plan_id, plan.plan_id)));
  const dominated = usable
    .filter((plan) => !pareto.includes(plan))
    .map((plan) => {
      const by = pareto.find((candidate) => dominates(candidate.plan_id, plan.plan_id))!;
      return { plan_id: plan.plan_id, by: by.plan_id, tradeoff: 'inferior on every scored dimension to the dominating plan' };
    });
  const tieBreak = (plan: CognitivePlan): { coverage: number; feasibility: number; reversibility: number; rank: number } => {
    const evaluation = byId.get(plan.plan_id)!;
    const get = (dimension: PlanDimension): number => evaluation.dimensions.find((dim) => dim.dimension === dimension)?.score ?? 0;
    return {
      coverage: get('requirement_coverage'),
      feasibility: get('resource_feasibility'),
      reversibility: get('reversibility'),
      // Input order is the strategy rank order: a tie keeps the better-ranked
      // strategy instead of whichever plan id sorts first.
      rank: plans.findIndex((candidate) => candidate.plan_id === plan.plan_id),
    };
  };
  const ranked = [...pareto].sort((a, b) => {
    const left = tieBreak(a);
    const right = tieBreak(b);
    if (left.coverage !== right.coverage) return right.coverage - left.coverage;
    if (left.feasibility !== right.feasibility) return right.feasibility - left.feasibility;
    if (left.reversibility !== right.reversibility) return right.reversibility - left.reversibility;
    return left.rank - right.rank;
  });
  const selected = ranked[0]!;
  const tradeoffs = ranked.slice(1).map((plan) => `${plan.plan_id} stays on the Pareto front but loses the lexicographic tie-break (coverage, feasibility, reversibility, then strategy rank)`);
  return {
    selected_plan_id: selected.plan_id,
    pareto_front: ranked.map((plan) => plan.plan_id),
    dominated,
    tradeoffs,
    rationale:
      ranked.length === 1
        ? 'single non-dominated candidate'
        : `selected by lexicographic order of requirement_coverage, resource_feasibility, reversibility among ${ranked.length} non-dominated candidates`,
  };
}
