import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/**
 * Client for the Phase G1 Mission read routes (read-only projections of the
 * Phase F tables in `freellmapi/cloudflare/src/mission-read.ts`):
 *
 *   GET /v1/missions/:id           -> MissionSnapshot
 *   GET /v1/missions/:id/tasks     -> MissionTaskPage
 *   GET /v1/missions/:id/events    -> MissionEventPage
 *
 * Types mirror the stored rows and the documented schemas in
 * `freellmapi/cloudflare/openapi.yaml`; nothing here is inferred, estimated or
 * filled in locally. A value the backend did not store arrives as `null` or as
 * an empty list and stays that way.
 */

export interface MissionCriterion {
  id: string;
  text: string;
  verification: "test" | "manual" | "artifact" | string;
}

export interface MissionRequirement {
  id: string;
  statement: string;
  acceptance_criteria: MissionCriterion[];
  source_refs: string[];
  priority?: "must" | "should" | "could";
  goal_ref?: string;
  depends_on?: string[];
  constraints?: string[];
}

export interface MissionBrief {
  mission_id: string;
  version: number;
  goal: string;
  constraints: string[];
  non_goals: string[];
  success_signals: string[];
  created_at: string;
  expected_outcomes?: string[];
  assumptions?: string[];
  open_questions?: string[];
}

export interface MissionSpecification {
  mission_id: string;
  version: number;
  requirements: MissionRequirement[];
  created_at: string;
}

export interface MissionPlanPayload {
  plan: {
    objective: string;
    mode: string;
    direct_response: string | null;
    tasks: unknown[];
    synthesis_agent: string;
  };
  validation: Record<string, unknown> | null;
}

export interface MissionDocument<TPayload> {
  kind: "brief" | "specification" | "plan";
  version: number;
  reason: string | null;
  created_at: string;
  payload: TPayload;
}

