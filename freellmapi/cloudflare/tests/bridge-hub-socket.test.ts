import { describe, expect, it } from 'vitest';
import { BridgeHub } from '../src/bridge-hub';

type HubInternals = { bridge: WebSocket | null; pending: Map<string, { socket: WebSocket }> };

function hub(): BridgeHub {
  return new BridgeHub({} as never, {} as never);
}

function internals(h: BridgeHub): HubInternals {
  return h as unknown as HubInternals;
}

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const socket = {
    readyState: 1,
    send: (data: string) => {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close: () => {},
  };
  return { socket: socket as unknown as WebSocket, sent };
}

function forward(h: BridgeHub, prompt: string) {
  return h.handleForward(
    new Request('http://hub/forward', {
      method: 'POST',
      body: JSON.stringify({ prompt, timeout_ms: 60_000 }),
    }),
  );
}

/** Let handleForward reach its `await p` and register the pending entry. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('BridgeHub pending requests are bound to their dispatch socket', () => {
  it('a delayed close of a replaced socket does not reject requests on the new one', async () => {
    const h = hub();
    const oldBridge = fakeSocket();
    internals(h).bridge = oldBridge.socket;

    const newBridge = fakeSocket();
    internals(h).bridge = newBridge.socket;

    const inflight = forward(h, 'first');
    await settle();
    expect(internals(h).pending.size).toBe(1);

    // The old socket's close event arrives late, after replacement.
    h.handleBridgeClosed(oldBridge.socket);
    await settle();
    expect(internals(h).pending.size).toBe(1);

    const id = internals(h).pending.keys().next().value as string;
    h.handleBridgeMessage(JSON.stringify({ type: 'response', id, ok: true, text: 'from-new-bridge' }), newBridge.socket);
    const res = await inflight;
    expect(res.status).toBe(200);
    expect(((await res.json()) as { text: string }).text).toBe('from-new-bridge');
  });

  it('reconnection: closing the active socket fails its own requests with 502 and the new socket serves new ones', async () => {
    const h = hub();
    const first = fakeSocket();
    internals(h).bridge = first.socket;

    const lost = forward(h, 'before-reconnect');
    await settle();
    h.handleBridgeClosed(first.socket);
    const lostRes = await lost;
    expect(lostRes.status).toBe(502);
    expect(((await lostRes.json()) as { error: { message: string } }).error.message).toBe('bridge disconnected');

    const second = fakeSocket();
    internals(h).bridge = second.socket;
    const fresh = forward(h, 'after-reconnect');
    await settle();
    const id = internals(h).pending.keys().next().value as string;
    h.handleBridgeMessage(JSON.stringify({ type: 'response', id, ok: true, text: 'pong' }), second.socket);
    const freshRes = await fresh;
    expect(freshRes.status).toBe(200);
    expect(((await freshRes.json()) as { text: string }).text).toBe('pong');
  });

  it('simultaneous pending requests: only the closed socket\'s request is rejected', async () => {
    const h = hub();
    const a = fakeSocket();
    internals(h).bridge = a.socket;
    const onA = forward(h, 'on-A');
    await settle();

    const b = fakeSocket();
    internals(h).bridge = b.socket;
    const onB = forward(h, 'on-B');
    await settle();
    expect(internals(h).pending.size).toBe(2);

    h.handleBridgeClosed(a.socket);
    expect((await onA).status).toBe(502);
    expect(internals(h).pending.size).toBe(1);

    const id = internals(h).pending.keys().next().value as string;
    h.handleBridgeMessage(JSON.stringify({ type: 'response', id, ok: true, text: 'B-ok' }), b.socket);
    const resB = await onB;
    expect(resB.status).toBe(200);
    expect(((await resB.json()) as { text: string }).text).toBe('B-ok');
  });

  it('a stale socket cannot answer a request dispatched on the current socket', async () => {
    const h = hub();
    const oldBridge = fakeSocket();
    internals(h).bridge = oldBridge.socket;

    const newBridge = fakeSocket();
    internals(h).bridge = newBridge.socket;
    const inflight = forward(h, 'x');
    await settle();

    const id = internals(h).pending.keys().next().value as string;
    h.handleBridgeMessage(JSON.stringify({ type: 'response', id, ok: true, text: 'stale' }), oldBridge.socket);
    expect(internals(h).pending.size).toBe(1);

    h.handleBridgeMessage(JSON.stringify({ type: 'response', id, ok: false, error: 'real failure' }), newBridge.socket);
    const res = await inflight;
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe('real failure');
  });
});
