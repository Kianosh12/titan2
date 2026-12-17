import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/**
 * Client for the Workspace IDE routes in `freellmapi/cloudflare/src/workspace-editor.ts`.
 *
 * Every call hits the real workspace (the bridge-backed filesystem the agent
 * tools use); a failed request throws with the backend's message so the UI can
 * show a retry instead of pretending a save happened.
 */

export interface TreeEntry {
  path: string;
  name: string;
  dir: boolean;
  size: number;
}

export interface TreeResponse {
  path: string;
  name: string;
  entries: TreeEntry[];
  truncated: boolean;
  root: string;
}

export interface ProjectMeta {
  path: string;
  name: string;
  framework: string;
  framework_label: string;
  package_manager: string;
  script: string | null;
  script_command: string | null;
  has_package_json: boolean;
  has_node_modules: boolean;
  ready: boolean;
  scripts: Record<string, string>;
}

export interface FileRead {
  path: string;
  content?: string;
  size: number;
  binary: boolean;
  mime?: string;
  message?: string;
}

export type PreviewState = "installing" | "starting" | "ready" | "error" | "stopped";

export interface PreviewLogLine {
  seq: number;
  at: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
}

export interface PreviewStatus {
  id: string;
  cwd?: string;
  state: PreviewState;
  framework?: string;
  package_manager?: string;
  script?: string | null;
  command?: string | null;
  port?: number;
  url?: string | null;
  /** Signed same-origin base path this project's dev server was started with. */
  proxy_path?: string | null;
  project_id?: string;
  error?: string | null;
  exit_code?: number | null;
  started_at?: number;
  ready_at?: number | null;
  log_seq: number;
  logs: PreviewLogLine[];
}

export interface PreviewDiagnostics {
  ok: boolean;
  state?: string;
  http_status?: number;
  title?: string;
  console_errors: string[];
  body_text?: string;
}

const base = ORCHESTRATOR_URL;

function headers(json = true): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
  };
}

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = body as { error?: { message?: string } } | null;
    const message = err?.error?.message ?? text.slice(0, 200) ?? `HTTP ${res.status}`;
    throw new Error(message || `HTTP ${res.status}`);
  }
  return body as T;
}

export async function fetchTree(path = ".", depth = 6): Promise<TreeResponse> {
  const qs = new URLSearchParams({ path, depth: String(depth) });
  const res = await fetch(`${base}/v1/workspace/tree?${qs}`, { headers: headers(false) });
  return parse<TreeResponse>(res);
}

export async function fetchMeta(path = "."): Promise<ProjectMeta> {
  const qs = new URLSearchParams({ path });
  const res = await fetch(`${base}/v1/workspace/meta?${qs}`, { headers: headers(false) });
  return parse<ProjectMeta>(res);
}

export async function readWorkspaceFile(path: string): Promise<FileRead> {
  const qs = new URLSearchParams({ path });
  const res = await fetch(`${base}/v1/workspace/file?${qs}`, { headers: headers(false) });
  return parse<FileRead>(res);
}

export async function writeWorkspaceFile(path: string, content: string): Promise<{ path: string; bytes: number; created: boolean }> {
  const res = await fetch(`${base}/v1/workspace/file`, {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify({ path, content }),
  });
  return parse(res);
}

export async function createDirectory(path: string): Promise<{ path: string; created: boolean }> {
  const res = await fetch(`${base}/v1/workspace/dir`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ path }),
  });
  return parse(res);
}

export async function moveWorkspacePath(from: string, to: string): Promise<{ from: string; to: string; moved: boolean }> {
  const res = await fetch(`${base}/v1/workspace/move`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ from, to }),
  });
  return parse(res);
}

export async function deleteWorkspaceFile(path: string): Promise<{ path: string; deleted: boolean }> {
  const qs = new URLSearchParams({ path });
  const res = await fetch(`${base}/v1/workspace/file?${qs}`, { method: "DELETE", headers: headers(false) });
  return parse(res);
}

export async function uploadWorkspaceFile(path: string, dataBase64: string): Promise<{ path: string; bytes: number }> {
  const res = await fetch(`${base}/v1/workspace/upload`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ path, data_base64: dataBase64 }),
  });
  return parse(res);
}

export interface PreviewArgs {
  action: "start" | "status" | "logs" | "stop" | "diagnostics" | "list";
  cwd?: string;
  id?: string;
  since?: number;
  restart?: boolean;
}

export async function previewCall(args: PreviewArgs): Promise<unknown> {
  const res = await fetch(`${base}/v1/workspace/preview`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(args),
  });
  const body = await parse<{ result?: unknown } & PreviewStatus>(res);
  // The hub wraps engine results in { ok, result }; preview states are passed
  // through unchanged when already flat.
  if (body && typeof body === "object" && "result" in body && body.result) {
    return body.result as PreviewStatus | PreviewDiagnostics;
  }
  return body;
}

export function previewUrl(port: number): string {
  const { protocol, hostname } = window.location;
  return `${protocol}//${hostname}:${port}/`;
}

/**
 * Real frame address: the signed same-origin proxy base (HTTP, assets and HMR
 * WebSocket all live under it), never the dev server's own port.
 */
export function previewFrameUrl(preview: PreviewStatus | null): string {
  if (!preview || preview.state !== "ready") return "";
  return preview.proxy_path ?? "";
}
