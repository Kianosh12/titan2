import type {
  MissionDocument,
  MissionEventRecord,
  MissionEvidence,
  MissionProgress,
  MissionRecoveryPlan,
  MissionRuntime,
  MissionSnapshot,
  MissionStatusChange,
  MissionTask,
  MissionTaskPage,
  MissionVerification,
} from "../api/missions";

/**
 * Phase G2 — pure merge of the stored mission snapshot with the live event
 * stream. No React, no fetch, no timers: `useMissionWorkspace` is the only
 * caller and every rule below is testable on its own.
 *
 * Invariants:
 * - one event is counted once, keyed by its stable `event_id` (never by `seq`,
 *   which restarts at 1 on every run);
 * - a later state is never overwritten by an earlier one (per-task `updated_at`
 *   guard, order-independent status history, monotonic document versions);
 * - nothing is invented: a field the backend did not store stays `null`, and
 *   `approval_required` is a real run status that is preserved verbatim.
 */

/** A real `TeamRunResult`-adjacent outcome; never coerced into `blocked`. */
export const APPROVAL_REQUIRED = "approval_required";

export type MissionRunStatus =
  | "completed"
  | "failed"
  | "budget_exceeded"
  | "cancelled"
  | "blocked"
  | typeof APPROVAL_REQUIRED
  | (string & {});

/** One SSE payload from POST /v1/team/run (AgentEvent minus storage fields). */
export interface MissionStreamEvent {
  type: string;
  event_id?: string;
  run_id?: string;
  seq?: number;
  task_id?: string | null;
  agent_id?: string | null;
  timestamp?: string;
  at?: string;
  data?: Record<string, unknown> | null;
}

/** One entry of the merged timeline: a stored row or a live stream event. */
export interface MissionTimelineEvent {
  key: string;
  /** Row id when the event was read from D1; null for a live event. */
  id: number | null;
  event_id: string | null;
  run_id: string | null;
  seq: number | null;
  type: string;
  task_id: string | null;
  agent_id: string | null;
  timestamp: string | null;
  data: Record<string, unknown> | null;
}

export interface MissionTaskView {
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
  started_at: string | null;
  finished_at: string | null;
  updated_at: string | null;
  attempt_details: MissionTask["attempt_details"];
  /** Monotonic marker (row `updated_at` or event timestamp) for stale-patch rejection. */
  version: string;
}

export interface MissionWorkspace {
  mission_id: string | null;
  objective: string | null;
  /** Mission lifecycle status, derived from the status history by `at`. */
  status: string | null;
  run_status: MissionRunStatus | null;
  history: MissionStatusChange[];
  revision: number;
  created_at: string | null;
  updated_at: string | null;
  current_versions: { brief: number; specification: number; plan: number };
  runtime: MissionRuntime | null;
  brief: MissionDocument<unknown> | null;
  specification: MissionDocument<unknown> | null;
  plan: MissionDocument<unknown> | null;
  tasks: MissionTaskView[];
  evidence: MissionEvidence[];
  events: MissionTimelineEvent[];
  event_keys: string[];
  verification: MissionVerification | null;
  /** Enforced per-turn token budget, from the backend snapshot (Agent Pro). */
  turn_token_budget: number | null;
  /** CLI conversation this mission's turns run in, from the snapshot. */
  cli_session_id: string | null;
  /** Raw `verification_completed` payload when no stored verification exists. */
  verification_event: Record<string, unknown> | null;
  recovery: MissionRecoveryPlan | null;
  /** Raw `recovery_started` / `recovery_completed` payload when nothing is stored. */
  recovery_event: Record<string, unknown> | null;
  progress: MissionProgress | null;
  counts: { tasks: number; attempts: number; evidence: number; events: number } | null;
  /** The snapshot's own `updated_at`; null until a snapshot was applied. */
  hydrated_at: string | null;
}

export function emptyWorkspace(): MissionWorkspace {
  return {
    mission_id: null,
    objective: null,
    status: null,
    run_status: null,
    history: [],
    revision: 0,
    created_at: null,
    updated_at: null,
    current_versions: { brief: 0, specification: 0, plan: 0 },
    runtime: null,
    brief: null,
    specification: null,
    plan: null,
    tasks: [],
    evidence: [],
    events: [],
    event_keys: [],
    verification: null,
    verification_event: null,
    recovery: null,
    recovery_event: null,
    progress: null,
    counts: null,
    turn_token_budget: null,
    cli_session_id: null,
    hydrated_at: null,
  };
}

