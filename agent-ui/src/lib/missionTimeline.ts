/**
 * Projection of one NeuroMesh mission into what the Agent Pro surface shows.
 *
 * Every timer, status and message is derived from persisted mission data:
 * `mission.started_at` / `finished_at`, the mission event log (`task.started`,
 * `artifact.produced`, `verification.completed`, `mission_*`) and the terminal
 * result document. Nothing here invents a timestamp or a percentage: when the
 * data has no start time the value stays `null` and the UI says "نامشخص".
 */

import {
  missionLifecycle,
  type HierarchyNode,
  type NeuromeshEvent,
  type NeuromeshHierarchy,
  type NeuromeshLifecycleStatus,
  type NeuromeshMission,
} from "../api/neuromesh";

export type TimelineTaskStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "skipped";
export type ArtifactKind = "html" | "css" | "javascript" | "json" | "markdown" | "text";

export interface PlanTaskSeed {
  taskId: string;
  agentId: string;
  teamId: string | null;
  domain: string;
  objective: string | null;
  capabilityId: string | null;
  dependsOn: string[];
  delivery: boolean;
  advisory: boolean;
}

export interface TimelineArtifact {
  taskId: string;
  kind: ArtifactKind;
  /** Fenced body when the reply carried one, otherwise the raw reply. */
  body: string;
  raw: string;
  language: string;
  extension: string;
  filename: string;
  storagePath: string | null;
  chars: number;
  sha256: string | null;
  producedAt: number | null;
  latencyMs: number | null;
  modelId: string | null;
  route: string | null;
  channel: string | null;
  observed: "success" | "partial" | "failure" | "unknown";
  selfClaimed: boolean;
  errorCode: string | null;
}

export interface TimelineTask {
  taskId: string;
  agentId: string;
  agentName: string;
  roleLabel: string;
  /** The catalog specialty that owns the task, when the runtime reported one. */
  specialty: string | null;
  teamId: string | null;
  domain: string;
  objective: string | null;
  capabilityId: string | null;
  dependsOn: string[];
  dependents: string[];
  delivery: boolean;
  advisory: boolean;
  status: TimelineTaskStatus;
  startedAt: number | null;
  settledAt: number | null;
  /** Live while running, fixed once the task settled. */
  durationMs: number | null;
  attempt: number | null;
  route: string | null;
  modelId: string | null;
  channel: string | null;
  failureReason: string | null;
  artifact: TimelineArtifact | null;
  /** Real percentage only where the task's own state defines it. */
  progress: number | null;
}

export type TimelineSpeaker = "supervisor" | "specialist" | "verifier" | "system";

export interface TimelineMessage {
  /** Stable id: the persisted event seq (dedup across reconnects). */
  id: string;
  seq: number;
  speaker: TimelineSpeaker;
  author: string;
  subtitle: string | null;
  taskId: string | null;
  status: TimelineTaskStatus | "info";
  text: string;
  at: number | null;
  modelId: string | null;
  durationMs: number | null;
  artifact: TimelineArtifact | null;
}

export interface DeliveryState {
  state: "pending" | "delivered" | "not_delivered" | "missing_artifact";
  artifact: TimelineArtifact | null;
  /** Text the mission returned when no deliverable file exists. */
  text: string | null;
}

export interface MissionTimeline {
  missionId: string | null;
  status: NeuromeshLifecycleStatus | "idle";
  objective: string;
  startedAt: number | null;
  finishedAt: number | null;
  elapsedMs: number | null;
  tasks: TimelineTask[];
  activeTasks: TimelineTask[];
  totalCount: number;
  completedCount: number;
  failedCount: number;
  blockedCount: number;
  /** Percentage over tasks whose outcome is known; null when no tasks exist. */
  progress: number | null;
  messages: TimelineMessage[];
  artifacts: TimelineArtifact[];
  delivery: DeliveryState;
  advisoryReviewFailures: number;
  lastSeq: number;
  /** Enforced per-turn token budget, from the backend (Agent Pro). */
  turnTokenBudget: number | null;
  /** CLI conversation this mission's turns run in, from the backend. */
  cliSessionId: string | null;
}

interface ResultTask {
  task_id?: unknown;
  status?: unknown;
  execution_status?: unknown;
  content?: unknown;
  output?: unknown;
  error?: unknown;
  failure_reason?: unknown;
  attempt?: unknown;
  duration_ms?: unknown;
  resolved_model?: unknown;
  requested_model?: unknown;
}

