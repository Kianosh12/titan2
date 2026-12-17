import { useState } from "react";
import {
  User, Search, FileText, PenLine, CircleCheck, Sparkles,
  ChevronUp, ChevronDown, Loader2,
} from "lucide-react";
import type { Workflow, WorkflowStepData, HistoryEvent } from "../data/mock";
import { EVENT_LABEL } from "../data/mock";

const ICONS = {
  user: User, search: Search, file: FileText, pen: PenLine, check: CircleCheck, sparkles: Sparkles,
} as const;

const STATUS_LABEL: Record<WorkflowStepData["status"], string> = {
  completed: "تکمیل شد",
  running: "در حال انجام",
  pending: "در انتظار",
  failed: "ناموفق",
  skipped: "انجام نشد",
  blocked: "مسدود (ابزار لازم موجود نیست)",
};

function Step({ step }: { step: WorkflowStepData }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[step.icon as keyof typeof ICONS] ?? FileText;
  const expandable = step.status === "completed" || step.status === "failed" || step.status === "skipped" || step.status === "blocked";
  return (
    <li className={`wf-step wf-step--${step.status}`}>
      <button className="wf-step__head" onClick={() => expandable && setOpen((o) => !o)} aria-expanded={open}>
        <span className="wf-step__icon">
          {step.status === "running" ? <Loader2 size={18} className="spin" /> : <Icon size={18} strokeWidth={1.6} />}
        </span>
        <span className="wf-step__title">{step.title}</span>
        <span className="wf-step__status">{STATUS_LABEL[step.status]}</span>
        {expandable && (open ? <ChevronUp size={15} /> : <ChevronDown size={15} />)}
      </button>
      {open && (
        <div className="wf-step__body">
          <p className="wf-step__detail">{step.detail}</p>
          {step.output && <p className="wf-step__output">{step.output}</p>}
        </div>
      )}
    </li>
  );
}

export function WorkflowPanel({ workflow, running, history = [] }: { workflow: Workflow; running: boolean; history?: HistoryEvent[] }) {
  return (
    <section className="wf" aria-label="پنل اجرای ایجنت">
      <header className="wf__head">
        <span className="wf__icon"><Sparkles size={16} className={running ? "pulse" : ""} /></span>
        <h4>{workflow.title}</h4>
        {running && <span className="wf__running">در حال اجرا…</span>}
      </header>
      <div className="wf__progress" role="progressbar" aria-valuenow={workflow.progress} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${workflow.progress}%` }} className={running ? "is-running" : ""} />
      </div>
      <ul className="wf__steps">
        {workflow.steps.map((s) => (
          <Step key={s.id} step={s} />
        ))}
      </ul>
      {running && (
        <p className="wf__pending-note">
          <Loader2 size={14} className="spin" /> در حال نگارش محتوا…
        </p>
      )}
      {history.length > 0 && (
        <details className="wf__history" open={false}>
          <summary>تاریخچه اجرا ({history.length} رویداد واقعی)</summary>
          <ol className="wf__history-list">
            {history.map((ev) => (
              <li key={ev.seq} className={`wf-history wf-history--${ev.type}`}>
                <span className="wf-history__type">{EVENT_LABEL[ev.type] ?? ev.type}</span>
                <span className="wf-history__detail">
                  {ev.type === "tool_result"
                    ? `${String(ev.data.tool_id ?? "")} ${String(ev.data.status ?? "")}${ev.data.error ? ` — ${String(ev.data.error)}` : ""}`
                    : ev.type === "model_response"
                      ? `${String(ev.data.model_id ?? "")} — ابزار: ${String(ev.data.tool_calls ?? 0)}`
                      : ev.type === "agent_started"
                        ? `${String(ev.agent_id ?? "")}`
                        : ""}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
