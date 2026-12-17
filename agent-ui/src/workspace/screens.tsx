import { useRef, useState } from "react";
import {
  AlertTriangle,
  Atom,
  ChevronDown,
  ChevronRight,
  Code2,
  SquareTerminal as ConsoleIcon,
  Folder,
  FolderPlus,
  LayoutGrid,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Terminal,
  X,
  Bug,
  UploadCloud,
  MonitorPlay,
} from "lucide-react";
import type { TreeEntry } from "../api/workspace";
import type { WorkspaceController } from "./useWorkspaceController";
import { FileTree } from "./FileTree";
import { CodeEditor } from "./CodeEditor";
import { PreviewPanel } from "./PreviewPanel";
import { EmptyState, Glass, IconButton, Spinner, StatusDot } from "./ui";

export type Screen = "files" | "code" | "preview";
export type RowAction = "rename" | "delete" | "newFile" | "newFolder" | "upload";

export interface ScreenProps {
  c: WorkspaceController;
  go: (screen: Screen) => void;
  onOpenFile: (path: string) => void;
  onRowAction: (entry: TreeEntry, action: RowAction) => void;
  onNewFile: (parent?: string) => void;
  onNewFolder: (parent?: string) => void;
  onUpload: (parent?: string) => void;
  onProjectMenu: () => void;
  onOpenConsole: () => void;
  onOpenLogs: () => void;
  onClose: () => void;
}

