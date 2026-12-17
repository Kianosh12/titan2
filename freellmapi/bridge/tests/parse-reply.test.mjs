import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply } from '../bridge.mjs';

const line = (o) => Buffer.from(JSON.stringify(o) + '\n', 'utf8');

const oldAssistant = {
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'text', text: 'پاسخ قبلی' }] },
};
const userPrompt = {
  type: 'message',
  message: { role: 'user', content: [{ type: 'text', text: 'تست یکتا XQ4193: فقط عدد 4193 را بنویس.' }] },
};
const newAssistant = {
  type: 'message',
  message: {
    role: 'assistant',
    content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: '4193' }],
    api: { modelId: 'particle', usage: { input_tokens: 5, output_tokens: 2 } },
  },
};

test('parses the Persian-prompt byte boundary correctly and returns only the new reply', () => {
  const prefix = line(oldAssistant);
  const prompt = line(userPrompt);
  const reply = line(newAssistant);
  const buf = Buffer.concat([prefix, prompt, reply]);
  // Byte offset captured from stat().size before the prompt was sent.
  const startSize = prefix.length + prompt.length - 1; // before the reply line
  assert.deepEqual(parseReply(buf, startSize), {
    text: '4193',
    model: 'particle',
    usage: { input_tokens: 5, output_tokens: 2 },
  });
});

test('byte-offset boundary ignores the old assistant message after the boundary', () => {
  const prefix = line(oldAssistant);
  const buf = Buffer.concat([prefix, line(userPrompt), line(newAssistant)]);
  assert.equal(parseReply(buf, prefix.length - 1).text, '4193');
});

test('non-ASCII transcript: byte size from stat() works as startSize', () => {
  // A file whose byte size exceeds its character length (Persian text). The
  // old code mixed a byte count (stat().size) with string indices and missed
  // the reply entirely; the byte-based parser must find it.
  const lotsOfPersian = Buffer.from('فارسی '.repeat(400), 'utf8'); // 6 chars -> 12+ bytes per unit
  const prompt = line(userPrompt);
  const buf = Buffer.concat([lotsOfPersian, prompt, line(newAssistant)]);
  assert.ok(buf.length > buf.toString('utf8').length);
  // stat().size captured right after the prompt (and its newline) was written,
  // before the reply existed — exactly what the bridge does at runtime.
  const startSize = lotsOfPersian.length + prompt.length;
  assert.equal(parseReply(buf, startSize).text, '4193');
});

test('returns null when no new assistant message exists after the boundary', () => {
  const buf = Buffer.concat([line(oldAssistant), line(userPrompt)]);
  assert.equal(parseReply(buf, buf.length - 1), null);
});

test('torn last line (partial write) is skipped without crashing', () => {
  const prefix = line(oldAssistant);
  const torn = Buffer.from('{"type":"message","message":{"role":"assista', 'utf8'); // no newline, incomplete JSON
  const buf = Buffer.concat([prefix, line(userPrompt), torn]);
  assert.equal(parseReply(buf, prefix.length + line(userPrompt).length - 1), null);
});

test('empty-text assistant messages are skipped in favour of a later one', () => {
  const empty = { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '  ' }] } };
  const buf = Buffer.concat([line(oldAssistant), line(userPrompt), line(empty), line(newAssistant)]);
  assert.equal(parseReply(buf, line(oldAssistant).length - 1).text, '4193');
});
import { parseReplyWindow } from '../bridge.mjs';

// Realistic shapes copied from a real session transcript
// (~/.free-pi/agent/sessions/**.jsonl): the CLI harness makes native
// `toolCall` parts and answers them with `toolResult` messages.

const nativeRejected = (id, name, args) => ({
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
});
const toolResult = (id, text, isError = false) => ({
  type: 'message',
  message: { role: 'toolResult', toolCallId: id, content: [{ type: 'text', text }], isError },
});
const finalText = (t) => ({
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'text', text: t }], api: { modelId: 'particle', usage: { input_tokens: 9, output_tokens: 3 } } },
});

test('parseReplyWindow reports a rejected native tool call as executed:false', () => {
  const buf = Buffer.concat([
    line(oldAssistant),
    line(nativeRejected('call_a1', 'test_run', { kind: 'tests' })),
    line(toolResult('call_a1', 'Tool test_run not found')),
    line(finalText('{"tool":"test_run","call_id":"call_a1","arguments":{"kind":"tests"}}')),
  ]);
  const w = parseReplyWindow(buf, line(oldAssistant).length - 1);
  assert.equal(w.text, '{"tool":"test_run","call_id":"call_a1","arguments":{"kind":"tests"}}');
  assert.equal(w.tool_calls.length, 1);
  assert.deepEqual(
    { name: w.tool_calls[0].name, arguments: w.tool_calls[0].arguments, executed: w.tool_calls[0].executed, id: w.tool_calls[0].id },
    { name: 'test_run', arguments: { kind: 'tests' }, executed: false, id: 'call_a1' },
  );
});

test('parseReplyWindow reports a natively executed call with its real result', () => {
  const buf = Buffer.concat([
    line(nativeRejected('call_bc', 'read', { path: 'src/calculator.js', limit: 3 })),
    line(toolResult('call_bc', '"use strict";\n// calculator')),
    line(finalText('done')),
  ]);
  const w = parseReplyWindow(buf, 0);
  assert.equal(w.tool_calls[0].name, 'read');
  assert.equal(w.tool_calls[0].executed, true);
  assert.equal(w.tool_calls[0].result, '"use strict";\n// calculator');
  assert.equal(w.tool_calls[0].is_error, false);
});

test('parseReplyWindow marks error toolResults (isError) and keeps them non-rejection', () => {
  const buf = Buffer.concat([
    line(nativeRejected('call_e1', 'bash', { command: ['node', '--test'] })),
    line(toolResult('call_e1', 'ENOENT: no such file or directory', true)),
    line(finalText('failed honestly')),
  ]);
  const w = parseReplyWindow(buf, 0);
  assert.equal(w.tool_calls[0].executed, true);
  assert.equal(w.tool_calls[0].is_error, true);
});

test('parseReplyWindow joins multiple native calls in one window and preserves order', () => {
  const buf = Buffer.concat([
    line(nativeRejected('c1', 'write_file', { path: 'a.js' })),
    line(toolResult('c1', 'Tool write_file not found')),
    line(nativeRejected('c2', 'terminal_exec', { argv: ['npm', 'test'] })),
    line(toolResult('c2', 'Tool terminal_exec not found')),
    line(finalText('gave up in prose')),
  ]);
  const w = parseReplyWindow(buf, 0);
  assert.deepEqual(w.tool_calls.map((c) => [c.name, c.executed]), [['write_file', false], ['terminal_exec', false]]);
});

test('parseReplyWindow with no assistant text returns null (still waiting)', () => {
  const buf = Buffer.concat([line(nativeRejected('c1', 'read', {})), line(toolResult('c1', 'x'))]);
  assert.equal(parseReplyWindow(buf, 0), null);
});

test('parseReplyWindow honours the Persian byte boundary with tool calls present', () => {
  const persian = { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'تست XQ4193 با ابزارها' }] } };
  const buf = Buffer.concat([line(oldAssistant), line(persian), line(nativeRejected('c9', 'test_run', {})), line(toolResult('c9', 'Tool test_run not found')), line(finalText('4193'))]);
  const startSize = line(oldAssistant).length + line(persian).length - 1;
  const w = parseReplyWindow(buf, startSize);
  assert.equal(w.text, '4193');
  assert.equal(w.tool_calls.length, 1);
  assert.equal(w.tool_calls[0].executed, false);
});
