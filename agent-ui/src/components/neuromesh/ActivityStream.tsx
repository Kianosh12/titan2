/**
 * The mission work flow as one inline activity stream: the shape of the
 * reference (icon + bold title + status at the inline end, a details toggle
 * under the title, hairline-separated bullets), fed only by the projected
 * mission state. No cards, no nested frames, no invented percentages.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  FileCode2,
  FileText,
  Globe,
  ListChecks,
  Network,
  PackageCheck,
  PencilLine,
  PenLine,
  Search,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  UserRound,
} from "lucide-react";
import type { TimelineArtifact } from "../../lib/missionTimeline";
import {
  STREAM_STATUS_LABELS,
  stepDuration,
  type ActivityStreamModel,
  type StreamFileRef,
  type StreamIcon,
  type StreamLine,
  type StreamStep,
} from "../../lib/activityStream";

const ICONS: Record<StreamIcon, typeof UserRound> = {
  analysis: UserRound,
  plan: ListChecks,
  search: Search,
  file: FileText,
  pen: PenLine,
  terminal: SquareTerminal,
  review: ShieldCheck,
  delivery: PackageCheck,
  mesh: Network,
  globe: Globe,
};

const faNumber = (value: number): string => value.toLocaleString("fa-IR");

interface Props {
  stream: ActivityStreamModel;
  onOpenArtifact: (artifact: TimelineArtifact) => void;
  onOpenTask?: (taskId: string) => void;
  files?: StreamFileRef[];
  onOpenFile?: (file: StreamFileRef) => void;
  /** Compact rows for the dock above the composer. */
  compact?: boolean;
}

/**
 * The one live event of a running section. A new event pushes the previous one
 * up and out while the new one slides in from below (ticker style), so the row
 * reads as one auto-scrolling line instead of a growing list.
 */
function LiveLine({ line, fallback }: { line: StreamLine; fallback: typeof UserRound }) {
  const [shown, setShown] = useState(line);
  const [leaving, setLeaving] = useState<StreamLine | null>(null);
  if (shown.id !== line.id || shown.text !== line.text) {
    setLeaving(shown);
    setShown(line);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), 320);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  const Item = ({ value, out }: { value: StreamLine; out: boolean }) => {
    const ItemIcon = value.icon ? ICONS[value.icon] : fallback;
    return (
      <p className={out ? "stream__live-item stream__live-item--out" : "stream__live-item"}>
        <ItemIcon size={12} strokeWidth={1.8} aria-hidden />
        <span>{value.text}</span>
      </p>
    );
  };
  return (
    <div className="stream__live" aria-live="polite">
      {leaving ? <Item key={`out:${leaving.id}`} value={leaving} out /> : null}
      <Item key={shown.id} value={shown} out={false} />
    </div>
  );
}

function filesOf(step: StreamStep, files: StreamFileRef[]): StreamFileRef[] {
  if (step.key !== "delivery" || files.length === 0) return [];
  return files;
}

export function ActivityStream({ stream, onOpenArtifact, onOpenTask, files = [], onOpenFile, compact = false }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const openOf = (step: StreamStep): boolean => overrides[step.key] ?? false;
  const toggle = (step: StreamStep): void => setOverrides((current) => ({ ...current, [step.key]: !openOf(step) }));
  const steps = useMemo(() => (compact ? stream.steps.filter((step) => step.status !== "skipped") : stream.steps), [stream.steps, compact]);

  return (
    <section className="stream" dir="rtl" aria-label="جریان فعالیت مأموریت">
      <header className="stream__head">
        <span className="stream__head-mark">
          <PencilLine size={16} aria-hidden />
          <h3 className="stream__head-title">{stream.title}</h3>
        </span>
        <button
          type="button"
          className="stream__head-toggle"
          aria-expanded={!collapsed}
          aria-controls="stream-steps"
          onClick={() => setCollapsed((value) => !value)}
        >
          <Sparkles size={14} aria-hidden />
          <span>فعالیت ایجنت</span>
          {collapsed ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />}
        </button>
      </header>

      {!collapsed && (
        <ol className="stream__list" id="stream-steps">
          {steps.map((step) => {
            const Icon = ICONS[step.icon];
            const open = openOf(step);
            const detailCount = step.lines.length;
            const live = !open && step.status === "running" && detailCount > 0 ? step.lines[detailCount - 1] : null;
            const duration = stepDuration(step);
            const stepFiles = filesOf(step, files);
            return (
              <li key={step.key} className={`stream__step stream__step--${step.status}`}>
                <span className="stream__icon" aria-hidden>
                  <Icon size={17} strokeWidth={1.7} />
                </span>
                <div className="stream__main">
                  <div className="stream__row">
                    {step.taskId && onOpenTask ? (
                      <button type="button" className="stream__title stream__title--action" onClick={() => onOpenTask(step.taskId as string)}>
                        {step.title}
                      </button>
                    ) : (
                      <p className="stream__title">{step.title}</p>
                    )}
                    <span className="stream__status">{STREAM_STATUS_LABELS[step.status]}</span>
                  </div>
                  {(step.subtitle || duration) && (
                    <p className="stream__subtitle">
                      {step.subtitle}
                      {step.subtitle && duration ? " · " : null}
                      {duration ? <span className="stream__duration" dir="ltr">{duration}</span> : null}
                    </p>
                  )}
                  {live && <LiveLine key={step.key} line={live} fallback={Icon} />}
                  {(detailCount > 0 || step.artifacts.length > 0 || stepFiles.length > 0) && (
                    <button type="button" className="stream__more" aria-expanded={open} onClick={() => toggle(step)}>
                      {open ? "پنهان‌سازی جزئیات" : "نمایش جزئیات"}
                      {open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
                    </button>
                  )}
                  {open && detailCount > 0 && (
                    <div className="stream__details">
                      <ul className="stream__lines">
                        {step.lines.map((line) => {
                          const LineIcon = line.icon ? ICONS[line.icon] : null;
                          return (
                            <li key={line.id} className={`stream__line stream__line--${line.tone}${LineIcon ? " stream__line--tool" : ""}`}>
                              {LineIcon ? (
                                <span className="stream__line-icon" aria-hidden>
                                  <LineIcon size={12} strokeWidth={1.8} />
                                </span>
                              ) : (
                                <span className="stream__dot" aria-hidden />
                              )}
                              <span>{line.text}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                  {(step.artifacts.length > 0 || stepFiles.length > 0) && (
                    <div className="stream__files">
                      {step.artifacts.map((artifact) => (
                        <button
                          key={`artifact:${artifact.taskId}:${artifact.filename}`}
                          type="button"
                          className="stream__file"
                          onClick={() => onOpenArtifact(artifact)}
                        >
                          <FileCode2 size={13} aria-hidden />
                          <span className="stream__file-name" dir="ltr">
                            {artifact.filename}
                          </span>
                          <span className="stream__file-size">{faNumber(artifact.chars)} نویسه</span>
                        </button>
                      ))}
                      {stepFiles.map((file) => (
                        <button key={`file:${file.path}`} type="button" className="stream__file" onClick={() => onOpenFile?.(file)}>
                          <FileCode2 size={13} aria-hidden />
                          <span className="stream__file-name" dir="ltr">
                            {file.name}
                          </span>
                          {file.size !== null && <span className="stream__file-size">{faNumber(file.size)} بایت</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {!collapsed && stream.steps.length === 0 && (
        <p className="stream__empty">هنوز رویدادی برای این مأموریت ثبت نشده است.</p>
      )}
    </section>
  );
}
