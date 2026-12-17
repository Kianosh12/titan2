import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, MonitorSmartphone, Play, RefreshCw, Square, X } from "lucide-react";
import {
  runtimeApi,
  type ExecResult,
  type ExecState,
  type ProcessEntry,
  type RuntimeAgent,
  type RuntimeStatus,
} from "../api/runtime";
import { Spinner } from "../workspace/ui";
import "./runtime.css";

type Tab = "status" | "terminal" | "processes";

type RunState = ExecState;

interface Run {
  key: string;
  id: string | null;
  command: string;
  state: RunState | "failed";
  stdout: string;
  stderr: string;
  exit_code: number | null;
  truncated: boolean;
  error?: string;
}

const TAB_LABEL: Record<Tab, string> = {
  status: "وضعیت",
  terminal: "ترمینال",
  processes: "پروسه‌ها",
};

const RUN_STATE_LABEL: Record<RunState | "failed", string> = {
  running: "در حال اجرا",
  exited: "پایان یافت",
  killed: "متوقف شد",
  error: "خطا",
  failed: "خطا",
};

function faNumber(n: number): string {
  return n.toLocaleString("fa-IR");
}

function humanUptime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return `${faNumber(days)} روز و ${faNumber(hours)} ساعت`;
  if (hours > 0) return `${faNumber(hours)} ساعت و ${faNumber(minutes)} دقیقه`;
  if (minutes > 0) return `${faNumber(minutes)} دقیقه`;
  return `${faNumber(total)} ثانیه`;
}

function gb(value: number): string {
  return faNumber(Number(value.toFixed(1)));
}

function mb(value: number): string {
  return faNumber(Math.round(value));
}

function percent(value: number): string {
  return `${faNumber(Number(value.toFixed(1)))}٪`;
}

/** PIDs are identifiers, not quantities: no thousands separator, so the column stays narrow. */
function pid(value: number): string {
  return value.toLocaleString("fa-IR", { useGrouping: false });
}

