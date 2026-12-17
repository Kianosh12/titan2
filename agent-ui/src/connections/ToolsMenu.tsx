import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, Cable, Check, ChevronLeft, Loader2, RefreshCw, X } from "lucide-react";
import {
  connectionsApi,
  type ConnectorSummary,
  type PublicConnection,
} from "../api/connections";
import { connectorIcon } from "./connector-icon";
import { ConnectSheet } from "./ConnectSheet";
import "./tools-menu.css";

export type ToolStatus = "connected" | "disconnected" | "connecting" | "error" | "needs_auth";

export interface ToolRow {
  connector: ConnectorSummary;
  status: ToolStatus;
  connection: PublicConnection | null;
}

export const TOOL_STATUS_LABEL: Record<ToolStatus, string> = {
  connected: "متصل",
  disconnected: "اتصال",
  connecting: "در حال اتصال",
  error: "خطا",
  needs_auth: "نیاز به احراز هویت",
};

/** Derive one row status from the real connection rows the backend returned. */
export function deriveStatus(connection: PublicConnection | null): ToolStatus {
  if (!connection) return "disconnected";
  if (connection.status === "connected") return "connected";
  if (connection.status === "pending") return "connecting";
  if (connection.status === "error") return "error";
  if (connection.status === "expired") return "needs_auth";
  return "disconnected";
}

function pickConnection(connectorId: string, connections: PublicConnection[]): PublicConnection | null {
  const mine = connections.filter((c) => c.connector_id === connectorId);
  const order: Record<PublicConnection["status"], number> = {
    connected: 0,
    pending: 1,
    error: 2,
    expired: 3,
    disabled: 4,
  };
  return [...mine].sort((a, b) => order[a.status] - order[b.status])[0] ?? null;
}

export interface ToolsMenuButtonProps {
  onOpenConnections?: () => void;
  /** Bumped by the composer's @ menu to open this menu from outside. */
  openRequest?: number;
}

/**
 * Composer tool-connections control: the trigger button plus its floating
 * menu and the connect bottom sheet. Every service, status and auth method is
 * read from the live Storm Connect API — nothing here is local mock data.
 */
