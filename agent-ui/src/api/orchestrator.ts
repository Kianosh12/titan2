import { ORCHESTRATOR_URL, UNIFIED_API_KEY, type HistoryEvent } from "../data/mock";

export interface OrchestrateToolCall {
  call_id: string;
  tool_id: string;
  agent_id: string;
  status: string;
  output: unknown;
  error: string | null;
  duration_ms: number;
}

export interface OrchestrateAgentsResponse {
  run_id: string;
  status: "completed" | "failed" | "budget_exceeded";
  plan: { tasks: { agent_id: string; instruction: string }[] } | null;
  task_results: { agent_id: string; agent_name: string; run: { status: string; final_content: string | null; tool_calls: OrchestrateToolCall[] } }[];
  summary: string | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  events: HistoryEvent[];
  error: string | null;
}

export class OrchestratorUnavailableError extends Error {
  constructor(detail: string) {
    super(detail);
  }
}

/**
 * A team run that finished with status "failed". It carries the final result
 * so the UI can still salvage what really happened (files actually written,
 * per-task execution evidence) instead of reducing the run to an error string.
 */
export class OrchestratorRunFailedError extends OrchestratorUnavailableError {
  readonly result: TeamRunResult | null;
  constructor(detail: string, result: TeamRunResult | null) {
    super(detail);
    this.result = result;
  }
}

export interface OrchestrateStreamEvent {
  type: string;
  run_id?: string;
  seq?: number;
  event_id?: string;
  task_id?: string | null;
  agent_id?: string | null;
  data?: Record<string, unknown>;
}

/**
 * Runs a multi-agent orchestration over the SSE stream of
 * POST /v1/orchestrate/agents and resolves with the final run result
 * (OrchestrateAgentsResponse) carried by the run_final event's `data`.
 *
 * Each stream event is forwarded to `onEvent` exactly once, in arrival
 * order; duplicate events (same seq+type) are dropped. Rejects with
 * OrchestratorUnavailableError on connection errors, aborts, missing
 * run_final, or a failed run.
 */
export async function runAgents(
  request: string,
  signal?: AbortSignal,
  model: string | null = null,
  onEvent?: (ev: OrchestrateStreamEvent) => void,
): Promise<OrchestrateAgentsResponse> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}/v1/orchestrate/agents`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      body: JSON.stringify({ request, ...(model ? { model } : {}), stream: true }),
      signal,
    });
  } catch (err) {
    throw new OrchestratorUnavailableError(
      err instanceof Error && err.name === "AbortError" ? "aborted" : "backend not reachable",
    );
  }
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new OrchestratorUnavailableError(detail || `HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const seen = new Set<string>();
  let finalResult: OrchestrateAgentsResponse | null = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const dataLine = part.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        try {
          const ev = JSON.parse(dataLine.slice(5).trim()) as OrchestrateStreamEvent;
          const dedupKey = ev.seq !== undefined ? `${ev.seq}:${ev.type}` : JSON.stringify(ev);
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          if (ev.type === "run_final") {
            finalResult = (ev.data ?? {}) as unknown as OrchestrateAgentsResponse;
          }
          onEvent?.(ev);
        } catch {
          // ignore malformed lines
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new OrchestratorUnavailableError("aborted");
    }
    throw err;
  }
  if (!finalResult) {
    throw new OrchestratorUnavailableError("stream ended before run_final");
  }
  if (finalResult.status === "failed") {
    throw new OrchestratorUnavailableError(`اجرای ارکستراسیون ناموفق بود: ${finalResult.error ?? "orchestration failed"}`);
  }
  return finalResult;
}

/**
 * One parked connector request as it travels on the SSE `connection_required`
 * event and in the run result. Protocol fields are optional because a stored
 * result from before Phase 6 predates them; ids and permissions are mandatory.
 */
export interface ConnectionRequestRef {
  id: string;
  connector_id: string;
  connector_label: string;
  agent_id: string;
  reason: string;
  permissions: string[];
  request_id?: string;
  service?: string;
  provider?: string;
  required_capabilities?: string[];
  status?: "pending" | "connected" | "denied" | "expired";
  authorization?: { method: string; authorization_url: string | null; fields: string[] } | null;
  mission_id?: string | null;
  run_id?: string | null;
  created_at?: string;
}

