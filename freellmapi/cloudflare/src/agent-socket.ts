/**
 * AgentSocket — one Durable Object per Storm agent (the Ubuntu runtime inside
 * Termux, or any other machine that dials out to the public endpoint).
 *
 * The agent connects outward to `GET /ws?agent_id=<id>` on the existing Worker;
 * the Worker routes the upgrade to this object by `idFromName(agent_id)`, so an
 * agent's identity is its stable id and two agents never share a socket. The
 * endpoint is public — authentication happens on the first frame, with the
 * `register` message carrying the agent secret:
 *
 *   agent -> server : {type:'register', agent_id, secret, meta?, request_id?}
 *   server -> agent : {type:'registered', agent_id, request_id, ts}
 *   agent -> server : {type:'ping', request_id?}   ->  {type:'pong', request_id, ts}
 *   server -> agent : {type:'tool_request', request_id, tool, args, deadline_ts}
 *   agent -> server : {type:'tool_result', request_id, ok, result?, code?, message?}
 *   either side     : {type:'error', request_id?, code, message}
 *
 * The secret comes from `agent-ws-secret:<agent_id>` in KV when present (per
 * agent, rotatable) and otherwise from the `AGENT_WS_SECRET` Worker secret
 * (shared). With neither configured the object refuses every registration:
 * a missing secret must never mean open access. Secrets are compared in
 * constant time and are never echoed back, logged or stored.
 *
 * Tool execution is intentionally NOT implemented here: this object is the
 * transport and protocol only — it forwards a `tool_request` to the connected
 * agent and resolves it with that agent's `tool_result` (correlated by
 * `request_id`). Unknown, late or duplicated results cannot resolve anything.
 *
 * Hibernation: sockets are accepted with `state.acceptWebSocket()`, so the
 * object can hibernate while the agent stays connected; identity and metadata
 * live on the socket attachment, which survives hibernation.
 */

import type { Env } from './chat';

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_REQUEST_TIMEOUT_MS = 120_000;
/** Replays of a retried request_id are answered from here (bounded, in-memory). */
const COMPLETED_CACHE_LIMIT = 128;
/** agent ids become Durable Object names and KV key suffixes. */
const AGENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isValidAgentId(value: unknown): value is string {
  return typeof value === 'string' && AGENT_ID_PATTERN.test(value);
}

type Attachment = {
  agent_id: string;
  connected_at: number;
  last_seen: number;
  registered: boolean;
  meta: Record<string, unknown> | null;
};

type PendingEntry = {
  socket: WebSocket;
  tool: string;
  promise: Promise<ToolResponse>;
  resolve: (value: ToolResponse) => void;
  reject: (reason: AgentTransportError) => void;
  timer: ReturnType<typeof setTimeout>;
};

export type ToolResponse = {
  ok: boolean;
  request_id: string;
  tool: string;
  result?: unknown;
  error?: { code: string; message: string };
};

/** Transport-level failure that maps onto an HTTP status for /ws/request. */
export class AgentTransportError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const JSON_HEADERS = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/** SHA-256 + XOR comparison: equal-length digests, no early exit on content. */
async function secretsMatch(given: string, expected: string): Promise<boolean> {
  if (!given || !expected) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(given)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i]! ^ right[i]!;
  return diff === 0;
}

