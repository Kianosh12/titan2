/**
 * FreePi CLI channel — connects the worker's orchestration/chat surface to the
 * Local Execution Bridge (the machine running the signed-in official free-pi
 * CLI) through the BridgeHub Durable Object.
 *
 * Channel model (multi-channel architecture):
 *   - HTTP providers keep their existing path (direct fetch to upstream).
 *   - FreePi runs through its supported CLI channel: worker -> BridgeHub ->
 *     local bridge (WebSocket) -> free-pi CLI in its tmux session -> reply
 *     read from the CLI's own session transcript.
 *   - Output is normalized to the shared engine shape: { text, model, usage }.
 *
 * This module contains no secrets and no mock data: an empty reply from the
 * CLI is reported as a precise error, never fabricated.
 */

/** A native tool call the free-pi CLI harness made during a turn, joined
 *  with its real toolResult when one exists. `executed: false` means the
 *  CLI's own runtime rejected the call (e.g. "Tool test_run not found") —
 *  nothing ran, so the worker may execute the registered tool of the same
 *  name for real. */
export interface NativeToolCall {
  id: string | null;
  name: string;
  arguments: Record<string, unknown>;
  result: string | null;
  is_error: boolean;
  executed: boolean;
}

export interface FreepiChannelResult {
  text: string;
  model: string | null;
  usage: { input: number; output: number } | null;
  tool_calls: NativeToolCall[];
  latency_ms: number;
  channel: 'cli-bridge';
  /** The bridge's measured turn report: how much prompt the CLI session
   *  already held (`context_tokens`) and what this turn added. Absent from an
   *  older bridge, in which case nothing is claimed about context. */
  turn?: {
    stop_reason: string | null;
    context_tokens?: number | null;
    output_tokens?: number;
    tool_result_chars?: number;
    model?: string | null;
  };
  /**
   * The CLI conversation this turn ran in. Present only for a mission-scoped
   * request (Agent Pro); the legacy shared session reports none.
   */
  session?: FreepiSessionRef | null;
  cli_session_id?: string | null;
}

/** The mission-scoped CLI conversation a bridge request reported. */
export interface FreepiSessionRef {
  key: string;
  cli_session_id: string | null;
}

export class FreepiBridgeError extends Error {
  code: string;
  status: number;
  /** The bridge's own error code (turn_timeout, prompt_not_accepted, …). */
  bridge_code?: string | null;
  /** The mission CLI conversation the failed turn ran in, when it reported one. */
  session?: FreepiSessionRef | null;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function hub(env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string }): DurableObjectStub {
  if (!env.FREEPI_BRIDGE_HUB) {
    throw new FreepiBridgeError('configuration_error', 'FREEPI_BRIDGE_HUB durable object binding is not configured', 503);
  }
  // Single stable instance: one bridge connection pairs with one hub.
  return env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
}

/** Live bridge status for monitoring surfaces. */
export async function freepiBridgeStatus(env: {
  FREEPI_BRIDGE_HUB?: DurableObjectNamespace;
  FREEPI_BRIDGE_TOKEN?: string;
}): Promise<{ connected: boolean; inflight: number; last_seen_ms?: number | null; meta: Record<string, unknown> | null; runtimes: number }> {
  if (!env.FREEPI_BRIDGE_HUB) {
    return { connected: false, inflight: 0, meta: null, runtimes: 0 };
  }
  try {
    const stub = hub(env);
    const res = await stub.fetch(new URL('https://hub/status'));
    if (!res.ok) return { connected: false, inflight: 0, meta: null, runtimes: 0 };
    const body = (await res.json()) as {
      connected: boolean;
      inflight: number;
      last_seen_ms?: number | null;
      meta: Record<string, unknown> | null;
      runtimes?: unknown;
    };
    return { ...body, runtimes: Array.isArray(body.runtimes) ? body.runtimes.length : 0 };
  } catch {
    return { connected: false, inflight: 0, meta: null, runtimes: 0 };
  }
}

