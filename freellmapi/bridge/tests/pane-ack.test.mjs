/**
 * The ack decision input: is the CLI pane working?
 *
 * A live mission logged `prompt_not_accepted` twice while the pane showed
 * "Working · 17s", and the retry typed the same prompt again. The bridge now
 * asks this matcher before resending, so these cases pin it both ways.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paneShowsWorking } from '../pane-state.mjs';

test('a working turn is recognised from the last lines', () => {
  assert.equal(paneShowsWorking(['> implement task 2', '· Working · 17s', '']), true);
  assert.equal(paneShowsWorking(['Generating…', 'Thinking']), true);
  assert.equal(paneShowsWorking(['streaming answer', 'esc to interrupt']), true);
});

test('an idle prompt is not busy, including the wrapped cwd footer', () => {
  assert.equal(paneShowsWorking(['> ', '~/workspace/projects/free-pi (cf…)  ·  credits']), false);
  assert.equal(paneShowsWorking(['73% of task left', '> ']), false);
  assert.equal(paneShowsWorking([]), false);
});

test('an old spinner far above the last four lines does not count', () => {
  const lines = ['· Working · 3s', 'answer line 1', 'answer line 2', 'answer line 3', 'answer line 4', '> '];
  assert.equal(paneShowsWorking(lines), false);
});
