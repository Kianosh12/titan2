import type { HistoryEvent } from "../data/mock";
import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/** Formats the UI can render directly; the regex only proposes paths, the
 *  worker still decides the real type from the bytes. */
const IMAGE_EXT = "png|jpe?g|webp|gif|avif|bmp|ico|svg|tiff?|heic|heif";

/**
 * Attachment reference — the display contract, never the image bytes:
 * { kind, id, mime, path, size, width, height, animated, url, run_id }.
 * The `url` is a signed, workspace-scoped worker URL the <img> fetches; it is
 * stored with the message so a reload re-renders the same image without base64.
 */
export interface AttachmentRef {
  kind: "image";
  id: string;
  mime: string;
  path: string;
  size: number;
  width: number | null;
  height: number | null;
  animated: boolean;
  url: string | null;
  run_id?: string | null;
}

/** A message-level image ref: reference only, never inline bytes. */
export interface MessageAttachment extends AttachmentRef {
  /** Absolute URL the <img> uses (worker origin + signed relative url). */
  src: string;
}

/**
 * Real file-tool outputs extracted from run events — never reconstructed from
 * the model's prose. When the tool returned no content the ref says so
 * explicitly instead of inventing code. useChatEngine may additionally complete
 * an incomplete ref (or add one for a candidate path) by fetching the file from
 * the real workspace disk via /v1/workspace/file; those refs are marked
 * callId "disk-<path>" and always complete:true. One ref per real path is
 * kept: the workspace counter equals the real files on disk. A ref for a media
 * file carries `attachment` instead of `content`.
 */
export interface ToolFileRef {
  callId: string;
  toolId: "read_file" | "write_file" | "edit_file";
  path: string;
  /** Actual tool output content, or null when the tool returned none. */
  content: string | null;
  /** True when this ref holds the complete file content (not a line range). */
  complete: boolean;
  /** Non-null when the tool read only a line range of the file. */
  partial: { startLine: number; endLine: number; totalLines: number } | null;
  /** read_file reported more content than returned (needs follow-up reads). */
  truncated: boolean;
  /** Present for media files: the reference the UI renders instead of content. */
  attachment?: AttachmentRef;
}

const FILE_TOOLS = new Set(["read_file", "write_file", "edit_file"]);

export function languageForPath(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", mjs: "javascript",
    cjs: "javascript", json: "json", jsonc: "jsonc", html: "html", css: "css",
    md: "markdown", py: "python", go: "go", rs: "rust", sh: "bash", yml: "yaml",
    yaml: "yaml", toml: "toml", sql: "sql", txt: "text",
  };
  return map[ext] ?? "text";
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function refFromOutput(callId: string, toolId: ToolFileRef["toolId"], args: Record<string, unknown>, output: unknown): ToolFileRef | null {
  if (toolId === "read_file") {
    const out = asRecord(output);
    if (out.path === undefined && out.content === undefined) return null;
    const path = String(out.path ?? args.path ?? "");
    const start = typeof out.start_line === "number" ? out.start_line : 1;
    const end = typeof out.end_line === "number" ? out.end_line : 0;
    const total = typeof out.total_lines === "number" ? out.total_lines : end;
    const partial = end > 0 && (start > 1 || end < total) ? { startLine: start, endLine: end, totalLines: total } : null;
    return {
      callId, toolId, path,
      content: typeof out.content === "string" ? out.content : null,
      complete: partial === null && out.truncated !== true,
      partial,
      truncated: out.truncated === true,
    };
  }
  // edit_file: the tool output names the path but never carries the full file
  // content, so the ref honestly reports path + incomplete content — the code
  // is never reconstructed from the diff arguments.
  if (toolId === "edit_file") {
    const out = asRecord(output);
    const path = String(out.path ?? args.path ?? "");
    if (!path) return null;
    return { callId, toolId, path, content: null, complete: false, partial: null, truncated: false };
  }
  // write_file: the real content is the tool-call argument, not the output.
  const path = String(args.path ?? "");
  if (!path) return null;
  const content = args.content;
  return {
    callId, toolId, path,
    content: typeof content === "string" ? content : null,
    complete: typeof content === "string",
    partial: null,
    truncated: false,
  };
}

/**
 * File-tool calls quoted verbatim in the FreePi CLI transcript (the specialist
 * executes tools inside its own CLI session, so the orchestrator emits no
 * server-side tool_call/tool_result events — the raw tool output only survives
 * inside the reply text). Extracted pairs:
 *   write_file("path", content="...")
 *   → ...
 *   read_file("path")
 *   → <content>
 * Only verbatim quoted payloads become refs; nothing is reconstructed from prose.
 */
