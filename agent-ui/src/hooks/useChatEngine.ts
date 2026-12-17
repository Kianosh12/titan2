import { useCallback, useEffect, useRef, useState } from "react";
import {
  STARTER_WORKFLOW,
  STARTER_MESSAGE,
  ASSISTANT_WELCOME,
  type Conversation,
  type WorkflowStepData,
  type StepStatus,
  type HistoryEvent,
  type ConnectionRequestSnapshot,
  type ChatMessage,
} from "../data/mock";
import {
  runTeam,
  OrchestratorUnavailableError,
  OrchestratorRunFailedError,
  type OrchestrateStreamEvent,
  type TeamRunResult,
  type ConnectionRequestRef,
} from "../api/orchestrator";
import { connectionsApi } from "../api/connections";
import { sendChat } from "../api/chat";
import {
  extractToolFiles,
  extractTranscriptFiles,
  extractToolAttachments,
  candidateWorkspacePaths,
  isImagePath,
  fetchWorkspaceEntry,
  fetchAttachmentMeta,
  attachmentSrc,
  type ToolFileRef,
  type MessageAttachment,
} from "../api/file-outputs";
import { loadConversations, saveConversations } from "../data/conversation-store";
import { publishMissionStreamEnd, publishMissionStreamEvent } from "./mission-stream";

const now = () =>
  new Date().toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });

/**
 * Free chat style. The FreePi channel flattens the message roles into the CLI
 * prompt, so this rides as one system line and keeps answers in fluent Persian.
 */
const FREE_CHAT_STYLE =
  "همیشه و فقط به زبان فارسی روان و درست پاسخ بده و نگارش فارسی را رعایت کن " +
  "(نیم‌فاصله، علائم نگارشی فارسی، جمله‌های کوتاه و روشن). " +
  "اصطلاح فنی را در صورت نیاز به فارسی بنویس و شکل انگلیسی آن را داخل پرانتز بیاور. " +
  "پاسخ را از راست به چپ و بدون مقدمهٔ اضافه شروع کن.";

/**
 * The chat's own projection of a parked request. Ids, capabilities and the
 * authorization descriptor all come from the server payload unchanged; nothing
 * here invents a request or marks a connection that the backend never confirmed.
 */
function requestSnapshotFromRef(
  r: ConnectionRequestRef,
  resumeRunId: string | null,
): ConnectionRequestSnapshot {
  return {
    id: r.request_id ?? r.id,
    connector_id: r.connector_id,
    connector_label: r.connector_label,
    agent_id: r.agent_id,
    reason: r.reason,
    permissions: r.permissions,
    status: "pending",
    resumeRunId,
    ...(r.provider ? { provider: r.provider } : {}),
    ...(Array.isArray(r.required_capabilities) ? { required_capabilities: r.required_capabilities } : {}),
    ...(r.authorization ? { authorization: r.authorization } : {}),
  };
}

/** Real per-task state, mapped only from actual execution events. */
type StageState = "pending" | "running" | "completed" | "failed" | "skipped" | "waiting_for_approval" | "blocked";

interface PlanTaskInfo {
  task_id: string;
  agent_id: string;
  objective?: string;
  depends_on?: string[];
}

const AGENT_ICONS: Record<string, string> = {
  frontend_engineer: "PenLine",
  backend_engineer: "FileText",
  database_engineer: "FileText",
  software_engineer: "FileText",
  research_engineer: "Search",
  project_manager: "User",
  qa_engineer: "CircleCheck",
  security_reviewer: "CircleCheck",
  data_analyst: "Search",
  documentation_engineer: "PenLine",
};

/**
 * Builds the stage list from the real plan (planning_completed.tasks) and maps
 * each stage's state only from that task's own events. Stages are revealed
 * progressively as the plan becomes known; a task failure marks only its own
 * stage failed, a cancellation marks its own stage skipped, and either one
 * skips that task's dependents — transitively through any depth of the
 * dependency chain and regardless of plan order — never the whole run.
 * Independent tasks keep their real statuses. Future stages stay pending.
 */
