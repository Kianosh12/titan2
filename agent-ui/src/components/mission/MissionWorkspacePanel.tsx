import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  Database,
  GitBranch,
  ListChecks,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import type { MissionEvidence, MissionRecoveryPlan, MissionVerification } from "../../api/missions";
import { useMissionWorkspace } from "../../hooks/useMissionWorkspace";
import type { MissionWorkspace } from "../../hooks/mission-workspace";
import { attachmentSrc, fetchAttachmentMeta, type MessageAttachment } from "../../api/file-outputs";
import { AttachmentImage } from "../AttachmentImage";
import { MarkdownText } from "./MarkdownText";
import { TaskGraph } from "./TaskGraph";
import {
  activityForTask,
  activityTimeline,
  buildTaskGraph,
  clockOf,
  eventTone,
  formatDuration,
  lifecycleLabel,
  lifecycleStatus,
  missionElapsedMs,
  parseBrief,
  parsePlanTasks,
  parseSpecification,
  progressPercent,
  recoveryReasons,
  runLabel,
  runStatus,
  statusTone,
  taskDurationMs,
  taskLabel,
  verificationReasons,
} from "./mission-view";

/**
 * Phase G3 — the Mission Workspace, mounted only while the chat has a mission.
 * It sits on the existing `useChatEngine` stream (through `mission-stream.ts`)
 * and on the Phase G1 read routes; it never opens a stream of its own.
 */

const LIVE_STATES = new Set(["planning", "running", "paused", "recovering", "verifying"]);

/** One-second clock, started only while the mission is live. */
function useNow(tick: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!tick) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [tick]);
  return now;
}

export interface MissionWorkspacePanelProps {
  missionId: string;
}

