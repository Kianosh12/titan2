/**
 * One mission rendered as the live activity stream the conversation shows:
 * supervisor decisions, NeuroMesh coordination, specialist tasks, the tools
 * each task really ran, the review gate and the delivered artifacts.
 *
 * Source of truth is the persisted event log (`GET /v1/neuromesh/missions/:id/
 * events`, replayed over SSE with `after`) plus the mission result. A step's
 * identity is stable (`task:t1`, `tool:call_id`), so a replayed event updates
 * the step it already has instead of appending a duplicate.
 */
import type { NeuromeshEvent } from "../api/neuromesh";
import {
  artifactBody,
  formatDuration,
  parseTime,
  type DeliveryState,
  type MissionTimeline,
  type TimelineArtifact,
  type TimelineTask,
  type TimelineTaskStatus,
} from "./missionTimeline";

export type StreamStatus = "done" | "running" | "pending" | "failed" | "blocked" | "skipped";

export type StreamIcon = "analysis" | "plan" | "search" | "file" | "pen" | "terminal" | "review" | "delivery" | "mesh" | "globe";

export interface StreamLine {
  id: string;
  text: string;
  tone: "muted" | "current" | "danger";
  /** The tool a call line names, so the row can carry that tool's icon. */
  icon?: StreamIcon;
}

export interface StreamStep {
  /** Stable across replays: task id, event seq or a fixed mission step name. */
  key: string;
  title: string;
  subtitle: string | null;
  icon: StreamIcon;
  status: StreamStatus;
  at: number | null;
  durationMs: number | null;
  taskId: string | null;
  lines: StreamLine[];
  artifacts: TimelineArtifact[];
}

export interface ActivityStreamModel {
  title: string;
  subtitle: string | null;
  steps: StreamStep[];
  delivery: DeliveryState | null;
  artifacts: TimelineArtifact[];
  doneCount: number;
  taskCount: number;
  running: boolean;
}

/** A real file the mission folder holds, listed from the workspace endpoint. */
export interface StreamFileRef {
  path: string;
  name: string;
  size: number | null;
}

export const STREAM_STATUS_LABELS: Record<StreamStatus, string> = {
  done: "تکمیل شد",
  running: "در حال انجام",
  pending: "در انتظار",
  failed: "ناموفق",
  blocked: "نیاز به بررسی",
  skipped: "رد شد",
};

const TASK_STATUS: Record<TimelineTaskStatus, StreamStatus> = {
  pending: "pending",
  running: "running",
  completed: "done",
  failed: "failed",
  blocked: "blocked",
  skipped: "skipped",
};

const MAX_LINES_PER_STEP = 24;

export const TOOL_LABELS: Record<string, string> = {
  read_file: "خواندن فایل",
  write_file: "نوشتن فایل",
  edit_file: "ویرایش فایل",
  list_files: "مرور فایل‌ها",
  terminal_exec: "اجرای دستور",
  browser_navigate: "بازکردن صفحه",
  browser_eval: "بررسی صفحه",
  browser_screenshot: "گرفتن اسکرین‌شات",
  browser_snapshot: "مرور ساختار صفحه",
  browser_close: "بستن صفحه",
  tool_search: "جست‌وجوی ابزار",
  dev_server_start: "راه‌اندازی پیش‌نمایش",
  dev_server_status: "بررسی وضعیت پیش‌نمایش",
  dev_server_stop: "توقف پیش‌نمایش",
  dev_server_logs: "خواندن لاگ پیش‌نمایش",
  dev_server_list: "فهرست پیش‌نمایش‌ها",
  dev_server_diagnostics: "عیب‌یابی پیش‌نمایش",
  test_run: "اجرای تست",
  mkdir: "ساخت پوشه",
  move_file: "جابه‌جایی فایل",
  delete_file: "حذف فایل",
  stat_file: "بررسی فایل",
};