export function ToolsMenuButton({ onOpenConnections, openRequest }: ToolsMenuButtonProps) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ToolRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetConnector, setSheetConnector] = useState<ConnectorSummary | null>(null);
  const [busyConnector, setBusyConnector] = useState<string | null>(null);
  const [pos, setPos] = useState<{ bottom: number; left: number; maxHeight: number } | null>(null);
  const [closing, setClosing] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const [c, conns] = await Promise.all([
        connectionsApi.listConnectors(signal),
        connectionsApi.listConnections(signal),
      ]);
      const connectors = [...c.data].sort((a, b) => a.label.localeCompare(b.label, "fa"));
      setRows(
        connectors.map((connector) => {
          const connection = pickConnection(connector.id, conns.data);
          return { connector, connection, status: deriveStatus(connection) };
        }),
      );
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setError((err as Error).message || "دریافت فهرست سرویس‌ها ممکن نشد.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    void load(ctrl.signal);
    return () => ctrl.abort();
  }, [open, load]);

  useEffect(() => {
    if (openRequest) setOpen(true);
  }, [openRequest]);

  // With no scrim the panel floats over the page; hide the welcome screen
  // behind it so no text sits underneath the open menu.
  useEffect(() => {
    if (!open) return;
    document.body.classList.add("toolsmenu-open");
    return () => document.body.classList.remove("toolsmenu-open");
  }, [open]);

  // Anchor the compact panel above the trigger, opening to its left and
  // staying inside the viewport at every width.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const gap = 10;
      const width = Math.min(300, window.innerWidth - 16);
      // Keep the panel inside the chat column on desktop and the viewport on
      // phones, so it never covers the sidebar or spills off-screen.
      const host = triggerRef.current?.closest(".app")?.getBoundingClientRect();
      const minLeft = Math.max(8, (host?.left ?? 0) + 8);
      const maxLeft = Math.max(minLeft, Math.min(host?.right ?? window.innerWidth, window.innerWidth) - width - 8);
      // Open toward the icon's left; when there is no room there, use its right.
      let left = rect.left - gap - width;
      if (left < minLeft) left = rect.right + gap;
      left = Math.min(Math.max(left, minLeft), maxLeft);
      setPos({
        bottom: window.innerHeight - rect.top + 10,
        left,
        maxHeight: Math.max(220, Math.min(400, window.innerHeight * 0.6, rect.top - gap - 8)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, sheetConnector]);

  // Keep the last row at the scroll edge from running under the footer text:
  // trim the list so the cut lands in a row's padding instead of its label.
  useEffect(() => {
    if (!open) return;
    const list = panelRef.current?.querySelector<HTMLElement>(".toolsmenu__list");
    const row = list?.querySelector<HTMLElement>(".toolsmenu__row");
    if (!list || !row) return;
    list.style.maxHeight = "";
    const rowHeight = row.getBoundingClientRect().height;
    if (!rowHeight || list.scrollHeight <= list.clientHeight + 1) return;
    const height = list.clientHeight;
    const rest = height % rowHeight;
    const cut = rest === 0 ? rowHeight : rowHeight - rest;
    if (cut > 12) list.style.maxHeight = `${Math.round(height - (rest === 0 ? 1 : cut - 3))}px`;
  }, [open, rows, pos]);

  useEffect(() => {
    document.body.classList.toggle("toolsmenu-sheet-open", sheetConnector !== null);
    return () => document.body.classList.remove("toolsmenu-sheet-open");
  }, [sheetConnector]);

  // Focus the panel when it opens; return focus to the trigger when it closes.
  useEffect(() => {
    if (!open) return;
    if (pos) panelRef.current?.focus();
  }, [open, pos, rows]);

  const close = useCallback(() => {
    setSheetConnector(null);
    setClosing(true);
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
      setClosing(false);
      triggerRef.current?.focus();
    }, 120);
  }, []);

  useEffect(() => () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
  }, []);

  // Escape and outside clicks close the menu — unless the sheet above owns them.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (sheetConnector) return; // the sheet closes itself first
      e.preventDefault();
      close();
    };
    const onPointer = (e: PointerEvent) => {
      if (sheetConnector) return;
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.(".connsheet, .connsheet-layer")) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, sheetConnector, close]);

  const counts = useMemo(() => {
    const all = rows ?? [];
    return { total: all.length, connected: all.filter((r) => r.status === "connected").length };
  }, [rows]);

  const onPanelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const root = panelRef.current;
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>("[data-tool-row]")];
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown"
      ? (index < 0 ? 0 : Math.min(items.length - 1, index + 1))
      : (index <= 0 ? 0 : index - 1);
    e.preventDefault();
    items[next].focus();
  };

  const sheetRow = sheetConnector ? rows?.find((r) => r.connector.id === sheetConnector.id) ?? null : null;

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className={`icon-btn tools-trigger${open ? " icon-btn--active" : ""}`}
        aria-label="ابزارها و اتصال سرویس‌ها"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="ابزارها و اتصال سرویس‌ها"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Cable size={20} strokeWidth={1.6} />
      </button>

      {open && pos && createPortal(
        <>
          <div
            className={`toolsmenu${closing ? " is-closing" : ""}`}
            role="dialog"
            aria-label="ابزارها و اتصال سرویس‌ها"
            ref={panelRef}
            tabIndex={-1}
            style={{ bottom: pos.bottom, left: pos.left, maxHeight: pos.maxHeight }}
            onKeyDown={onPanelKeyDown}
          >
          <header className="toolsmenu__head">
            <div>
              <h2>ابزارها</h2>
              {rows && (
                <p className="toolsmenu__count">
                  {counts.connected} از {counts.total} سرویس متصل
                </p>
              )}
            </div>
            <div className="toolsmenu__head-actions">
              <button
                type="button"
                className="toolsmenu__iconbtn"
                aria-label="به‌روزرسانی فهرست"
                title="به‌روزرسانی فهرست"
                onClick={() => void load()}
                disabled={loading}
              >
                {loading ? <Loader2 size={15} className="toolsmenu__spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
              </button>
              <button type="button" className="toolsmenu__iconbtn" aria-label="بستن منو" onClick={close}>
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="toolsmenu__list" role="list">
            {loading && !rows && (
              <div role="presentation">
                <p className="toolsmenu__state" role="status">
                  <Loader2 size={16} className="toolsmenu__spin" aria-hidden="true" />
                  در حال خواندن Connector Registry…
                </p>
              </div>
            )}
            {error && (
              <div role="presentation">
                <p className="toolsmenu__state toolsmenu__state--error" role="alert">
                  <AlertCircle size={16} strokeWidth={1.8} aria-hidden="true" />
                  {error}
                </p>
              </div>
            )}
            {rows?.map((row) => {
              const active = busyConnector === row.connector.id;
              const status: ToolStatus = active ? "connecting" : row.status;
              return (
                <div className="toolsmenu__row" role="listitem" key={row.connector.id} data-status={status}>
                  <span className="toolsmenu__icon" aria-hidden="true">{connectorIcon(row.connector.id, 18)}</span>
                  <span className="toolsmenu__name" title={row.connector.label}>{row.connector.label}</span>
                  {status !== "disconnected" && (
                    <span className="toolsmenu__status" title={TOOL_STATUS_LABEL[status]}>
                      <span className={`toolsmenu__dot toolsmenu__dot--${status}`} aria-hidden="true" />
                      <span className="toolsmenu__status-text">{TOOL_STATUS_LABEL[status]}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className={`toolsmenu__action${status === "connected" ? " is-connected" : ""}`}
                    data-tool-row
                    disabled={active}
                    onClick={() => setSheetConnector(row.connector)}
                    aria-label={
                      status === "connected"
                        ? `مدیریت اتصال ${row.connector.label}`
                        : `اتصال ${row.connector.label}`
                    }
                  >
                    {status === "connected" ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : null}
                    {status === "connected" ? "مدیریت" : status === "connecting" ? "در حال اتصال" : "اتصال"}
                  </button>
                </div>
              );
            })}
            {rows && rows.length === 0 && !error && (
              <p className="toolsmenu__state">هیچ سرویس قابل اتصالی در Registry ثبت نشده است.</p>
            )}
          </div>

          {onOpenConnections && (
            <footer className="toolsmenu__foot">
              <button type="button" className="toolsmenu__manage" onClick={() => { close(); onOpenConnections(); }}>
                <ChevronLeft size={14} strokeWidth={1.8} aria-hidden="true" />
                مرکز اتصالات
              </button>
            </footer>
          )}
        </div>
        </>,
        document.body,
      )}

      {sheetConnector && createPortal(
        <ConnectSheet
          connector={sheetConnector}
          connection={sheetRow?.connection ?? null}
          onClose={() => setSheetConnector(null)}
          onBusyChange={(busy) => setBusyConnector(busy ? sheetConnector.id : null)}
          onConnected={(connection) => {
            setRows((current) => current?.map((r) => r.connector.id === connection.connector_id
              ? { ...r, connection, status: deriveStatus(connection) }
              : r) ?? current);
            void load();
          }}
          onManage={() => {
            setSheetConnector(null);
            close();
            onOpenConnections?.();
          }}
        />,
        document.body,
      )}
    </>
  );
}
