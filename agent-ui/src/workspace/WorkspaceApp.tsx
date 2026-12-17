import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Folder, FolderOpen, MonitorPlay, RefreshCw, Save, Settings2, Sparkles, UploadCloud, X } from "lucide-react";
import type { TreeEntry } from "../api/workspace";
import { CodeScreen, FilesScreen, PreviewScreen, type RowAction, type Screen } from "./screens";
import { CodeEditor } from "./CodeEditor";
import { FileTree } from "./FileTree";
import { PreviewPanel, type Device } from "./PreviewPanel";
import { useWorkspaceController } from "./useWorkspaceController";
import { EmptyState, IconButton, Sheet, Spinner, StatusDot } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  initialScreen?: Screen;
  /** A file named in a chat answer: open it in the editor as soon as the IDE is shown. */
  initialFile?: { path: string; at: number } | null;
}

type DialogState =
  | { kind: "newFile" | "newFolder"; parent: string }
  | { kind: "rename"; entry: TreeEntry }
  | { kind: "delete"; entry: TreeEntry }
  | { kind: "settings" }
  | { kind: "projects" }
  | null;

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    setMatches(mql.matches);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

export function WorkspaceApp({ open, onClose, initialScreen = "files", initialFile = null }: Props) {
  const c = useWorkspaceController();
  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pathValue, setPathValue] = useState("");
  const [device, setDevice] = useState<Device>("mobile");
  const uploadRef = useRef<HTMLInputElement>(null);
  const uploadParent = useRef<string | undefined>(undefined);
  const wide = useMedia("(min-width: 1100px)");
  const [railWidth, setRailWidth] = useState(300);
  const [previewWidth, setPreviewWidth] = useState(420);
  const splitRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialog) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, dialog]);

  useEffect(() => {
    if (!c.notice) return;
    const id = window.setTimeout(c.clearNotice, 2600);
    return () => window.clearTimeout(id);
  }, [c.notice, c.clearNotice]);

  const openFile = useCallback(
    (path: string) => {
      void c.openFile(path);
      setScreen("code");
    },
    [c],
  );

  useEffect(() => {
    if (!open) return;
    // Opening the IDE is enough to learn the real server state, at any width.
    void c.refreshPreview();
    // Files the run just wrote must be listed without a manual refresh.
    void c.refreshTree();
  }, [open, c.refreshPreview, c.refreshTree]);

  // A file named in a chat answer: jump straight to it. `at` makes a second
  // click on the same path a new request instead of a no-op.
  const handledFile = useRef<number | null>(null);
  useEffect(() => {
    if (!open || !initialFile) return;
    if (handledFile.current === initialFile.at) return;
    handledFile.current = initialFile.at;
    void c.revealFile(initialFile.path);
    // On a phone the IDE shows one screen at a time: land on the editor, not the list.
    setScreen("code");
  }, [open, initialFile, c.revealFile]);

  const go = useCallback((next: Screen) => {
    if (next === "preview") void c.refreshPreview();
    setScreen(next);
  }, [c]);

  const onRowAction = useCallback(
    (entry: TreeEntry, action: RowAction) => {
      setDialogError(null);
      if (action === "newFile") {
        setDialog({ kind: "newFile", parent: entry.dir ? entry.path : c.projectPath });
        setName("");
      } else if (action === "newFolder") {
        setDialog({ kind: "newFolder", parent: entry.dir ? entry.path : c.projectPath });
        setName("");
      } else if (action === "rename") {
        setDialog({ kind: "rename", entry });
        setPathValue(entry.path);
      } else if (action === "delete") {
        setDialog({ kind: "delete", entry });
      } else if (action === "upload") {
        uploadParent.current = entry.dir ? entry.path : c.projectPath;
        uploadRef.current?.click();
      }
    },
    [c.projectPath],
  );

  const startNewFile = useCallback((parent?: string) => {
    setDialogError(null);
    setDialog({ kind: "newFile", parent: parent ?? c.projectPath });
    setName("");
  }, [c.projectPath]);

  const startUpload = useCallback((parent?: string) => {
    uploadParent.current = parent ?? c.projectPath;
    uploadRef.current?.click();
  }, [c.projectPath]);

  const submitDialog = async () => {
    if (!dialog) return;
    setDialogBusy(true);
    setDialogError(null);
    try {
      if (dialog.kind === "newFile") {
        const trimmed = name.trim();
        if (!trimmed) throw new Error("نام فایل را وارد کنید");
        const created = await c.createFile(dialog.parent, trimmed);
        setScreen("code");
        void created;
      } else if (dialog.kind === "newFolder") {
        const trimmed = name.trim();
        if (!trimmed) throw new Error("نام پوشه را وارد کنید");
        await c.createFolder(dialog.parent, trimmed);
      } else if (dialog.kind === "rename") {
        if (!pathValue.trim() || pathValue === dialog.entry.path) {
          setDialog(null);
          return;
        }
        await c.renamePath(dialog.entry.path, pathValue.trim());
      } else if (dialog.kind === "delete") {
        await c.removeFile(dialog.entry.path);
      }
      setDialog(null);
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : String(err));
    } finally {
      setDialogBusy(false);
    }
  };

  if (!open) return null;

  const projectName = c.meta?.name ?? (c.projectPath === "." ? "workspace" : c.projectPath.split("/").pop());

  /* ------------------------------------------------------- desktop split */

  const onSplitter = (side: "rail" | "preview") => (e: React.PointerEvent<HTMLDivElement>) => {
    const container = splitRef.current;
    if (!container) return;
    e.preventDefault();
    const rect = container.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const x = ev.clientX - rect.left;
      if (side === "rail") setRailWidth(Math.min(Math.max(x, 220), rect.width * 0.4));
      else setPreviewWidth(Math.min(Math.max(rect.width - x, 280), rect.width * 0.55));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("wsx-resizing");
    };
    document.body.classList.add("wsx-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const splitView = (
    <div className="wsx-split" ref={splitRef} style={{ gridTemplateColumns: `${railWidth}px 6px minmax(0,1fr) 6px ${previewWidth}px` }}>
      <section className="wsx-pane" aria-label="فایل‌ها">
        <div className="wsx-pane-head">
          <span className="wsx-pane-title"><Folder size={16} strokeWidth={1.7} /> {projectName}</span>
          <div className="wsx-pane-actions">
            <IconButton label="تغییر پروژه" onClick={() => { setDialogError(null); setDialog({ kind: "projects" }); }}>
              <FolderOpen size={16} strokeWidth={1.8} />
            </IconButton>
            <IconButton label="فایل جدید" onClick={() => startNewFile()}>
              <Sparkles size={16} strokeWidth={1.8} />
            </IconButton>
            <IconButton label="تازه‌سازی" onClick={c.refreshTree}>
              <RefreshCw size={16} strokeWidth={1.8} />
            </IconButton>
          </div>
        </div>
        <div className="wsx-pane-tree">
          {c.tree ? (
            <FileTree entries={c.tree.entries} activePath={c.activePath} changed={c.changed} filter="" onOpen={(p) => void c.openFile(p)} onAction={onRowAction} />
          ) : (
            <div className="wsx-skel">{c.treeError ? <p className="wsx-inline-error">{c.treeError}</p> : <Spinner />}</div>
          )}
        </div>
        <div className="wsx-pane-foot">
          <StatusDot tone={c.meta?.ready ? "green" : "amber"} />
          <span>{c.meta?.framework_label ?? "—"}</span>
          <span className="wsx-pane-dot">·</span>
          <span>{c.meta?.package_manager ?? ""}</span>
        </div>
      </section>
      <div className="wsx-splitter" role="separator" aria-orientation="vertical" tabIndex={0} onPointerDown={onSplitter("rail")} aria-label="تغییر عرض فایل‌ها" />

      <section className="wsx-pane wsx-pane--editor" aria-label="ویرایشگر">
        <div className="wsx-pane-tabs">
          {c.openFiles.length === 0 && <span className="wsx-pane-hint">یک فایل از فهرست باز کنید</span>}
          {c.openFiles.map((f) => (
            <button
              key={f.path}
              type="button"
              className={`wsx-minitab ${c.activePath === f.path ? "is-active" : ""}`}
              onClick={() => void c.openFile(f.path)}
            >
              <span dir="ltr">{f.path.split("/").pop()}</span>
              {f.content !== f.original && <span className="wsx-tabfile-dot" />}
              <span className="wsx-minitab-x" role="button" tabIndex={-1} aria-label={`بستن ${f.path}`} onClick={(e) => { e.stopPropagation(); c.closeTab(f.path); }}>
                <X size={12} strokeWidth={2} />
              </span>
            </button>
          ))}
          <button type="button" className="wsx-savebtn" onClick={() => void c.saveFile()} disabled={!c.activeFile}>
            <Save size={15} strokeWidth={1.8} /> ذخیره
          </button>
        </div>
        <div className="wsx-pane-editor">
          {c.activeFile ? (
            <CodeEditor
              path={c.activeFile.path}
              content={c.activeFile.content}
              loading={c.activeFile.loading}
              error={c.activeFile.error}
              dirty={c.activeFile.content !== c.activeFile.original}
              onChange={(v) => c.updateContent(c.activeFile!.path, v)}
              onSave={() => void c.saveFile()}
            />
          ) : (
            <EmptyState icon={<Folder size={20} strokeWidth={1.6} />} title="ویرایشگر خالی است" body="از ستون فایل‌ها یک فایل باز کنید؛ محتوای واقعی همان فایل روی دیسک خوانده می‌شود." />
          )}
        </div>
      </section>
      <div className="wsx-splitter" role="separator" aria-orientation="vertical" tabIndex={0} onPointerDown={onSplitter("preview")} aria-label="تغییر عرض پیش‌نمایش" />

      <section className="wsx-pane wsx-pane--preview" aria-label="پیش‌نمایش">
        <PreviewPanel
          device={device}
          setDevice={setDevice}
          preview={c.preview}
          diagnostics={c.diagnostics}
          reloadToken={c.reloadToken}
          onRetry={() => void c.startPreview(c.preview?.state === "error" || c.previewStopped)}
          onRefresh={() => { c.bumpReload(); void c.runDiagnostics(); }}
          onStop={() => void c.stopPreview()}
          hasProject={c.hasProject}
          checking={c.previewChecking}
          stopped={c.previewStopped}
          error={c.previewError}
          onPickProject={() => setDialog({ kind: "projects" })}
        />
      </section>
    </div>
  );

  return (
    <div className={`wsx ${wide ? "wsx--wide" : ""}`} dir="rtl" role="region" aria-label="Workspace IDE">
      <div className="wsx-aurora" aria-hidden="true" />
      <div className="wsx-appbar">
        <span className="wsx-brand">
          <span className="wsx-brand-text">
            <strong>Workspace</strong>
            <small>IDE · {projectName}</small>
          </span>
        </span>
        {!wide && (
          <nav className="wsx-floatnav" aria-label="ناوبری Workspace">
            <button type="button" className={`wsx-navbtn ${screen !== "preview" ? "is-active" : ""}`} onClick={() => go("files")} aria-label="Files">
              <Folder size={19} strokeWidth={1.8} />
            </button>
            <button type="button" className={`wsx-navbtn ${screen === "preview" ? "is-active" : ""}`} onClick={() => go("preview")} aria-label="Preview">
              <MonitorPlay size={19} strokeWidth={1.8} />
            </button>
          </nav>
        )}
        <div className="wsx-appbar-actions">
          <span className="wsx-conn" title="وضعیت پروژه">
            <StatusDot tone={c.meta?.ready ? "green" : "amber"} />
            {c.meta?.ready ? "آماده" : "در حال آماده‌سازی"}
          </span>
          <IconButton label="تنظیمات" onClick={() => setDialog({ kind: "settings" })}>
            <Settings2 size={18} strokeWidth={1.7} />
          </IconButton>
          <IconButton label="بستن Workspace" onClick={onClose}>
            <X size={19} strokeWidth={1.8} />
          </IconButton>
        </div>
      </div>

      <div className="wsx-stage">
        {wide ? (
          splitView
        ) : (
          <div className="wsx-stack">
            <div className={`wsx-layer ${screen === "files" ? "is-active" : ""}`} aria-hidden={screen !== "files"}>
              <FilesScreen
                c={c}
                go={go}
                onOpenFile={openFile}
                onRowAction={onRowAction}
                onNewFile={startNewFile}
                onNewFolder={(parent) => { setDialogError(null); setDialog({ kind: "newFolder", parent: parent ?? c.projectPath }); setName(""); }}
                onUpload={startUpload}
                onProjectMenu={() => setDialog({ kind: "projects" })}
                onOpenConsole={() => undefined}
                onOpenLogs={() => undefined}
                onClose={onClose}
              />
            </div>
            <div className={`wsx-layer ${screen === "code" ? "is-active" : ""}`} aria-hidden={screen !== "code"}>
              <CodeScreen
                c={c}
                go={go}
                onOpenFile={openFile}
                onRowAction={onRowAction}
                onNewFile={startNewFile}
                onNewFolder={(parent) => { setDialogError(null); setDialog({ kind: "newFolder", parent: parent ?? c.projectPath }); setName(""); }}
                onUpload={startUpload}
                onProjectMenu={() => setDialog({ kind: "projects" })}
                onOpenConsole={() => undefined}
                onOpenLogs={() => setScreen("preview")}
                onClose={onClose}
              />
            </div>
            <div className={`wsx-layer ${screen === "preview" ? "is-active" : ""}`} aria-hidden={screen !== "preview"}>
              <PreviewScreen
                c={c}
                go={go}
                onOpenFile={openFile}
                onRowAction={onRowAction}
                onNewFile={startNewFile}
                onNewFolder={() => undefined}
                onUpload={startUpload}
                onProjectMenu={() => setDialog({ kind: "projects" })}
                onOpenConsole={() => undefined}
                onOpenLogs={() => undefined}
                onClose={onClose}
              />
            </div>
          </div>
        )}
      </div>

      <input
        ref={uploadRef}
        type="file"
        hidden
        multiple
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          for (const file of files) {
            try {
              await c.uploadFile(uploadParent.current ?? c.projectPath, file);
            } catch (err) {
              c.clearNotice();
              setDialogError(err instanceof Error ? err.message : String(err));
            }
          }
        }}
      />

      {c.notice && <div className="wsx-toast" role="status">{c.notice}</div>}

      <Sheet
        open={dialog?.kind === "newFile" || dialog?.kind === "newFolder"}
        title={dialog?.kind === "newFolder" ? "پوشه جدید" : "فایل جدید"}
        onClose={() => setDialog(null)}
      >
        <label className="wsx-field">
          <span>مسیر پوشه</span>
          <input value={dialog && (dialog.kind === "newFile" || dialog.kind === "newFolder") ? dialog.parent : ""} readOnly dir="ltr" />
        </label>
        <label className="wsx-field">
          <span>نام</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً Button.tsx" dir="ltr" onKeyDown={(e) => e.key === "Enter" && void submitDialog()} />
        </label>
        {dialogError && <p className="wsx-form-error" role="alert">{dialogError}</p>}
        <div className="wsx-sheet-actions">
          <button type="button" className="wsx-btn" onClick={() => setDialog(null)}>انصراف</button>
          <button type="button" className="wsx-btn wsx-btn--primary" onClick={() => void submitDialog()} disabled={dialogBusy}>
            {dialogBusy ? <Spinner small /> : "ساختن"}
          </button>
        </div>
      </Sheet>

      <Sheet open={dialog?.kind === "rename"} title="تغییر نام / جابه‌جایی" onClose={() => setDialog(null)}>
        <label className="wsx-field">
          <span>مسیر جدید (نسبت به ریشه Workspace)</span>
          <input autoFocus value={pathValue} onChange={(e) => setPathValue(e.target.value)} dir="ltr" onKeyDown={(e) => e.key === "Enter" && void submitDialog()} />
        </label>
        {dialogError && <p className="wsx-form-error" role="alert">{dialogError}</p>}
        <div className="wsx-sheet-actions">
          <button type="button" className="wsx-btn" onClick={() => setDialog(null)}>انصراف</button>
          <button type="button" className="wsx-btn wsx-btn--primary" onClick={() => void submitDialog()} disabled={dialogBusy}>جابه‌جا کن</button>
        </div>
      </Sheet>

      <Sheet open={dialog?.kind === "delete"} title="حذف فایل" onClose={() => setDialog(null)}>
        <p className="wsx-sheet-text" dir="rtl">
          <AlertTriangle size={16} strokeWidth={1.8} /> فایل <code dir="ltr">{dialog?.kind === "delete" ? dialog.entry.path : ""}</code> از Workspace حذف می‌شود.
        </p>
        {dialogError && <p className="wsx-form-error" role="alert">{dialogError}</p>}
        <div className="wsx-sheet-actions">
          <button type="button" className="wsx-btn" onClick={() => setDialog(null)}>انصراف</button>
          <button type="button" className="wsx-btn wsx-btn--danger" onClick={() => void submitDialog()} disabled={dialogBusy}>حذف کن</button>
        </div>
      </Sheet>

      <Sheet open={dialog?.kind === "projects"} title="انتخاب پروژه" onClose={() => setDialog(null)}>
        <div className="wsx-project-list">
          {c.projects.length === 0 && <p className="wsx-sheet-text">پوشه‌ای در ریشه Workspace پیدا نشد.</p>}
          {c.projects.map((project) => (
            <button
              key={project.path}
              type="button"
              className={`wsx-project-item ${c.projectPath === project.path ? "is-active" : ""}`}
              onClick={() => {
                c.selectProject(project.path);
                setDialog(null);
                setScreen("files");
              }}
            >
              <Folder size={17} strokeWidth={1.7} />
              <span dir="ltr">{project.path}</span>
              {c.projectPath === project.path && <span className="wsx-project-current">فعال</span>}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={dialog?.kind === "settings"} title="تنظیمات Workspace" onClose={() => setDialog(null)}>
        <dl className="wsx-settings">
          <div><dt>پروژه</dt><dd dir="ltr">{c.projectPath}</dd></div>
          <div><dt>فریم‌ورک</dt><dd>{c.meta?.framework_label ?? "—"}</dd></div>
          <div><dt>Package manager</dt><dd dir="ltr">{c.meta?.package_manager ?? "—"}</dd></div>
          <div><dt>اسکریپت اجرا</dt><dd dir="ltr">{c.meta?.script ? `npm run ${c.meta.script}` : "—"}</dd></div>
          <div><dt>پورت Preview</dt><dd dir="ltr">{c.preview?.port ?? "—"}</dd></div>
        </dl>
        <div className="wsx-sheet-actions">
          <button type="button" className="wsx-btn" onClick={() => setDialog({ kind: "projects" })}>تغییر پروژه</button>
          <button type="button" className="wsx-btn wsx-btn--primary" onClick={() => { setDialog(null); go("preview"); }}>Preview</button>
        </div>
      </Sheet>

      <div className="wsx-sr" aria-live="polite">
        {c.preview ? `وضعیت Preview: ${c.preview.state}${c.preview.port ? ` روی پورت ${c.preview.port}` : ""}` : ""}
      </div>

      <span className="wsx-upload-hint" hidden>
        <UploadCloud size={16} /> آپلود
      </span>
    </div>
  );
}