/**
 * Concurrency one team run may use on the connected bridge.
 *
 * The hello advertises the bridge's global `max_concurrent`, and when
 * `session_scoped` is true how many isolated CLI sessions it keeps live
 * (`session_max_live`). A team run's specialist turns all run in one
 * conversation, and the bridge serializes prompts on a session
 * (`bridge.mjs` `waitUntilIdle`), so the advertised number describes how many
 * turns the bridge serves across requests — not parallel tasks inside this
 * run. Its verified usable capacity is one turn; a disconnected bridge or a
 * hello with no usable number also means one, never more.
 */
export function bridgeRunCapacity(status: {
  connected: boolean;
  meta: Record<string, unknown> | null;
}): { max_concurrent: number; advertised_max_concurrent: number | null; source: string } {
  const positive = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null;
  const advertised = positive(status.meta?.max_concurrent);
  if (!status.connected) {
    return { max_concurrent: 1, advertised_max_concurrent: advertised, source: 'bridge-disconnected' };
  }
  return {
    max_concurrent: 1,
    advertised_max_concurrent: advertised,
    source: advertised === null ? 'bridge-hello-default' : 'bridge-hello',
  };
}

/**
 * Health-and-connectivity shape for the unauthenticated probe routes.
 * `meta` carries the bridge's environment (hostname, workspace path, tools,
 * disk/memory) — it stays on the authenticated /v1/runtime/status route only.
 */
export function publicBridgeStatus(status: {
  connected: boolean;
  inflight: number;
  last_seen_ms?: number | null;
  runtimes?: number;
}): { connected: boolean; inflight: number; last_seen_ms: number | null; runtimes: number } {
  return {
    connected: status.connected,
    inflight: status.inflight,
    last_seen_ms: status.last_seen_ms ?? null,
    // A count only: device ids, OS details and process data stay behind the
    // authenticated /v1/runtime routes.
    runtimes: status.runtimes ?? 0,
  };
}

