import { useMemo, useState } from "react";
import {
  Activity,
  Bot,
  Cable,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  History,
  Map,
  MonitorSmartphone,
  Moon,
  Sun,
} from "lucide-react";

const PAGE_SIZE = 6;

interface Props {
  open: boolean;
  onClose: () => void;
  /** Only the current path's own history reaches the list, never another mode's. */
  conversations: { id: string; title: string }[];
  activeId: string;
  onSelect: (id: string) => void;
  emptyLabel: string;
  onOpenConnections: () => void;
  onOpenServices: () => void;
  onOpenMax?: () => void;
  onOpenWorkspace: () => void;
  onOpenRuntime: () => void;
  onOpenExplorer: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  open,
  onClose,
  conversations,
  activeId,
  onSelect,
  emptyLabel,
  onOpenConnections,
  onOpenServices,
  onOpenMax,
  onOpenWorkspace,
  onOpenRuntime,
  onOpenExplorer,
  dark,
  onToggleTheme,
}: Props) {
  const [page, setPage] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const pageCount = Math.max(1, Math.ceil(conversations.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visible = useMemo(
    () => (showAll ? conversations : conversations.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE)),
    [conversations, currentPage, showAll],
  );

  const closeOnMobile = () => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 1199px)").matches) {
      onClose();
    }
  };

  return (
    <>
      <div className={`sidebar-overlay ${open ? "is-open" : ""}`} onClick={onClose} />
      <aside className={`sidebar ${open ? "sidebar--open" : ""}`} aria-hidden={!open}>
        <div className="sidebar__top">
          <h2 className="sidebar__brand">دستیار</h2>
          <div className="sidebar__top-actions">
            <button className="sidebar__close" aria-label="بستن منو" onClick={onClose}>
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        <p className="sidebar__label">سرویس‌ها</p>
        <ul className="sidebar__list">
          <li>
            <button
              className="sidebar__item"
              aria-label="Agent Max"
              onClick={() => {
                onOpenMax?.();
                closeOnMobile();
              }}
            >
              <Bot size={18} strokeWidth={1.6} />
              <span>Agent Max</span>
            </button>
          </li>
          <li>
            <button
              className="sidebar__item"
              aria-label="Workspace"
              onClick={() => {
                onOpenWorkspace();
                closeOnMobile();
              }}
            >
              <FolderOpen size={18} strokeWidth={1.6} />
              <span>Workspace</span>
            </button>
          </li>
          <li>
            <button
              className="sidebar__item"
              onClick={() => {
                onOpenServices();
                closeOnMobile();
              }}
            >
              <Activity size={18} strokeWidth={1.6} />
              <span>سرویس‌ها</span>
            </button>
          </li>
          <li>
            <button
              className="sidebar__item"
              onClick={() => {
                onOpenConnections();
                closeOnMobile();
              }}
            >
              <Cable size={18} strokeWidth={1.6} />
              <span>پنل اتصالات</span>
            </button>
          </li>
          <li>
            <button
              className="sidebar__item"
              aria-label="Runtime"
              onClick={() => {
                onOpenRuntime();
                closeOnMobile();
              }}
            >
              <MonitorSmartphone size={18} strokeWidth={1.6} />
              <span>Runtime</span>
            </button>
          </li>
        </ul>

        <div className="sidebar__history-head">
          <p className="sidebar__label">تاریخچه پیام‌ها</p>
          <span className="sidebar__pager">
            <button
              className="sidebar__pager-btn"
              aria-label="صفحه قبل"
              disabled={showAll || currentPage === 0}
              onClick={() => setPage((value) => Math.max(0, value - 1))}
            >
              <ChevronRight size={15} />
            </button>
            <span className="sidebar__pager-count" aria-live="polite">
              {showAll ? conversations.length : `${currentPage + 1}/${pageCount}`}
            </span>
            <button
              className="sidebar__pager-btn"
              aria-label="صفحه بعد"
              disabled={showAll || currentPage >= pageCount - 1}
              onClick={() => setPage((value) => Math.min(pageCount - 1, value + 1))}
            >
              <ChevronLeft size={15} />
            </button>
          </span>
        </div>
        <ul className="sidebar__list sidebar__history">
          {conversations.length === 0 && <li className="sidebar__empty">{emptyLabel}</li>}
          {visible.map((c) => (
            <li key={c.id}>
              <button
                className={`sidebar__item ${c.id === activeId ? "is-active" : ""}`}
                onClick={() => { onSelect(c.id); onClose(); }}
              >
                <History size={18} strokeWidth={1.6} />
                <span className="sidebar__chat-title">{c.title}</span>
              </button>
            </li>
          ))}
        </ul>

        {conversations.length > PAGE_SIZE && (
          <button className="sidebar__more" onClick={() => setShowAll((value) => !value)}>
            <ChevronDown size={16} className={showAll ? "is-flipped" : undefined} />
            <span>{showAll ? "نمایش صفحه‌ای" : `همه گفتگوها (${conversations.length.toLocaleString("fa-IR")})`}</span>
          </button>
        )}

        <div className="sidebar__spacer" />

        <div className="sidebar__bottom">
          <span>سازنده پروفایل</span>
          <span className="sidebar__badges">
            <button
              className="fab"
              aria-label={dark ? "حالت روشن" : "حالت تیره"}
              title={dark ? "حالت روشن" : "حالت تیره"}
              onClick={onToggleTheme}
            >
              {dark ? <Sun size={18} strokeWidth={1.6} /> : <Moon size={18} strokeWidth={1.6} />}
            </button>
            <button className="fab fab--accent" aria-label="کاوشگر" onClick={onOpenExplorer}>
              <Map size={18} strokeWidth={1.6} />
            </button>
            <button className="fab" aria-label="پرونده‌ها" onClick={onOpenWorkspace}>
              <FolderOpen size={18} strokeWidth={1.6} />
            </button>
          </span>
        </div>
      </aside>
    </>
  );
}
