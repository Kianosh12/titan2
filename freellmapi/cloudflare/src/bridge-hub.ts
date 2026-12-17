/**
 * BridgeHub — a Durable Object that pairs the FreeLLMAPI worker with the
 * connected Local Execution Bridge (the machine running the official,
 * signed-in free-pi CLI) and with every registered Storm Runtime agent, each
 * under its own runtime id.
 *
 * Protocol (JSON over WebSocket):
 *   bridge -> hub : {type:'hello', ...} | {type:'response', id, ok, text?, model?, usage?, error?} | {type:'module_response', id, ok, result?, error?, error_code?} | {type:'runtime_response', id, ok, result?, error?, error_code?} | {type:'fs_response', id, ok, result?, error?, error_code?} | {type:'inflight', id, inflight, queued} | {type:'ping'}
 *   hub    -> bridge: {type:'execute', id, prompt, deadline_ts} | {type:'cancel', id} | {type:'fs', id, op, args} | {type:'module', id, engine, op, args} | {type:'runtime', id, op, args} | {type:'query_inflight', id} | {type:'pong'}
 *
 * HTTP (from fetch(), i.e. the worker):
 *   POST /forward  {prompt, timeout_ms?, task_id?} -> queues execute, awaits bridge response (long-poll).
 *        `timeout_ms` bounds that one HTTP request only: it is a request
 *        lifetime, never a task or run budget. A 504 means "this request
 *        expired", the caller re-issues the turn, and the task keeps its state.
 *        `model` is deliberately NOT forwarded: the prompt is pasted into the
 *        user's own interactive free-pi CLI session, whose model is chosen in
 *        that TUI; the bridge wire protocol has no model field and silently
 *        dropping the value is worse than rejecting it up front.
 *        Statuses: 400 on a bad body or a `model` field, 503 with no bridge
 *        connected, 504 when the bridge reports a timeout, 502 when the bridge
 *        drops the request (its pending caller is rejected, not left waiting).
 *   POST /cancel   {task_id, wait_ms?} -> rejects every forwarded request of
 *        that task, sends `cancel` for them to the bridge, then polls the
 *        bridge's own inflight count (`query_inflight`) until it reaches 0 or
 *        `wait_ms` (default 8000, capped at 30000) expires ->
 *        {released, inflight, dropped}; `dropped` lists the rejected request
 *        ids, `released` is true only when inflight is 0, and -1 means the
 *        count could not be read. Statuses: 400 without a `task_id`; with no
 *        bridge connected it answers 200 {released:true, inflight:0}.
 *   POST /fs       {op, root, ...args} -> one workspace filesystem operation
 *        executed by the bridge on the host machine (Node fs); the whole body
 *        is forwarded to the bridge as `args` (`root` is the workspace prefix
 *        it resolves paths against), and the SAME sandboxing rules are
 *        re-checked on the bridge side
 *   POST /module   {engine, op, args} -> one Execution Infrastructure Module
 *        operation (terminal / test_runner) executed by the bridge on the host
 *        inside the workspace sandbox; results are redacted bridge-side
 *   POST /runtime  {op, args, runtime_id?} -> one Storm Runtime Agent operation
 *        (info / exec / poll / kill / processes) on the Ubuntu/Termux host; an
 *        exec returns an id the caller polls, and the bridge dials out so no
 *        port is opened on the device. `runtime_id` targets one registered
 *        runtime; without it the execution bridge answers, and on a remote-only
 *        deployment the newest connected runtime does. Statuses: 400 on a bad
 *        body or a missing `op`, 404 for an unknown `runtime_id`, 503 with no
 *        runtime agent connected, 502 on timeout or a dropped operation.
 *   GET  /status    -> {connected, last_seen_ms, inflight, meta, runtimes}
 *        `connected`/`meta` describe the execution bridge (the machine that
 *        drives the free-pi CLI); `runtimes` lists every runtime agent, so a
 *        phone (mode 'remote') and the cloud bridge coexist without one
 *        replacing the other.
 */

import type { Env } from './chat';

