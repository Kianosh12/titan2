import { describe, expect, it } from 'vitest';
import { runFreepiViaBridge, FreepiBridgeError } from '../src/providers/freepi-bridge';

/** Hub stub that records the forwarded body and answers like a real bridge. */
function envWith(seen: Array<Record<string, unknown>>) {
  const stub = {
    fetch: async (_url: URL, init?: { body?: unknown }) => {
      seen.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, text: 'pong', model: 'glm-5.3-flash', usage: null, tool_calls: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  return {
    FREEPI_BRIDGE_HUB: { idFromName: () => 'primary', get: () => stub } as never,
    FREEPI_BRIDGE_TOKEN: 'test-token',
  };
}

describe('runFreepiViaBridge model pass-through', () => {
  it('forwards the selected CLI model id to the bridge', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const result = await runFreepiViaBridge(envWith(seen), 'hello', 5_000, { model: 'glm-5.3-flash' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.model).toBe('glm-5.3-flash');
    expect(result.model).toBe('glm-5.3-flash');
    expect(result.text).toBe('pong');
  });

  it('sends no model at all when the caller names none, so the CLI session model stays', async () => {
    const seen: Array<Record<string, unknown>> = [];
    await runFreepiViaBridge(envWith(seen), 'hello', 5_000);
    expect(seen).toHaveLength(1);
    expect('model' in seen[0]!).toBe(false);
  });
});

/** Hub stub that answers a fixed status/body, or rejects like a dead socket. */
function envAnswering(status: number, body: unknown) {
  const stub = {
    fetch: async () =>
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
  };
  return {
    FREEPI_BRIDGE_HUB: { idFromName: () => 'primary', get: () => stub } as never,
    FREEPI_BRIDGE_TOKEN: 'test-token',
  };
}

function envRejecting(error: Error) {
  const stub = { fetch: async () => { throw error; } };
  return {
    FREEPI_BRIDGE_HUB: { idFromName: () => 'primary', get: () => stub } as never,
    FREEPI_BRIDGE_TOKEN: 'test-token',
  };
}

async function failureOf(promise: Promise<unknown>): Promise<FreepiBridgeError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof FreepiBridgeError) return err;
    throw err;
  }
  throw new Error('expected the call to reject');
}

describe('runFreepiViaBridge upstream failure mapping', () => {
  it('reports a refused hub connection as bridge_unreachable 502, never a success', async () => {
    const err = await failureOf(runFreepiViaBridge(envRejecting(new Error('connection refused')), 'hello', 5_000));
    expect(err.code).toBe('bridge_unreachable');
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/connection refused/);
  });

  it('forwards a bridge turn failure with its own code, message and session', async () => {
    const session = { key: 'primary', cli_session_id: '01a26c8c-1c7d' };
    const message = 'the free-pi CLI never started a turn for the prompt (its pane was busy or the session is saturated)';
    const err = await failureOf(
      runFreepiViaBridge(
        envAnswering(502, { error: { code: 'bridge_error', message, bridge_code: 'prompt_not_accepted', session } }),
        'hello',
        5_000,
      ),
    );
    expect(err.code).toBe('bridge_error');
    expect(err.bridge_code).toBe('prompt_not_accepted');
    expect(err.status).toBe(502);
    expect(err.message).toBe(message);
    expect(err.session).toEqual(session);
  });

  it('keeps a 504 as the retryable channel failure it is', async () => {
    const err = await failureOf(
      runFreepiViaBridge(
        envAnswering(504, { error: { code: 'bridge_error', message: 'bridge execution timed out' } }),
        'hello',
        5_000,
      ),
    );
    expect(err.status).toBe(504);
    expect(err.message).toBe('bridge execution timed out');
  });

  it('treats an empty upstream reply as empty_response, not a successful turn', async () => {
    const err = await failureOf(
      runFreepiViaBridge(envAnswering(200, { ok: true, text: '   ', model: 'particle' }), 'hello', 5_000),
    );
    expect(err.code).toBe('empty_response');
    expect(err.status).toBe(502);
  });

  it('surfaces a bridge failure carried in a 200 body with its error_code', async () => {
    const err = await failureOf(
      runFreepiViaBridge(
        envAnswering(200, { ok: false, error: 'the CLI exited with code 1', error_code: 'turn_error' }),
        'hello',
        5_000,
      ),
    );
    expect(err.code).toBe('turn_error');
    expect(err.status).toBe(502);
    expect(err.message).toBe('the CLI exited with code 1');
  });

  it('never throws a parse error when a 502 body is not JSON', async () => {
    const err = await failureOf(runFreepiViaBridge(envAnswering(502, '<html>bad gateway</html>'), 'hello', 5_000));
    expect(err.code).toBe('bridge_error');
    expect(err.status).toBe(502);
    expect(err.message).toBe('bridge forward failed');
  });
});
