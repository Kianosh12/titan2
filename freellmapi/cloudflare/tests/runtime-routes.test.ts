/**
 * Storm Runtime API routes (GET /v1/runtime/*, POST /v1/runtime/exec).
 * The Durable Object is stubbed at the namespace boundary; everything above it
 * (auth, validation, forwarding, error mapping) is the production code.
 */
import { describe, expect, it } from 'vitest';
import worker from '../src/worker';
import type { Env } from '../src/chat';

const KEY = 'test-key';
const calls: Array<{ path: string; body: Record<string, unknown> }> = [];

const runtime = {
  agent: 'storm-runtime-agent',
  version: '1.0.0',
  id: 'rt-abc123',
  host: 'phone',
  os: 'Ubuntu 24.04',
  platform: 'linux',
  arch: 'aarch64',
  release: '6.1.0',
  node: 'v24.0.0',
  cwd: '/home/u',
  uptime_s: 100,
  workspace_root: '/home/u/storm',
  memory: { total_mb: 7000, free_mb: 2000 },
  disk: { total_gb: 118.2, free_gb: 34.5, path: '/home/u' },
  tools: { git: 'git version 2.43.0' },
  connected_at: '2026-12-01T10:00:00.000Z',
  last_reconnect_at: null,
};

function hub({ connected = true, meta = true, runtimeOk = true } = {}) {
  const stub = {
    fetch: async (input: Request | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      const url = new URL(request.url);
      const path = url.pathname;
      const body = request.method === 'POST'
        ? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
        : {};
      calls.push({ path, body });
      if (path === '/status') {
        return Response.json({ connected, inflight: 0, last_seen_ms: 42, meta: meta ? { runtime } : {} });
      }
      if (path === '/runtime') {
        if (!runtimeOk) {
          return Response.json({ error: { code: 'runtime_offline', message: 'No Storm runtime agent is connected' } }, { status: 503 });
        }
        const op = body.op;
        const args = (body.args ?? {}) as Record<string, unknown>;
        if (op === 'exec') {
          if (args.cwd === '/etc') return Response.json({ ok: false, error: 'cwd is outside the allowed roots', error_code: 'outside_home' });
          return Response.json({ ok: true, result: { id: 'e-1', state: 'running' } });
        }
        if (op === 'poll') return Response.json({ ok: true, result: { id: args.id, state: 'exited', exit_code: 0, stdout: 'hello\n', stderr: '', truncated: false } });
        if (op === 'kill') return Response.json({ ok: true, result: { id: args.id, state: 'killed' } });
        if (op === 'processes') return Response.json({ ok: true, result: [{ pid: 1, command: 'init' }] });
        return Response.json({ ok: false, error: 'cwd is outside the allowed roots', error_code: 'outside_home' });
      }
      return Response.json({ error: 'nope' }, { status: 404 });
    },
  };
  return { idFromName: () => 'primary', get: () => stub } as unknown as DurableObjectNamespace;
}

function env(ns = hub()): Env {
  return { UNIFIED_API_KEY: KEY, FREEPI_BRIDGE_HUB: ns } as Env;
}

function call(path: string, init: RequestInit = {}, options: Env = env()): Promise<Response> {
  return worker.fetch(new Request(`http://worker.test${path}`, init), options);
}

const auth = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' };

describe('storm runtime routes', () => {
  it('requires the inference key on every runtime route', async () => {
    expect((await call('/v1/runtime/status')).status).toBe(401);
    expect((await call('/v1/runtime/exec', { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('reports the connected runtime with its real telemetry', async () => {
    const response = await call('/v1/runtime/status', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.online).toBe(true);
    expect(body.connected).toBe(true);
    expect((body.runtime as Record<string, unknown>).arch).toBe('aarch64');
  });

  it('reports offline without fabricating a runtime', async () => {
    const body = (await (await call('/v1/runtime/status', { headers: auth }, env(hub({ connected: false })))).json()) as Record<string, unknown>;
    expect(body.online).toBe(false);
    expect(body.runtime).toBeNull();
  });

  it('rejects an empty command before reaching the hub', async () => {
    calls.length = 0;
    const response = await call('/v1/runtime/exec', { method: 'POST', headers: auth, body: JSON.stringify({ command: '  ' }) });
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('starts a command, polls its live output and kills it', async () => {
    const started = await call('/v1/runtime/exec', { method: 'POST', headers: auth, body: JSON.stringify({ command: 'echo hello' }) });
    expect(started.status).toBe(200);
    expect(((await started.json()) as Record<string, unknown>).id).toBe('e-1');
    expect(calls.at(-1)).toMatchObject({ path: '/runtime', body: { op: 'exec', args: { command: 'echo hello' } } });

    const polled = await call('/v1/runtime/exec/e-1', { headers: auth });
    const polledBody = (await polled.json()) as Record<string, unknown>;
    expect(polledBody.state).toBe('exited');
    expect(polledBody.stdout).toBe('hello\n');

    const killed = await call('/v1/runtime/exec/e-1/kill', { method: 'POST', headers: auth });
    expect(((await killed.json()) as Record<string, unknown>).state).toBe('killed');
  });

  it('lists processes through the same channel', async () => {
    const response = await call('/v1/runtime/processes?limit=5', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { object: string; data: unknown[] };
    expect(body.object).toBe('list');
    expect(body.data).toHaveLength(1);
    expect(calls.at(-1)?.body).toMatchObject({ op: 'processes', args: { limit: 5 } });
  });

  it('keeps the hub runtime error code (outside_home)', async () => {
    const response = await call('/v1/runtime/exec', { method: 'POST', headers: auth, body: JSON.stringify({ command: 'ls', cwd: '/etc' }) });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { type: string; message: string } };
    expect(body.error.type).toBe('outside_home');
    expect(body.error.message).toMatch(/outside/);
  });

  it('answers 503 with runtime_offline when no agent is connected', async () => {
    const response = await call(
      '/v1/runtime/exec',
      { method: 'POST', headers: auth, body: JSON.stringify({ command: 'uname -a' }) },
      env(hub({ runtimeOk: false })),
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { type: string; message: string } };
    expect(body.error.type).toBe('runtime_offline');
    expect(body.error.message).toMatch(/No Storm runtime agent/);
  });

  it('keeps the open bridge probe to health and connectivity only', async () => {
    const response = await call('/v1/freepi/bridge/status');
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['connected', 'inflight', 'last_seen_ms', 'runtimes', 'service']);
    expect(body.connected).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/aarch64|workspace_root|phone|tools|disk/);

    const provider = (await (await call('/v1/providers/freepi')).json()) as {
      data: { bridge: Record<string, unknown> };
    };
    expect(provider.data.bridge).toEqual({ connected: true, inflight: 0, last_seen_ms: 42, runtimes: 0 });
    expect((provider.data.bridge as { meta?: unknown }).meta).toBeUndefined();
  });
});