function unescapeQuoted(s: string): string {
  return s.replace(/\\(.)/g, (_all, ch: string) => (ch === "n" ? "\n" : ch === "t" ? "\t" : ch));
}

export function extractTranscriptFiles(text: string): ToolFileRef[] {
  const refs: ToolFileRef[] = [];
  const seen = new Set<string>();
  // Global + newline-tolerant: the CLI transcript wraps tool calls in prose and
  // quotes file content across multiple lines.
  const callRe = /(write_file|edit_file|read_file)\(\s*(?:"((?:[^"\\]|\\[\s\S])*?)"|'((?:[^'\\]|\\[\s\S])*?)')\s*(?:,\s*(?:content\s*=\s*(?:"((?:[^"\\]|\\[\s\S])*?)"|'((?:[^'\\]|\\[\s\S])*?)')|[\w.]+\s*=\s*(?:"(?:[^"\\]|\\[\s\S])*?"|'(?:[^'\\]|\\[\s\S])*?'|[^),]*)))*\s*\)/g;
  const lines = text.split("\n");
  // Start offset of each line, to map a match index back to its line.
  const lineStart: number[] = [];
  let off = 0;
  for (const l of lines) {
    lineStart.push(off);
    off += l.length + 1;
  }
  for (const m of text.matchAll(callRe)) {
    const toolId = m[1] as ToolFileRef["toolId"];
    const path = unescapeQuoted(m[2] ?? m[3] ?? "");
    if (!path) continue;
    const matchIdx = m.index ?? 0;
    const matchEnd = matchIdx + m[0].length;
    // The tool's printed result: the first "→ ..." line after the call, plus
    // every consecutive "→" line (multi-line file output prints one arrow per line).
    let output: string | null = null;
    for (let i = Math.max(0, lineStart.findIndex((s) => s > matchIdx) - 1); i < lines.length; i++) {
      const line = lines[i] ?? "";
      if ((lineStart[i] ?? 0) + line.length < matchEnd) continue;
      const arrow = line.match(/^→\s?([\s\S]*)$/);
      if (!arrow) {
        if (output !== null) break;
        continue;
      }
      output = output === null ? arrow[1] : `${output}\n${arrow[1]}`;
    }
    if (toolId === "write_file") {
      const content = m[4] !== undefined || m[5] !== undefined ? unescapeQuoted(m[4] ?? m[5] ?? "") : null;
      if (seen.has(`w:${path}:${content}`)) continue;
      seen.add(`w:${path}:${content}`);
      refs.push({ callId: `tx-${refs.length}`, toolId, path, content, complete: content !== null, partial: null, truncated: false });
    } else if (toolId === "edit_file") {
      // The transcript shows the edit, never the full resulting file: the ref
      // names the path and honestly reports incomplete content.
      if (seen.has(`e:${path}`)) continue;
      seen.add(`e:${path}`);
      refs.push({ callId: `tx-${refs.length}`, toolId, path, content: null, complete: false, partial: null, truncated: false });
    } else {
      const partial = output === null;
      if (seen.has(`r:${path}:${output}`)) continue;
      seen.add(`r:${path}:${output}`);
      refs.push({ callId: `tx-${refs.length}`, toolId, path, content: partial ? null : unescapeQuoted(output as string), complete: !partial, partial: null, truncated: partial });
    }
  }
  return refs;
}

/** Pulls real file-tool payloads out of run events, in call order. */
export function extractToolFiles(events: HistoryEvent[]): ToolFileRef[] {
  const argsByCall = new Map<string, Record<string, unknown>>();
  const toolByCall = new Map<string, string>();
  const refs: ToolFileRef[] = [];
  for (const ev of events) {
    const data = asRecord(ev.data);
    const callId = String(data.call_id ?? "");
    if (ev.type === "tool_call" && FILE_TOOLS.has(String(data.tool_id))) {
      argsByCall.set(callId, asRecord(data.arguments));
      toolByCall.set(callId, String(data.tool_id));
      continue;
    }
    if (ev.type !== "tool_result") continue;
    // Real tool_result events (freepi-caller / team re-emit) carry no tool_id;
    // recover it from the paired tool_call by call_id.
    const toolId = String(data.tool_id ?? toolByCall.get(callId) ?? "");
    if (!FILE_TOOLS.has(toolId)) continue;
    const args = argsByCall.get(callId) ?? {};
    if (data.output !== undefined || toolId === "write_file") {
      const ref = refFromOutput(callId, toolId as ToolFileRef["toolId"], args, data.output);
      if (ref) refs.push(ref);
    }
  }
  return refs;
}