function eventKey(source: {
  event_id?: string | null;
  run_id?: string | null;
  seq?: number | null;
  type: string;
}): string {
  if (source.event_id) return `id:${source.event_id}`;
  if (source.run_id !== null && source.run_id !== undefined && source.seq !== null && source.seq !== undefined) {
    return `pos:${source.run_id}:${source.seq}:${source.type}`;
  }
  return `raw:${source.type}:${JSON.stringify((source as { data?: unknown }).data ?? null)}`;
}

/**
 * Timeline order is event time (ISO `timestamp`), then row id, then per-run
 * `seq` — so a live event that arrives first still sorts by when it happened,
 * and a later stored row slots into its real place.
 */
function compareTimeline(a: MissionTimelineEvent, b: MissionTimelineEvent): number {
  const at = a.timestamp ?? "";
  const bt = b.timestamp ?? "";
  if (at && bt && at !== bt) return at < bt ? -1 : 1;
  if (at && !bt) return -1;
  if (!at && bt) return 1;
  if (a.id !== null && b.id !== null && a.id !== b.id) return a.id - b.id;
  return (a.seq ?? 0) - (b.seq ?? 0);
}

function insertTimeline(events: MissionTimelineEvent[], next: MissionTimelineEvent): MissionTimelineEvent[] {
  const out = [...events, next];
  out.sort(compareTimeline);
  return out;
}

function latestStatus(history: MissionStatusChange[], fallback: string | null): string | null {
  if (history.length === 0) return fallback;
  let best = history[0]!;
  for (const change of history) {
    if ((change.at ?? "") >= (best.at ?? "")) best = change;
  }
  return best.to;
}

