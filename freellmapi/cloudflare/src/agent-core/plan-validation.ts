/**
 * Specification-backed plan validation (Phase D) — the acceptance gate between
 * planning and execution. `validatePlan` answers "is this shape legal?"; this
 * answers "does this plan actually implement the Specification it was planned
 * from?".
 *
 * Pure data in, structured report out: no model call, no store access, no
 * execution. A plan that fails here must never reach `executeGraph`.
 */

import {
  AGENT_IDS,
  validateExecutionPolicy,
  validatePlan,
  type AgentId,
  type CriterionId,
  type ExecutionPlan,
  type PlannedTask,
  type RequirementId,
} from './contracts';
import type { Specification } from './mission-contracts';
import { TOOL_REGISTRY } from '../tools/registry';

export type PlanValidationIssueKind =
  | 'structure'
  | 'graph'
  | 'tool'
  | 'specialist'
  | 'criterion'
  | 'requirement'
  | 'coverage'
  | 'dependency'
  | 'policy';

/** One concrete reason a plan was rejected, bound to the object it concerns. */
export interface PlanValidationIssue {
  kind: PlanValidationIssueKind;
  /** Stable machine code, e.g. `missing_expected_output`, `unknown_tool`. */
  code: string;
  message: string;
  task_id: string | null;
  requirement_id: string | null;
  criterion_id: string | null;
}

export interface PlanValidationReport {
  valid: boolean;
  mode: ExecutionPlan['mode'] | null;
  /** False for `direct_response` plans: they carry no task graph to validate. */
  graph_checked: boolean;
  structural_errors: string[];
  graph_errors: string[];
  missing_tools: { task_id: string; tool_id: string }[];
  incompatible_specialists: { task_id: string; agent_id: string; missing_tools: string[] }[];
  /** Tools a task needs that NO enabled specialist is authorised for: a gap to reassign or re-scope, never to patch by widening a profile. */
  unavailable_capabilities: { task_id: string; tool_id: string }[];
  unknown_requirements: { task_id: string; requirement_id: string }[];
  uncovered_requirements: RequirementId[];
  unknown_criteria: { task_id: string; criterion_id: string }[];
  uncovered_criteria: CriterionId[];
  invalid_dependencies: string[];
  cycles: string[][];
  invalid_policies: string[];
  /** Topological task order, empty when the graph has a cycle or no tasks. */
  order: string[];
  /** Tasks with no dependencies: the ones free to start in parallel. */
  parallel_ready: string[];
  issues: PlanValidationIssue[];
  /** Flat, human-readable rejection reasons (one per issue). */
  reasons: string[];
}

export interface PlanAgentCatalog {
  has(agentId: string): boolean;
  get(agentId: string): { enabled: boolean; allowed_tools: readonly string[] };
  /** Enabled specialists and the tools they are authorised for, for gap detection. */
  list?(): { agent_id: string; enabled: boolean; allowed_tools: readonly string[] }[];
}

export interface PlanValidationOptions {
  /** Real Agent Registry: specialists must exist, be enabled and allow the tools they are given. */
  agents?: PlanAgentCatalog;
  /** Real Tool Registry lookup; defaults to the shipped registry. */
  knownTools?: (toolId: string) => boolean;
}

const defaultKnownTools = (toolId: string): boolean => Object.prototype.hasOwnProperty.call(TOOL_REGISTRY, toolId);

/**
 * A plan the planner refused to hand over (unparseable or structurally
 * invalid while a Specification exists). Carries the same structured report
 * shape as a deep rejection so callers need only one error path.
 */
export class PlanRejectedError extends Error {
  constructor(readonly report: PlanValidationReport) {
    super(`Plan rejected: ${report.reasons.join('; ') || 'invalid plan'}`);
    this.name = 'PlanRejectedError';
  }
}

/** A rejection report for a plan that could not even be parsed into a shape. */
export function invalidPlanReport(message: string): PlanValidationReport {
  const report = emptyReport();
  report.structural_errors.push(message);
  report.issues.push({
    kind: 'structure',
    code: 'invalid_plan_structure',
    message,
    task_id: null,
    requirement_id: null,
    criterion_id: null,
  });
  report.reasons.push(message);
  return report;
}

