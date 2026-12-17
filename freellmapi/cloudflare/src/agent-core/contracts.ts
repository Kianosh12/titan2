/**
 * Task & execution contracts (Phase 2, Stage A) — the structured plan format
 * the Task Planner produces, the Team Orchestrator executes and the Reviewer
 * validates. Plain data: inspectable, validatable, portable.
 */
import { MISSION_TOOL_CALL_BUDGET } from '../tools/protocol';

export const AGENT_IDS = [
  'project_manager',
  'research_engineer',
  'software_engineer',
  'backend_engineer',
  'frontend_engineer',
  'database_engineer',
  'qa_engineer',
  'security_reviewer',
  'data_analyst',
  'documentation_engineer',
  'connector_engineer',
] as const;

export type AgentId = (typeof AGENT_IDS)[number];

export type TaskStatus = 'planned' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled' | 'blocked';

/**
 * Honest execution evidence level of one task result. The Reviewer must
 * distinguish these instead of treating every "completed" task alike:
 * - executed: real tool executions happened (e.g. a successful write_file) but
 *   no read-back confirmed the artifact on disk
 * - executed_and_verified: real tool executions happened AND a read_file
 *   read-back confirmed the written artifact
 * - static_inspection_only: model reasoning alone; nothing was executed
 * - not_executed_missing_tools: the task never ran — a required tool does not
 *   exist in the Tool Registry or needs ungranted approval
 * - execution_failed: the task ran and its execution failed
 */
export type ExecutionEvidence =
  | 'executed'
  | 'executed_and_verified'
  | 'static_inspection_only'
  | 'not_executed_missing_tools'
  | 'not_executed_approval_required'
  | 'not_executed_connection_required'
  | 'execution_failed';

/**
 * Run-level outcome. `blocked` means at least one task never started because a
 * required tool is missing from the Tool Registry (or needs ungranted
 * approval): a structured capability gap reported with HTTP 200, not a server
 * error, and never downgraded to `completed` or `failed`.
 */
export type RunStatus = 'completed' | 'failed' | 'budget_exceeded' | 'cancelled' | 'blocked';

/**
 * Stable requirement identity (`REQ-<slug>`) and criterion identity
 * (`REQ-<slug>.AC-<n>`). Both survive replanning, so a plan revision can be
 * compared with the previous one by identity instead of by task text.
 */
export type RequirementId = `REQ-${string}`;
export type CriterionId = `${RequirementId}.AC-${number}`;

