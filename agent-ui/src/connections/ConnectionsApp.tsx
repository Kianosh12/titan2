import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Cable,
  ChevronLeft,
  KeyRound,
  Plug,
  PlugZap,
  RefreshCw,
  Search,
  ShieldAlert,
  Unplug,
  X,
} from "lucide-react";
import {
  connectionsApi,
  type ActionExecutionView,
  type AuditEntry,
  type CapabilityHistoryView,
  type CapabilityOffer,
  type CapabilityVerificationStatus,
  type ConnectionCapabilityView,
  type ConnectionStatus,
  type ConnectorSummary,
  type HealthView,
  type OperationalState,
  type PublicConnection,
} from "../api/connections";
import { EmptyState, Spinner, StatusDot } from "../workspace/ui";
import "./connections.css";

/** Status → the design system's two meaning-bearing tones + neutral fallbacks. */
function statusTone(status: ConnectionStatus): "green" | "purple" | "amber" | "red" | "dim" {
  if (status === "connected") return "green";
  if (status === "error") return "red";
  if (status === "pending") return "purple";
  if (status === "expired") return "amber";
  return "dim";
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
  connected: "متصل",
  pending: "در انتظار تأیید",
  expired: "منقضی",
  disabled: "غیرفعال",
  error: "خطا",
};

const OPERATIONAL_LABEL: Record<OperationalState, string> = {
  unconfigured: "پیکربندی‌نشده",
  discovering: "در حال کشف",
  auth_required: "نیازمند احراز هویت",
  testing: "در حال آزمایش",
  degraded: "کیفیت کاهش‌یافته",
  recovering: "در حال بازیابی",
  ready: "آماده",
};

function operationalTone(state: OperationalState): "green" | "purple" | "amber" | "red" | "dim" {
  if (state === "ready") return "green";
  if (state === "degraded") return "amber";
  if (state === "auth_required") return "red";
  if (state === "discovering" || state === "testing" || state === "recovering") return "purple";
  return "dim";
}

const VERIFICATION_LABEL: Record<CapabilityVerificationStatus, string> = {
  discovered: "کشف‌شده",
  documented: "مستندشده",
  configured: "پیکربندی‌شده",
  tested: "آزمایش‌شده",
  verified: "تأییدشده",
  unavailable: "در دسترس نیست",
};

function verificationTone(status: CapabilityVerificationStatus): "green" | "purple" | "amber" | "red" | "dim" {
  if (status === "verified") return "green";
  if (status === "tested") return "purple";
  if (status === "configured" || status === "documented") return "amber";
  if (status === "unavailable") return "red";
  return "dim";
}

import { connectorIcon } from "./connector-icon";
export { connectorIcon };

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const then = new Date(iso.endsWith("Z") ? iso : `${iso}Z`);
  if (!Number.isFinite(then.getTime())) return "—";
  return then.toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" });
}

