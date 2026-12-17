import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Lock, RefreshCw, X } from "lucide-react";
import { previewFrameUrl, type PreviewDiagnostics, type PreviewStatus } from "../api/workspace";
import { EmptyState, Glass, IconButton, Spinner, StatusDot } from "./ui";

export type Device = "mobile" | "tablet" | "desktop";

const DEVICE_SIZE: Record<Device, { w: number; h: number; label: string }> = {
  mobile: { w: 390, h: 700, label: "Mobile" },
  tablet: { w: 768, h: 780, label: "Tablet" },
  desktop: { w: 1280, h: 760, label: "Desktop" },
};

export function PreviewFrame({
  device,
  preview,
  diagnostics,
  reloadToken,
  onRetry,
  hasProject = true,
  checking = false,
  stopped = false,
  error = null,
  onPickProject,
}: {
  device: Device;
  preview: PreviewStatus | null;
  diagnostics: PreviewDiagnostics | null;
  reloadToken: number;
  onRetry: () => void;
  hasProject?: boolean;
  checking?: boolean;
  stopped?: boolean;
  error?: string | null;
  onPickProject?: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const [frameKey, setFrameKey] = useState(0);
  const [, setOpenedAt] = useState<number | null>(null);
  const [reach, setReach] = useState<"checking" | "ok" | "unreachable">("checking");
  const { w, h } = DEVICE_SIZE[device];

  // The dev server lives on its own port; when the browser cannot reach that
  // origin (public preview hosts often expose only one port) the frame stays
  // blank, so probe it first and say so instead of showing an empty canvas.
  const frameUrl = previewFrameUrl(preview);
  useEffect(() => {
    if (!frameUrl || preview?.state !== "ready") return;
    let cancelled = false;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 5000);
    setReach("checking");
    // A HEAD on the same-origin proxy path is the cheapest real reachability
    // probe: it goes through the Worker to the dev server, and a 404/502 from
    // the proxy really means the frame would stay blank. `no-cors` returned an
    // opaque response even when the origin was down, so it never detected that.
    fetch(frameUrl, { method: "HEAD", signal: ctrl.signal })
      .then((res) => {
        if (!cancelled) setReach(res.ok ? "ok" : "unreachable");
      })
      .catch(() => {
        if (!cancelled) setReach("unreachable");
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [frameUrl, preview?.state, reloadToken, frameKey]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const compute = () => {
      const availW = el.clientWidth - 2;
      const availH = el.clientHeight - 2;
      const next = Math.min(availW / w, availH / h, 1);
      setScale(next > 0 ? next : 0.5);
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [w, h]);

  // A new port means a different server, so the frame is rebuilt; an unchanged
  // port must not remount the iframe (that aborted the in-flight load on every
  // mount). Reloads travel in the src as `?wsx=`.
  const framePort = useRef(preview?.port);
  useEffect(() => {
    if (framePort.current === preview?.port) return;
    framePort.current = preview?.port;
    setFrameKey((n) => n + 1);
  }, [preview?.port]);

  const reload = useCallback(() => {
    setFrameKey((n) => n + 1);
    setOpenedAt(Date.now());
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.data && typeof e.data === "object" && (e.data as { wsx?: string }).wsx === "reload") reload();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [reload]);

  if (!hasProject) {
    return (
      <div className="wsx-preview-fill">
        <EmptyState
          icon={<StatusDot tone="dim" />}
          title="ابتدا یک پروژه انتخاب کنید"
          body="ریشه Workspace خودش یک پروژه نیست؛ از فهرست پروژه‌ها یکی را انتخاب کنید تا Preview همان پروژه اجرا شود."
          action={
            onPickProject ? (
              <button type="button" className="wsx-btn wsx-btn--primary" onClick={onPickProject}>
                انتخاب پروژه
              </button>
            ) : undefined
          }
        />
      </div>
    );
  }

  if (checking && !preview) {
    return (
      <div className="wsx-preview-fill">
        <div className="wsx-preview-boot">
          <Spinner />
          <h3>در حال خواندن وضعیت سرور…</h3>
          <p>وضعیت واقعی Dev Server این پروژه از موتور Preview گرفته می‌شود.</p>
        </div>
      </div>
    );
  }

  if (!preview || preview.state === "stopped") {
    // A server that was ready and then vanished was evicted by the bridge's
    // concurrent-server budget; saying "not started" would hide that.
    return (
      <div className="wsx-preview-fill">
        <EmptyState
          icon={<StatusDot tone="dim" />}
          title={stopped ? "سرور Preview متوقف شد" : "سرور اجرا نشده است"}
          body={
            error ??
            (stopped
              ? "این سرور برای آزادسازی ظرفیت (محدودیت سرورهای همزمان) بسته شد. با راه‌اندازی دوباره برمی‌گردد."
              : "موتور Preview با ابزارهای واقعی Workspace پروژه را نصب و اجرا می‌کند.")
          }
          action={
            <button type="button" className="wsx-btn wsx-btn--primary" onClick={onRetry}>
              {stopped ? "راه‌اندازی دوباره" : "اجرای پروژه"}
            </button>
          }
        />
      </div>
    );
  }

  if (preview.state === "installing" || preview.state === "starting") {
    const tail = preview.logs.slice(-3).map((l) => l.text).filter(Boolean);
    return (
      <div className="wsx-preview-fill">
        <div className="wsx-preview-boot">
          <Spinner />
          <h3>{preview.state === "installing" ? "نصب وابستگی‌ها…" : "اجرای Dev Server…"}</h3>
          <p dir="ltr" className="wsx-mono">{[preview.framework, preview.package_manager, preview.script ? `npm run ${preview.script}` : null].filter(Boolean).join(" · ")}</p>
          <pre className="wsx-boot-log" dir="ltr">{tail.join("\n") || "در انتظار خروجی سرور…"}</pre>
        </div>
      </div>
    );
  }

  if (preview.state === "error") {
    return (
      <div className="wsx-preview-fill">
        <div className="wsx-preview-boot wsx-preview-boot--error" role="alert">
          <AlertTriangle size={26} strokeWidth={1.6} />
          <h3>اجرای پروژه ناموفق بود</h3>
          <p>{preview.error ?? "Dev Server با خطا متوقف شد."}</p>
          <pre className="wsx-boot-log" dir="ltr">{preview.logs.slice(-8).map((l) => l.text).join("\n")}</pre>
          <button type="button" className="wsx-btn wsx-btn--primary" onClick={onRetry}>
            تلاش دوباره
          </button>
        </div>
      </div>
    );
  }

  const src = frameUrl ? `${frameUrl}?wsx=${reloadToken}-${frameKey}` : "";
  return (
    <div className="wsx-frame-wrap" ref={wrapRef}>
      <div
        className={`wsx-device wsx-device--${device}`}
        style={{ width: w * scale, height: h * scale }}
      >
        <iframe
          key={frameKey}
          title={`پیش‌نمایش زنده ${DEVICE_SIZE[device].label}`}
          src={src}
          style={{ width: w, height: h, zoom: scale }}
          onLoad={() => setOpenedAt(Date.now())}
          allow="clipboard-read; clipboard-write"
        />
      </div>
      {reach === "unreachable" && (
        <div className="wsx-frame-missing" role="alert">
          <AlertTriangle size={20} strokeWidth={1.7} />
          <h3>این آدرس از مرورگر در دسترس نیست</h3>
          <p>
            Dev Server روی پورت {preview?.port} در حال اجراست، اما آدرس زیر از همین صفحه باز نمی‌شود؛ معمولاً وقتی
            میزبانی فقط یک پورت را عمومی می‌کند این اتفاق می‌افتد.
          </p>
          <code dir="ltr">{frameUrl}</code>
          <div className="wsx-frame-missing-actions">
            <a className="wsx-btn" href={frameUrl} target="_blank" rel="noreferrer">
              باز کردن در صفحه مستقل
            </a>
            <button type="button" className="wsx-btn wsx-btn--primary" onClick={reload}>
              تلاش دوباره
            </button>
          </div>
        </div>
      )}
      {reach !== "unreachable" && diagnostics && !diagnostics.ok && (
        <div className="wsx-frame-badge" role="status">
          <AlertTriangle size={14} strokeWidth={1.9} />
          {diagnostics.console_errors.length} خطای Runtime
        </div>
      )}
    </div>
  );
}

export function PreviewPanel({
  device,
  setDevice,
  preview,
  diagnostics,
  reloadToken,
  onRetry,
  onRefresh,
  onStop,
  hasProject = true,
  checking = false,
  stopped = false,
  error = null,
  onPickProject,
}: {
  device: Device;
  setDevice: (d: Device) => void;
  preview: PreviewStatus | null;
  diagnostics: PreviewDiagnostics | null;
  reloadToken: number;
  onRetry: () => void;
  onRefresh: () => void;
  onStop: () => void;
  hasProject?: boolean;
  checking?: boolean;
  stopped?: boolean;
  error?: string | null;
  onPickProject?: () => void;
}) {
  const url = previewFrameUrl(preview) || "—";
  const stateLabel =
    preview?.state === "ready" ? "Live" : preview?.state === "installing" ? "Installing" : preview?.state === "starting" ? "Starting" : preview?.state === "error" ? "Error" : "Idle";
  return (
    <Glass className="wsx-preview">
      <div className="wsx-preview-head">
        <span className="wsx-live">
          <StatusDot tone={preview?.state === "ready" ? "green" : preview?.state === "error" ? "red" : preview ? "purple" : "dim"} />
          Live Preview
        </span>
        <span className="wsx-live-state">{stateLabel}</span>
        <div className="wsx-preview-actions">
          {preview?.state === "ready" && (
            <IconButton label="توقف سرور" onClick={onStop}>
              <X size={17} strokeWidth={1.8} />
            </IconButton>
          )}
          <IconButton label="به‌روزرسانی" onClick={onRefresh}>
            <RefreshCw size={17} strokeWidth={1.8} />
          </IconButton>
          {preview?.state === "ready" && preview.proxy_path && (
            <a className="wsx-iconbtn" href={preview.proxy_path} target="_blank" rel="noreferrer" aria-label="باز کردن در صفحه مستقل" title="باز کردن در صفحه مستقل">
              <ExternalLink size={17} strokeWidth={1.8} />
            </a>
          )}
        </div>
      </div>

      <div className="wsx-urlbar" dir="ltr" title={url}>
        <Lock size={13} strokeWidth={2} />
        <span>{url}</span>
      </div>

      <div className="wsx-segments" role="tablist" aria-label="اندازه نمایش">
        {(Object.keys(DEVICE_SIZE) as Device[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={device === key}
            className={`wsx-segment ${device === key ? "is-active" : ""}`}
            onClick={() => setDevice(key)}
          >
            {key === "mobile" ? (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.4" /><path d="M10.5 18.5h3" /></svg>
            ) : key === "tablet" ? (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="4.5" y="3" width="15" height="18" rx="2" /><path d="M10.5 18.5h3" /></svg>
            ) : (
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2.5" y="4" width="19" height="12.5" rx="1.6" /><path d="M8.5 20h7M12 16.5V20" /></svg>
            )}
            {DEVICE_SIZE[key].label}
          </button>
        ))}
      </div>

      <PreviewFrame
        device={device}
        preview={preview}
        diagnostics={diagnostics}
        reloadToken={reloadToken}
        onRetry={onRetry}
        hasProject={hasProject}
        checking={checking}
        stopped={stopped}
        error={error}
        onPickProject={onPickProject}
      />
    </Glass>
  );
}
