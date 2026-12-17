/**
 * The Agent Lite run as the same activity stream the Pro conversation shows:
 * the engine's workflow steps are the sections, and each section carries the
 * real tool calls and turns its own task produced, not a summarised log.
 *
 * Two rules keep the stream honest and readable:
 * - a planned stage gets a row only once the run reaches it, so the flow is
 *   revealed step by step instead of the whole plan appearing at once;
 * - run-level narration (team start, planning, review) is the first section of
 *   the same stream, not a text block above it.
 */
import type { HistoryEvent, StepStatus, Workflow, WorkflowStepData } from "../data/mock";
import {
  TOOL_ICONS,
  TOOL_LABELS,
  type ActivityStreamModel,
  type StreamIcon,
  type StreamLine,
  type StreamStatus,
  type StreamStep,
} from "./activityStream";

const MAX_LINES = 24;

/** The section that holds the run's own events, before any task exists. */
const RUN_SECTION = "شروع تیم";

const STATUS: Record<StepStatus, StreamStatus> = {
  completed: "done",
  running: "running",
  pending: "pending",
  failed: "failed",
  skipped: "skipped",
  blocked: "blocked",
};

/** Workflow steps carry lucide names; the stream speaks its own icon set. */
const ICON_BY_NAME: Record<string, StreamIcon> = {
  User: "analysis",
  UserRound: "analysis",
  Users: "analysis",
  Search: "search",
  FileText: "file",
  File: "file",
  PenLine: "pen",
  Pen: "pen",
  CircleCheck: "review",
  Check: "review",
  Sparkles: "plan",
  ListChecks: "plan",
  SquareTerminal: "terminal",
  Globe: "globe",
};

const iconOf = (step: WorkflowStepData): StreamIcon => ICON_BY_NAME[step.icon] ?? "plan";

const text = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const clamp = (line: string, max = 150): string => (line.length <= max ? line : `${line.slice(0, max - 1)}…`);

const fa = (value: number): string => value.toLocaleString("fa-IR");

const taskIdOf = (event: HistoryEvent): string | null => {
  const fromData = text(event.data?.task_id);
  return fromData || event.task_id || null;
};

/** Plan order, so stage N of the workflow owns task N of the plan. */
function planOrder(events: HistoryEvent[]): string[] {
  const order: string[] = [];
  for (const event of events) {
    if (event.type !== "planning_completed" || !Array.isArray(event.data.tasks)) continue;
    for (const task of event.data.tasks as { task_id?: unknown }[]) {
      const id = text(task.task_id);
      if (id && !order.includes(id)) order.push(id);
    }
  }
  return order;
}

function lineOf(event: HistoryEvent): StreamLine | null {
  const id = `ev:${event.seq}`;
  const data = event.data ?? {};
  if (event.type === "run_started") {
    return { id, text: "شروع اجرای تیم", tone: "muted", icon: "mesh" };
  }
  if (event.type === "planning_started") {
    return { id, text: "تحلیل درخواست و برنامه‌ریزی", tone: "muted", icon: "plan" };
  }
  if (event.type === "planning_completed") {
    const tasks = Array.isArray(data.tasks) ? data.tasks.length : 0;
    const mode = text(data.mode);
    const note = tasks > 0 ? `${fa(tasks)} وظیفه` : "برنامه آماده شد";
    return { id, text: clamp(mode ? `برنامه اجرا آماده شد (${mode}) · ${note}` : `برنامه اجرا آماده شد · ${note}`), tone: "muted", icon: "plan" };
  }
  if (event.type === "agent_turn") {
    const phase = text(data.phase) || "model_turn";
    const turn = typeof data.turn === "number" ? data.turn : null;
    const tools = Array.isArray(data.tools) ? (data.tools as unknown[]).filter((tool): tool is string => typeof tool === "string") : [];
    if (phase === "tool") {
      const labels = tools.slice(0, 2).map((tool) => TOOL_LABELS[tool] ?? tool);
      return {
        id,
        text: clamp(labels.length > 0 ? `اجرای ابزار: ${labels.join("، ")}` : "اجرای ابزار"),
        tone: "muted",
        icon: tools[0] ? TOOL_ICONS[tools[0]] ?? "terminal" : "terminal",
      };
    }
    if (phase === "final") return { id, text: "نوشتن پاسخ نهایی این تسک", tone: "muted", icon: "pen" };
    return {
      id,
      text: turn !== null ? `تحلیل و تصمیم‌گیری · نوبت ${fa(turn)}` : "تحلیل و تصمیم‌گیری",
      tone: "muted",
      icon: "analysis",
    };
  }
  if (event.type === "tool_call") {
    const tool = text(data.tool_id);
    const label = TOOL_LABELS[tool] ?? (tool || "فراخوانی ابزار");
    return { id, text: clamp(label), tone: "muted", icon: TOOL_ICONS[tool] ?? "terminal" };
  }
  if (event.type === "tool_result") {
    const status = text(data.status);
    const tool = text(data.tool_id);
    const failed = status !== "" && status !== "ok";
    const error = text(data.error);
    const label = failed ? `ناموفق: ${error || status}` : "ابزار با موفقیت اجرا شد";
    return { id, text: clamp(label), tone: failed ? "danger" : "muted", icon: TOOL_ICONS[tool] };
  }
  if (event.type === "agent_started") {
    const agent = text(data.agent_name) || text(data.agent_id) || text(event.agent_id);
    const attempt = Number(data.attempt ?? 1);
    const retry = attempt > 1 ? ` · تلاش ${fa(attempt)}` : "";
    return { id, text: clamp(agent ? `شروع کار ${agent}${retry}` : `شروع کار متخصص${retry}`), tone: "muted", icon: "analysis" };
  }
  if (event.type === "task_assigned") {
    const agent = text(data.agent_name) || text(data.agent_id);
    return { id, text: clamp(agent ? `واگذاری وظیفه به ${agent}` : "واگذاری وظیفه"), tone: "muted", icon: "analysis" };
  }
  if (event.type === "model_response") {
    const calls = Number(data.tool_calls ?? 0);
    return { id, text: calls > 0 ? `تصمیم مدل · ${fa(calls)} فراخوان ابزار` : "تصمیم مدل", tone: "muted", icon: "plan" };
  }
  if (event.type === "agent_completed") {
    return { id, text: clamp(text(data.summary) || "پایان کار متخصص"), tone: "muted", icon: "review" };
  }
  if (event.type === "review_started") {
    return { id, text: "بازبینی کیفیت شروع شد", tone: "muted", icon: "review" };
  }
  if (event.type === "review_completed") {
    const verdict = text(data.verdict);
    return { id, text: clamp(verdict ? `بازبینی: ${verdict}` : "بازبینی انجام شد"), tone: "muted", icon: "review" };
  }
  if (event.type === "correction_requested") {
    return { id, text: "درخواست اصلاح از متخصص", tone: "muted", icon: "review" };
  }
  if (event.type === "retry_started") {
    return { id, text: `تلاش مجدد · ${fa(Number(data.attempt ?? 1))}`, tone: "muted", icon: "plan" };
  }
  if (event.type === "budget_exceeded") {
    return { id, text: "سقف بودجه اجرا پر شد", tone: "danger" };
  }
  if (event.type === "run_failed") {
    return { id, text: clamp(`اجرا ناموفق بود${text(data.error) ? `: ${text(data.error)}` : ""}`), tone: "danger" };
  }
  if (event.type === "task_failed" || event.type === "task_blocked" || event.type === "task_cancelled") {
    return { id, text: clamp(text(data.error) || "اجرا ناموفق"), tone: "danger" };
  }
  return null;
}

