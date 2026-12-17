/**
 * Context accounting of the bridge (Stage 6.1).
 *
 * Measured on a real CLI transcript (2026-12-11, 11-turn Agent Pro mission):
 * every assistant message carries
 *   usage: {input, output, cacheRead, cacheWrite, reasoning, totalTokens, cost}
 * while `api` is an array-like transport record whose `usage` is ALWAYS null.
 * Reading `api.usage` (the code before this test) reported null usage for all
 * 135 assistant messages of that mission, so no turn ever had a context size.
 *
 * These fixtures use that measured shape; nothing here touches a real CLI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTurnWindow, messageModel, messageUsage, usageContext } from '../bridge.mjs';

const text = (t) => ({ type: 'text', text: t });

/** The array-like `api` record the CLI really writes: numeric keys, no data. */
const arrayLikeApi = () => Object.fromEntries(Array.from({ length: 18 }, (_, i) => [String(i), null]));

const assistant = (content, stopReason, { usage = null, model = 'particle', api = arrayLikeApi() } = {}) =>
  JSON.stringify({
    type: 'message',
    id: `a-${Math.random().toString(36).slice(2, 8)}`,
    message: { role: 'assistant', content, stopReason, model, provider: 'freepi', usage, api, timestamp: Date.now(), durationMs: 10 },
  });

const toolResult = (toolCallId, t) =>
  JSON.stringify({ type: 'message', id: `t-${toolCallId}`, message: { role: 'toolResult', toolCallId, content: [text(t)] } });

const usage = (input, output, cacheRead = 0, cacheWrite = 0) =>
  ({ input, output, cacheRead, cacheWrite, reasoning: 0, totalTokens: input + output + cacheRead + cacheWrite, cost: { total: 0 } });

const window = (...lines) => Buffer.from(lines.join('\n') + '\n', 'utf8');

test('messageUsage reads the message\'s own usage, not the empty api record', () => {
  const m = { role: 'assistant', usage: usage(1200, 300, 19000, 100), api: arrayLikeApi() };
  // Raw pass-through: the response contract pins the CLI's own object.
  assert.deepEqual(messageUsage(m), usage(1200, 300, 19000, 100));
  const u = usageContext(messageUsage(m));
  assert.equal(u.input, 1200);
  assert.equal(u.output, 300);
  assert.equal(u.cache_read, 19000);
  assert.equal(u.cache_write, 100);
  // The prompt the model actually had in front of it.
  assert.equal(u.context_tokens, 20300);
  assert.equal(u.total_tokens, 20600);
});

test('usageContext still accepts the legacy api.usage shape and never guesses', () => {
  assert.deepEqual(usageContext({ input: 5, output: 7 }), {
    input: 5, output: 7, cache_read: 0, cache_write: 0, context_tokens: 5, total_tokens: 12,
  });
  assert.equal(usageContext({ input_tokens: 5, output_tokens: 2 }).input, 5);
  assert.equal(messageUsage({ api: arrayLikeApi() }), null);
  assert.equal(usageContext(null), null);
  assert.equal(messageUsage(null), null);
});

test('messageModel survives the array-like api record', () => {
  assert.equal(messageModel({ model: 'particle', api: arrayLikeApi() }), 'particle');
  assert.equal(messageModel({ api: { modelId: 'deepseek-v4.1-flash' } }), 'deepseek-v4.1-flash');
  assert.equal(messageModel({ api: arrayLikeApi() }), null);
});

test('analyzeTurnWindow reports context at turn start, output added, tool-result weight', () => {
  const turn = analyzeTurnWindow(
    window(
      assistant([text('I will write the login form now.')], 'toolUse', { usage: usage(900, 120, 19000, 0) }),
      assistant([{ type: 'toolCall', id: 'c1', name: 'write_file', arguments: { path: 'a.html' } }], 'toolUse', { usage: usage(950, 80, 19000, 0) }),
      toolResult('c1', 'wrote 1200 bytes'),
      assistant([text('Login form written to a.html.')], 'stop', { usage: usage(1100, 210, 19500, 0) }),
    ),
    0,
  );
  assert.equal(turn.ended, true);
  assert.equal(turn.stop_reason, 'stop');
  assert.equal(turn.context_tokens, 19900); // 900 + 19000 at the first message
  assert.equal(turn.output_tokens, 410); // 120 + 80 + 210
  assert.equal(turn.tool_result_chars, 'wrote 1200 bytes'.length);
  assert.equal(turn.tool_calls.length, 1);
  assert.equal(turn.model, 'particle');
});

test('a turn whose transcript carries no usage reports null, never a guess', () => {
  const turn = analyzeTurnWindow(window(assistant([text('done')], 'stop', { usage: null })), 0);
  assert.equal(turn.ended, true);
  assert.equal(turn.context_tokens, null);
  assert.equal(turn.output_tokens, 0);
  assert.equal(turn.usage, null);
});

test('context across a continuation grows with history and tool results (measured shape)', () => {
  // Turn 1: fresh prompt. Turn 2 in the same CLI session: the whole turn-1
  // transcript is history, so the prompt the model sees is larger.
  const first = analyzeTurnWindow(window(assistant([text('planned')], 'stop', { usage: usage(10000, 400, 0, 0) })), 0);
  const second = analyzeTurnWindow(
    window(
      assistant([text('working')], 'toolUse', { usage: usage(12000, 300, 10000, 0) }),
      assistant([{ type: 'toolCall', id: 'c2', name: 'read_file', arguments: {} }], 'toolUse', { usage: usage(12100, 90, 11000, 0) }),
      toolResult('c2', 'x'.repeat(4000)),
      assistant([text('done')], 'stop', { usage: usage(12500, 200, 12000, 0) }),
    ),
    0,
  );
  assert.ok(second.context_tokens > first.context_tokens);
  assert.equal(second.context_tokens, 22000);
  assert.equal(second.tool_result_chars, 4000);
});