interface ResultDocument {
  tasks?: unknown;
  task_results?: unknown;
  final_delivery?: { artifact?: unknown; status?: unknown } | null;
  failure?: { message?: unknown; class?: unknown } | null;
  plan?: { rationale?: unknown } | null;
}

const FINAL_STATUSES = new Set<NeuromeshLifecycleStatus>(["completed", "failed", "cancelled"]);
const TERMINAL_EVENT_STATUS: Record<string, NeuromeshLifecycleStatus> = {
  mission_completed: "completed",
  mission_failed: "failed",
  mission_cancelled: "cancelled",
  mission_paused: "paused",
  mission_resumed: "running",
  mission_approval_required: "approval_required",
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Accepts an ISO string or epoch milliseconds; anything else is unknown. */
export function parseTime(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function capitalize(value: string): string {
  return value.length === 0 ? value : value[0].toUpperCase() + value.slice(1);
}

/** Persian labels for the status chips; never a guessed state. */
export const STATUS_LABELS: Record<TimelineTaskStatus | NeuromeshLifecycleStatus | "idle", string> = {
  idle: "بدون مأموریت",
  queued: "در صف",
  running: "در حال اجرا",
  approval_required: "نیازمند تأیید",
  paused: "متوقف",
  completed: "کامل",
  failed: "ناموفق",
  cancelled: "لغو‌شده",
  pending: "در انتظار",
  blocked: "مسدود",
  skipped: "رد شد",
};

export const SPEAKER_LABELS: Record<TimelineSpeaker, string> = {
  supervisor: "Supervisor",
  specialist: "Specialist",
  verifier: "Verifier",
  system: "سیستم",
};

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "نامشخص";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

export function formatClock(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "نامشخص";
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function planTasksOf(mission: NeuromeshMission | null, events: NeuromeshEvent[]): PlanTaskSeed[] {
  const seeds = new Map<string, PlanTaskSeed>();
  const addSeed = (task: Record<string, unknown>, teamId: string | null): void => {
    const taskId = asString(task.task_id);
    if (!taskId || seeds.has(taskId)) return;
    seeds.set(taskId, {
      taskId,
      agentId: asString(task.agent_id) ?? "unknown",
      teamId: asString(task.team_id) ?? teamId,
      domain: asString(task.domain) ?? "general",
      objective: asString(task.action),
      capabilityId: asString(task.capability_id),
      dependsOn: asArray(task.depends_on).filter((value): value is string => typeof value === "string"),
      delivery: task.delivery === true,
      advisory: task.advisory === true,
    });
  };
  const addPlan = (record: Record<string, unknown>): void => {
    for (const team of asArray(record.teams)) {
      const teamRecord = asRecord(team);
      const teamId = asString(teamRecord.team_id);
      for (const raw of asArray(teamRecord.tasks)) addSeed(asRecord(raw), teamId);
    }
    for (const raw of asArray(record.tasks)) addSeed(asRecord(raw), null);
  };
  const plan = asRecord(mission?.plan);
  addPlan(plan);
  for (const event of events) {
    if (event.kind !== "plan.committed" && event.kind !== "plan.revised") continue;
    const payload = asRecord(event.payload);
    const planRecord = asRecord(payload.plan);
    addPlan(payload);
    addPlan(planRecord);
    for (const originRaw of asArray(payload.origins)) {
      const origin = asRecord(originRaw);
      const taskId = asString(origin.task_id);
      if (!taskId) continue;
      const existing = seeds.get(taskId);
      const objective = asString(origin.objective);
      const domain = asString(origin.domain);
      const delivery = origin.delivery === true;
      const advisory = origin.advisory === true;
      if (existing) {
        seeds.set(taskId, {
          ...existing,
          objective: existing.objective ?? objective,
          domain: domain ?? existing.domain,
          delivery: existing.delivery || delivery,
          advisory: existing.advisory || advisory,
          agentId: asString(origin.node_id) ?? existing.agentId,
          teamId: asString(origin.team_id) ?? existing.teamId,
        });
      } else {
        seeds.set(taskId, {
          taskId,
          agentId: asString(origin.node_id) ?? "unknown",
          teamId: asString(origin.team_id),
          domain: domain ?? "general",
          objective,
          capabilityId: null,
          dependsOn: [],
          delivery,
          advisory,
        });
      }
    }
  }
  return [...seeds.values()];
}

function artifactKindOf(extension: string): ArtifactKind {
  if (extension === ".html") return "html";
  if (extension === ".css") return "css";
  if (extension === ".js") return "javascript";
  if (extension === ".json") return "json";
  if (extension === ".md") return "markdown";
  return "text";
}

/** Same split the host uses when it writes the artifact file. */
export function artifactBody(content: string): { body: string; extension: string; language: string } {
  const fenced = /```([a-z0-9+#.-]*)[ \t]*\r?\n([\s\S]*?)```/i.exec(content);
  const inner = fenced?.[2];
  const body = typeof inner === "string" ? inner : content;
  const language = fenced ? (fenced[1] ?? "").toLowerCase() : "";
  if (language === "html" || language === "htm" || /<(?:!doctype\s+html|html)\b/i.test(body)) {
    return { body, extension: ".html", language: language || "html" };
  }
  if (language === "css") return { body, extension: ".css", language: "css" };
  if (language === "js" || language === "javascript" || language === "mjs") {
    return { body, extension: ".js", language: "javascript" };
  }
  if (language === "json" || (language === "" && /^\s*[[{]/.test(body))) {
    return { body, extension: ".json", language: "json" };
  }
  return { body, extension: ".md", language: language || "markdown" };
}

function artifactTextOf(value: unknown): string | null {
  if (typeof value === "string") return value.length > 0 ? value : null;
  const record = asRecord(value);
  for (const key of ["body", "content", "text", "output", "raw"]) {
    const text = asString(record[key]);
    if (text) return text;
  }
  return null;
}

function artifactFromPayload(taskId: string, payload: Record<string, unknown>, at: number | null): TimelineArtifact {
  const raw = artifactTextOf(payload.artifact) ?? "";
  const split = artifactBody(raw);
  const meta = asRecord(payload.artifact);
  const storagePath = asString(payload.storage_path) ?? asString(meta.path) ?? asString(meta.storage_path);
  const observed = asString(payload.observed);
  return {
    taskId,
    kind: artifactKindOf(split.extension),
    body: split.body,
    raw,
    language: split.language,
    extension: split.extension,
    filename: storagePath ? storagePath.split("/").pop() ?? `${taskId}${split.extension}` : `${taskId}${split.extension}`,
    storagePath,
    chars: asNumber(payload.storage_chars) ?? raw.length,
    sha256: asString(payload.storage_sha256),
    producedAt: parseTime(payload.produced_at) ?? at,
    latencyMs: asNumber(payload.latency_ms),
    modelId: asString(payload.model_id),
    route: asString(payload.route),
    channel: asString(payload.channel),
    observed: observed === "success" || observed === "partial" || observed === "failure" ? observed : "unknown",
    selfClaimed: payload.self_claimed === true,
    errorCode: asString(payload.error_code),
  };
}

function planRationale(events: NeuromeshEvent[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.kind !== "plan.committed" && event.kind !== "plan.revised") continue;
    const rationale = asString(asRecord(event.payload).rationale);
    if (rationale) return rationale;
  }
  return null;
}

function nodeForAgent(hierarchy: NeuromeshHierarchy | null | undefined, agentId: string): HierarchyNode | null {
  if (!hierarchy) return null;
  return hierarchy.nodes.find((node) => node.id === agentId) ?? null;
}

function humanizeId(value: string): string {
  return value
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => capitalize(part))
    .join(" ");
}

function speakerForTask(seed: PlanTaskSeed, node: HierarchyNode | null): { speaker: TimelineSpeaker; author: string; roleLabel: string } {
  const agentName = seed.agentId && seed.agentId !== "unknown" ? humanizeId(seed.agentId) : null;
  const label =
    node?.label ??
    (seed.domain !== "general" ? `${capitalize(seed.domain)} Specialist` : agentName && agentName !== "Specialist" ? agentName : "Specialist");
  if (seed.advisory) return { speaker: "verifier", author: label, roleLabel: "بررسی" };
  return { speaker: "specialist", author: label, roleLabel: seed.domain };
}

function taskStatusFromResult(value: unknown): TimelineTaskStatus | null {
  switch (value) {
    case "succeeded":
    case "completed":
    case "executed":
    case "executed_and_verified":
      return "completed";
    case "failed":
      return "failed";
    case "blocked":
    case "not_executed":
    case "not_executed_connection_required":
      return "blocked";
    case "skipped_duplicate":
    case "skipped":
      return "skipped";
    default:
      return null;
  }
}

/**
 * The deliverable the run actually returned, read from `task_results[].content`
 * (the engine field the host persists) rather than the event envelope, which
 * carries `artifact: null` on a supervisor `task_completed`.
 */
function artifactFromResultTask(taskId: string, task: ResultTask, at: number | null): TimelineArtifact | null {
  const raw = asString(task.content) ?? asString(task.output);
  if (!raw || raw.trim().length === 0) return null;
  const split = artifactBody(raw);
  const failed = asString(task.status) === "failed" || asString(task.execution_status) === "failed";
  return {
    taskId,
    kind: artifactKindOf(split.extension),
    body: split.body,
    raw,
    language: split.language,
    extension: split.extension,
    filename: `${taskId}${split.extension}`,
    storagePath: null,
    chars: raw.length,
    sha256: null,
    producedAt: at,
    latencyMs: asNumber(task.duration_ms),
    modelId: asString(task.resolved_model) ?? asString(task.requested_model),
    route: null,
    channel: "mission_result",
    observed: failed ? "failure" : "success",
    selfClaimed: false,
    errorCode: asString(task.error),
  };
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

export function buildMissionTimeline(input: {
  mission: NeuromeshMission | null;
  events: NeuromeshEvent[];
  hierarchy?: NeuromeshHierarchy | null;
  result?: unknown;
  now: number;
}): MissionTimeline {
  const { mission, hierarchy, result, now } = input;
  if (!mission) {
    return {
      missionId: null,
      status: "idle",
      objective: "",
      startedAt: null,
      finishedAt: null,
      elapsedMs: null,
      tasks: [],
      activeTasks: [],
      totalCount: 0,
      completedCount: 0,
      failedCount: 0,
      blockedCount: 0,
      progress: null,
      messages: [],
      artifacts: [],
      delivery: { state: "pending", artifact: null, text: null },
      advisoryReviewFailures: 0,
      lastSeq: 0,
      turnTokenBudget: null,
      cliSessionId: null,
    };
  }

  const ordered = [...input.events]
    .filter((event) => !event.mission_id || event.mission_id === mission.id)
    .sort((a, b) => a.seq - b.seq);
  const events: NeuromeshEvent[] = [];
  const seenSeq = new Set<number>();
  for (const event of ordered) {
    if (seenSeq.has(event.seq)) continue;
    seenSeq.add(event.seq);
    events.push(event);
  }

  const seeds = planTasksOf(mission, events);
  const seedById = new Map(seeds.map((seed) => [seed.taskId, seed]));
  const started = new Map<string, { at: number; attempt: number | null; route: string | null }>();
  const completion = new Map<string, { at: number; artifact: TimelineArtifact }>();
  const settled = new Map<string, { status: TimelineTaskStatus; at: number | null; reason: string | null }>();
  /** task_id → catalog specialty, from the runtime's own assignment and start events. */
  const specialtyByTask = new Map<string, string>();
  let status: NeuromeshLifecycleStatus = missionLifecycle(mission);
  let finishedAt = parseTime(mission.finished_at);
  const messages: TimelineMessage[] = [];

  const authorOf = (taskId: string): { speaker: TimelineSpeaker; author: string; roleLabel: string } => {
    const seed = seedById.get(taskId);
    if (!seed) return { speaker: "system", author: "سیستم", roleLabel: "" };
    return speakerForTask(seed, nodeForAgent(hierarchy, seed.agentId));
  };

  for (const event of events) {
    const payload = asRecord(event.payload);
    const at = parseTime(event.created_at);
    const terminal = TERMINAL_EVENT_STATUS[event.kind];
    if (terminal) {
      status = terminal;
      if (FINISHED_EVENT_KINDS.has(event.kind) && at !== null) finishedAt = at;
    }

    switch (event.kind) {
      case "mission_created": {
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: null,
          taskId: null,
          status: "info",
          text: "درخواست را ثبت کردم و تحلیل اولیه و تخصیص متخصص‌ها را آغاز کردم.",
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "mission.resumed": {
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: null,
          taskId: null,
          status: "info",
          text: "مأموریت از آخرین وضعیت ذخیره‌شده ادامه پیدا کرد.",
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "mission_paused": {
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: null,
          taskId: null,
          status: "info",
          text: "مأموریت موقتاً متوقف شد؛ وضعیت برای ادامه ذخیره شده است.",
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "plan.committed": {
        const origins = asArray(payload.origins).map(asRecord);
        const names = new Set(
          origins.map((origin) => {
            const seed = seedById.get(asString(origin.task_id) ?? "");
            return seed ? speakerForTask(seed, nodeForAgent(hierarchy, seed.agentId)).author : null;
          }).filter((name): name is string => Boolean(name)),
        );
        const taskCount = origins.length > 0 ? origins.length : seeds.length;
        const rationale = asString(payload.rationale);
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: rationale ? truncate(rationale, 220) : null,
          taskId: null,
          status: "info",
          text: `درخواستت را تحلیل کردم و ${taskCount > 0 ? `${taskCount} تسک را` : "کار را"} به ${names.size > 0 ? [...names].join("، ") : "متخصص‌های مرتبط"} سپردم.`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "specialist.selected": {
        const assigned = asArray(payload.assignments).map((entry) => asRecord(entry));
        const named: string[] = [];
        for (const entry of assigned) {
          const taskId = asString(entry.task_id);
          const specialty = asString(entry.specialty);
          if (taskId && specialty) specialtyByTask.set(taskId, specialty);
          if (specialty) named.push(specialty);
        }
        if (named.length === 0) break;
        const teams = new Set(assigned.map((entry) => asString(entry.team_id)).filter((id): id is string => id !== null));
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: `${teams.size} تیم · ${named.length} متخصص`,
          taskId: null,
          status: "info",
          text: `متخصصان را از کاتالوگ انتخاب کردم: ${named.slice(0, 8).join("، ")}${named.length > 8 ? ` و ${named.length - 8} مورد دیگر` : ""}.`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "task.started": {
        const taskId = asString(payload.task_id);
        if (!taskId) break;
        const startAt = parseTime(payload.started_at) ?? at;
        if (startAt !== null && !started.has(taskId)) {
          started.set(taskId, {
            at: startAt,
            attempt: asNumber(payload.attempt),
            route: asString(payload.route),
          });
        }
        const specialty = asString(payload.specialty);
        if (specialty) specialtyByTask.set(taskId, specialty);
        const seed = seedById.get(taskId);
        if (!seed) break;
        const who = authorOf(taskId);
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: who.speaker,
          author: who.author,
          subtitle: specialty ?? seed.capabilityId ?? who.roleLabel,
          taskId,
          status: "running",
          text: seed.objective ? `شروع کردم: ${truncate(seed.objective, 160)}` : "اجرای این تسک را شروع کردم.",
          at: startAt,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "artifact.produced": {
        const taskId = asString(payload.task_id);
        if (!taskId) break;
        const artifact = artifactFromPayload(taskId, payload, at);
        completion.set(taskId, { at: artifact.producedAt ?? at ?? now, artifact });
        const seed = seedById.get(taskId);
        if (!seed) break;
        const who = authorOf(taskId);
        const duration = artifact.latencyMs ?? null;
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: who.speaker,
          author: who.author,
          subtitle: specialtyByTask.get(taskId) ?? artifact.modelId ?? artifact.route ?? who.roleLabel,
          taskId,
          status: artifact.observed === "failure" ? "failed" : "completed",
          text:
            artifact.observed === "failure"
              ? `خروجی این تسک ناموفق ارزیابی شد${seed.objective ? `: ${truncate(seed.objective, 120)}` : ""}.`
              : `${seed.objective ? `«${truncate(seed.objective, 120)}» را` : "تسک را"} تحویل دادم.`,
          at: artifact.producedAt ?? at,
          modelId: artifact.modelId,
          durationMs: duration,
          artifact,
        });
        break;
      }
      case "verification.completed": {
        const taskId = asString(payload.task_id);
        const outcome = asString(payload.outcome);
        const reason = asString(payload.reason);
        if (!taskId) break;
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "verifier",
          author: "Verifier",
          subtitle: asString(payload.evaluator_group),
          taskId,
          status: outcome === "failure" ? "failed" : "completed",
          text:
            outcome === "failure"
              ? `خروجی تسک ${taskId} را نپذیرفتم${reason ? `: ${truncate(reason, 160)}` : "."}`
              : `خروجی تسک ${taskId} را بررسی و تأیید کردم.`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "verification.skipped": {
        const taskId = asString(payload.task_id);
        const reason = asString(payload.reason);
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "system",
          author: "سیستم",
          subtitle: null,
          taskId,
          status: "info",
          text: `بررسی مستقل برای ${taskId ?? "این تسک"} انجام نشد${reason ? `: ${truncate(reason, 160)}` : "."}`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "review.gate_decided": {
        if (payload.gate_failed !== true) break;
        const reason = asString(payload.reason);
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "verifier",
          author: "Review",
          subtitle: "Unified review gate",
          taskId: null,
          status: "failed",
          text: `Review Gate اجرای مأموریت را متوقف کرد${reason ? `: ${truncate(reason, 200)}` : "."}`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "synthesis.completed": {
        const overall = asString(payload.overall_status) ?? "unknown";
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: "جمع‌بندی شواهد",
          taskId: null,
          status: "info",
          text: `جمع‌بندی شواهد ثبت شد (وضعیت: ${overall}).`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      case "mission_completed":
      case "mission_failed":
      case "mission_cancelled": {
        const errorMessage = asString(payload.error_message);
        messages.push({
          id: `evt-${event.seq}`,
          seq: event.seq,
          speaker: "supervisor",
          author: "Supervisor",
          subtitle: null,
          taskId: null,
          status: event.kind === "mission_completed" ? "completed" : event.kind === "mission_cancelled" ? "skipped" : "failed",
          text:
            event.kind === "mission_completed"
              ? "مأموریت کامل شد."
              : event.kind === "mission_cancelled"
                ? "مأموریت لغو شد."
                : `مأموریت ناموفق شد${errorMessage ? `: ${truncate(errorMessage, 200)}` : "."}`,
          at,
          modelId: null,
          durationMs: null,
          artifact: null,
        });
        break;
      }
      default:
        break;
    }
  }

  const resultDoc = asRecord(result) as ResultDocument;
  const resultTasks = new Map<string, ResultTask>();
  for (const raw of [...asArray(resultDoc.tasks), ...asArray(resultDoc.task_results)]) {
    const task = asRecord(raw) as ResultTask;
    if (typeof task.task_id === "string") resultTasks.set(task.task_id, task);
  }

  const dependentMap = new Map<string, string[]>();
  for (const seed of seeds) {
    for (const dependency of seed.dependsOn) {
      const list = dependentMap.get(dependency) ?? [];
      list.push(seed.taskId);
      dependentMap.set(dependency, list);
    }
  }

  const startedAt = parseTime(mission.started_at) ?? (status !== "queued" ? parseTime(mission.created_at) : null);
  const tasks: TimelineTask[] = seeds.map((seed) => {
    const start = started.get(seed.taskId) ?? null;
    const done = completion.get(seed.taskId) ?? null;
    const terminal = settled.get(seed.taskId) ?? null;
    const resultTask = resultTasks.get(seed.taskId) ?? null;
    const resultStatus = resultTask
      ? taskStatusFromResult(resultTask.status) ?? taskStatusFromResult(resultTask.execution_status)
      : null;
    const resultArtifact = done || !resultTask ? null : artifactFromResultTask(seed.taskId, resultTask, parseTime(mission.finished_at));
    const who = speakerForTask(seed, nodeForAgent(hierarchy, seed.agentId));

    let taskStatus: TimelineTaskStatus = "pending";
    if (start) taskStatus = "running";
    if (done) taskStatus = done.artifact.observed === "failure" ? "failed" : "completed";
    if (terminal) taskStatus = terminal.status;
    if (resultStatus && FINAL_STATUSES.has(status)) taskStatus = resultStatus;

    const endAt = done?.at ?? terminal?.at ?? null;
    let durationMs: number | null = null;
    if (done?.artifact.latencyMs !== undefined && done?.artifact.latencyMs !== null) {
      durationMs = done.artifact.latencyMs;
    } else if (resultArtifact && resultArtifact.latencyMs !== null) {
      durationMs = resultArtifact.latencyMs;
    } else if (start && endAt !== null) {
      durationMs = Math.max(0, endAt - start.at);
    } else if (start && taskStatus === "running") {
      durationMs = Math.max(0, now - start.at);
    }

    return {
      taskId: seed.taskId,
      agentId: seed.agentId,
      agentName: who.author,
      roleLabel: who.roleLabel,
      specialty: specialtyByTask.get(seed.taskId) ?? null,
      teamId: seed.teamId,
      domain: seed.domain,
      objective: seed.objective,
      capabilityId: seed.capabilityId,
      dependsOn: seed.dependsOn,
      dependents: dependentMap.get(seed.taskId) ?? [],
      delivery: seed.delivery,
      advisory: seed.advisory,
      status: taskStatus,
      startedAt: start?.at ?? null,
      settledAt: done?.at ?? (terminal?.at ?? null),
      durationMs,
      attempt: start?.attempt ?? asNumber(resultTask?.attempt),
      route: start?.route ?? done?.artifact.route ?? null,
      modelId: done?.artifact.modelId ?? null,
      channel: done?.artifact.channel ?? null,
      failureReason:
        (resultTask ? asString(resultTask.failure_reason) ?? asString(resultTask.error) : null) ??
        (done?.artifact.observed === "failure" ? done.artifact.errorCode ?? "خروجی ناموفق" : null),
      artifact: done?.artifact ?? resultArtifact,
      progress: taskStatus === "completed" ? 100 : null,
    };
  });

  const artifacts = tasks.map((task) => task.artifact).filter((artifact): artifact is TimelineArtifact => artifact !== null);
  const completedCount = tasks.filter((task) => task.status === "completed").length;
  const failedCount = tasks.filter((task) => task.status === "failed").length;
  const blockedCount = tasks.filter((task) => task.status === "blocked").length;
  const skippedCount = tasks.filter((task) => task.status === "skipped").length;
  const settledCount = completedCount + failedCount + blockedCount + skippedCount;
  const progress = tasks.length > 0 ? Math.round((settledCount / tasks.length) * 100) : null;

  const activeTasks = tasks.filter((task) => task.status === "running");
  const endForElapsed = FINAL_STATUSES.has(status) ? finishedAt : null;
  const elapsedMs =
    startedAt === null
      ? null
      : FINAL_STATUSES.has(status)
        ? endForElapsed === null
          ? null
          : Math.max(0, endForElapsed - startedAt)
        : Math.max(0, now - startedAt);

  const deliveryTasks = tasks.filter((task) => task.delivery);
  const delivered = deliveryTasks.find((task) => task.artifact !== null)?.artifact ?? null;
  const resultDeliveryText = asString(asRecord(resultDoc.final_delivery).artifact) ?? delivered?.body ?? null;
  let delivery: DeliveryState;
  if (FINAL_STATUSES.has(status) && status === "completed") {
    if (delivered) delivery = { state: "delivered", artifact: delivered, text: resultDeliveryText ?? delivered.raw };
    else if (artifacts.length > 0) delivery = { state: "not_delivered", artifact: null, text: resultDeliveryText };
    else delivery = { state: "missing_artifact", artifact: null, text: resultDeliveryText };
  } else if (delivered) {
    delivery = { state: "delivered", artifact: delivered, text: resultDeliveryText ?? delivered.raw };
  } else {
    delivery = { state: "pending", artifact: null, text: null };
  }

  const rationale = planRationale(events);
  if (rationale && !messages.some((message) => message.subtitle === truncate(rationale, 220))) {
    // No plan event carried it (older missions); keep the rationale visible on the supervisor intro.
    const intro = messages.find((message) => message.speaker === "supervisor");
    if (intro) intro.subtitle = truncate(rationale, 220);
  }

  return {
    missionId: mission.id,
    status,
    objective: mission.objective,
    startedAt,
    finishedAt,
    elapsedMs,
    tasks,
    activeTasks,
    totalCount: tasks.length,
    completedCount,
    failedCount,
    blockedCount,
    progress,
    messages,
    artifacts,
    delivery,
    advisoryReviewFailures: mission.review?.advisory_review_failures ?? 0,
    lastSeq: events.length > 0 ? events[events.length - 1].seq : 0,
    turnTokenBudget: mission.turn_token_budget ?? null,
    cliSessionId: mission.cli_session_id ?? null,
  };
}

const FINISHED_EVENT_KINDS = new Set(["mission_completed", "mission_failed", "mission_cancelled"]);