export function stagesFromPlanEvents(events: HistoryEvent[]): { title: string; icon: string; state: StageState; output?: string }[] {
  const planTasks: PlanTaskInfo[] = [];
  const state = new Map<string, StageState>();
  const output = new Map<string, string>();
  const order: string[] = [];
  const agentOf = new Map<string, string>();

  const ensure = (t: PlanTaskInfo) => {
    if (!state.has(t.task_id)) {
      planTasks.push(t);
      order.push(t.task_id);
      agentOf.set(t.task_id, t.agent_id);
      state.set(t.task_id, "pending");
    }
  };

  for (const ev of events) {
    if (ev.type === "planning_completed" && Array.isArray(ev.data.tasks)) {
      for (const t of ev.data.tasks as PlanTaskInfo[]) ensure(t);
      continue;
    }
    const taskId = (ev.data?.task_id as string) ?? ev.task_id ?? null;
    if (!taskId) continue;
    if (ev.type === "task_assigned" || ev.type === "agent_started") {
      ensure({ task_id: taskId, agent_id: String(ev.data?.agent_id ?? ev.agent_id ?? "") });
      if (state.get(taskId) === "pending" || state.get(taskId) === "waiting_for_approval") state.set(taskId, "running");
      if (ev.type === "agent_started" && ev.data?.attempt && Number(ev.data.attempt) > 1) {
        output.set(taskId, `تلاش مجدد ${String(ev.data.attempt)}`);
      }
    } else if (ev.type === "task_reassigned") {
      state.set(taskId, "running");
      output.set(taskId, `واگذاری مجدد به ${String(ev.data.to_agent ?? "")}`);
    } else if (ev.type === "agent_completed") {
      state.set(taskId, "completed");
      output.set(taskId, String(ev.data.summary ?? "تکمیل شد"));
    } else if (ev.type === "task_failed") {
      state.set(taskId, "failed");
      const reason = String(ev.data?.error ?? "ناموفق");
      output.set(taskId, reason.length > 160 ? `${reason.slice(0, 160)}…` : reason);
    } else if (ev.type === "task_blocked") {
      state.set(taskId, "blocked");
      const reason = String(ev.data?.error ?? "ابزار لازم موجود نیست");
      output.set(taskId, reason.length > 160 ? `${reason.slice(0, 160)}…` : reason);
    } else if (ev.type === "task_cancelled") {
      state.set(taskId, "skipped");
    } else if (ev.type === "tool_result" && state.get(taskId) === "running") {
      output.set(taskId, `ابزار ${String(ev.data?.tool_id ?? "")}: ${String(ev.data?.status ?? "")}`);
    }
  }

  // Dependents of a failed/cancelled task are skipped, not failed. Propagate
  // to a fixed point so skipping is transitive (A failed → B skipped → C
  // skipped) and independent of the order tasks appear in the plan.
  const skipOutput = "به دلیل ناموفق بودن مرحله قبلی اجرا نشد";
  for (let changed = true; changed; ) {
    changed = false;
    for (const t of planTasks) {
      const blockedByDependency = (t.depends_on ?? []).some((dep) => {
        const depState = state.get(dep);
        return depState === "failed" || depState === "skipped";
      });
      if (!blockedByDependency) continue;
      const ownState = state.get(t.task_id);
      if (ownState === "pending" || ownState === "running") {
        state.set(t.task_id, "skipped");
        output.set(t.task_id, skipOutput);
        changed = true;
      }
    }
  }

  return order.map((taskId) => ({
    title: String(agentOf.get(taskId) ?? taskId),
    icon: AGENT_ICONS[String(agentOf.get(taskId) ?? "")] ?? "Sparkles",
    state: state.get(taskId) ?? "pending",
    output: output.get(taskId),
  }));
}

const STAGE_STATUS: Record<StageState, StepStatus> = {
  pending: "pending",
  running: "running",
  completed: "completed",
  failed: "failed",
  skipped: "skipped",
  blocked: "blocked",
  waiting_for_approval: "pending",
};

/**
 * Tools the finished run named as approval-gated but ungranted. Non-empty only
 * for a run whose final status is "blocked" because sensitive tools were not
 * allowed — the one case where an explicit one-time user prompt applies.
 */
export function blockedApprovalTools(res: TeamRunResult): string[] {
  if (res.status !== "blocked") return [];
  const tools = new Set<string>();
  for (const ev of res.events ?? []) {
    if (ev.type !== "task_blocked") continue;
    const required = ev.data?.requires_approval;
    if (Array.isArray(required)) for (const tool of required) tools.add(String(tool));
  }
  return [...tools];
}

export function runNeedsSensitiveApproval(res: TeamRunResult | undefined): boolean {
  return !!res && blockedApprovalTools(res).length > 0;
}

/** Maps real backend orchestration events onto the workflow steps. */
function stepsFromEvents(steps: WorkflowStepData[], events: HistoryEvent[]): { steps: WorkflowStepData[]; progress: number } {
  const stages = stagesFromPlanEvents(events);
  if (stages.length > 0) {
    const mapped: WorkflowStepData[] = stages.map((st, i) => ({
      id: `stage-${i}`,
      title: st.title,
      icon: st.icon,
      status: STAGE_STATUS[st.state],
      output: st.output,
    }));
    const done = mapped.filter((s) => s.status === "completed").length;
    return { steps: mapped, progress: Math.round((done / mapped.length) * 100) };
  }
  // Fallback: no plan events — keep the starter shell with honest statuses.
  const next: WorkflowStepData[] = steps.map((s) => ({ ...s, status: "pending" as const, output: undefined }));
  let toolIdx = Math.max(0, next.findIndex((s) => s.id === "s3"));
  const modelIdx = 0;
  for (const ev of events) {
    if (ev.type === "model_response" && next[modelIdx]) {
      next[modelIdx].status = "completed";
      next[modelIdx].output = `مدل ${(ev.data.model_id as string) ?? ""} تصمیم گرفت؛ فراخوانی ابزار: ${String(ev.data.tool_calls ?? 0)}`;
    }
    if (ev.type === "tool_result" && next[toolIdx]) {
      const status = String(ev.data.status);
      next[toolIdx].status = status === "ok" ? "completed" : "failed";
      next[toolIdx].output = `ابزار اجرا شد: ${status === "ok" ? "موفق" : String(ev.data.error ?? status)}`;
      if (toolIdx + 1 < next.length) toolIdx += 1;
    }
    if (ev.type === "agent_started" && next[toolIdx] && next[toolIdx].status === "pending") {
      next[toolIdx].status = "running";
    }
  }
  const done = next.filter((s) => s.status === "completed").length;
  return { steps: next, progress: Math.round((done / next.length) * 100) };
}

