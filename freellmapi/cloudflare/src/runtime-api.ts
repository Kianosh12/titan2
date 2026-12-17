/**
 * Storm Runtime API — the panel's view of the Ubuntu/Termux runtime.
 *
 * Thin, authenticated proxy: the Worker forwards to the BridgeHub Durable
 * Object, which sends one `runtime` message over the device's outbound
 * WebSocket. No endpoint on the phone is exposed; the bearer key never leaves
 * the Worker, and the device token never reaches the browser.
 *
 * More than one runtime may be registered (the cloud bridge and a phone in
 * Termux). `GET /v1/runtime/agents` lists them; every other route accepts an
 * optional `runtime_id` (query string for GET, body for POST) and otherwise
 * targets the execution bridge, then the newest connected runtime.
 */
import { type Env, apiErrorResponse, requireInferenceAuth } from './chat';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

interface HubResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  error_code?: string;
}

interface HubRuntime {
  id?: string;
  mode?: string;
  online?: boolean;
  connected_at?: number;
  last_seen_ms?: number;
  runtime?: Record<string, unknown> | null;
}

interface HubStatus {
  connected?: boolean;
  last_seen_ms?: number | null;
  meta?: { runtime?: unknown } | null;
  runtimes?: HubRuntime[];
}

async function hubFetch(env: Env, path: string, init?: RequestInit): Promise<Response> {
  if (!env.FREEPI_BRIDGE_HUB) {
    return apiErrorResponse('FREEPI_BRIDGE_HUB durable object binding is not configured', 'configuration_error', 503);
  }
  const stub = env.FREEPI_BRIDGE_HUB.get(env.FREEPI_BRIDGE_HUB.idFromName('primary'));
  return stub.fetch(new Request(`https://hub${path}`, init));
}

async function readStatus(env: Env): Promise<HubStatus | Response> {
  const response = await hubFetch(env, '/status');
  if (!response.ok) return apiErrorResponse('bridge hub is not reachable', 'runtime_unavailable', 502);
  return (await response.json()) as HubStatus;
}

function runtimeAgents(status: HubStatus): HubRuntime[] {
  const list = Array.isArray(status.runtimes) ? status.runtimes : [];
  return list.filter((r): r is HubRuntime & { id: string } => typeof r?.id === 'string');
}

async function runtimeOp(env: Env, op: string, args: Record<string, unknown>, runtimeId = ''): Promise<Response> {
  const body: Record<string, unknown> = { op, args };
  if (runtimeId) body.runtime_id = runtimeId;
  const response = await hubFetch(env, '/runtime', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // Bridge offline / bad request: keep the hub's own code so the panel can
    // tell "not connected" from "command rejected".
    const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    return apiErrorResponse(
      payload?.error?.message ?? `runtime hub answered HTTP ${response.status}`,
      payload?.error?.code ?? 'runtime_unavailable',
      response.status,
    );
  }
  const payload = (await response.json()) as HubResult;
  if (!payload.ok) {
    return apiErrorResponse(payload.error ?? 'runtime operation failed', payload.error_code ?? 'runtime_error', 400);
  }
  return new Response(JSON.stringify(payload.result ?? null), { status: 200, headers: JSON_HEADERS });
}

/** Requested runtime: an explicit id from the caller, else null (= hub default). */
function requestedRuntime(url: URL, body?: Record<string, unknown>): string {
  const fromBody = typeof body?.runtime_id === 'string' ? body.runtime_id.trim() : '';
  return fromBody || (url.searchParams.get('runtime_id') ?? '').trim();
}