function emptyReport(): PlanValidationReport {
  return {
    valid: false,
    mode: null,
    graph_checked: false,
    structural_errors: [],
    graph_errors: [],
    missing_tools: [],
    incompatible_specialists: [],
    unavailable_capabilities: [],
    unknown_requirements: [],
    uncovered_requirements: [],
    unknown_criteria: [],
    uncovered_criteria: [],
    invalid_dependencies: [],
    cycles: [],
    invalid_policies: [],
    order: [],
    parallel_ready: [],
    issues: [],
    reasons: [],
  };
}

function addIssue(
  report: PlanValidationReport,
  issue: Omit<PlanValidationIssue, 'message'> & { message: string },
): void {
  report.issues.push(issue);
  report.reasons.push(issue.message);
}

/** Transitive task_ids a task waits for (its own `depends_on` closure). */
function dependencyClosure(tasks: Map<string, PlannedTask>, taskId: string): Set<string> {
  const seen = new Set<string>();
  const stack = [...(tasks.get(taskId)?.depends_on ?? [])];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const next = tasks.get(id);
    if (next) stack.push(...next.depends_on);
  }
  return seen;
}

/** Every dependency cycle reachable from the graph, as task-id paths. */
function findCycles(tasks: PlannedTask[]): string[][] {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const state = new Map<string, 'visiting' | 'done'>();
  const found: string[][] = [];
  const visit = (t: PlannedTask, path: string[]): void => {
    const st = state.get(t.task_id);
    if (st === 'done') return;
    if (st === 'visiting') {
      const start = path.indexOf(t.task_id);
      found.push([...(start >= 0 ? path.slice(start) : path), t.task_id]);
      return;
    }
    state.set(t.task_id, 'visiting');
    for (const dep of t.depends_on) {
      const d = byId.get(dep);
      if (d) visit(d, [...path, t.task_id]);
    }
    state.set(t.task_id, 'done');
  };
  for (const t of tasks) visit(t, []);
  return found;
}

/**
 * The structured report for a plan that failed the structural gate. The
 * defect that made it illegal is named as what it is — a dependency cycle or a
 * `depends_on` entry that names no task — so the repair round and the final
 * rejection carry the real shape instead of only "invalid plan structure".
 */
export function structuralReport(plan: unknown, error: string): PlanValidationReport {
  const report = emptyReport();
  const raw = (plan as { tasks?: unknown } | null)?.tasks;
  const tasks: PlannedTask[] = Array.isArray(raw)
    ? (raw as Partial<PlannedTask>[])
        .filter((t) => t !== null && typeof t === 'object' && typeof t.task_id === 'string')
        .map((t) => ({
          ...(t as PlannedTask),
          depends_on: Array.isArray(t.depends_on)
            ? (t.depends_on as unknown[]).filter((d): d is string => typeof d === 'string')
            : [],
        }))
    : [];
  const ids = new Set(tasks.map((t) => t.task_id));
  report.cycles = findCycles(tasks);
  for (const cycle of report.cycles) {
    report.graph_errors.push(`Circular dependency: ${cycle.join(' -> ')}`);
    addIssue(report, {
      kind: 'graph',
      code: 'dependency_cycle',
      message: `Plan contains a dependency cycle: ${cycle.join(' -> ')}`,
      task_id: cycle[0] ?? null,
      requirement_id: null,
      criterion_id: null,
    });
  }
  for (const t of tasks) {
    for (const ref of t.depends_on) {
      if (ids.has(ref)) continue;
      report.invalid_dependencies.push(`Task '${t.task_id}' depends on '${ref}', which is not a task in this plan`);
      addIssue(report, {
        kind: 'dependency',
        code: 'unknown_dependency',
        message: `Task '${t.task_id}' depends on '${ref}', which is not a task in this plan; depends_on must list task_ids, never step descriptions`,
        task_id: t.task_id,
        requirement_id: null,
        criterion_id: null,
      });
    }
  }
  report.structural_errors.push(error);
  addIssue(report, {
    kind: 'structure',
    code: 'invalid_plan_structure',
    message: `Plan is structurally invalid: ${error}`,
    task_id: null,
    requirement_id: null,
    criterion_id: null,
  });
  return report;
}