export const TOOL_ICONS: Record<string, StreamIcon> = {
  read_file: "file",
  list_files: "file",
  write_file: "pen",
  edit_file: "pen",
  terminal_exec: "terminal",
  browser_navigate: "globe",
  browser_eval: "globe",
  browser_screenshot: "globe",
  browser_snapshot: "globe",
  browser_close: "globe",
  tool_search: "search",
  dev_server_start: "terminal",
  dev_server_status: "terminal",
  dev_server_stop: "terminal",
  dev_server_logs: "terminal",
  dev_server_list: "terminal",
  dev_server_diagnostics: "terminal",
  test_run: "terminal",
  mkdir: "file",
  move_file: "file",
  delete_file: "file",
  stat_file: "file",
};

const stringOf = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const baseName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

const clamp = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** Why a step's icon: the specialty decides, never a random pick. */
export function iconForTask(task: Pick<TimelineTask, "domain" | "specialty" | "objective">): StreamIcon {
  const label = `${task.domain} ${task.specialty ?? ""} ${task.objective ?? ""}`.toLowerCase();
  if (/research|search|discov|market|compet|تحقیق|پژوهش/.test(label)) return "search";
  if (/design|frontend|ui|ux|visual|pen|copy|write|نگارش|طراحی/.test(label)) return "pen";
  if (/backend|code|engineer|test|api|infra|devops|فنی|مهندسی/.test(label)) return "terminal";
  if (/content|doc|report|file|محتوا|سند/.test(label)) return "file";
  if (/web|browser|page|site|سایت|صفحه/.test(label)) return "globe";
  return "plan";
}

/** The task line for one tool call, and the result line once it came back. */
function toolLines(call: NeuromeshEvent, result: NeuromeshEvent | null): StreamLine[] {
  const payload = recordOf(call.payload);
  const args = recordOf(payload.arguments);
  const toolId = stringOf(payload.tool_id) ?? "tool";
  const label = TOOL_LABELS[toolId] ?? toolId;
  const icon = TOOL_ICONS[toolId] ?? "terminal";
  const path = stringOf(args.path) ?? stringOf(args.file_path) ?? stringOf(args.target_path);
  const command = stringOf(args.command);
  const url = stringOf(args.url);
  const quoted = (value: string | undefined, limit: number): string => {
    const text = value?.replace(/\s+/g, " ").trim();
    return text ? ` «${clamp(text, limit)}»` : "";
  };
  const file = path ? baseName(path) : "";
  const subject = file && file !== "." && file !== "/" ? quoted(file, 48) : command ? quoted(command, 56) : quoted(url ?? undefined, 48);
  const lines: StreamLine[] = [{ id: `call:${call.seq}`, text: `${label}${subject}`, tone: "muted", icon }];
  if (result) {
    const outcome = recordOf(result.payload);
    const status = stringOf(outcome.status) ?? "unknown";
    const error = stringOf(outcome.error);
    if (status !== "ok" && status !== "succeeded") {
      lines.push({
        id: `result:${result.seq}`,
        text: `خطا: ${clamp((error ?? stringOf(outcome.output) ?? "بدون جزئیات").replace(/\s+/g, " ").trim(), 140)}`,
        tone: "danger",
        icon,
      });
    }
  }
  return lines;
}

/**
 * One line per real model turn of a running specialist: the turn is emitted
 * while the call is still in flight, so this is what makes a task look alive
 * during execution instead of only after it finished.
 */
function turnLine(event: NeuromeshEvent): StreamLine | null {
  const payload = recordOf(event.payload);
  const phase = stringOf(payload.phase) ?? "model_turn";
  const turn = typeof payload.turn === "number" ? payload.turn : null;
  const tools = Array.isArray(payload.tools) ? payload.tools.filter((tool): tool is string => typeof tool === "string") : [];
  const id = `turn:${event.seq}`;
  if (phase === "tool") {
    const labels = tools.slice(0, 2).map((tool) => TOOL_LABELS[tool] ?? tool);
    return {
      id,
      text: labels.length > 0 ? `اجرای ابزار: ${labels.join("، ")}` : "اجرای ابزار",
      tone: "current",
      icon: tools[0] ? TOOL_ICONS[tools[0]] ?? "terminal" : "terminal",
    };
  }
  if (phase === "final") return { id, text: "نوشتن پاسخ نهایی این تسک", tone: "current", icon: "pen" };
  return {
    id,
    text: turn !== null ? `تحلیل و تصمیم‌گیری · نوبت ${turn.toLocaleString("fa-IR")}` : "تحلیل و تصمیم‌گیری",
    tone: "current",
    icon: "analysis",
  };
}

