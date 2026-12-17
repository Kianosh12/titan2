import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChevronLeft, KeyRound, Loader2, ShieldCheck, X } from "lucide-react";
import {
  connectionsApi,
  type ConnectionDiscovery,
  type ConnectionMethodOption,
  type ConnectorSummary,
  type PublicConnection,
} from "../api/connections";
import { connectorIcon } from "./connector-icon";
import "./tools-menu.css";

/** Human label for a credential field name the connector declares. */
const FIELD_LABEL: Record<string, string> = {
  token: "توکن دسترسی",
  api_key: "کلید API",
  api_token: "توکن API",
  client_id: "Client ID",
  client_secret: "Client Secret",
  access_token: "Access Token",
  refresh_token: "Refresh Token",
  password: "گذرواژه",
  username: "نام کاربری",
  private_key: "کلید خصوصی",
  passphrase: "عبارت عبور",
  key: "کلید",
  secret: "Secret",
  webhook_url: "آدرس Webhook",
};

function fieldLabel(field: string): string {
  return FIELD_LABEL[field] ?? field.replace(/_/g, " ");
}

export interface ConnectSheetProps {
  connector: ConnectorSummary;
  /** Existing connection for this connector, when the row is already connected. */
  connection: PublicConnection | null;
  onClose: () => void;
  onConnected: (connection: PublicConnection) => void;
  onBusyChange: (busy: boolean) => void;
  onManage: () => void;
}

