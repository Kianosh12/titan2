import type {
  MissionDocument,
  MissionPlanPayload,
  MissionRecoveryPlan,
  MissionStatusChange,
  MissionVerification,
} from "../../api/missions";
import type {
  MissionTaskView,
  MissionTimelineEvent,
  MissionWorkspace,
} from "../../hooks/mission-workspace";

/**
 * Phase G3 — pure projections of the real mission data for the workspace UI.
 *
 * Every value here comes from a stored row, the plan document or an event the
 * backend emitted. A duration needs both of its timestamps; a percentage needs
 * the backend's own `percent`. Nothing is estimated to fill a gap: the value
 * stays `null` and the UI renders nothing for it.
 */

export interface MissionPlanTask {
  task_id: string;
  agent_id: string;
  objective: string;
  expected_output: string;
  depends_on: string[];
  acceptance_criteria: string[];
  required_tools: string[];
  requirement_ids: string[];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Tasks of the stored plan document. The plan payload is the only place the
 * dependencies and acceptance criteria live (task rows carry neither), so this
 * reader rejects malformed entries instead of inventing the missing fields.
 */
export function parsePlanTasks(plan: MissionDocument<unknown> | null): MissionPlanTask[] {
  if (!plan || !plan.payload || typeof plan.payload !== "object") return [];
  const payload = plan.payload as Partial<MissionPlanPayload>;
  const raw = Array.isArray(payload.plan?.tasks) ? payload.plan.tasks : [];
  const out: MissionPlanTask[] = [];
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const task = entry as Record<string, unknown>;
    if (typeof task.task_id !== "string" || !task.task_id) continue;
    out.push({
      task_id: task.task_id,
      agent_id: text(task.agent_id),
      objective: text(task.objective),
      expected_output: text(task.expected_output),
      depends_on: strings(task.depends_on).filter((id) => id !== task.task_id),
      acceptance_criteria: strings(task.acceptance_criteria),
      required_tools: strings(task.required_tools),
      requirement_ids: strings(task.requirement_ids),
    });
  }
  return out;
}

export interface MissionSpecificationView {
  requirements: {
    id: string;
    statement: string;
    priority: string | null;
    criteria: { id: string; text: string; verification: string }[];
  }[];
}

export function parseSpecification(
  specification: MissionDocument<unknown> | null,
): MissionSpecificationView | null {
  if (!specification || !specification.payload || typeof specification.payload !== "object") return null;
  const payload = specification.payload as { requirements?: unknown };
  if (!Array.isArray(payload.requirements)) return null;
  const requirements: MissionSpecificationView["requirements"] = [];
  for (const entry of payload.requirements as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const req = entry as Record<string, unknown>;
    if (typeof req.id !== "string" || !req.id) continue;
    const criteria = Array.isArray(req.acceptance_criteria)
      ? (req.acceptance_criteria as unknown[]).flatMap((c) => {
          if (!c || typeof c !== "object") return [];
          const criterion = c as Record<string, unknown>;
          if (typeof criterion.id !== "string" || !criterion.id) return [];
          return [
            {
              id: criterion.id,
              text: text(criterion.text),
              verification: text(criterion.verification),
            },
          ];
        })
      : [];
    requirements.push({
      id: req.id,
      statement: text(req.statement),
      priority: typeof req.priority === "string" ? req.priority : null,
      criteria,
    });
  }
  return { requirements };
}

export interface BriefView {
  goal: string | null;
  constraints: string[];
  non_goals: string[];
  success_signals: string[];
  assumptions: string[];
  open_questions: string[];
}

export function parseBrief(brief: MissionDocument<unknown> | null): BriefView | null {
  if (!brief || !brief.payload || typeof brief.payload !== "object") return null;
  const payload = brief.payload as Record<string, unknown>;
  const goal = typeof payload.goal === "string" && payload.goal ? payload.goal : null;
  return {
    goal,
    constraints: strings(payload.constraints),
    non_goals: strings(payload.non_goals),
    success_signals: strings(payload.success_signals),
    assumptions: strings(payload.assumptions),
    open_questions: strings(payload.open_questions),
  };
}

export interface TaskNode extends MissionPlanTask {
  /** Stored execution row of this task (latest plan version), if any. */
  view: MissionTaskView | null;
  /** Longest dependency chain length; 0 for tasks that wait for nothing. */
  level: number;
}

/** Latest plan version present in the task rows (the one the UI shows). */
export function latestPlanVersion(tasks: MissionTaskView[]): number | null {
  let latest: number | null = null;
  for (const task of tasks) {
    if (latest === null || task.plan_version > latest) latest = task.plan_version;
  }
  return latest;
}

/**
 * Joins plan tasks (which carry `depends_on`) with their stored execution rows
 * (which carry status and timings). Edges only connect tasks that both exist;
 * a cycle cannot hang the layout because a node is placed once.
 */
