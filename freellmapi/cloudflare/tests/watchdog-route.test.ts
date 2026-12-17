/**
 * Watchdog read route (GET /v1/watchdog/status, /v1/watchdog/logs).
 *
 * The test starts a real loopback HTTP server that plays the host watchdog and
 * drives the real Worker fetch handler against it, so the route, auth, the
 * proxy and the error shape are all production code.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import worker from '../src/worker';
import type { Env } from '../src/chat';

const KEY = 'test-inference-key';

const snapshot = {
  object: 'watchdog',
  generated_at: '2026-11-30T20:00:00.000Z',
  interval_ms: 15000,
  workspace_root: '/tmp/freepi-workspace',
  host: 'termux',
  services: [
    { name: 'worker', label: 'Worker', status: 'ready', ok: true, detail: 'HTTP 200', restarts: 0, failures: 0, last_restart_at: null, last_error: null, next_attempt_at: null, checked_at: '2026-11-30T20:00:00.000Z' },
    { name: 'cli', label: 'FreePi CLI', status: 'ready', ok: true, detail: 'free-pi alive', restarts: 1, failures: 0, last_restart_at: '2026-11-30T19:58:00.000Z', last_error: null, next_attempt_at: null, checked_at: '2026-11-30T20:00:00.000Z' },
    { name: 'bridge', label: 'Bridge', status: 'ready', ok: true, detail: 'connected', restarts: 1, failures: 0, last_restart_at: '2026-11-30T19:58:00.000Z', last_error: null, next_attempt_at: null, checked_at: '2026-11-30T20:00:00.000Z' },
  ],
  log: [{ ts: '2026-11-30T19:58:00.000Z', level: 'info', service: 'cli', event: 'ready', message: 'healthy again' }],
};

let server: Server;
let baseUrl = '';
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req.url ?? '');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/status') return res.end(JSON.stringify(snapshot));
    if (req.url?.startsWith('/logs')) return res.end(JSON.stringify({ object: 'list', data: snapshot.log }));
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'nope' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const env = (): Env => ({ UNIFIED_API_KEY: KEY, WATCHDOG_URL: baseUrl }) as Env;

function call(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(new Request(`http://worker.test${path}`, { headers }), env());
}

describe('watchdog read route', () => {
  it('requires the inference key', async () => {
    const response = await call('/v1/watchdog/status');
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toMatch(/api key/i);
  });

  it('returns the watchdog snapshot unchanged', async () => {
    const response = await call('/v1/watchdog/status', { authorization: `Bearer ${KEY}` });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(snapshot);
    expect(seen.at(-1)).toBe('/status');
  });

  it('caps the log limit and forwards it', async () => {
    const response = await call('/v1/watchdog/logs?limit=9999', { authorization: `Bearer ${KEY}` });
    expect(response.status).toBe(200);
    expect(seen.at(-1)).toBe('/logs?limit=500');
    const body = (await response.json()) as { object: string; data: unknown[] };
    expect(body.object).toBe('list');
    expect(body.data).toHaveLength(1);
  });

  it('rejects non-GET methods', async () => {
    const response = await worker.fetch(
      new Request('http://worker.test/v1/watchdog/status', { method: 'POST', headers: { authorization: `Bearer ${KEY}` } }),
      env(),
    );
    expect(response.status).toBe(405);
  });

  it('reports 503 with a clear error when the watchdog is not running', async () => {
    const response = await worker.fetch(
      new Request('http://worker.test/v1/watchdog/status', { headers: { authorization: `Bearer ${KEY}` } }),
      { UNIFIED_API_KEY: KEY, WATCHDOG_URL: 'http://127.0.0.1:1' } as Env,
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { type: string; message: string } };
    expect(body.error.type).toBe('watchdog_unavailable');
    expect(body.error.message).toMatch(/not reachable/);
  });
});