export async function handleRuntimeRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/v1/runtime/')) return null;

  const denied = requireInferenceAuth(request, env);
  if (denied) return denied;

  if (url.pathname === '/v1/runtime/status' && request.method === 'GET') {
    const status = await readStatus(env);
    if (status instanceof Response) return status;
    const list = runtimeAgents(status);
    const wanted = requestedRuntime(url);
    const selected = wanted
      ? list.find((r) => r.id === wanted) ?? null
      : list.find((r) => r.online) ?? list[0] ?? null;
    const runtime = selected?.runtime ?? (status.connected ? status.meta?.runtime ?? null : null);
    const online = selected ? Boolean(selected.online) : Boolean(status.connected && runtime);
    return new Response(
      JSON.stringify({
        object: 'runtime',
        online,
        connected: Boolean(status.connected),
        runtime_id: selected?.id ?? null,
        mode: selected?.mode ?? null,
        last_seen_ms: selected?.last_seen_ms ?? status.last_seen_ms ?? null,
        runtime,
        runtimes: list.map((r) => ({ id: r.id, mode: r.mode ?? 'local', online: Boolean(r.online), last_seen_ms: r.last_seen_ms ?? null })),
      }),
      { status: 200, headers: JSON_HEADERS },
    );
  }

  if (url.pathname === '/v1/runtime/agents' && request.method === 'GET') {
    const status = await readStatus(env);
    if (status instanceof Response) return status;
    const data = runtimeAgents(status).map((r) => ({
      id: r.id,
      mode: r.mode ?? 'local',
      online: Boolean(r.online),
      connected_at: r.connected_at ?? null,
      last_seen_ms: r.last_seen_ms ?? null,
      runtime: r.runtime ?? null,
    }));
    return new Response(JSON.stringify({ object: 'list', data }), { status: 200, headers: JSON_HEADERS });
  }

  if (url.pathname === '/v1/runtime/exec' && request.method === 'POST') {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return apiErrorResponse('Request body must be JSON', 'invalid_request_error', 400);
    }
    const command = typeof body.command === 'string' ? body.command : '';
    if (!command.trim()) return apiErrorResponse("'command' must be a non-empty string", 'invalid_request_error', 400);
    if (command.length > 8_000) return apiErrorResponse("'command' is capped at 8000 characters", 'invalid_request_error', 400);
    const args: Record<string, unknown> = { command };
    if (typeof body.cwd === 'string' && body.cwd) args.cwd = body.cwd;
    if (body.timeout_ms !== undefined) {
      const timeout = Number(body.timeout_ms);
      if (!Number.isFinite(timeout) || timeout < 1_000 || timeout > 120_000) {
        return apiErrorResponse("'timeout_ms' must be between 1000 and 120000", 'invalid_request_error', 400);
      }
      args.timeout_ms = timeout;
    }
    const result = await runtimeOp(env, 'exec', args, requestedRuntime(url, body));
    if (result.status !== 200) return result;
    const exec = (await result.json()) as { id: string; state: string };
    return new Response(JSON.stringify({ object: 'exec', ...exec }), { status: 200, headers: JSON_HEADERS });
  }

  const execMatch = /^\/v1\/runtime\/exec\/([^/]+)$/.exec(url.pathname);
  if (execMatch && request.method === 'GET') {
    const result = await runtimeOp(env, 'poll', { id: execMatch[1] }, requestedRuntime(url));
    if (result.status !== 200) return result;
    return new Response(JSON.stringify({ object: 'exec', ...(await result.json() as Record<string, unknown>) }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }

  const killMatch = /^\/v1\/runtime\/exec\/([^/]+)\/kill$/.exec(url.pathname);
  if (killMatch && request.method === 'POST') {
    const result = await runtimeOp(env, 'kill', { id: killMatch[1] }, requestedRuntime(url));
    if (result.status !== 200) return result;
    return new Response(JSON.stringify({ object: 'exec', ...(await result.json() as Record<string, unknown>) }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }

  if (url.pathname === '/v1/runtime/processes' && request.method === 'GET') {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 25) || 25, 1), 100);
    const result = await runtimeOp(env, 'processes', { limit }, requestedRuntime(url));
    if (result.status !== 200) return result;
    return new Response(JSON.stringify({ object: 'list', data: await result.json() }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  }

  return apiErrorResponse('unknown runtime route', 'not_found', 404);
}
