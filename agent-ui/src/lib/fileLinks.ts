/**
 * Workspace file mentions in an answer. A model that read or wrote files names
 * them in its reply ("src/App.css", `agent-ui/src/App.tsx:42`); those names
 * become links into the IDE instead of dead text.
 *
 * Detection is deliberately conservative: a token needs a dotted extension that
 * contains a letter (so "v1.2.3" or "Node 24.22" never match), no spaces, no
 * scheme and no leading punctuation that belongs to the sentence.
 */

/** Extensions that are always a file even without a directory part. */
const BARE_EXTENSIONS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "css", "scss", "sass", "less",
  "html", "htm", "json", "jsonc", "md", "mdx", "yaml", "yml", "toml",
  "py", "rb", "go", "rs", "java", "kt", "swift", "php", "cs", "c", "h",
  "cpp", "hpp", "sh", "sql", "txt", "env", "lock", "svg", "png", "jpg", "webp",
]);

const MAX_LENGTH = 160;

const PATH_PATTERN = /[A-Za-z0-9_.@+~-]+(?:\/[A-Za-z0-9_.@+~-]+)*\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+(?::\d+)?)?/g;

/** Strips the decoration a model puts around a path: quotes, backticks, brackets. */
function trimDecoration(raw: string): string {
  return raw.replace(/^[`'"([{<]+/, "").replace(/[`'")\]}>.,;:]+$/, "");
}

/** The path without a `:line[:col]` suffix. */
export function pathWithoutLine(raw: string): string {
  return raw.replace(/:\d+(?::\d+)?$/, "");
}

/**
 * True when the text names a workspace file rather than a sentence, a URL, a
 * version number or an email address.
 */
export function isWorkspacePath(raw: string): boolean {
  const text = trimDecoration(raw.trim());
  if (!text || text.length > MAX_LENGTH) return false;
  if (/\s/.test(text)) return false;
  if (text.includes("://") || text.startsWith("www.") || text.startsWith("#")) return false;
  if (text.startsWith("/") || text.startsWith("~/") || text.startsWith("../")) return false;
  if (text.includes("@") && !text.includes("/")) return false;
  const withoutLine = pathWithoutLine(text);
  const slash = withoutLine.lastIndexOf("/");
  const name = slash >= 0 ? withoutLine.slice(slash + 1) : withoutLine;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  const extension = name.slice(dot + 1).toLowerCase();
  if (!/^[a-z][a-z0-9]{0,7}$/.test(extension)) return false;
  if (slash < 0 && !BARE_EXTENSIONS.has(extension)) return false;
  return true;
}

export interface TextSegment {
  text: string;
  /** Set when the segment is a workspace file mention. */
  path?: string;
}

/** Splits one run of plain text into ordinary text and file mentions. */
export function splitFileMentions(value: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  PATH_PATTERN.lastIndex = 0;
  for (let match = PATH_PATTERN.exec(value); match; match = PATH_PATTERN.exec(value)) {
    const token = match[0];
    const start = match.index;
    // The token must start at a boundary, not inside a longer word or URL.
    const before = start > 0 ? value[start - 1] : "";
    if (before && /[A-Za-z0-9_/:.@-]/.test(before)) continue;
    const decorated = trimDecoration(token);
    if (!isWorkspacePath(decorated)) continue;
    if (start > cursor) segments.push({ text: value.slice(cursor, start) });
    segments.push({ path: decorated, text: decorated });
    cursor = start + token.length;
  }
  if (cursor < value.length) segments.push({ text: value.slice(cursor) });
  return segments;
}

/** Minimal unist node shape the plugin touches (no extra dependency). */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

function linkifyChildren(parent: MdNode): void {
  if (!parent.children) return;
  const next: MdNode[] = [];
  for (const child of parent.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const segments = splitFileMentions(child.value);
      if (segments.some((segment) => segment.path)) {
        for (const segment of segments) {
          next.push(
            segment.path
              ? { type: "link", url: `workspace:${segment.path}`, children: [{ type: "text", value: segment.text }] }
              : { type: "text", value: segment.text },
          );
        }
        continue;
      }
    }
    // Links keep their own text; code is already literal.
    if (child.type !== "link" && child.type !== "linkReference") linkifyChildren(child);
    next.push(child);
  }
  parent.children = next;
}

/**
 * remark plugin: turns bare file paths in an answer into `workspace:` links,
 * which `MarkdownText` renders as buttons that open the file in the IDE.
 */
export function remarkWorkspaceFiles() {
  return (tree: MdNode) => {
    linkifyChildren(tree);
  };
}
