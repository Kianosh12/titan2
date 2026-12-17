/**
 * BridgeHub runtime registry: a phone runtime (mode 'remote') and the cloud
 * execution bridge coexist, a device that reconnects keeps one registration,
 * and a runtime operation reaches the device it names.
 */
import { describe, expect, it } from 'vitest';
import { BridgeHub } from '../src/bridge-hub';

type FakeSocket = {
  readyState: number;
  sent: string[];
  closedWith: [number, string] | null;
  send(data: string): void;
  close(code: number, reason: string): void;
};

function socket(): FakeSocket {
  const s: FakeSocket = {
    readyState: 1,
    sent: [],
    closedWith: null,
    send(data: string) {
      s.sent.push(data);
    },
    close(code: number, reason: string) {
      s.readyState = 3;
      s.closedWith = [code, reason];
    },
  };
  return s;
}

function hub(): BridgeHub {
  return new BridgeHub({} as never, {} as never);
}

/** The hub answers asynchronously (it reads the request body first). */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
}

function attach(h: BridgeHub, ws: FakeSocket, mode: 'local' | 'remote'): void {
  (h as unknown as { socketModes: WeakMap<WebSocket, string> }).socketModes.set(ws as unknown as WebSocket, mode);
}

function hello(h: BridgeHub, ws: FakeSocket, id: string, mode: 'local' | 'remote', host: string): void {
  h.handleBridgeMessage(
    JSON.stringify({ type: 'hello', runtime: { id, mode, host, os: 'Ubuntu 24.04', arch: 'aarch64' } }),
    ws as unknown as WebSocket,
  );
}

async function status(h: BridgeHub): Promise<{ connected: boolean; meta: { runtime: { id: string } } | null; runtimes: Array<{ id: string; mode: string; online: boolean }> }> {
  const res = await h.fetch(new Request('https://hub/status'));
  return (await res.json()) as never;
}

describe('BridgeHub runtime registry', () => {
  it('lists a phone runtime next to the cloud bridge without displacing it', async () => {
    const h = hub();
    const cloud = socket();
    const phone = socket();
    (h as unknown as { bridge: WebSocket }).bridge = cloud as unknown as WebSocket;
    attach(h, cloud, 'local');
    attach(h, phone, 'remote');

    hello(h, cloud, 'rt-cloud', 'local', 'sandbox');
    hello(h, phone, 'rt-phone', 'remote', 'termux');

    const body = await status(h);
    expect(body.runtimes.map((r) => r.id).sort()).toEqual(['rt-cloud', 'rt-phone']);
    expect(body.runtimes.find((r) => r.id === 'rt-phone')?.mode).toBe('remote');
    // The execution slot still belongs to the machine that drives the CLI.
    expect(body.meta?.runtime.id).toBe('rt-cloud');
  });

  it('keeps one registration when the same device reconnects', async () => {
    const h = hub();
    const first = socket();
    const second = socket();
    attach(h, first, 'remote');
    attach(h, second, 'remote');

    hello(h, first, 'rt-phone', 'remote', 'termux');
    hello(h, second, 'rt-phone', 'remote', 'termux');

    const body = await status(h);
    expect(body.runtimes.map((r) => r.id)).toEqual(['rt-phone']);
    expect(first.readyState).toBe(3);
    expect(first.closedWith?.[1]).toBe('replaced by the same runtime');
    expect(second.readyState).toBe(1);
  });

  it('drops a runtime registration when its socket closes', async () => {
    const h = hub();
    const phone = socket();
    attach(h, phone, 'remote');
    hello(h, phone, 'rt-phone', 'remote', 'termux');

    h.handleBridgeClosed(phone as unknown as WebSocket);
    expect((await status(h)).runtimes).toEqual([]);
  });

  it('routes an operation to a remote-only runtime and honours runtime_id', async () => {
    const h = hub();
    const phone = socket();
    attach(h, phone, 'remote');
    hello(h, phone, 'rt-phone', 'remote', 'termux');

    const pending = h.handleRuntimeForward(
      new Request('https://hub/runtime', {
        method: 'POST',
        body: JSON.stringify({ op: 'exec', args: { command: 'uname -a' } }),
      }),
    );
    await until(() => phone.sent.some((m) => JSON.parse(m).type === 'runtime'));
    const op1 = JSON.parse(phone.sent.at(-1) ?? '{}') as { id: string; type: string; op: string };
    expect(op1.type).toBe('runtime');
    expect(op1.op).toBe('exec');
    h.handleBridgeMessage(
      JSON.stringify({ type: 'runtime_response', id: op1.id, ok: true, result: { id: 'e-1', state: 'running' } }),
      phone as unknown as WebSocket,
    );
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: { id: 'e-1', state: 'running' } });

    const targeted = h.handleRuntimeForward(
      new Request('https://hub/runtime', {
        method: 'POST',
        body: JSON.stringify({ op: 'info', args: {}, runtime_id: 'rt-phone' }),
      }),
    );
    const before = phone.sent.length;
    await until(() => phone.sent.length > before);
    const targetedMsg = JSON.parse(phone.sent.at(-1) ?? '{}') as { id: string; runtime_id?: string };
    expect(targetedMsg.id).not.toBe(op1.id);
    h.handleBridgeMessage(
      JSON.stringify({ type: 'runtime_response', id: targetedMsg.id, ok: true, result: { id: 'rt-phone' } }),
      phone as unknown as WebSocket,
    );
    expect((await targeted).status).toBe(200);
  });

  it('answers 404 for a runtime id that is not connected', async () => {
    const h = hub();
    const res = await h.handleRuntimeForward(
      new Request('https://hub/runtime', {
        method: 'POST',
        body: JSON.stringify({ op: 'info', args: {}, runtime_id: 'rt-gone' }),
      }),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('runtime_not_found');
  });
});