const REQUIREMENT_ID_RE = /^REQ-[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CRITERION_ID_RE = /^REQ-[A-Za-z0-9][A-Za-z0-9_-]*\.AC-\d+$/;

export function isRequirementId(value: unknown): value is RequirementId {
  return typeof value === 'string' && REQUIREMENT_ID_RE.test(value);
}

export function isCriterionId(value: unknown): value is CriterionId {
  return typeof value === 'string' && CRITERION_ID_RE.test(value);
}

/**
 * Per-task execution limits. Every field is optional and absent fields fall
 * back to the run budget; a policy can narrow a limit, never widen a hard one.
 *
 * `timeout_ms` is legacy: planners used to guess how long a task would take and
 * the engine enforced that guess. Execution time is a function of the real work
 * and cannot be estimated up front, so the field is accepted for old plans and
 * reported as metadata only — it never caps, aborts or fails a task. Quota
 * limits (tool calls, model calls, tokens) still bind.
 */
export interface ExecutionPolicy {
  /** Informational estimate from legacy plans; never enforced. */
  timeout_ms?: number;
  max_retries?: number;
  cost_budget_tokens?: number;
  requires_approval?: boolean;
}

/** Evidence attached to one acceptance criterion after a real execution. */
export interface CriterionEvidence {
  criterion_id: CriterionId;
  task_id: string;
  /** What backs the criterion: a real tool run, an artifact, or a review statement. */
  kind: 'tool_execution' | 'artifact' | 'review';
  tool_id?: string;
  tool_call_id?: string;
  artifact_path?: string;
  /** The concrete observation (exit code, output excerpt, checksum) — never a promise. */
  detail: string;
  created_at: string;
}

/** One decomposed unit of work with an explicit objective and expected output. */
export interface PlannedTask {
  task_id: string;
  agent_id: AgentId;
  objective: string;
  expected_output: string;
  /** task_ids this task waits for before it may start. */
  depends_on: string[];
  /** How completion will be judged (Reviewer input). */
  acceptance_criteria: string[];
  /**
   * Runtime tool ids this task genuinely needs to produce real, executed
   * evidence. Checked against the Tool Registry before the task starts; a
   * missing or unapproved tool blocks the task instead of entering retry
   * cycles that can only end in simulation.
   */
  required_tools?: string[];
  /**
   * Requirements (Phase B) this task satisfies. Optional: legacy plans carry
   * none, and the planner may leave them out until a specification exists.
   */
  requirement_ids?: RequirementId[];
  /** Criteria this task is expected to produce evidence for. */
  acceptance_criterion_refs?: CriterionId[];
  /** Registered Resource Manager ids this task may use. */
  resource_ids?: string[];
  /** Per-task limits bounded by the run budget. */
  policy?: ExecutionPolicy;
  /** Stage 3: graph identity of this task; stamped when adaptive execution runs. */
  graph_version?: number;
  task_version?: number;
}

/** How the planner decided to satisfy the request. */
export type ExecutionMode =
  | 'direct_response'
  | 'single_tool'
  | 'single_agent'
  | 'team_workflow';

export interface ExecutionPlan {
  objective: string;
  mode: ExecutionMode;
  /** Direct-answer or clarifying response when mode is direct_response. */
  direct_response: string | null;
  tasks: PlannedTask[];
  synthesis_agent: AgentId;
}

export interface TaskResult {
  task_id: string;
  agent_id: AgentId;
  content: string | null;
  status: TaskStatus;
  error: string | null;
  attempts: number;
  duration_ms: number;
  /**
   * Phase 8: wall-clock window of this task's execution, stamped by the
   * scheduler from the real clock when the task was launched and when its
   * promise settled. Overlapping windows are the only proof of parallel
   * execution — a task list alone proves nothing.
   */
  started_at?: string;
  completed_at?: string;
  /** What kind of evidence backs this result (Reviewer input). */
  execution_status?: ExecutionEvidence;
  /** Phase D: what this task's execution policy actually enforced. */
  policy?: TaskPolicyReport;
  /**
   * Phase 5: connector requests this task raised and is waiting on. Set only
   * when the task blocked with `not_executed_connection_required`; the run
   * carries them to the chat card and the same run resumes after the user
   * connects.
   */
  connection_requests?: ConnectionRequestRef[];
  /**
   * Registry tool ids this task was parked on because the run holds no
   * sensitive-tool grant for them. Set (with `not_executed_approval_required`)
   * by both park paths — the preflight and an ungranted native call — so the
   * run reports them structurally instead of parsing an error string.
   */
  approval_tools?: string[];
  /**
   * Stage 3 attribution: the model the run asked for and the one the turn
   * really used. `resolved_model` is set only from a real provider response.
   */
  requested_model?: string | null;
  resolved_model?: string | null;
  /** Stage 3: the graph and task version this result belongs to. */
  graph_version?: number;
  task_version?: number;
  /**
   * The task stopped because a mission budget limit was reached, not because
   * the work failed. The run keeps its completed tasks and parks resumable.
   */
  budget_exhausted?: boolean;
}

export interface ConnectionRequestRef {
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  reason: string;
  permissions: string[];
  /**
   * Shared connection protocol (Phase 6). The values are the connect request
   * view's own fields, copied through unchanged so the SSE payload and the run
   * result describe a request exactly as the store recorded it.
   */
  request_id?: string;
  service?: string;
  provider?: string;
  required_capabilities?: string[];
  status?: 'pending' | 'connected' | 'denied' | 'expired';
  authorization?: {
    method: string;
    authorization_url: string | null;
    fields: string[];
  } | null;
  mission_id?: string | null;
  run_id?: string | null;
  created_at?: string;
}

/**
 * What a task's `ExecutionPolicy` actually did while the task ran. Fields the
 * runtime could not enforce are reported honestly rather than implied:
 * `cost_measured: false` means no provider token usage was reported, so the
 * token limit could not bind.
 */
export interface TaskPolicyReport {
  /** Estimate declared by the plan (or null). Metadata only — never enforced. */
  timeout_ms: number | null;
  /** Attempts the policy allowed (1 + effective retries + reassignment). */
  max_attempts: number;
  cost_budget_tokens: number | null;
  cost_measured: boolean;
  /** Task policy demanded approval; it only ever narrows access. */
  requires_approval: boolean;
  /**
   * The task's time limit expired and the in-flight attempt was aborted. True
   * whether or not the engine honoured the abort: engines without real
   * cancellation (bridge module ops, FreePi CLI turns) keep running remote-side
   * while their late result is discarded.
   */
  timed_out: boolean;
}

export type ReviewVerdict = 'approved' | 'needs_correction' | 'incomplete' | 'failed' | 'requires_user_input';

export interface ReviewOutcome {
  verdict: ReviewVerdict;
  reasons: string[];
  corrections: { task_id: string; feedback: string }[];
  /**
   * Evidence integrity: whether a reviewer turn was actually dispatched to the
   * model channel, and whether a parseable review verdict came back from THIS
   * mission's review call. An `incomplete` verdict with `reviewer_invoked`
   * false is a channel failure, not a judgement; neither is ever upgraded to
   * an approval by a later or another mission's response.
   */
  reviewer_invoked?: boolean;
  review_received?: boolean;
}

/**
 * Per-run execution limits. Quotas (model calls, tool calls, tokens, retries,
 * corrections) are hard; elapsed time is not a limit — a task's duration is a
 * function of the real work and is never estimated or enforced.
 */
export interface RunBudget {
  max_model_calls: number;
  /**
   * Tool-call pool for the whole mission run: retries, reassignment and resume
   * all spend from this one count (separate from `max_model_calls`).
   */
  max_tool_calls: number;
  max_total_tokens: number;
  /**
   * @deprecated Ignored by the engine. Kept so existing request bodies and
   * stored budgets still parse: a duration estimate is never a stop condition.
   */
  max_duration_ms?: number;
  max_concurrency: number;
  max_retries_per_task: number;
  max_correction_cycles: number;
  /**
   * Agent Pro: a separate ceiling for turns that never reached a model (a dead
   * bridge, a dropped socket, a turn that timed out with no reply). Absent
   * means there is no such gate and transport failures spend the model-call
   * pool as before, which is the shared team-channel behaviour.
   */
  max_transport_failures?: number;
}

export const DEFAULT_BUDGET: RunBudget = {
  max_model_calls: 24,
  max_tool_calls: MISSION_TOOL_CALL_BUDGET,
  max_total_tokens: 60000,
  max_concurrency: 3,
  max_retries_per_task: 1,
  max_correction_cycles: 1,
};

/** Structure agents exchange through the shared context (agent communication). */
export interface SpecialistFinding {
  task_id: string;
  agent_id: AgentId;
  summary: string;
  /** Verified facts carry evidence; assumptions must be labelled. */
  kind: 'verified' | 'assumption' | 'claim';
  evidence: string | null;
}

// `timeout_ms` stays accepted (positive number) so plans written before the
// deadline-free contract still parse; its value is metadata and is never
// enforced. There is deliberately no floor or ceiling: a duration estimate is
// not a control input any more.
const POLICY_NUMBER_FIELDS = ['timeout_ms', 'cost_budget_tokens'] as const;

/** Backoff between attempts; indexed by the attempt that just failed. */
export const RETRY_BACKOFF_MS = [2_000, 8_000] as const;

/** Delay before the next attempt: 2 s, then 8 s, then the last value. */
export function retryBackoffMs(failedAttempt: number): number {
  return RETRY_BACKOFF_MS[Math.min(RETRY_BACKOFF_MS.length - 1, Math.max(0, failedAttempt - 1))]!;
}

/** Returns a human-readable problem, or null when the policy is valid. */
export function validateExecutionPolicy(policy: unknown): string | null {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return 'has a policy that is not an object';
  const p = policy as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    const known = key === 'requires_approval' || key === 'max_retries' || (POLICY_NUMBER_FIELDS as readonly string[]).includes(key);
    if (!known) return `has an unknown policy field '${key}'`;
  }
  for (const key of POLICY_NUMBER_FIELDS) {
    const value = p[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return `has policy.${key} that must be a positive number`;
    }
  }
  const retries = p.max_retries;
  if (retries !== undefined && (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0)) {
    return 'has policy.max_retries that must be a non-negative integer';
  }
  if (p.requires_approval !== undefined && typeof p.requires_approval !== 'boolean') {
    return 'has a non-boolean policy.requires_approval';
  }
  return null;
}

