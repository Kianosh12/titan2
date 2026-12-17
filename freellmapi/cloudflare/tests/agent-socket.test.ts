/**
 * AgentSocket Durable Object — the public /ws protocol (register, ping/pong,
 * tool_request/tool_result, error) with per-agent identity and request_id
 * correlation. The Durable Object plumbing is faked at the boundary workerd
 * provides (state + WebSocketPair); every handler under test is production code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSocket, isValidAgentId } from '../src/agent-socket';
import type { Env } from '../src/chat';

class FakeSocket {
  readyState = 1;
  sent: string[] = [];
  closes: Array<{ code: number; reason: string }> = [];
  attachment: unknown = null;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.closes.push({ code, reason });
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  messages(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }

  last(): Record<string, unknown> {
    const all = this.messages();
    return all[all.length - 1]!;
  }
}

class FakeState {
  sockets: FakeSocket[] = [];
  acceptWebSocket(socket: FakeSocket): void {
    if (!this.sockets.includes(socket)) this.sockets.push(socket);
  }
  getWebSockets(): FakeSocket[] {
    return this.sockets.filter((socket) => socket.readyState !== 3);
  }
}

const SHARED = 'shared-secret-for-tests';

function makeEnv(overrides: Partial<Env> & { kv?: Map<string, string> } = {}): Env {
  const kv = overrides.kv ?? new Map<string, string>();
  return {
    UNIFIED_API_KEY: 'test-key',
    AGENT_WS_SECRET: SHARED,
    CACHE: { get: async (key: string) => kv.get(key) ?? null } as unknown as KVNamespace,
    ...overrides,
  } as Env;
}

function makeDo(env: Env = makeEnv()) {
  const state = new FakeState();
  const socketInstance = new AgentSocket(state as unknown as DurableObjectState, env);
  return { state, socketInstance };
}

function upgradeRequest(agentId: string | null): Request {
  const query = agentId === null ? '' : `?agent_id=${encodeURIComponent(agentId)}`;
  return new Request(`https://gateway.test/ws${query}`, {
    headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13' },
  });
}

let realResponse: typeof Response;
let realPair: unknown;

beforeEach(() => {
  realResponse = globalThis.Response;
  realPair = (globalThis as Record<string, unknown>).WebSocketPair;
});

afterEach(() => {
  globalThis.Response = realResponse;
  (globalThis as Record<string, unknown>).WebSocketPair = realPair;
  vi.restoreAllMocks();
});

/** Node's Response refuses status 101; workerd's accepts it plus `webSocket`. */
function stubUpgradeGlobals() {
  const genuine = globalThis.Response;
  class UpgradeResponse {
    status: number;
    init: Record<string, unknown>;
    constructor(_body: unknown, init: Record<string, unknown> = {}) {
      this.status = Number(init.status ?? 200);
      this.init = init;
    }
  }
  globalThis.Response = new Proxy(genuine, {
    construct(target, args, newTarget) {
      const init = (args[1] ?? {}) as Record<string, unknown>;
      if (Number(init.status) === 101) return new UpgradeResponse(args[0], init) as unknown as Response;
      return Reflect.construct(target, args, newTarget);
    },
    apply(target, thisArg, args) {
      return Reflect.apply(target, thisArg, args);
    },
  });

  class FakePair {
    0: FakeSocket;
    1: FakeSocket;
    constructor() {
      this[0] = new FakeSocket();
      this[1] = new FakeSocket();
    }
  }
  (globalThis as Record<string, unknown>).WebSocketPair = FakePair;
}

async function connected(agentId = 'phone-ubuntu', env: Env = makeEnv()) {
  stubUpgradeGlobals();
  const { state, socketInstance } = makeDo(env);
  const response = (await socketInstance.fetch(upgradeRequest(agentId))) as unknown as {
    status: number;
    init: { webSocket: FakeSocket };
  };
  // The DO only needs the WebSocket surface; the test keeps the fake's
  // inspection helpers (sent/closes/attachment) on the same value.
  const server = state.sockets[0]! as unknown as FakeSocket & WebSocket;
  return { response, server, client: response.init.webSocket, state, socketInstance };
}

async function registered(agentId = 'phone-ubuntu', env: Env = makeEnv()) {
  const ctx = await connected(agentId, env);
  await ctx.socketInstance.handleMessage(ctx.server, JSON.stringify({ type: 'register', agent_id: agentId, secret: SHARED }));
  return ctx;
}

describe('agent id validation', () => {
  it('accepts stable ids and rejects path-like ones', () => {
    expect(isValidAgentId('phone-ubuntu')).toBe(true);
    expect(isValidAgentId('termux_1.2')).toBe(true);
    expect(isValidAgentId('')).toBe(false);
    expect(isValidAgentId('../../etc')).toBe(false);
    expect(isValidAgentId('a'.repeat(65))).toBe(false);
    expect(isValidAgentId(null)).toBe(false);
  });
});

