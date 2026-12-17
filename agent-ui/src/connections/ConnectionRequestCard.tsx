import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Link2, Loader2, ShieldCheck, ShieldOff } from "lucide-react";

import {
  connectionsApi,
  type ConnectionDiscovery,
  type ConnectionMethodKind,
  type ConnectionMethodOption,
  type ConnectionRequestStatus,
  type ConnectionRequestView,
  type ConnectorSummary,
} from "../api/connections";
import { ConnectForm, connectorIcon } from "./ConnectionsApp";
import "./connections.css";

/**
 * One inline request card in the chat, rendered for ANY connector: the agent
 * asked for a service it does not have, the run is parked, and connecting here
 * resumes that same run. The card holds no card state of its own beyond the
 * live status — after a refresh it re-reads the request from the backend.
 */

function deriveCardState(input: {
  status: ConnectionRequestStatus;
  busy: boolean;
  discovering: boolean;
  hasMethods: boolean;
  selectedMethod: ConnectionMethodKind | null;
  formOpen: boolean;
  failed: boolean;
}): ConnectionCardState {
  if (input.status === "connected") return "connected";
  if (input.status === "denied") return "cancelled";
  if (input.status === "expired") return "connection_failed";
  if (input.busy) return "connection_in_progress";
  if (input.failed) return "connection_failed";
  if (input.discovering) return "discovery_running";
  if (input.hasMethods) {
    if (input.selectedMethod) return input.formOpen ? "connection_in_progress" : "method_selected";
    return "awaiting_method_selection";
  }
  if (input.formOpen) return "connection_in_progress";
  return "discovery_completed";
}

const AGENT_LABELS: Record<string, string> = {
  project_manager: "مدیر پروژه",
  backend_engineer: "مهندس بک‌اند",
  frontend_engineer: "مهندس فرانت‌اند",
  software_engineer: "مهندس نرم‌افزار",
  database_engineer: "مهندس دیتابیس",
  research_engineer: "پژوهشگر",
  qa_engineer: "مهندس کیفیت",
  security_reviewer: "بازبین امنیت",
  data_analyst: "تحلیل‌گر داده",
  documentation_engineer: "نویسنده مستندات",
};

/**
 * The interaction states the inline panel drives. They are derived from the
 * persisted request status plus what this card is doing right now — never
 * stored, so a refresh can always rebuild them from the backend.
 */
export type ConnectionCardState =
  | "discovery_running"
  | "discovery_completed"
  | "awaiting_method_selection"
  | "method_selected"
  | "connection_in_progress"
  | "connected"
  | "connection_failed"
  | "cancelled";

const STATE_TEXT: Record<ConnectionCardState, string> = {
  discovery_running: "در حال کشف روش‌های اتصال",
  discovery_completed: "روش‌های اتصال کشف شد",
  awaiting_method_selection: "انتخاب روش اتصال",
  method_selected: "روش انتخاب شد",
  connection_in_progress: "در حال برقراری اتصال",
  connected: "متصل شد",
  connection_failed: "اتصال ناموفق",
  cancelled: "رد شد",
};

const SELECTION_KEY = "storm:connect:method:";

/** Browser-side cache only; the backend keeps the real choice on the request. */
export function readSelection(requestId: string): ConnectionMethodKind | null {
  try {
    const raw = window.localStorage.getItem(`${SELECTION_KEY}${requestId}`);
    return raw ? (raw as ConnectionMethodKind) : null;
  } catch {
    return null;
  }
}

export function persistSelection(requestId: string, method: ConnectionMethodKind | null): void {
  try {
    if (method) window.localStorage.setItem(`${SELECTION_KEY}${requestId}`, method);
    else window.localStorage.removeItem(`${SELECTION_KEY}${requestId}`);
  } catch {
    /* storage unavailable: the in-memory state still holds the choice */
  }
}

/** The fields one card needs — the run's snapshot or a live server view. */
export interface ConnectionRequestCardData {
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  reason: string;
  permissions: string[];
  status: ConnectionRequestStatus;
  resume_run_id: string | null;
  /** Shared protocol fields; a stored run snapshot may predate them. */
  provider?: string;
  required_capabilities?: string[];
  authorization?: {
    method: string;
    authorization_url: string | null;
    fields: string[];
  };
}

export interface ConnectionRequestCardProps {  request: ConnectionRequestCardData;
  /** Same-run resume: the parent calls the orchestrator with this id. */
  onConnected: (resumeRunId: string) => void;
  /** The user refused: the parent tells the agent and continues without it. */
  onDenied: (resumeRunId?: string | null) => void;
}

