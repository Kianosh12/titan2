import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/**
 * Client for the Storm Runtime panel. Types mirror the Worker contract exactly;
 * the UI renders only what these endpoints return.
 */

export interface RuntimeMemory {
  total_mb: number;
  free_mb: number;
}

export interface RuntimeDisk {
  total_gb: number;
  free_gb: number;
  path: string;
}

export type RuntimeMode = "local" | "remote";

export interface RuntimeInfo {
  agent: string;
  version: string;
  host: string;
  id: string;
  /** 'remote' = the phone/Termux runtime, 'local' = the execution bridge. */
  mode?: RuntimeMode;
  os: string;
  platform: string;
  arch: string;
  release: string;
  node: string;
  uptime_s: number;
  workspace_root: string;
  memory: RuntimeMemory;
  disk: RuntimeDisk;
  tools: Record<string, string | null>;
  connected_at: string;
  last_reconnect_at: string | null;
}

/** One registered device, as listed by GET /v1/runtime/agents. */
export interface RuntimeAgent {
  id: string;
  mode: RuntimeMode;
  online: boolean;
  connected_at: string | null;
  last_seen_ms: number | null;
  runtime: RuntimeInfo | null;
}

export interface RuntimeStatus {
  object: "runtime";
  online: boolean;
  connected: boolean;
  runtime_id?: string | null;
  mode?: RuntimeMode | null;
  last_seen_ms?: number | null;
  runtime: RuntimeInfo | null;
  runtimes?: Array<{ id: string; mode: RuntimeMode; online: boolean; last_seen_ms: number | null }>;
}

export type ExecState = "running" | "exited" | "killed" | "error";

export interface ExecSummary {
  object: "exec";
  id: string;
  state: ExecState;
}

export interface ExecResult {
  object: "exec";
  id: string;
  state: ExecState;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  started_at: string;
  duration_ms: number;
}

export interface ProcessEntry {
  pid: number;
  ppid: number;
  user: string;
  stat: string;
  cpu: number;
  mem: number;
  command: string;
}

export interface RuntimeApiError extends Error {
  status: number;
  type: string;
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw Object.assign(new Error("backend not reachable"), { status: 0, type: "network_error" }) as RuntimeApiError;
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const error = (parsed as { error?: { message?: string; type?: string } } | null)?.error;
    throw Object.assign(new Error(error?.message ?? `HTTP ${res.status}`), {
      status: res.status,
      type: error?.type ?? "unknown_error",
    }) as RuntimeApiError;
  }
  return parsed as T;
}

export interface ExecOptions {
  cwd?: string | null;
  timeout_ms?: number;
  /** Target one registered device; omit for the panel's default runtime. */
  runtimeId?: string | null;
  signal?: AbortSignal;
}

/** `?runtime_id=` keeps every call on the device the panel has selected. */
function withRuntime(path: string, runtimeId?: string | null): string {
  if (!runtimeId) return path;
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}runtime_id=${encodeURIComponent(runtimeId)}`;
}

export const runtimeApi = {
  status: (signal?: AbortSignal, runtimeId?: string | null) =>
    request<RuntimeStatus>("GET", withRuntime("/v1/runtime/status", runtimeId), undefined, signal),

  agents: (signal?: AbortSignal) =>
    request<{ object: "list"; data: RuntimeAgent[] }>("GET", "/v1/runtime/agents", undefined, signal),

  exec: (command: string, opts: ExecOptions = {}) =>
    request<ExecSummary>(
      "POST",
      withRuntime("/v1/runtime/exec", opts.runtimeId),
      { command, cwd: opts.cwd ?? null, timeout_ms: opts.timeout_ms ?? 30000, runtime_id: opts.runtimeId ?? undefined },
      opts.signal,
    ),

  execResult: (id: string, signal?: AbortSignal, runtimeId?: string | null) =>
    request<ExecResult>("GET", withRuntime(`/v1/runtime/exec/${encodeURIComponent(id)}`, runtimeId), undefined, signal),

  killExec: (id: string, runtimeId?: string | null) =>
    request<ExecSummary>(
      "POST",
      withRuntime(`/v1/runtime/exec/${encodeURIComponent(id)}/kill`, runtimeId),
      runtimeId ? { runtime_id: runtimeId } : {},
    ),

  processes: (limit = 25, signal?: AbortSignal, runtimeId?: string | null) =>
    request<{ object: "list"; data: ProcessEntry[] }>(
      "GET",
      withRuntime(`/v1/runtime/processes?limit=${encodeURIComponent(String(limit))}`, runtimeId),
      undefined,
      signal,
    ),
};