describe('WebSocket upgrade', () => {
  it('answers 101 and hands the client socket to the agent id in the URL', async () => {
    const { response, server } = await connected('phone-ubuntu');
    expect(response.status).toBe(101);
    expect(server.attachment).toMatchObject({ agent_id: 'phone-ubuntu', registered: false });
  });

  it('refuses an upgrade without a valid agent id', async () => {
    stubUpgradeGlobals();
    const { socketInstance } = makeDo();
    const response = (await socketInstance.fetch(upgradeRequest(null))) as unknown as { status: number };
    expect(response.status).toBe(400);
  });

  it('refuses an upgrade with a traversal-ish agent id', async () => {
    stubUpgradeGlobals();
    const { socketInstance } = makeDo();
    const response = (await socketInstance.fetch(upgradeRequest('../../etc/passwd'))) as unknown as { status: number };
    expect(response.status).toBe(400);
  });
});

describe('register authentication', () => {
  it('registers with the shared secret and reports the agent id', async () => {
    const { socketInstance, server } = await connected('phone-ubuntu');
    await socketInstance.handleMessage(
      server,
      JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: SHARED, request_id: 'r-1', meta: { os: 'Ubuntu 24.04', arch: 'aarch64', token: 'never-stored' } }),
    );
    expect(server.last()).toMatchObject({ type: 'registered', agent_id: 'phone-ubuntu', request_id: 'r-1' });
    const attachment = server.attachment as Record<string, unknown>;
    expect(attachment.registered).toBe(true);
    expect(attachment.meta).toEqual({ os: 'Ubuntu 24.04', arch: 'aarch64' });
  });

  it('rejects a wrong secret with unauthorized and closes 4401', async () => {
    const { socketInstance, server } = await connected('phone-ubuntu');
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: 'wrong', request_id: 'r-2' }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'unauthorized', request_id: 'r-2' });
    expect(server.closes.at(-1)?.code).toBe(4401);
    expect((server.attachment as Record<string, unknown>).registered).toBe(false);
  });

  it('rejects a missing secret', async () => {
    const { socketInstance, server } = await connected('phone-ubuntu');
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu' }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'unauthorized' });
  });

  it('rejects a register that claims another agent id', async () => {
    const { socketInstance, server } = await connected('phone-ubuntu');
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'other-agent', secret: SHARED }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'invalid_agent' });
    expect(server.closes.at(-1)?.code).toBe(4400);
  });

  it('fails closed when no secret is configured anywhere', async () => {
    const { socketInstance, server } = await connected('phone-ubuntu', makeEnv({ AGENT_WS_SECRET: '' }));
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: '' }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'not_configured' });
  });

  it('prefers the per-agent KV secret over the shared one', async () => {
    const kv = new Map([['agent-ws-secret:phone-ubuntu', 'agent-only-secret']]);
    const env = makeEnv({ kv });
    const { socketInstance, server } = await connected('phone-ubuntu', env);
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: SHARED }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'unauthorized' });
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: 'agent-only-secret' }));
    expect(server.last()).toMatchObject({ type: 'registered' });
  });
});

describe('keepalive and framing', () => {
  it('answers ping with pong and echoes the request id', async () => {
    const { socketInstance, server } = await connected();
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'ping', request_id: 'p-1' }));
    expect(server.last()).toMatchObject({ type: 'pong', request_id: 'p-1' });
  });

  it('answers invalid JSON with a structured error instead of dropping the socket', async () => {
    const { socketInstance, server } = await connected();
    await socketInstance.handleMessage(server, 'not json');
    expect(server.last()).toMatchObject({ type: 'error', code: 'invalid_json' });
    expect(server.readyState).toBe(1);
  });

  it('answers an unknown type with unknown_type', async () => {
    const { socketInstance, server } = await connected();
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'nope', request_id: 'x' }));
    expect(server.last()).toMatchObject({ type: 'error', code: 'unknown_type', request_id: 'x' });
  });

  it('rejects a binary frame', async () => {
    const { socketInstance, server } = await connected();
    await socketInstance.webSocketMessage(server, new ArrayBuffer(4));
    expect(server.last()).toMatchObject({ code: 'invalid_message' });
  });
});