/** Execute a prompt on the FreePi CLI through the bridge. */
export async function runFreepiViaBridge(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  prompt: string,
  timeoutMs: number,
  opts: {
    task_id?: string;
    model?: string | null;
    /**
     * Mission-scoped CLI conversation: one conversation per key, resumed by
     * id. Omitted callers (chat, probes) keep the legacy shared session.
     */
    session?: { key: string; id?: string | null };
  } = {},
): Promise<FreepiChannelResult> {
  const stub = hub(env);
  const started = Date.now();
  let res: Response;
  try {
    res = await stub.fetch(new URL('https://hub/forward'), {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        timeout_ms: timeoutMs,
        ...(opts.task_id ? { task_id: opts.task_id } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.session
          ? { session: { key: opts.session.key, ...(opts.session.id ? { id: opts.session.id } : {}) } }
          : {}),
      }),
    });
  } catch (err) {
    throw new FreepiBridgeError(
      'bridge_unreachable',
      `Bridge hub unreachable: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
  if (!res.ok) {
    let message = 'bridge forward failed';
    let code: string | null = null;
    let bridgeCode: string | null = null;
    let session: FreepiSessionRef | null = null;
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string; bridge_code?: string; session?: FreepiSessionRef };
      };
      message = body?.error?.message ?? message;
      code = body?.error?.code ?? null;
      bridgeCode = body?.error?.bridge_code ?? null;
      session = body?.error?.session ?? null;
    } catch {}
    // The bridge's own answer is the meaningful one: its status and error code
    // are forwarded as they are, and only a non-server failure becomes a 502.
    // A 504 is this one request expiring, not the task failing: it surfaces as
    // a retryable channel error and the caller re-issues the turn.
    const status = res.status >= 500 ? res.status : 502;
    const err = new FreepiBridgeError(code ?? 'bridge_error', message, status);
    err.bridge_code = bridgeCode;
    err.session = session;
    throw err;
  }
  const body = (await res.json()) as {
    ok: boolean;
    text?: string;
    model?: string | null;
    usage?: { input: number; output: number } | null;
    tool_calls?: unknown;
    turn?: {
      stop_reason?: string | null;
      context_tokens?: number | null;
      output_tokens?: number;
      tool_result_chars?: number;
      model?: string | null;
    };
    error?: string;
    error_code?: string;
    session?: FreepiSessionRef | null;
  };
  if (!body.ok || typeof body.text !== 'string' || body.text.trim().length === 0) {
    const err = new FreepiBridgeError(
      body.ok === false && typeof body.error_code === 'string' && body.error_code
        ? body.error_code
        : 'empty_response',
      body.error || 'free-pi CLI returned an empty reply',
      502,
    );
    if (body.session && typeof body.session === 'object') {
      err.session = {
        key: String(body.session.key ?? ''),
        cli_session_id: typeof body.session.cli_session_id === 'string' ? body.session.cli_session_id : null,
      };
    }
    throw err;
  }
  return {
    text: body.text,
    model: body.model ?? null,
    usage: body.usage ?? null,
    tool_calls: Array.isArray(body.tool_calls) ? (body.tool_calls as NativeToolCall[]) : [],
    latency_ms: Date.now() - started,
    channel: 'cli-bridge',
    ...(body.session && typeof body.session === 'object'
      ? {
          session: {
            key: String(body.session.key ?? ''),
            cli_session_id: typeof body.session.cli_session_id === 'string' ? body.session.cli_session_id : null,
          },
          cli_session_id: typeof body.session.cli_session_id === 'string' ? body.session.cli_session_id : null,
        }
      : {}),
    ...(body.turn && typeof body.turn === 'object'
      ? {
          turn: {
            stop_reason: typeof body.turn.stop_reason === 'string' ? body.turn.stop_reason : null,
            context_tokens: typeof body.turn.context_tokens === 'number' ? body.turn.context_tokens : null,
            output_tokens: typeof body.turn.output_tokens === 'number' ? body.turn.output_tokens : 0,
            tool_result_chars: typeof body.turn.tool_result_chars === 'number' ? body.turn.tool_result_chars : 0,
            model: body.turn.model ?? null,
          },
        }
      : {}),
  };
}

/**
 * Drop a task's queued bridge work and wait (bounded) until the bridge reports
 * no turn in flight, so a retry never queues behind the aborted attempt's CLI
 * turn. Returns whether the bridge became idle within `waitMs`.
 */
export async function releaseFreepiBridgeTask(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  taskId: string,
  waitMs = 8_000,
): Promise<{ released: boolean; inflight: number }> {
  try {
    const res = await hub(env).fetch(new URL('https://hub/cancel'), {
      method: 'POST',
      body: JSON.stringify({ task_id: taskId, wait_ms: waitMs }),
    });
    if (!res.ok) return { released: false, inflight: -1 };
    const body = (await res.json()) as { released?: boolean; inflight?: number };
    return { released: body.released === true, inflight: typeof body.inflight === 'number' ? body.inflight : -1 };
  } catch {
    return { released: false, inflight: -1 };
  }
}

/**
 * Close the CLI conversation a mission owned once that mission reached a
 * terminal state. Best-effort: a failed release leaves the pane idle (reaped
 * by the bridge's cap/TTL) and can never be mistaken for a new mission's
 * session, because a new mission always allocates a new key.
 */
export async function releaseFreepiSession(
  env: { FREEPI_BRIDGE_HUB?: DurableObjectNamespace; FREEPI_BRIDGE_TOKEN?: string },
  sessionKey: string,
): Promise<{ released: boolean }> {
  if (!sessionKey) return { released: false };
  try {
    const res = await hub(env).fetch(new URL('https://hub/session/release'), {
      method: 'POST',
      body: JSON.stringify({ session_key: sessionKey }),
    });
    if (!res.ok) return { released: false };
    const body = (await res.json()) as { released?: boolean };
    return { released: body.released === true };
  } catch {
    return { released: false };
  }
}
