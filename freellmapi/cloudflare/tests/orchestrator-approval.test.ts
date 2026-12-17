/**
 * Contract test: the orchestrator only serializes the `allowSensitive` grant it
 * is handed. Approval itself is enforced by the UI caller; without a grant the
 * default must be "no approval" and the side-effecting call is blocked inside
 * the run, never sent to the handler.
 */

import { describe, expect, it } from 'vitest';
import { runOrchestration, type RunOptions } from '../src/orchestrator';
import { sealKey } from '../src/crypto';

const runtimeKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

function fakeD1(key: Awaited<ReturnType<typeof sealKey>>): D1Database {
  return {
    prepare(sql: string) {
      const q = sql.toLowerCase();
      return {
        bind() {
          return {
            first: async <T>() => {
              if (q.includes('from models')) return { id: 1, platform: 'groq', model_id: 'test-model', display_name: 'Test' } as unknown as T;
              if (q.includes('from api_keys')) return { id: 1, platform: 'groq', ...key } as unknown as T;
              return null;
            },
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
      };
    },
  } as unknown as D1Database;
}

async function setupDb(): Promise<D1Database> {
  return fakeD1(await sealKey('fake-provider-token', runtimeKey));
}

function upstreamResponse(content: string | null, toolCalls: { id: string; name: string; arguments: string }[]) {  return new Response(
    JSON.stringify({
      choices: [{ message: { content, tool_calls: toolCalls.length ? toolCalls.map((t) => ({ id: t.id, function: { name: t.name, arguments: t.arguments } })) : undefined } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/** Owns a tiny in-memory KV so the side effect would be observable if it ran. */
function makeCache() {
  const store = new Map<string, string>();
  const puts: string[] = [];
  const cache = {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => {
      puts.push(k);
      store.set(k, v);
    },
  } as unknown as KVNamespace;
  return { cache, puts };
}

function opts(db: D1Database, cache: KVNamespace, overrides: Partial<RunOptions> = {}): RunOptions {
  let call = 0;
  const fetchImpl = (async () => {
    call += 1;
    if (call === 1) return upstreamResponse(null, [{ id: 'c1', name: 'kv_put', arguments: '{"key":"k","value":"v"}' }]);
    return upstreamResponse('done', []);
  }) as typeof fetch;
  return {
    db,
    env: { ENCRYPTION_KEY: runtimeKey },
    messages: [{ role: 'user', content: 'store the value' }],
    model: 'test-model',
    mode: 'native',
    fetchImpl,
    cache,
    ...overrides,
  };
}

describe('orchestrator sensitive-tool grant', () => {
  it('blocks an approval-gated tool when allowSensitive is omitted (default false)', async () => {
    const { cache, puts } = makeCache();
    const res = await runOrchestration('approval-default', opts(await setupDb(), cache));

    expect(res.status).toBe('completed');
    expect(res.tool_calls).toHaveLength(1);
    expect(res.tool_calls[0]!.status).toBe('permission_denied');
    expect(res.tool_calls[0]!.error).toMatch(/explicit user approval/);
    expect(puts).toEqual([]);
  });

  it('executes the same call when the caller supplies allowSensitive: true', async () => {
    const { cache, puts } = makeCache();
    const res = await runOrchestration('approval-granted', opts(await setupDb(), cache, { allowSensitive: true }));

    expect(res.status).toBe('completed');
    expect(res.tool_calls[0]!.status).toBe('ok');
    expect(puts).toEqual(['k']);
  });
});