/** Brains arrive as ids; the row says what they are in the words the operator uses. */
function brainLabelOf(id: string): string {
  if (id === "brn_central") return "مغز مرکزی";
  const team = /^brn_team_(.+)$/.exec(id);
  return team ? `تیم ${team[1].replace(/[_-]+/g, " ")}` : id;
}

const DOMAIN_LABELS: Record<string, string> = {
  "operating-systems-engineering": "مهندسی سیستم‌عامل",
  "network-engineering": "مهندسی شبکه",
  "test-engineering": "مهندسی تست",
  "quality-engineering": "مهندسی کیفیت",
  "web-engineering": "مهندسی وب",
  "security-engineering": "مهندسی امنیت",
};

const domainLabelOf = (domain: string) => DOMAIN_LABELS[domain] ?? domain;

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** Engine prose carries Latin digits; the stream is read in Persian. */
const faText = (text: string) => text.replace(/[0-9]/g, (digit) => PERSIAN_DIGITS[Number(digit)]);

const MESH_KIND_LABELS: Record<string, string> = {
  task_proposed: "کاری در شبکه پیشنهاد شد",
  task_accepted: "کار پیشنهادی تیم پذیرفته شد",
  peer_status_changed: "وضعیت عضوی از شبکه تغییر کرد",
  model_invocation_started: "فراخوانی مدل آغاز شد",
  model_invocation_completed: "فراخوانی مدل کامل شد",
  evidence_published: "شواهد در مغز مرکزی ثبت شد",
  evidence_requested: "درخواست شواهد ثبت شد",
  collaboration_requested: "همکاری تیمی درخواست شد",
  collaboration_accepted: "همکاری تیمی پذیرفته شد",
};

/**
 * The mesh publishes English machine summaries. The stream is read by the
 * operator, so each known sentence is re-said in Persian; an unknown one falls
 * back to the event's own Persian kind label instead of leaking English.
 */
