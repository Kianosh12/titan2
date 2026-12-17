/**
 * Turn-completion contract of the bridge (Stage 6 follow-up).
 *
 * Every fixture below uses the line shape the real free-pi CLI writes to its
 * session transcript (measured 2026-12-11), where the assistant's `stopReason`
 * — not the pane's redrawn TUI banner — is the turn boundary:
 *   toolUse → more of the same turn (text on it is narration)
 *   stop    → the turn ended with this message as its answer
 *   length  → ended at the output limit; error → ended on a CLI/provider error
 *
 * The wait loop is driven through injected readers/sleeps, so these tests are
 * deterministic and never touch a real CLI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTurnWindow, confirmPromptAccepted, waitForTurn } from '../bridge.mjs';

// --- transcript line builders (real shape) --------------------------------

const text = (t) => ({ type: 'text', text: t });
const thinking = (t) => ({ type: 'thinking', thinking: t });
const call = (name, id, args) => ({ type: 'toolCall', id, name, arguments: args });

const assistant = (content, stopReason, extra = {}) =>
  JSON.stringify({
    type: 'message',
    id: `a-${Math.random().toString(36).slice(2, 8)}`,
    message: {
      role: 'assistant',
      content,
      stopReason,
      api: { modelId: 'particle', usage: { input: 10, output: 20 } },
      ...extra,
    },
  });

const toolResult = (toolCallId, t, isError = false) =>
  JSON.stringify({
    type: 'message',
    id: `t-${toolCallId}`,
    message: {
      role: 'toolResult',
      toolCallId,
      content: [text(t)],
      ...(isError ? { isError: true } : {}),
    },
  });

const user = (t) => JSON.stringify({ type: 'message', id: 'u1', message: { role: 'user', content: [text(t)] } });

const transcript = (lines) => Buffer.from(`${lines.join('\n')}\n`, 'utf8');

/** Cuts the transcript at line n, as a poll would see a turn still in flight. */
const prefix = (lines, n) => transcript(lines.slice(0, n));

// The measured shape of the mission that exposed the defect: a conversational
// sentence riding on a toolUse message (bash), its tool result, a write call,
// its result, and only then the final answer.
const NARRATION = "I'll build the login form now.";
const HEAD = [
  user('یک فرم Login ساده بساز.'),
  assistant([thinking('plan the file'), text(NARRATION), call('bash', 'call_1', { command: 'ls' })], 'toolUse'),
];
const AFTER_LS = [...HEAD, toolResult('call_1', 'total 4\nREADME.md')];
const AFTER_WRITE_CALL = [
  ...AFTER_LS,
  assistant([text('Writing the file.'), call('bash', 'call_2', { command: 'cat > login.html' })], 'toolUse'),
];
const AFTER_WRITE_RESULT = [...AFTER_WRITE_CALL, toolResult('call_2', 'wrote 812 bytes to login.html')];
const FINAL = [...AFTER_WRITE_RESULT, assistant([text('Login form created: login.html (812 bytes).')], 'stop')];

// --- 1/2/3. narration, tool call, tool result, final answer ---------------

