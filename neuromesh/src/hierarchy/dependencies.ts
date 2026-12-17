/**
 * Canonical dependency graph for a mission plan.
 *
 * Every layer that lands a plan graph — the adaptive planner, the runtime at
 * `run()`, replanning and the host's checkpoint restore/commit — validates it
 * here, so no entry point can accept a graph another one refuses. The graph is
 * derived from the plan itself (`depends_on`, `optional_depends_on`); nothing
 * is stored beside it, so there is no second source of truth.
 *
 * Canonical contract (D4 Phase 1.1):
 * - `depends_on` (mandatory) and `optional_depends_on` (optional) are the only
 *   dependency representations. The alternate form `dependencies: [{ task_id,
 *   kind }]` is refused wherever it appears, including an empty array: a graph
 *   that is validated but never read by the scheduler must not exist, and
 *   normalising it would move scheduler semantics into a validator.
 * - Task identity is global to the plan. A task id planned twice — in one team
 *   or across teams — is refused before adjacency is built.
 * - Malformed plan structure (non-array `teams`/`tasks`, non-object entries,
 *   tasks without an id) is a typed issue, never a raw `TypeError`. Handling
 *   stays fail-closed: every such issue is an error.
 *
 * Semantic rules enforced here, never in the scheduler:
 * - Mandatory edges gate execution; optional edges are context only. The
 *   scheduler still reads `depends_on` alone — this validator never moves an
 *   edge from one list to the other except to keep a mandatory declaration
 *   mandatory when the same pair is also declared optional.
 * - Cycles are rejected over the union of both kinds, because a cycle through
 *   an optional edge still cannot be scheduled deterministically.
 *
 * Graph boundary: this module validates the *execution graph* only — task
 * identity and scheduling precedence. The *cognitive interaction graph*
 * (`SparseEventRouter`, `CognitiveFabric`) is a different graph: brain-to-brain
 * events are free, bidirectional and may revisit a pair any number of times.
 * It is not a DAG, no edge here is derived from it, and nothing in this
 * validator may constrain its future design. The executable distinction lives
 * in `tests/graph-boundaries.test.ts`.
 */
import { HierarchyError } from './errors.js';

export const DEPENDENCY_KINDS = ['mandatory', 'optional'] as const;
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];

/** One declared edge: `from` waits for `to`. */
export interface DependencyEdge {
  /** Consumer task that declares the dependency. */
  from: string;
  /** Task the consumer depends on. */
  to: string;
  kind: DependencyKind;
}

export type DependencyIssueCode =
  | 'unknown_task'
  | 'self_dependency'
  | 'invalid_dependency'
  | 'invalid_dependency_kind'
  | 'alternate_dependency_form'
  | 'duplicate_task'
  | 'invalid_plan'
  | 'invalid_task'
  | 'duplicate_edge'
  | 'mandatory_precedence'
  | 'dependency_cycle';

export interface DependencyIssue {
  code: DependencyIssueCode;
  /** `error` refuses the plan; `normalized` records a decision the graph absorbed. */
  severity: 'error' | 'normalized';
  message: string;
  /** Involved task ids, sorted; a cycle lists its closed path. */
  task_ids: string[];
  edge_kinds: DependencyKind[];
}

export interface DependencyGraphReport {
  valid: boolean;
  /** Every task id in the plan, sorted. */
  task_ids: string[];
  /** Declared edges after deduplication and mandatory precedence, sorted. */
  edges: DependencyEdge[];
  issues: DependencyIssue[];
  errors: DependencyIssue[];
  cycles: string[][];
}

/** The minimal plan shape the validator reads; `MissionPlan` satisfies it. */
export interface DependencyGraphInput {
  teams: readonly {
    /** Optional: used only to name a duplicate's teams; never to build edges. */
    team_id?: unknown;
    tasks: readonly {
      task_id: string;
      depends_on?: unknown;
      optional_depends_on?: unknown;
      /** Not part of the contract: refused whenever present. */
      dependencies?: unknown;
    }[];
  }[];
}