type Tab = "overview" | "catalog" | "explorer" | "activity" | "agents";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function ConnectionsApp({ open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("overview");
  const [connectors, setConnectors] = useState<ConnectorSummary[] | null>(null);
  const [connections, setConnections] = useState<PublicConnection[] | null>(null);
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof connectionsApi.overview>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [formConnector, setFormConnector] = useState<ConnectorSummary | null>(null);

  const reload = useCallback(async (signal?: AbortSignal) => {
    setError(null);
    try {
      const [c, conns, ov] = await Promise.all([
        connectionsApi.listConnectors(signal),
        connectionsApi.listConnections(signal),
        connectionsApi.overview(signal),
      ]);
      setConnectors(c.data);
      setConnections(conns.data);
      setOverview(ov);
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError((err as Error).message || "خطا در دریافت داده‌ها");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void reload(controller.signal);
    return () => controller.abort();
  }, [open, reload]);

  const act = useCallback(
    async (id: string, op: (connectionId: string) => Promise<unknown>) => {
      setBusyId(id);
      setError(null);
      try {
        await op(id);
        await reload();
      } catch (err) {
        if ((err as Error).name !== "AbortError") setError((err as Error).message || "عملیات ناموفق بود");
      } finally {
        setBusyId(null);
      }
    },
    [reload],
  );

  const detail = connections?.find((c) => c.id === detailId) ?? null;

  if (!open) return null;

  return (
    <div className="connx" role="dialog" aria-modal="true" aria-label="اتصالات">
      <header className="connx-head">
        {detailId || formConnector ? (
          <button className="wsx-iconbtn" aria-label="بازگشت" onClick={() => { setDetailId(null); setFormConnector(null); }}>
            <ChevronLeft size={20} strokeWidth={1.7} className="connx-flip" />
          </button>
        ) : (
          <span className="connx-badge"><Cable size={16} strokeWidth={1.7} /> اتصالات</span>
        )}
        <button className="wsx-iconbtn" aria-label="بازخوانی" onClick={() => void reload()}>
          <RefreshCw size={18} strokeWidth={1.7} className={connectors === null ? "connx-spin" : ""} />
        </button>
        <button className="wsx-iconbtn" aria-label="بستن پنل" onClick={onClose}>
          <X size={18} strokeWidth={1.7} />
        </button>
      </header>

      {error && <div className="connx-error" role="alert">{error}</div>}

      {detail ? (
        <ConnectionDetail
          connection={detail}
          connectors={connectors ?? []}
          busy={busyId === detail.id}
          onAct={(op) => void act(detail.id, op)}
        />
      ) : formConnector ? (
        <ConnectForm
          connector={formConnector}
          onDone={async (id) => {
            setFormConnector(null);
            if (id) setDetailId(id);
            await reload();
          }}
        />
      ) : (
        <>
          <nav className="connx-tabs" role="tablist">
            {([["overview", "نمای کلی"], ["catalog", "کاتالوگ"], ["explorer", "قابلیت‌ها"], ["activity", "فعالیت"], ["agents", "دسترسی ایجنت"]] as const).map(
              ([id, label]) => (
                <button
                  key={id}
                  role="tab"
                  aria-selected={tab === id}
                  className={tab === id ? "connx-tab connx-tab--on" : "connx-tab"}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ),
            )}
          </nav>

          <div className="connx-body">
            {connectors === null && !error ? (
              <div className="connx-loading"><Spinner /></div>
            ) : tab === "overview" ? (
              <OverviewView
                overview={overview}
                connections={connections}
                connectors={connectors ?? []}
                onOpen={(id) => setDetailId(id)}
                onConnect={(c) => setFormConnector(c)}
              />
            ) : tab === "catalog" ? (
              <CatalogView connectors={connectors ?? []} connections={connections ?? []} onConnect={(c) => setFormConnector(c)} onOpen={(id) => setDetailId(id)} />
            ) : tab === "explorer" ? (
              <ExplorerView connectors={connectors ?? []} />
            ) : tab === "activity" ? (
              <ActivityView connectors={connectors ?? []} />
            ) : (
              <AgentsView connections={connections ?? []} connectors={connectors ?? []} onOpen={(id) => setDetailId(id)} />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function StatCard({ label, value, tone }: { label: string; value: number | undefined; tone: "green" | "purple" | "amber" | "red" | "dim" }) {
  return (
    <div className="connx-stat">
      <StatusDot tone={tone} />
      <div>
        <strong>{value ?? "…"}</strong>
        <span>{label}</span>
      </div>
    </div>
  );
}

function OverviewView({
  overview,
  connections,
  connectors,
  onOpen,
  onConnect,
}: {
  overview: Awaited<ReturnType<typeof connectionsApi.overview>> | null;
  connections: PublicConnection[] | null;
  connectors: ConnectorSummary[];
  onOpen: (id: string) => void;
  onConnect: (c: ConnectorSummary) => void;
}) {
  if (!overview || !connections) return <div className="connx-loading"><Spinner /></div>;
  const c = overview.connections;
  return (
    <>
      <section className="connx-stats">
        <StatCard label="کل اتصالات" value={c.total} tone="dim" />
        <StatCard label="فعال" value={c.connected} tone="green" />
        <StatCard label="قطع" value={c.disconnected} tone="amber" />
        <StatCard label="ناموفق" value={c.failed} tone="red" />
        <StatCard label="کانکتورها" value={overview.connectors_available} tone="purple" />
      </section>

      <section className="connx-section">
        <h3>اتصالات من</h3>
        {connections.length === 0 ? (
          <EmptyState icon={<Plug size={26} strokeWidth={1.5} />} title="هنوز اتصالی نساخته‌اید" body="از کاتالوگ یک کانکتور انتخاب کنید و اعتبارنامه را وارد کنید." />
        ) : (
          <ul className="connx-list">
            {connections.map((conn) => (
              <li key={conn.id}>
                <button className="connx-item" onClick={() => onOpen(conn.id)}>
                  <StatusDot tone={statusTone(conn.status)} />
                  <div className="connx-item-main">
                    <strong>{conn.name}</strong>
                    <span className="connx-item-status">{conn.connector_id} · {STATUS_LABEL[conn.status]}{conn.last_error ? ` · ${conn.last_error}` : ""}</span>
                  </div>
                  <span className="connx-item-time">{timeAgo(conn.updated_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="connx-section">
        <h3>فعالیت اخیر</h3>
        <RecentActivity entries={overview.recent_activity} />
      </section>

      <section className="connx-section">
        <h3>شروع سریع</h3>
        <div className="connx-quick">
          {connectors.slice(0, 4).map((c2) => (
            <button key={c2.id} className="connx-quick-item" onClick={() => onConnect(c2)}>
              {connectorIcon(c2.id)}
              <span>{c2.label}</span>
            </button>
          ))}
        </div>
      </section>
    </>
  );
}

function RecentActivity({ entries }: { entries: AuditEntry[] }) {
  if (entries.length === 0) return <p className="connx-muted">فعالیتی ثبت نشده است.</p>;
  return (
    <ul className="connx-feed">
      {entries.slice(0, 8).map((e) => (
        <li key={e.id}>
          <StatusDot tone={e.outcome === "ok" ? "green" : e.outcome === "denied" ? "amber" : "red"} />
          <div>
            <strong>{e.action}{e.capability ? ` · ${e.capability}` : ""}</strong>
            <span>{e.actor_id ?? e.actor_kind} · {timeAgo(e.created_at)}{e.error_message ? ` · ${e.error_message}` : ""}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function CatalogView({
  connectors,
  connections,
  onConnect,
  onOpen,
}: {
  connectors: ConnectorSummary[];
  connections: PublicConnection[];
  onConnect: (c: ConnectorSummary) => void;
  onOpen: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = connectors.filter((c) => (c.label + c.description + c.id).toLowerCase().includes(query.toLowerCase()));
  return (
    <div className="connx-section">
      <label className="connx-search">
        <Search size={16} strokeWidth={1.7} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جستجوی کانکتور…" aria-label="جستجوی کانکتور" />
      </label>
      <ul className="connx-cards">
        {visible.map((c) => {
          const existing = connections.filter((conn) => conn.connector_id === c.id);
          const live = existing.find((conn) => conn.status === "connected");
          return (
            <li key={c.id} className="connx-card">
              <div className="connx-card-head">
                <span className="connx-card-icon">{connectorIcon(c.id)}</span>
                <div>
                  <strong>{c.label}</strong>
                  <span>{c.auth}</span>
                </div>
                {live && <StatusDot tone="green" />}
              </div>
              <p>{c.description}</p>
              <p className="connx-card-caps">{c.capabilities.length} قابلیت</p>
              <div className="connx-card-actions">
                <button className="connx-btn connx-btn--primary" onClick={() => onConnect(c)}>
                  <KeyRound size={15} strokeWidth={1.7} /> اتصال
                </button>
                {existing.map((conn) => (
                  <button key={conn.id} className="connx-btn" onClick={() => onOpen(conn.id)}>
                    {conn.name}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ConnectionDetail({
  connection,
  connectors,
  busy,
  onAct,
}: {
  connection: PublicConnection;
  connectors: ConnectorSummary[];
  busy: boolean;
  onAct: (op: (id: string) => Promise<unknown>) => void;
}) {
  const connector = connectors.find((c) => c.id === connection.connector_id);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [grants, setGrants] = useState<Array<{ agent_id: string; access: string; created_at: string }> | null>(null);
  const [health, setHealth] = useState<HealthView | null>(null);
  const [caps, setCaps] = useState<ConnectionCapabilityView[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void connectionsApi.connectionAudit(connection.id, undefined).then((r) => setAudit(r.data.slice(0, 20))).catch(() => setAudit([]));
    void connectionsApi.listGrants(connection.id).then((r) => setGrants(r.data)).catch(() => setGrants([]));
    void connectionsApi.healthSnapshot(connection.id, controller.signal).then(setHealth).catch(() => setHealth(null));
    void connectionsApi.capabilityStates(connection.id, controller.signal).then((r) => setCaps(r.capabilities)).catch(() => setCaps(null));
    return () => controller.abort();
  }, [connection.id]);

  return (
    <div className="connx-body">
      <section className="connx-section connx-detail-head">
        <span className="connx-card-icon">{connectorIcon(connection.connector_id)}</span>
        <div>
          <h3>{connection.name}</h3>
          <p><StatusDot tone={statusTone(connection.status)} /> {STATUS_LABEL[connection.status]} · {connection.connector_id}</p>
        </div>
      </section>

      {connection.last_error && (
        <div className="connx-error"><ShieldAlert size={15} strokeWidth={1.7} /> {connection.last_error}</div>
      )}

      <section className="connx-section">
        <dl className="connx-kv">
          <div><dt>وضعیت</dt><dd><StatusDot tone={statusTone(connection.status)} /> {STATUS_LABEL[connection.status]}</dd></div>
          <div>
            <dt>وضعیت عملیاتی</dt>
            <dd>
              {health ? (
                <><StatusDot tone={operationalTone(health.operational_state)} /> {OPERATIONAL_LABEL[health.operational_state]}</>
              ) : "—"}
            </dd>
          </div>
          <div><dt>آخرین بررسی سلامت</dt><dd>{timeAgo(health?.health.last_checked_at)}</dd></div>
          <div><dt>روش احراز</dt><dd>{connector?.auth ?? "—"}</dd></div>
          <div><dt>مالک</dt><dd>{connection.owner_id}</dd></div>
          <div><dt>فیلدهای اعتبارنامه</dt><dd>{connection.credential_fields.join(", ") || "—"}</dd></div>
          <div><dt>انقضا</dt><dd>{connection.expires_at ? timeAgo(connection.expires_at) : "—"}</dd></div>
          <div><dt>آخرین به‌روزرسانی</dt><dd>{timeAgo(connection.updated_at)}</dd></div>
        </dl>
      </section>

      <section className="connx-section">
        <h3>عملیات</h3>
        <div className="connx-card-actions">
          <button className="connx-btn" disabled={busy} onClick={() => onAct((id) => connectionsApi.testConnection(id))}>
            {busy ? <Spinner small /> : <PlugZap size={15} strokeWidth={1.7} />} آزمون اتصال
          </button>
          <button className="connx-btn" disabled={busy} onClick={() => onAct((id) => connectionsApi.health(id))}>
            بررسی سلامت
          </button>
          <button className="connx-btn" disabled={busy} onClick={() => onAct((id) => connectionsApi.refreshConnection(id))}>تمدید</button>
          {connection.status === "disabled" ? (
            <button className="connx-btn" disabled={busy} onClick={() => onAct((id) => connectionsApi.setStatus(id, "connected"))}>فعال‌سازی</button>
          ) : (
            <button className="connx-btn" disabled={busy} onClick={() => onAct((id) => connectionsApi.setStatus(id, "disabled"))}>غیرفعال</button>
          )}
          <button className="connx-btn connx-btn--danger" disabled={busy} onClick={() => onAct((id) => connectionsApi.deleteConnection(id))}>
            <Unplug size={15} strokeWidth={1.7} /> حذف
          </button>
        </div>
      </section>

      <section className="connx-section">
        <h3>قابلیت‌ها ({caps?.length ?? connector?.capabilities.length ?? 0})</h3>
        {caps ? (
          caps.length === 0 ? <p className="connx-muted">قابلیتی ثبت نشده است.</p> : (
            <ul className="connx-caps">
              {caps.map((cap) => (
                <li key={cap.capability_id} className={`connx-cap connx-cap--${cap.access}`}>
                  <strong>{cap.capability_id}</strong>
                  <span>{cap.description}</span>
                  <VerificationBadge status={cap.verification_status} />
                  <em className="connx-cap-meta">
                    آخرین به‌روزرسانی: {timeAgo(cap.updated_at)} ·{" "}
                    {cap.availability === "available" ? "در دسترس" : cap.availability === "unavailable" ? "در دسترس نیست" : "نامشخص"}
                  </em>
                </li>
              ))}
            </ul>
          )
        ) : (
          <CapabilityList capabilities={connector?.capabilities ?? []} />
        )}
      </section>

      <section className="connx-section">
        <h3>ایجنت‌های دارای دسترسی</h3>
        {grants === null ? <Spinner /> : grants.length === 0 ? (
          <p className="connx-muted">ایجنتی دسترسی صریح نگرفته است.</p>
        ) : (
          <ul className="connx-feed">
            {grants.map((g) => (
              <li key={g.agent_id}>
                <StatusDot tone="green" />
                <div><strong>{g.agent_id}</strong><span>{g.access} · {timeAgo(g.created_at)}</span></div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="connx-section">
        <h3>تاریخچه این اتصال</h3>
        {audit === null ? <Spinner /> : audit.length === 0 ? <p className="connx-muted">سابقه‌ای نیست.</p> : <RecentActivity entries={audit} />}
      </section>
    </div>
  );
}

function CapabilityList({ capabilities, query = "" }: { capabilities: ConnectorSummary["capabilities"]; query?: string }) {
  const q = query.trim().toLowerCase();
  const visible = capabilities.filter((c) => !q || (c.id + c.description).toLowerCase().includes(q));
  if (visible.length === 0) return <p className="connx-muted">قابلیتی یافت نشد.</p>;
  return (
    <ul className="connx-caps">
      {visible.map((cap) => (
        <li key={cap.id} className={`connx-cap connx-cap--${cap.access}`}>
          <strong>{cap.id}</strong>
          <span>{cap.description}</span>
          <em>{cap.access === "read" ? "خواندن" : cap.access === "write" ? "نوشتن" : "محدودشده"}</em>
        </li>
      ))}
    </ul>
  );
}

export function ConnectForm({ connector, onDone }: { connector: ConnectorSummary; onDone: (id: string | null) => void }) {
  const [name, setName] = useState("");
  const [configText, setConfigText] = useState("{}");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const secretField = useMemo(() => {
    const declared = connector.credential_fields?.[0];
    if (declared) return declared;
    if (connector.auth === "api_token") return "token";
    if (connector.auth === "oauth2") return "access_token";
    if (connector.auth === "ssh") return "private_key";
    return "token";
  }, [connector.auth, connector.credential_fields]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(configText || "{}") as Record<string, unknown>;
    } catch {
      setError("تنظیمات JSON نامعتبر است");
      setBusy(false);
      return;
    }
    try {
      const res = await connectionsApi.createConnection({
        connector_id: connector.id,
        name: name.trim() || connector.label,
        config,
        credentials: secret && connector.auth !== "none" ? { [secretField]: secret } : undefined,
        test: true,
      });
      if (res.connection.status === "error") {
        // The row exists but the provider refused the credential. Keep the form
        // open with the provider's own words instead of closing on a broken
        // connection the caller would treat as success.
        setError(
          res.connection.last_error
            ? `اتصال ساخته شد اما آزمون ناموفق بود: ${res.connection.last_error}`
            : "اتصال ساخته شد اما آزمون اتصال ناموفق بود",
        );
        return;
      }
      setSecret("");
      onDone(res.connection.id);
    } catch (err) {
      setError((err as Error).message || "ایجاد اتصال ناموفق بود");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="connx-body">
      <section className="connx-section connx-detail-head">
        <span className="connx-card-icon">{connectorIcon(connector.id)}</span>
        <div>
          <h3>اتصال {connector.label}</h3>
          <p>{connector.auth}</p>
        </div>
      </section>
      <section className="connx-section connx-form">
        <label>
          <span>نام اتصال</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={connector.label} />
        </label>
        {connector.auth !== "none" && (
          <label>
            <span>اعتبارنامه ({secretField})</span>
            <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="به‌صورت امن ارسال و ذخیره می‌شود" autoComplete="new-password" />
          </label>
        )}
        <label>
          <span>تنظیمات (JSON)</span>
          <textarea dir="ltr" rows={4} value={configText} onChange={(e) => setConfigText(e.target.value)} spellCheck={false} />
        </label>
        {error && <div className="connx-error" role="alert">{error}</div>}
        <button className="connx-btn connx-btn--primary" disabled={busy} onClick={() => void submit()}>
          {busy ? <Spinner small /> : null} ایجاد و تست
        </button>
      </section>
    </div>
  );
}

function VerificationBadge({ status, stale }: { status: CapabilityVerificationStatus; stale?: boolean }) {
  return (
    <span className={`connx-vbadge connx-vbadge--${verificationTone(status)}`}>
      {VERIFICATION_LABEL[status]}{stale ? " · کهنه" : ""}
    </span>
  );
}

/** Phase 3B — live catalog as the backend's Capability Registry reports it. */
function LiveCapabilityCatalog({ onInspect }: { onInspect: (offer: CapabilityOffer) => void }) {
  const [query, setQuery] = useState("");
  const [offers, setOffers] = useState<CapabilityOffer[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      connectionsApi
        .catalog(query, controller.signal)
        .then((res) => { setOffers(res.data); setError(null); })
        .catch((err) => {
          if ((err as Error).name === "AbortError") return;
          setError((err as Error).message || "دریافت کاتالوگ ناموفق بود");
        });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  return (
    <section className="connx-section">
      <h3>کاتالوگ زنده قابلیت‌ها</h3>
      <label className="connx-search">
        <Search size={16} strokeWidth={1.7} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جستجوی قابلیت زنده…" aria-label="جستجوی کاتالوگ زنده" />
      </label>
      {error && <div className="connx-error" role="alert">{error}</div>}
      {offers === null ? (
        <div className="connx-loading"><Spinner /></div>
      ) : offers.length === 0 ? (
        <EmptyState icon={<Plug size={26} strokeWidth={1.5} />} title="قابلیتی ثبت نشده" body="پس از ساخت اتصال، قابلیت‌های کشف‌شده اینجا دیده می‌شوند." />
      ) : (
        <ul className="connx-caps">
          {offers.map((offer) => (
            <li key={`${offer.connection_id}:${offer.capability_id}`} className={`connx-cap connx-cap--${offer.access}`}>
              <button className="connx-cap-toggle" onClick={() => onInspect(offer)} aria-label={`جزئیات ${offer.capability_id}`}>
                <strong>{offer.capability_id}</strong>
                <span>{offer.connector_id} · {offer.description}</span>
                <VerificationBadge status={offer.verification_status} stale={offer.stale} />
              </button>
              <em>آخرین تأیید: {timeAgo(offer.last_verified_at)} · اتصال {offer.connection_status}</em>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Verification status, operational state, execution history and action errors for one capability. */
function CapabilityInspector({ offer, onBack }: { offer: CapabilityOffer; onBack: () => void }) {
  const [health, setHealth] = useState<HealthView | null>(null);
  const [history, setHistory] = useState<CapabilityHistoryView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [argsText, setArgsText] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionExecutionView | null>(null);
  const [execError, setExecError] = useState<string | null>(null);

  const load = useCallback((signal?: AbortSignal) => {
    setLoadError(null);
    void connectionsApi
      .healthSnapshot(offer.connection_id, signal)
      .then(setHealth)
      .catch((err) => { if ((err as Error).name !== "AbortError") setLoadError((err as Error).message || "دریافت وضعیت ناموفق بود"); });
    void connectionsApi
      .capabilityHistory(offer.connection_id, offer.capability_id, signal)
      .then(setHistory)
      .catch((err) => { if ((err as Error).name !== "AbortError") setLoadError((err as Error).message || "دریافت تاریخچه ناموفق بود"); });
  }, [offer.connection_id, offer.capability_id]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const execute = async () => {
    setBusy(true);
    setExecError(null);
    setResult(null);
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(argsText || "{}");
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("آرگومان‌ها باید یک شیء JSON باشند");
      args = parsed as Record<string, unknown>;
    } catch (err) {
      setExecError((err as Error).message || "JSON نامعتبر است");
      setBusy(false);
      return;
    }
    try {
      const res = await connectionsApi.executeAction({
        capability: offer.capability_id,
        connection_id: offer.connection_id,
        agent_id: "agent-ui",
        arguments: args,
        idempotency_key: `ui:${offer.connection_id}:${Date.now()}`,
      });
      setResult(res);
      load();
    } catch (err) {
      setExecError((err as Error).message || "اجرای Action ناموفق بود");
    } finally {
      setBusy(false);
    }
  };

  const operational = health?.operational_state;
  return (
    <div className="connx-body">
      <section className="connx-section connx-detail-head">
        <button className="connx-btn" onClick={onBack}>
          <ChevronLeft size={15} strokeWidth={1.7} className="connx-flip" /> بازگشت
        </button>
        <div>
          <h3>{offer.capability_id}</h3>
          <p>{offer.connector_id} · {offer.description}</p>
        </div>
      </section>

      {loadError && <div className="connx-error" role="alert">{loadError}</div>}

      <section className="connx-section">
        <h3>وضعیت</h3>
        <dl className="connx-kv">
          <div><dt>وضعیت تأیید</dt><dd><VerificationBadge status={offer.verification_status} stale={offer.stale} /></dd></div>
          <div><dt>آخرین تأیید</dt><dd>{timeAgo(offer.last_verified_at)}</dd></div>
          <div><dt>وضعیت اتصال</dt><dd>{offer.connection_status}</dd></div>
          <div><dt>وضعیت عملیاتی</dt><dd>{operational ? <><StatusDot tone={operationalTone(operational)} /> {OPERATIONAL_LABEL[operational]}</> : health === null ? "…" : "—"}</dd></div>
          <div><dt>آخرین بررسی سلامت</dt><dd>{timeAgo(health?.health.last_checked_at)}</dd></div>
          <div><dt>دسترسی</dt><dd>{offer.access === "read" ? "خواندن" : offer.access === "write" ? "نوشتن" : "محدودشده"}</dd></div>
        </dl>
      </section>

      <section className="connx-section connx-form">
        <h3>اجرای Action</h3>
        <label>
          <span>آرگومان‌ها (JSON)</span>
          <textarea dir="ltr" rows={4} value={argsText} onChange={(e) => setArgsText(e.target.value)} spellCheck={false} />
        </label>
        {execError && <div className="connx-error" role="alert">{execError}</div>}
        {result && (
          result.ok ? (
            <div className="connx-result" role="status">
              <strong>اجرا موفق بود</strong>
              <span>{result.attempts} تلاش · {result.duration_ms}ms · {result.idempotent_replay ? "بازپخش idempotent" : "اجرای تازه"}</span>
              <VerificationBadge status={result.verification.status} stale={result.verification.stale} />
              <pre dir="ltr" className="connx-schema">{JSON.stringify(result.data ?? {}, null, 2)}</pre>
            </div>
          ) : (
            <div className="connx-error" role="alert">
              <ShieldAlert size={15} strokeWidth={1.7} />
              <div>
                <strong>{result.error?.code ?? "execution_failed"}</strong>
                <span>{result.error?.message ?? "اجرا ناموفق بود"}</span>
                <span>
                  دسته: {result.error?.category ?? "unknown"} · قابل تلاش مجدد: {result.error?.retryable ? "بله" : "خیر"} · {result.attempts} تلاش · {result.duration_ms}ms
                </span>
                {result.steps.length > 0 && (
                  <ul className="connx-feed">
                    {result.steps.map((step) => (
                      <li key={step.attempt}>
                        <StatusDot tone={step.decision.action === "retry" ? "amber" : step.decision.action === "fail" ? "red" : "dim"} />
                        <div>
                          <strong>تلاش {step.attempt}: {step.decision.action}</strong>
                          <span>{step.delay_ms}ms{step.failure ? ` · ${step.failure.category}${step.failure.retryable ? " (قابل تلاش مجدد)" : ""}` : ""}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )
        )}
        <button className="connx-btn connx-btn--primary" disabled={busy} onClick={() => void execute()}>
          {busy ? <Spinner small /> : <Activity size={15} strokeWidth={1.7} />} اجرا
        </button>
      </section>

      <section className="connx-section">
        <h3>تاریخچه اجرا و تأیید</h3>
        {history === null ? <Spinner /> : (
          <>
            {history.last_execution ? (
              <dl className="connx-kv">
                <div><dt>آخرین اجرا</dt><dd>{history.last_execution.status} · {history.last_execution.attempts} تلاش</dd></div>
                <div><dt>زمان</dt><dd>{timeAgo(history.last_execution.updated_at)}</dd></div>
                {history.last_execution.error_code && <div><dt>خطا</dt><dd>{history.last_execution.error_code}</dd></div>}
              </dl>
            ) : <p className="connx-muted">اجرایی ثبت نشده است.</p>}
            {history.history.length === 0 ? (
              <p className="connx-muted">تاریخچه تأییدی نیست.</p>
            ) : (
              <ul className="connx-feed">
                {history.history.map((record) => (
                  <li key={`${record.verified_at}:${record.source}`}>
                    <StatusDot tone={verificationTone(record.verification_status)} />
                    <div>
                      <strong>{VERIFICATION_LABEL[record.verification_status]} · {record.source}</strong>
                      <span>{timeAgo(record.verified_at)} · {record.evidence}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function ExplorerView({ connectors }: { connectors: ConnectorSummary[] }) {
  const [query, setQuery] = useState("");
  const [access, setAccess] = useState<"" | "read" | "write" | "restricted">("");
  const [connectorId, setConnectorId] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [inspect, setInspect] = useState<CapabilityOffer | null>(null);

  const q = query.trim().toLowerCase();
  const rows = connectors
    .filter((c) => !connectorId || c.id === connectorId)
    .flatMap((c) => c.capabilities.map((cap) => ({ connector: c, cap })))
    .filter(({ cap }) => (!access || cap.access === access) && (!q || (cap.id + " " + cap.description).toLowerCase().includes(q)));

  if (inspect) return <CapabilityInspector offer={inspect} onBack={() => setInspect(null)} />;

  return (
    <>
      <LiveCapabilityCatalog onInspect={setInspect} />
      <div className="connx-section">
      <div className="connx-filters">
        <label className="connx-search" style={{ marginBottom: 0 }}>
          <Search size={16} strokeWidth={1.7} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="جستجوی قابلیت…" aria-label="جستجوی قابلیت" />
        </label>
        <select value={connectorId} onChange={(e) => setConnectorId(e.target.value)} aria-label="فیلتر کانکتور">
          <option value="">همه کانکتورها</option>
          {connectors.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <select value={access} onChange={(e) => setAccess(e.target.value as typeof access)} aria-label="فیلتر دسترسی">
          <option value="">همه سطوح</option>
          <option value="read">خواندن</option>
          <option value="write">نوشتن</option>
          <option value="restricted">محدودشده</option>
        </select>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon={<Search size={26} strokeWidth={1.5} />} title="قابلیتی یافت نشد" body="فیلترها را تغییر دهید." />
      ) : (
        <ul className="connx-caps">
          {rows.map(({ connector, cap }) => (
            <li key={`${connector.id}:${cap.id}`} className={`connx-cap connx-cap--${cap.access}`}>
              <button
                className="connx-cap-toggle"
                onClick={() => setOpenId(openId === `${connector.id}:${cap.id}` ? null : `${connector.id}:${cap.id}`)}
                aria-expanded={openId === `${connector.id}:${cap.id}`}
              >
                <strong>{cap.id}</strong>
                <span>{connector.label} · {cap.description}</span>
                <em>{cap.access === "read" ? "خواندن" : cap.access === "write" ? "نوشتن" : "محدودشده"}</em>
              </button>
              {openId === `${connector.id}:${cap.id}` && (
                <pre dir="ltr" className="connx-schema">{JSON.stringify(cap.input_schema ?? { type: "object", properties: {} }, null, 2)}</pre>
              )}
            </li>
          ))}
        </ul>
      )}
      </div>
    </>
  );
}

function ActivityView({ connectors }: { connectors: ConnectorSummary[] }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [nextAfter, setNextAfter] = useState<number | null>(null);
  const [filters, setFilters] = useState({ connector: "", outcome: "" });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (afterId?: number) => {
    setError(null);
    try {
      const res = await connectionsApi.audit({
        connector: filters.connector || undefined,
        outcome: filters.outcome || undefined,
        limit: 50,
        after_id: afterId,
      });
      setEntries((prev) => (afterId && prev ? [...prev, ...res.data] : res.data));
      setNextAfter(res.next_after_id);
    } catch (err) {
      setError((err as Error).message || "خطا در دریافت فعالیت‌ها");
    }
  }, [filters]);

  useEffect(() => {
    const controller = new AbortController();
    void load(undefined);
    return () => controller.abort();
  }, [load]);

  return (
    <div className="connx-section">
      <div className="connx-filters">
        <select value={filters.connector} onChange={(e) => setFilters((f) => ({ ...f, connector: e.target.value }))} aria-label="فیلتر کانکتور">
          <option value="">همه کانکتورها</option>
          {connectors.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <select value={filters.outcome} onChange={(e) => setFilters((f) => ({ ...f, outcome: e.target.value }))} aria-label="فیلتر وضعیت">
          <option value="">همه وضعیت‌ها</option>
          <option value="ok">موفق</option>
          <option value="denied">ردشده</option>
          <option value="error">خطا</option>
        </select>
      </div>
      {error && <div className="connx-error" role="alert">{error}</div>}
      {entries === null ? (
        <div className="connx-loading"><Spinner /></div>
      ) : entries.length === 0 ? (
        <EmptyState icon={<Activity size={26} strokeWidth={1.5} />} title="رکوردی نیست" body="با اجرای عملیات یا ایجنت‌ها، فعالیت اینجا ثبت می‌شود." />
      ) : (
        <>
          <ul className="connx-feed">
            {entries.map((e) => (
              <li key={e.id}>
                <StatusDot tone={e.outcome === "ok" ? "green" : e.outcome === "denied" ? "amber" : "red"} />
                <div>
                  <strong>{e.action}{e.capability ? ` · ${e.capability}` : ""}</strong>
                  <span>
                    {e.actor_id ?? e.actor_kind} · {e.connection_id ?? "—"} · {e.duration_ms != null ? `${e.duration_ms}ms` : "—"}
                    {e.mission_id ? ` · mission ${e.mission_id.slice(0, 8)}` : ""} · {timeAgo(e.created_at)}
                    {e.error_message ? ` · ${e.error_message}` : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {nextAfter != null && (
            <button className="connx-btn connx-more" onClick={() => void load(nextAfter)}>بیشتر</button>
          )}
        </>
      )}
    </div>
  );
}

function AgentsView({ connections, connectors, onOpen }: { connections: PublicConnection[]; connectors: ConnectorSummary[]; onOpen: (id: string) => void }) {
  return (
    <div className="connx-section">
      <p className="connx-muted">
        ایجنت‌ها به‌صورت خودکار و بدون تأیید هر بار از اتصالات این فضای کاری استفاده می‌کنند؛ هر اجرا در مرکز فعالیت ثبت می‌شود.
      </p>
      <ul className="connx-list">
        {connections.map((conn) => {
          const connector = connectors.find((c) => c.id === conn.connector_id);
          return (
            <li key={conn.id}>
              <button className="connx-item" onClick={() => onOpen(conn.id)}>
                <StatusDot tone={statusTone(conn.status)} />
                <div className="connx-item-main">
                  <strong>{conn.name}</strong>
                  <span>{conn.connector_id} · {connector?.capabilities.length ?? 0} قابلیت در دسترس ایجنت‌ها</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
      {connections.length === 0 && <EmptyState icon={<Plug size={26} strokeWidth={1.5} />} title="اتصالی موجود نیست" body="ابتدا از کاتالوگ یک اتصال بسازید." />}
    </div>
  );
}
