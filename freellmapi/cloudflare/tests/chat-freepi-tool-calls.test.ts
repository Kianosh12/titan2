/**
 * The OpenAI-compatible chat route must carry the FreePi turn's native tool
 * calls. Without them a caller that needs tool evidence (the orchestrator)
 * sees only prose and retries the same task until the run stalls — the exact
 * loop that made an Agent Pro mission run for eleven minutes.
 */
import { describe, expect, it } from 'vitest';
import { handleChatCompletions } from '../src/chat';

function envWithForward(payload: Record<string, unknown>) {
  const hub = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async () => Response.json(payload),
    }),
  } as unknown as DurableObjectNamespace;
  return { DB: {}, UNIFIED_API_KEY: 'test-key', FREEPI_BRIDGE_HUB: hub } as never;
}

function request(model: string) {
  return new Request('https://worker.local/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-key' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'build a login form' }] }),
  });
}

describe('FreePi chat route — native tool calls', () => {
  it('forwards the turn\'s tool calls, with their execution evidence', async () => {
    const env = envWithForward({
      ok: true,
      text: 'Built the login form.',
      model: 'particle',
      usage: { input: 10, output: 20 },
      tool_calls: [
        {
          id: 'call_1',
          name: 'write_file',
          arguments: { path: 'login.html' },
          result: 'written',
          is_error: false,
          executed: true,
        },
        {
          id: 'call_2',
          name: 'test_run',
          arguments: {},
          result: 'Tool test_run not found',
          is_error: true,
          executed: false,
        },
      ],
    });

    const res = await handleChatCompletions(request('freepi:particle'), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      choices: { message: { content: string; tool_calls?: { id: string; function: { name: string; arguments: string }; executed: boolean; is_error: boolean }[] } }[];
    };
    const calls = body.choices[0]!.message.tool_calls ?? [];
    expect(body.choices[0]!.message.content).toBe('Built the login form.');
    expect(calls).toHaveLength(2);
    expect(calls[0]!.function.name).toBe('write_file');
    expect(JSON.parse(calls[0]!.function.arguments)).toEqual({ path: 'login.html' });
    expect(calls[0]!.executed).toBe(true);
    expect(calls[1]!.is_error).toBe(true);
    expect(calls[1]!.executed).toBe(false);
  });

  it('omits tool_calls for a turn that made none', async () => {
    const env = envWithForward({ ok: true, text: 'Plain answer.', model: 'particle', usage: { input: 1, output: 2 }, tool_calls: [] });
    const res = await handleChatCompletions(request('freepi:particle'), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: { message: Record<string, unknown> }[] };
    expect('tool_calls' in body.choices[0]!.message).toBe(false);
  });
});