interface RawEdge {
  from: string;
  to: string;
  kind: DependencyKind;
}

const KIND_ORDER: Record<DependencyKind, number> = { mandatory: 0, optional: 1 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Names a malformed value without ever throwing on it. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  return typeof value;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function issueKey(issue: DependencyIssue): string {
  return `${issue.code}|${issue.task_ids.join(',')}|${issue.edge_kinds.join(',')}|${issue.message}`;
}

function readDeclarations(task: DependencyGraphInput['teams'][number]['tasks'][number]): {
  edges: RawEdge[];
  issues: DependencyIssue[];
} {
  const edges: RawEdge[] = [];
  const issues: DependencyIssue[] = [];

  const readList = (field: 'depends_on' | 'optional_depends_on', kind: DependencyKind): void => {
    const value = task[field];
    if (value === undefined || value === null) return;
    if (!Array.isArray(value)) {
      issues.push({
        code: 'invalid_dependency',
        severity: 'error',
        message: `task ${task.task_id} declares ${field} as ${typeof value}; expected an array of task ids`,
        task_ids: [task.task_id],
        edge_kinds: [kind],
      });
      return;
    }
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        issues.push({
          code: 'invalid_dependency',
          severity: 'error',
          message: `task ${task.task_id} declares a ${kind} dependency that is not a task id`,
          task_ids: [task.task_id],
          edge_kinds: [kind],
        });
        continue;
      }
      edges.push({ from: task.task_id, to: entry, kind });
    }
  };

  readList('depends_on', 'mandatory');
  readList('optional_depends_on', 'optional');

  if (task.dependencies !== undefined && task.dependencies !== null) {
    issues.push({
      code: 'alternate_dependency_form',
      severity: 'error',
      message: `task ${task.task_id} declares dependencies as an alternate form; declare depends_on (mandatory) or optional_depends_on (optional)`,
      task_ids: [task.task_id],
      edge_kinds: [],
    });
  }

  return { edges, issues };
}

function normalizeEdges(raw: RawEdge[]): { edges: DependencyEdge[]; issues: DependencyIssue[] } {
  const issues: DependencyIssue[] = [];
  const byPair = new Map<string, RawEdge[]>();
  for (const edge of raw) {
    const key = `${edge.from}\u0000${edge.to}`;
    const bucket = byPair.get(key);
    if (bucket) bucket.push(edge);
    else byPair.set(key, [edge]);
  }

  const edges: DependencyEdge[] = [];
  for (const bucket of byPair.values()) {
    const first = bucket[0]!;
    const mandatory = bucket.filter((edge) => edge.kind === 'mandatory').length;
    const optional = bucket.filter((edge) => edge.kind === 'optional').length;

    if (mandatory > 0 && optional > 0) {
      issues.push({
        code: 'mandatory_precedence',
        severity: 'normalized',
        message: `task ${first.from} declares ${first.to} as both mandatory and optional; the mandatory edge wins`,
        task_ids: [first.from, first.to],
        edge_kinds: ['mandatory', 'optional'],
      });
    }

    for (const kind of DEPENDENCY_KINDS) {
      const count = bucket.filter((edge) => edge.kind === kind).length;
      if (count > 1) {
        issues.push({
          code: 'duplicate_edge',
          severity: 'normalized',
          message: `task ${first.from} declares the ${kind} dependency on ${first.to} ${count} times; kept once`,
          task_ids: [first.from, first.to],
          edge_kinds: [kind],
        });
      }
    }

    const kind: DependencyKind = mandatory > 0 ? 'mandatory' : 'optional';
    edges.push({ from: first.from, to: first.to, kind });
  }

  edges.sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return { edges, issues };
}

function edgeKind(edges: DependencyEdge[], from: string, to: string): DependencyKind {
  return edges.find((edge) => edge.from === from && edge.to === to)?.kind ?? 'mandatory';
}

