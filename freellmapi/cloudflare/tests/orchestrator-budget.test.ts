/**
 * Regression tests for the tool-call vs model-call budget split.
 *
 * Root cause being guarded: after the tool-call budget was spent, the budget
 * guard blocked the next model turn, so a specialist that legitimately used
 * its tool budget never produced final text ("specialist returned no
 * content"). The tool budget must stop tool *execution*, never the model's
 * final answer; model/time/token ceilings must still stop the run.
 */

import { describe, expect, it } from 'vitest';
import { runOrchestration, type RunOptions } from '../src/orchestrator';
import { sealKey } from '../src/crypto';

// Throwaway AES key generated per test run for the fake D1 key row.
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

function upstreamResponse(content: string | null, toolCalls: { id: string; name: string; arguments: string }[]) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content, tool_calls: toolCalls.length ? toolCalls.map((t) => ({ id: t.id, function: { name: t.name, arguments: t.arguments } })) : undefined } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function baseOpts(db: D1Database, fetchImpl: typeof fetch): RunOptions {
  return {
    db,
    env: { ENCRYPTION_KEY: runtimeKey },
    messages: [{ role: 'user', content: 'do the thing' }],
    model: 'test-model',
    mode: 'native',
    fetchImpl,
  };
}

describe('orchestrator budget separation', () => {
  it('two tool calls do not prevent the final model response when the tool budget is 2', async () => {
    const d1 = await setupDb();
    let call = 0;
    const fetchImpl = (async () => {
      call += 1;
      if (call === 1) {
        return upstreamResponse(null, [
          { id: 'c1', name: 'now', arguments: '{}' },
          { id: 'c2', name: 'sha256', arguments: '{"input":"a"}' },
        ]);
      }
      if (call === 2) return upstreamResponse(null, [{ id: 'c3', name: 'now', arguments: '{}' }]);
      return upstreamResponse('final answer after tools', []);
    }) as typeof fetch;

    const res = await runOrchestration('r1', { ...baseOpts(d1, fetchImpl), toolBudget: { max_tool_calls: 2 } });
    expect(res.status).toBe('completed');
    expect(res.final_content).toBe('final answer after tools');
    expect(res.error).toBeNull();
    expect(res.tool_calls).toHaveLength(2);
    expect(call).toBe(3);
  });

  it('a content-bearing response over the tool budget is returned without an extra model call', async () => {
    const d1 = await setupDb();
    let call = 0;
    const fetchImpl = (async () => {
      call += 1;
      if (call === 1) return upstreamResponse(null, [{ id: 'c1', name: 'now', arguments: '{}' }, { id: 'c2', name: 'sha256', arguments: '{"input":"b"}' }]);
      if (call === 2) return upstreamResponse('answer with content', [{ id: 'c3', name: 'now', arguments: '{}' }]);
      throw new Error('must not be called a third time');
    }) as typeof fetch;

    const res = await runOrchestration('r1b', { ...baseOpts(d1, fetchImpl), toolBudget: { max_tool_calls: 2 } });
    expect(res.status).toBe('completed');
    expect(res.final_content).toBe('answer with content');
    expect(call).toBe(2);
  });

  it('the model-call budget still stops execution when genuinely exhausted', async () => {
    const d1 = await setupDb();
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      return upstreamResponse(null, [{ id: `c${n}`, name: 'sha256', arguments: `{"input":"${n}"}` }]);
    }) as typeof fetch;

    const res = await runOrchestration('r2', {
      ...baseOpts(d1, fetchImpl),
      budget: { max_model_calls: 2, max_duration_ms: 60_000, max_tokens: 1_000_000 },
      toolBudget: { max_tool_calls: 8 },
    });
    expect(res.status).toBe('budget_exceeded');
    expect(res.error).toMatch(/Budget exceeded/);
    expect(res.events.some((e) => e.type === 'budget_exceeded' && String((e.data as { reason?: string }).reason).includes('model call budget exhausted'))).toBe(true);
    expect(n).toBe(2);
  });

  it('the final no-tools turn still respects the model-call ceiling', async () => {    const d1 = await setupDb();
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      return upstreamResponse(null, [{ id: `c${n}`, name: 'sha256', arguments: `{"input":"${n}"}` }]);
    }) as typeof fetch;

    const res = await runOrchestration('r3', {
      ...baseOpts(d1, fetchImpl),
      budget: { max_model_calls: 1, max_duration_ms: 60_000, max_tokens: 1_000_000 },
      toolBudget: { max_tool_calls: 0 },
    });
    expect(res.status).toBe('budget_exceeded');
    expect(n).toBe(1);
  });

  it('the default tool budget allows far more than eight calls in one run', async () => {
    const d1 = await setupDb();
    let turn = 0;
    const fetchImpl = (async () => {
      turn += 1;
      if (turn <= 20) return upstreamResponse(null, [{ id: `c${turn}`, name: 'sha256', arguments: `{"input":"v${turn}"}` }]);
      return upstreamResponse('twenty calls done', []);
    }) as typeof fetch;

    const res = await runOrchestration('r4', baseOpts(d1, fetchImpl));
    expect(res.status).toBe('completed');
    expect(res.final_content).toBe('twenty calls done');
    expect(res.tool_calls).toHaveLength(20);
    expect(turn).toBe(21);
  });

  it('reports the real used count and limit when the tool budget runs out', async () => {
    const d1 = await setupDb();
    const fetchImpl = (async () =>
      upstreamResponse(null, [
        { id: 'c1', name: 'now', arguments: '{}' },
        { id: 'c2', name: 'sha256', arguments: '{"input":"a"}' },
        { id: 'c3', name: 'sha256', arguments: '{"input":"b"}' },
        { id: 'c4', name: 'sha256', arguments: '{"input":"c"}' },
        { id: 'c5', name: 'sha256', arguments: '{"input":"d"}' },
      ])) as typeof fetch;

    const res = await runOrchestration('r5', {
      ...baseOpts(d1, fetchImpl),
      budget: { max_model_calls: 3, max_duration_ms: 60_000, max_tokens: 1_000_000 },
      toolBudget: { max_tool_calls: 3 },
    });
    const report = res.events.find((e) => e.type === 'budget_exceeded')!;
    const data = report.data as { reason?: string; used?: number; limit?: number; scope?: string };
    expect(data.scope).toBe('tool_calls');
    expect(data.used).toBe(3);
    expect(data.limit).toBe(3);
    expect(data.reason).toBe('tool budget exhausted: 3/3 tool calls used');
    expect(res.tool_calls).toHaveLength(3);
  });
});
