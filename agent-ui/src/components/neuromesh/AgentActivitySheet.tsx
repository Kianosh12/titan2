/**
 * Live Activity Sheet for Agent Pro.
 *
 * The dock above the composer: one status strip (lifecycle, live clock, turn
 * budget) over a compact summary of the stream — progress, the specialists
 * running right now (or the last settled step), and the delivered file when
 * there is one. The full step-by-step stream stays inline in the conversation
 * and is never repeated here.
 */

import { ChevronDown, ChevronUp, Clock3 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { STATUS_LABELS, formatDuration, type MissionTimeline, type TimelineArtifact } from "../../lib/missionTimeline";
import { STREAM_STATUS_LABELS, buildActivityStream } from "../../lib/activityStream";
import type { NeuromeshConnection } from "../../hooks/useNeuromeshMission";
import type { NeuromeshEvent } from "../../api/neuromesh";

interface Props {
  timeline: MissionTimeline;
  events: NeuromeshEvent[];
  connection: NeuromeshConnection;
  onOpenTask: (taskId: string) => void;
  onOpenArtifact: (artifact: TimelineArtifact) => void;
}

export function AgentActivitySheet({ timeline, events, connection, onOpenTask, onOpenArtifact }: Props) {
  const running = timeline.status === "running" || timeline.status === "queued" || timeline.status === "paused";
  const [expanded, setExpanded] = useState(() => running && timeline.tasks.length > 0);
  const missionKey = timeline.missionId ?? "none";

  useEffect(() => {
    setExpanded(timeline.status === "running" || timeline.status === "queued" || timeline.status === "paused");
  }, [missionKey, timeline.status]);

  const stream = useMemo(() => buildActivityStream(timeline, events), [timeline, events]);

  if (!timeline.missionId) return null;

  const elapsed = formatDuration(timeline.elapsedMs);
  const doneCount = stream.steps.filter((step) => step.status === "done").length;
  const failedCount = stream.steps.filter((step) => step.status === "failed").length;
  const active = stream.steps.filter((step) => step.status === "running");
  const settled = [...stream.steps].reverse().find((step) => step.status === "done" || step.status === "failed") ?? null;
  const rows = active.length > 0 ? active : settled ? [settled] : [];
  const focusFile =
    active.length === 0 && settled
      ? settled.artifacts[0] ?? (settled.key === "delivery" ? timeline.delivery?.artifact ?? null : null)
      : null;

  return (
    <section className={`las las--${timeline.status}`} aria-label="وضعیت زنده اجرای Agent Pro">
      <button
        type="button"
        className="las__head"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-controls="agent-activity-body"
      >
        <span className={`las__dot las__dot--${timeline.status}`} aria-hidden="true" />
        <span className="las__title">Agent Pro</span>
        <span className="las__status">{STATUS_LABELS[timeline.status]}</span>
        {connection === "reconnecting" && <span className="las__reconnect">اتصال دوباره…</span>}
        <span className="las__clock">
          <Clock3 size={13} aria-hidden="true" />
          <span className="las__clock-value" dir="ltr">{elapsed}</span>
        </span>
        {timeline.turnTokenBudget !== null && (
          <span className="las__budget" dir="ltr" title="سقف توکن هر Turn">
            {timeline.turnTokenBudget.toLocaleString("en-US")}
          </span>
        )}
        {expanded ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronUp size={15} aria-hidden="true" />}
      </button>

      {expanded && (
        <div className="las__body" id="agent-activity-body">
          <p className="las__progress">
            <span>{`${doneCount.toLocaleString("fa-IR")} از ${stream.steps.length.toLocaleString("fa-IR")} مرحله تکمیل شد`}</span>
            {failedCount > 0 && <span className="las__progress-failed">{`${failedCount.toLocaleString("fa-IR")} مرحله ناموفق`}</span>}
          </p>
          {rows.map((step) => (
            <div key={step.key} className={`las__focus las__focus--${step.status}`}>
              <div className="las__focus-main">
                {step.taskId ? (
                  <button type="button" className="las__focus-title las__focus-title--action" onClick={() => onOpenTask(step.taskId as string)}>
                    {step.title}
                  </button>
                ) : (
                  <span className="las__focus-title">{step.title}</span>
                )}
                {step.subtitle && <span className="las__focus-note">{step.subtitle}</span>}
              </div>
              <span className={`las__focus-state las__focus-state--${step.status}`}>{STREAM_STATUS_LABELS[step.status]}</span>
            </div>
          ))}
          {focusFile && (
            <button type="button" className="las__focus-file" onClick={() => onOpenArtifact(focusFile)}>
              <span className="las__focus-file-name">{focusFile.filename}</span>
              <span className="las__focus-file-size">{focusFile.chars.toLocaleString("fa-IR")} نویسه</span>
            </button>
          )}
          <p className="las__hint">جریان کامل فعالیت با جزئیات هر مرحله در گفتگو بالا است.</p>
        </div>
      )}
    </section>
  );
}
