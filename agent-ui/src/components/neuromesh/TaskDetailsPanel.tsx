/**
 * Task detail drawer: the full assignment, timestamps, dependencies, real
 * output and stop reasons for one specialist task.
 */

import { FileText, GitBranch, Timer, X } from "lucide-react";
import { useEffect } from "react";
import { STATUS_LABELS, formatClock, formatDuration, type TimelineArtifact, type TimelineTask } from "../../lib/missionTimeline";

interface Props {
  task: TimelineTask | null;
  tasks: TimelineTask[];
  onClose: () => void;
  onOpenArtifact: (artifact: TimelineArtifact) => void;
}

export function TaskDetailsPanel({ task, tasks, onClose, onOpenArtifact }: Props) {
  useEffect(() => {
    if (!task) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, onClose]);

  if (!task) return null;

  const nameOf = (taskId: string) => tasks.find((entry) => entry.taskId === taskId)?.agentName ?? taskId;
  const objectiveOf = (taskId: string) => tasks.find((entry) => entry.taskId === taskId)?.objective ?? null;

  return (
    <div className="task-drawer" role="dialog" aria-modal="true" aria-label={`جزئیات تسک ${task.agentName}`} onClick={onClose}>
      <aside className="task-drawer__panel" onClick={(event) => event.stopPropagation()}>
        <header className="task-drawer__head">
          <div>
            <span className="task-drawer__eyebrow">{task.specialty ? `${task.specialty} · ${task.domain}` : task.roleLabel || task.domain}</span>
            <h2>{task.agentName}</h2>
            <span className={`task-drawer__state task-drawer__state--${task.status}`}>{STATUS_LABELS[task.status]}</span>
          </div>
          <button type="button" className="task-drawer__close" onClick={onClose} aria-label="بستن جزئیات تسک">
            <X size={18} />
          </button>
        </header>

        <div className="task-drawer__body">
          <section>
            <h3>مأموریت واگذارشده</h3>
            <p className="task-drawer__objective">{task.objective ?? "شرح تسک در رویدادها ثبت نشده است."}</p>
          </section>

          <section>
            <h3>
              <Timer size={15} aria-hidden="true" /> زمان‌بندی
            </h3>
            <dl className="task-drawer__facts">
              <dt>شروع</dt>
              <dd dir="ltr">{formatClock(task.startedAt)}</dd>
              <dt>پایان</dt>
              <dd dir="ltr">{task.settledAt !== null ? formatClock(task.settledAt) : task.status === "running" ? "در حال اجرا" : "نامشخص"}</dd>
              <dt>مدت</dt>
              <dd dir="ltr">{formatDuration(task.durationMs)}</dd>
              <dt>تلاش</dt>
              <dd dir="ltr">{task.attempt ?? "—"}</dd>
              <dt>مسیر مدل</dt>
              <dd dir="ltr">{task.route ?? "نامشخص"}</dd>
              <dt>مدل واقعی</dt>
              <dd dir="ltr">{task.modelId ?? "پس از تحویل ثبت می‌شود"}</dd>
              {task.specialty && (
                <>
                  <dt>تخصص</dt>
                  <dd>{task.specialty}</dd>
                </>
              )}
              <dt>تیم</dt>
              <dd dir="ltr">{task.teamId ?? task.domain}</dd>
              {task.channel && (
                <>
                  <dt>کانال</dt>
                  <dd dir="ltr">{task.channel}</dd>
                </>
              )}
            </dl>
          </section>

          {(task.dependsOn.length > 0 || task.dependents.length > 0) && (
            <section>
              <h3>
                <GitBranch size={15} aria-hidden="true" /> وابستگی و تحویل
              </h3>
              <ul className="task-drawer__links">
                {task.dependsOn.map((dependency) => (
                  <li key={`dep-${dependency}`}>
                    <span>دریافت از</span>
                    <strong>{nameOf(dependency)}</strong>
                    {objectiveOf(dependency) && <small>{objectiveOf(dependency)}</small>}
                  </li>
                ))}
                {task.dependents.map((dependent) => (
                  <li key={`next-${dependent}`}>
                    <span>تحویل به</span>
                    <strong>{nameOf(dependent)}</strong>
                    {objectiveOf(dependent) && <small>{objectiveOf(dependent)}</small>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {task.failureReason && (
            <section>
              <h3>دلیل توقف</h3>
              <p className="task-drawer__failure">{task.failureReason}</p>
            </section>
          )}

          <section>
            <h3>
              <FileText size={15} aria-hidden="true" /> خروجی واقعی
            </h3>
            {task.artifact ? (
              <div className="task-drawer__artifact">
                <div>
                  <strong dir="ltr">{task.artifact.filename}</strong>
                  <span dir="ltr">
                    {task.artifact.chars} chars
                    {task.artifact.sha256 ? ` · ${task.artifact.sha256.slice(0, 10)}…` : ""}
                  </span>
                  {task.delivery && <span className="task-drawer__final">تحویل نهایی</span>}
                </div>
                <button type="button" className="nm-btn" onClick={() => onOpenArtifact(task.artifact as TimelineArtifact)}>
                  باز کردن خروجی
                </button>
              </div>
            ) : (
              <p className="nm-muted">
                {task.status === "running"
                  ? "خروجی هنوز تولید نشده است."
                  : task.status === "pending"
                    ? "این تسک هنوز شروع نشده است."
                    : "خروجی فایلی برای این تسک ثبت نشده است."}
              </p>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