describe('two-way tool requests', () => {
  it('dispatches a tool_request and resolves it with the matching tool_result', async () => {
    const { socketInstance, server } = await registered();
    const pending = socketInstance.handleRequest(
      new Request('https://agent-socket/request', {
        method: 'POST',
        body: JSON.stringify({ tool: 'run_command', args: { command: 'uname -a' }, request_id: 'req-7' }),
      }),
    );
    await vi.waitFor(() => expect(server.messages().some((m) => m.type === 'tool_request')).toBe(true));
    const dispatched = server.messages().find((m) => m.type === 'tool_request')!;
    expect(dispatched).toMatchObject({ type: 'tool_request', request_id: 'req-7', tool: 'run_command', args: { command: 'uname -a' } });

    await socketInstance.handleMessage(
      server,
      JSON.stringify({ type: 'tool_result', request_id: 'req-7', ok: true, result: { stdout: 'Linux aarch64\n' } }),
    );

    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, request_id: 'req-7', tool: 'run_command', result: { stdout: 'Linux aarch64\n' } });
  });

  it('keeps a tool-level failure as a completed exchange (200, ok:false)', async () => {
    const { socketInstance, server } = await registered();
    const pending = socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command', args: {}, request_id: 'req-8' }) }),
    );
    await vi.waitFor(() => expect(server.messages().some((m) => m.type === 'tool_request')).toBe(true));
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'tool_result', request_id: 'req-8', ok: false, code: 'denied', message: 'command not allowed' }));
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'denied', message: 'command not allowed' } });
  });

  it('maps an agent-sent error frame to 502', async () => {
    const { socketInstance, server } = await registered();
    const pending = socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command', request_id: 'req-9' }) }),
    );
    await vi.waitFor(() => expect(server.messages().some((m) => m.type === 'tool_request')).toBe(true));
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'error', request_id: 'req-9', code: 'busy', message: 'agent busy' }));
    const response = await pending;
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: 'busy', message: 'agent busy' } });
  });

  it('answers 503 agent_offline when nothing is registered', async () => {
    const { socketInstance } = await connected(); // accepted, never registered
    const response = await socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command' }) }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'agent_offline' } });
  });

  it('times out with 504 when the agent never answers', async () => {
    const { socketInstance } = await registered();
    const response = await socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command', request_id: 'req-slow', timeout_ms: 1000 }) }),
    );
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: { code: 'agent_timeout' } });
  }, 5000);

  it('replays a completed request_id instead of dispatching it twice', async () => {
    const { socketInstance, server } = await registered();
    const body = JSON.stringify({ tool: 'run_command', request_id: 'req-dup' });
    const first = socketInstance.handleRequest(new Request('https://agent-socket/request', { method: 'POST', body }));
    await vi.waitFor(() => expect(server.messages().some((m) => m.type === 'tool_request')).toBe(true));
    await socketInstance.handleMessage(server, JSON.stringify({ type: 'tool_result', request_id: 'req-dup', ok: true, result: 1 }));
    await (await first).json();

    const second = await socketInstance.handleRequest(new Request('https://agent-socket/request', { method: 'POST', body }));
    expect(await second.json()).toMatchObject({ ok: true, request_id: 'req-dup' });
    expect(server.messages().filter((m) => m.type === 'tool_request')).toHaveLength(1);
  });

  it('rejects a request without a tool before touching the socket', async () => {
    const { socketInstance, server } = await registered();
    const response = await socketInstance.handleRequest(new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ args: {} }) }));
    expect(response.status).toBe(400);
    expect(server.messages().some((m) => m.type === 'tool_request')).toBe(false);
  });
});

describe('disconnect and reconnect', () => {
  it('fails in-flight requests with 503 when the agent disconnects', async () => {
    const { socketInstance, server } = await registered();
    const pending = socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command', request_id: 'req-drop' }) }),
    );
    await vi.waitFor(() => expect(server.messages().some((m) => m.type === 'tool_request')).toBe(true));
    await socketInstance.webSocketClose(server);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'agent_disconnected' } });
  });

  it('replaces the old socket when the same agent reconnects, and ignores its late results', async () => {
    const { socketInstance, state, server: first } = await registered('phone-ubuntu');

    stubUpgradeGlobals();
    const second = (await socketInstance.fetch(upgradeRequest('phone-ubuntu'))) as unknown as { status: number };
    expect(second.status).toBe(101);
    const secondServer = state.sockets[1]! as unknown as FakeSocket & WebSocket;
    await socketInstance.handleMessage(secondServer, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: SHARED }));

    expect(first.closes.at(-1)?.code).toBe(1000);
    expect((secondServer.attachment as Record<string, unknown>).registered).toBe(true);

    const pending = socketInstance.handleRequest(
      new Request('https://agent-socket/request', { method: 'POST', body: JSON.stringify({ tool: 'run_command', request_id: 'req-new' }) }),
    );
    await vi.waitFor(() => expect(secondServer.messages().some((m) => m.type === 'tool_request')).toBe(true));
    expect(first.messages().some((m) => m.type === 'tool_request')).toBe(false);

    // A late result on the stale socket must not resolve the new request.
    await socketInstance.handleMessage(first, JSON.stringify({ type: 'tool_result', request_id: 'req-new', ok: true, result: 'stale' }));
    await socketInstance.handleMessage(secondServer, JSON.stringify({ type: 'tool_result', request_id: 'req-new', ok: true, result: 'fresh' }));
    expect(await (await pending).json()).toMatchObject({ result: 'fresh' });
  });

  it('reports status from the registered socket only', async () => {
    const before = (await (await connected('phone-ubuntu')).socketInstance.statusResponse()).status;
    expect(before).toBe(200);

    const { socketInstance } = await registered('phone-ubuntu');
    const body = (await (await socketInstance.statusResponse()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ online: true, agent_id: 'phone-ubuntu' });
  });
});