/**
 * Validate a plan against the Specification it was planned from. The plan is
 * accepted only when it is structurally legal, acyclic, tool-ready for the
 * specialists it names, traceable to real requirements and criteria, and
 * complete: every requirement and every criterion is claimed by a task with
 * the right ordering.
 */
export function validatePlanAgainstSpecification(
  plan: ExecutionPlan,
  specification: Specification,
  opts: PlanValidationOptions = {},
): PlanValidationReport {
  const report = emptyReport();
  const knownTools = opts.knownTools ?? defaultKnownTools;
  const agents = opts.agents;

  // A. Structure — the existing contract is the first gate; this validator
  // never accepts a shape `validatePlan` would reject.
  const structural = validatePlan(plan);
  if (!structural.ok) return structuralReport(plan, structural.error);
  const accepted = structural.plan;
  report.mode = accepted.mode;

  if (accepted.mode === 'direct_response') {
    // Direct answers carry no task graph; coverage gating does not apply.
    report.valid = true;
    return report;
  }
  report.graph_checked = true;

  const tasks = accepted.tasks;
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const requirements = new Map(specification.requirements.map((r) => [r.id, r]));
  const criterionOwner = new Map<string, RequirementId>();
  for (const r of specification.requirements) for (const c of r.acceptance_criteria) criterionOwner.set(c.id, r.id);

  // A. Per-task structure and policy.
  for (const t of tasks) {
    if (typeof t.expected_output !== 'string' || !t.expected_output.trim()) {
      addIssue(report, {
        kind: 'structure',
        code: 'missing_expected_output',
        message: `Task '${t.task_id}' has no expected_output, so its completion cannot be recognised`,
        task_id: t.task_id,
        requirement_id: null,
        criterion_id: null,
      });
    }
    if (!AGENT_IDS.includes(t.agent_id as AgentId)) {
      addIssue(report, {
        kind: 'structure',
        code: 'unknown_specialist',
        message: `Task '${t.task_id}' names unknown specialist '${String(t.agent_id)}'`,
        task_id: t.task_id,
        requirement_id: null,
        criterion_id: null,
      });
    } else if (agents && !agents.has(t.agent_id)) {
      addIssue(report, {
        kind: 'specialist',
        code: 'specialist_not_registered',
        message: `Task '${t.task_id}' is assigned to '${t.agent_id}', which is not registered`,
        task_id: t.task_id,
        requirement_id: null,
        criterion_id: null,
      });
    } else if (agents && !agents.get(t.agent_id).enabled) {
      addIssue(report, {
        kind: 'specialist',
        code: 'specialist_disabled',
        message: `Task '${t.task_id}' is assigned to disabled specialist '${t.agent_id}'`,
        task_id: t.task_id,
        requirement_id: null,
        criterion_id: null,
      });
    }
    if (t.policy !== undefined) {
      const policyError = validateExecutionPolicy(t.policy);
      if (policyError) {
        report.invalid_policies.push(`Task '${t.task_id}' ${policyError}`);
        addIssue(report, {
          kind: 'policy',
          code: 'invalid_policy',
          message: `Task '${t.task_id}' ${policyError}`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: null,
        });
      }
    }
    const reqSeen = new Set<string>();
    for (const id of t.requirement_ids ?? []) {
      if (reqSeen.has(id)) {
        addIssue(report, {
          kind: 'requirement',
          code: 'duplicate_requirement_ref',
          message: `Task '${t.task_id}' claims requirement '${id}' twice`,
          task_id: t.task_id,
          requirement_id: id,
          criterion_id: null,
        });
      }
      reqSeen.add(id);
    }
    const critSeen = new Set<string>();
    for (const id of t.acceptance_criterion_refs ?? []) {
      if (critSeen.has(id)) {
        addIssue(report, {
          kind: 'criterion',
          code: 'duplicate_criterion_ref',
          message: `Task '${t.task_id}' claims criterion '${id}' twice`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: id,
        });
      }
      critSeen.add(id);
    }
  }

  // B. Graph — cycles are caught at acceptance, not at execution.
  report.cycles = findCycles(tasks);
  for (const cycle of report.cycles) {
    report.graph_errors.push(`Circular dependency: ${cycle.join(' -> ')}`);
    addIssue(report, {
      kind: 'graph',
      code: 'dependency_cycle',
      message: `Plan contains a dependency cycle: ${cycle.join(' -> ')}`,
      task_id: cycle[0] ?? null,
      requirement_id: null,
      criterion_id: null,
    });
  }
  if (report.cycles.length === 0) {
    const ordered: PlannedTask[] = [];
    const done = new Set<string>();
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const t of tasks) {
        if (done.has(t.task_id)) continue;
        if (t.depends_on.every((d) => done.has(d))) {
          done.add(t.task_id);
          ordered.push(t);
          progressed = true;
        }
      }
    }
    report.order = ordered.map((t) => t.task_id);
    if (report.order.length !== tasks.length) {
      const missing = tasks.filter((t) => !done.has(t.task_id)).map((t) => t.task_id);
      report.graph_errors.push(`No valid topological order for tasks: ${missing.join(', ')}`);
      addIssue(report, {
        kind: 'graph',
        code: 'no_topological_order',
        message: `Plan has no valid topological order (unorderable tasks: ${missing.join(', ')})`,
        task_id: missing[0] ?? null,
        requirement_id: null,
        criterion_id: null,
      });
    }
    report.parallel_ready = tasks.filter((t) => t.depends_on.length === 0).map((t) => t.task_id);
  }

  // C. Tools — real registry membership and real specialist authorisation.
  for (const t of tasks) {
    const required = t.required_tools ?? [];
    if (required.length === 0) continue;
    const missing: string[] = [];
    for (const toolId of required) {
      if (!knownTools(toolId)) {
        missing.push(toolId);
        report.missing_tools.push({ task_id: t.task_id, tool_id: toolId });
        addIssue(report, {
          kind: 'tool',
          code: 'unknown_tool',
          message: `Task '${t.task_id}' requires tool '${toolId}', which is not in the Tool Registry`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: null,
        });
      }
    }
    if (agents && agents.has(t.agent_id)) {
      const allowed = new Set(agents.get(t.agent_id).allowed_tools);
      const unauthorised = required.filter((toolId) => knownTools(toolId) && !allowed.has(toolId));
      if (unauthorised.length > 0) {
        report.incompatible_specialists.push({ task_id: t.task_id, agent_id: t.agent_id, missing_tools: unauthorised });
        addIssue(report, {
          kind: 'specialist',
          code: 'specialist_missing_tool_permission',
          message: `Task '${t.task_id}' is assigned to '${t.agent_id}', which is not authorised for: ${unauthorised.join(', ')}`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: null,
        });
      }
    }
    if (agents?.list) {
      const authorised = new Set<string>();
      for (const agent of agents.list()) if (agent.enabled) for (const toolId of agent.allowed_tools) authorised.add(toolId);
      for (const toolId of required) {
        if (!knownTools(toolId) || authorised.has(toolId)) continue;
        report.unavailable_capabilities.push({ task_id: t.task_id, tool_id: toolId });
        addIssue(report, {
          kind: 'specialist',
          code: 'no_authorised_specialist',
          message: `Task '${t.task_id}' needs tool '${toolId}', which no enabled specialist is authorised for; reassign, re-scope the task or extend the profile deliberately — the plan must not widen permissions`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: null,
        });
      }
    }
  }

  // D. Requirements and criteria — traceability to this exact specification.
  for (const t of tasks) {
    for (const reqId of t.requirement_ids ?? []) {
      if (!requirements.has(reqId)) {
        report.unknown_requirements.push({ task_id: t.task_id, requirement_id: reqId });
        addIssue(report, {
          kind: 'requirement',
          code: 'unknown_requirement',
          message: `Task '${t.task_id}' claims requirement '${reqId}', which the specification does not define`,
          task_id: t.task_id,
          requirement_id: reqId,
          criterion_id: null,
        });
      }
    }
    for (const critId of t.acceptance_criterion_refs ?? []) {
      const owner = criterionOwner.get(critId);
      if (!owner) {
        report.unknown_criteria.push({ task_id: t.task_id, criterion_id: critId });
        addIssue(report, {
          kind: 'criterion',
          code: 'unknown_criterion',
          message: `Task '${t.task_id}' references criterion '${critId}', which the specification does not define`,
          task_id: t.task_id,
          requirement_id: null,
          criterion_id: critId,
        });
        continue;
      }
      const claims = t.requirement_ids ?? [];
      if (!claims.includes(owner)) {
        addIssue(report, {
          kind: 'criterion',
          code: 'criterion_requirement_mismatch',
          message: `Task '${t.task_id}' references criterion '${critId}' but does not claim its requirement '${owner}'`,
          task_id: t.task_id,
          requirement_id: owner,
          criterion_id: critId,
        });
      }
    }
  }

  // E. Coverage — a report is not a gate; uncovered work rejects the plan.
  const claimedRequirements = new Set<string>();
  for (const t of tasks) for (const id of t.requirement_ids ?? []) claimedRequirements.add(id);
  report.uncovered_requirements = specification.requirements
    .map((r) => r.id)
    .filter((id) => !claimedRequirements.has(id));
  for (const id of report.uncovered_requirements) {
    addIssue(report, {
      kind: 'coverage',
      code: 'uncovered_requirement',
      message: `Requirement '${id}' is not claimed by any task`,
      task_id: null,
      requirement_id: id,
      criterion_id: null,
    });
  }
  const claimedCriteria = new Set<string>();
  for (const t of tasks) for (const id of t.acceptance_criterion_refs ?? []) claimedCriteria.add(id);
  report.uncovered_criteria = ([...criterionOwner.keys()] as CriterionId[]).filter((id) => !claimedCriteria.has(id));
  for (const id of report.uncovered_criteria) {
    addIssue(report, {
      kind: 'coverage',
      code: 'uncovered_criterion',
      message: `Acceptance criterion '${id}' is not claimed by any task`,
      task_id: null,
      requirement_id: criterionOwner.get(id) ?? null,
      criterion_id: id,
    });
  }

  // F. Requirement ordering — a task implementing a requirement whose
  // prerequisite is implemented elsewhere must wait for that work.
  for (const t of tasks) {
    const closure = dependencyClosure(byId, t.task_id);
    for (const reqId of t.requirement_ids ?? []) {
      const req = requirements.get(reqId);
      if (!req) continue;
      const claims = new Set(t.requirement_ids ?? []);
      for (const depReqId of req.depends_on ?? []) {
        if (claims.has(depReqId)) continue;
        const prerequisiteTasks = tasks.filter(
          (other) => other.task_id !== t.task_id && (other.requirement_ids ?? []).includes(depReqId),
        );
        if (prerequisiteTasks.length === 0) continue; // reported as coverage
        const waits = prerequisiteTasks.some((other) => closure.has(other.task_id));
        if (!waits) {
          report.invalid_dependencies.push(
            `Task '${t.task_id}' implements '${reqId}' but does not wait for '${depReqId}' (${prerequisiteTasks.map((x) => x.task_id).join(', ')})`,
          );
          addIssue(report, {
            kind: 'dependency',
            code: 'requirement_order_violated',
            message: `Task '${t.task_id}' implements requirement '${reqId}' before its prerequisite '${depReqId}' (implemented by ${prerequisiteTasks
              .map((x) => `'${x.task_id}'`)
              .join(', ')}); add the dependency`,
            task_id: t.task_id,
            requirement_id: reqId,
            criterion_id: null,
          });
        }
      }
    }
  }

  report.valid = report.issues.length === 0;
  return report;
}