function TabSwitch({
  screen,
  go,
  labels,
}: {
  screen: Screen;
  go: (s: Screen) => void;
  labels: { id: Screen; label: string; icon: React.ReactNode }[];
}) {
  return (
    <div className="wsx-tabswitch" role="tablist" aria-label="جابه‌جایی محیط">
      {labels.map((item) => {
        const active = (item.id === "code" ? screen === "code" : screen === item.id);
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`wsx-tab ${active ? "is-active" : ""}`}
            onClick={() => go(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ Files */

export function FilesScreen({ c, go, onOpenFile, onRowAction, onNewFile, onUpload, onProjectMenu, onClose }: ScreenProps) {
  const [filter, setFilter] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const meta = c.meta;
  const rootName = c.tree?.name ?? (c.projectPath === "." ? "workspace" : c.projectPath.split("/").pop()) ?? "workspace";

  return (
    <div className="wsx-screen" data-screen="files">
      <header className="wsx-topbar">
        <button type="button" className="wsx-projectpill" onClick={onProjectMenu}>
          <Folder size={18} strokeWidth={1.7} />
          <span>{meta?.name ?? rootName}</span>
          <ChevronDown size={16} strokeWidth={1.8} />
        </button>
        <div className="wsx-topbar-actions">
          <IconButton label="جست‌وجوی فایل" onClick={() => setSearchOpen((v) => !v)} aria-pressed={searchOpen}>
            <Search size={19} strokeWidth={1.7} />
          </IconButton>
          <div className="wsx-menu-anchor">
            <IconButton label="گزینه‌های بیشتر" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}>
              <MoreHorizontal size={20} strokeWidth={1.8} />
            </IconButton>
            {menuOpen && (
              <div className="wsx-menu wsx-menu--left" role="menu">
                <button role="menuitem" onClick={() => { setMenuOpen(false); c.refreshTree(); }}>تازه‌سازی فهرست</button>
                <button role="menuitem" onClick={() => { setMenuOpen(false); onProjectMenu(); }}>تغییر پروژه</button>
                <button role="menuitem" onClick={() => { setMenuOpen(false); go("preview"); }}>نمایش زنده پروژه</button>
                <button role="menuitem" onClick={() => { setMenuOpen(false); onClose(); }}>بازگشت به گفتگو</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <TabSwitch
        screen="files"
        go={go}
        labels={[
          { id: "files", label: "Files", icon: <Folder size={16} strokeWidth={1.8} /> },
          { id: "code", label: "Code", icon: <Code2 size={16} strokeWidth={1.8} /> },
        ]}
      />

      {searchOpen && (
        <div className="wsx-searchbar">
          <Search size={15} strokeWidth={1.8} />
          <input
            autoFocus
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="نام فایل یا مسیر…"
            aria-label="جست‌وجوی فایل"
          />
          {filter && (
            <IconButton label="پاک کردن جست‌وجو" onClick={() => setFilter("")}>
              <X size={15} strokeWidth={1.8} />
            </IconButton>
          )}
        </div>
      )}

      <Glass className="wsx-files">
        <div className="wsx-files-head">
          <span className="wsx-root">
            <span className="wsx-root-chev" aria-hidden="true">
              <ChevronDown size={16} strokeWidth={1.9} />
            </span>
            <span className="wsx-root-icon" aria-hidden="true">
              <Folder size={18} strokeWidth={1.6} />
            </span>
            <span dir="ltr">{rootName}</span>
          </span>
          <span className="wsx-count">{c.tree?.entries.filter((e) => !e.dir).length ?? 0} فایل</span>
          <button type="button" className="wsx-tree-more" aria-label="گزینه‌های ریشه" onClick={() => onNewFile(c.projectPath)}>
            <MoreHorizontal size={16} strokeWidth={1.8} />
          </button>
        </div>

        <div className="wsx-files-scroll">
          {c.treeState === "loading" && !c.tree && (
            <div className="wsx-skel" aria-label="در حال بارگذاری فایل‌ها">
              {[92, 74, 84, 64, 88, 70, 80].map((w, i) => (
                <div key={i} className="wsx-skel-row" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {c.treeState === "error" && (
            <div className="wsx-files-error" role="alert">
              <AlertTriangle size={18} strokeWidth={1.7} />
              <p>{c.treeError}</p>
              <button type="button" className="wsx-btn" onClick={c.refreshTree}>تلاش دوباره</button>
            </div>
          )}
          {c.treeState === "ready" && c.tree && (c.tree.entries.length === 0 || !c.tree.entries.some((e) => e.path.toLowerCase().includes(filter.toLowerCase()))) && (
            <EmptyState
              icon={<FolderPlus size={22} strokeWidth={1.6} />}
              title={filter ? "چیزی پیدا نشد" : "این پوشه خالی است"}
              body={filter ? "عبارت جست‌وجو را تغییر دهید." : "برای شروع یک فایل یا پوشه بسازید."}
              action={
                <button type="button" className="wsx-btn wsx-btn--primary" onClick={() => onNewFile(c.projectPath)}>
                  فایل جدید
                </button>
              }
            />
          )}
          {c.tree && c.tree.entries.length > 0 && (
            <FileTree
              entries={c.tree.entries}
              activePath={c.activePath}
              changed={c.changed}
              filter={filter}
              onOpen={onOpenFile}
              onAction={onRowAction}
            />
          )}
        </div>
      </Glass>

      <Glass className="wsx-framework">
        <span className={`wsx-fw-logo wsx-fw-logo--${meta?.framework ?? "static"}`} aria-hidden="true">
          {meta?.framework?.startsWith("react") ? <Atom size={22} strokeWidth={1.6} /> : meta?.framework === "vite" ? <LayoutGrid size={20} strokeWidth={1.6} /> : <Folder size={20} strokeWidth={1.6} />}
        </span>
        <span className="wsx-fw-body">
          <strong>{meta?.framework_label ?? "Workspace"}</strong>
          <small>
            {c.treeState === "loading" ? "در حال شناسایی پروژه…" : meta ? `${meta.package_manager} · ${meta.script ? `npm run ${meta.script}` : "بدون اسکریپت dev"}` : "—"}
          </small>
        </span>
        <span className={`wsx-badge ${meta?.ready ? "is-ready" : ""}`}>
          <StatusDot tone={meta?.ready ? "green" : "amber"} />
          {meta?.ready ? "Ready" : "نصب لازم"}
        </span>
      </Glass>

      <div className="wsx-toolbar" role="toolbar" aria-label="ابزارهای فایل">
        <button type="button" className="wsx-tool" onClick={() => onNewFile(c.projectPath)} aria-label="فایل جدید">
          <FolderPlus size={20} strokeWidth={1.6} />
          <span>فایل جدید</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => onUpload(c.projectPath)} aria-label="آپلود فایل">
          <UploadCloud size={20} strokeWidth={1.6} />
          <span>آپلود</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => void c.startPreview().then(() => go("preview"))} aria-label="اجرای پروژه">
          <Play size={20} strokeWidth={1.6} />
          <span>اجرا</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => go("preview")} aria-label="نمایش زنده">
          <MonitorPlay size={20} strokeWidth={1.6} />
          <span>Preview</span>
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------- Code */

export function CodeScreen({ c, go, onNewFile, onOpenLogs }: ScreenProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const active = c.activeFile;
  const parentDir = active?.path.includes("/") ? active.path.slice(0, active.path.lastIndexOf("/")) : c.projectPath;
  const fileName = active?.path.split("/").pop() ?? "";
  const canDebug = !!c.preview && c.preview.state === "ready";

  return (
    <div className="wsx-screen" data-screen="code">
      <header className="wsx-topbar">
        <IconButton label="بازگشت به فایل‌ها" onClick={() => go("files")}>
          <ChevronRight size={20} strokeWidth={1.8} />
        </IconButton>
        <span className="wsx-filetitle">
          <span className="wsx-atom" aria-hidden="true">
            <Atom size={20} strokeWidth={1.6} />
          </span>
          <span className="wsx-filetext">
            <strong dir="ltr">{fileName || "Code"}</strong>
            <small dir="ltr">{parentDir}</small>
          </span>
        </span>
        <div className="wsx-menu-anchor">
          <IconButton label="گزینه‌های ویرایشگر" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}>
            <MoreHorizontal size={20} strokeWidth={1.8} />
          </IconButton>
          {menuOpen && (
            <div className="wsx-menu wsx-menu--left" role="menu">
              <button role="menuitem" onClick={() => { setMenuOpen(false); void c.saveFile(); }}>ذخیره فایل</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); onOpenLogs(); }}>گزارش Preview</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); c.openFiles.forEach((f) => c.closeTab(f.path)); }}>بستن همه تب‌ها</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); go("preview"); }}>نمایش زنده</button>
            </div>
          )}
        </div>
      </header>

      <div className="wsx-tabs" role="tablist" aria-label="فایل‌های باز">
        <div className="wsx-tabs-scroll">
          {c.openFiles.map((file) => (
            <div
              key={file.path}
              role="tab"
              aria-selected={c.activePath === file.path}
              tabIndex={0}
              draggable
              onDragStart={() => setDragPath(file.path)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => { if (dragPath) c.reorderTabs(dragPath, file.path); setDragPath(null); }}
              className={`wsx-tabfile ${c.activePath === file.path ? "is-active" : ""}`}
              onClick={() => void c.openFile(file.path)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") void c.openFile(file.path); }}
            >
              <span className="wsx-tabfile-name" dir="ltr">{file.path.split("/").pop()}</span>
              {file.content !== file.original && <span className="wsx-tabfile-dot" aria-label="ذخیره‌نشده" />}
              <button
                type="button"
                className="wsx-tabfile-close"
                aria-label={`بستن ${file.path}`}
                onClick={(e) => { e.stopPropagation(); c.closeTab(file.path); }}
              >
                <X size={13} strokeWidth={2} />
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="wsx-tab-add" aria-label="باز کردن فایل جدید" onClick={() => { go("files"); onNewFile(parentDir); }}>
          <Plus size={16} strokeWidth={2} />
        </button>
      </div>

      <div className="wsx-editor-shell">
        {active ? (
          <CodeEditor
            path={active.path}
            content={active.content}
            loading={active.loading}
            error={active.error}
            dirty={active.content !== active.original}
            onChange={(value) => c.updateContent(active.path, value)}
            onSave={() => void c.saveFile()}
          />
        ) : (
          <EmptyState
            icon={<Code2 size={22} strokeWidth={1.6} />}
            title="فایلی باز نیست"
            body="از فهرست فایل‌ها یک فایل انتخاب کنید تا محتوای واقعی آن در ویرایشگر باز شود."
            action={
              <button type="button" className="wsx-btn wsx-btn--primary" onClick={() => go("files")}>
                رفتن به فایل‌ها
              </button>
            }
          />
        )}
      </div>

      <div className="wsx-toolbar" role="toolbar" aria-label="ابزارهای ویرایشگر">
        <button type="button" className="wsx-tool" onClick={() => void c.saveFile()} disabled={!active} aria-label="ذخیره">
          <Save size={19} strokeWidth={1.7} />
          <span>Save</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => void c.startPreview(true).then(() => go("preview"))} aria-label="اجرا">
          <Play size={19} strokeWidth={1.7} />
          <span>Run</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => { void c.runDiagnostics(); go("preview"); }} disabled={!canDebug} aria-label="عیب‌یابی">
          <Bug size={19} strokeWidth={1.7} />
          <span>Debug</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => setMenuOpen((v) => !v)} aria-label="بیشتر">
          <MoreHorizontal size={19} strokeWidth={1.8} />
          <span>More</span>
        </button>
      </div>

      {c.saveState !== "idle" && (
        <div className={`wsx-toast ${c.saveState === "error" ? "is-error" : ""}`} role="status">
          {c.saveState === "saving" ? <Spinner small /> : c.saveState === "saved" ? "ذخیره شد" : c.saveError}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- Preview */

export function PreviewScreen({ c, go, onProjectMenu, onClose }: ScreenProps) {
  const [device, setDevice] = useState<"mobile" | "tablet" | "desktop">("mobile");
  const [drawer, setDrawer] = useState<"console" | "logs" | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const logsEndRef = useRef<HTMLDivElement>(null);
  const logs = c.preview?.logs ?? [];
  const errors = c.diagnostics?.console_errors ?? [];

  const startOrRetry = () => void c.startPreview(c.preview?.state === "error");

  return (
    <div className="wsx-screen" data-screen="preview">
      <header className="wsx-topbar">
        <span className="wsx-home" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3.5 10.5 12 3.5l8.5 7" /><path d="M5.5 9.5V20h13V9.5" /></svg>
        </span>
        <span className="wsx-titleblock">
          <strong>Workspace</strong>
          <small>{c.meta?.name ?? "Project"}</small>
        </span>
        <div className="wsx-menu-anchor">
          <IconButton label="گزینه‌های بیشتر" onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}>
            <MoreHorizontal size={20} strokeWidth={1.8} />
          </IconButton>
          {menuOpen && (
            <div className="wsx-menu wsx-menu--left" role="menu">
              <button role="menuitem" onClick={() => { setMenuOpen(false); onProjectMenu(); }}>تغییر پروژه</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); startOrRetry(); }}>راه‌اندازی دوباره سرور</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); void c.stopPreview(); }}>توقف سرور</button>
              <button role="menuitem" onClick={() => { setMenuOpen(false); onClose(); }}>بازگشت به گفتگو</button>
            </div>
          )}
        </div>
      </header>

      <TabSwitch
        screen="preview"
        go={go}
        labels={[
          { id: "files", label: "Files", icon: <Folder size={16} strokeWidth={1.8} /> },
          { id: "preview", label: "Preview", icon: <Play size={15} strokeWidth={1.9} /> },
        ]}
      />

      <div className="wsx-preview-shell">
        <PreviewPanel
          device={device}
          setDevice={setDevice}
          preview={c.preview}
          diagnostics={c.diagnostics}
          reloadToken={c.reloadToken}
          onRetry={startOrRetry}
          onRefresh={() => { c.bumpReload(); void c.runDiagnostics(); }}
          onStop={() => void c.stopPreview()}
          hasProject={c.hasProject}
          checking={c.previewChecking}
          stopped={c.previewStopped}
          error={c.previewError}
          onPickProject={() => go("files")}
        />
      </div>

      {drawer && (
        <div className="wsx-drawer" role="dialog" aria-label={drawer === "console" ? "Console" : "Logs"}>
          <div className="wsx-drawer-head">
            <strong>{drawer === "console" ? "Console" : "Logs"}</strong>
            <span className="wsx-drawer-meta">
              {drawer === "console" ? `${errors.length} خطا` : `${logs.length} خط`}
            </span>
            <IconButton label="بستن" onClick={() => setDrawer(null)}>
              <X size={16} strokeWidth={1.9} />
            </IconButton>
          </div>
          {drawer === "console" ? (
            <div className="wsx-drawer-body" dir="ltr">
              {errors.length === 0 ? (
                <p className="wsx-drawer-empty">
                  {c.diagnostics ? "بدون خطای Runtime — Browser Engine صفحه را اجرا کرد." : "در حال بررسی صفحه با Browser Engine…"}
                </p>
              ) : (
                errors.map((err, i) => (
                  <p key={i} className="wsx-console-line">
                    <AlertTriangle size={13} strokeWidth={1.9} /> {err}
                  </p>
                ))
              )}
            </div>
          ) : (
            <div className="wsx-drawer-body" dir="ltr">
              {logs.length === 0 ? (
                <p className="wsx-drawer-empty">هنوز خروجی‌ای از Dev Server نیست.</p>
              ) : (
                logs.map((line) => (
                  <p key={line.seq} className={`wsx-logline wsx-logline--${line.stream}`}>
                    {line.text}
                  </p>
                ))
              )}
              <div ref={logsEndRef} />
            </div>
          )}
        </div>
      )}

      <div className="wsx-toolbar" role="toolbar" aria-label="ابزارهای پیش‌نمایش">
        <button type="button" className={`wsx-tool ${drawer === "console" ? "is-active" : ""}`} onClick={() => setDrawer(drawer === "console" ? null : "console")} aria-label="Console">
          <ConsoleIcon size={19} strokeWidth={1.7} />
          <span>Console</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className={`wsx-tool ${drawer === "logs" ? "is-active" : ""}`} onClick={() => setDrawer(drawer === "logs" ? null : "logs")} aria-label="Logs">
          <Terminal size={19} strokeWidth={1.7} />
          <span>Logs</span>
        </button>
        <span className="wsx-tool-sep" />
        <button type="button" className="wsx-tool" onClick={() => { c.bumpReload(); void c.runDiagnostics(); }} aria-label="Refresh">
          <RefreshCw size={19} strokeWidth={1.7} />
          <span>Refresh</span>
        </button>
      </div>
    </div>
  );
}