export function MissionWorkspacePanel({ missionId }: MissionWorkspacePanelProps) {
  const { workspace, loading, error, refresh } = useMissionWorkspace({ missionId, followStream: false });
  const [open, setOpen] = useState(true);

  const lifecycle = lifecycleStatus(workspace);
  const run = runStatus(workspace);
  const percent = progressPercent(workspace);
  const live = lifecycle ? LIVE_STATES.has(lifecycle) : false;
  const now = useNow(live);
  const elapsed = formatDuration(missionElapsedMs(workspace, now));
  // Replay the flash only when the lifecycle status actually changes.
  const [flashKey, setFlashKey] = useState(0);
  const lastLifecycle = useRef(lifecycle);
  useEffect(() => {
    if (lifecycle !== null && lastLifecycle.current !== null && lifecycle !== lastLifecycle.current) {
      setFlashKey((key) => key + 1);
    }
    lastLifecycle.current = lifecycle;
  }, [lifecycle]);

  return (
    <section className="mission" aria-label="فضای مأموریت" data-mission={workspace.mission_id ?? missionId}>
      <header className="mission-head">
        <button
          type="button"
          className="mission-title"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
        >
          <GitBranch size={16} />
          <span>فضای مأموریت</span>
          {workspace.mission_id && (
            <code className="mission-id" dir="ltr" title={workspace.mission_id}>
              {workspace.mission_id}
            </code>
          )}
          {open ? <ChevronDown size={15} /> : <ChevronLeft size={15} />}
        </button>
        <div className="mission-head-meta">
          <StatusPill label={lifecycleLabel(lifecycle)} tone={statusTone(lifecycle)} flashKey={flashKey} />
          {run && <StatusPill label={runLabel(run)} tone={statusTone(run)} />}
          {elapsed && <span className="mission-elapsed" title="زمان سپری‌شده">⏱ {elapsed}</span>}
          {percent !== null && <span className="mission-percent">{percent.toLocaleString("fa-IR")}%</span>}
          <button type="button" className="mission-refresh" onClick={() => void refresh()} aria-label="به‌روزرسانی">
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      {percent !== null && (
        <div className="mission-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}

      {open && (
        <div className="mission-body">
          {error && (
            <p className="mission-error" role="alert">
              <AlertTriangle size={14} /> خواندن مأموریت ناموفق بود: {error.message}
            </p>
          )}
          {loading && !workspace.mission_id && <p className="mission-muted">در حال خواندن مأموریت…</p>}
          {workspace.mission_id && <WorkspaceBody workspace={workspace} />}
        </div>
      )}
    </section>
  );
}

function WorkspaceBody({ workspace }: { workspace: MissionWorkspace }) {
  const planTasks = useMemo(() => parsePlanTasks(workspace.plan), [workspace.plan]);
  const nodes = useMemo(() => buildTaskGraph(planTasks, workspace.tasks), [planTasks, workspace.tasks]);
  const specification = useMemo(() => parseSpecification(workspace.specification), [workspace.specification]);
  const brief = useMemo(() => parseBrief(workspace.brief), [workspace.brief]);
  const activity = useMemo(() => activityTimeline(workspace.events), [workspace.events]);
  const verification = workspace.verification ?? workspace.runtime?.verification ?? null;
  const recovery = workspace.recovery ?? workspace.runtime?.recovery ?? null;

  return (
    <>
      <div className="mission-overview">
        <div className="mission-objective" dir="auto">
          {workspace.objective ?? "هدف ثبت نشده"}
        </div>
        <dl className="mission-facts">
          <Fact label="تسک‌ها" value={`${workspace.counts?.tasks ?? workspace.tasks.length}`} />
          <Fact label="تلاش‌ها" value={workspace.counts ? String(workspace.counts.attempts) : "—"} />
          <Fact label="شواهد" value={workspace.counts ? String(workspace.counts.evidence) : "—"} />
          <Fact label="رویدادها" value={workspace.counts ? String(workspace.counts.events) : "—"} />
          <Fact label="نسخهٔ برنامه" value={workspace.current_versions.plan ? String(workspace.current_versions.plan) : "—"} />
        </dl>
        {workspace.runtime?.degraded && (
          <p className="mission-warn">
            <AlertTriangle size={13} /> اجرا در حالت کاهش‌یافته: {workspace.runtime.degraded_reason ?? "علت ثبت نشده"}
          </p>
        )}
        {workspace.runtime?.pause_reason && (
          <p className="mission-muted">علت توقف: {workspace.runtime.pause_reason}</p>
        )}
        {workspace.runtime?.failure_reason && (
          <p className="mission-error-text">علت شکست: {workspace.runtime.failure_reason}</p>
        )}
      </div>

      {nodes.length > 0 && (
        <Section title="گراف تسک‌ها" icon={<GitBranch size={14} />}>
          <TaskGraph nodes={nodes} />
          <TaskCards nodes={nodes} workspace={workspace} />
        </Section>
      )}

      {nodes.length === 0 && workspace.tasks.length > 0 && (
        <Section title="تسک‌ها" icon={<ListChecks size={14} />}>
          <p className="mission-muted">برنامهٔ ذخیره‌شدهٔ این مأموریت خوانده نشد؛ فقط وضعیت تسک‌ها نمایش داده می‌شود.</p>
          <ul className="mission-task-list">
            {workspace.tasks.map((task) => (
              <li key={`${task.plan_version}-${task.task_id}`} className="mission-task">
                <span className="task-id" dir="ltr">{task.task_id}</span>
                <StatusPill label={taskLabel(task.status)} tone={statusTone(task.status)} />
                <span className="mission-muted">{task.agent_id ?? task.assigned_agent ?? ""}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="فعالیت متخصص‌ها" icon={<Activity size={14} />}>
        {activity.length === 0 ? (
          <p className="mission-muted">رویدادی ثبت نشده است.</p>
        ) : (
          <ol className="mission-timeline">
            {activity.map((entry) => (
              <li key={entry.event.key} data-event={entry.event.type}>
                <span className="tl-time">{entry.time ?? ""}</span>
                <span className="tl-dot" data-tone={eventTone(entry.event)} />
                <span className="tl-body">
                  <span className="tl-label">{entry.label}</span>
                  {entry.event.task_id && <code className="tl-task" dir="ltr">{entry.event.task_id}</code>}
                  {entry.event.agent_id && <span className="tl-agent">{entry.event.agent_id}</span>}
                  {entry.detail && <span className="tl-detail" dir="auto">{entry.detail}</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section title="سند مأموریت" icon={<Database size={14} />}>
        {brief ? (
          <div className="mission-doc">
            {brief.goal && <MarkdownText content={brief.goal} />}
            <DocList title="محدودیت‌ها" items={brief.constraints} />
            <DocList title="غیرهدف‌ها" items={brief.non_goals} />
            <DocList title="نشانه‌های موفقیت" items={brief.success_signals} />
            <DocList title="فرض‌ها" items={brief.assumptions} />
            <DocList title="پرسش‌های باز" items={brief.open_questions} />
          </div>
        ) : (
          <p className="mission-muted">Brief ذخیره نشده است.</p>
        )}
        {specification && specification.requirements.length > 0 && (
          <div className="mission-spec">
            <h4>الزامات</h4>
            <ul>
              {specification.requirements.map((requirement) => (
                <li key={requirement.id}>
                  <code dir="ltr">{requirement.id}</code>
                  <span dir="auto">{requirement.statement}</span>
                  {requirement.priority && <span className="mission-muted">[{requirement.priority}]</span>}
                  {requirement.criteria.length > 0 && (
                    <ul className="mission-criteria">
                      {requirement.criteria.map((criterion) => (
                        <li key={criterion.id}>
                          <code dir="ltr">{criterion.id}</code>
                          <span dir="auto">{criterion.text}</span>
                          <span className="mission-muted">{criterion.verification}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section title="شواهد" icon={<ClipboardCheck size={14} />}>
        {workspace.evidence.length === 0 ? (
          <p className="mission-muted">شاهدی ثبت نشده است.</p>
        ) : (
          <ul className="mission-evidence">
            {workspace.evidence.map((item) => (
              <EvidenceRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </Section>

      <Section title="بررسی نهایی" icon={<ShieldCheck size={14} />}>
        <VerificationView verification={verification} />
      </Section>

      <Section title="بازیابی" icon={<RotateCcw size={14} />}>
        <RecoveryView recovery={recovery} eventPayload={workspace.recovery_event} />
      </Section>
    </>
  );
}

function TaskCards({
  nodes,
  workspace,
}: {
  nodes: ReturnType<typeof buildTaskGraph>;
  workspace: MissionWorkspace;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <ul className="mission-task-list">
      {nodes.map((node) => {
        const view = node.view;
        const running = view?.status === "running" && view.started_at && !view.finished_at;
        const duration = formatDuration(taskDurationMs(view));
        const evidence = workspace.evidence.filter((item) => item.task_id === node.task_id);
        const taskActivity = activityForTask(workspace.events, node.task_id);
        const isOpen = expanded === node.task_id;
        return (
          <li key={node.task_id} className="mission-task-card" data-task={node.task_id}>
            <div className="task-card-head">
              <code className="task-id" dir="ltr">{node.task_id}</code>
              <StatusPill label={taskLabel(view?.status ?? null)} tone={statusTone(view?.status ?? null)} />
              <span className="task-agent">{view?.assigned_agent ?? view?.agent_id ?? node.agent_id}</span>
              {duration && <span className="task-time" title={running ? "زمان سپری‌شده" : "مدت اجرا"}>{duration}</span>}
              <button
                type="button"
                className="task-expand"
                onClick={() => setExpanded(isOpen ? null : node.task_id)}
                aria-expanded={isOpen}
              >
                جزئیات
              </button>
            </div>
            {node.objective && <p className="task-objective" dir="auto">{node.objective}</p>}
            <div className="task-meta">
              {view && view.attempts > 0 && <span>تلاش: {view.attempts.toLocaleString("fa-IR")}</span>}
              {node.depends_on.length > 0 && (
                <span className="task-deps">
                  منتظر:{" "}
                  {node.depends_on.map((dep) => (
                    <code key={dep} dir="ltr">{dep}</code>
                  ))}
                </span>
              )}
              {node.required_tools.length > 0 && (
                <span className="task-tools">
                  <Wrench size={12} /> {node.required_tools.join("، ")}
                </span>
              )}
              {evidence.length > 0 && <span className="task-evidence">{evidence.length.toLocaleString("fa-IR")} شاهد</span>}
            </div>
            {view?.error && <p className="mission-error-text" dir="auto">{view.error}</p>}
            {isOpen && (
              <div className="task-detail">
                {node.acceptance_criteria.length > 0 && (
                  <div>
                    <h5>معیار پذیرش</h5>
                    <ul>
                      {node.acceptance_criteria.map((criterion) => (
                        <li key={criterion} dir="auto">{criterion}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {node.expected_output && (
                  <div>
                    <h5>خروجی مورد انتظار</h5>
                    <p dir="auto">{node.expected_output}</p>
                  </div>
                )}
                {view && view.tools_used.length > 0 && (
                  <p className="mission-muted">ابزارهای اجراشده: {view.tools_used.join("، ")}</p>
                )}
                {view?.started_at && (
                  <p className="mission-muted">
                    شروع {clockOf(view.started_at) ?? ""}
                    {view.finished_at ? ` — پایان ${clockOf(view.finished_at) ?? ""}` : running ? " — در حال اجرا" : ""}
                  </p>
                )}
                {view && view.attempt_details.length > 0 && (
                  <ol className="mission-attempts">
                    {view.attempt_details.map((attempt) => (
                      <li key={`${attempt.attempt_no}-${attempt.started_at}`}>
                        تلاش {attempt.attempt_no.toLocaleString("fa-IR")} — {taskLabel(attempt.status)}
                        {attempt.agent_id ? ` — ${attempt.agent_id}` : ""}
                        {attempt.duration_ms > 0 ? ` — ${formatDuration(attempt.duration_ms) ?? ""}` : ""}
                        {attempt.error ? ` — ${attempt.error}` : ""}
                      </li>
                    ))}
                  </ol>
                )}
                {taskActivity.length > 0 && (
                  <ol className="mission-timeline compact">
                    {taskActivity.map((entry) => (
                      <li key={entry.event.key} data-event={entry.event.type}>
                        <span className="tl-time">{entry.time ?? ""}</span>
                        <span className="tl-body">
                          <span className="tl-label">{entry.label}</span>
                          {entry.detail && <span className="tl-detail" dir="auto">{entry.detail}</span>}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EvidenceRow({ item }: { item: MissionEvidence }) {
  return (
    <li>
      <code dir="ltr">{item.criterion_id}</code>
      <span className="mission-muted">{item.kind}</span>
      <span className="mission-muted" dir="ltr">{item.task_id}</span>
      <span dir="auto">{item.detail}</span>
      <span className="mission-muted">{clockOf(item.created_at) ?? ""}</span>
      {item.artifact_path && <EvidenceArtifact path={item.artifact_path} />}
    </li>
  );
}

/**
 * The real workspace file an evidence row points at. Only the path is stored in
 * D1; the signed URL comes from the existing attachment route, and the bytes
 * stay on the workspace disk like every other attachment.
 */
function EvidenceArtifact({ path }: { path: string }) {
  const [attachment, setAttachment] = useState<MessageAttachment | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchAttachmentMeta(path).then((ref) => {
      if (cancelled || !ref) return;
      const src = attachmentSrc(ref);
      if (src) setAttachment({ ...ref, run_id: ref.run_id ?? null, src: src as string });
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return (
    <div className="mission-artifact">
      <a href={attachment?.src} target="_blank" rel="noreferrer" dir="ltr" title={path}>
        {path}
      </a>
      {attachment && <AttachmentImage attachment={attachment} />}
    </div>
  );
}

function VerificationView({ verification }: { verification: MissionVerification | null }) {
  if (!verification) return <p className="mission-muted">نتیجهٔ بررسی ذخیره نشده است.</p>;
  const reasons = verificationReasons(verification);
  return (
    <div className="mission-verification">
      <p>
        <StatusPill label={verification.ok ? "تأیید‌شده" : "رد‌شده"} tone={verification.ok ? "ok" : "err"} />
        {verification.review_verdict && <span className="mission-muted"> داوری: {verification.review_verdict}</span>}
      </p>
      <DocList title="دلایل" items={reasons} />
      <DocList title="تسک‌های الزامی ناقص" items={verification.missing_required_tasks} mono />
      <DocList title="تحویل‌دادنی‌های غایب" items={verification.missing_deliverables} />
      <DocList title="الزامات بدون پوشش" items={verification.uncovered_requirements} mono />
      <DocList title="الزامات الزامی بدون پوشش" items={verification.uncovered_must_requirements} mono />
      {verification.failed_tasks.length > 0 && (
        <ul className="mission-failed">
          {verification.failed_tasks.map((task) => (
            <li key={task.task_id}>
              <code dir="ltr">{task.task_id}</code> {taskLabel(task.status)} {task.error ? `— ${task.error}` : ""}
            </li>
          ))}
        </ul>
      )}
      {verification.criteria.length > 0 && (
        <table className="mission-table">
          <thead>
            <tr>
              <th>معیار</th>
              <th>وضعیت</th>
              <th>علت</th>
            </tr>
          </thead>
          <tbody>
            {verification.criteria.map((criterion) => (
              <tr key={criterion.criterion_id}>
                <td><code dir="ltr">{criterion.criterion_id}</code></td>
                <td>{criterion.verified ? "تأیید" : "بدون تأیید"}</td>
                <td dir="auto">{criterion.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function RecoveryView({
  recovery,
  eventPayload,
}: {
  recovery: MissionRecoveryPlan | null;
  eventPayload: Record<string, unknown> | null;
}) {
  if (!recovery) {
    if (!eventPayload) return <p className="mission-muted">بازیابی‌ای ثبت نشده است.</p>;
    const action = typeof eventPayload.action === "string" ? eventPayload.action : null;
    return <p className="mission-muted">رویداد بازیابی{action ? `: ${action}` : ""}</p>;
  }
  return (
    <div className="mission-recovery">
      <p>اقدام: <strong>{recovery.action}</strong></p>
      <DocList title="دلایل" items={recoveryReasons(recovery)} />
      {recovery.decisions.length > 0 && (
        <ul className="mission-decisions">
          {recovery.decisions.map((decision) => (
            <li key={`${decision.task_id}-${decision.action}`}>
              <code dir="ltr">{decision.task_id}</code>
              <span>{decision.action}</span>
              <span className="mission-muted">{decision.failure_kind}</span>
              {decision.reassign_to && <span className="mission-muted">→ {decision.reassign_to}</span>}
              <span dir="auto" className="mission-muted">{decision.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatusPill({ label, tone, flashKey }: { label: string; tone: string; flashKey?: number }) {
  return (
    <span
      key={flashKey}
      className={`status-pill tone-${tone}${flashKey ? " status-flash" : ""}`}
      data-flash={flashKey ?? undefined}
    >
      {label}
    </span>
  );
}

function Section({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="mission-section">
      <button type="button" className="mission-section-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {icon}
        <span>{title}</span>
        {open ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
      </button>
      {open && <div className="mission-section-body">{children}</div>}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function DocList({ title, items, mono }: { title: string; items: string[]; mono?: boolean }) {
  if (!items.length) return null;
  return (
    <div className="mission-doc-list">
      <h5>{title}</h5>
      <ul>
        {items.map((item) => (
          <li key={item} dir={mono ? "ltr" : "auto"} className={mono ? "mono" : undefined}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