/**
 * Every cycle reachable in the union graph, as closed paths.
 *
 * Depth-first search with three colours over task ids in sorted order, so the
 * same graph always yields the same paths. O(V + E) time and space.
 */
function findCycles(taskIds: string[], edges: DependencyEdge[]): string[][] {
  const known = new Set(taskIds);
  const adjacency = new Map<string, string[]>();
  for (const id of taskIds) adjacency.set(id, []);
  for (const edge of edges) {
    if (edge.from === edge.to || !known.has(edge.to) || !known.has(edge.from)) continue;
    adjacency.get(edge.from)!.push(edge.to);
  }
  for (const targets of adjacency.values()) targets.sort(compareStrings);

  const colour = new Map<string, 0 | 1 | 2>();
  for (const id of taskIds) colour.set(id, 0);
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seen = new Set<string>();

  const visit = (id: string): void => {
    colour.set(id, 1);
    stack.push(id);
    for (const next of adjacency.get(id)!) {
      const state = colour.get(next)!;
      if (state === 0) {
        visit(next);
      } else if (state === 1) {
        const start = stack.indexOf(next);
        const cycle = [...stack.slice(start), next];
        const key = cycle.join('\u0000');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      }
    }
    stack.pop();
    colour.set(id, 2);
  };

  for (const id of taskIds) if (colour.get(id) === 0) visit(id);
  return cycles;
}

/**
 * Validates a plan's dependency graph. Never throws: the caller decides
 * whether an invalid graph is fatal (`assertDependencyGraph`) or reported.
 */
export function validateDependencyGraph(plan: DependencyGraphInput): DependencyGraphReport {
  const issues: DependencyIssue[] = [];
  const rawTeams = isRecord(plan) ? plan.teams : undefined;

  if (!Array.isArray(rawTeams)) {
    issues.push({
      code: 'invalid_plan',
      severity: 'error',
      message: `plan.teams must be an array of teams; received ${describeValue(rawTeams)}`,
      task_ids: [],
      edge_kinds: [],
    });
    return buildReport([], [], issues);
  }

  const placements = new Map<string, { teams: string[]; count: number; task: DependencyGraphInput['teams'][number]['tasks'][number] }>();

  for (let index = 0; index < rawTeams.length; index += 1) {
    const rawTeam = rawTeams[index];
    if (!isRecord(rawTeam)) {
      issues.push({
        code: 'invalid_plan',
        severity: 'error',
        message: `plan team at position ${index + 1} must be an object; received ${describeValue(rawTeam)}`,
        task_ids: [],
        edge_kinds: [],
      });
      continue;
    }
    const teamId = rawTeam.team_id;
    const label = typeof teamId === 'string' && teamId.trim().length > 0 ? teamId : `team #${index + 1}`;
    const rawTasks = rawTeam.tasks;
    if (!Array.isArray(rawTasks)) {
      issues.push({
        code: 'invalid_plan',
        severity: 'error',
        message: `team ${label} must declare tasks as an array; received ${describeValue(rawTasks)}`,
        task_ids: [],
        edge_kinds: [],
      });
      continue;
    }
    for (const rawTask of rawTasks) {
      if (!isRecord(rawTask)) {
        issues.push({
          code: 'invalid_task',
          severity: 'error',
          message: `team ${label} contains a task that is not an object; received ${describeValue(rawTask)}`,
          task_ids: [],
          edge_kinds: [],
        });
        continue;
      }
      const taskId = rawTask.task_id;
      if (typeof taskId !== 'string' || taskId.trim().length === 0) {
        issues.push({
          code: 'invalid_task',
          severity: 'error',
          message: `team ${label} contains a task without a task id`,
          task_ids: [],
          edge_kinds: [],
        });
        continue;
      }
      const task = rawTask as DependencyGraphInput['teams'][number]['tasks'][number];
      const placement = placements.get(taskId);
      if (placement) {
        placement.count += 1;
        if (!placement.teams.includes(label)) placement.teams.push(label);
      } else {
        placements.set(taskId, { teams: [label], count: 1, task });
      }
    }
  }

  const taskIds = [...placements.keys()].sort(compareStrings);
  const duplicated = new Set<string>();
  for (const taskId of taskIds) {
    const placement = placements.get(taskId)!;
    if (placement.count < 2) continue;
    duplicated.add(taskId);
    issues.push({
      code: 'duplicate_task',
      severity: 'error',
      message: `task ${taskId} is planned ${placement.count} times (${[...placement.teams].sort(compareStrings).join(', ')})`,
      task_ids: [taskId],
      edge_kinds: [],
    });
  }

  // Duplicate identity leaves no unambiguous owner, so no copy declares edges.
  const raw: RawEdge[] = [];
  for (const taskId of taskIds) {
    if (duplicated.has(taskId)) continue;
    const declared = readDeclarations(placements.get(taskId)!.task);
    raw.push(...declared.edges);
    issues.push(...declared.issues);
  }

  return buildReport(taskIds, raw, issues);
}

