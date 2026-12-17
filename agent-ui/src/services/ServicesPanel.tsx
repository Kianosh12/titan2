import { useEffect, useState } from "react";
import { Activity, RefreshCw, RotateCcw, X } from "lucide-react";
import { watchdogApi, type ServiceName, type ServiceStatus, type WatchdogLogEntry, type WatchdogStatus } from "../api/watchdog";
import { Spinner } from "../workspace/ui";
import "./services.css";

const SERVICE_LABEL: Record<ServiceName, string> = {
  worker: "ورکر",
  cli: "FreePi CLI",
  bridge: "پل اتصال",
};

const LOG_SERVICE_LABEL: Record<WatchdogLogEntry["service"], string> = {
  worker: "ورکر",
  cli: "FreePi CLI",
  bridge: "پل اتصال",
  watchdog: "نگهبان",
};

const STATUS_LABEL: Record<ServiceStatus, string> = {
  ready: "آماده",
  restarting: "در حال بازیابی",
  failed: "ناموفق",
  unknown: "نامشخص",
};

function faNumber(n: number): string {
  return n.toLocaleString("fa-IR");
}

function parseTs(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(iso.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(d.getTime()) ? d : null;
}

function relativeTime(iso: string | null | undefined): string {
  const date = parseTs(iso);
  if (!date) return "—";
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 45_000) return "همین حالا";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${faNumber(minutes)} دقیقه پیش`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${faNumber(hours)} ساعت پیش`;
  return `${faNumber(Math.floor(hours / 24))} روز پیش`;
}

function exactTime(iso: string | null | undefined): string {
  const date = parseTs(iso);
  if (!date) return "—";
  return date.toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "medium" });
}

function lastRestartText(iso: string | null): string {
  if (!iso) return "—";
  return `${relativeTime(iso)} (${exactTime(iso)})`;
}

function logTimeText(iso: string): string {
  const date = parseTs(iso);
  if (!date) return "—";
  return date.toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" });
}

function logEntriesNewestFirst(entries: WatchdogLogEntry[]): WatchdogLogEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, time: parseTs(entry.ts)?.getTime() ?? 0 }))
    .sort((a, b) => b.time - a.time || b.index - a.index)
    .map(({ entry }) => entry);
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ServicesPanel({ open, onClose }: Props) {
  const [status, setStatus] = useState<WatchdogStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let controller: AbortController | null = null;

    const load = async (initial: boolean) => {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      if (initial) {
        setLoading(true);
        setError(null);
      }
      try {
        const result = await watchdogApi.status(next.signal);
        if (cancelled) return;
        setStatus(result);
        setError(null);
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === "AbortError")) return;
        setError((err as Error).message || "خطا در دریافت وضعیت سرویس‌ها");
      } finally {
        if (!cancelled && initial) setLoading(false);
      }
    };

    void load(true);
    const timer = setInterval(() => { void load(false); }, 15000);

    return () => {
      cancelled = true;
      clearInterval(timer);
      controller?.abort();
    };
  }, [open, reloadKey]);

  if (!open) return null;

  const services = status?.services ?? [];
  const entries = status ? logEntriesNewestFirst(status.log) : [];

  const retry = () => {
    setStatus(null);
    setError(null);
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  return (
    <div className="svc-overlay" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="svc-panel" role="dialog" aria-modal="true" aria-label="سرویس‌ها">
        <header className="svc-head">
          <div className="svc-title">
            <Activity size={20} strokeWidth={1.7} aria-hidden="true" />
            <h2>سرویس‌ها</h2>
          </div>
          <button type="button" className="svc-icon-btn" aria-label="بستن" onClick={onClose}>
            <X size={18} strokeWidth={1.7} />
          </button>
        </header>

        <div className="svc-body">
          {error ? (
            <div className="svc-error" role="alert">
              <p>{error}</p>
              <button type="button" className="svc-btn svc-btn--retry" onClick={retry}>
                <RefreshCw size={15} strokeWidth={1.8} aria-hidden="true" />
                تلاش دوباره
              </button>
            </div>
          ) : loading && !status ? (
            <div className="svc-loading">
              <Spinner />
              <span>در حال دریافت وضعیت…</span>
            </div>
          ) : (
            <>
              <ul className="svc-cards">
                {services.map((svc) => (
                  <li key={svc.name} className={`svc-card svc-card--${svc.status}`}>
                    <div className="svc-card-head">
                      <strong>{SERVICE_LABEL[svc.name] ?? svc.label}</strong>
                      <span className={`svc-chip svc-chip--${svc.status}`}>{STATUS_LABEL[svc.status] ?? STATUS_LABEL.unknown}</span>
                    </div>
                    <p className="svc-detail">{svc.detail || "—"}</p>
                    <dl className="svc-meta">
                      <div>
                        <dt>آخرین راه‌اندازی مجدد</dt>
                        <dd>{lastRestartText(svc.last_restart_at)}</dd>
                      </div>
                      <div>
                        <dt>تعداد راه‌اندازی مجدد</dt>
                        <dd>{faNumber(svc.restarts)}</dd>
                      </div>
                      <div>
                        <dt>خطاهای پی‌درپی</dt>
                        <dd>{faNumber(svc.failures)}</dd>
                      </div>
                    </dl>
                    {svc.last_error ? (
                      <p className="svc-last-error">
                        <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" />
                        <span>{svc.last_error}</span>
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>

              <section className="svc-log" aria-labelledby="svc-log-title">
                <h3 id="svc-log-title">رویدادهای اخیر</h3>
                {entries.length === 0 ? (
                  <p className="svc-empty">رویدادی ثبت نشده</p>
                ) : (
                  <ul className="svc-log-list">
                    {entries.map((entry, index) => (
                      <li key={`${entry.ts}-${index}`} className={`svc-log-item svc-log-item--${entry.level}`}>
                        <div className="svc-log-top">
                          <span className="svc-log-service">{LOG_SERVICE_LABEL[entry.service] ?? entry.service}</span>
                          <time dateTime={entry.ts}>{logTimeText(entry.ts)}</time>
                        </div>
                        <p>{entry.message}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