/** One-line-ish preview of a command; the full text stays in the cell title. */
function shortCommand(command: string): string {
  return command.length > 52 ? `${command.slice(0, 52)}…` : command;
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function RuntimePanel({ open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("status");

  const [status, setStatus] = useState<RuntimeStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusKey, setStatusKey] = useState(0);
  /** Registered devices (cloud bridge + phone). "" = let the Worker pick. */
  const [agents, setAgents] = useState<RuntimeAgent[]>([]);
  const [runtimeId, setRuntimeId] = useState("");

  const [processes, setProcesses] = useState<ProcessEntry[] | null>(null);
  const [processesError, setProcessesError] = useState<string | null>(null);

  const [input, setInput] = useState("");
  const [runs, setRuns] = useState<Run[]>([]);
  const runSeq = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pollTimer = useRef<number | null>(null);
  const pollController = useRef<AbortController | null>(null);

  const clearPoll = useCallback((abort: boolean) => {
    if (pollTimer.current !== null) {
      window.clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
    if (abort) pollController.current?.abort();
  }, []);

  // Status polling every 15s while the panel is open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let controller: AbortController | null = null;

    const load = async (initial: boolean) => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      if (initial) {
        setStatusLoading(true);
        setStatusError(null);
      }
      try {
        const [result, list] = await Promise.all([
          runtimeApi.status(next.signal, runtimeId),
          runtimeApi.agents(next.signal).catch(() => null),
        ]);
        if (cancelled) return;
        setStatus(result);
        setStatusError(null);
        if (list) {
          const devices = Array.isArray(list.data) ? list.data : [];
          setAgents(devices);
          // A device that dropped out: fall back to the Worker's default runtime.
          if (runtimeId && !devices.some((agent) => agent.id === runtimeId)) setRuntimeId("");
        }
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        setStatusError((err as Error).message || "خطا در دریافت وضعیت رانتایم");
      } finally {
        if (!cancelled && initial) setStatusLoading(false);
      }
    };

    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 15000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      controller?.abort();
    };
  }, [open, statusKey, runtimeId]);

  // Processes refresh every 10s while the tab is open.
  useEffect(() => {
    if (!open || tab !== "processes") return;
    let cancelled = false;
    let controller: AbortController | null = null;

    const load = async (initial: boolean) => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      if (initial) setProcessesError(null);
      try {
        const result = await runtimeApi.processes(25, next.signal, runtimeId);
        if (cancelled) return;
        setProcesses(result.data);
        setProcessesError(null);
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        setProcessesError((err as Error).message || "خطا در دریافت فهرست پروسه‌ها");
      }
    };

    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 10000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      controller?.abort();
    };
  }, [open, tab, runtimeId]);

  // Closing the panel stops timers and aborts in-flight requests.
  useEffect(() => {
    if (!open) {
      clearPoll(true);
    }
  }, [open, clearPoll]);

  useEffect(() => () => { clearPoll(true); }, [clearPoll]);

  useEffect(() => {
    if (runs.some((run) => run.state === "running")) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [runs]);

  const failRun = useCallback((key: string, message: string) => {
    setRuns((prev) => prev.map((run) => (run.key === key ? { ...run, state: "failed", error: message } : run)));
  }, []);

  const poll = useCallback((id: string, key: string, signal: AbortSignal) => {
    const tick = async () => {
      try {
        const result: ExecResult = await runtimeApi.execResult(id, signal, runtimeId);
        if (signal.aborted) return;
        setRuns((prev) =>
          prev.map((run) =>
            run.key === key
              ? {
                  ...run,
                  state: result.state,
                  stdout: result.stdout ?? "",
                  stderr: result.stderr ?? "",
                  exit_code: result.exit_code,
                  truncated: Boolean(result.truncated),
                  error: undefined,
                }
              : run,
          ),
        );
        if (result.state === "running") {
          pollTimer.current = window.setTimeout(() => { void tick(); }, 800);
        } else {
          pollTimer.current = null;
        }
      } catch (err) {
        if (signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
        pollTimer.current = null;
        failRun(key, (err as Error).message || "خطا در دریافت خروجی فرمان");
      }
    };
    void tick();
  }, [failRun, runtimeId]);

  const submit = async () => {
    const command = input.trim();
    if (!command) return;
    clearPoll(true);
    const controller = new AbortController();
    pollController.current = controller;
    setInput("");
    const key = `run-${(runSeq.current += 1)}`;
    try {
      const created = await runtimeApi.exec(command, {
        cwd: null,
        timeout_ms: 30000,
        runtimeId: runtimeId || null,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setRuns((prev) => [
        ...prev,
        { key, id: created.id, command, state: created.state, stdout: "", stderr: "", exit_code: null, truncated: false },
      ]);
      poll(created.id, key, controller.signal);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
      setRuns((prev) => [
        ...prev,
        {
          key,
          id: null,
          command,
          state: "failed",
          stdout: "",
          stderr: "",
          exit_code: null,
          truncated: false,
          error: (err as Error).message || "خطا در اجرای فرمان",
        },
      ]);
    }
  };

  const stopRun = async (run: Run) => {
    if (!run.id) return;
    try {
      await runtimeApi.killExec(run.id, runtimeId || null);
    } catch (err) {
      failRun(run.key, (err as Error).message || "خطا در توقف فرمان");
    }
  };

  if (!open) return null;

  const runtime = status?.runtime ?? null;
  const isLoading = statusLoading && !status;
  const running = runs.filter((run) => run.state === "running");

  return (
    <div className="rt-overlay" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rt-panel" role="dialog" aria-modal="true" aria-label="Runtime">
        <header className="rt-head">
          <div className="rt-title">
            <MonitorSmartphone size={20} strokeWidth={1.7} aria-hidden="true" />
            <h2>رانتایم Storm</h2>
          </div>
          <button type="button" className="rt-icon-btn" aria-label="بستن" onClick={onClose}>
            <X size={18} strokeWidth={1.7} />
          </button>
        </header>

        {agents.length > 0 ? (
          <div className="rt-devices" role="group" aria-label="دستگاه‌های رانتایم">
            {agents.map((agent) => {
              const selected = runtimeId ? runtimeId === agent.id : status?.runtime_id === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`rt-device${selected ? " rt-device--active" : ""}`}
                  aria-pressed={selected}
                  onClick={() => setRuntimeId(agent.id)}
                  title={`${agent.id} · ${agent.mode === "remote" ? "دستگاه ریموت" : "اجرای محلی"}`}
                >
                  <span className={`rt-device-dot${agent.online ? " is-online" : ""}`} aria-hidden="true" />
                  <span className="rt-device-kind">{agent.mode === "remote" ? "گوشی" : "ابری"}</span>
                  <span className="rt-device-host">{agent.runtime?.host ?? agent.id}</span>
                  <span className="rt-device-arch">{agent.runtime?.arch ?? ""}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="rt-tabs" role="tablist" aria-label="بخش‌های رانتایم">
          {(Object.keys(TAB_LABEL) as Tab[]).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`rt-tab${tab === id ? " rt-tab--active" : ""}`}
              onClick={() => setTab(id)}
            >
              {TAB_LABEL[id]}
            </button>
          ))}
        </div>

        <div className="rt-body">
          {tab === "status" ? (
            isLoading ? (
              <div className="rt-loading">
                <Spinner />
                <span>در حال دریافت وضعیت…</span>
              </div>
            ) : statusError && !status ? (
              <div className="rt-error" role="alert">
                <p>{statusError}</p>
                <button
                  type="button"
                  className="rt-btn"
                  onClick={() => {
                    setStatus(null);
                    setStatusLoading(true);
                    setStatusError(null);
                    setStatusKey((k) => k + 1);
                  }}
                >
                  <RefreshCw size={15} strokeWidth={1.8} aria-hidden="true" />
                  تلاش دوباره
                </button>
              </div>
            ) : !status?.online || !runtime ? (
              <div className="rt-offline">
                <span className="rt-chip rt-chip--offline">آفلاین</span>
                <p className="rt-offline-title">رانتایم متصل نیست</p>
                <p className="rt-offline-hint">Storm Runtime Agent روی گوشی نصب یا متصل نیست</p>
              </div>
            ) : (
              <>
                <div className="rt-status-top">
                  <span className="rt-chip rt-chip--online">آنلاین</span>
                  <span className="rt-chip rt-chip--mode">
                    {runtime.mode === "remote" ? "گوشی (Termux)" : "اجرای ابری"}
                  </span>
                  {typeof status.last_seen_ms === "number" ? (
                    <span className="rt-last-seen">آخرین سیگنال: {faNumber(status.last_seen_ms)} میلی‌ثانیه پیش</span>
                  ) : null}
                </div>

                <dl className="rt-meta">
                  <div>
                    <dt>سیستم‌عامل</dt>
                    <dd>{runtime.os}</dd>
                  </div>
                  <div>
                    <dt>معماری</dt>
                    <dd>{runtime.arch}</dd>
                  </div>
                  <div>
                    <dt>هسته</dt>
                    <dd>{runtime.release}</dd>
                  </div>
                  <div>
                    <dt>میزبان</dt>
                    <dd>{runtime.host}</dd>
                  </div>
                  <div>
                    <dt>نود</dt>
                    <dd>{runtime.node}</dd>
                  </div>
                  <div>
                    <dt>مدت روشن بودن</dt>
                    <dd>{humanUptime(runtime.uptime_s)}</dd>
                  </div>
                  <div>
                    <dt>دیسک</dt>
                    <dd>
                      {gb(runtime.disk.free_gb)} از {gb(runtime.disk.total_gb)} گیگابایت آزاد
                      {runtime.disk.path ? <span className="rt-meta-sub">{runtime.disk.path}</span> : null}
                    </dd>
                  </div>
                  <div>
                    <dt>حافظه</dt>
                    <dd>
                      {mb(runtime.memory.free_mb)} از {mb(runtime.memory.total_mb)} مگابایت آزاد
                    </dd>
                  </div>
                </dl>

                <section className="rt-tools" aria-labelledby="rt-tools-title">
                  <h3 id="rt-tools-title">ابزارها</h3>
                  {Object.keys(runtime.tools ?? {}).length === 0 ? (
                    <p className="rt-empty">ابزاری گزارش نشده</p>
                  ) : (
                    <ul className="rt-tool-list">
                      {Object.entries(runtime.tools).map(([name, version]) => (
                        <li key={name} className="rt-tool-chip">
                          <span className="rt-tool-name">{name}</span>
                          {version ? <span className="rt-tool-version">{version}</span> : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            )
          ) : null}

          {tab === "terminal" ? (
            <div className="rt-terminal">
              <div className="rt-scrollback" ref={scrollRef}>
                {runs.length === 0 ? (
                  <p className="rt-empty">هنوز فرمانی اجرا نشده</p>
                ) : (
                  runs.map((run) => (
                    <article key={run.key} className={`rt-run rt-run--${run.state}`}>
                      <div className="rt-run-head">
                        <code className="rt-run-cmd">{run.command}</code>
                        <span className="rt-run-state">{RUN_STATE_LABEL[run.state]}</span>
                      </div>
                      {run.stdout ? <pre className="rt-output" dir="ltr">{run.stdout}</pre> : null}
                      {run.stderr ? <pre className="rt-output rt-output--stderr" dir="ltr">{run.stderr}</pre> : null}
                      {run.error ? (
                        <p className="rt-run-error" role="alert">
                          {run.error}
                        </p>
                      ) : null}
                      {run.truncated ? <p className="rt-run-note">خروجی به سقف حجم رسید و کوتاه شد</p> : null}
                      {run.state !== "running" ? (
                        <p className="rt-run-foot">
                          کد خروج: {run.exit_code === null ? "—" : faNumber(run.exit_code)}
                        </p>
                      ) : (
                        <button type="button" className="rt-btn rt-btn--stop" onClick={() => { void stopRun(run); }}>
                          <Square size={13} strokeWidth={2} aria-hidden="true" />
                          توقف
                        </button>
                      )}
                    </article>
                  ))
                )}
              </div>

              <form
                className="rt-input-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submit();
                }}
              >
                <input
                  className="rt-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="فرمان را بنویسید…"
                  aria-label="فرمان"
                  dir="ltr"
                  autoComplete="off"
                />
                <button type="submit" className="rt-btn rt-btn--run">
                  <Play size={15} strokeWidth={1.8} aria-hidden="true" />
                  اجرا
                </button>
              </form>
              {running.length > 0 ? <p className="rt-running-note">فرمان در حال اجراست…</p> : null}
            </div>
          ) : null}

          {tab === "processes" ? (
            processesError && !processes ? (
              <div className="rt-error" role="alert">
                <AlertTriangle size={16} strokeWidth={1.8} aria-hidden="true" />
                <p>{processesError}</p>
              </div>
            ) : !processes ? (
              <div className="rt-loading">
                <Spinner />
                <span>در حال دریافت پروسه‌ها…</span>
              </div>
            ) : processes.length === 0 ? (
              <p className="rt-empty">پروسه‌ای یافت نشد</p>
            ) : (
              <div className="rt-table-wrap">
                <table className="rt-table">
                  <thead>
                    <tr>
                      <th scope="col">PID</th>
                      <th scope="col">کاربر</th>
                      <th scope="col">CPU</th>
                      <th scope="col">حافظه</th>
                      <th scope="col">فرمان</th>
                    </tr>
                  </thead>
                  <tbody>
                    {processes.map((proc, index) => (
                      <tr key={`${proc.pid}-${index}`}>
                        <td>{pid(proc.pid)}</td>
                        <td>{proc.user}</td>
                        <td>{percent(proc.cpu)}</td>
                        <td>{percent(proc.mem)}</td>
                        <td className="rt-table-cmd" dir="ltr" title={proc.command}>{shortCommand(proc.command)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}