function buildReport(taskIds: string[], raw: RawEdge[], issues: DependencyIssue[]): DependencyGraphReport {
  const known = new Set(taskIds);
  const normalized = normalizeEdges(raw);
  issues.push(...normalized.issues);

  for (const edge of normalized.edges) {
    if (edge.to === edge.from) {
      issues.push({
        code: 'self_dependency',
        severity: 'error',
        message: `task ${edge.from} cannot depend on itself (${edge.kind})`,
        task_ids: [edge.from],
        edge_kinds: [edge.kind],
      });
    } else if (!known.has(edge.to)) {
      issues.push({
        code: 'unknown_task',
        severity: 'error',
        message: `task ${edge.from} depends on unknown task ${edge.to} (${edge.kind})`,
        task_ids: [edge.from, edge.to].sort(compareStrings),
        edge_kinds: [edge.kind],
      });
    }
  }

  const cycles = findCycles(taskIds, normalized.edges);
  for (const cycle of cycles) {
    const kinds = cycle.slice(1).map((id, index) => edgeKind(normalized.edges, cycle[index]!, id));
    issues.push({
      code: 'dependency_cycle',
      severity: 'error',
      message: `dependency cycle: ${cycle.join(' -> ')} (${kinds.join(' -> ')})`,
      task_ids: cycle,
      edge_kinds: kinds,
    });
  }

  issues.sort((a, b) => {
    const byCode = compareStrings(a.code, b.code);
    if (byCode !== 0) return byCode;
    const byTasks = compareStrings(a.task_ids.join('\u0000'), b.task_ids.join('\u0000'));
    if (byTasks !== 0) return byTasks;
    return compareStrings(issueKey(a), issueKey(b));
  });

  const errors = issues.filter((issue) => issue.severity === 'error');
  return {
    valid: errors.length === 0,
    task_ids: taskIds,
    edges: normalized.edges,
    issues,
    errors,
    cycles,
  };
}

/**
 * Validates a plan's dependency graph and throws on refusal. The thrown
 * `HierarchyError` keeps `invalid_contract` for structural defects (unknown
 * task, self edge, duplicate task identity, malformed plan or declaration,
 * refused alternate form) and uses the existing `cycle` code for cycles;
 * `details.issues` carries the full deterministic report.
 */
export function assertDependencyGraph(plan: DependencyGraphInput): DependencyGraphReport {
  const report = validateDependencyGraph(plan);
  if (report.valid) return report;
  const message = report.errors.map((issue) => issue.message).join('; ');
  const code = report.cycles.length > 0 ? 'cycle' : 'invalid_contract';
  throw new HierarchyError(code, message, { issues: report.issues, cycles: report.cycles });
}