/**
 * Candidate workspace file paths mentioned in run events/summaries (path-like
 * tokens such as `resume.html` or `client/public/x.html`). Only paths — the
 * content is always fetched from the real disk, never taken from model prose.
 */
export function candidateWorkspacePaths(texts: string[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const re = new RegExp(`(?:[\\w.@-]+/)*[\\w.@-]+\\.(?:html?|css|m?[jt]sx?|json|md|txt|svg|py|ya?ml|${IMAGE_EXT})\\b`, "g");
  for (const text of texts) {
    for (const m of String(text ?? "").matchAll(re)) {
      const p = m[0].replace(/[.,;:)]+$/, "");
      if (!seen.has(p)) { seen.add(p); found.push(p); }
    }
  }
  return found;
}

/** True when a path's suffix names a media file (a hint only — bytes decide). */
export function isImagePath(path: string): boolean {
  return new RegExp(`\\.(${IMAGE_EXT})$`, "i").test(path);
}

/** Absolute URL for an attachment reference's signed, workspace-scoped route. */
export function attachmentSrc(ref: Pick<AttachmentRef, "url">): string | null {
  if (!ref.url) return null;
  return ref.url.startsWith("http") ? ref.url : `${ORCHESTRATOR_URL}${ref.url}`;
}

/** One workspace entry: text content, or a media attachment reference. */
export interface WorkspaceEntry {
  path: string;
  content: string | null;
  attachment: AttachmentRef | null;
  mime: string | null;
  size: number | null;
}

function asWorkspaceEntry(path: string, body: unknown): WorkspaceEntry {
  const j = asRecord(body);
  const attachment = j.attachment && typeof j.attachment === "object" ? (j.attachment as AttachmentRef) : null;
  return {
    path: typeof j.path === "string" ? j.path : path,
    content: typeof j.content === "string" ? j.content : null,
    attachment,
    mime: typeof j.mime === "string" ? j.mime : null,
    size: typeof j.size === "number" ? j.size : null,
  };
}

/**
 * Reads one workspace entry from the real disk. The worker decides the type
 * from the bytes: text comes back as `content`, an image as an `attachment`
 * reference with a signed URL — never as base64 inside the message.
 */
export async function fetchWorkspaceEntry(path: string, runId?: string | null): Promise<WorkspaceEntry | null> {
  try {
    const q = new URLSearchParams({ path });
    if (runId) q.set("run_id", runId);
    const res = await fetch(`${ORCHESTRATOR_URL}/v1/workspace/file?${q.toString()}`, {
      headers: UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {},
    });
    if (!res.ok) return null;
    return asWorkspaceEntry(path, await res.json());
  } catch {
    return null;
  }
}

/**
 * Asks the worker for a fresh signed reference for a workspace image path
 * (authenticated call, `meta=1`). Used when the transcript only names a path.
 */
export async function fetchAttachmentMeta(path: string, runId?: string | null): Promise<AttachmentRef | null> {
  try {
    const q = new URLSearchParams({ path, meta: "1" });
    if (runId) q.set("run_id", runId);
    const res = await fetch(`${ORCHESTRATOR_URL}/v1/workspace/attachment?${q.toString()}`, {
      headers: UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {},
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { attachment?: AttachmentRef };
    return j.attachment && typeof j.attachment.path === "string" ? j.attachment : null;
  } catch {
    return null;
  }
}

/** Reads the real file content from the workspace disk via the worker. */
export async function fetchWorkspaceFile(path: string): Promise<{ path: string; content: string } | null> {
  const entry = await fetchWorkspaceEntry(path);
  if (!entry || typeof entry.content !== "string") return null;
  return { path: entry.path, content: entry.content };
}

/**
 * Attachment references the tools themselves reported (e.g. browser_screenshot
 * attaches the PNG it wrote). Reference only — the bytes stay on disk.
 */
export function extractToolAttachments(events: HistoryEvent[]): AttachmentRef[] {
  const found: AttachmentRef[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    if (ev.type !== "tool_result") continue;
    const out = asRecord(asRecord(ev.data).output);
    const attachment = out.attachment;
    if (!attachment || typeof attachment !== "object") continue;
    const ref = attachment as AttachmentRef;
    if (typeof ref.path !== "string" || typeof ref.mime !== "string") continue;
    if (seen.has(ref.path)) continue;
    seen.add(ref.path);
    found.push(ref);
  }
  return found;
}
