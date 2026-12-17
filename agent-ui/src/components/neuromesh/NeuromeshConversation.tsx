/**
 * Agent Pro surface: the real NeuroMesh mission as a live conversation.
 *
 * Every message, timer and status comes from the persisted mission projection
 * (`buildMissionTimeline`): nothing is scripted, no model name is invented and
 * no percentage is faked. The raw event log stays available in a collapsed
 * audit section so a rejected contract or review is never silently dropped.
 */

import { Activity, FileText, Network, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { NeuromeshController } from "../../hooks/useNeuromeshMission";
import { useNowTick } from "../../hooks/useNowTick";
import { missionIsTerminal } from "../../api/neuromesh";
import { fetchTree, readWorkspaceFile } from "../../api/workspace";
import {
  SPEAKER_LABELS,
  STATUS_LABELS,
  buildMissionTimeline,
  formatClock,
  formatDuration,
  type TimelineArtifact,
  type TimelineMessage,
} from "../../lib/missionTimeline";
import { artifactFromFile, buildActivityStream, type StreamFileRef } from "../../lib/activityStream";
import { ActivityStream } from "./ActivityStream";
import { ArtifactViewer, artifactKindLabel } from "./ArtifactViewer";
import { TaskDetailsPanel } from "./TaskDetailsPanel";
import { StartScreen } from "../StartScreen";
import { TwinOrbit } from "../TwinOrbit";

const EVENT_LABELS: Record<string, string> = {
  mission_created: "مأموریت ایجاد شد",
  mission_started: "اجرای مأموریت آغاز شد",
  mission_completed: "مأموریت کامل شد",
  mission_failed: "مأموریت ناموفق شد",
  mission_cancelled: "مأموریت لغو شد",
  mission_paused: "مأموریت متوقف شد",
  mission_approval_required: "مأموریت منتظر تأیید ابزار حساس",
  mission_resumed: "مأموریت ادامه یافت",
  mission_status_changed: "تغییر وضعیت مأموریت",
  "task.started": "تسک آغاز شد",
  task_failed: "شکست وظیفه",
  "artifact.produced": "خروجی تولید شد",
  "artifact.propagated": "خروجی به وظیفه بعد رسید",
  "negotiation.committed": "توافق بین تیم‌ها ثبت شد",
  "mission.model_assignment": "تخصیص مدل ثبت شد",
  execution_resolved: "مسیر مدل‌ها تعیین شد",
  "agent.turn": "نوبت مدل",
  tool_call: "فراخوان ابزار",
  tool_result: "نتیجه ابزار",
  "mesh.published": "پیام هماهنگی NeuroMesh",
  "mesh.evidence_recorded": "شاهد هماهنگی ثبت شد",
  "cognition.cycle.started": "چرخه شناخت آغاز شد",
  "cognition.cycle.completed": "چرخه شناخت کامل شد",
  "review.gate_decided": "دروازه بازبینی تصمیم گرفت",
  "verification.completed": "اعتبارسنجی انجام شد",
};

const MISSION_FILE_EXTENSIONS = /\.(html?|css|js|mjs|json|md|txt|csv|svg|png|jpe?g|webp|pdf)$/i;


function eventSummary(event: NeuromeshController["events"][number]): string {
  const payload = event.payload as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["task_id", "agent", "route", "role", "reason", "message"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) parts.push(value.trim());
  }
  return parts.join(" · ");
}

