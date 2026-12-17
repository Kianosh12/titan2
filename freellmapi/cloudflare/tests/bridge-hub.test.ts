import { describe, expect, it } from 'vitest';
import { BridgeHub } from '../src/bridge-hub';

/** Minimal DO stub: only handleForward's request validation runs here. */
function hub(): BridgeHub {
  const h = new BridgeHub({} as never, {} as never);
  return h;
}

const post = (body: unknown) =>
  new Request('https://hub/forward', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

describe('BridgeHub /forward contract', () => {
  it('rejects invalid JSON with 400', async () => {
    const res = await hub().handleForward(post('not json'));
    expect(res.status).toBe(400);
  });

  it('rejects an empty prompt with 400', async () => {
    const res = await hub().handleForward(post({ prompt: '   ' }));
    expect(res.status).toBe(400);
    const err = (await res.json()) as { error: { code: string } };
    expect(err.error.code).toBe('invalid_request_error');
  });

  it('forwards the composer model id to the bridge so the CLI session is switched to it', async () => {
    const h = hub();
    let sent: { type: string; id: string; model: string | null } | null = null;
    const fakeServer = {
      readyState: 1,
      send: (data: string) => {
        const msg = JSON.parse(data) as { type: string; id: string; model: string | null };
        if (msg.type === 'execute') sent = msg;
      },
      accept: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (h as unknown as { bridge: unknown }).bridge = fakeServer;

    const resP = h.handleForward(post({ prompt: 'hello', model: 'glm-5.3-flash', timeout_ms: 5000 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).not.toBeNull();
    expect(sent!.model).toBe('glm-5.3-flash');
    (h as unknown as { handleBridgeMessage: (data: string, socket: unknown) => void })
      .handleBridgeMessage(
        JSON.stringify({ type: 'response', id: sent!.id, ok: true, text: 'pong', model: 'glm-5.3-flash' }),
        fakeServer,
      );
    const res = await resP;
    expect(res.status).toBe(200);
    const body = (await res.json()) as { model: string };
    expect(body.model).toBe('glm-5.3-flash');
  });

  it('rejects a model value that is not a plain CLI model id instead of typing it into the TUI', async () => {
    for (const model of ['glm 5.3\n/quit', '', 'a'.repeat(80), '--model']) {
      const res = await hub().handleForward(post({ prompt: 'hello', model }));
      expect(res.status).toBe(400);
      const err = (await res.json()) as { error: { message: string } };
      expect(err.error.message).toMatch(/model/);
    }
  });

  it('reports bridge_offline (503) when no bridge socket is connected', async () => {
    const res = await hub().handleForward(post({ prompt: 'hello' }));
    expect(res.status).toBe(503);
    const err = (await res.json()) as { error: { code: string } };
    expect(err.error.code).toBe('bridge_offline');
  });

  it('fails an in-flight forward with 502 bridge_error when the bridge disconnects mid-request', async () => {
    const h = hub();
    const listeners: Record<string, (ev?: unknown) => void> = {};
    const fakeServer = {
      readyState: 1,
      send: () => {},
      accept: () => {},
      addEventListener: (type: string, fn: (ev?: unknown) => void) => {
        listeners[type] = fn;
      },
    };
    (h as unknown as { bridge: unknown }).bridge = fakeServer;

    const resP = h.handleForward(post({ prompt: 'hello', timeout_ms: 30000 }));
    await new Promise((r) => setTimeout(r, 0)); // let handleForward register the pending request
    expect((h as unknown as { pending: Map<string, unknown> }).pending.size).toBe(1);
    h.handleBridgeClosed(fakeServer as never);
    const res = await resP;
    expect(res.status).toBe(502);
    const err = (await res.json()) as { error: { code: string; message: string } };
    expect(err.error.code).toBe('bridge_error');
    expect(err.error.message).toBe('bridge disconnected');
    // The pending map must be drained so no zombie request survives the crash.
    expect((h as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0);
  });

  it('returns 502 bridge_error carrying the bridge code and session when a turn fails', async () => {
    const h = hub();
    let sent: { type: string; id: string } | null = null;
    const fakeServer = {
      readyState: 1,
      send: (data: string) => {
        const msg = JSON.parse(data) as { type: string; id: string };
        if (msg.type === 'execute') sent = msg;
      },
      accept: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (h as unknown as { bridge: unknown }).bridge = fakeServer;

    const message = 'the free-pi CLI never started a turn for the prompt (its pane was busy or the session is saturated)';
    const session = { key: 'primary', cli_session_id: '01a26c8c-1c7d' };
    const resP = h.handleForward(post({ prompt: 'hello', timeout_ms: 5000 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).not.toBeNull();
    (h as unknown as { handleBridgeMessage: (data: string, socket: unknown) => void }).handleBridgeMessage(
      JSON.stringify({ type: 'response', id: sent!.id, ok: false, error: message, error_code: 'prompt_not_accepted', session }),
      fakeServer,
    );
    const res = await resP;
    expect(res.status).toBe(502);
    const err = (await res.json()) as {
      error: { code: string; message: string; bridge_code: string; session: { key: string; cli_session_id: string } };
    };
    expect(err.error.code).toBe('bridge_error');
    expect(err.error.bridge_code).toBe('prompt_not_accepted');
    expect(err.error.message).toBe(message);
    expect(err.error.session).toEqual(session);
  });

  it('returns 504, not 502, when the forward itself expires', async () => {
    const h = hub();
    const fakeServer = { readyState: 1, send: () => {}, accept: () => {}, addEventListener: () => {}, removeEventListener: () => {} };
    (h as unknown as { bridge: unknown }).bridge = fakeServer;

    // timeout_ms is clamped to a 5 s floor, so this test waits out the real timer.
    const res = await h.handleForward(post({ prompt: 'hello', timeout_ms: 5 }));
    expect(res.status).toBe(504);
    const err = (await res.json()) as { error: { code: string; message: string } };
    expect(err.error.code).toBe('bridge_error');
    expect(err.error.message).toBe('bridge execution timed out');
    expect((h as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0);
  }, 15_000);
});

describe('BridgeHub /cancel inflight contract', () => {
  it('reports inflight -1 and released:false when the bridge socket drops during the wait', async () => {
    const h = hub();
    const fakeServer = {
      readyState: 1,
      send: (raw: string) => {
        const msg = JSON.parse(raw) as { type: string; id?: string };
        if (msg.type !== 'query_inflight' || !msg.id) return;
        const id = msg.id;
        // The CLI still reports work in flight, then the socket drops before
        // the next poll: an unreadable count must never read as "released".
        setTimeout(() => {
          const pending = (h as unknown as { pending: Map<string, { resolve: (v: unknown) => void }> }).pending;
          const p = pending.get(id);
          if (p) {
            pending.delete(id);
            p.resolve({ inflight: 2 });
          }
          fakeServer.readyState = 3;
        }, 0);
      },
    };
    (h as unknown as { bridge: unknown }).bridge = fakeServer;

    const res = await h.handleCancel(
      new Request('https://hub/cancel', { method: 'POST', body: JSON.stringify({ task_id: 't1', wait_ms: 1_000 }) }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { released: boolean; inflight: number };
    expect(body.inflight).toBe(-1);
    expect(body.released).toBe(false);
  });
});