export function useChatEngine() {
  const [conversations, setConversations] = useState<Conversation[]>(
    () => loadConversations() ?? [{ id: "c-1", title: "گفتگوی جدید", messages: [] }],
  );
  const [activeId, setActiveId] = useState("c-1");
  const [running, setRunning] = useState(false);
  const [workflowRunning, setWorkflowRunning] = useState(false);
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  /** Set by `send`: resumes a connector-parked run with its own run id. */
  const resumeRunRef = useRef<((runId: string) => void) | null>(null);

  // History survives a refresh: messages keep file refs and image attachment
  // references (never image bytes), so the same images re-render afterwards.
  useEffect(() => {
    saveConversations(conversations);
  }, [conversations]);

  const active = conversations.find((c) => c.id === activeId) ?? conversations[0];

  const patchConversation = useCallback(
    (id: string, fn: (c: Conversation) => Conversation) => {
      setConversations((cs) => cs.map((c) => (c.id === id ? fn(c) : c)));
    },
    [],
  );

  const newChat = () => {
    const conv: Conversation = { id: `c-${Date.now()}`, title: "گفتگوی جدید", messages: [] };
    setConversations((cs) => [conv, ...cs]);
    setActiveId(conv.id);
    setHistory([]);
  };

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setWorkflowRunning(false);
    patchConversation(activeId, (c) => ({
      ...c,
      messages: c.messages.map((m) =>
        m.status === "streaming"
          ? { ...m, status: "done" as const, content: m.content || "عملیات توسط کاربر متوقف شد." }
          : m,
      ),
      workflow: c.workflow
        ? {
            ...c.workflow,
            steps: c.workflow.steps.map((s) =>
              s.status === "running" || s.status === "pending"
                ? { ...s, status: "failed" as const, output: "عملیات توسط کاربر متوقف شد." }
                : s,
            ),
          }
        : undefined,
    }));
  };

  /**
   * A chat reply (no team run) that names a real workspace image gets the same
   * Attachment Reference treatment as an agent transcript: the worker sniffs
   * the bytes and the <img> uses the signed URL, so the reply never carries
   * inline base64 and a text-only model can still show a screenshot.
   */
  const attachReplyImages = async (convId: string, messageId: string, text: string) => {
    const targets = candidateWorkspacePaths([text]).filter(isImagePath).slice(0, 5);
    if (!targets.length) return;
    const entries = await Promise.all(targets.map(async (p) => ({ p, entry: await fetchWorkspaceEntry(p) })));
    const images: MessageAttachment[] = [];
    for (const { entry } of entries) {
      const att = entry?.attachment;
      if (!att) continue;
      const src = attachmentSrc(att);
      if (src && !images.some((a) => a.path === att.path)) images.push({ ...att, src });
    }
    if (!images.length) return;
    patchConversation(convId, (c) => ({
      ...c,
      messages: c.messages.map((m) => {
        if (m.id !== messageId) return m;
        const attached = [...(m.attachments ?? [])];
        for (const img of images) {
          const i = attached.findIndex((x) => x.path === img.path);
          if (i >= 0) attached[i] = img;
          else attached.push(img);
        }
        return { ...m, attachments: attached };
      }),
    }));
  };

  const send = (text: string, asAgent: boolean, model: string | null = null) => {
    const trimmed = text.trim();
    if (!trimmed || running) return;
    const convId = activeId;
    patchConversation(convId, (c) => ({
      ...c,
      title: c.messages.length === 0 ? trimmed.slice(0, 24) : c.title,
      messages: [
        ...c.messages,
        { id: `u-${Date.now()}`, role: "user", content: trimmed, time: now() },
      ],
    }));

    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    if (!asAgent) {
      const messageId = `m-${Date.now()}`;
      patchConversation(convId, (c) => ({
        ...c,
        messages: [...c.messages, { id: messageId, role: "assistant" as const, content: "", time: now(), status: "streaming" as const }],
      }));
      const history = (conversations.find((c) => c.id === convId) ?? active).messages
        .filter((m) => m.status !== "streaming")
        .slice(-12)
        .map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), content: m.content }))
        .filter((m) => m.content.trim().length > 0);
      sendChat(
        [{ role: "system" as const, content: FREE_CHAT_STYLE }, ...history, { role: "user", content: trimmed }],
        model,
        controller.signal,
      )
        .then((res) => {
          patchConversation(convId, (c) => ({
            ...c,
            messages: c.messages.map((m) =>
              m.id === messageId ? { ...m, content: res.content, status: "done" as const } : m,
            ),
          }));
          void attachReplyImages(convId, messageId, res.content);
        })
        .catch((err) => {
          const detail = `پاسخ مدل دریافت نشد: ${err instanceof Error ? err.message : String(err)}`;
          patchConversation(convId, (c) => ({
            ...c,
            messages: c.messages.map((m) => (m.id === messageId ? { ...m, content: detail, status: "done" as const } : m)),
          }));
        })
        .finally(() => {
          setRunning(false);
          abortRef.current = null;
        });
      return;
    }

    // Agent run: the run is autonomous. The user's send click is the explicit
    // one-time grant for this run — the request carries allow_sensitive:true
    // and policy:'autonomous' from the start, so approval-gated tools such as
    // write_file execute inline and the run never parks on an approval prompt.
    // Server-side policy enforcement (Tool Execution Policy) still refuses
    // anything beyond the grant; that surfaces as a real tool error, not a
    // pause. The decision is per-run and never persisted.
    const executeAgentRun = (allowSensitive = true, resume?: { resumeRunId?: string | null; resumeResults?: TeamRunResult["task_results"] }): Promise<TeamRunResult | undefined> => {
      const messageId = `m-${Date.now()}`;
      patchConversation(convId, (c) => ({
        ...c,
        messages: [...c.messages, { id: messageId, role: "assistant" as const, content: "", time: now(), status: "streaming" as const, workflowId: "wf-1" }],
        workflow: { ...STARTER_WORKFLOW, steps: STARTER_WORKFLOW.steps.map((s) => ({ ...s, status: "pending" as const, output: undefined })), progress: 0 },
      }));

      setWorkflowRunning(true);
      const agentController = new AbortController();
      abortRef.current = agentController;

      let summaryText: string | null = null;
      let historyEvents: HistoryEvent[] = [];
      const streamEvents: HistoryEvent[] = [];
      // Map each real SSE event onto the workflow steps live, so the panel shows
      // actual plan tasks and their statuses instead of the starter shell.
      // Real ids of the run in flight, used to recover its parked connector
      // requests if the SSE stream drops before the run result arrives.
      let liveRunId: string | null = null;
      let liveMissionId: string | null = null;

      const applyStreamEvent = (ev: OrchestrateStreamEvent) => {
        streamEvents.push({
          seq: ev.seq ?? streamEvents.length,
          type: ev.type,
          at: new Date().toISOString(),
          task_id: ev.task_id ?? null,
          agent_id: ev.agent_id ?? null,
          model_id: (ev.data?.model_id as string) ?? null,
          data: ev.data ?? {},
        });
        // The stream reads the same events, so the sections it shows carry the
        // line of each real step while the run is still going.
        setHistory(streamEvents.slice());
        if (typeof ev.run_id === "string" && ev.run_id) liveRunId = ev.run_id;
        if (typeof ev.data?.mission_id === "string" && ev.data.mission_id) {
          liveMissionId = ev.data.mission_id;
        }
        patchConversation(convId, (c) => {
          const missionId =
            typeof ev.data?.mission_id === "string" && ev.data.mission_id
              ? ev.data.mission_id
              : null;
          const runId =
            typeof ev.run_id === "string" && ev.run_id ? ev.run_id : null;
          const patch: { missionId?: string; runId?: string } = {};
          if (missionId && missionId !== c.missionId) patch.missionId = missionId;
          if (runId && runId !== c.runId) patch.runId = runId;
          const next = Object.keys(patch).length > 0 ? { ...c, ...patch } : c;
          if (!next.workflow) return next;
          const { steps, progress } = stepsFromEvents(next.workflow.steps, streamEvents);
          return { ...next, workflow: { ...next.workflow, steps, progress } };
        });
        // The agent asked for a connector mid-run: the card must exist in the
        // conversation before the run result arrives, so a dropped stream does
        // not hide a real, resolvable request.
        if (ev.type === "connection_required") {
          const refs = Array.isArray(ev.data?.requests)
            ? (ev.data.requests as ConnectionRequestRef[])
            : [];
          const resumeRunId =
            typeof ev.data?.resume_run_id === "string"
              ? ev.data.resume_run_id
              : (liveRunId ?? null);
          mergeConnectionCards(
            refs.map((r) => requestSnapshotFromRef(r, resumeRunId)),
            undefined,
            messageId,
          );        }
      };
      const flushProgress = () => {
        patchConversation(convId, (c) => ({
          ...c,
          messages: c.messages.map((m) =>
            m.id === messageId
              ? { ...m, content: summaryText ?? "", status: "streaming" as const }
              : m,
          ),
        }));
      };

      // One shared finalizer so the success path and a failed run's salvaged
      // result go through exactly the same evidence/file/review handling.
      const finalizeRun = (res: TeamRunResult, failureDetail?: string) => {
        const events = ((res.events?.length ? res.events : historyEvents) ?? []) as HistoryEvent[];
        if (events.length) setHistory(events);
        // Execution evidence and reviewer verdict are reported independently:
        // a reviewer failure must not erase a real write, and must not be
        // shown as full approval either.
        const taskResults = res.task_results ?? [];
        const executed = taskResults.filter((t) => t.execution_status === "executed" || t.execution_status === "executed_and_verified");
        const review = res.review;
        let reviewNote = "";
        if (review && review.verdict !== "approved") {
          reviewNote = failureDetail
            ? `\n\n⚠ اجرای تیم ناموفق بود: ${failureDetail}`
            : `\n\n⚠ بازبینی کیفیت تأیید نشد (${review.verdict})${review.reasons?.length ? `: ${review.reasons.join("؛ ")}` : ""}`;
        } else if (failureDetail) {
          reviewNote = `\n\n⚠ اجرای تیم ناموفق بود: ${failureDetail}`;
        }
        const evidenceNote = executed.length
          ? `\n\nشواهد اجرا: ${executed.map((t) => `${t.task_id}=${t.execution_status}`).join("، ")}${review?.verdict === "approved" ? " — بازبینی تأیید شد" : ""}`
          : "";
        // Real tool payloads: file outputs come from the emitted tool events
        // (FreePi specialists execute through the registry, so each real call
        // is re-emitted with the run). The final summaries are only a fallback
        // for paths the tool events did not carry — never reconstructed from
        // model prose alone.
        const summaries = events
          .filter((e) => e.type === "agent_completed" || e.type === "run_final")
          .map((e) => String((e.data as Record<string, unknown>)?.summary ?? ""));
        const finalText = summaries.length ? summaries.join("\n") : String(res.summary ?? "");
        const extracted = extractToolFiles(events);
        let fileOutputs = extracted.length ? extracted : extractTranscriptFiles(finalText);
        // One ref per real path (the counter must equal the real, accessible
        // files): a later complete ref replaces an earlier partial/null one
        // instead of showing the same file twice with cut-off content.
        const bestByPath = new Map<string, ToolFileRef>();
        for (const ref of fileOutputs) {
          const cur = bestByPath.get(ref.path);
          if (!cur || (!cur.complete && ref.complete)) bestByPath.set(ref.path, ref);
        }
        fileOutputs = [...bestByPath.values()];
        // Refs that hold only a line range or no content get their full text
        // fetched from the real disk, so the Workspace shows the complete file.
        // A tool attachment carries the workspace path and usually no URL (the
        // bridge never signs one); those are resolved from the existing
        // attachment route instead of being dropped.
        const toolAttachments = extractToolAttachments(events).map((a) => ({ ...a, src: attachmentSrc(a) ?? "" }));
        const unresolvedAttachments = toolAttachments.filter((a) => !a.src);
        const incomplete = fileOutputs.filter((f) => !f.complete);
        const candidatePaths = candidateWorkspacePaths([...summaries, res.summary ?? ""]);
        const diskTargets = incomplete.length ? incomplete.map((f) => f.path) : candidatePaths.slice(0, 5);
        // Paths named only in prose are hints: the worker sniffs the real bytes,
        // so an image hint becomes a reference and a text hint becomes content.
        const diskFetches = diskTargets.map(async (p) => ({ p, entry: await fetchWorkspaceEntry(p) }));
        // Sign the attachments that reported only a path: the worker resolves
        // the same workspace file, so the chat can show the real image.
        const attachmentFetches = unresolvedAttachments.map(async (a) => {
          const meta = await fetchAttachmentMeta(a.path, a.run_id ?? null);
          const merged = meta ? { ...a, ...meta } : a;
          return { ...merged, src: attachmentSrc(merged) ?? "" } as MessageAttachment;
        });
        // When the CLI ran tools inside its own session there are no tool
        // payloads at all — only real paths. Fetch the actual disk content
        // for those paths (never the model's prose) so the Workspace still
        // shows what truly exists.
        void Promise.all([Promise.all(diskFetches), Promise.all(attachmentFetches)]).then(([results, signed]) => {
          const real: ToolFileRef[] = [];
          const images: MessageAttachment[] = [...toolAttachments.filter((a) => a.src), ...signed];
          for (const { p, entry } of results) {
            if (!entry) continue;
            if (entry.content !== null) {
              real.push({ callId: `disk-${p}`, toolId: "read_file", path: entry.path, content: entry.content, complete: true, partial: null, truncated: false });
            } else if (entry.attachment) {
              const src = attachmentSrc(entry.attachment);
              if (src && !images.some((a) => a.path === entry.attachment!.path)) images.push({ ...entry.attachment, src });
            }
          }
          if (!real.length && !images.length) return;
          patchConversation(convId, (c) => ({
            ...c,
            messages: c.messages.map((m) => {
              if (m.id !== messageId) return m;
              // Merge by path: completed disk refs replace their incomplete
              // originals; brand-new disk refs are appended once.
              const merged = [...(m.fileOutputs ?? [])];
              for (const ref of real) {
                const i = merged.findIndex((x) => x.path === ref.path);
                if (i >= 0) merged[i] = { ...merged[i]!, ...ref, callId: merged[i]!.callId };
                else merged.push(ref);
              }
              const attached = [...(m.attachments ?? [])];
              for (const img of images) {
                const i = attached.findIndex((x) => x.path === img.path);
                if (i >= 0) attached[i] = img;
                else attached.push(img);
              }
              return { ...m, fileOutputs: merged.length ? merged : undefined, attachments: attached.length ? attached : undefined };
            }),
          }));
        });
        const imagePaths = new Set([
          ...toolAttachments.map((a) => a.path),
          ...candidatePaths.filter(isImagePath),
        ]);
        const fileSection = fileOutputs.length || imagePaths.size
          ? "\n\n" + [
              fileOutputs.length
                ? (fileOutputs.length === 1 ? "فایل انجام‌شده:" : `${fileOutputs.length} فایل انجام‌شد:`) + " کد واقعی در ورک‌اسپیس (آیکون باکس زیر همین پیام) نمایش داده می‌شود."
                : "",
              imagePaths.size
                ? (imagePaths.size === 1 ? "تصویر واقعی:" : `${imagePaths.size} تصویر واقعی:`) + " " + [...imagePaths].join("، ") + " — از ورک‌اسپیس خوانده و زیر همین پیام نمایش داده می‌شود."
                : "",
            ].filter(Boolean).join("\n")
          : "";
        patchConversation(convId, (c) => {
          const workflow = c.workflow
            ? (() => {
                const { steps, progress } = stepsFromEvents(c.workflow.steps, events);
                return { ...c.workflow, steps, progress };
              })()
            : undefined;
          return {
            ...c,
            workflow,
            messages: c.messages.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    content: (failureDetail ?? res.summary ?? summaryText ?? "(بدون پاسخ)") + fileSection + evidenceNote + reviewNote,
                    status: "done" as const,
                    fileOutputs: fileOutputs.length ? fileOutputs : undefined,
                    attachments: toolAttachments.length ? toolAttachments : undefined,
                    executionStatus: executed.length ? executed[0]!.execution_status ?? undefined : undefined,
                    reviewVerdict: review?.verdict,
                    reviewReasons: review?.reasons,
                    workspaceNote: fileOutputs.length || imagePaths.size
                      ? undefined
                      : "اجرای Agent تمام شد اما خروجی واقعی ابزارهای فایل (write_file/read_file) در رویدادها یا خلاصهٔ نهایی یافت نشد؛ اگر فایلی ساخته شده، محتوای آن در این اجرا در دسترس نبوده و از توضیحات مدل بازسازی نمی‌شود.",
                  }
                : m,
            ),
          };
        });
        return res;
      };

      // The Mission workspace follows this same stream (one SSE read, fanned
      // out in mission-stream.ts); nothing here opens a second connection.
      let endReason: "finished" | "cancelled" | "dropped" = "finished";
      const stream = runTeam(trimmed, agentController.signal, model, (ev) => {
        const data = ev.data ?? {};
        publishMissionStreamEvent(ev);
        applyStreamEvent(ev);
        if (ev.type === "run_final") {
          const final = data as unknown as { summary?: string | null; events?: HistoryEvent[] };
          summaryText = final.summary ?? null;
          if (final.events) historyEvents = final.events;
          flushProgress();
        }
      }, { allowSensitive, ...(resume ?? {}) })
        // One shared finalizer so the success path and a failed run's salvaged
        // result go through exactly the same evidence/file/review handling.
        .then((res) => finalizeRun(res))
        .catch((err) => {
          if (agentController.signal.aborted) {
            endReason = "cancelled";
            // stop() already marked the steps and placeholder as stopped.
            return undefined;
          }
          if (err instanceof OrchestratorUnavailableError) {
            // The stream itself was lost (or aborted): the workspace refetches
            // from the API once, then reconnect handling takes over.
            endReason = err.message === "aborted" ? "cancelled" : "dropped";
            // A parked connection request outlives the socket. Ask the real
            // store for this run's pending requests and show them, so dropping
            // SSE never hides an action the user still has to take.
            if (endReason === "dropped") {
              void connectionsApi
                .listRequests(
                  {
                    ...(liveRunId ? { run_id: liveRunId } : {}),
                    ...(liveMissionId ? { mission_id: liveMissionId } : {}),
                    status: "pending",
                  },
                  agentController.signal,
                )
                .then((list) => {
                  if (!Array.isArray(list?.data) || list.data.length === 0) return;
                  mergeConnectionCards(
                    list.data.map((row) => ({
                      id: row.id,
                      connector_id: row.connector_id,
                      connector_label: row.connector_label,
                      agent_id: row.agent_id,
                      reason: row.reason,
                      permissions: row.permissions,
                      status: "pending" as const,
                      resumeRunId: row.resume_run_id ?? liveRunId,
                      ...(row.provider ? { provider: row.provider } : {}),
                      ...(row.required_capabilities
                        ? { required_capabilities: row.required_capabilities }
                        : {}),
                      ...(row.authorization ? { authorization: row.authorization } : {}),
                    })),
                  );
                })
                .catch(() => {
                  // Best effort: the run result path still delivers the cards.
                });
            }
          }
          // A failed team run still carries its final result: real file
          // outputs and per-task evidence survive a reviewer failure and must
          // reach the UI instead of collapsing into an error string.
          if (err instanceof OrchestratorRunFailedError && err.result) {
            finalizeRun(err.result, err.message);
            return undefined;
          }
          const detail =
            err instanceof OrchestratorUnavailableError
              ? err.message
              : `اجرای ارکستراسیون ناموفق بود: ${err instanceof Error ? err.message : String(err)}`;
          patchConversation(convId, (c) => ({
            ...c,
            // A dropped run marks the plan stages failed only when nothing ran yet;
            // what actually executed keeps the status stepsFromEvents mapped it to.
            workflow: c.workflow
              ? stepsFromEvents(c.workflow.steps, streamEvents).steps.every((s) => s.status === "pending")
                ? { ...c.workflow, steps: c.workflow.steps.map((s) => (s.status !== "completed" ? { ...s, status: "failed" as const, output: detail } : s)) }
                : c.workflow
              : undefined,
            messages: c.messages.map((m) => (m.id === messageId ? { ...m, content: detail, status: "done" as const } : m)),
          }));
          return undefined;
        })
        .finally(() => {
          // The run is over (finished, cancelled or dropped): the workspace
          // backfills from the API so nothing that happened is missing.
          publishMissionStreamEnd(endReason);
          setRunning(false);
          setWorkflowRunning(false);
          abortRef.current = null;
        });
      return stream;
    };

    /**
     * The run parked on connectors it does not have. One card per request goes
     * into this conversation; the run itself is not resumed until the user
     * connects (same run id) or denies (the agent is told and continues).
     * Resuming keeps the run's own grant: the run started autonomous, so the
     * resume carries the same allow_sensitive:true — connecting a service is
     * not a new security decision, and the grant was already given at send.
     */
    resumeRunRef.current = (runId: string) =>
      executeAgentRun(true, { resumeRunId: runId }).then((res) => {
        presentConnectionRequests(res);
      });

    /**
     * One card per real request id. The SSE `connection_required` event and the
     * run's final result describe the same requests, so this merges by id
     * instead of appending: a second delivery must never duplicate a card, and
     * a reload of the same run must not open a second request.
     */
    function mergeConnectionCards(
      snapshots: ConnectionRequestSnapshot[],
      text?: string,
      targetMessageId?: string,
    ) {
      if (snapshots.length === 0) return;
      patchConversation(convId, (c) => {
        const holdsCard = (m: ChatMessage) =>
          (m.connectionRequests ?? []).some((r) => snapshots.some((s) => s.id === r.id));
        const mergeInto = (m: ChatMessage): ChatMessage => {
          const existing = m.connectionRequests ?? [];
          const merged = [...existing];
          for (const snap of snapshots) {
            const at = merged.findIndex((r) => r.id === snap.id);
            if (at >= 0) merged[at] = { ...merged[at], ...snap };
            else merged.push(snap);
          }
          return { ...m, connectionRequests: merged };
        };
        const target =
          c.messages.find((m) => m.id === targetMessageId) ??
          [...c.messages].reverse().find(holdsCard);
        if (target) {
          return {
            ...c,
            messages: c.messages.map((m) => (m.id === target.id ? mergeInto(m) : m)),
          };
        }
        return {
          ...c,
          messages: [
            ...c.messages,
            {
              id: `m-conn-${Date.now()}`,
              role: "assistant" as const,
              content:
                text ??
                `برای ادامهٔ این مأموریت به اتصال ${snapshots
                  .map((r) => r.connector_label || r.provider || r.connector_id)
                  .join("، ")} نیاز است. اتصال را از کارت زیر انجام دهید؛ اجرا از همان مرحله ادامه پیدا می‌کند.`,
              time: now(),
              status: "done" as const,
              connectionRequests: snapshots,
            },
          ],
        };
      });
    }

    const presentConnectionRequests = (res: TeamRunResult | undefined) => {
      const requests = res?.connection_required?.requests ?? [];
      if (!res || res.status !== "blocked" || requests.length === 0) return false;
      const resumeRunId = res.connection_required?.resume_run_id ?? null;
      mergeConnectionCards(requests.map((r) => requestSnapshotFromRef(r, resumeRunId)));
      return true;
    };

    const askSensitiveApproval = (res: TeamRunResult | undefined) => {
      // Autonomous Agent Lite: the run already carries its grant, so a
      // blocked-on-approval result is not expected. If it still happens
      // (backend without an autonomous policy), resume the SAME run
      // automatically with the grant — no window.confirm, no user pause.
      if (!res || !runNeedsSensitiveApproval(res)) return;
      const grant = res.approval_required;
      if (grant?.resume_run_id) {
        void executeAgentRun(true, { resumeRunId: grant.resume_run_id }).then(askSensitiveApproval);
      } else {
        void executeAgentRun(true).then(askSensitiveApproval);
      }
    };

    void executeAgentRun(true).then((res) => {
      // A connector block is handled by its card, never by the approval prompt.
      if (!presentConnectionRequests(res)) askSensitiveApproval(res);
    });
  };

  const startStarterFlow = () => {
    const convId = activeId;
    patchConversation(convId, (c) => ({
      ...c,
      messages: [
        ...c.messages,
        {
          id: `m-start-${Date.now()}`,
          role: "assistant",
          content: STARTER_MESSAGE,
          time: now(),
          status: "done",
        },
      ],
    }));
  };

  /**
   * Card connected: flip that card and resume the parked run (same run id).
   */
  const handleConnectionResolved = (messageId: string, requestId: string, resumeRunId: string) => {
    const convId = activeId;
    patchConversation(convId, (c) => ({
      ...c,
      messages: c.messages.map((m) =>
        m.id === messageId && m.connectionRequests
          ? {
              ...m,
              connectionRequests: m.connectionRequests.map((r) =>
                r.id === requestId ? { ...r, status: "connected" as const, resumeRunId } : r,
              ),
            }
          : m,
      ),
    }));
    if (resumeRunRef.current) resumeRunRef.current(resumeRunId);
  };

  /**
   * Card denied: the refusal is recorded and, unless another request on the same
   * message is still pending, the SAME parked run is resumed right away, so the
   * agent that asked is told the connector is off limits and must either use an
   * allowed alternative or state the limitation. While a request is still
   * pending the message says the run continues once the other cards are
   * settled, and the resume happens on that last decision. Denying records no
   * sensitive-tool grant: the shared `resumeRunRef` resumes with
   * `allowSensitive: false`, so the parked run keeps the gate it started with.
   */
  const handleConnectionDenied = (messageId: string, requestId: string, resumeRunId?: string | null) => {
    const convId = activeId;
    // Decide from the current snapshot: setConversations runs its updater during
    // render, so the resume decision cannot come from inside it.
    const current = conversations.find((c) => c.id === convId);
    const targetMessage = current?.messages.find((m) => m.id === messageId);
    const target = targetMessage?.connectionRequests?.find((r) => r.id === requestId);
    const label = target?.connector_label || target?.connector_id || "این سرویس";
    const resumeId = resumeRunId ?? target?.resumeRunId ?? null;
    const stillPending = (targetMessage?.connectionRequests ?? []).some(
      (r) => r.id !== requestId && r.status === "pending",
    );

    patchConversation(convId, (c) => ({
      ...c,
      messages: [
        ...c.messages.map((m) =>
          m.id === messageId && m.connectionRequests
            ? {
                ...m,
                connectionRequests: m.connectionRequests.map((r) =>
                  r.id === requestId ? { ...r, status: "denied" as const } : r,
                ),
              }
            : m,
        ),
        {
          id: `m-denied-${Date.now()}`,
          role: "assistant" as const,
          content: stillPending
            ? `اتصال «${label}» رد شد. اجرا پس از تعیین تکلیف بقیهٔ کارت‌ها از همان مرحله ادامه پیدا می‌کند.`
            : `اتصال «${label}» رد شد. اجرا از همان مرحله ادامه می‌کند و ایجنت باید بدون این دسترسی مسیر مجاز دیگری انتخاب کند یا محدودیت را توضیح دهد.`,
          time: now(),
          status: "done" as const,
        },
      ],
    }));

    // Same run id, no sensitive-tool grant: the shared resume carries
    // allowSensitive: false; the orchestrator tells the agent about the refusal.
    if (!stillPending && resumeId && resumeRunRef.current) resumeRunRef.current(resumeId);
  };

  return {
    conversations,
    active,
    activeId,
    setActiveId,
    running,
    workflowRunning,
    history,
    /** Mission of the active conversation's last team run, if it had one. */
    activeMissionId: active.missionId ?? null,
    newChat,
    send,
    stop,
    handleConnectionResolved,
    handleConnectionDenied,
    startStarterFlow,
    welcome: ASSISTANT_WELCOME,
  };
}