export interface TeamRunResult {
  run_id: string;
  status: "completed" | "failed" | "budget_exceeded" | "cancelled" | "blocked";
  approval_required?: { tools: string[]; resume_run_id: string } | null;
  /** The run parked on connectors the user has not connected yet. */
  connection_required?: {
    requests: ConnectionRequestRef[];
    resume_run_id: string;
    run_id?: string;
    mission_id?: string | null;
    status?: "pending";
  } | null;
  plan: { objective: string; mode: string; tasks: { task_id: string; agent_id: string; objective: string; depends_on: string[] }[] } | null;
  task_results: { task_id: string; agent_id: string; status: string; content: string | null; error: string | null; execution_status?: string | null }[];
  review: { verdict: string; reasons: string[]; corrections?: { task_id: string; feedback: string }[] } | null;
  correction_cycles: number;
  summary: string | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  events?: { type: string; seq: number; at: string; agent_id: string | null; model_id: string | null; data: Record<string, unknown> }[];
  error: string | null;
}

export interface RunTeamOptions {
  /**
   * Grants approval-gated (sensitive) tools such as write_file for this run.
   * Defaults to true: the Agent Lite run is autonomous — the user's send
   * click is the explicit, one-time grant for this run. The request carries
   * `allow_sensitive: true` and `policy: "autonomous"` so gated tools execute
   * inline; server-side policy enforcement is never bypassed. Never persisted.
   */
  allowSensitive?: boolean;
  /**
   * Resume a run the backend parked as `blocked` — on an ungranted approval
   * or on connector requests the agent does not hold: same run id, saved plan
   * and already-completed tasks are kept server-side; only the remaining
   * tasks execute. An approval resume needs the user's grant for
   * `allowSensitive`; a connector resume (connect or deny, via the shared
   * `resumeRunRef`) carries no grant and keeps the gate the parked run had.
   */
  resumeRunId?: string | null;
  resumeResults?: TeamRunResult["task_results"];
}

/**
 * Runs a professional agent-team execution over the SSE stream of
 * POST /v1/team/run and resolves with the TeamRunResult carried by the
 * run_final event's `data`. A run_final whose status is "failed" instead
 * rejects with OrchestratorRunFailedError (carrying that result, so the UI
 * keeps the real per-task evidence); "blocked" is a real result and resolves.
 * Same reliability contract as runAgents: in-order forwarding, dedup by
 * event_id or seq+type, a terminal run_final is required (a stream that ends
 * without one rejects), abort support.
 *
 * `options.allowSensitive` defaults to true (autonomous Agent Lite run): the
 * user's send click is the explicit confirmation for this single run, and the
 * wire carries `allow_sensitive: true` with `policy: "autonomous"`.
 */
export async function runTeam(
  request: string,
  signal?: AbortSignal,
  model: string | null = null,
  onEvent?: (ev: OrchestrateStreamEvent) => void,
  options: RunTeamOptions = {},
): Promise<TeamRunResult> {
  let res: Response;
  try {
    res = await fetch(`${ORCHESTRATOR_URL}/v1/team/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(UNIFIED_API_KEY ? { authorization: `Bearer ${UNIFIED_API_KEY}` } : {}),
      },
      body: JSON.stringify({
        request,
        ...(model ? { model } : {}),
        stream: true,
        allow_sensitive: options.allowSensitive === true,
        // Autonomous execution: registered tools run inline instead of parking
        // the run on an approval prompt. Policy enforcement stays server-side.
        policy: "autonomous",
        ...(options.resumeRunId ? { resume_run_id: options.resumeRunId } : {}),
        ...(options.resumeResults ? { resume_results: options.resumeResults } : {}),
      }),
      signal,
    });
  } catch (err) {
    throw new OrchestratorUnavailableError(
      err instanceof Error && err.name === "AbortError" ? "aborted" : "backend not reachable",
    );
  }
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new OrchestratorUnavailableError(detail || `HTTP ${res.status}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const seen = new Set<string>();
  let finalResult: TeamRunResult | null = null;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const dataLine = part.split("\n").find((l) => l.startsWith("data:"));
        if (!dataLine) continue;
        try {
          const ev = JSON.parse(dataLine.slice(5).trim()) as OrchestrateStreamEvent;
          const dedupKey = ev.event_id ? `id:${ev.event_id}` : ev.seq !== undefined ? `${ev.seq}:${ev.type}` : JSON.stringify(ev);
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          if (ev.type === "run_final") {
            finalResult = (ev.data ?? {}) as unknown as TeamRunResult;
          }
          onEvent?.(ev);
        } catch {
          // ignore malformed lines
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new OrchestratorUnavailableError("aborted");
    }
    throw err;
  }
  if (!finalResult) {
    throw new OrchestratorUnavailableError("stream ended before run_final");
  }
  if (finalResult.status === "failed") {
    throw new OrchestratorRunFailedError(`اجرای تیم ناموفق بود: ${finalResult.error ?? "team run failed"}`, finalResult);
  }
  // status "blocked" is a real result (capability gap: missing tools), not a
  // transport failure — it is returned to the UI to be rendered honestly.
  return finalResult;
}