export class BridgeHub {
  private bridge: WebSocket | null = null;
  private meta: Record<string, unknown> | null = null;
  /** Every runtime agent, keyed by runtime id. A reconnect of the same device
   *  replaces its own entry only; different devices never displace each other. */
  private runtimes = new Map<string, { socket: WebSocket; meta: Record<string, unknown>; mode: string; connected_at: number; last_seen: number }>();
  /** Mode announced in the connect query string, read again on hello. */
  private socketModes = new WeakMap<WebSocket, string>();
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; socket: WebSocket; task_id?: string | null }>();
  private lastSeen = 0;
  private waiters = new Set<() => void>();

  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

  broadcastStatus() {
    for (const w of this.waiters) w();
    this.waiters.clear();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const expected = this.env.FREEPI_BRIDGE_TOKEN;

    if (url.pathname === '/status') {
      // Status reads are open to the worker's own auth layer (it checks the
      // unified key before proxying here); nothing sensitive is returned.
      const connected = !!(this.bridge && this.bridge.readyState === 1);
      const body = {
        connected,
        inflight: this.pending.size,
        last_seen_ms: this.lastSeen ? Date.now() - this.lastSeen : null,
        meta: this.meta,
        runtimes: this.runtimeList(),
      };
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    }

    if (request.headers.get('upgrade') === 'websocket') {
      // Only the bridge's outbound WebSocket carries the shared token.
      const token = url.searchParams.get('token') ?? request.headers.get('x-bridge-token') ?? '';
      if (!expected || token !== expected) {
        return new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'bridge token mismatch' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return this.handleBridgeConnect(request);
    }

    // /forward comes from the worker itself (already unified-key authorized).

    if (url.pathname === '/forward' && request.method === 'POST') {
      return this.handleForward(request);
    }

    if (url.pathname === '/cancel' && request.method === 'POST') {
      return this.handleCancel(request);
    }

    if (url.pathname === '/session/release' && request.method === 'POST') {
      return this.handleSessionRelease(request);
    }

    if (url.pathname === '/fs' && request.method === 'POST') {
      return this.handleFsForward(request);
    }
    if (url.pathname === '/module' && request.method === 'POST') {
      return this.handleModuleForward(request);
    }
    if (url.pathname === '/runtime' && request.method === 'POST') {
      return this.handleRuntimeForward(request);
    }

    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'unknown hub route' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
  }

  /** One WebSocket message from the bridge (extracted for testability). */
  handleBridgeMessage(data: string, server: WebSocket): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    this.lastSeen = Date.now();
    for (const entry of this.runtimes.values()) {
      if (entry.socket === server) entry.last_seen = this.lastSeen;
    }
    if (msg.type === 'hello') {
      // Only the current connection may (re)announce itself; a stale socket's
      // late hello must not overwrite the newer bridge's metadata. A remote
      // runtime is the exception: it registers under its own id and leaves the
      // execution slot alone, so phone and cloud runtime both stay visible.
      const mode = this.socketModes.get(server) ?? 'local';
      if (server !== this.bridge && mode !== 'remote') return;
      const runtime = (msg.runtime ?? null) as Record<string, unknown> | null;
      const runtimeId = typeof runtime?.id === 'string' ? runtime.id : '';
      if (runtimeId) {
        const existing = this.runtimes.get(runtimeId);
        if (existing && existing.socket !== server) {
          // The same device reconnected: keep one registration, drop the stale
          // socket so the panel never lists the device twice.
          this.failPendingFor(existing.socket);
          try {
            existing.socket.close(1000, 'replaced by the same runtime');
          } catch {
            // already closed
          }
        }
        this.runtimes.set(runtimeId, {
          socket: server,
          meta: msg as Record<string, unknown>,
          mode,
          connected_at: existing?.connected_at ?? Date.now(),
          last_seen: Date.now(),
        });
        this.broadcastStatus();
      }
      if (server === this.bridge) this.meta = msg as never;
      server.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    } else if (msg.type === 'ping') {
      server.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    } else if (msg.type === 'inflight' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id);
      if (p && p.socket === server) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        p.resolve({ ok: true, inflight: (Number(msg.inflight) || 0) + (Number(msg.queued) || 0) });
      }
    } else if (msg.type === 'response' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id);
      if (p && p.socket === server) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg);
        else {
          const err = new Error((msg.error as string) || 'bridge execution failed') as Error & { bridge?: unknown };
          err.bridge = { error_code: msg.error_code, session: msg.session, turn: msg.turn };
          p.reject(err);
        }
      }
      this.broadcastStatus();
    } else if (msg.type === 'module_response' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id);
      if (p && p.socket === server) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg);
        // Keep the bridge's own error code (e.g. outside_workspace) — module
        // tools surface it instead of a bare transport error.
        else p.resolve({ ...msg, ok: false });
      }
      this.broadcastStatus();
    } else if (msg.type === 'runtime_response' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id);
      if (p && p.socket === server) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg);
        // Runtime errors carry their own code (invalid_args, outside_home, ...).
        else p.resolve({ ...msg, ok: false });
      }
      this.broadcastStatus();
    } else if (msg.type === 'fs_response' && typeof msg.id === 'string') {
      const p = this.pending.get(msg.id);
      if (p && p.socket === server) {
        clearTimeout(p.timer);
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg);
        // Keep the bridge's own error code (e.g. ENOENT) — callers such as
        // the write_file handler tolerate it; a bare Error would drop it.
        else p.resolve({ ...msg, ok: false });
      }
      this.broadcastStatus();
    }
  }

  handleBridgeConnect(request: Request): Response {
    const pair = new WebSocketPair();
    const server = pair[1];
    // 'remote' is announced in the connect query string: that socket serves
    // Storm Runtime operations only and must never take the execution slot.
    const mode = new URL(request.url).searchParams.get('mode') === 'remote' ? 'remote' : 'local';
    if (mode !== 'remote' && this.bridge && this.bridge !== server) {
      // A newer bridge replaces the old one: fail only that socket's pending
      // requests now (same 'bridge disconnected' contract), then release it, so
      // its later close event cannot touch requests dispatched to this socket.
      const previous = this.bridge;
      this.failPendingFor(previous);
      try {
        previous.close(1000, 'replaced by a newer bridge');
      } catch {
        // already closed
      }
      this.bridge = null;
    }
    this.socketModes.set(server, mode);
    if (mode !== 'remote') this.bridge = server;
    const compat = server; // Workers WebSocket: use addEventListener-free style below

    server.accept();
    const self = this;

    server.addEventListener('message', (ev) => {
      self.handleBridgeMessage(typeof ev.data === 'string' ? ev.data : String(ev.data), server);
    });

    server.addEventListener('close', () => {
      self.handleBridgeClosed(server);
    });

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Bridge socket went away: drop every pending request dispatched on it so
   *  callers fail fast with a clear error instead of waiting out their full
   *  timeout. Requests belonging to a newer connection are untouched. */
  handleBridgeClosed(server: WebSocket): void {
    if (this.bridge === server) {
      this.bridge = null;
      this.meta = null;
    }
    for (const [id, entry] of this.runtimes) {
      if (entry.socket === server) this.runtimes.delete(id);
    }
    this.failPendingFor(server);
    this.broadcastStatus();
  }

  /** One row per registered runtime agent, newest first. */
  private runtimeList(): Array<{ id: string; mode: string; online: boolean; connected_at: number; last_seen_ms: number; runtime: Record<string, unknown> | null }> {
    const now = Date.now();
    return [...this.runtimes.entries()]
      .map(([id, entry]) => ({
        id,
        mode: entry.mode,
        online: entry.socket.readyState === 1,
        connected_at: entry.connected_at,
        last_seen_ms: now - entry.last_seen,
        runtime: (entry.meta.runtime ?? null) as Record<string, unknown> | null,
      }))
      .sort((a, b) => b.connected_at - a.connected_at);
  }

  /** Runtime socket for a request: an explicit id, else the execution bridge,
   *  else (remote-only deployment) the newest connected runtime. */
  private resolveRuntimeSocket(runtimeId: string): WebSocket | null {
    const open = (s: WebSocket | undefined | null): s is WebSocket => !!s && s.readyState === 1;
    if (runtimeId) {
      const entry = this.runtimes.get(runtimeId);
      return open(entry?.socket) ? entry!.socket : null;
    }
    if (open(this.bridge)) return this.bridge;
    const newest = this.runtimeList().find((r) => r.online);
    return newest ? this.runtimes.get(newest.id)?.socket ?? null : null;
  }

  /** Reject only the pending requests that were dispatched on `server`. */
  private failPendingFor(server: WebSocket): void {
    for (const [id, p] of this.pending) {
      if (p.socket !== server) continue;
      clearTimeout(p.timer);
      p.reject(new Error('bridge disconnected'));
      this.pending.delete(id);
    }
  }

  /**
   * Drop one task's queued work on the bridge and wait for the CLI to go idle.
   * Every forwarded request of that task is rejected here as well, so a retry
   * never queues behind a dead attempt. Then polls the bridge's own inflight
   * count over the socket (`query_inflight`) until it is 0 or `wait_ms` runs
   * out; -1 when the bridge does not answer within 3 s.
   */
  async handleCancel(request: Request): Promise<Response> {
    let body: { task_id?: unknown; wait_ms?: unknown };
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const taskId = typeof body?.task_id === 'string' ? body.task_id : '';
    const waitMs = Math.min(Math.max(Number(body?.wait_ms) || 8_000, 0), 30_000);
    if (!taskId) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'task_id is required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!this.bridge || this.bridge.readyState !== 1) {
      return new Response(JSON.stringify({ released: true, inflight: 0 }), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    }
    const dropped: string[] = [];
    for (const [id, p] of this.pending) {
      if (p.task_id !== taskId) continue;
      // Ask the bridge to drop it, then settle the waiting forward honestly.
      this.bridge.send(JSON.stringify({ type: 'cancel', id }));
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new Error('cancelled'));
      dropped.push(id);
    }
    const deadline = Date.now() + waitMs;
    let inflight = -1;
    while (Date.now() < deadline) {
      inflight = await this.bridgeInflight();
      if (inflight === 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    return new Response(JSON.stringify({ released: inflight === 0, inflight, dropped }), {
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
    });
  }

  /**
   * Close one mission's CLI conversation (terminal mission). The bridge kills
   * that mission's pane and forgets the live entry; the recorded CLI session
   * id stays on disk, and a new mission always gets a new key, so nothing from
   * a finished mission can leak into a later one.
   */
  async handleSessionRelease(request: Request): Promise<Response> {
    let body: { session_key?: unknown };
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const key = typeof body?.session_key === 'string' ? body.session_key.trim() : '';
    if (!key || key.length > 200) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'session_key is required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!this.bridge || this.bridge.readyState !== 1) {
      return new Response(JSON.stringify({ released: false, bridge_offline: true }), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    }
    const id = crypto.randomUUID();
    const p = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge session release timed out'));
      }, 8_000);
      this.pending.set(id, { resolve, reject, timer, socket: this.bridge as WebSocket, task_id: null });
    });
    this.bridge.send(JSON.stringify({ type: 'release_session', id, session_key: key }));
    try {
      const result = await p;
      return new Response(JSON.stringify({ released: true, session_key: key, ...result }), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    } catch (err) {
      return new Response(JSON.stringify({
        released: false,
        session_key: key,
        error: { code: 'bridge_error', message: err instanceof Error ? err.message : String(err) },
      }), { status: 504, headers: { 'content-type': 'application/json' } });
    }
  }

  /** The bridge's own inflight count; -1 when it cannot be read. */
  private async bridgeInflight(): Promise<number> {
    const socket = this.bridge;
    if (!socket || socket.readyState !== 1) return -1;
    const id = crypto.randomUUID();
    const p = new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge status timed out'));
      }, 3_000);
      this.pending.set(id, {
        resolve: (v: any) => resolve(typeof v?.inflight === 'number' ? v.inflight : -1),
        reject,
        timer,
        socket,
      });
    });
    socket.send(JSON.stringify({ type: 'query_inflight', id }));
    try {
      return await p;
    } catch {
      return -1;
    }
  }

  async handleForward(request: Request): Promise<Response> {
    let body: { prompt?: unknown; timeout_ms?: unknown; model?: unknown; deadline_ts?: unknown; task_id?: unknown; session?: { key?: unknown; id?: unknown } | null };
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'invalid JSON body' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const taskId = typeof body?.task_id === 'string' && body.task_id ? body.task_id : null;
    let model: string | null = null;
    // This is the lifetime of ONE forwarded request (a long-poll must end so
    // the caller can retry), not a task or run budget. The task's progress is
    // persisted outside the request, so expiry never ends the mission.
    const timeoutMs = Math.min(Math.max(Number(body?.timeout_ms) || 240_000, 5_000), 600_000);
    const deadline = Date.now() + timeoutMs;
    if (!prompt) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'prompt is required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    // The composer menu names a FreePi CLI model id (`particle`,
    // `glm-5.3-flash`). It is forwarded so the bridge switches the shared CLI
    // session to it before the prompt; anything that is not a plain id token
    // is refused here because it ends up typed into the CLI's own TUI.
    if (body?.model !== undefined && body?.model !== null) {
      const requested = typeof body.model === 'string' ? body.model.trim() : '';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(requested)) {
        return new Response(JSON.stringify({
          error: { code: 'invalid_request_error', message: "'model' must be a free-pi CLI model id such as 'particle' or 'glm-5.3-flash'" },
        }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      model = requested;
    }
    if (!this.bridge || this.bridge.readyState !== 1) {
      return new Response(
        JSON.stringify({
          error: {
            code: 'bridge_offline',
            message: 'No FreePi execution bridge is connected. Start the local bridge next to the signed-in free-pi CLI.',
          },
        }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      );
    }
    // Mission-scoped CLI session (Agent Pro): { key, id? }. The bridge keys one
    // conversation per mission and resumes it by id; a request without a scope
    // keeps the legacy shared session. Validated here because the key becomes
    // a pane name on the bridge.
    let session: { key: string; id?: string } | null = null;
    if (body?.session !== undefined && body?.session !== null) {
      const key = typeof body.session?.key === 'string' ? body.session.key.trim() : '';
      const sid = body.session?.id;
      if (!key || key.length > 200 || (sid !== undefined && sid !== null && (typeof sid !== 'string' || sid.length > 200))) {
        return new Response(JSON.stringify({
          error: { code: 'invalid_request_error', message: "'session' must be {key, id?} of short strings" },
        }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      session = { key, ...(typeof sid === 'string' && sid.length > 0 ? { id: sid } : {}) };
    }

    const id = crypto.randomUUID();
    const socket = this.bridge;
    const p = new Promise<{ ok: boolean; text?: string; model?: string | null; usage?: { input: number; output: number } | null; tool_calls?: unknown[]; error?: string; session?: { key: string; cli_session_id: string | null } | null }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge execution timed out'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, socket, task_id: taskId });
    });
    socket.send(JSON.stringify({ type: 'execute', id, prompt, model, deadline_ts: deadline, ...(session ? { session } : {}) }));

    try {
      const res = await p;
      return new Response(JSON.stringify({ id, ...res }), {
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      });
    } catch (err) {
      // Tell the bridge to stop if it was merely queued — on the same socket
      // that received the dispatch, never a newer connection.
      try {
        socket.send(JSON.stringify({ type: 'cancel', id }));
      } catch {}
      const message = err instanceof Error ? err.message : String(err);
      const status = message.includes('timed out') ? 504 : 502;
      // The bridge's own failure detail (its error code, turn report and the
      // session it ran in) rides along so the caller can persist the session
      // and name the real cause instead of a bare transport error.
      const detail = (err as { bridge?: { error_code?: string; session?: unknown; turn?: unknown } }).bridge;
      return new Response(JSON.stringify({
        error: {
          code: 'bridge_error',
          message,
          ...(detail?.error_code ? { bridge_code: detail.error_code } : {}),
          ...(detail?.session ? { session: detail.session } : {}),
          ...(detail?.turn ? { turn: detail.turn } : {}),
        },
      }), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    } finally {
      this.broadcastStatus();
    }
  }

  /** One workspace filesystem operation, executed by the bridge on the host. */
  async handleFsForward(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'invalid JSON body' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const op = typeof body.op === 'string' ? body.op : '';
    if (!op) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'fs op is required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!this.bridge || this.bridge.readyState !== 1) {
      return new Response(JSON.stringify({ error: { code: 'bridge_offline', message: 'No FreePi execution bridge is connected; workspace file tools require it' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    const id = crypto.randomUUID();
    const socket = this.bridge;
    const p = new Promise<{ ok: boolean; result?: unknown; error?: string; error_code?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge fs operation timed out'));
      }, 30_000);
      this.pending.set(id, { resolve: (v) => resolve({ ok: v.ok, result: v.result, error: v.error, error_code: v.error_code }), reject, timer, socket });
    });
    socket.send(JSON.stringify({ type: 'fs', id, op, args: body }));
    try {
      const res = await p;
      return new Response(JSON.stringify(res), { headers: { 'content-type': 'application/json' } });
    } catch (err) {
      return new Response(JSON.stringify({ error: { code: 'bridge_error', message: err instanceof Error ? err.message : String(err) } }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    } finally {
      this.broadcastStatus();
    }
  }

  /**
   * One Storm Runtime Agent operation (info / exec / poll / kill / processes),
   * executed by the bridge on the Ubuntu/Termux host. Every call is short: the
   * exec op returns an id and the caller polls it for live output.
   */
  async handleRuntimeForward(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'invalid JSON body' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const op = typeof body.op === 'string' ? body.op : '';
    if (!op) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'runtime op is required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const wanted = typeof body.runtime_id === 'string' ? body.runtime_id.trim() : '';
    const target = this.resolveRuntimeSocket(wanted);
    if (!target) {
      if (wanted) {
        return new Response(JSON.stringify({ error: { code: 'runtime_not_found', message: `Runtime '${wanted}' is not connected` } }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: { code: 'runtime_offline', message: 'No Storm runtime agent is connected; start the local bridge on the device' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    const id = crypto.randomUUID();
    const socket = target;
    // The hub's own cap for a runtime op. A caller that legitimately needs
    // longer (a cold CLI session being built) asks for it, bounded here.
    const requested = typeof body.timeout_ms === 'number' && Number.isFinite(body.timeout_ms) ? body.timeout_ms : 0;
    const opTimeoutMs = Math.min(Math.max(requested, 1_000), 120_000) || 20_000;
    const p = new Promise<{ ok: boolean; result?: unknown; error?: string; error_code?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('runtime operation timed out'));
      }, opTimeoutMs);
      this.pending.set(id, { resolve: (v) => resolve({ ok: v.ok, result: v.result, error: v.error, error_code: v.error_code }), reject, timer, socket });
    });
    socket.send(JSON.stringify({ type: 'runtime', id, op, args: body.args ?? {} }));
    try {
      const res = await p;
      return new Response(JSON.stringify(res), { headers: { 'content-type': 'application/json' } });
    } catch (err) {
      return new Response(JSON.stringify({ error: { code: 'bridge_error', message: err instanceof Error ? err.message : String(err) } }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    } finally {
      this.broadcastStatus();
    }
  }

  /**
   * One Execution Infrastructure Module operation (terminal / test_runner),
   * executed by the bridge on the host inside the workspace sandbox.
   */
  async handleModuleForward(request: Request): Promise<Response> {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'invalid JSON body' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    const engine = typeof body.engine === 'string' ? body.engine : '';
    const op = typeof body.op === 'string' ? body.op : '';
    if (!engine || !op) {
      return new Response(JSON.stringify({ error: { code: 'invalid_request_error', message: 'engine and op are required' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (!this.bridge || this.bridge.readyState !== 1) {
      return new Response(JSON.stringify({ error: { code: 'bridge_offline', message: 'No FreePi execution bridge is connected; module engines require it' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    const id = crypto.randomUUID();
    const timeoutMs = 150_000; // covers the bridge's 120s module cap
    const socket = this.bridge;
    const p = new Promise<{ ok: boolean; result?: unknown; error?: string; error_code?: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge module operation timed out'));
      }, timeoutMs);
      this.pending.set(id, { resolve: (v) => resolve({ ok: v.ok, result: v.result, error: v.error, error_code: v.error_code }), reject, timer, socket });
    });
    socket.send(JSON.stringify({ type: 'module', id, engine, op, args: body.args ?? {} }));
    try {
      const res = await p;
      return new Response(JSON.stringify(res), { headers: { 'content-type': 'application/json' } });
    } catch (err) {
      return new Response(JSON.stringify({ error: { code: 'bridge_error', message: err instanceof Error ? err.message : String(err) } }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    } finally {
      this.broadcastStatus();
    }
  }
}