export function validatePlan(plan: unknown): { ok: true; plan: ExecutionPlan } | { ok: false; error: string } {
  const p = plan as Partial<ExecutionPlan> | null;
  if (!p || typeof p !== 'object') return { ok: false, error: 'Plan must be a JSON object' };
  if (typeof p.objective !== 'string' || !p.objective.trim()) return { ok: false, error: 'Plan objective missing' };
  const mode = p.mode;
  if (mode !== 'direct_response' && mode !== 'single_tool' && mode !== 'single_agent' && mode !== 'team_workflow') {
    return { ok: false, error: `Unknown plan mode '${String(mode)}'` };
  }
  if (mode === 'direct_response') {
    if (typeof p.direct_response !== 'string' || !p.direct_response.trim()) {
      return { ok: false, error: 'direct_response plans must carry a direct response' };
    }
    return { ok: true, plan: { ...(p as ExecutionPlan), tasks: [] } };
  }
  if (!Array.isArray(p.tasks) || p.tasks.length === 0) {
    return { ok: false, error: 'Execution plans need at least one task' };
  }
  const seen = new Set<string>();
  for (const t of p.tasks as Partial<PlannedTask>[]) {
    if (typeof t.task_id !== 'string' || !t.task_id) return { ok: false, error: 'Task without task_id' };
    if (seen.has(t.task_id)) return { ok: false, error: `Duplicate task_id '${t.task_id}'` };
    seen.add(t.task_id);
    if (!t.agent_id || !AGENT_IDS.includes(t.agent_id as AgentId)) {
      // Name the legal ids: a repair round that only hears "unknown specialist"
      // repeats the same invented id, and a team/domain name reads like one.
      return {
        ok: false,
        error: `Unknown specialist '${String(t.agent_id)}'; agent_id must be one of: ${AGENT_IDS.join(', ')}`,
      };
    }
    if (typeof t.objective !== 'string' || !t.objective.trim()) {
      return { ok: false, error: `Task '${t.task_id}' without objective` };
    }
    if (!Array.isArray(t.depends_on)) return { ok: false, error: `Task '${t.task_id}' without depends_on array` };
    const deps = t.depends_on as unknown[];
    if (deps.some((dep) => typeof dep !== 'string' || !dep.trim())) {
      return { ok: false, error: `Task '${t.task_id}' has an invalid depends_on entry` };
    }
    if (new Set(deps as string[]).size !== deps.length) {
      return { ok: false, error: `Task '${t.task_id}' lists the same dependency twice` };
    }
    for (const dep of deps as string[]) {
      if (dep === t.task_id) return { ok: false, error: `Task '${t.task_id}' depends on itself` };
      if (!seen.has(dep) && !((p.tasks as Partial<PlannedTask>[]).some((x) => x.task_id === dep))) {
        return { ok: false, error: `Task '${t.task_id}' depends on unknown task '${dep}'` };
      }
    }
    if (!Array.isArray(t.acceptance_criteria)) {
      return { ok: false, error: `Task '${t.task_id}' without acceptance_criteria array` };
    }
    if (t.required_tools !== undefined) {
      if (!Array.isArray(t.required_tools) || t.required_tools.some((x) => typeof x !== 'string' || !x.trim())) {
        return { ok: false, error: `Task '${t.task_id}' has an invalid required_tools array` };
      }
    }
    if (t.requirement_ids !== undefined) {
      if (!Array.isArray(t.requirement_ids) || t.requirement_ids.some((x) => !isRequirementId(x))) {
        return { ok: false, error: `Task '${t.task_id}' has an invalid requirement_ids array` };
      }
    }
    if (t.acceptance_criterion_refs !== undefined) {
      if (!Array.isArray(t.acceptance_criterion_refs) || t.acceptance_criterion_refs.some((x) => !isCriterionId(x))) {
        return { ok: false, error: `Task '${t.task_id}' has an invalid acceptance_criterion_refs array` };
      }
    }
    if (t.resource_ids !== undefined) {
      if (!Array.isArray(t.resource_ids) || t.resource_ids.some((x) => typeof x !== 'string' || !x.trim())) {
        return { ok: false, error: `Task '${t.task_id}' has an invalid resource_ids array` };
      }
    }
    if (t.policy !== undefined) {
      const policyError = validateExecutionPolicy(t.policy);
      if (policyError) return { ok: false, error: `Task '${t.task_id}' ${policyError}` };
    }
  }
  // A cycle is a plan that cannot be ordered for execution. It is rejected here,
  // at the same gate as every other structural defect, so it never reaches
  // `executeGraph` where the only outcome would be a late failure.
  const byId = new Map((p.tasks as PlannedTask[]).map((t) => [t.task_id, t]));
  const visiting: string[] = [];
  const done = new Set<string>();
  const findCycle = (id: string): string | null => {
    if (done.has(id)) return null;
    const at = visiting.indexOf(id);
    if (at !== -1) return [...visiting.slice(at), id].join(' -> ');
    visiting.push(id);
    for (const dep of byId.get(id)!.depends_on) {
      const cycle = findCycle(dep);
      if (cycle) return cycle;
    }
    visiting.pop();
    done.add(id);
    return null;
  };
  for (const id of byId.keys()) {
    const cycle = findCycle(id);
    if (cycle) return { ok: false, error: `Plan dependencies contain a cycle: ${cycle}` };
  }
  return { ok: true, plan: p as ExecutionPlan };
}

/** Throws on a cycle; returns tasks in dependency-safe order. */
export function topoOrder(tasks: PlannedTask[]): PlannedTask[] | never {
  const byId = new Map(tasks.map((t) => [t.task_id, t]));
  const state = new Map<string, 'visiting' | 'done'>();
  const out: PlannedTask[] = [];
  const visit = (t: PlannedTask, path: string[]): void => {
    const st = state.get(t.task_id);
    if (st === 'done') return;
    if (st === 'visiting') throw new Error(`Circular dependency: ${path.join(' -> ')} -> ${t.task_id}`);
    state.set(t.task_id, 'visiting');
    for (const dep of t.depends_on) {
      const d = byId.get(dep);
      if (d) visit(d, [...path, t.task_id]);
    }
    state.set(t.task_id, 'done');
    out.push(t);
  };
  for (const t of tasks) visit(t, []);
  return out;
}