/** Keep only small, non-sensitive fields: the attachment is size-limited. */
function sanitizeMeta(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ['host', 'os', 'arch', 'platform', 'release', 'node', 'version', 'mode']) {
    const v = source[key];
    if (typeof v === 'string' && v.length <= 120) out[key] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

export class AgentSocket {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly completed = new Map<string, ToolResponse>();

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.headers.get('upgrade') === 'websocket') return this.acceptUpgrade(request);
    if (url.pathname === '/status') return this.statusResponse();
    if (url.pathname === '/request' && request.method === 'POST') return this.handleRequest(request);
    return json({ error: { code: 'not_found', message: 'unknown agent socket route' } }, 404);
  }

  /** 101 Switching Protocols; the socket is bound to the agent id from the URL. */
  acceptUpgrade(request: Request): Response {
    const url = new URL(request.url);
    const agentId = (url.searchParams.get('agent_id') ?? request.headers.get('x-agent-id') ?? '').trim();
    if (!isValidAgentId(agentId)) {
      return json(
        { error: { code: 'invalid_request_error', message: 'agent_id (1-64 chars: A-Z a-z 0-9 . _ -) is required on the WebSocket URL' } },
        400,
      );
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const now = Date.now();
    const attachment: Attachment = { agent_id: agentId, connected_at: now, last_seen: now, registered: false, meta: null };
    server.serializeAttachment(attachment);
    this.state.acceptWebSocket(server);
    // Workerd supports the `webSocket` field on a 101 response; the DOM typing
    // of ResponseInit does not, hence the cast.
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  /** Hibernation entry point; each frame is one JSON message. */
  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') {
      this.send(socket, { type: 'error', request_id: null, code: 'invalid_message', message: 'only JSON text frames are supported' });
      return;
    }
    await this.handleMessage(socket, message);
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    this.failPendingFor(socket, 'agent disconnected');
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    this.failPendingFor(socket, 'agent connection failed');
  }

  /** One frame from the agent (extracted so tests drive it directly). */
  async handleMessage(socket: WebSocket, raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      msg = parsed as Record<string, unknown>;
    } catch {
      this.send(socket, { type: 'error', request_id: null, code: 'invalid_json', message: 'message must be a JSON object' });
      return;
    }

    const attachment = this.attachment(socket);
    if (!attachment) return; // not a socket this object accepted
    socket.serializeAttachment({ ...attachment, last_seen: Date.now() });

    const type = typeof msg.type === 'string' ? msg.type : '';
    switch (type) {
      case 'register':
        await this.register(socket, msg);
        return;
      case 'ping':
        this.send(socket, { type: 'pong', request_id: typeof msg.request_id === 'string' ? msg.request_id : null, ts: Date.now() });
        return;
      case 'tool_result':
        this.handleToolResult(socket, msg);
        return;
      case 'error':
        this.handleAgentError(socket, msg);
        return;
      default:
        this.send(socket, {
          type: 'error',
          request_id: typeof msg.request_id === 'string' ? msg.request_id : null,
          code: 'unknown_type',
          message: `unsupported message type '${type}'`,
        });
    }
  }

  private async register(socket: WebSocket, msg: Record<string, unknown>): Promise<void> {
    const attachment = this.attachment(socket);
    if (!attachment) return;
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : null;
    const agentId = typeof msg.agent_id === 'string' ? msg.agent_id.trim() : '';
    if (!agentId || agentId !== attachment.agent_id) {
      this.rejectRegistration(socket, requestId, 4400, 'invalid_agent', 'register agent_id must match the agent_id of the connection');
      return;
    }
    const expected = await this.expectedSecret(agentId);
    if (!expected) {
      this.rejectRegistration(socket, requestId, 1011, 'not_configured', 'agent authentication is not configured on this worker');
      return;
    }
    const secret = typeof msg.secret === 'string' ? msg.secret : '';
    if (!(await secretsMatch(secret, expected))) {
      this.rejectRegistration(socket, requestId, 4401, 'unauthorized', 'invalid agent credentials');
      return;
    }

    const now = Date.now();
    // A reconnect of the same agent replaces its previous socket: one live
    // registration per agent id, and nothing is dispatched to the stale one.
    for (const other of this.state.getWebSockets()) {
      if (other === socket) continue;
      const otherAttachment = this.attachment(other);
      if (otherAttachment?.registered && otherAttachment.agent_id === agentId) {
        this.failPendingFor(other, 'agent reconnected');
        try {
          other.close(1000, 'replaced by a newer connection');
        } catch {
          // already closed
        }
      }
    }

    socket.serializeAttachment({
      ...attachment,
      registered: true,
      last_seen: now,
      meta: sanitizeMeta(msg.meta),
    } satisfies Attachment);
    this.send(socket, { type: 'registered', agent_id: agentId, request_id: requestId, ts: now });
  }

  private rejectRegistration(socket: WebSocket, requestId: string | null, closeCode: number, code: string, message: string): void {
    this.send(socket, { type: 'error', request_id: requestId, code, message });
    try {
      socket.close(closeCode, code);
    } catch {
      // already closed
    }
  }

  private handleToolResult(socket: WebSocket, msg: Record<string, unknown>): void {
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : '';
    if (!requestId) {
      this.send(socket, { type: 'error', request_id: null, code: 'invalid_request', message: 'tool_result requires request_id' });
      return;
    }
    const entry = this.pending.get(requestId);
    // Late results from a replaced socket, and unknown ids, are dropped: they
    // must never resolve a request that belongs to another connection.
    if (!entry || entry.socket !== socket) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);

    const errorObject = msg.error && typeof msg.error === 'object' ? (msg.error as Record<string, unknown>) : null;
    const ok = msg.ok !== false && !errorObject && typeof msg.error !== 'string';
    const response: ToolResponse = ok
      ? { ok: true, request_id: requestId, tool: entry.tool, result: msg.result ?? null }
      : {
          ok: false,
          request_id: requestId,
          tool: entry.tool,
          error: {
            code: typeof msg.code === 'string' ? msg.code : typeof errorObject?.code === 'string' ? (errorObject.code as string) : 'tool_error',
            message:
              typeof msg.message === 'string'
                ? msg.message
                : typeof msg.error === 'string'
                  ? msg.error
                  : typeof errorObject?.message === 'string'
                    ? (errorObject.message as string)
                    : 'tool execution failed',
          },
        };
    this.remember(requestId, response);
    entry.resolve(response);
  }

  private handleAgentError(socket: WebSocket, msg: Record<string, unknown>): void {
    const requestId = typeof msg.request_id === 'string' ? msg.request_id : '';
    const message = typeof msg.message === 'string' ? msg.message : 'agent reported an error';
    if (!requestId) {
      this.send(socket, { type: 'error', request_id: null, code: 'invalid_request', message: 'error requires request_id' });
      return;
    }
    const entry = this.pending.get(requestId);
    if (!entry || entry.socket !== socket) return;
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    entry.reject(new AgentTransportError(502, typeof msg.code === 'string' ? msg.code : 'agent_error', message));
  }

  /** POST /request — server -> agent tool_request, awaited until tool_result. */
  async handleRequest(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ error: { code: 'invalid_request_error', message: 'invalid JSON body' } }, 400);
    }
    const tool = typeof body.tool === 'string' ? body.tool.trim() : '';
    if (!tool) return json({ error: { code: 'invalid_request_error', message: 'tool is required' } }, 400);
    const args = body.args;
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) {
      return json({ error: { code: 'invalid_request_error', message: 'args must be a JSON object' } }, 400);
    }
    const requestId = typeof body.request_id === 'string' && body.request_id.trim() ? body.request_id.trim() : crypto.randomUUID();
    if (requestId.length > 128) {
      return json({ error: { code: 'invalid_request_error', message: 'request_id must be at most 128 characters' } }, 400);
    }
    const requestedTimeout = typeof body.timeout_ms === 'number' && Number.isFinite(body.timeout_ms) ? body.timeout_ms : DEFAULT_REQUEST_TIMEOUT_MS;
    const timeoutMs = Math.min(Math.max(Math.floor(requestedTimeout), 1_000), MAX_REQUEST_TIMEOUT_MS);

    const socket = this.registeredSocket();
    if (!socket) {
      return json({ error: { code: 'agent_offline', message: 'no registered agent connection for this agent id' } }, 503);
    }

    // Idempotency: a retried request_id returns the recorded answer, and a
    // duplicate that is still in flight joins the same promise.
    const replay = this.completed.get(requestId);
    if (replay) return json(replay);
    const inflight = this.pending.get(requestId);
    if (inflight) return this.respond(await inflight.promise);

    let resolveEntry!: (value: ToolResponse) => void;
    let rejectEntry!: (reason: AgentTransportError) => void;
    const promise = new Promise<ToolResponse>((resolve, reject) => {
      resolveEntry = resolve;
      rejectEntry = reject;
    });
    const timer = setTimeout(() => {
      this.pending.delete(requestId);
      rejectEntry(new AgentTransportError(504, 'agent_timeout', `agent did not answer '${tool}' within ${timeoutMs} ms`));
    }, timeoutMs);
    this.pending.set(requestId, { socket, tool, promise, resolve: resolveEntry, reject: rejectEntry, timer });

    try {
      socket.send(
        JSON.stringify({
          type: 'tool_request',
          request_id: requestId,
          tool,
          args: args ?? {},
          deadline_ts: Date.now() + timeoutMs,
        }),
      );
    } catch {
      this.failPendingFor(socket, 'agent disconnected');
    }

    try {
      return this.respond(await promise);
    } catch (err) {
      const failure = err instanceof AgentTransportError ? err : new AgentTransportError(502, 'agent_error', String(err));
      return json({ error: { code: failure.code, message: failure.message } }, failure.status);
    }
  }

  private respond(response: ToolResponse): Response {
    // A tool-level failure is still a completed exchange: 200 with ok:false,
    // so the caller can tell "the agent said no" from "the agent never answered".
    return json(response);
  }

  async statusResponse(): Promise<Response> {
    const sockets = this.state.getWebSockets();
    const registered = sockets.filter((socket) => this.attachment(socket)?.registered);
    const active = registered.length ? this.attachment(registered[registered.length - 1]!) : null;
    return json({
      agent_id: active?.agent_id ?? null,
      online: registered.length > 0,
      connections: sockets.length,
      connected_at: active?.connected_at ?? null,
      last_seen_ms: active?.last_seen ? Date.now() - active.last_seen : null,
      meta: active?.meta ?? null,
      inflight: this.pending.size,
    });
  }

  private registeredSocket(): WebSocket | null {
    const sockets = this.state.getWebSockets().filter((socket) => this.attachment(socket)?.registered);
    const live = sockets.filter((socket) => socket.readyState === 1);
    return live.length ? live[live.length - 1]! : null;
  }

  private attachment(socket: WebSocket): Attachment | null {
    try {
      const value = socket.deserializeAttachment();
      if (!value || typeof value !== 'object') return null;
      const attachment = value as Record<string, unknown>;
      if (typeof attachment.agent_id !== 'string') return null;
      return {
        agent_id: attachment.agent_id,
        connected_at: typeof attachment.connected_at === 'number' ? attachment.connected_at : 0,
        last_seen: typeof attachment.last_seen === 'number' ? attachment.last_seen : 0,
        registered: attachment.registered === true,
        meta: (attachment.meta ?? null) as Record<string, unknown> | null,
      };
    } catch {
      return null;
    }
  }

  private async expectedSecret(agentId: string): Promise<string> {
    const perAgent = await this.env.CACHE?.get(`agent-ws-secret:${agentId}`);
    if (perAgent && perAgent.trim()) return perAgent.trim();
    return (this.env.AGENT_WS_SECRET ?? '').trim();
  }

  private send(socket: WebSocket, message: Record<string, unknown>): void {
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // The socket is gone; its close event cleans up.
    }
  }

  private remember(requestId: string, response: ToolResponse): void {
    this.completed.set(requestId, response);
    while (this.completed.size > COMPLETED_CACHE_LIMIT) {
      const oldest = this.completed.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.completed.delete(oldest);
    }
  }

  private failPendingFor(socket: WebSocket, message: string): void {
    for (const [requestId, entry] of this.pending) {
      if (entry.socket !== socket) continue;
      clearTimeout(entry.timer);
      this.pending.delete(requestId);
      entry.reject(new AgentTransportError(503, 'agent_disconnected', message));
    }
  }
}
