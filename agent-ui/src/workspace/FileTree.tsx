import { useMemo, useState } from "react";
import {
  Atom,
  ChevronDown,
  ChevronLeft,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Palette,
  Settings2,
  Zap,
  Braces,
} from "lucide-react";
import type { TreeEntry } from "../api/workspace";

/**
 * File icons match the reference: outline, 2D, one per file kind. The React atom
 * and the Vite bolt are drawn with lucide's Atom/Zap so no 3D badge is used.
 */
export function FileIcon({ name, dir, open = false }: { name: string; dir?: boolean; open?: boolean }) {
  if (dir) {
    return open ? <FolderOpen size={18} strokeWidth={1.6} className="wsx-fi wsx-fi--dir" /> : <Folder size={18} strokeWidth={1.6} className="wsx-fi wsx-fi--dir" />;
  }
  const lower = name.toLowerCase();
  if (lower.endsWith("vite.config.ts") || lower.endsWith("vite.config.js")) return <Zap size={17} strokeWidth={1.7} className="wsx-fi wsx-fi--vite" />;
  if (/^app\.[jt]sx$/.test(lower)) return <Atom size={18} strokeWidth={1.6} className="wsx-fi wsx-fi--react" />;
  if (/\.(tsx|jsx)$/.test(lower)) return <FileCode2 size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--code" />;
  if (/\.(ts|js|mjs|cjs)$/.test(lower)) return <FileCode2 size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--code" />;
  if (lower.endsWith(".json")) return <FileJson size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--json" />;
  if (lower.endsWith("tsconfig.json") || lower.endsWith(".config.js") || lower.endsWith(".config.ts")) {
    return <Settings2 size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--muted" />;
  }
  if (/\.(css|scss|sass|less)$/.test(lower)) return <Palette size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--css" />;
  if (/\.(html|htm)$/.test(lower)) return <Braces size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--html" />;
  if (/\.(png|jpe?g|gif|webp|svg|ico|avif)$/.test(lower)) return <FileImage size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--img" />;
  return <FileText size={17} strokeWidth={1.6} className="wsx-fi wsx-fi--muted" />;
}

interface TreeProps {
  entries: TreeEntry[];
  activePath: string | null;
  changed: Set<string>;
  onOpen: (path: string) => void;
  onAction: (entry: TreeEntry, action: "rename" | "delete" | "newFile" | "newFolder" | "upload") => void;
  filter: string;
}

interface Node {
  entry: TreeEntry;
  children: Node[];
}

function buildTree(entries: TreeEntry[]): Node[] {
  const map = new Map<string, Node>();
  const roots: Node[] = [];
  for (const entry of entries) {
    map.set(entry.path, { entry, children: [] });
  }
  for (const entry of entries) {
    const node = map.get(entry.path)!;
    const parentPath = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
    const parent = parentPath ? map.get(parentPath) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function matches(entry: TreeEntry, all: TreeEntry[], filter: string): boolean {
  if (!filter) return true;
  const needle = filter.toLowerCase();
  if (entry.path.toLowerCase().includes(needle)) return true;
  // Keep a directory when any descendant matches.
  return all.some((e) => e.path.startsWith(`${entry.path}/`) && e.path.toLowerCase().includes(needle));
}

export function FileTree({ entries, activePath, changed, onOpen, onAction, filter }: TreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = new Set<string>();
    for (const e of entries) if (e.dir && !e.path.includes("/")) initial.add(e.path);
    return initial;
  });
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const nodes = useMemo(() => buildTree(entries), [entries]);

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const row = (node: Node, depth: number) => {
    const { entry } = node;
    if (!matches(entry, entries, filter)) return null;
    const isOpen = expanded.has(entry.path) || !!filter;
    const isActive = activePath === entry.path;
    return (
      <div key={entry.path} className="wsx-tree-branch">
        <div
          className={`wsx-tree-row ${isActive ? "is-active" : ""} ${changed.has(entry.path) ? "is-changed" : ""}`}
          style={{ paddingInlineStart: `${10 + depth * 16}px` }}
        >
          <button
            type="button"
            className="wsx-tree-main"
            onClick={() => (entry.dir ? toggle(entry.path) : onOpen(entry.path))}
            aria-expanded={entry.dir ? isOpen : undefined}
            aria-current={isActive ? "true" : undefined}
          >
            {entry.dir ? (
              <ChevronLeft size={14} strokeWidth={1.8} className={`wsx-caret ${isOpen ? "is-open" : ""}`} />
            ) : (
              <span className="wsx-caret-spacer" />
            )}
            <FileIcon name={entry.name} dir={entry.dir} open={isOpen} />
            <span className="wsx-tree-name" dir="ltr" title={entry.name}>
              {entry.name}
            </span>
            {changed.has(entry.path) && <span className="wsx-mbadge" title="در این نشست ذخیره شده">M</span>}
          </button>
          <button
            type="button"
            className="wsx-tree-more"
            aria-label={`گزینه‌های ${entry.name}`}
            aria-expanded={menuFor === entry.path}
            onClick={() => setMenuFor(menuFor === entry.path ? null : entry.path)}
          >
            <MoreHorizontal size={16} strokeWidth={1.8} />
          </button>
          {menuFor === entry.path && (
            <div className="wsx-menu" role="menu" dir="rtl">
              {entry.dir && (
                <>
                  <button role="menuitem" onClick={() => { setMenuFor(null); onAction(entry, "newFile"); }}>فایل جدید</button>
                  <button role="menuitem" onClick={() => { setMenuFor(null); onAction(entry, "newFolder"); }}>پوشه جدید</button>
                  <button role="menuitem" onClick={() => { setMenuFor(null); onAction(entry, "upload"); }}>آپلود در این پوشه</button>
                </>
              )}
              <button role="menuitem" onClick={() => { setMenuFor(null); onAction(entry, "rename"); }}>تغییر نام / جابه‌جایی</button>
              {!entry.dir && (
                <button role="menuitem" className="is-danger" onClick={() => { setMenuFor(null); onAction(entry, "delete"); }}>حذف فایل</button>
              )}
            </div>
          )}
        </div>
        {entry.dir && isOpen && <div>{node.children.map((child) => row(child, depth + 1))}</div>}
      </div>
    );
  };

  return <div className="wsx-tree" role="tree">{nodes.map((node) => row(node, 0))}</div>;
}

export function CollapsedChevron() {
  return <ChevronDown size={14} strokeWidth={1.8} />;
}