test('a conversational sentence on a toolUse message is narration, never the reply', () => {
  const turn = analyzeTurnWindow(prefix(HEAD, 2), 0);
  assert.equal(turn.ended, false);
  assert.equal(turn.text, null, 'interim text must never be published as the answer');
  assert.equal(turn.boundary, 'tool_running');
  assert.equal(turn.tool_calls.length, 1);
  assert.equal(turn.tool_calls[0].executed, false, 'the tool has not produced a result yet');
  assert.match(turn.interim_text, /I'll build the login form now\./);
});

test('the turn stays open across a tool result and only closes on the terminal message', () => {
  for (const [n, boundary] of [[3, 'model_working'], [4, 'tool_running'], [5, 'model_working']]) {
    const turn = analyzeTurnWindow(prefix(FINAL, n), 0);
    assert.equal(turn.ended, false, `line ${n} must not end the turn`);
    assert.equal(turn.text, null, `line ${n} must not publish text`);
    assert.equal(turn.boundary, boundary);
  }
  const done = analyzeTurnWindow(transcript(FINAL), 0);
  assert.equal(done.ended, true);
  assert.equal(done.stop_reason, 'stop');
  assert.equal(done.ok, true);
  assert.equal(done.text, 'Login form created: login.html (812 bytes).');
});

test('a tool call, its real tool result and the final answer arrive together', () => {
  const turn = analyzeTurnWindow(transcript(FINAL), 0);
  assert.deepEqual(
    turn.tool_calls.map((c) => [c.id, c.name, c.executed, c.result]),
    [
      ['call_1', 'bash', true, 'total 4\nREADME.md'],
      ['call_2', 'bash', true, 'wrote 812 bytes to login.html'],
    ],
  );
  assert.equal(turn.pending_calls, 0);
  assert.equal(turn.text, 'Login form created: login.html (812 bytes).');
  // The narration is kept, not merged into the deliverable.
  assert.equal(turn.interim_text, `${NARRATION}\nWriting the file.`);
});

// --- 4. several tool calls in one turn ------------------------------------

test('several tool calls in one turn stay ordered with their own results', () => {
  const lines = [
    user('inspect'),
    assistant([call('bash', 'c1', { command: 'ls' })], 'toolUse'),
    toolResult('c1', 'a\nb'),
    assistant([call('read', 'c2', { path: 'a' }), call('grep', 'c3', { q: 'x' })], 'toolUse'),
    toolResult('c2', 'contents of a'),
    toolResult('c3', 'no match'),
    assistant([text('a is fine.')], 'stop'),
  ];
  const turn = analyzeTurnWindow(transcript(lines), 0);
  assert.equal(turn.ok, true);
  assert.deepEqual(turn.tool_calls.map((c) => c.id), ['c1', 'c2', 'c3']);
  assert.ok(turn.tool_calls.every((c) => c.executed === true));
  assert.deepEqual(turn.tool_calls.map((c) => c.result), ['a\nb', 'contents of a', 'no match']);
});

// --- 5. final answer without a tool call ----------------------------------

test('a plain answer ends the turn with no tool calls', () => {
  const turn = analyzeTurnWindow(transcript([user('hi'), assistant([thinking('hmm'), text('Hello.')], 'stop')]), 0);
  assert.equal(turn.ok, true);
  assert.equal(turn.text, 'Hello.');
  assert.deepEqual(turn.tool_calls, []);
  assert.equal(turn.interim_text, null);
});

// --- 6. multi-part answer: no dropping, no duplication, no mis-join -------

test('a multi-part answer is joined in order exactly once', () => {
  const lines = [
    user('explain'),
    assistant([text('Part one.')], 'stop'),
  ];
  // A single assistant message may carry several text parts (real transcripts
  // do); they belong to one answer, joined in order.
  const multiPart = [
    user('explain'),
    assistant([text('Part one.'), text('Part two.')], 'stop'),
  ];
  assert.equal(analyzeTurnWindow(transcript(lines), 0).text, 'Part one.');
  assert.equal(analyzeTurnWindow(transcript(multiPart), 0).text, 'Part one.\nPart two.');
  // Re-analysing a window that already ended returns the same answer: the
  // transcript is re-read, so nothing is appended twice.
  const first = analyzeTurnWindow(transcript(multiPart), 0).text;
  assert.equal(analyzeTurnWindow(transcript(multiPart), 0).text, first);
});

// --- 11. consecutive turns never mix --------------------------------------

test('the next turn is never joined into the previous answer', () => {
  const twoTurns = [
    ...FINAL,
    user('and a second thing'),
    assistant([text('Second answer.')], 'stop'),
  ];
  const turn = analyzeTurnWindow(transcript(twoTurns), 0);
  assert.equal(turn.text, 'Login form created: login.html (812 bytes).');
  assert.ok(!turn.text.includes('Second answer'));

  // With the baseline taken after the first turn, the second turn is read on
  // its own and the first answer is not repeated.
  const firstBytes = transcript(FINAL);
  const second = analyzeTurnWindow(transcript(twoTurns), firstBytes.length);
  assert.equal(second.text, 'Second answer.');
  assert.equal(second.tool_calls.length, 0);
});

// --- 7/10. abnormal ends are distinct, never a fake success ---------------

test('a turn ended at the output limit is truncated, not a deliverable', () => {
  const turn = analyzeTurnWindow(transcript([user('x'), assistant([], 'length')]), 0);
  assert.equal(turn.ended, true);
  assert.equal(turn.ok, false);
  assert.equal(turn.text, null);
});

test('a turn ended on a CLI/provider error is an error, not an answer', () => {
  const turn = analyzeTurnWindow(transcript([user('x'), assistant([], 'error')]), 0);
  assert.equal(turn.ended, true);
  assert.equal(turn.ok, false);
  assert.equal(turn.text, null);
});

test('a turn that ends with no text is inconclusive', () => {
  const turn = analyzeTurnWindow(transcript([user('x'), assistant([text('   ')], 'stop')]), 0);
  assert.equal(turn.ended, true);
  assert.equal(turn.ok, false);
  assert.equal(turn.text, null);
});

// --- wait loop: complete / timeout / cancel / disconnect ------------------

/** Deterministic wait harness: each poll feeds the next buffer from `frames`. */
function harness(frames, { timeoutMs = 50, cancelledAfter = null, alive = true, missing = false } = {}) {
  let reads = 0;
  const sleeps = [];
  return {
    opts: {
      pollMs: 1,
      probeEveryMs: 1,
      read: async () => {
        const frame = frames[Math.min(reads, frames.length - 1)];
        reads++;
        if (missing) {
          const err = new Error('ENOENT: no such file or directory');
          err.code = 'ENOENT';
          throw err;
        }
        return frame;
      },
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      isCancelled: () => cancelledAfter !== null && reads >= cancelledAfter,
      sessionAlive: async () => alive,
    },
    reads: () => reads,
    sleeps,
  };
}

test('the wait returns only when the turn ends, with the final answer', async () => {
  const frames = [prefix(HEAD, 2), prefix(AFTER_LS, 3), prefix(AFTER_WRITE_CALL, 4), transcript(FINAL)];
  const h = harness(frames, { timeoutMs: 5_000 });
  const result = await waitForTurn('/t', 0, 5_000, h.opts);
  assert.equal(result.outcome, 'complete');
  assert.equal(result.turn.text, 'Login form created: login.html (812 bytes).');
  assert.equal(h.reads(), 4, 'still-open polls must not return early');
});

test('timeout before the turn ends publishes nothing', async () => {
  const h = harness([prefix(HEAD, 2)], { timeoutMs: 10 });
  const result = await waitForTurn('/t', 0, 10, h.opts);
  assert.equal(result.outcome, 'timeout');
  assert.equal(result.turn.text, null);
  assert.match(result.detail, /tool_running/);
});

test('cancel during the wait ends it at once and publishes nothing', async () => {
  const h = harness([prefix(HEAD, 2)], { timeoutMs: 5_000, cancelledAfter: 3 });
  const result = await waitForTurn('/t', 0, 5_000, h.opts);
  assert.equal(result.outcome, 'cancelled');
  assert.equal(result.turn.text, null);
  assert.ok(h.reads() <= 4, 'cancel must not wait for the deadline');
});

test('a lost CLI transcript is reported as disconnected, not as success', async () => {
  const h = harness([], { timeoutMs: 5_000, missing: true });
  const result = await waitForTurn('/t', 0, 5_000, h.opts);
  assert.equal(result.outcome, 'disconnected');
  assert.equal(result.turn.text, null);
});

test('a vanished tmux session is reported as disconnected while the file still exists', async () => {
  const h = harness([prefix(HEAD, 2)], { timeoutMs: 5_000, alive: false });
  const result = await waitForTurn('/t', 0, 5_000, h.opts);
  assert.equal(result.outcome, 'disconnected');
  assert.match(result.detail, /tmux session/);
});

test('truncated and errored turns come back as their own outcomes', async () => {
  const truncated = await waitForTurn('/t', 0, 5_000, harness([transcript([user('x'), assistant([], 'length')])]).opts);
  assert.equal(truncated.outcome, 'truncated');
  const errored = await waitForTurn('/t', 0, 5_000, harness([transcript([user('x'), assistant([], 'error')])]).opts);
  assert.equal(errored.outcome, 'turn_error');
  const empty = await waitForTurn('/t', 0, 5_000, harness([transcript([user('x'), assistant([], 'stop')])]).opts);
  assert.equal(empty.outcome, 'inconclusive');
});

// --- 12. the consumers' contract is unchanged -----------------------------

test('the reply contract keeps text/model/usage/tool_calls and adds turn fields only', () => {
  const turn = analyzeTurnWindow(transcript(FINAL), 0);
  for (const key of ['text', 'model', 'usage', 'tool_calls']) {
    assert.ok(key in turn, `${key} must stay part of the reply`);
  }
  assert.deepEqual(Object.keys(turn.tool_calls[0]), ['id', 'name', 'arguments', 'result', 'is_error', 'executed']);
  assert.equal(turn.model, 'particle');
  assert.deepEqual(turn.usage, { input: 10, output: 20 });
});

// --- 13. a prompt the CLI never accepted is reported, not waited out -------

test('a prompt is confirmed only once the transcript grows', async () => {
  let size = Buffer.byteLength(transcript(FINAL));
  const read = async () => Buffer.alloc(size);
  const sleep = async (ms) => {
    size += 10; // the CLI records the prompt while the poll waits
  };
  assert.equal(await confirmPromptAccepted('/t', size, 2_000, { read, sleep, pollMs: 1 }), true);
});

test('a prompt typed into a busy pane is never accepted and says so', async () => {
  const read = async () => Buffer.from('unchanged\n');
  const sleep = async () => {};
  const started = Date.now();
  const ok = await confirmPromptAccepted('/t', 1_000, 30, { read, sleep, pollMs: 1 });
  assert.equal(ok, false);
  assert.ok(Date.now() - started < 2_000, 'the check must be bounded, not wait out the request');
});

test('an unreadable transcript is not mistaken for an accepted prompt', async () => {
  const read = async () => {
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  };
  const sleep = async () => {};
  assert.equal(await confirmPromptAccepted('/t', 0, 20, { read, sleep, pollMs: 1 }), false);
});