export function buildWorkflowStream(
  workflow: Workflow | undefined,
  events: HistoryEvent[],
  running: boolean,
): ActivityStreamModel {
  const steps: StreamStep[] = [];
  const taskCount = workflow ? workflow.steps.length : 0;
  const doneCount = workflow ? workflow.steps.filter((step) => step.status === "completed").length : 0;

  if (workflow) {
    const ordered = [...events].sort((a, b) => a.seq - b.seq);
    const order = planOrder(ordered);
    const byTask = new Map<string, StreamLine[]>();
    const runLines: StreamLine[] = [];
    for (const event of ordered) {
      const line = lineOf(event);
      if (!line) continue;
      const taskId = taskIdOf(event);
      if (!taskId) {
        runLines.push(line);
        continue;
      }
      const list = byTask.get(taskId) ?? [];
      list.push(line);
      byTask.set(taskId, list);
    }

    // The run's own narration opens the stream; it is one section, so the
    // start of the team reads inside the flow rather than above it.
    const runFailed = ordered.some((event) => event.type === "run_failed");
    const planned = ordered.some((event) => event.type === "planning_completed");
    if (runLines.length > 0 || running) {
      steps.push({
        key: "run:start",
        title: RUN_SECTION,
        subtitle: null,
        icon: "mesh",
        status: runFailed ? "failed" : running && !planned ? "running" : "done",
        at: null,
        durationMs: null,
        taskId: null,
        lines: runLines.slice(-MAX_LINES),
        artifacts: [],
      });
    }

    workflow.steps.forEach((step, index) => {
      // A stage that has not been reached has no row yet: the plan unfolds one
      // section at a time, as the work actually gets there.
      if (step.status === "pending") return;
      const taskId = order[index] ?? null;
      const own = (taskId ? byTask.get(taskId) : undefined) ?? [];
      const note = text(step.detail) || text(step.output);
      const lines: StreamLine[] = note ? [{ id: `note:${step.id}`, text: clamp(note), tone: "muted" }] : [];
      lines.push(...own.slice(-MAX_LINES));
      steps.push({
        key: `wf:${step.id}`,
        title: step.title,
        subtitle: null,
        icon: iconOf(step),
        status: STATUS[step.status],
        at: null,
        durationMs: null,
        taskId,
        lines,
        artifacts: [],
      });
    });
  }

  return {
    title: workflow?.title ?? "ایجنت سبک",
    subtitle: taskCount > 0 ? `${fa(taskCount)} تسک · ${fa(doneCount)} تکمیل` : null,
    steps,
    delivery: null,
    artifacts: [],
    doneCount,
    taskCount,
    running: running || steps.some((step) => step.status === "running"),
  };
}