function meshText(payload: Record<string, unknown>): string | null {
  const raw = stringOf(payload.summary) ?? stringOf(payload.kind);
  if (!raw) return null;
  const text = raw.replace(/\s+/g, " ").trim();
  if (/[\u0600-\u06FF]/.test(text)) return text;
  const walk = (pattern: RegExp) => pattern.exec(text);
  const invoking = walk(/^(\S+) invoking (\S+)$/);
  if (invoking) return `${brainLabelOf(invoking[1])} در حال فراخوانی مدل ${invoking[2]} است`;
  const invoked = walk(/^(\S+) completed a model invocation$/);
  if (invoked) return `${brainLabelOf(invoked[1])} فراخوانی مدل را کامل کرد`;
  const joined = walk(/^(\S+) joined the mission mesh$/);
  if (joined) return `${brainLabelOf(joined[1])} به شبکهٔ مأموریت پیوست`;
  const proposed = walk(/^coordinate (\S+) work for the mission$/);
  if (proposed) return `هماهنگی کار ${domainLabelOf(proposed[1])} پیشنهاد شد`;
  const accepted = walk(/^(\S+) accepted task_proposed work$/);
  if (accepted) return `${brainLabelOf(accepted[1])} کار پیشنهادی را پذیرفت`;
  const reported = walk(/^(\S+) finding reported to the central brain$/);
  if (reported) return `یافتهٔ ${domainLabelOf(reported[1])} به مغز مرکزی گزارش شد`;
  const collaboration = walk(/^(\S+) accepted evidence from (\S+)$/);
  if (collaboration) return `${brainLabelOf(collaboration[1])} شواهد ${brainLabelOf(collaboration[2])} را پذیرفت`;
  const answered = walk(/^(\S+) answered (\S+) from its recorded finding$/);
  if (answered) return `${brainLabelOf(answered[1])} از یافتهٔ ثبت‌شده‌اش به ${brainLabelOf(answered[2])} پاسخ داد`;
  const asked = walk(/^request evidence from (\S+) for (\S+)$/);
  if (asked) return `درخواست شواهد از ${brainLabelOf(asked[1])} برای ${domainLabelOf(asked[2])}`;
  const started = walk(/^(\S+) started work on (\S+)'s evidence request$/);
  if (started) return `${brainLabelOf(started[1])} کار روی درخواست شواهد ${brainLabelOf(started[2])} را آغاز کرد`;
  const kind = stringOf(payload.kind);
  return kind ? MESH_KIND_LABELS[kind] ?? "رویداد هماهنگی تیم‌ها" : null;
}

function meshLines(events: NeuromeshEvent[]): StreamLine[] {
  const lines: StreamLine[] = [];
  for (const event of events) {
    if (event.kind !== "mesh.published") continue;
    const text = meshText(recordOf(event.payload));
    if (!text) continue;
    lines.push({ id: `mesh:${event.seq}`, text: clamp(text, 160), tone: "muted", icon: "mesh" });
  }
  return lines.slice(-6);
}

interface TaskActivity {
  lines: StreamLine[];
  lastTurnAt: number | null;
  /** When the newest activity line arrived, so the team row can name the busiest specialist. */
  lastLineAt: number | null;
  tools: number;
  artifacts: TimelineArtifact[];
}

/** Group tool/mesh events onto the task that ran them, in persisted order. */
function taskActivity(events: NeuromeshEvent[]): Map<string, TaskActivity> {
  const results = new Map<string, NeuromeshEvent>();
  for (const event of events) {
    if (event.kind !== "tool_result") continue;
    const callId = stringOf(recordOf(event.payload).call_id);
    if (callId) results.set(callId, event);
  }
  const activity = new Map<string, TaskActivity>();
  for (const event of events) {
    const payload = recordOf(event.payload);
    const taskId = stringOf(payload.task_id);
    if (!taskId) continue;
    const entry = activity.get(taskId) ?? { lines: [], lastTurnAt: null, lastLineAt: null, tools: 0, artifacts: [] };
    if (event.kind === "tool_call") {
      const callId = stringOf(payload.call_id);
      const result = callId ? results.get(callId) ?? null : null;
      entry.lines.push(...toolLines(event, result));
      entry.tools += 1;
      entry.lastLineAt = parseTime(event.created_at) ?? entry.lastLineAt;
    } else if (event.kind === "agent.turn") {
      entry.lastTurnAt = parseTime(event.created_at) ?? entry.lastTurnAt;
      const line = turnLine(event);
      if (line) {
        entry.lines.push(line);
        entry.lastLineAt = parseTime(event.created_at) ?? entry.lastLineAt;
      }
    }
    activity.set(taskId, entry);
  }
  for (const entry of activity.values()) {
    if (entry.lines.length > MAX_LINES_PER_STEP) {
      const dropped = entry.lines.length - MAX_LINES_PER_STEP;
      entry.lines = [...entry.lines.slice(-MAX_LINES_PER_STEP), { id: "more", text: `… و ${dropped} رخداد دیگر در گزارش خام`, tone: "muted" }];
    }
  }
  return activity;
}

function planStep(timeline: MissionTimeline, events: NeuromeshEvent[], done: boolean): StreamStep | null {
  const plan = events.filter((event) => event.kind === "plan.committed" || event.kind === "plan.revised").pop();
  if (!plan && timeline.tasks.length === 0) return null;
  const payload = recordOf(plan?.payload);
  const names = timeline.tasks.map((task) => task.agentName).filter((name, index, all) => all.indexOf(name) === index);
  const teamCount = new Set(timeline.tasks.map((task) => task.teamId ?? task.domain)).size;
  return {
    key: "plan",
    title: "طرح اجرا",
    subtitle:
      timeline.tasks.length > 0
        ? teamCount > 1
          ? `${timeline.tasks.length.toLocaleString("fa-IR")} تسک · ${teamCount.toLocaleString("fa-IR")} تیم`
          : `${timeline.tasks.length.toLocaleString("fa-IR")} تسک · ${clamp(names.slice(0, 2).join("، "), 60)}`
        : null,
    icon: "plan",
    status: done ? "done" : "running",
    at: parseTime(plan?.created_at),
    durationMs: null,
    taskId: null,
    lines: stringOf(payload.mode) ? [{ id: "mode", text: `حالت اجرا: ${payload.mode}`, tone: "muted" }] : [],
    artifacts: [],
  };
}

function reviewStep(events: NeuromeshEvent[], missionTerminal: boolean): StreamStep | null {
  const decided = events.filter((event) => event.kind === "review.gate_decided").pop();
  const verification = events.filter((event) => event.kind === "verification.completed");
  if (!decided && verification.length === 0) return null;
  const payload = recordOf(decided?.payload);
  const verdict = stringOf(payload.verdict);
  const gateFailed = payload.gate_failed === true;
  const passed = verification.filter((event) => stringOf(recordOf(event.payload).result) === "pass").length;
  const failed = verification.filter((event) => stringOf(recordOf(event.payload).result) === "fail").length;
  const lines: StreamLine[] = [];
  if (verdict) {
    const labels: Record<string, string> = { approved: "تأیید شد", needs_correction: "نیازمند اصلاح", requires_user_input: "نیازمند ورودی شما", failed: "رد شد" };
    lines.push({ id: "verdict", text: labels[verdict] ?? verdict, tone: verdict === "approved" ? "muted" : "danger" });
  }
  if (verification.length > 0) {
    lines.push({ id: "checks", text: `${passed} معیار تأیید · ${failed} معیار ردشده`, tone: failed > 0 ? "danger" : "muted" });
  }
  const reason = stringOf(payload.reason);
  if (reason) lines.push({ id: "reason", text: clamp(reason, 140), tone: gateFailed ? "danger" : "muted" });
  return {
    key: "review",
    title: "بازبینی و اعتبارسنجی",
    subtitle: null,
    icon: "review",
    status: gateFailed ? "failed" : missionTerminal ? "done" : "running",
    at: parseTime(decided?.created_at ?? verification[0]?.created_at),
    durationMs: null,
    taskId: null,
    lines,
    artifacts: [],
  };
}

function deliveryStep(timeline: MissionTimeline, artifacts: TimelineArtifact[], producedFiles: number): StreamStep | null {
  const delivery = timeline.delivery;
  if (!delivery) return null;
  const completed = timeline.status === "completed";
  // A mission whose plan has no delivery task (single_agent) delivers what it
  // produced: once it completed, only a plan that promised a delivery task and
  // returned no file at all can honestly be called a failed delivery.
  const hasDeliveryTask = timeline.tasks.some((task) => task.delivery);
  const settled = completed && (!hasDeliveryTask || producedFiles > 0);
  const status: StreamStatus =
    delivery.state === "delivered" || settled ? "done" : completed || timeline.status === "failed" || timeline.status === "cancelled" ? "failed" : "pending";
  const lines: StreamLine[] = [];
  if (delivery.state === "delivered" && delivery.artifact) {
    lines.push({ id: "file", text: `فایل تحویل: ${delivery.artifact.filename} · ${delivery.artifact.chars.toLocaleString("fa-IR")} کاراکتر`, tone: "muted" });
  } else if (settled && producedFiles > 0) {
    lines.push({ id: "files", text: `${producedFiles.toLocaleString("fa-IR")} فایل در کارگاه مأموریت تولید شد.`, tone: "muted" });
  } else if (settled) {
    lines.push({ id: "answer", text: "پاسخ نهایی مأموریت در گفتگو بالا ثبت شده است.", tone: "muted" });
  } else if (delivery.state === "not_delivered" || delivery.state === "missing_artifact") {
    lines.push({ id: "missing", text: "تسک تحویل فایل نهایی برنگرداند.", tone: "danger" });
  }
  if (delivery.text && delivery.state !== "delivered" && !settled) {
    lines.push({ id: "text", text: clamp(delivery.text.replace(/\s+/g, " ").trim(), 160), tone: "muted" });
  }
  const outputCount = artifacts.length > 0 ? artifacts.length : producedFiles;
  return {
    key: "delivery",
    title: "تحویل نهایی",
    subtitle: outputCount > 0 ? `${outputCount.toLocaleString("fa-IR")} خروجی` : null,
    icon: "delivery",
    status,
    at: null,
    durationMs: null,
    taskId: null,
    lines,
    artifacts,
  };
}

/**
 * Build the stream. Passing the same events twice (SSE replay + persisted
 * history) yields the same model: seqs are de-duplicated first, and every
 * step is addressed by a stable key.
 */
const TEAM_ICON: StreamIcon = "plan";

function teamLabelOf(key: string): string {
  const label = key.replace(/^team[_-]/i, "").replace(/[_-]+/g, " ").trim();
  return label || key;
}

/** One row per team, ahead of its specialists, so the stream keeps the plan's order. */
function teamStep(key: string, members: TimelineTask[]): StreamStep {
  const running = members.some((task) => task.status === "running");
  const settled = members.every((task) => task.status !== "pending" && task.status !== "running");
  const names = members.map((task) => task.agentName).filter((name, index, all) => all.indexOf(name) === index);
  const startedAt = members.reduce<number | null>(
    (earliest, task) => (task.startedAt !== null && (earliest === null || task.startedAt < earliest) ? task.startedAt : earliest),
    null,
  );
  const lines: StreamLine[] = members.map((task) => ({
    id: `member:${task.taskId}`,
    text: `${task.agentName}${task.specialty ? ` · ${task.specialty}` : ""} — ${STREAM_STATUS_LABELS[TASK_STATUS[task.status]]}`,
    tone: task.status === "failed" || task.status === "blocked" ? "danger" : "muted",
  }));
  return {
    key: `team:${key}`,
    title: `تیم ${teamLabelOf(key)}`,
    subtitle: clamp(names.join("، "), 90),
    icon: TEAM_ICON,
    status: running ? "running" : settled ? "done" : "pending",
    at: startedAt,
    durationMs: null,
    taskId: null,
    lines,
    artifacts: [],
  };
}

export function buildActivityStream(timeline: MissionTimeline, events: NeuromeshEvent[], producedFiles = 0): ActivityStreamModel {
  const seen = new Set<number>();
  const ordered: NeuromeshEvent[] = [];
  for (const event of events) {
    if (seen.has(event.seq)) continue;
    seen.add(event.seq);
    ordered.push(event);
  }
  ordered.sort((a, b) => a.seq - b.seq);

  const activity = taskActivity(ordered);
  const missionTerminal = timeline.status === "completed" || timeline.status === "failed" || timeline.status === "cancelled";
  const approved = ordered.some((event) => {
    if (event.kind !== "review.gate_decided") return false;
    return stringOf(recordOf(event.payload).verdict) === "approved";
  });

  const steps: StreamStep[] = [];
  const analysis = ordered.find((event) => {
    if (event.kind !== "mission_status_changed") return false;
    const to = stringOf(recordOf(event.payload).to);
    return to === "analyzing" || to === "planning";
  });
  const supervisorNotes = timeline.messages.filter((message) => message.speaker === "supervisor" && message.status === "info");
  const analysisNote = supervisorNotes.find((message) => /تحلیل کردم|سپردم/.test(message.text)) ?? null;
  const otherNotes = supervisorNotes.filter((message) => message !== analysisNote);
  if (analysis || timeline.objective) {
    const lines: StreamLine[] = timeline.objective
      ? [{ id: "objective", text: clamp(timeline.objective.replace(/\s+/g, " ").trim(), 180), tone: "muted" }]
      : [];
    for (const note of otherNotes) {
      lines.push({ id: `note:${note.id}`, text: clamp(faText(note.text.replace(/\s+/g, " ").trim()), 160), tone: "muted" });
    }
    steps.push({
      key: "analysis",
      title: "تحلیل درخواست",
      subtitle: analysisNote ? clamp(faText(analysisNote.text.replace(/\s+/g, " ").trim()), 120) : null,
      icon: "analysis",
      status: timeline.tasks.length > 0 || missionTerminal ? "done" : "running",
      at: parseTime(analysis?.created_at),
      durationMs: null,
      taskId: null,
      lines,
      artifacts: [],
    });
  }

  const plan = planStep(timeline, ordered, timeline.tasks.length > 0 || missionTerminal);
  if (plan) steps.push(plan);

  const mesh = meshLines(ordered);
  if (mesh.length > 0) {
    steps.push({
      key: "mesh",
      title: "هماهنگی NeuroMesh",
      subtitle: null,
      icon: "mesh",
      status: missionTerminal ? "done" : "running",
      at: parseTime(ordered.find((event) => event.kind === "mesh.published")?.created_at),
      durationMs: null,
      taskId: null,
      lines: mesh,
      artifacts: [],
    });
  }

  const teamOrder: string[] = [];
  const teamMembers = new Map<string, TimelineTask[]>();
  for (const task of timeline.tasks) {
    const key = task.teamId ?? task.domain;
    if (!teamMembers.has(key)) teamOrder.push(key);
    const list = teamMembers.get(key) ?? [];
    list.push(task);
    teamMembers.set(key, list);
  }
  for (const key of teamOrder) {
    const members = teamMembers.get(key) ?? [];
    if (members.length > 1 || members.some((task) => task.teamId !== null)) steps.push(teamStep(key, members));
    for (const task of members) {
      const entry = activity.get(task.taskId);
      const lines = entry ? [...entry.lines] : [];
      if (task.failureReason) lines.push({ id: "failure", text: clamp(task.failureReason, 160), tone: "danger" });
      if (entry && entry.tools > 0) {
        lines.unshift({ id: "tools", text: `${entry.tools.toLocaleString("fa-IR")} فراخوان ابزار`, tone: "muted" });
      }
      const step: StreamStep = {
        key: `task:${task.taskId}`,
        title: task.agentName || task.specialty || task.taskId,
        subtitle:
          task.status === "failed" || task.status === "blocked"
            ? task.failureReason
              ? clamp(task.failureReason.replace(/\s+/g, " ").trim(), 110)
              : null
            : task.objective
              ? clamp(task.objective.replace(/\s+/g, " ").trim(), 90)
              : null,
        icon: iconForTask(task),
        status: TASK_STATUS[task.status],
        at: task.startedAt ?? entry?.lastTurnAt ?? null,
        durationMs: task.durationMs,
        taskId: task.taskId,
        lines,
        artifacts: task.artifact ? [task.artifact] : [],
      };
      steps.push(step);
    }
  }

  const review = reviewStep(ordered, missionTerminal);
  if (review) steps.push(review);

  const artifacts = timeline.tasks.map((task) => task.artifact).filter((artifact): artifact is TimelineArtifact => artifact !== null);
  const deliveredArtifact = timeline.delivery?.artifact ?? null;
  const deliveryExtras =
    deliveredArtifact && !artifacts.some((artifact) => artifact.taskId === deliveredArtifact.taskId) ? [deliveredArtifact] : [];
  const delivery = deliveryStep(timeline, deliveryExtras, producedFiles);
  if (delivery) steps.push(delivery);

  const doneCount = timeline.tasks.filter((task) => task.status === "completed").length;
  const running = steps.some((step) => step.status === "running");
  const subtitle = timeline.tasks.length > 0 ? `${timeline.tasks.length.toLocaleString("fa-IR")} تسک · ${doneCount.toLocaleString("fa-IR")} تکمیل` : null;

  return {
    title: "ایجنت پرو",
    subtitle: approved && missionTerminal ? `${subtitle ?? ""}${subtitle ? " · " : ""}بازبینی تأیید شد` : subtitle,
    steps,
    delivery: timeline.delivery ?? null,
    artifacts,
    doneCount,
    taskCount: timeline.tasks.length,
    running,
  };
}

/** A mission result body opened as a real artifact (used by the stream's chips). */
export function artifactFromFile(path: string, body: string): TimelineArtifact {
  const split = artifactBody(body);
  return {
    taskId: path,
    kind: split.extension === ".html" ? "html" : split.extension === ".css" ? "css" : split.extension === ".js" ? "javascript" : split.extension === ".json" ? "json" : split.extension === ".md" ? "markdown" : "text",
    body: split.body,
    raw: body,
    language: split.language,
    extension: split.extension,
    filename: baseName(path),
    storagePath: path,
    chars: body.length,
    sha256: null,
    producedAt: null,
    latencyMs: null,
    modelId: null,
    route: null,
    channel: "workspace_file",
    observed: "success",
    selfClaimed: false,
    errorCode: null,
  };
}

/** Duration text shown on a settled row, empty while it runs. */
export function stepDuration(step: StreamStep): string | null {
  if (step.status === "running" || step.status === "pending" || step.durationMs === null) return null;
  return formatDuration(step.durationMs);
}
