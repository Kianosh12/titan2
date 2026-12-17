/**
 * Worker routing for the public agent channel: /ws upgrade, /ws/request,
 * /ws/status. The Durable Object namespace is wired to the real AgentSocket
 * with a faked workerd state boundary, so the whole path (route validation ->
 * per-agent routing -> protocol) is production code.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/worker';
import { AgentSocket } from '../src/agent-socket';
import type { Env } from '../src/chat';

const KEY = 'test-key';
const SHARED = 'shared-secret-for-tests';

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

const namespaces = new Map<string, { instance: AgentSocket; state: FakeState }>();

function namespace(env: Env): DurableObjectNamespace {
  return {
    idFromName: (name: string) => name,
    get: (name: string) => {
      if (!namespaces.has(name)) {
        const state = new FakeState();
        namespaces.set(name, { state, instance: new AgentSocket(state as unknown as DurableObjectState, env) });
      }
      const entry = namespaces.get(name)!;
      return { fetch: (input: Request) => entry.instance.fetch(input) };
    },
  } as unknown as DurableObjectNamespace;
}

function makeEnv(): Env {
  const env = {
    UNIFIED_API_KEY: KEY,
    AGENT_WS_SECRET: SHARED,
    FREEPI_BRIDGE_TOKEN: 'bridge-token',
    CACHE: { get: async () => null } as unknown as KVNamespace,
    DB: {
      prepare: () => ({
        all: async () => ({ results: [{ id: 1, platform: 'freepi', model_id: 'freepi:particle', display_name: 'Particle' }] }),
        first: async () => ({ ok: 1 }),
        bind: () => ({ all: async () => ({ results: [] }) }),
      }),
    } as unknown as D1Database,
  } as unknown as Env;
  env.AGENT_SOCKET = namespace(env);
  return env;
}

const realResponse = globalThis.Response;
const realPair = (globalThis as Record<string, unknown>).WebSocketPair;

beforeEach(() => {
  namespaces.clear();
  class UpgradeResponse {
    status: number;
    init: Record<string, unknown>;
    constructor(_body: unknown, init: Record<string, unknown> = {}) {
      this.status = Number(init.status ?? 200);
      this.init = init;
    }
  }
  globalThis.Response = new Proxy(realResponse, {
    construct(target, args, newTarget) {
      const init = (args[1] ?? {}) as Record<string, unknown>;
      if (Number(init.status) === 101) return new UpgradeResponse(args[0], init) as unknown as Response;
      return Reflect.construct(target, args, newTarget);
    },
    get(target, prop, receiver) {
      return Reflect.get(target, prop, receiver);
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
});

afterEach(() => {
  globalThis.Response = realResponse;
  (globalThis as Record<string, unknown>).WebSocketPair = realPair;
});

function call(path: string, init: RequestInit = {}, env: Env = makeEnv()): Promise<Response> {
  return worker.fetch(new Request(`http://worker.test${path}`, init), env);
}

const upgradeHeaders = { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13' };
const auth = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };

describe('/ws upgrade route', () => {
  it('returns 101 and lands in the Durable Object of that agent id', async () => {
    const env = makeEnv();
    const response = await call('/ws?agent_id=phone-ubuntu', { headers: upgradeHeaders }, env);
    expect(response.status).toBe(101);
    const entry = namespaces.get('phone-ubuntu')!;
    expect(entry).toBeDefined();
    expect(entry.state.sockets[0]?.attachment).toMatchObject({ agent_id: 'phone-ubuntu' });
  });

  it('routes two agents to two separate Durable Objects', async () => {
    const env = makeEnv();
    expect((await call('/ws?agent_id=phone-ubuntu', { headers: upgradeHeaders }, env)).status).toBe(101);
    expect((await call('/ws?agent_id=cloud-bridge', { headers: upgradeHeaders }, env)).status).toBe(101);
    expect([...namespaces.keys()].sort()).toEqual(['cloud-bridge', 'phone-ubuntu']);
    expect(namespaces.get('phone-ubuntu')!.instance).not.toBe(namespaces.get('cloud-bridge')!.instance);
  });

  it('answers 426 (not the SPA page) for a plain GET', async () => {
    const response = await call('/ws?agent_id=phone-ubuntu');
    expect(response.status).toBe(426);
    expect(response.headers.get('upgrade')).toBe('websocket');
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('upgrade_required');
  });

  it('rejects an upgrade without agent_id before touching the Durable Object', async () => {
    const response = await call('/ws', { headers: upgradeHeaders });
    expect(response.status).toBe(400);
    expect(namespaces.size).toBe(0);
  });

  it('rejects a traversal-ish agent id', async () => {
    const response = await call('/ws?agent_id=..%2F..%2Fetc', { headers: upgradeHeaders });
    expect(response.status).toBe(400);
    expect(namespaces.size).toBe(0);
  });
});

describe('/ws/request route', () => {
  async function connected(env: Env, agentId = 'phone-ubuntu') {
    await call(`/ws?agent_id=${agentId}`, { headers: upgradeHeaders }, env);
    const socket = namespaces.get(agentId)!.state.sockets[0]! as unknown as FakeSocket & WebSocket;
    await namespaces.get(agentId)!.instance.handleMessage(socket, JSON.stringify({ type: 'register', agent_id: agentId, secret: SHARED }));
    return socket;
  }

  it('requires the inference key', async () => {
    const response = await call('/ws/request', { method: 'POST', body: JSON.stringify({ agent_id: 'phone-ubuntu', tool: 'run_command' }) });
    expect(response.status).toBe(401);
  });

  it('forwards to the named agent and returns its tool_result', async () => {
    const env = makeEnv();
    const socket = await connected(env);
    const pending = call(
      '/ws/request',
      { method: 'POST', headers: auth, body: JSON.stringify({ agent_id: 'phone-ubuntu', tool: 'run_command', args: { command: 'pwd' }, request_id: 'req-1' }) },
      env,
    );
    await viWaitFor(() => socket.messages().some((m) => m.type === 'tool_request'));
    const dispatched = socket.messages().find((m) => m.type === 'tool_request')!;
    expect(dispatched).toMatchObject({ type: 'tool_request', request_id: 'req-1', tool: 'run_command', args: { command: 'pwd' } });

    await namespaces.get('phone-ubuntu')!.instance.handleMessage(
      socket,
      JSON.stringify({ type: 'tool_result', request_id: 'req-1', ok: true, result: { stdout: '/home/u\n' } }),
    );
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, request_id: 'req-1', result: { stdout: '/home/u\n' } });
  });

  it('does not deliver a request to a different agent', async () => {
    const env = makeEnv();
    const phone = await connected(env, 'phone-ubuntu');
    const response = await call(
      '/ws/request',
      { method: 'POST', headers: auth, body: JSON.stringify({ agent_id: 'cloud-bridge', tool: 'run_command', request_id: 'req-2' }) },
      env,
    );
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('agent_offline');
    expect(phone.messages().some((m) => m.type === 'tool_request')).toBe(false);
  });

  it('rejects a body without agent_id', async () => {
    const response = await call('/ws/request', { method: 'POST', headers: auth, body: JSON.stringify({ tool: 'run_command' }) });
    expect(response.status).toBe(400);
  });
});

describe('/ws/status route', () => {
  it('requires the inference key', async () => {
    expect((await call('/ws/status?agent_id=phone-ubuntu')).status).toBe(401);
  });

  it('reports the agent as offline before it registers and online after', async () => {
    const env = makeEnv();
    const offline = (await (await call('/ws/status?agent_id=phone-ubuntu', { headers: auth }, env)).json()) as Record<string, unknown>;
    expect(offline).toMatchObject({ agent_id: 'phone-ubuntu', online: false });

    await call('/ws?agent_id=phone-ubuntu', { headers: upgradeHeaders }, env);
    const socket = namespaces.get('phone-ubuntu')!.state.sockets[0]! as unknown as FakeSocket & WebSocket;
    await namespaces.get('phone-ubuntu')!.instance.handleMessage(socket, JSON.stringify({ type: 'register', agent_id: 'phone-ubuntu', secret: SHARED }));

    const online = (await (await call('/ws/status?agent_id=phone-ubuntu', { headers: auth }, env)).json()) as Record<string, unknown>;
    expect(online).toMatchObject({ agent_id: 'phone-ubuntu', online: true });
  });
});

describe('existing surfaces are untouched', () => {
  it('keeps /health working', async () => {
    const response = await call('/health');
    expect(response.status).toBe(200);
    expect(((await response.json()) as Record<string, unknown>).status).toBe('ok');
  });

  it('keeps /v1/models working', async () => {
    const response = await call('/v1/models');
    expect(response.status).toBe(200);
    const body = (await response.json()) as { object: string; data: unknown[] };
    expect(body.object).toBe('list');
    expect(body.data.length).toBeGreaterThan(0);
  });

  it('does not require an agent secret for the model API', async () => {
    const response = await call('/v1/models', { headers: { authorization: `Bearer ${KEY}` } });
    expect(response.status).toBe(200);
  });
});

async function viWaitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
