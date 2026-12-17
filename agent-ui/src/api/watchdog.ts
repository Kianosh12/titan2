import { ORCHESTRATOR_URL, UNIFIED_API_KEY } from "../data/mock";

/**
 * Client for the Storm watchdog status API. Types mirror the Worker contract
 * exactly; the panel renders only what this endpoint returns.
 */

export type ServiceName = "worker" | "cli" | "bridge";
export type ServiceStatus = "ready" | "restarting" | "failed" | "unknown";
export type LogLevel = "info" | "warn" | "error";
export type LogService = "bridge" | "cli" | "worker" | "watchdog";
export type WatchdogEvent = "restart" | "ready" | "probe" | "give_up";

export interface WatchdogService {
  name: ServiceName;
  label: string;
  status: ServiceStatus;
  ok: boolean;
  detail: string;
  restarts: number;
  failures: number;
  last_restart_at: string | null;
  last_error: string | null;
  next_attempt_at: string | null;
  checked_at: string;
}

export interface WatchdogLogEntry {
  ts: string;
  level: LogLevel;
  service: LogService;
  event: WatchdogEvent;
  message: string;
}

export interface WatchdogStatus {
  object: "watchdog";
  generated_at: string;
  interval_ms: number;
  workspace_root: string;
  host: string;
  services: WatchdogService[];
  log: WatchdogLogEntry[];
}

export interface WatchdogApiError extends Error {
  status: number;
  type: string;
}

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}${path}`, {
      method: "GET",
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw Object.assign(new Error("backend not reachable"), { status: 0, type: "network_error" }) as WatchdogApiError;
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
    }) as WatchdogApiError;
  }
  return parsed as T;
}

export const watchdogApi = {
  status: (signal?: AbortSignal) => request<WatchdogStatus>("/v1/watchdog/status", signal),

  logs: (limit = 100, signal?: AbortSignal) =>
    request<{ object: "list"; data: WatchdogLogEntry[] }>(
      `/v1/watchdog/logs?limit=${encodeURIComponent(String(limit))}`,
      signal,
    ),
};
