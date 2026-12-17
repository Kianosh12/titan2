import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createDirectory,
  deleteWorkspaceFile,
  fetchMeta,
  fetchTree,
  moveWorkspacePath,
  previewCall,
  readWorkspaceFile,
  uploadWorkspaceFile,
  writeWorkspaceFile,
  type PreviewDiagnostics,
  type PreviewStatus,
  type ProjectMeta,
  type TreeEntry,
  type TreeResponse,
} from "../api/workspace";

export interface OpenFile {
  path: string;
  content: string;
  original: string;
  loading: boolean;
  error: string | null;
}

export type LoadState = "idle" | "loading" | "ready" | "error";

const PROJECT_KEY = "wsx.project";
const TABS_KEY = "wsx.tabs";

/** Bridge project id: the last segment of a project path (the root has none). */
function projectIdFor(path: string): string {
  const parts = path.split("/").filter((p) => p && p !== ".");
  return parts.length ? (parts[parts.length - 1] as string) : "_root";
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: state stays in memory */
  }
}

export function useWorkspaceController() {
  const [projectPath, setProjectPath] = useState<string>(() => readStored<string>(PROJECT_KEY, "."));
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [meta, setMeta] = useState<ProjectMeta | null>(null);
  const [treeState, setTreeState] = useState<LoadState>("loading");
  const [treeError, setTreeError] = useState<string | null>(null);
  const [openFiles, setOpenFiles] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [changed, setChanged] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<PreviewStatus | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewChecking, setPreviewChecking] = useState(false);
  const [previewStopped, setPreviewStopped] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<PreviewDiagnostics | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [projects, setProjects] = useState<TreeEntry[]>([]);
  const activeRef = useRef(activePath);
  activeRef.current = activePath;
  const loadSeq = useRef(0);
  /** Newest preview request per project; a late response never wins. */
  const previewSeq = useRef(0);
  const previewRef = useRef<PreviewStatus | null>(null);
  const projectRef = useRef(projectPath);
  projectRef.current = projectPath;
  /** True when a real project is selected (the workspace root is not runnable). */
  const hasProject = projectPath !== "" && projectPath !== ".";

  const treePathFor = useCallback((project: string) => (project && project !== "." ? project : "."), []);

  /** Tree paths are project-relative; the Workspace API resolves from the workspace root. */
  const wsPath = useCallback(
    (path: string) => {
      if (!projectPath || projectPath === ".") return path;
      if (path === projectPath || path.startsWith(`${projectPath}/`)) return path;
      return `${projectPath}/${path}`;
    },
    [projectPath],
  );

  const loadTree = useCallback(
    async (project = projectPath) => {
      const seq = ++loadSeq.current;
      setTreeState("loading");
      setTreeError(null);
      try {
        const path = treePathFor(project);
        // At the workspace root we only need the project list; walking every
        // project eight levels deep blocks the first paint for seconds.
        const depth = path === "." ? 1 : 8;
        const [nextTree, nextMeta] = await Promise.all([fetchTree(path, depth), fetchMeta(path)]);
        if (seq !== loadSeq.current) return;
        setTree(nextTree);
        setMeta(nextMeta);
        setTreeState("ready");
      } catch (err) {
        if (seq !== loadSeq.current) return;
        setTreeState("error");
        setTreeError(err instanceof Error ? err.message : String(err));
      }
    },
    [projectPath, treePathFor],
  );

  useEffect(() => {
    void loadTree(projectPath);
  }, [loadTree, projectPath]);

  // Top-level folders are the project switcher's entries (real directories).
  useEffect(() => {
    let cancelled = false;
    fetchTree(".", 1)
      .then((root) => {
        if (cancelled) return;
        setProjects(root.entries.filter((e) => e.dir && !e.name.startsWith(".")));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const selectProject = useCallback((path: string) => {
    setProjectPath(path);
    store(PROJECT_KEY, path);
    setOpenFiles([]);
    setActivePath(null);
    setChanged(new Set());
    setPreview(null);
    setDiagnostics(null);
  }, []);

  const refreshTree = useCallback(() => loadTree(projectPath), [loadTree, projectPath]);

  const openAt = useCallback(
    async (path: string, base: string) => {
      setActivePath(path);
      const existing = openFiles.find((f) => f.path === path);
      if (existing && !existing.error) return;
      setOpenFiles((files) =>
        files.some((f) => f.path === path)
          ? files
          : [...files, { path, content: "", original: "", loading: true, error: null }],
      );
      try {
        const apiPath = base && !path.startsWith(`${base}/`) ? `${base}/${path}` : path;
        const file = await readWorkspaceFile(apiPath);
        if (file.binary) {
          setOpenFiles((files) =>
            files.map((f) =>
              f.path === path
                ? { ...f, loading: false, error: file.message ?? "این فایل باینری است و در ویرایشگر باز نمی‌شود." }
                : f,
            ),
          );
          return;
        }
        const content = file.content ?? "";
        setOpenFiles((files) => files.map((f) => (f.path === path ? { ...f, content, original: content, loading: false, error: null } : f)));
      } catch (err) {
        setOpenFiles((files) =>
          files.map((f) => (f.path === path ? { ...f, loading: false, error: err instanceof Error ? err.message : String(err) } : f)),
        );
      }
    },
    [openFiles],
  );

  const openFile = useCallback(
    (path: string) => openAt(path, projectPath && projectPath !== "." ? projectPath : ""),
    [openAt, projectPath],
  );

  /**
   * Opens a file named in a chat answer. Those paths are workspace-root
   * relative ("agent-ui/src/App.css"), so the owning project is selected first;
   * opened against the current project it would read as "No such file".
   */
  const revealFile = useCallback(
    async (raw: string) => {
      const path = raw.trim().replace(/^\.\//, "");
      if (!path) return;
      const currentBase = projectPath && projectPath !== "." ? projectPath : "";
      const top = path.split("/")[0];
      let owner = "";
      if (top && top !== currentBase) {
        if (projects.some((entry) => entry.dir && entry.name === top)) owner = top;
        else if (path.includes("/")) {
          try {
            const root = await fetchTree(".", 1);
            owner = root.entries.some((entry) => entry.dir && entry.name === top) ? top : "";
          } catch {
            owner = "";
          }
        }
      }
      const base = owner || currentBase;
      const relative = base && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length + 1) || path : path;
      if (base !== currentBase) {
        setProjectPath(base || ".");
        store(PROJECT_KEY, base || ".");
        setOpenFiles([]);
        setActivePath(null);
        setChanged(new Set());
        setPreview(null);
        setDiagnostics(null);
      }
      await openAt(relative, base);
    },
    [openAt, projectPath, projects],
  );

  const updateContent = useCallback((path: string, content: string) => {
    setOpenFiles((files) => files.map((f) => (f.path === path ? { ...f, content } : f)));
  }, []);

  const closeTab = useCallback((path: string) => {
    setOpenFiles((files) => {
      const next = files.filter((f) => f.path !== path);
      if (activeRef.current === path) setActivePath(next.length ? next[next.length - 1].path : null);
      return next;
    });
  }, []);

  const reorderTabs = useCallback((from: string, to: string) => {
    setOpenFiles((files) => {
      const fromIndex = files.findIndex((f) => f.path === from);
      const toIndex = files.findIndex((f) => f.path === to);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return files;
      const next = [...files];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  const saveFile = useCallback(
    async (path?: string) => {
      const target = path ?? activeRef.current;
      const file = openFiles.find((f) => f.path === target);
      if (!target || !file) return;
      setSaveState("saving");
      setSaveError(null);
      try {
        await writeWorkspaceFile(wsPath(target), file.content);
        setOpenFiles((files) => files.map((f) => (f.path === target ? { ...f, original: f.content } : f)));
        setChanged((prev) => new Set(prev).add(target));
        setSaveState("saved");
        // Projects without HMR (plain HTML/JS) are reloaded; Vite/Next/Astro
        // dev servers hot-update the iframe themselves.
        const framework = preview?.framework ?? meta?.framework ?? "";
        if (!["react-vite", "vite", "vue", "svelte", "sveltekit", "astro", "next", "nuxt", "angular"].includes(framework)) {
          setReloadToken((n) => n + 1);
        }
        window.setTimeout(() => setSaveState((s) => (s === "saved" ? "idle" : s)), 1800);
      } catch (err) {
        setSaveState("error");
        setSaveError(err instanceof Error ? err.message : String(err));
      }
    },
    [openFiles, preview?.framework, meta?.framework, wsPath],
  );

  const createFile = useCallback(
    async (parent: string, name: string) => {
      const path = parent && parent !== "." ? `${parent}/${name}` : name;
      await writeWorkspaceFile(wsPath(path), "");
      await loadTree(projectPath);
      await openFile(path);
      setNotice(`فایل ${path} ساخته شد`);
      return path;
    },
    [loadTree, openFile, projectPath, wsPath],
  );

  const createFolder = useCallback(
    async (parent: string, name: string) => {
      const path = parent && parent !== "." ? `${parent}/${name}` : name;
      await createDirectory(wsPath(path));
      await loadTree(projectPath);
      setNotice(`پوشه ${path} ساخته شد`);
      return path;
    },
    [loadTree, projectPath, wsPath],
  );

  const removeFile = useCallback(
    async (path: string) => {
      await deleteWorkspaceFile(wsPath(path));
      closeTab(path);
      setChanged((prev) => {
        const next = new Set(prev);
        next.delete(path);
        return next;
      });
      await loadTree(projectPath);
      setNotice(`${path} حذف شد`);
    },
    [closeTab, loadTree, projectPath, wsPath],
  );

  const renamePath = useCallback(
    async (from: string, to: string) => {
      await moveWorkspacePath(wsPath(from), wsPath(to));
      setOpenFiles((files) => files.filter((f) => f.path !== from));
      if (activeRef.current === from) setActivePath(null);
      await loadTree(projectPath);
      setNotice(`${from} → ${to}`);
    },
    [loadTree, projectPath, wsPath],
  );

  const uploadFile = useCallback(
    async (parent: string, file: File) => {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
      const path = parent && parent !== "." ? `${parent}/${file.name}` : file.name;
      await uploadWorkspaceFile(wsPath(path), btoa(binary));
      await loadTree(projectPath);
      setNotice(`${path} آپلود شد`);
    },
    [loadTree, projectPath, wsPath],
  );

  /* ---------------------------------------------------------------- preview */

  const pollRef = useRef<number | null>(null);

  /**
   * Apply a status response only when it is still the newest request for the
   * project on screen, and (when the backend names it) when it describes that
   * same project. A late answer for the previously selected project is dropped
   * so the panel can never show another project's server.
   */
  const applyStatus = useCallback((next: PreviewStatus, seq: number, project: string) => {
    if (seq !== previewSeq.current || projectRef.current !== project) return false;
    const id = next.project_id;
    if (id && project !== "." && id !== projectIdFor(project)) return false;
    const prev = previewRef.current;
    // ready/starting -> stopped means the bridge dropped this server (e.g. the
    // MAX_SERVERS budget evicted it); that is a stop, not a fresh install.
    setPreviewStopped(Boolean(prev && prev.state !== "stopped" && next.state === "stopped"));
    const nextLogs = Array.isArray(next.logs) ? next.logs : [];
    const prevLogs = prev?.logs ?? [];
    const known = new Set(prevLogs.map((l) => l.seq));
    const merged = { ...next, logs: [...prevLogs, ...nextLogs.filter((l) => !known.has(l.seq))].slice(-400) };
    previewRef.current = merged;
    setPreview(merged);
    return true;
  }, []);

  const clearPreview = useCallback(() => {
    previewRef.current = null;
    setPreview(null);
    setPreviewStopped(false);
    setDiagnostics(null);
  }, []);

  /** Real server state for a project, fetched on open and on every project change. */
  const refreshPreview = useCallback(
    async (project = projectRef.current) => {
      const target = treePathFor(project);
      const seq = ++previewSeq.current;
      if (target === ".") {
        clearPreview();
        setPreviewChecking(false);
        return null;
      }
      setPreviewChecking(true);
      try {
        const status = (await previewCall({ action: "status", cwd: target })) as PreviewStatus;
        if (seq !== previewSeq.current) return null;
        if (status && typeof status.state === "string") applyStatus(status, seq, target);
        return status;
      } catch (err) {
        if (seq === previewSeq.current) setPreviewError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        if (seq === previewSeq.current) setPreviewChecking(false);
      }
    },
    [applyStatus, clearPreview, treePathFor],
  );

  const pollPreview = useCallback(() => refreshPreview(projectRef.current), [refreshPreview]);

  const startPreview = useCallback(
    async (restart = false) => {
      // The workspace root holds projects, not a page: running it would serve a
      // directory with no index.html, which reads as an empty preview.
      if (!hasProject) {
        setPreviewError("ابتدا یک پروژه انتخاب کنید");
        return;
      }
      const target = projectPath;
      const seq = ++previewSeq.current;
      setPreviewBusy(true);
      setPreviewError(null);
      try {
        const status = (await previewCall({ action: "start", cwd: target, restart })) as PreviewStatus;
        if (status && typeof status.state === "string") applyStatus(status, seq, target);
      } catch (err) {
        if (seq === previewSeq.current) setPreviewError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === previewSeq.current) setPreviewBusy(false);
      }
    },
    [applyStatus, hasProject, projectPath],
  );

  const stopPreview = useCallback(async () => {
    if (!hasProject) return;
    try {
      await previewCall({ action: "stop", cwd: projectPath });
      ++previewSeq.current;
      clearPreview();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    }
  }, [clearPreview, hasProject, projectPath]);

  const runDiagnostics = useCallback(async () => {
    if (!preview || preview.state !== "ready") return;
    if (preview.project_id && preview.project_id !== projectIdFor(projectPath)) return;
    try {
      const result = (await previewCall({ action: "diagnostics", cwd: projectPath })) as PreviewDiagnostics;
      setDiagnostics(result);
    } catch (err) {
      setDiagnostics({ ok: false, console_errors: [err instanceof Error ? err.message : String(err)] });
    }
  }, [preview, projectPath]);

  // Status is part of opening the project, not of clicking a tab: load it on
  // mount/reload and whenever the selected project changes. The root is not
  // runnable, so it never gets a status request.
  useEffect(() => {
    setPreviewError(null);
    clearPreview();
    void refreshPreview(projectPath);
  }, [projectPath, clearPreview, refreshPreview]);

  // Poll while the server boots; then keep logs fresh and diagnostics current.
  useEffect(() => {
    if (!preview) return;
    const state = preview.state;
    if (state === "starting" || state === "installing") {
      pollRef.current = window.setTimeout(() => void pollPreview(), 1400);
    } else if (state === "ready") {
      pollRef.current = window.setTimeout(() => void pollPreview(), 4000);
    }
    return () => {
      if (pollRef.current) window.clearTimeout(pollRef.current);
      pollRef.current = null;
    };
  }, [preview, pollPreview]);

  useEffect(() => {
    if (!preview || preview.state !== "ready") return;
    void runDiagnostics();
    const id = window.setInterval(() => void runDiagnostics(), 12000);
    return () => window.clearInterval(id);
  }, [preview?.state, runDiagnostics, preview]);

  useEffect(() => {
    store(TABS_KEY, openFiles.map((f) => f.path));
  }, [openFiles]);

  const activeFile = useMemo(() => openFiles.find((f) => f.path === activePath) ?? null, [openFiles, activePath]);
  const dirty = useMemo(() => openFiles.some((f) => f.content !== f.original), [openFiles]);

  return {
    projectPath,
    projects,
    selectProject,
    tree,
    treeState,
    treeError,
    meta,
    refreshTree,
    openFiles,
    activeFile,
    activePath,
    openFile,
    revealFile,
    closeTab,
    reorderTabs,
    updateContent,
    saveFile,
    saveState,
    saveError,
    createFile,
    createFolder,
    removeFile,
    renamePath,
    uploadFile,
    changed,
    dirty,
    preview,
    previewBusy,
    previewChecking,
    previewStopped,
    previewError,
    hasProject,
    diagnostics,
    startPreview,
    stopPreview,
    refreshPreview,
    runDiagnostics,
    reloadToken,
    bumpReload: () => setReloadToken((n) => n + 1),
    notice,
    clearNotice: () => setNotice(null),
  };
}

export type WorkspaceController = ReturnType<typeof useWorkspaceController>;
