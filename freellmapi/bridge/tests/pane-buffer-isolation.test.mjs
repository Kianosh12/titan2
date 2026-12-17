/**
 * No cross-mission prompt cross-talk through tmux's server-wide buffers.
 *
 * Measured before the fix: two panes, one shared buffer name — pane A received
 * mission B's prompt and A's own prompt was lost. The buffer is now per pane,
 * so a prompt can only ever land in the pane it was addressed to.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pasteBufferName } from '../bridge.mjs';

function tmux(args, input) {
  return spawnSync('tmux', args, { input, encoding: 'utf8', timeout: 10_000 });
}

const hasTmux = tmux(['-V']).status === 0;

test('each pane gets its own paste buffer name', () => {
  const a = pasteBufferName('fpe-aaaaaaaaaaaa');
  const b = pasteBufferName('fpe-bbbbbbbbbbbb');
  assert.notEqual(a, b);
  assert.equal(pasteBufferName('fpe-aaaaaaaaaaaa'), a);
  // tmux buffer names carry no path/format characters that tmux would read.
  for (const name of [a, b, pasteBufferName('fpe2e')]) assert.match(name, /^freepi-bridge-[A-Za-z0-9_-]+$/);
});

test('two prompts loaded for two panes arrive intact and unswapped', { skip: hasTmux ? false : 'tmux is not installed' }, () => {
  const session = `fe-buf-${process.pid}`;
  const targetA = `${session}-a`;
  const targetB = `${session}-b`;
  try {
    assert.equal(tmux(['new-session', '-d', '-s', targetA, 'sh']).status, 0);
    assert.equal(tmux(['new-session', '-d', '-s', targetB, 'sh']).status, 0);
    const bufA = pasteBufferName(targetA);
    const bufB = pasteBufferName(targetB);
    assert.equal(tmux(['load-buffer', '-b', bufA, '-'], 'PROMPT-FOR-A').status, 0);
    assert.equal(tmux(['load-buffer', '-b', bufB, '-'], 'PROMPT-FOR-B').status, 0);
    assert.equal(tmux(['paste-buffer', '-d', '-b', bufA, '-t', targetA]).status, 0);
    assert.equal(tmux(['paste-buffer', '-d', '-b', bufB, '-t', targetB]).status, 0);

    const paneA = tmux(['capture-pane', '-p', '-t', targetA]).stdout ?? '';
    const paneB = tmux(['capture-pane', '-p', '-t', targetB]).stdout ?? '';
    assert.match(paneA, /PROMPT-FOR-A/);
    assert.doesNotMatch(paneA, /PROMPT-FOR-B/);
    assert.match(paneB, /PROMPT-FOR-B/);
    assert.doesNotMatch(paneB, /PROMPT-FOR-A/);
  } finally {
    tmux(['kill-session', '-t', targetA]);
    tmux(['kill-session', '-t', targetB]);
  }
});