export function buildTaskGraph(
  planTasks: MissionPlanTask[],
  tasks: MissionTaskView[],
): TaskNode[] {
  const version = latestPlanVersion(tasks);
  const rows = new Map<string, MissionTaskView>();
  for (const task of tasks) {
    if (version === null || task.plan_version !== version) continue;
    rows.set(task.task_id, task);
  }
  const known = new Set(planTasks.map((task) => task.task_id));
  const levels = new Map<string, number>();
  const compute = (task: MissionPlanTask, seen: Set<string>): number => {
    const cached = levels.get(task.task_id);
    if (cached !== undefined) return cached;
    if (seen.has(task.task_id)) return 0;
    seen.add(task.task_id);
    let level = 0;
    for (const dep of task.depends_on) {
      if (!known.has(dep)) continue;
      const parent = planTasks.find((candidate) => candidate.task_id === dep);
      if (!parent) continue;
      level = Math.max(level, compute(parent, seen) + 1);
    }
    levels.set(task.task_id, level);
    return level;
  };
  return planTasks.map((task) => ({
    ...task,
    view: rows.get(task.task_id) ?? null,
    level: compute(task, new Set<string>()),
  }));
}

export function taskDurationMs(task: MissionTaskView | null): number | null {
  if (!task?.started_at) return null;
  const start = Date.parse(task.started_at);
  const endIso = task.finished_at;
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

const TERMINAL_LIFECYCLE = new Set(["completed", "failed", "cancelled"]);

/**
 * The pause time recorded in the mission's own status history, for runtime rows
 * that never stored `paused_at`. Only the last entry counts: once the mission
 * moved on, an older pause no longer describes it.
 */
export function pauseObservedAt(history: MissionStatusChange[]): string | null {
  const last = history[history.length - 1];
  if (!last || last.to !== "paused" || !last.at) return null;
  return Number.isFinite(Date.parse(last.at)) ? last.at : null;
}

/**
 * Whole-mission elapsed time; `null` when the start, or the end of a mission
 * that already stopped, has no stored timestamp. A paused mission stops at its
 * pause time — the runtime's own `paused_at`, else the one its status history
 * recorded — and a finished one at its finish time, never at `now`, which would
 * keep the clock running on a mission that is not running.
 */
export function missionElapsedMs(workspace: MissionWorkspace, now: number): number | null {
  const startIso = workspace.runtime?.started_at ?? workspace.created_at;
  if (!startIso) return null;
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return null;

  const lifecycle = lifecycleStatus(workspace);
  const stopped = lifecycle === "paused" || (lifecycle !== null && TERMINAL_LIFECYCLE.has(lifecycle));
  // A stopped mission ends at its own stored timestamp; a missing one is
  // unknown, not an estimate.
  const endIso =
    lifecycle === "paused"
      ? workspace.runtime?.paused_at ?? pauseObservedAt(workspace.history)
      : workspace.runtime?.finished_at;
  const storedEnd = Date.parse(endIso ?? "");
  const end = stopped || Number.isFinite(storedEnd) ? storedEnd : now;

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, end - start);
}

export function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  const total = Math.floor(ms / 1000);
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** The lifecycle state, independent of task statuses. */
export function lifecycleStatus(workspace: MissionWorkspace): string | null {
  return workspace.runtime?.lifecycle_status ?? workspace.status;
}

/** The run outcome; `approval_required` is a value of its own. */
export function runStatus(workspace: MissionWorkspace): string | null {
  return workspace.run_status ?? workspace.runtime?.legacy_status ?? null;
}

/**
 * Derived only from the contract's per-task progress array (openapi.yaml:
 * `progress: { type: [array, "null"] }`); the backend defines no aggregate
 * percent, so any other shape stays null rather than becoming a guess.
 */
export function progressPercent(workspace: MissionWorkspace): number | null {
  const progress = workspace.progress ?? workspace.runtime?.progress ?? null;
  if (!Array.isArray(progress)) return null;
  if (progress.length === 0) return null;
  let done = 0;
  for (const task of progress) {
    if (task?.status === "completed") done += 1;
    else if (task?.status !== "cancelled") return null;
  }
  return Math.round((done / progress.length) * 100);
}

const LIFECYCLE_LABELS: Record<string, string> = {
  created: "ایجادشده",
  planning: "در حال برنامه‌ریزی",
  planned: "برنامه‌ریزی‌شده",
  running: "در حال اجرا",
  paused: "متوقف‌شده",
  recovering: "در حال بازیابی",
  verifying: "در حال بررسی",
  completed: "تکمیل‌شده",
  failed: "ناموفق",
  cancelled: "لغوشده",
};

const RUN_LABELS: Record<string, string> = {
  completed: "پایان موفق",
  failed: "ناموفق",
  budget_exceeded: "عبور از بودجه",
  cancelled: "لغوشده",
  blocked: "مسدود",
  approval_required: "نیازمند تأیید",
};

const TASK_LABELS: Record<string, string> = {
  pending: "در انتظار",
  ready: "آماده",
  running: "در حال اجرا",
  blocked: "مسدود",
  completed: "تکمیل‌شده",
  failed: "ناموفق",
  cancelled: "لغوشده",
};