export function ConnectSheet({ connector, connection, onClose, onConnected, onBusyChange, onManage }: ConnectSheetProps) {
  const [discovery, setDiscovery] = useState<ConnectionDiscovery | null>(null);
  const [loading, setLoading] = useState(!connection);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [methodId, setMethodId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<PublicConnection | null>(connection);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const methods = useMemo(
    () => (discovery?.methods ?? []).filter((m) => m.implemented),
    [discovery],
  );
  const method: ConnectionMethodOption | null = useMemo(() => {
    if (methods.length === 0) return null;
    return methods.find((m) => m.id === methodId) ?? methods[0];
  }, [methods, methodId]);

  const loadDiscovery = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    try {
      const d = await connectionsApi.discover({ connector_id: connector.id }, signal);
      setDiscovery(d);
      const picked = d.methods.find((m) => m.implemented && m.recommended)
        ?? d.methods.find((m) => m.implemented)
        ?? null;
      if (picked) setMethodId(picked.id);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setLoadError((err as Error).message || "دریافت روش‌های اتصال ممکن نشد.");
    } finally {
      setLoading(false);
    }
  }, [connector.id]);

  useEffect(() => {
    const ctrl = new AbortController();
    if (!connection) void loadDiscovery(ctrl.signal);
    return () => ctrl.abort();
  }, [connection, loadDiscovery]);

  // Lock background scrolling and move focus into the sheet.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const requestClose = useCallback(() => {
    if (submitting) return;
    onClose();
  }, [onClose, submitting]);

  // Escape closes the sheet only; the menu underneath stays as it was.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      requestClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [requestClose]);

  // Keep Tab inside the sheet while it is open.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const root = sheetRef.current;
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>("button, input, [href], [tabindex]:not([tabindex='-1'])")]
      .filter((el) => !el.hasAttribute("disabled"));
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || !method) return;
    const fields = method.credential_fields;
    const nextErrors: Record<string, string> = {};
    for (const f of fields) {
      if (!(values[f] ?? "").trim()) nextErrors[f] = "این فیلد الزامی است.";
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    setSubmitError(null);
    onBusyChange(true);
    try {
      const payload: Record<string, string> = {};
      for (const f of fields) payload[f] = values[f] ?? "";
      const res = await connectionsApi.createConnection({
        connector_id: connector.id,
        name: connector.label,
        credentials: fields.length > 0 ? payload : undefined,
        test: true,
      });
      setCreated(res.connection);
      onConnected(res.connection);
      if (res.connection.status !== "connected") {
        setTestNote(
          res.connection.last_error
            ? `اتصال ذخیره شد اما آزمون ناموفق بود: ${res.connection.last_error}`
            : "اتصال ذخیره شد اما وضعیت آن هنوز «متصل» نیست.",
        );
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setSubmitError((err as Error).message || "اتصال برقرار نشد.");
    } finally {
      setSubmitting(false);
      onBusyChange(false);
    }
  }

  async function runTest() {
    if (!created || testing) return;
    setTesting(true);
    setTestNote(null);
    try {
      const res = await connectionsApi.testConnection(created.id);
      setTestNote(res.ok ? "آزمون اتصال موفق بود." : `آزمون اتصال ناموفق بود: ${res.message ?? "بدون پیام"}`);
      onConnected({ ...created, status: res.ok ? "connected" : created.status });
    } catch (err) {
      setTestNote((err as Error).message || "آزمون اتصال انجام نشد.");
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="connsheet-layer" role="presentation">
      <div className="connsheet-overlay" onClick={requestClose} data-testid="connect-sheet-overlay" />
      <div
        className="connsheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connsheet-title"
        ref={sheetRef}
        onKeyDown={onKeyDown}
      >
        <div className="connsheet__grip" aria-hidden="true" />
        <header className="connsheet__head">
          <span className="connsheet__icon">{connectorIcon(connector.id, 22)}</span>
          <div className="connsheet__titles">
            <h2 id="connsheet-title">{connector.label}</h2>
            <p>{connector.description}</p>
          </div>
          <button
            type="button"
            className="connsheet__close"
            aria-label="بستن"
            onClick={requestClose}
            ref={closeRef}
          >
            <X size={18} strokeWidth={1.6} />
          </button>
        </header>

        <div className="connsheet__body">
          {created ? (
            <section className="connsheet__done" aria-live="polite">
              <div className="connsheet__status">
                <CheckCircle2 size={18} strokeWidth={1.8} aria-hidden="true" />
                <span>{created.status === "connected" ? "اتصال برقرار است" : "اتصال ذخیره شد"}</span>
              </div>
              <dl className="connsheet__meta">
                <div><dt>نام اتصال</dt><dd>{created.name}</dd></div>
                <div><dt>شناسه</dt><dd className="mono">{created.id}</dd></div>
                <div><dt>وضعیت</dt><dd>{created.status}</dd></div>
              </dl>
              {testNote && <p className="connsheet__note" role="status">{testNote}</p>}
              <div className="connsheet__actions">
                <button type="button" className="connsheet__btn" onClick={runTest} disabled={testing}>
                  {testing ? <Loader2 size={16} className="connsheet__spin" aria-hidden="true" /> : <ShieldCheck size={16} strokeWidth={1.7} aria-hidden="true" />}
                  آزمون اتصال
                </button>
                <button type="button" className="connsheet__btn connsheet__btn--ghost" onClick={onManage}>
                  <ChevronLeft size={16} strokeWidth={1.7} aria-hidden="true" />
                  مدیریت در مرکز اتصالات
                </button>
              </div>
            </section>
          ) : loading ? (
            <p className="connsheet__loading" role="status">
              <Loader2 size={18} className="connsheet__spin" aria-hidden="true" />
              در حال دریافت روش‌های احراز هویت…
            </p>
          ) : loadError ? (
            <div className="connsheet__error" role="alert">
              <AlertCircle size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{loadError}</span>
              <button type="button" className="connsheet__retry" onClick={() => void loadDiscovery()}>تلاش دوباره</button>
            </div>
          ) : (
            <form className="connsheet__form" onSubmit={submit} noValidate>
              <fieldset className="connsheet__methods" disabled={submitting}>
                <legend>روش احراز هویت</legend>
                {methods.length === 0 ? (
                  <p className="connsheet__error" role="alert">
                    <AlertCircle size={16} strokeWidth={1.8} aria-hidden="true" />
                    این سرویس هیچ روش اتصال پیاده‌سازی‌شده‌ای ندارد.
                  </p>
                ) : (
                  methods.map((m) => (
                    <label key={m.id} className={`connsheet__method${method?.id === m.id ? " is-active" : ""}`}>
                      <input
                        type="radio"
                        name="conn-method"
                        value={m.id}
                        checked={method?.id === m.id}
                        onChange={() => { setMethodId(m.id); setValues({}); setFieldErrors({}); }}
                      />
                      <span className="connsheet__method-body">
                        <span className="connsheet__method-name">{m.label}</span>
                        <span className="connsheet__method-desc">{m.description}</span>
                        {m.prerequisites.length > 0 && (
                          <span className="connsheet__method-hint">{m.prerequisites.join(" · ")}</span>
                        )}
                      </span>
                    </label>
                  ))
                )}
              </fieldset>

              {method?.credential_fields.map((field) => (
                <div className="connsheet__field" key={field}>
                  <label htmlFor={`conn-field-${field}`}>
                    <KeyRound size={14} strokeWidth={1.6} aria-hidden="true" />
                    {fieldLabel(field)}
                  </label>
                  <input
                    id={`conn-field-${field}`}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    value={values[field] ?? ""}
                    disabled={submitting}
                    aria-invalid={fieldErrors[field] ? true : undefined}
                    aria-describedby={fieldErrors[field] ? `conn-field-${field}-error` : undefined}
                    onChange={(e) => setValues((v) => ({ ...v, [field]: e.target.value }))}
                  />
                  {fieldErrors[field] && (
                    <span className="connsheet__field-error" id={`conn-field-${field}-error`} role="alert">
                      {fieldErrors[field]}
                    </span>
                  )}
                </div>
              ))}

              {method && method.credential_fields.length === 0 && (
                <p className="connsheet__note">این روش به ورودی محرمانه نیاز ندارد؛ اتصال مستقیماً ثبت می‌شود.</p>
              )}

              {submitError && (
                <p className="connsheet__error" role="alert">
                  <AlertCircle size={16} strokeWidth={1.8} aria-hidden="true" />
                  {submitError}
                </p>
              )}

              <button type="submit" className="connsheet__primary" disabled={submitting || !method}>
                {submitting ? <Loader2 size={16} className="connsheet__spin" aria-hidden="true" /> : null}
                {submitting ? "در حال اتصال…" : "اتصال"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