export interface MissionAttempt {
  mission_id: string;
  plan_version: number;
  task_id: string;
  attempt_no: number;
  agent_id: string | null;
  status: string;
  failure_kind: string | null;
  error: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

export interface MissionTask {
  plan_version: number;
  task_id: string;
  agent_id: string | null;
  assigned_agent: string | null;
  status: string;
  attempts: number;
  tools_used: string[];
  content_chars: number;
  execution_status: string | null;
  error: string | null;
  result: unknown;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
  attempt_details: MissionAttempt[];
}

export interface MissionEvidence {
  id: number;
  plan_version: number;
  criterion_id: string;
  task_id: string;
  kind: "tool_execution" | "artifact" | "review" | string;
  tool_id: string | null;
  tool_call_id: string | null;
  artifact_path: string | null;
  detail: string;
  created_at: string;
}

export interface MissionStatusChange {
  from: string;
  to: string;
  reason: string;
  at: string;
}

export interface MissionRecoveryDecision {
  task_id: string;
  failure_kind: string;
  action: string;
  reason: string;
  attempts_used: number;
  retries_allowed: number;
  reassign_from: string | null;
  reassign_to: string | null;
}

export interface MissionRecoveryPlan {
  action: string;
  decisions: MissionRecoveryDecision[];
  reasons: string[];
}

export interface MissionTaskState {
  task_id: string;
  agent_id: string;
  status: string;
  attempts: number;
  assigned_agent: string | null;
  tools_used: string[];
  content_chars: number;
  execution_status: string | null;
  error: string | null;
}

/**
 * `mission_runtime_state.progress_json` as the read API returns it (openapi.yaml
 * `progress: { type: [array, "null"] }`): one entry per plan task, exactly as
 * stored — the backend defines no aggregate percent, so none is invented here.
 */
export type MissionProgress = MissionTaskState[];

export interface MissionVerification {
  ok: boolean;
  mission_id: string;
  plan_valid: boolean;
  required_task_ids: string[];
  optional_task_ids: string[];
  missing_required_tasks: string[];
  failed_tasks: { task_id: string; status: string; error: string | null }[];
  missing_deliverables: string[];
  uncovered_requirements: string[];
  uncovered_must_requirements: string[];
  criteria: {
    criterion_id: string;
    requirement_id: string;
    priority: "must" | "should" | "could";
    verified: boolean;
    task_id: string | null;
    reason: string;
  }[];
  unverified_criteria: unknown[];
  review_verdict: string | null;
  evidence: unknown[];
  reasons: string[];
}

export interface MissionRuntime {
  mission_id: string;
  run_id: string | null;
  lifecycle_status: string;
  legacy_status: string | null;
  objective: string | null;
  degraded: boolean;
  degraded_reason: string | null;
  pause_reason: string | null;
  failure_reason: string | null;
  recovery: MissionRecoveryPlan | null;
  verification: MissionVerification | null;
  progress: MissionProgress | null;
  history: MissionStatusChange[];
  revision: number;
  started_at: string | null;
  paused_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MissionSnapshot {
  object: "mission";
  mission_id: string;
  objective: string;
  status: string;
  revision: number;
  created_at: string;
  updated_at: string;
  current_versions: { brief: number; specification: number; plan: number };
  runtime: MissionRuntime | null;
  brief: MissionDocument<MissionBrief> | null;
  specification: MissionDocument<MissionSpecification> | null;
  plan: MissionDocument<MissionPlanPayload> | null;
  tasks: MissionTask[];
  evidence: MissionEvidence[];
  counts: { tasks: number; attempts: number; evidence: number; events: number };
  /** CLI conversation this mission's turns run in (null until a turn reports one). */
  cli_session_id: string | null;
  /** The enforced per-turn token budget, as the backend reports it. */
  turn_token_budget: number;
}

/** Stored row of `mission_event_log`; `id` is globally unique append order. */
export interface MissionEventRecord {
  id: number;
  event_id: string;
  run_id: string;
  seq: number;
  type: string;
  task_id: string | null;
  agent_id: string | null;
  plan_version: number;
  timestamp: string | null;
  created_at: string;
  data: Record<string, unknown> | null;
}

export interface MissionTaskPage {
  object: "list";
  mission_id: string;
  plan_version: number;
  data: MissionTask[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface MissionEventPage {
  object: "list";
  mission_id: string;
  data: MissionEventRecord[];
  has_more: boolean;
  next_cursor: string | null;
}

/** The backend's structured error body: `{ error: { message, type } }`. */
export class MissionApiError extends Error {
  readonly type: string;
  readonly status: number;

  constructor(message: string, type: string, status: number) {
    super(message);
    this.name = "MissionApiError";
    this.type = type;
    this.status = status;
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}${path}`, {
      method: "GET",
      headers: UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {},
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new MissionApiError("backend not reachable", "network_error", 0);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const error = (body as { error?: { message?: string; type?: string } } | null)?.error;
    throw new MissionApiError(error?.message ?? `HTTP ${res.status}`, error?.type ?? "unknown_error", res.status);
  }
  return body as T;
}

function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    qs.set(key, String(value));
  }
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

const missionPath = (missionId: string) => `/v1/missions/${encodeURIComponent(missionId)}`;

/** GET /v1/missions/:id — the whole stored workspace of one mission. */
export function fetchMissionSnapshot(missionId: string, signal?: AbortSignal): Promise<MissionSnapshot> {
  return getJson<MissionSnapshot>(missionPath(missionId), signal);
}

/** GET /v1/missions/:id/tasks — one plan version's tasks, keyset by task_id. */
export function fetchMissionTasks(
  missionId: string,
  options: { planVersion?: number; after?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<MissionTaskPage> {
  return getJson<MissionTaskPage>(
    withQuery(`${missionPath(missionId)}/tasks`, {
      plan_version: options.planVersion,
      after: options.after,
      limit: options.limit,
    }),
    signal,
  );
}

/** GET /v1/missions/:id/events — append-only log, keyset by row id. */
export function fetchMissionEvents(
  missionId: string,
  options: { after?: string | number; limit?: number; type?: string; taskId?: string } = {},
  signal?: AbortSignal,
): Promise<MissionEventPage> {
  return getJson<MissionEventPage>(
    withQuery(`${missionPath(missionId)}/events`, {
      after: options.after,
      limit: options.limit,
      type: options.type,
      task_id: options.taskId,
    }),
    signal,
  );
}