const EVENT_LABELS: Record<string, string> = {
  mission_started: "شروع مأموریت",
  mission_status_changed: "تغییر وضعیت مأموریت",
  mission_completed: "پایان مأموریت",
  mission_failed: "شکست مأموریت",
  mission_cancelled: "لغو مأموریت",
  task_assigned: "واگذاری تسک",
  task_ready: "تسک آماده",
  task_started: "شروع تسک",
  task_progress: "پیشرفت تسک",
  task_completed: "پایان تسک",
  task_failed: "شکست تسک",
  task_blocked: "مسدودشدن تسک",
  task_timeout: "پایان مهلت تسک",
  task_cancelled: "لغو تسک",
  retry_started: "تلاش مجدد",
  specialist_reassigned: "جابه‌جایی متخصص",
  specialist_unfit: "عدم تناسب متخصص",
  recovery_started: "شروع بازیابی",
  recovery_completed: "پایان بازیابی",
  verification_started: "شروع بررسی",
  verification_completed: "پایان بررسی",
  budget_exceeded: "عبور از بودجه",
  approval_required: "نیاز به تأیید",
  run_started: "شروع اجرا",
  run_final: "نتیجهٔ نهایی اجرا",
};

export function lifecycleLabel(status: string | null): string {
  if (!status) return "نامشخص";
  return LIFECYCLE_LABELS[status] ?? status;
}

export function runLabel(status: string | null): string {
  if (!status) return "نامشخص";
  return RUN_LABELS[status] ?? status;
}

export function taskLabel(status: string | null): string {
  if (!status) return "نامشخص";
  return TASK_LABELS[status] ?? status;
}

export function eventLabel(type: string): string {
  return EVENT_LABELS[type] ?? type;
}

export type Tone = "ok" | "run" | "warn" | "err" | "info" | "idle";

export function statusTone(status: string | null): Tone {
  switch (status) {
    case "completed":
      return "ok";
    case "running":
    case "recovering":
    case "verifying":
    case "planning":
      return "run";
    case "paused":
    case "blocked":
    case "approval_required":
      return "warn";
    case "failed":
    case "budget_exceeded":
    case "cancelled":
      return "err";
    case "pending":
    case "ready":
      return "idle";
    default:
      return "info";
  }
}

/** Presentation clock in the app's locale; `null` when the time is unknown. */
export function clockOf(iso: string | null): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return new Date(at).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** Only the real values an event carries; never synthesised text. */
export function eventDetail(event: MissionTimelineEvent): string | null {
  const data = event.data ?? {};
  const parts: string[] = [];
  for (const key of ["reason", "error", "summary", "message", "detail", "verdict"] as const) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) parts.push(value.trim());
  }
  const toolId = data.tool_id;
  if (typeof toolId === "string" && toolId) parts.push(toolId);
  const status = data.status;
  if (typeof status === "string" && status && !parts.includes(status)) parts.push(status);
  if (!parts.length) return null;
  const joined = parts.join(" — ");
  return joined.length > 400 ? `${joined.slice(0, 397)}…` : joined;
}

export interface ActivityEntry {
  event: MissionTimelineEvent;
  time: string | null;
  label: string;
  detail: string | null;
}

export function activityTimeline(events: MissionTimelineEvent[]): ActivityEntry[] {
  return events.map((event) => ({
    event,
    time: clockOf(event.timestamp),
    label: eventLabel(event.type),
    detail: eventDetail(event),
  }));
}

export function activityForTask(events: MissionTimelineEvent[], taskId: string): ActivityEntry[] {
  return activityTimeline(events.filter((event) => event.task_id === taskId));
}

export function verificationReasons(verification: MissionVerification | null): string[] {
  if (!verification) return [];
  return Array.isArray(verification.reasons) ? verification.reasons.filter((r) => typeof r === "string") : [];
}

export function recoveryReasons(recovery: MissionRecoveryPlan | null): string[] {
  if (!recovery) return [];
  return Array.isArray(recovery.reasons) ? recovery.reasons.filter((r) => typeof r === "string") : [];
}

/** Tone of a timeline row, from the event's own type and reported status. */
export function eventTone(event: MissionTimelineEvent): Tone {
  const status = event.data && typeof event.data.status === "string" ? event.data.status : null;
  if (status) return statusTone(status);
  const type = event.type;
  if (/(_failed|_timeout|_cancelled|budget_exceeded)/.test(type)) return "err";
  if (/(_completed|mission_completed)/.test(type)) return "ok";
  if (/(_started|_progress|_assigned|running|recovering|verifying)/.test(type)) return "run";
  if (/(approval_required|_blocked|_paused)/.test(type)) return "warn";
  return "info";
}

/** Tasks that name a dependency in the plan, for the “waits for” chips. */
export function dependenciesOf(nodes: TaskNode[], taskId: string): string[] {
  const node = nodes.find((candidate) => candidate.task_id === taskId);
  return node ? node.depends_on : [];
}