function mergeHistory(existing: MissionStatusChange[], incoming: MissionStatusChange[]): MissionStatusChange[] {
  const seen = new Set<string>();
  const out: MissionStatusChange[] = [];
  for (const change of [...existing, ...incoming]) {
    if (!change || typeof change.to !== "string") continue;
    const key = `${change.at ?? ""}|${change.from ?? ""}|${change.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: change.from, to: change.to, reason: change.reason ?? "", at: change.at ?? "" });
  }
  out.sort((a, b) => ((a.at ?? "") < (b.at ?? "") ? -1 : (a.at ?? "") > (b.at ?? "") ? 1 : 0));
  return out;
}

function taskVersion(task: Pick<MissionTaskView, "updated_at" | "version">): string {
  return task.version || task.updated_at || "";
}

function fromStoredTask(task: MissionTask): MissionTaskView {
  return {
    plan_version: task.plan_version,
    task_id: task.task_id,
    agent_id: task.agent_id,
    assigned_agent: task.assigned_agent,
    status: task.status,
    attempts: task.attempts,
    tools_used: task.tools_used ?? [],
    content_chars: task.content_chars,
    execution_status: task.execution_status,
    error: task.error,
    started_at: task.started_at,
    finished_at: task.finished_at,
    updated_at: task.updated_at,
    attempt_details: task.attempt_details ?? [],
    version: task.updated_at,
  };
}

function mergeTasks(existing: MissionTaskView[], incoming: MissionTask[], planVersion: number): MissionTaskView[] {
  const samePlan = existing.every((task) => task.plan_version === planVersion);
  const base = samePlan ? existing : [];
  const byId = new Map(base.map((task) => [task.task_id, task]));
  for (const task of incoming) {
    const next = fromStoredTask(task);
    const prev = byId.get(task.task_id);
    if (!prev || taskVersion(next) >= taskVersion(prev)) byId.set(task.task_id, next);
  }
  return [...byId.values()].sort((a, b) => (a.task_id < b.task_id ? -1 : a.task_id > b.task_id ? 1 : 0));
}

/** Real run outcomes; lifecycle mappings such as 'running'/'planned' are not. */
const RUN_OUTCOME_STATUSES = new Set(["completed", "failed", "cancelled", "blocked", "budget_exceeded"]);

function runOutcome(status: string | null | undefined): string | null {
  return status && RUN_OUTCOME_STATUSES.has(status) ? status : null;
}

function newerDocument<T>(existing: MissionDocument<T> | null, incoming: MissionDocument<T> | null): MissionDocument<T> | null {
  if (!incoming) return existing;
  if (!existing) return incoming;
  return incoming.version >= existing.version ? incoming : existing;
}

/** Merge a stored snapshot (initial load, refresh, resume) into the workspace. */
export function mergeSnapshot(workspace: MissionWorkspace, snapshot: MissionSnapshot): MissionWorkspace {
  if (snapshot.mission_id !== workspace.mission_id) {
    // A different mission: nothing from the old one may bleed through, but the
    // incoming snapshot is still merged against an empty workspace.
    if (workspace.mission_id !== null) return mergeSnapshot(emptyWorkspace(), snapshot);
  }
  if (snapshot.revision < workspace.revision) return workspace;

  const history = mergeHistory(workspace.history, snapshot.runtime?.history ?? []);
  const planVersion = snapshot.current_versions?.plan ?? workspace.current_versions.plan;
  // Event-derived status wins when its history entry is newer than the snapshot
  // (concurrent snapshot + event: an older snapshot must not roll it back).
  const status = latestStatus(history, snapshot.status ?? workspace.status);

  return {
    ...workspace,
    mission_id: snapshot.mission_id,
    objective: snapshot.objective ?? workspace.objective,
    status,
    // An event-derived run outcome always wins; the runtime's legacy lifecycle
    // mapping only seeds a real outcome, never 'running' for a paused mission.
    run_status: workspace.run_status ?? runOutcome(snapshot.runtime?.legacy_status),
    history,
    revision: Math.max(workspace.revision, snapshot.revision),
    created_at: workspace.created_at ?? snapshot.created_at,
    updated_at: snapshot.updated_at,
    current_versions: {
      brief: Math.max(workspace.current_versions.brief, snapshot.current_versions?.brief ?? 0),
      specification: Math.max(workspace.current_versions.specification, snapshot.current_versions?.specification ?? 0),
      plan: planVersion,
    },
    runtime: snapshot.runtime ?? workspace.runtime,
    brief: newerDocument(workspace.brief as MissionDocument<unknown> | null, snapshot.brief as MissionDocument<unknown> | null),
    specification: newerDocument(
      workspace.specification as MissionDocument<unknown> | null,
      snapshot.specification as MissionDocument<unknown> | null,
    ),
    plan: newerDocument(workspace.plan as MissionDocument<unknown> | null, snapshot.plan as MissionDocument<unknown> | null),
    tasks: mergeTasks(workspace.tasks, snapshot.tasks ?? [], planVersion),
    evidence: snapshot.evidence ?? workspace.evidence,
    verification: snapshot.runtime?.verification ?? workspace.verification,
    recovery: snapshot.runtime?.recovery ?? workspace.recovery,
    progress: snapshot.runtime?.progress ?? workspace.progress,
    counts: snapshot.counts ?? workspace.counts,
    // Agent Pro: the enforced per-turn budget and the mission's CLI
    // conversation, both read from the backend snapshot (never hardcoded).
    turn_token_budget: snapshot.turn_token_budget ?? workspace.turn_token_budget,
    cli_session_id: snapshot.cli_session_id ?? workspace.cli_session_id,
    hydrated_at: workspace.hydrated_at ?? snapshot.updated_at,
  };
}

const EVENT_TASK_STATUS: Record<string, string> = {
  task_assigned: "ready",
  task_started: "running",
  retry_started: "running",
  task_completed: "completed",
  task_failed: "failed",
  task_blocked: "blocked",
  task_cancelled: "cancelled",
};

type AnyEvent = MissionStreamEvent | MissionEventRecord;

function patchTask(workspace: MissionWorkspace, event: AnyEvent, at: string): MissionWorkspace {
  const taskId = event.task_id ?? null;
  if (!taskId) return workspace;
  const index = workspace.tasks.findIndex((task) => task.task_id === taskId);
  const previous = index === -1 ? null : workspace.tasks[index]!;
  if (previous && taskVersion(previous) > at) return workspace; // an earlier event

  const data = event.data ?? {};
  const nextStatus = EVENT_TASK_STATUS[event.type];
  const assigned =
    typeof data.to === "string"
      ? data.to
      : typeof data.agent_id === "string"
        ? data.agent_id
        : (previous?.assigned_agent ?? null);

  const next: MissionTaskView = {
    plan_version: previous?.plan_version ?? workspace.current_versions.plan,
    task_id: taskId,
    agent_id: typeof data.agent_id === "string" ? data.agent_id : (previous?.agent_id ?? event.agent_id ?? null),
    assigned_agent: assigned,
    status: nextStatus ?? previous?.status ?? "unknown",
    attempts: typeof data.attempt === "number" ? data.attempt : (previous?.attempts ?? 0),
    tools_used: Array.isArray(data.tools_used)
      ? (data.tools_used as unknown[]).filter((t): t is string => typeof t === "string")
      : (previous?.tools_used ?? []),
    content_chars: previous?.content_chars ?? 0,
    execution_status: previous?.execution_status ?? null,
    error: typeof data.reason === "string" ? data.reason : (previous?.error ?? null),
    started_at: event.type === "task_started" ? (at || previous?.started_at || null) : (previous?.started_at ?? null),
    finished_at: nextStatus && ["completed", "failed", "blocked", "cancelled"].includes(nextStatus)
      ? (at || null)
      : (previous?.finished_at ?? null),
    updated_at: at || previous?.updated_at || null,
    attempt_details: previous?.attempt_details ?? [],
    version: at,
  };
  const tasks = [...workspace.tasks];
  if (index === -1) tasks.push(next);
  else tasks[index] = next;
  return { ...workspace, tasks };
}

/** Apply one event; a duplicate key returns the workspace unchanged. */
export function applyEvent(workspace: MissionWorkspace, event: MissionStreamEvent | MissionEventRecord): MissionWorkspace {
  const key = eventKey(event);
  if (workspace.event_keys.includes(key)) return workspace;

  const at = event.timestamp ?? ("created_at" in event ? event.created_at : event.at) ?? "";
  const isStored = "id" in event && typeof (event as MissionEventRecord).id === "number";
  const timeline: MissionTimelineEvent = {
    key,
    id: isStored ? (event as MissionEventRecord).id : null,
    event_id: event.event_id ?? null,
    run_id: event.run_id ?? null,
    seq: event.seq ?? null,
    type: event.type,
    task_id: event.task_id ?? null,
    agent_id: event.agent_id ?? null,
    timestamp: at || null,
    data: (event.data ?? null) as Record<string, unknown> | null,
  };

  let next: MissionWorkspace = {
    ...workspace,
    event_keys: [...workspace.event_keys, key],
    events: insertTimeline(workspace.events, timeline),
  };

  const data = (event.data ?? {}) as Record<string, unknown>;

  switch (event.type) {
    case "mission_status_changed": {
      if (typeof data.to === "string") {
        const change: MissionStatusChange = {
          from: typeof data.from === "string" ? data.from : (next.status ?? ""),
          to: data.to,
          reason: typeof data.reason === "string" ? data.reason : "",
          at,
        };
        const history = mergeHistory(next.history, [change]);
        next = { ...next, history, status: latestStatus(history, next.status) };
      }
      break;
    }
    case "mission_started": {
      if (typeof data.objective === "string" && next.objective === null) {
        next = { ...next, objective: data.objective };
      }
      break;
    }
    case "run_final": {
      // The run's own outcome ('approval_required', 'blocked', 'failed', …).
      // Never derive it from the runtime's legacy lifecycle mapping.
      const status = typeof data.status === "string" ? data.status.trim() : "";
      if (status) next = { ...next, run_status: status };
      break;
    }
    case "mission_completed":
      next = { ...next, run_status: "completed" };
      break;
    case "mission_failed":
      // `run_status` is carried as emitted; 'approval_required' stays as-is.
      next = { ...next, run_status: typeof data.run_status === "string" ? data.run_status : "failed" };
      break;
    case "mission_cancelled":
      next = { ...next, run_status: "cancelled" };
      break;
    case "verification_completed":
      next = { ...next, verification_event: data };
      break;
    case "recovery_started":
    case "recovery_completed":
      next = { ...next, recovery_event: data };
      break;
    case "task_assigned":
    case "task_started":
    case "task_progress":
    case "task_completed":
    case "task_failed":
    case "task_blocked":
    case "task_cancelled":
    case "retry_started":
    case "specialist_reassigned":
      next = patchTask(next, event, at);
      break;
    default:
      break;
  }
  return next;
}

/** Backfill from GET /events: the same apply path, so duplicates collapse. */
export function applyStoredEvents(workspace: MissionWorkspace, rows: MissionEventRecord[]): MissionWorkspace {
  return rows.reduce(applyEvent, workspace);
}

/** Replace the task list with a `/tasks` page (used for a plan version switch). */
export function applyTaskPage(workspace: MissionWorkspace, page: MissionTaskPage): MissionWorkspace {
  return {
    ...workspace,
    current_versions: { ...workspace.current_versions, plan: page.plan_version },
    tasks: [...page.data.map(fromStoredTask)].sort((a, b) => (a.task_id < b.task_id ? -1 : a.task_id > b.task_id ? 1 : 0)),
  };
}