function when(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

interface Props {
  controller: NeuromeshController;
  onOpenExplorer: () => void;
}

function MessageCard({
  message,
  onOpenTask,
  onOpenArtifact,
}: {
  message: TimelineMessage;
  onOpenTask: (taskId: string) => void;
  onOpenArtifact: (artifact: TimelineArtifact) => void;
}) {
  return (
    <article className={`nm-msg nm-msg--${message.speaker}`} data-status={message.status} data-testid={`nm-msg-${message.id}`}>
      <header className="nm-msg__head">
        <span className="nm-msg__who">
          <strong>{message.author}</strong>
          <span className="nm-msg__role">{message.subtitle ?? SPEAKER_LABELS[message.speaker]}</span>
        </span>
        {message.taskId && (
          <button
            type="button"
            className="nm-msg__task"
            dir="ltr"
            onClick={() => onOpenTask(message.taskId as string)}
            title="جزئیات تسک"
          >
            {message.taskId}
          </button>
        )}
        {message.status !== "info" && (
          <span className={`nm-msg__state nm-msg__state--${message.status}`}>{STATUS_LABELS[message.status]}</span>
        )}
      </header>
      <p className="nm-msg__text">{message.text}</p>
      <footer className="nm-msg__meta">
        {message.at !== null && <span dir="ltr">{formatClock(message.at)}</span>}
        {message.durationMs !== null && (
          <span>
            مدت: <span dir="ltr">{formatDuration(message.durationMs)}</span>
          </span>
        )}
        {message.modelId && <span className="nm-msg__model" dir="ltr">{message.modelId}</span>}
      </footer>
      {message.artifact && (
        <button type="button" className="nm-artifact-chip" onClick={() => onOpenArtifact(message.artifact as TimelineArtifact)}>
          <FileText size={14} aria-hidden="true" />
          <span dir="ltr">{message.artifact.filename}</span>
          <span className="nm-artifact-chip__kind">{artifactKindLabel(message.artifact)}</span>
          <span className="nm-artifact-chip__size" dir="ltr">{message.artifact.chars} chars</span>
        </button>
      )}
    </article>
  );
}

export function NeuromeshConversation({ controller, onOpenExplorer }: Props) {
  const { mission, events, hierarchy, result, connection, error } = controller;
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [openArtifact, setOpenArtifact] = useState<TimelineArtifact | null>(null);

  const live = mission !== null && !missionIsTerminal(mission);
  const now = useNowTick(live);
  const timeline = useMemo(
    () => buildMissionTimeline({ mission, events, hierarchy, result, now }),
    [mission, events, hierarchy, result, now],
  );

  const approval = controller.approval;
  const openTask = openTaskId ? timeline.tasks.find((task) => task.taskId === openTaskId) ?? null : null;

  const transcript = useMemo(
    // Supervisor analysis/plan notes live inside the activity stream now; only
    // operational system notes (pause, resume, failures) stay in the transcript.
    () => timeline.messages.filter((message) => message.speaker === "system"),
    [timeline.messages],
  );

  /** The persisted log, once: a replay that repeats a seq never doubles a row. */
  const rawEvents = useMemo(() => {
    const seen = new Set<number>();
    return events.filter((event) => {
      if (seen.has(event.seq)) return false;
      seen.add(event.seq);
      return true;
    });
  }, [events]);

  const [missionFiles, setMissionFiles] = useState<StreamFileRef[]>([]);
  const missionId = mission?.id ?? null;
  const missionState = mission?.status ?? null;
  useEffect(() => {
    if (!missionId) {
      setMissionFiles([]);
      return;
    }
    let cancelled = false;
    void fetchTree(`missions/${missionId}`, 2)
      .then((tree) => {
        if (cancelled) return;
        const files = tree.entries
          .filter((entry) => !entry.dir && MISSION_FILE_EXTENSIONS.test(entry.name))
          .map((entry) => ({ path: entry.path, name: entry.name, size: entry.size }));
        setMissionFiles(files);
      })
      .catch(() => {
        if (!cancelled) setMissionFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [missionId, missionState]);

  const stream = useMemo(
    () => buildActivityStream(timeline, events, missionFiles.length),
    [timeline, events, missionFiles],
  );

  const openMissionFile = async (file: StreamFileRef): Promise<void> => {
    try {
      const read = await readWorkspaceFile(file.path);
      setOpenArtifact(artifactFromFile(file.path, read.content ?? ""));
    } catch {
      setOpenArtifact(null);
    }
  };

  return (
    <section className="nm-shell" aria-label="ایجنت حرفه‌ای — NeuroMesh">
      <header className="nm-head">
        <div className="nm-head__actions">
          {connection === "streaming" && <span className="nm-live"><Activity size={14} /> زنده</span>}
          {connection === "reconnecting" && <span className="nm-live nm-live--warn"><RefreshCw size={14} /> اتصال دوباره</span>}
          {/* Pause/Resume/Cancel live only in the composer send/stop button (designed UX):
              the header keeps no mission controls; the API (`controlMission`) still supports them. */}
          <button className="nm-btn" onClick={onOpenExplorer} disabled={!mission} aria-label="کاوشگر NeuroMesh">
            <Network size={16} /> کاوشگر
          </button>
        </div>
      </header>

      {error && <p className="nm-error" role="alert">{error}</p>}

      {!mission && !error && <StartScreen />}

      {mission && (
        <>
          <div className="nm-objective">
            <span className="nm-objective__label">هدف</span>
            <p>{mission.objective}</p>
          </div>

          {mission.error && (
            <p className="nm-error" role="alert">{mission.error.code}: {mission.error.message}</p>
          )}

          {approval.pending && (
            <section className="nm-approval" aria-label="تأیید ابزار حساس" data-testid="nm-approval">
              <header className="nm-approval__head">
                <ShieldAlert size={18} aria-hidden="true" />
                <strong>این اجرا پیش از استفاده از ابزار حساس منتظر تأیید شماست</strong>
              </header>
              <p className="nm-approval__reason">{approval.pending.reason}</p>
              <div className="nm-approval__tools">
                <span className="nm-approval__label">ابزارهای درخواستی</span>
                <ul>
                  {approval.pending.tools.map((tool) => (
                    <li key={tool} dir="ltr">
                      <code>{tool}</code>
                    </li>
                  ))}
                </ul>
              </div>
              <dl className="nm-approval__meta">
                <div>
                  <dt>شناسهٔ تأیید</dt>
                  <dd dir="ltr">{approval.pending.approval_id}</dd>
                </div>
                <div>
                  <dt>اجرای منتظر</dt>
                  <dd dir="ltr">{approval.pending.run_id}</dd>
                </div>
              </dl>
              {approval.error && (
                <p className="nm-error" role="alert">
                  {approval.error}
                </p>
              )}
              <div className="nm-approval__actions">
                <button
                  type="button"
                  className="nm-btn nm-btn--primary"
                  onClick={() => void controller.grantApproval()}
                  disabled={approval.state !== "idle"}
                >
                  {approval.state === "granting" ? "در حال ثبت اجازه…" : "اجازه بده و همین اجرا را ادامه بده"}
                </button>
                <button
                  type="button"
                  className="nm-btn nm-btn--danger"
                  onClick={() => void controller.rejectApproval()}
                  disabled={approval.state !== "idle"}
                >
                  {approval.state === "rejecting" ? "در حال ثبت رد…" : "رد کن"}
                </button>
              </div>
              <p className="nm-approval__note">
                اجازه فقط برای همین ابزارها ثبت می‌شود و همان اجرای متوقف‌شده ادامه پیدا می‌کند؛ رد کردن، مأموریت را لغوشده ثبت می‌کند.
              </p>
            </section>
          )}

          <div className="nm-thread" aria-live="polite" aria-label="جریان گفتگوی مأموریت">
            <ActivityStream
              stream={stream}
              onOpenArtifact={setOpenArtifact}
              onOpenTask={setOpenTaskId}
              files={missionFiles}
              onOpenFile={(file) => void openMissionFile(file)}
            />

            {transcript.length > 0 && (
              <div className="nm-transcript">
                {transcript.map((message) => (
                  <MessageCard key={message.id} message={message} onOpenTask={setOpenTaskId} onOpenArtifact={setOpenArtifact} />
                ))}
              </div>
            )}

            {live && mission.status !== "paused" && !approval.pending && (
              <div className="nm-wait" data-testid="nm-waiting">
                <TwinOrbit duration="1.1s" />
              </div>
            )}
          </div>

          <details className="nm-audit">
            <summary>جزئیات اجرا و رویدادهای ذخیره‌شده <span className="nm-muted">({rawEvents.length})</span></summary>

            <div className="nm-grid">
              <section className="nm-card">
                <h3>مسیر نقش‌ها</h3>
                {Object.keys(mission.execution.resolution?.roles ?? {}).length === 0 ? (
                  <p className="nm-muted">هنوز تعیین نشده است.</p>
                ) : (
                  <ul className="nm-roles">
                    {Object.entries(mission.execution.resolution?.roles ?? {}).map(([role, resolved]) => (
                      <li key={role}>
                        <span className="nm-role-name">{role}</span>
                        <code>{resolved.route ?? "—"}</code>
                        <span className="nm-muted">{resolved.route_source ?? ""}</span>
                        {resolved.analysis_level && <span className="nm-tag">{resolved.analysis_level}</span>}
                        {(resolved.analysis?.unsupported ?? []).length > 0 && (
                          <span className="nm-muted">بدون پشتیبانی: {(resolved.analysis?.unsupported ?? []).join(", ")}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="nm-card">
                <h3>وضعیت</h3>
                <dl className="nm-facts">
                  <dt>حالت</dt><dd>{mission.execution.mode ?? "pro"}</dd>
                  <dt>سیاست</dt><dd>{mission.execution.configuration?.policy ?? "manual"}</dd>
                  <dt>دامنه‌ها</dt><dd>{mission.domains.length > 0 ? mission.domains.join("، ") : "—"}</dd>
                  <dt>گره‌های تیم</dt><dd>{hierarchy ? `${hierarchy.nodes.length} گره، ${hierarchy.edges.length} یال` : "در انتظار"}</dd>
                  <dt>نوع مدل</dt><dd>{mission.model_route}</dd>
                </dl>
              </section>
            </div>

            <section className="nm-card nm-events-card">
              <h3><Activity size={16} /> رویدادهای ذخیره‌شده <span className="nm-muted">({rawEvents.length})</span></h3>
              {rawEvents.length === 0 ? (
                <p className="nm-muted">هنوز رویدادی ثبت نشده است.</p>
              ) : (
                <ol className="nm-events">
                  {rawEvents.map((event) => (
                    <li key={event.seq} className={`nm-event nm-event--${event.kind}`}>
                      <span className="nm-event__time">{when(event.created_at)}</span>
                      <span className="nm-event__label">{EVENT_LABELS[event.kind] ?? event.kind}</span>
                      <span className="nm-event__detail">{eventSummary(event)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </details>
        </>
      )}

      {mission && (
        <p className="nm-footnote">
          <ShieldCheck size={14} /> اجرا فقط روی میزبان مأموریت؛ حالت سبک و گفتگو از این‌جا تغییر نمی‌کنند.
        </p>
      )}

      <TaskDetailsPanel task={openTask} tasks={timeline.tasks} onClose={() => setOpenTaskId(null)} onOpenArtifact={setOpenArtifact} />
      <ArtifactViewer artifact={openArtifact} onClose={() => setOpenArtifact(null)} />
    </section>
  );
}