export function ConnectionRequestCard({ request, onConnected, onDenied }: ConnectionRequestCardProps) {
  const [status, setStatus] = useState<ConnectionRequestStatus>(request.status);
  const [resumeRunId, setResumeRunId] = useState<string | null>(request.resume_run_id);
  const [connector, setConnector] = useState<ConnectorSummary | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<ConnectionDiscovery | null>(null);
  const [discovering, setDiscovering] = useState(true);
  const [selectedMethod, setSelectedMethod] = useState<ConnectionMethodKind | null>(() => readSelection(request.id));
  const [selecting, setSelecting] = useState(false);
  const settledRef = useRef(false);

  // Restore the real status from the backend on mount (refresh-safe).
  useEffect(() => {
    let cancelled = false;
    connectionsApi
      .getRequest(request.id)
      .then((view) => {
        if (cancelled) return;
        setStatus(view.status);
        setResumeRunId(view.resume_run_id ?? request.resume_run_id);
        // The backend is the source of truth for the choice; this browser's
        // cache is only the fallback when the request cannot be read.
        if (view.selected_method) setSelectedMethod(view.selected_method);
      })
      .catch(() => {
        /* the stored snapshot stays visible; the status is simply unknown */
      });
    return () => {
      cancelled = true;
    };
  }, [request.id]);

  // The discovery is recomputed from the live registry by the backend, so it
  // survives a refresh or a dropped SSE stream: nothing about the methods is
  // carried in the event alone.
  useEffect(() => {
    let cancelled = false;
    setDiscovering(true);
    connectionsApi
      .requestDiscovery(request.id)
      .then((view) => {
        if (cancelled) return;
        setDiscovery(view);
        setDiscovering(false);
      })
      .catch(() => {
        if (!cancelled) setDiscovering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [request.id]);

  const agentName = AGENT_LABELS[request.agent_id] ?? request.agent_id;
  const methods = discovery?.methods ?? [];
  const cardState = deriveCardState({
    status,
    busy: busy || selecting,
    discovering,
    hasMethods: methods.length > 0,
    selectedMethod,
    formOpen: showForm,
    failed: Boolean(error),
  });
  const capabilities = request.required_capabilities?.length
    ? request.required_capabilities
    : request.permissions;
  const authorizationUrl = request.authorization?.authorization_url ?? null;

  const finishConnected = useCallback(
    async (view: ConnectionRequestView) => {
      if (settledRef.current) return;
      settledRef.current = true;
      setStatus(view.status);
      setBusy(false);
      const runId = view.resume_run_id ?? resumeRunId;
      if (runId) onConnected(runId);
    },
    [onConnected, resumeRunId],
  );

  /**
   * The user's choice is validated and recorded by the backend on the real
   * connection request, then cached here so a dropped SSE or a reload does not
   * lose it while the request is being re-read.
   */
  const chooseMethod = async (option: ConnectionMethodOption) => {
    setError(null);
    if (!option.implemented || option.unavailable_reason) {
      setError(option.limitations[0] ?? option.unavailable_reason ?? "این روش پشتیبانی نمی‌شود");
      return;
    }
    setSelecting(true);
    try {
      await connectionsApi.selectMethod({
        service: request.connector_id,
        method: option.id,
        request_id: request.id,
      });
      persistSelection(request.id, option.id);
      setSelectedMethod(option.id);
      if (option.credential_fields.length > 0) {
        await openForm();
      } else {
        // No secret to collect (browser session / no-credential connector):
        // the connection is created and verified directly.
        const created = await connectionsApi.createConnection({
          connector_id: request.connector_id,
          name: `${request.connector_label} (${option.id})`,
          test: true,
        });
        if (created.connection.status === "error") {
          setError(
            created.connection.last_error
              ? `اتصال ساخته شد اما آزمون ناموفق بود: ${created.connection.last_error}`
              : "اتصال ساخته شد اما آزمون اتصال ناموفق بود",
          );
          return;
        }
        await afterConnection(created.connection.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "انتخاب روش ناموفق بود");
    } finally {
      setSelecting(false);
    }
  };

  const openForm = async () => {
    setError(null);
    setBusy(true);
    try {
      const list = await connectionsApi.listConnectors();
      const found = list.data.find((c) => c.id === request.connector_id) ?? null;
      setConnector(found);
      if (!found) {
        setError("این سرویس در فهرست Connectorها ثبت نشده است");
        return;
      }
      setShowForm(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "دریافت اطلاعات سرویس ناموفق بود");
    } finally {
      setBusy(false);
    }
  };

  // After the connection form reports success, the backend resolves the
  // request automatically (it notices a live connection for that connector).
  const afterConnection = async (connectionId: string | null) => {
    setShowForm(false);
    if (!connectionId) return;
    setBusy(true);
    for (let i = 0; i < 10; i += 1) {
      try {
        const view = await connectionsApi.getRequest(request.id);
        if (view.status === "connected") {
          await finishConnected(view);
          return;
        }
      } catch {
        /* transient; poll again */
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    setBusy(false);
    setError("اتصال ساخته شد اما تأیید درخواست هنوز برنگشته است؛ صفحه را تازه کنید");
  };

  const deny = async () => {
    setBusy(true);
    setError(null);
    try {
      const view = await connectionsApi.denyRequest(request.id);
      setStatus(view.status);
      settledRef.current = true;
      setBusy(false);
      // Same run id: the refusal is handed to the orchestrator on resume.
      onDenied(view.run_id ?? resumeRunId ?? request.resume_run_id ?? null);
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "رد درخواست ناموفق بود");
    }
  };

  return (
    <div
      className={`crc-card crc-${status}`}
      data-testid="connection-request-card"
      data-request-id={request.id}
      data-state={cardState}
    >
      <div className="crc-head">
        <span className="crc-icon" aria-hidden="true">
          {connectorIcon(request.connector_id)}
        </span>
        <div className="crc-title">
          <strong>{request.connector_label || request.provider || request.connector_id}</strong>
          <span className="crc-sub">{agentName} به این سرویس نیاز دارد</span>
        </div>
        <span className={`crc-status crc-status-${status}`} data-state={cardState}>
          {cardState === "connected" ? <CheckCircle2 size={14} strokeWidth={1.8} /> : null}
          {cardState === "discovery_running" || cardState === "connection_in_progress" ? (
            <Loader2 size={13} className="crc-spin" />
          ) : null}
          {STATE_TEXT[cardState]}
        </span>
      </div>

      {request.reason ? <p className="crc-reason">{request.reason}</p> : null}

      {capabilities.length > 0 ? (
        <div className="crc-perms">
          <ShieldCheck size={14} strokeWidth={1.7} aria-hidden="true" />
          <span>مجوزهای لازم:</span>
          {capabilities.map((permission) => (
            <code key={permission}>{permission}</code>
          ))}
        </div>
      ) : null}

      {status === "pending" && methods.length > 0 ? (
        <div className="crc-methods" role="group" aria-label="روش‌های اتصال کشف‌شده">
          <p className="crc-methods-title">
            روش‌های واقعی اتصال به {discovery?.connector_label ?? request.connector_label}
            {discovering ? " — در حال کشف…" : ""}
          </p>
          <ul className="crc-method-list">
            {methods.map((option) => {
              const disabled = selecting || !option.implemented || option.unavailable_reason !== null;
              const chosen = selectedMethod === option.id;
              return (
                <li key={option.id} className={`crc-method${chosen ? " is-chosen" : ""}`} data-method={option.id}>
                  <div className="crc-method-head">
                    <span className="crc-method-label">{option.label}</span>
                    {option.recommended ? <span className="crc-method-badge">پیشنهاد Agent</span> : null}
                    <span className={`crc-method-support ${option.implemented && option.unavailable_reason === null ? "is-ok" : "is-no"}`}>
                      {option.implemented && option.unavailable_reason === null
                        ? option.runnable_now
                          ? "آماده اجرا"
                          : "پیاده‌سازی‌شده، محیط آماده نیست"
                        : "پشتیبانی نمی‌شود"}
                    </span>
                  </div>
                  <p className="crc-method-desc">{option.description}</p>
                  {option.prerequisites.length > 0 ? (
                    <p className="crc-method-req">پیش‌نیاز: {option.prerequisites.join("، ")}</p>
                  ) : null}
                  <p className="crc-method-meta">
                    سطح امنیت: {option.security === "high" ? "بالا" : option.security === "medium" ? "متوسط" : "پایین"}
                    {" · "}
                    قابلیت‌ها: {option.capabilities.length}
                    {option.requires_credential ? " · نیازمند اعتبارنامه" : ""}
                  </p>
                  {option.limitations.length > 0 ? (
                    <p className="crc-method-limit">محدودیت: {option.limitations.join(" ")}</p>
                  ) : null}
                  <button
                    type="button"
                    className="crc-method-pick"
                    onClick={() => void chooseMethod(option)}
                    disabled={disabled}
                    aria-pressed={chosen}
                  >
                    {chosen ? "انتخاب‌شده" : "انتخاب این روش"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {showForm && connector ? (
        <div className="crc-form">
          <ConnectForm connector={connector} onDone={afterConnection} />
        </div>
      ) : null}

      {error ? <p className="crc-error">{error}</p> : null}

      {status === "pending" ? (
        <div className="crc-actions">
          {authorizationUrl ? (
            // Only a connector that performs the provider-side authorization
            // redirect exposes a URL; the card never invents one.
            <a
              className="crc-connect"
              href={authorizationUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              <Link2 size={15} strokeWidth={1.9} />
              ادامه در صفحهٔ سرویس
            </a>
          ) : methods.length === 0 ? (
            <button type="button" className="crc-connect" onClick={openForm} disabled={busy || showForm}>
              {busy && !showForm ? <Loader2 size={15} className="crc-spin" /> : <Link2 size={15} strokeWidth={1.9} />}
              اتصال امن
            </button>
          ) : null}
          <button type="button" className="crc-deny" onClick={deny} disabled={busy}>
            <ShieldOff size={14} strokeWidth={1.7} />
            رد کردن
          </button>
        </div>
      ) : null}
    </div>
  );
}
